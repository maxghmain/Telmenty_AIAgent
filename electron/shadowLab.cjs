/**
 * ============================================================================
 * ห้องทดลองเทรดเงาคู่ขนานทุกคู่เงิน + คิดสูตรท้าชิงอัตโนมัติ (electron/shadowLab.cjs)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   1) รันจำลองเทรดเงา (Virtual Shadow Orders) บนทุกคู่เงิน (XAUUSD, BTCUSD, EURUSD, GBPUSD, USDJPY, AUDUSD)
 *      และทุกกลยุทธ์คู่ขนานไปกับราคาจริง + Spread จริง โดยไม่ใช้เงินจริง
 *   2) ป้อนผลชนะ/แพ้ของไม้เงาเข้าสมอง (brainBuckets -> บันทึกใน .telmenty [RULE-19] และซิงค์ขึ้นตาราง agent_brain_buckets)
 *      เพื่อให้บอทเรียนรู้และเก่งขึ้นตลอด 24 ชม. แม้ในช่วงที่เงินจริงกำลังพัก (No-Edge Hold)
 *   3) ระบบ Challenger (คิดสูตรใหม่เรื่อยๆ): ทดสอบพารามิเตอร์ SL/TP/ATR ใหม่ๆ แบบเงา เมื่อชนะเกินเกณฑ์จะเลื่อนขั้น (Promote)
 *
 * (28 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-19, RULE-23, RULE-25, RULE-28]
 */
'use strict';

const { getIctSessionWindow, detectMarketRegime } = require('./autoBrainRouter.cjs');
const { microLevels, microSignal, microPlan, MICRO_PLAN_ID } = require('./microSr.cjs');
const { isPeakExit, startMoveFor, trailFloor, autoBreakEvenFloor, clampSlToMarketCap } = require('./breakoutTrail.cjs');
const { evaluateAllGlobalStrategies } = require('./globalStrategies.cjs');

/** มูลค่า USD ต่อ 1.0 จุดราคา ที่ขนาด 0.01 lot สำหรับคำนวณ PnL เงาให้ตรงกับพอร์ตจริง 100% (28 ธ.ค. 2026 รอบที่ 8) [RULE-17, RULE-28] */
const SHADOW_USD_PER_POINT_001 = Object.freeze({
  XAUUSD: 1,
  BTCUSD: 0.01,
  ETHUSD: 0.01,
  EURUSD: 1000,
  GBPUSD: 1000,
  AUDUSD: 1000,
  USDJPY: 6.5
});

/** ชุดสูตรท้าชิง (Challenger Variants) ที่ปรับสัดส่วน SL/TP ตามสภาพตลาด */
const CHALLENGER_VARIANTS = [
  { id: 'CHALLENGER_RR_1_5', label: 'Challenger R:R 1.5', slAtr: 1.2, tpAtr: 1.8 },
  { id: 'CHALLENGER_RR_2_0', label: 'Challenger R:R 2.0', slAtr: 1.0, tpAtr: 2.0 },
  { id: 'CHALLENGER_TIGHT_SR', label: 'Challenger Tight SR', slAtr: 1.8, tpAtr: 2.2 }
];

function ensureShadowState(ledger) {
  if (!ledger.shadowLab || typeof ledger.shadowLab !== 'object') {
    ledger.shadowLab = {
      openOrders: [],
      recentClosed: [],
      totalSettled: 0,
      wins: 0,
      losses: 0,
      netPnlUsd: 0,
      promotedChallengers: [],
      byMarket: {},
      lastUpdatedAt: 0
    };
  }
  if (!Array.isArray(ledger.shadowLab.openOrders)) ledger.shadowLab.openOrders = [];
  if (!Array.isArray(ledger.shadowLab.recentClosed)) ledger.shadowLab.recentClosed = [];
  if (!Array.isArray(ledger.shadowLab.promotedChallengers)) ledger.shadowLab.promotedChallengers = [];
  if (!ledger.shadowLab.byMarket || typeof ledger.shadowLab.byMarket !== 'object') ledger.shadowLab.byMarket = {};
  return ledger.shadowLab;
}

/** อัปเดตผลไม้เงาเข้าสมอง brainBuckets (โครงสร้างเดียวกับตาราง agent_brain_buckets, ใช้ nowMs เพื่อรองรับ Backtest ตาม RULE-28) (28 ธ.ค. 2026 รอบที่ 3) [RULE-17, RULE-25, RULE-28] */
function recordShadowToBrain(ledger, { marketId, planId, sessionWindow, pnlUsd, nowMs = Date.now() }) {
  if (!Array.isArray(ledger.brainBuckets)) ledger.brainBuckets = [];
  const baseMs = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  const key = `${marketId}__${planId}__${sessionWindow}`;
  let bucket = ledger.brainBuckets.find(
    (b) =>
      String(b?.marketId || b?.market_id || '').toUpperCase() === marketId &&
      String(b?.planId || b?.plan_id || '').toUpperCase() === planId &&
      String(b?.sessionWindow || b?.session_window || '') === sessionWindow
  );
  if (!bucket) {
    bucket = {
      bucketKey: key,
      marketId,
      planId,
      sessionWindow,
      trades: 0,
      wins: 0,
      losses: 0,
      winRate: 50,
      netPnlUsd: 0,
      consecutiveLosses: 0,
      learnedBonus: 0,
      quarantined: 0,
      quarantinedUntil: null,
      probation: 0,
      updatedAt: baseMs
    };
    ledger.brainBuckets.push(bucket);
  }
  const isWin = pnlUsd >= 0;
  bucket.trades = Number(bucket.trades || 0) + 1;
  if (isWin) {
    bucket.wins = Number(bucket.wins || 0) + 1;
    bucket.consecutiveLosses = 0;
  } else {
    bucket.losses = Number(bucket.losses || 0) + 1;
    bucket.consecutiveLosses = Number(bucket.consecutiveLosses || 0) + 1;
  }
  bucket.netPnlUsd = Number((Number(bucket.netPnlUsd || 0) + pnlUsd).toFixed(2));
  bucket.winRate = bucket.trades > 0 ? Number(((bucket.wins / bucket.trades) * 100).toFixed(1)) : 50;
  // คำนวณโบนัสจาก Expectancy (Net PnL) ร่วมกับ Win Rate
  bucket.learnedBonus = bucket.netPnlUsd > 0
    ? Number(Math.min(20, 4 + bucket.netPnlUsd / 12).toFixed(2))
    : Number(Math.max(-15, -4 - Math.abs(bucket.netPnlUsd) / 10).toFixed(2));
  // สูตร Quarantine + พัก 60 นาทีให้ตรงกับ brainSyncService.server.ts และ autoBrainRouter.cjs (แพ้ติด 2 ไม้พักทันที — 28 ธ.ค. 2026 รอบที่ 8) [RULE-25, RULE-28]
  const quarantined = !isWin && bucket.trades >= 2 && (bucket.consecutiveLosses >= 2 || (bucket.trades >= 3 && bucket.winRate < 35 && bucket.netPnlUsd < 0));
  bucket.quarantined = quarantined ? 1 : 0;
  bucket.quarantinedUntil = quarantined ? baseMs + 60 * 60_000 : null;
  bucket.updatedAt = baseMs;
  return bucket;
}

/**
 * 1 รอบการทำงานของ Shadow Lab สำหรับ 1 คู่เงิน:
 *   - ปิดไม้เงาที่ชน SL/TP แล้วบันทึกเข้าสมอง + ส่ง callback onSettled เพื่อซิงค์ขึ้น D1 agent_brain_buckets
 *   - เปิดไม้เงาใหม่ครบทั้ง 5 กลยุทธ์หลัก (M1_MICRO_SR, M1_ENGULF_BOUNCE, M5_FULL_BAR, M1_WICK_SWEEP, M5_BREAKOUT_TRAIL) + สูตรท้าชิง (Challenger)
 */
function stepShadowLab(ledger, { marketId, candles = [], livePrice = 0, spread = 0, minStopDist = 0, nowMs = Date.now(), onSettled = null, peakRetraceEnabled = false, slTrailEnabled = false, balance = 0, isCent = false } = {}) {
  const mId = String(marketId || '').toUpperCase();
  const price = Number(livePrice || candles[candles.length - 1]?.close || 0);
  if (!mId || !(price > 0) || candles.length < 30) return ensureShadowState(ledger);

  const state = ensureShadowState(ledger);
  if (!state.byMarket[mId]) {
    state.byMarket[mId] = { settled: 0, wins: 0, losses: 0, netPnlUsd: 0, byPlan: {} };
  }
  const mStat = state.byMarket[mId];
  const sessionWindow = getIctSessionWindow(nowMs);
  const regime = detectMarketRegime(candles);
  const atr = Number(regime.atr || 0);
  if (!(atr > 0)) return state;

  // 1) ตรวจปิดไม้เงาที่เปิดอยู่ของคู่นี้ (ซิงค์ 100% กับเทรดจริง: เช็คไส้ high/low ชน SL/TP + Auto Break-Even + Peak-Retrace + Color Flip + USD จริง) (28 ธ.ค. 2026 รอบที่ 8) [RULE-17, RULE-28]
  const lastCandle = candles[candles.length - 1] || {};
  const lastCandleOpenMs = Date.parse(lastCandle.openTime || lastCandle.time || '') || 0;
  const barHigh = Math.max(price, Number(lastCandle.high || price));
  const barLow = Math.min(price, Number(lastCandle.low || price));
  const lastBarBody = Number(lastCandle.close || price) - Number(lastCandle.open || price);
  const stillOpen = [];
  for (const ord of state.openOrders) {
    if (ord.marketId !== mId) {
      stillOpen.push(ord);
      continue;
    }
    const dir = ord.side === 'BUY' ? 1 : -1;
    const move = (price - ord.entryPrice) * dir;
    // แก้บั๊ก SHADOW_AUTO_BE ปิดเร็วใน 12 วินาที (29 ธ.ค. 2026 รอบที่ 19 Thanaphon Phetsuwan สั่ง):
    // ห้ามนับไส้ high/low ของแท่งเทียนที่เปิดก่อน ord.openedAt เป็น peakMove หรือชน SL/TP เพราะเป็นราคาในอดีตก่อนเปิดไม้ [RULE-17, RULE-28]
    const isPostEntryCandle = lastCandleOpenMs > 0
      ? lastCandleOpenMs >= Number(ord.openedAt || 0)
      : (nowMs - Number(ord.openedAt || 0)) >= 60_000;
    const effHigh = isPostEntryCandle ? barHigh : price;
    const effLow = isPostEntryCandle ? barLow : price;
    const bestBarMove = ((dir > 0 ? effHigh : effLow) - ord.entryPrice) * dir;
    ord.peakMove = Math.max(Number(ord.peakMove || 0), move, bestBarMove);
    const ordAtr = Math.max(Number(ord.atr || atr), 1e-6);
    // Universal Auto Break-Even (29 ธ.ค. 2026 รอบที่ 18 Thanaphon Phetsuwan สั่ง):
    // ซิงค์ให้ตรงกับ Live & Backtest 100% ทุกกลยุทธ์ (ไม่มียกเว้น) — เมื่อวิ่งบวก >= 60% ของระยะ SL หรือกำไรสูงสุด >= $1.00 ให้กันทุนที่ Entry + Spread ทันที [RULE-17, RULE-28]
    const slDist = Math.abs(Number(ord.entryPrice || 0) - Number(ord.sl || 0));
    const usdPerPointBe = SHADOW_USD_PER_POINT_001[mId];
    const peakPnlUsdBe = Number.isFinite(usdPerPointBe)
      ? (ord.peakMove * usdPerPointBe)
      : ((ord.peakMove / Math.max(ordAtr, 1e-6)) * 1.0);
    const hitUniversalBeTrigger = (slDist > 0 && ord.peakMove >= slDist * 0.60) || peakPnlUsdBe >= 1.0;
    const beFloorDist = hitUniversalBeTrigger
      ? Math.max(Number(ord.spread || 0) * 1.2, ordAtr * 0.05)
      : autoBreakEvenFloor(ord.peakMove, ordAtr);
    const hitAutoBe = beFloorDist !== null && move <= beFloorDist;
    const trailFloorDist = slTrailEnabled ? trailFloor(ord.peakMove, ordAtr) : null;
    const hitTrail = slTrailEnabled && trailFloorDist !== null && move <= trailFloorDist;
    const hitPeakRetrace = !hitTrail && !hitAutoBe && peakRetraceEnabled && isPeakExit(ord.peakMove, move, startMoveFor(mId, ordAtr));
    const hitColorFlip = ord.planId === 'M5_FULL_BAR' && ((dir > 0 && lastBarBody < 0) || (dir < 0 && lastBarBody > 0));
    // เช็คชน SL/TP จากทั้งราคาปัจจุบันและไส้แท่งเทียน (high/low) หลังเปิดไม้ เพื่อไม่ให้ข้ามไม้ที่โดนไส้กวาด SL ระหว่างรอบ 15 วินาที (28 ธ.ค. 2026 รอบที่ 8) [RULE-28]
    const hitSl = dir > 0 ? effLow <= ord.sl : effHigh >= ord.sl;
    const hitTp = !hitSl && (dir > 0 ? effHigh >= ord.tp : effLow <= ord.tp);
    const expired = nowMs - ord.openedAt > 30 * 60 * 1000;

    if (hitSl || hitTp || hitAutoBe || hitTrail || hitPeakRetrace || hitColorFlip || expired) {
      // แก้บั๊ก SHADOW_AUTO_BE ติดลบ -$1.02 (29 ธ.ค. 2026 รอบที่ 19): ใช้ราคาจุด SL กันทุน (entryPrice + dir * beFloorDist) เหมือน MT5 Server-side SL จริง [RULE-17, RULE-28]
      if (hitSl) {
        // พักคู่เงินนั้น 1 นาที (60s) หลังโดน SL กันตลาดสะบัด Whipsaw ซิงค์ตรงกับ Live 100% (29 ธ.ค. 2026 รอบที่ 23 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-34]
        if (!state.lastSlAtByMarket || typeof state.lastSlAtByMarket !== 'object') state.lastSlAtByMarket = {};
        state.lastSlAtByMarket[mId] = nowMs;
      }
      const exitPrice = hitSl
        ? ord.sl
        : (hitTp
          ? ord.tp
          : (hitAutoBe
            ? (ord.entryPrice + dir * beFloorDist)
            : (hitTrail
              ? (ord.entryPrice + dir * trailFloorDist)
              : price)));
      const closeReason = hitSl ? 'SHADOW_SL_HIT' : (hitTp ? 'SHADOW_TP_HIT' : (hitAutoBe ? 'SHADOW_AUTO_BE' : (hitTrail ? 'SHADOW_SL_TRAIL' : (hitPeakRetrace ? 'SHADOW_PEAK_RETRACE' : (hitColorFlip ? 'SHADOW_COLOR_FLIP' : 'SHADOW_EXPIRED')))));
      const rawPoints = (exitPrice - ord.entryPrice) * dir - Number(ord.spread || 0);
      // คำนวณ PnL เป็น USD จริงที่ 0.01 lot ตามมูลค่าจริงของแต่ละคู่เงิน (แก้ปัญหาสูตรเดิม * 2.5 ปั่นคะแนน AUDUSD/GBPUSD เกินจริง) (28 ธ.ค. 2026 รอบที่ 8) [RULE-17, RULE-28]
      const usdPerPoint = SHADOW_USD_PER_POINT_001[mId];
      const pnlUsd = Number.isFinite(usdPerPoint)
        ? Number((rawPoints * usdPerPoint).toFixed(2))
        : Number(((rawPoints / Math.max(ord.atr, 1e-6)) * 1.0).toFixed(2));
      // เก็บประวัติไม้เงาที่ปิดล่าสุด (สูงสุด 30 ไม้) พร้อมแท่งเทียนย่อเพื่อกดดูกราฟ Replay บนหน้าเว็บเหมือนไม้จริง (28 ธ.ค. 2026 รอบที่ 11) [RULE-17, RULE-33]
      const compactCandles = candles.slice(-36).map((c) => [
        Math.floor((Date.parse(c.openTime || c.time || '') || nowMs) / 1000),
        Number(c.open || 0),
        Number(c.high || 0),
        Number(c.low || 0),
        Number(c.close || 0)
      ]);
      state.recentClosed.unshift({
        id: ord.id,
        marketId: mId,
        planId: ord.planId,
        side: ord.side,
        entryPrice: ord.entryPrice,
        exitPrice,
        stopLoss: ord.sl,
        takeProfit: ord.tp,
        pnlUsd,
        closeReason,
        openedAt: ord.openedAt,
        closedAt: nowMs,
        holdSeconds: Math.max(1, Math.round((nowMs - Number(ord.openedAt || nowMs)) / 1000)),
        chart: {
          candles: compactCandles,
          lines: { supports: [], resistances: [], trigger: null },
          openedSec: Math.floor(Number(ord.openedAt || nowMs) / 1000),
          closedSec: Math.floor(nowMs / 1000)
        }
      });
      if (state.recentClosed.length > 30) state.recentClosed.length = 30;
      state.totalSettled += 1;
      mStat.settled += 1;
      if (pnlUsd >= 0) {
        state.wins += 1;
        mStat.wins += 1;
      } else {
        state.losses += 1;
        mStat.losses += 1;
      }
      state.netPnlUsd = Number((state.netPnlUsd + pnlUsd).toFixed(2));
      mStat.netPnlUsd = Number((mStat.netPnlUsd + pnlUsd).toFixed(2));
      if (!mStat.byPlan[ord.planId]) mStat.byPlan[ord.planId] = { trades: 0, wins: 0, losses: 0, netPnlUsd: 0 };
      const pStat = mStat.byPlan[ord.planId];
      pStat.trades += 1;
      if (pnlUsd >= 0) pStat.wins += 1;
      else pStat.losses += 1;
      pStat.netPnlUsd = Number((pStat.netPnlUsd + pnlUsd).toFixed(2));

      const shadowPlanKey = ord.planId.startsWith('SHADOW:') ? ord.planId : `SHADOW:${ord.planId}`;
      const updatedBucket = recordShadowToBrain(ledger, {
        marketId: mId,
        planId: shadowPlanKey,
        sessionWindow: ord.sessionWindow || sessionWindow,
        pnlUsd,
        nowMs
      });
      if (typeof onSettled === 'function') {
        try {
          onSettled({
            marketId: mId,
            planId: shadowPlanKey,
            rawPlanId: ord.planId,
            sessionWindow: ord.sessionWindow || sessionWindow,
            pnlUsd,
            closedMs: nowMs
          });
        } catch {
          // ไม่ให้ callback ขัดขวางรอบจำลองเงา
        }
      }
      // เลื่อนขั้นสูตรท้าชิง (Challenger Promotion) เมื่อทำผลงานชนะครบเกณฑ์
      if (
        ord.planId.startsWith('CHALLENGER_') &&
        updatedBucket.trades >= 5 &&
        updatedBucket.winRate >= 60 &&
        updatedBucket.netPnlUsd > 0 &&
        !state.promotedChallengers.includes(`${mId}:${ord.planId}`)
      ) {
        state.promotedChallengers.push(`${mId}:${ord.planId}`);
      }
    } else {
      stillOpen.push(ord);
    }
  }
  state.openOrders = stillOpen;

  // 2) เปิดไม้เงาใหม่ (จำกัด 1 ไม้เงาต่อคู่เงินต่อกลยุทธ์)
  const hasOpen = (planId) => state.openOrders.some((o) => o.marketId === mId && o.planId === planId);
  // กลยุทธ์ละ 1 ไม้เงาต่อแท่ง: ปิดแล้วเปิดซ้ำในแท่งเดิมทำให้สัญญาณเดียวถูกนับหลายครั้งในสมอง (28 ธ.ค. 2026)
  if (!state.lastBar || typeof state.lastBar !== 'object') state.lastBar = {};
  const barKey = String(candles[candles.length - 1]?.openTime ?? candles[candles.length - 1]?.time ?? '');
  const openShadow = (planId, side, sl, tp) => {
    // ขยายเพดาน openOrders เป็น 250 และ lastBar เป็น 400 เพื่อรองรับทุกกลยุทธ์ + ทุก Challenger รันพร้อมกัน (29 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-34]
    if (state.openOrders.length >= 250) return;
    // พักคู่เงินนั้น 1 นาทีหลังโดน SL (ซิงค์ตรงกับ sendBotOrder ของจริง 100%) (29 ธ.ค. 2026 รอบที่ 23) [RULE-34]
    if (nowMs - Number(state.lastSlAtByMarket?.[mId] || 0) < 60_000) return;
    if (planId === 'GLOBAL_BOUNDED_GRID') {
      // ปลดล็อกเฉพาะ GLOBAL_BOUNDED_GRID ให้เปิดซ้อนได้สูงสุด 3 ไม้ต่อคู่เงิน (ห่างกันขั้นละ 0.8 ATR ฝั่งเดียวกัน) (28 ธ.ค. 2026 รอบที่ 13) [RULE-17, RULE-28]
      const gridOpen = state.openOrders.filter((o) => o.marketId === mId && o.planId === planId);
      if (gridOpen.length >= 3) return;
      if (gridOpen.length > 0) {
        const lastGrid = gridOpen[gridOpen.length - 1];
        if (lastGrid.side !== side) return;
        const stepDist = side === 'BUY' ? (lastGrid.entryPrice - price) : (price - lastGrid.entryPrice);
        if (stepDist < atr * 0.8) return;
      }
    } else if (hasOpen(planId)) {
      return;
    }
    if (barKey && state.lastBar[`${mId}|${planId}`] === barKey) return;
    state.lastBar[`${mId}|${planId}`] = barKey;
    const barKeys = Object.keys(state.lastBar);
    if (barKeys.length > 400) {
      for (const oldKey of barKeys.slice(0, barKeys.length - 400)) delete state.lastBar[oldKey];
    }
    const safeSl = clampSlToMarketCap(mId, price, sl, side);
    const minDist = Math.max(0, Number(minStopDist || 0));
    if (minDist > 0 && (Math.abs(price - safeSl) < minDist || Math.abs(tp - price) < minDist)) return;
    // ซิงค์เพดานความเสี่ยง 60% ของ Balance ให้ตรงกับ sendBotOrder ของจริง 100% (29 ธ.ค. 2026 รอบที่ 20 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-34]
    const safeBal = Number(balance || 0);
    if (safeBal > 0) {
      const usdPerPt = SHADOW_USD_PER_POINT_001[mId];
      const estRisk = Number.isFinite(usdPerPt) ? Math.abs(price - safeSl) * usdPerPt : 0;
      const maxRisk = Math.max(isCent ? 150 : 1.5, safeBal * 0.60);
      if (estRisk > maxRisk) return;
    }
    state.openOrders.push({
      id: `${mId}_${planId}_${nowMs}`,
      marketId: mId,
      planId,
      sessionWindow,
      side,
      entryPrice: price,
      sl: safeSl,
      tp,
      peakMove: 0,
      atr,
      spread: Number(spread || 0),
      openedAt: nowMs
    });
  };

  // 2a) เงาของ M1_MICRO_SR
  const levels = microLevels(candles);
  const hit = levels ? microSignal(levels, price, price) : null;
  if (hit) {
    const plan = microPlan(levels, hit, spread, undefined, mId);
    openShadow(MICRO_PLAN_ID, hit.side, plan.sl, plan.tp);
  }

  // 2b) เงาของ M1_ENGULF_BOUNCE และ M5_FULL_BAR ตามทิศแท่งล่าสุด
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  if (last && prev) {
    const lastBody = Number(last.close) - Number(last.open);
    const prevBody = Number(prev.close) - Number(prev.open);
    const lastRange = Math.max(1e-6, Number(last.high) - Number(last.low));
    const upperWick = Number(last.high) - Math.max(Number(last.open), Number(last.close));
    const lowerWick = Math.min(Number(last.open), Number(last.close)) - Number(last.low);

    if (Math.abs(lastBody) > Math.abs(prevBody) * 1.1 && Math.abs(lastBody) > atr * 0.4) {
      const side = lastBody > 0 ? 'BUY' : 'SELL';
      const dir = side === 'BUY' ? 1 : -1;
      // กรองทิศทางตามเทรนด์ใหญ่ (Regime) ให้ไม้เงา M1_ENGULF_BOUNCE ตรงกับ M1_HTF_TREND_FILTER ของเทรดจริง (28 ธ.ค. 2026 รอบที่ 9) [RULE-17, RULE-28]
      const htfBlocksEngulf = (regime.regime === 'TREND_DOWN' && side === 'BUY') || (regime.regime === 'TREND_UP' && side === 'SELL');
      if (!htfBlocksEngulf) {
        openShadow('M1_ENGULF_BOUNCE', side, price - dir * 1.5 * atr, price + dir * 2.0 * atr);
      }
      // บล็อก M5_FULL_BAR ตอนตลาด SIDEWAY ให้ตรงกับ Auto Brain (กันเปิด-ปิดรัว 96 ไม้เสีย Spread สะสม) (29 ธ.ค. 2026 รอบที่ 16) [RULE-17, RULE-28]
      if (regime.regime !== 'SIDEWAY') {
        openShadow('M5_FULL_BAR', side, price - dir * 1.2 * atr, price + dir * 1.8 * atr);
      }

      // 2c) เปิดเงาสูตรท้าชิง (Challenger) ทุกตัวพร้อมกันภายใต้เกณฑ์ความปลอดภัยเดียวกับของจริง เพื่อเก็บสถิติเร็วขึ้น (29 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-34]
      for (const variant of CHALLENGER_VARIANTS) {
        openShadow(variant.id, side, price - dir * variant.slAtr * atr, price + dir * variant.tpAtr * atr);
      }
    }

    // 2d) เงาของ M1_WICK_SWEEP: ไส้ยาวกวาดสภาพคล่อง >= 55% ของแท่ง
    if (lowerWick / lastRange >= 0.55 && lowerWick > atr * 0.35) {
      openShadow('M1_WICK_SWEEP', 'BUY', Number(last.low) - atr * 0.3, price + atr * 1.6);
    } else if (upperWick / lastRange >= 0.55 && upperWick > atr * 0.35) {
      openShadow('M1_WICK_SWEEP', 'SELL', Number(last.high) + atr * 0.3, price - atr * 1.6);
    }

    // 2e) เงาของ M5_BREAKOUT_TRAIL: ทะลุกรอบ High/Low ของ 5 แท่งล่าสุด
    const prev5 = candles.slice(-6, -1);
    if (prev5.length === 5) {
      const hi5 = Math.max(...prev5.map((c) => Number(c.high || 0)));
      const lo5 = Math.min(...prev5.map((c) => Number(c.low || 0)));
      if (price > hi5) {
        openShadow('M5_BREAKOUT_TRAIL', 'BUY', lo5 - atr * 0.25, price + atr * 2.2);
      } else if (price < lo5) {
        openShadow('M5_BREAKOUT_TRAIL', 'SELL', hi5 + atr * 0.25, price - atr * 2.2);
      }
    }
  }

  // 2f) Global Strategy Arena: จำลองกลยุทธ์มาตรฐานโลกทั้ง 8 สูตรพร้อมกันทุกคู่เงิน (28 ธ.ค. 2026 รอบที่ 6) [RULE-17, RULE-28]
  const globalSignals = evaluateAllGlobalStrategies({ marketId: mId, candles, livePrice: price, spread });
  for (const sig of globalSignals) {
    openShadow(sig.planId, sig.side, sig.sl, sig.tp);
  }

  state.lastUpdatedAt = nowMs;
  return state;
}

/**
 * สรุปผล Shadow Lab โดยผสานยอด SHADOW:* จาก aiMemory.buckets (ซิงค์จากตาราง agent_brain_buckets)
 * เพื่อไม่ให้ยอดแสดงผลบนหน้าเว็บรีเซ็ตเป็น 0 ไม้เมื่อเปลี่ยนบัญชีหรือเปิด Session ใหม่ (29 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-19, RULE-23, RULE-25]
 */
function getShadowSummary(ledger, aiMemory = null) {
  const s = ensureShadowState(ledger);
  const perMarket = {};
  for (const [mId, st] of Object.entries(s.byMarket || {})) {
    const openForMarket = s.openOrders.filter((o) => o.marketId === mId);
    const settled = Number(st.settled || 0);
    const wins = Number(st.wins || 0);
    perMarket[mId] = {
      openOrders: openForMarket.map((o) => ({ planId: o.planId, side: o.side, entryPrice: o.entryPrice, sl: o.sl, tp: o.tp, openedAt: o.openedAt })),
      settled,
      wins,
      losses: Number(st.losses || 0),
      winRate: settled > 0 ? Number(((wins / settled) * 100).toFixed(1)) : 0,
      netPnlUsd: Number(st.netPnlUsd || 0),
      byPlan: Object.entries(st.byPlan || {}).map(([planId, p]) => ({
        planId,
        trades: Number(p.trades || 0),
        wins: Number(p.wins || 0),
        losses: Number(p.losses || 0),
        winRate: Number(p.trades || 0) > 0 ? Number(((Number(p.wins || 0) / Number(p.trades || 1)) * 100).toFixed(1)) : 0,
        netPnlUsd: Number(p.netPnlUsd || 0)
      }))
    };
  }
  let totalSettled = Number(s.totalSettled || 0);
  let totalWins = Number(s.wins || 0);
  let totalLosses = Number(s.losses || 0);
  let totalPnl = Number(s.netPnlUsd || 0);
  let winRate = totalSettled > 0 ? Number(((totalWins / totalSettled) * 100).toFixed(1)) : 0;

  // ผสานยอด SHADOW:* จากตาราง agent_brain_buckets (aiMemory.buckets) เมื่อยอด local ของ Session ใหม่ยังน้อยกว่ายอดสะสมบน Cloud Brain
  const buckets = aiMemory?.buckets && typeof aiMemory.buckets === 'object' ? Object.values(aiMemory.buckets) : [];
  if (buckets.length > 0) {
    let brainTrades = 0;
    let brainW = 0;
    let brainL = 0;
    let brainPnl = 0;
    for (const b of buckets) {
      const pId = String(b?.planId || b?.plan_id || '');
      if (!pId.startsWith('SHADOW:')) continue;
      brainTrades += Number(b?.trades || 0);
      brainW += Number(b?.wins || 0);
      brainL += Number(b?.losses || 0);
      brainPnl += Number(b?.netPnlUsd ?? b?.net_pnl_usd ?? 0);
    }
    if (brainTrades > totalSettled) {
      totalSettled = Math.round(brainTrades);
      const effTotal = brainW + brainL;
      winRate = effTotal > 0 ? Number(((brainW / effTotal) * 100).toFixed(1)) : 0;
      totalWins = Math.round(totalSettled * (winRate / 100));
      totalLosses = Math.max(0, totalSettled - totalWins);
      totalPnl = Number(brainPnl.toFixed(2));
    }
  }

  return {
    activeShadowOrders: s.openOrders.length,
    totalSettled,
    wins: totalWins,
    losses: totalLosses,
    winRate,
    netPnlUsd: totalPnl,
    promotedChallengers: s.promotedChallengers.slice(-10),
    recentClosed: (s.recentClosed || []).slice(0, 20),
    perMarket,
    lastUpdatedAt: s.lastUpdatedAt
  };
}

module.exports = {
  CHALLENGER_VARIANTS,
  ensureShadowState,
  stepShadowLab,
  getShadowSummary
};
