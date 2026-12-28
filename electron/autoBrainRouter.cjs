/**
 * ============================================================================
 * สมองเลือกกลยุทธ์อัตโนมัติตามช่วงเวลา + สภาวะตลาด + ประวัติสมอง (electron/autoBrainRouter.cjs)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   แก้ปัญหากลยุทธ์ใช้ได้แค่บางวัน (เช่น M1_MICRO_SR กำไรวันเสาร์ Sideway แต่ขาดทุนวันอาทิตย์-จันทร์ที่ตลาดลากเทรนด์)
 *   โดยให้บอทเลือกกลยุทธ์ที่ได้เปรียบที่สุด ณ เวลานั้นอัตโนมัติจาก 3 ปัจจัย:
 *     1) สภาวะตลาดจริง (Regime): SIDEWAY / TREND_UP / TREND_DOWN / HIGH_VOL (คำนวณจาก EMA20/50 + ATR)
 *     2) ช่วงเวลาตลาด (Session Window ICT 4 ชม.)
 *     3) สถิติจริงจากตาราง agent_brain_buckets (เน้น Expectancy / Net PnL และบล็อก Bucket ที่โดน Quarantine หรือแพ้ติดกัน >= 3 ไม้)
 *
 * เทรดจริง (tradingEngine.cjs) และ Backtest ใช้ฟังก์ชันชุดนี้ร่วมกัน 100% ([RULE-28])
 * (28 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-23, RULE-25, RULE-28]
 */
'use strict';

const STRATEGY_META = {
  m1Engulf: { planId: 'M1_ENGULF_BOUNCE', labelTh: '🕯 M1 กินแท่ง', style: 'REVERSAL_HYBRID' },
  microSr: { planId: 'M1_MICRO_SR', labelTh: '📶 แนวย่อย M1', style: 'SIDEWAY_ONLY' },
  wickSweep: { planId: 'M1_WICK_SWEEP', labelTh: '🧹 กวาดไส้ M1', style: 'SWEEP_REVERSAL' },
  breakout: { planId: 'M5_BREAKOUT_TRAIL', labelTh: '🚀 ทะลุกรอบ', style: 'TREND_BREAKOUT' },
  fullBar: { planId: 'M1_FULL_BAR', labelTh: '🟩 แท่งอิ่ม', style: 'TREND_MOMENTUM' }
};

/** แปลงเวลา Unix ms เป็นช่วงเวลาตลาด ICT 4 ชั่วโมงให้ตรงกับคอลัมน์ session_window ในตาราง agent_brain_buckets */
function getIctSessionWindow(nowMs = Date.now()) {
  const ictDate = new Date(Number(nowMs || Date.now()) + 7 * 3600 * 1000);
  const h = ictDate.getUTCHours();
  if (h >= 3 && h < 7) return '03:00-07:00 ICT';
  if (h >= 7 && h < 11) return '07:00-11:00 ICT';
  if (h >= 11 && h < 15) return '11:00-15:00 ICT';
  if (h >= 15 && h < 19) return '15:00-19:00 ICT';
  if (h >= 19 && h < 23) return '19:00-23:00 ICT';
  return '23:00-03:00 ICT';
}

/** ตรวจว่าเป็นวันอาทิตย์หรือเช้าวันจันทร์ (ช่วงเสี่ยง Liquidity Sweep / เปิดสัปดาห์ของ BTC) */
function isSundaySweepWindow(nowMs = Date.now()) {
  const ictDate = new Date(Number(nowMs || Date.now()) + 7 * 3600 * 1000);
  const dow = ictDate.getUTCDay(); // 0 = Sun, 1 = Mon
  const h = ictDate.getUTCHours();
  return dow === 0 || (dow === 1 && h < 10);
}

/** คำนวณ EMA อย่างง่ายจากอาร์เรย์ราคาปิด */
function calcEma(values, period) {
  if (!values.length) return 0;
  const k = 2 / (period + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i += 1) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

/**
 * วิเคราะห์สภาวะตลาดจริง (Market Regime) จากแท่งเทียนล่าสุด
 * คืนค่า { regime: 'SIDEWAY'|'TREND_UP'|'TREND_DOWN'|'HIGH_VOL', atr, slopeRatio, labelTh }
 */
function detectMarketRegime(candles = []) {
  const bars = (candles || []).slice(-60);
  if (bars.length < 25) {
    return { regime: 'SIDEWAY', atr: 0, slopeRatio: 0, labelTh: 'Sideway (ข้อมูลน้อย)' };
  }
  const closes = bars.map((b) => Number(b.close || 0)).filter((v) => v > 0);
  const recent14 = bars.slice(-14);
  const atr = recent14.reduce((s, b) => s + Math.max(0, Number(b.high || 0) - Number(b.low || 0)), 0) / recent14.length;
  const prev30 = bars.slice(-44, -14);
  const baseAtr = prev30.length > 0
    ? prev30.reduce((s, b) => s + Math.max(0, Number(b.high || 0) - Number(b.low || 0)), 0) / prev30.length
    : atr;

  if (!(atr > 0) || closes.length < 25) {
    return { regime: 'SIDEWAY', atr: 0, slopeRatio: 0, labelTh: 'Sideway' };
  }

  const ema20 = calcEma(closes, 20);
  const ema50 = calcEma(closes, 50);
  const emaDiffAtr = (ema20 - ema50) / atr;
  const volExpansion = baseAtr > 0 ? atr / baseAtr : 1;

  if (volExpansion >= 1.65) {
    return { regime: 'HIGH_VOL', atr, slopeRatio: emaDiffAtr, labelTh: `ผันผวนแรง (${volExpansion.toFixed(1)}x ATR)` };
  }
  if (emaDiffAtr >= 0.85) {
    return { regime: 'TREND_UP', atr, slopeRatio: emaDiffAtr, labelTh: 'เทรนด์ขาขึ้น (Trend Up)' };
  }
  if (emaDiffAtr <= -0.85) {
    return { regime: 'TREND_DOWN', atr, slopeRatio: emaDiffAtr, labelTh: 'เทรนด์ขาลง (Trend Down)' };
  }
  return { regime: 'SIDEWAY', atr, slopeRatio: emaDiffAtr, labelTh: 'กรอบแคบ (Sideway)' };
}

/** หา Bucket ของแผนจาก agent_brain_buckets (รองรับทั้ง Array และ Object Map รวมถึง fallback SHADOW: เมื่อสถิติจริงยังน้อย) */
function findBrainBucket(brainBuckets, marketId, planId, sessionWindow) {
  const m = String(marketId || '').toUpperCase();
  const p = String(planId || '').toUpperCase();
  const shadowP = `SHADOW:${p}`;
  const s = String(sessionWindow || '');
  const list = Array.isArray(brainBuckets)
    ? brainBuckets
    : (brainBuckets && typeof brainBuckets === 'object' ? Object.values(brainBuckets) : []);

  const matchPlan = (targetPlan) =>
    list.find((b) => String(b?.marketId || b?.market_id || '').toUpperCase() === m &&
      String(b?.planId || b?.plan_id || '').toUpperCase() === targetPlan &&
      String(b?.sessionWindow || b?.session_window || '') === s) ||
    list.find((b) => String(b?.marketId || b?.market_id || '').toUpperCase() === m &&
      String(b?.planId || b?.plan_id || '').toUpperCase() === targetPlan) ||
    null;

  const liveBucket = matchPlan(p) || matchPlan(`HUB:${p}`);
  if (liveBucket && Number(liveBucket.trades || 0) >= 3) return liveBucket;
  const shadowBucket = matchPlan(shadowP);
  if (!liveBucket) return shadowBucket;
  if (!shadowBucket) return liveBucket;
  // ผสานสถิติจริงกับสถิติเงาเมื่อสถิติจริงยังมีไม้น้อยกว่า 3 ไม้ (ให้น้ำหนักเงา 50%)
  const tLive = Number(liveBucket.trades || 0);
  const tShad = Number(shadowBucket.trades || 0);
  const wins = Number(liveBucket.wins || 0) + Number(shadowBucket.wins || 0) * 0.5;
  const trades = tLive + tShad * 0.5;
  return {
    ...liveBucket,
    trades: Math.round(tLive + tShad),
    winRate: trades > 0 ? Number(((wins / trades) * 100).toFixed(1)) : 50,
    netPnlUsd: Number((Number(liveBucket.netPnlUsd ?? liveBucket.net_pnl_usd ?? 0) + Number(shadowBucket.netPnlUsd ?? shadowBucket.net_pnl_usd ?? 0) * 0.5).toFixed(2))
  };
}

/**
 * เลือกกลยุทธ์ที่ได้เปรียบที่สุดอัตโนมัติ (ใช้ร่วมกันทั้ง Live Trading และ Backtest [RULE-28])
 * รองรับ marketIntel (AI Market Intelligence Gate) สำหรับ Shock Veto และ Sentiment Boost
 */
function selectAutoBrainStrategy({ marketId, candles = [], brainBuckets = [], nowMs = Date.now(), allowM5 = true, marketIntel = null } = {}) {
  const normMarket = String(marketId || '').toUpperCase();
  const sessionWindow = getIctSessionWindow(nowMs);
  const regimeInfo = detectMarketRegime(candles);
  const sundayRisk = normMarket === 'BTCUSD' && isSundaySweepWindow(nowMs);
  const shockRisk = Number(marketIntel?.shockRisk || 0);
  const intelBias = String(marketIntel?.marketBias || 'NEUTRAL').toUpperCase();

  const candidates = allowM5
    ? ['m1Engulf', 'microSr', 'wickSweep', 'breakout', 'fullBar']
    : ['m1Engulf'];

  const scored = [];
  for (const key of candidates) {
    const meta = STRATEGY_META[key];
    const bucket = findBrainBucket(brainBuckets, normMarket, meta.planId, sessionWindow);
    const trades = Number(bucket?.trades || 0);
    const winRate = Number(bucket?.winRate ?? bucket?.win_rate ?? 50);
    const netPnl = Number(bucket?.netPnlUsd ?? bucket?.net_pnl_usd ?? 0);
    const streak = Number(bucket?.consecutiveLosses ?? bucket?.consecutive_losses ?? 0);
    const quarantined = Boolean(bucket?.quarantined);

    // 1) Circuit Breaker: บล็อกแผนที่โดน Quarantine หรือแพ้ติดกัน >= 3 ไม้
    if (quarantined || streak >= 3) {
      scored.push({ key, meta, score: -999, blocked: true, note: `พักชั่วคราว (แพ้ติด ${streak} ไม้)` });
      continue;
    }

    // 2) Regime Gate: ห้ามใช้ M1_MICRO_SR ตอนตลาดเป็นเทรนด์/ผันผวนแรง หรือ BTC วันอาทิตย์-จันทร์เช้า
    if (key === 'microSr' && (regimeInfo.regime !== 'SIDEWAY' || sundayRisk)) {
      scored.push({
        key,
        meta,
        score: -500,
        blocked: true,
        note: sundayRisk ? 'งดแนวย่อยช่วงอาทิตย์-จันทร์เช้า (เสี่ยง Sweep)' : `ตลาดเป็น ${regimeInfo.regime} งดสวนแนว`
      });
      continue;
    }

    // 3) คะแนนความเข้ากันของ Regime
    let score = 0;
    if (regimeInfo.regime === 'SIDEWAY') {
      if (key === 'microSr') score += 18;
      if (key === 'm1Engulf') score += 16;
      if (key === 'wickSweep') score += 10;
      if (key === 'breakout') score -= 8;
    } else if (regimeInfo.regime === 'TREND_UP' || regimeInfo.regime === 'TREND_DOWN') {
      if (key === 'fullBar') score += 18;
      if (key === 'breakout') score += 16;
      if (key === 'm1Engulf') score += 10;
      if (key === 'wickSweep') score += 6;
    } else if (regimeInfo.regime === 'HIGH_VOL') {
      if (key === 'wickSweep') score += 16;
      if (key === 'fullBar') score += 12;
      if (key === 'm1Engulf') score += 6;
    }

    // 4) คะแนนจากสมองจริง (เน้น Expectancy / Net PnL เป็นหลัก แก้ปัญหา WR สูงแต่เงินติดลบ)
    if (trades >= 3) {
      if (netPnl > 0) score += Math.min(35, 8 + netPnl / 15) + Math.max(0, (winRate - 50) * 0.3);
      else if (netPnl < 0) score -= Math.min(45, 12 + Math.abs(netPnl) / 10);
    }

    // 5) AI Market Intelligence Boost: หาก Sentiment/ข่าวหนุนเทรนด์ชัดเจน ให้คะแนนเพิ่มกับกลยุทธ์ตามน้ำ
    if (intelBias === 'BULLISH' || intelBias === 'BEARISH') {
      if (key === 'fullBar' || key === 'breakout') score += 6;
      if (key === 'microSr' && shockRisk >= 55) score -= 12;
    }

    scored.push({
      key,
      meta,
      score: Number(score.toFixed(1)),
      blocked: false,
      trades,
      winRate,
      netPnl,
      note: trades >= 3 ? `สถิติ ${trades} ไม้ WR ${winRate.toFixed(0)}% (${netPnl >= 0 ? '+' : ''}$${netPnl.toFixed(1)})` : 'กำลังเก็บสถิติ'
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const best = scored.find((s) => !s.blocked) || scored[0];

  // เกณฑ์ No-Edge = Hold และ AI Shock Veto Gate:
  // 1) หาก AI Market Intel เตือนความเสี่ยงข่าวแรง/ผันผวนสุดโต่ง (shockRisk >= 80) -> สั่งพักเงินจริงชั่วคราวทันที
  // 2) ต้องมีสถิติยืนยันว่าชนะเยอะในช่วงเวลานี้ (trades >= 5, WR >= 55%, Net PnL > 0) จึงอนุญาตให้เทรดเงินจริง (28 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-23, RULE-28]
  const shockVeto = shockRisk >= 80;
  const minTrades = 5;
  const minWinRate = 55;
  const hasProvenEdge = Boolean(
    !shockVeto &&
    best &&
    !best.blocked &&
    Number(best.trades || 0) >= minTrades &&
    Number(best.winRate || 0) >= minWinRate &&
    Number(best.netPnl || 0) > 0
  );

  const strategiesMap = {
    aiPlan: false,
    fullBar: false,
    microSr: false,
    wickSweep: false,
    breakout: false,
    m1Engulf: false
  };
  if (hasProvenEdge) {
    strategiesMap[best.key] = true;
  }

  const activeKey = hasProvenEdge ? best.key : 'HOLD';
  const activePlanId = hasProvenEdge ? best.meta.planId : 'HOLD';
  const activeLabel = shockVeto
    ? '🚨 พักเงินจริง (AI ข่าวแรง/ผันผวนสูง)'
    : (hasProvenEdge ? best.meta.labelTh : '🛡️ พักเงินจริง (Shadow Learning)');
  const reasonTh = shockVeto
    ? `🚨 AI Market Gate ระงับชั่วคราว (${normMarket}) — ความเสี่ยงข่าวแรง ${shockRisk}/100 • ${marketIntel?.summaryTh || 'รอตลาดนิ่ง'}`
    : (hasProvenEdge
      ? `สมองเลือก ${activeLabel} • ตลาด: ${regimeInfo.labelTh} • ช่วง ${sessionWindow} • ${best.note}`
      : `🛡️ พักเงินจริง (${normMarket}) — ยังไม่มีกลยุทธ์ที่ชนะเยอะช่วง ${sessionWindow} (ต้อง ≥${minTrades} ไม้, WR ≥${minWinRate}%, กำไร > $0) • กำลังเทรดเงาเก็บสถิติ`);

  return {
    marketId: normMarket,
    activeKey,
    activePlanId,
    activeLabel,
    hasProvenEdge,
    shockVeto,
    shadowLearning: !hasProvenEdge,
    regime: regimeInfo.regime,
    regimeLabelTh: regimeInfo.labelTh,
    atr: regimeInfo.atr,
    sessionWindow,
    marketBias: intelBias,
    shockRisk,
    reasonTh,
    candidates: scored.map((c) => ({
      key: c.key,
      planId: c.meta.planId,
      labelTh: c.meta.labelTh,
      score: Number(c.score || 0),
      blocked: Boolean(c.blocked),
      trades: Number(c.trades || 0),
      winRate: Number(c.winRate || 0),
      netPnl: Number(c.netPnl || 0),
      note: c.note || ''
    })),
    thoughtLines: [
      `🧠 Auto Brain (${sessionWindow})`,
      `📊 สภาวะตลาด: ${regimeInfo.labelTh}`,
      shockVeto
        ? `🚨 AI Gate: พักชั่วคราว (Shock Risk ${shockRisk}/100)`
        : (hasProvenEdge
          ? `🎯 กลยุทธ์ที่เลือก: ${activeLabel} (${best?.note || '-'})`
          : `🛡️ โหมดเก็บข้อมูลเงา: งดเทรดเงินจริงจนกว่าจะมีกลยุทธ์ชนะ ≥${minWinRate}% และกำไรเป็นบวก`)
    ],
    strategiesMap
  };
}

module.exports = {
  STRATEGY_META,
  getIctSessionWindow,
  detectMarketRegime,
  selectAutoBrainStrategy
};
