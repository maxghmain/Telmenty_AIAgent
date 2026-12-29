/**
 * ============================================================================
 * คลังกลยุทธ์มาตรฐานโลก (electron/globalStrategies.cjs) — Global Strategy Arena
 * ============================================================================
 * บริบททางธุรกิจ:
 *   รวม 8 กลยุทธ์ยอดนิยมระดับโลกที่ครอบคลุมทุกสภาวะตลาด (Trend, Sideway/Mean Reversion, Breakout/Volatility)
 *   ให้ Shadow Lab จำลองคู่ขนานพร้อมกันทุกคู่เงิน แล้วให้ Auto Brain คัดตัวที่ทำผลงานดีที่สุด ณ เวลานั้น
 *   มาเปิดออเดอร์จริงทันที โดยใช้ฟังก์ชันคำนวณสัญญาณ + SL/TP เดียวกัน 100% ทั้ง Live, Shadow และ Backtest [RULE-28]
 *
 *   ตารางที่เกี่ยวข้อง: agent_brain_buckets (บันทึกสถิติ SHADOW:GLOBAL_* และ GLOBAL_* แยกตามคู่เงินและช่วงเวลา)
 *                      agent_trade_orders (คอลัมน์ plan_used = GLOBAL_*, mfe_points, mae_points)
 * (28 ธ.ค. 2026 รอบที่ 6 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-25, RULE-28]
 */
'use strict';

const { MAX_SL_DIST_BY_MARKET } = require('./breakoutTrail.cjs');

/** เมตาดาต้าของ 8 กลยุทธ์มาตรฐานโลก ใช้ร่วมกันใน autoBrainRouter, shadowLab และ tradingEngine */
const GLOBAL_STRATEGY_META = {
  globalEmaPullback: { planId: 'GLOBAL_EMA_PULLBACK', labelTh: '📈 EMA 9/21 Pullback', style: 'TREND_PULLBACK', regimes: ['TREND_UP', 'TREND_DOWN'] },
  globalMacdCross: { planId: 'GLOBAL_MACD_CROSS', labelTh: '⚡ MACD Momentum', style: 'TREND_MOMENTUM', regimes: ['TREND_UP', 'TREND_DOWN', 'HIGH_VOL'] },
  globalSupertrend: { planId: 'GLOBAL_SUPERTREND', labelTh: '🧭 Supertrend ATR', style: 'TREND_FOLLOW', regimes: ['TREND_UP', 'TREND_DOWN', 'HIGH_VOL'] },
  globalRsiReversal: { planId: 'GLOBAL_RSI_REVERSAL', labelTh: '🔄 RSI(14) กลับตัว', style: 'MEAN_REVERSION', regimes: ['SIDEWAY'] },
  globalBbRevert: { planId: 'GLOBAL_BB_REVERT', labelTh: '🎯 BB(20,2) ดีดกรอบ', style: 'MEAN_REVERSION', regimes: ['SIDEWAY'] },
  globalVwapRevert: { planId: 'GLOBAL_VWAP_REVERT', labelTh: '⚖️ VWAP ดึงกลับ', style: 'MEAN_REVERSION', regimes: ['SIDEWAY', 'HIGH_VOL'] },
  globalDonchian: { planId: 'GLOBAL_DONCHIAN_BREAK', labelTh: '🐢 Donchian 20 เต่า', style: 'BREAKOUT', regimes: ['TREND_UP', 'TREND_DOWN', 'HIGH_VOL'] },
  globalBbSqueeze: { planId: 'GLOBAL_BB_SQUEEZE', labelTh: '💥 BB Squeeze ระเบิด', style: 'VOL_BREAKOUT', regimes: ['SIDEWAY', 'HIGH_VOL', 'TREND_UP', 'TREND_DOWN'] },
  // เพิ่ม 3 กลยุทธ์รอบที่ 12: M15 Trend Pullback, ICT Liquidity Sweep + FVG, และ Bounded Sideway Grid (ไม่เบิ้ล Martingale) (28 ธ.ค. 2026 รอบที่ 12) [RULE-17, RULE-28]
  globalM15Pullback: { planId: 'GLOBAL_M15_PULLBACK', labelTh: '🌊 M15 Trend Pullback', style: 'MTF_PULLBACK', regimes: ['TREND_UP', 'TREND_DOWN'] },
  globalIctSweepFvg: { planId: 'GLOBAL_ICT_SWEEP_FVG', labelTh: '🧲 ICT Sweep + FVG', style: 'LIQUIDITY_RECLAIM', regimes: ['SIDEWAY', 'HIGH_VOL', 'TREND_UP', 'TREND_DOWN'] },
  globalBoundedGrid: { planId: 'GLOBAL_BOUNDED_GRID', labelTh: '🧱 Bounded Sideway Grid', style: 'SIDEWAY_GRID', regimes: ['SIDEWAY'] },
  // เพิ่ม 2 กลยุทธ์ลูกผสมรอบที่ 22 จากสถิติ Top 5 D1 + Momentum Guard + Spread-to-SL Guard (29 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-28, RULE-34]
  hybridBbSweepRr2: { planId: 'HYBRID_BB_SWEEP_RR2', labelTh: '💎 Hybrid BB + Sweep RR2', style: 'CONFLUENCE_REVERSAL', regimes: ['SIDEWAY', 'HIGH_VOL'] },
  hybridSrSweepFvg: { planId: 'HYBRID_SR_SWEEP_FVG', labelTh: '🛡️ Hybrid S/R + Sweep FVG', style: 'CONFLUENCE_REVERSAL', regimes: ['SIDEWAY', 'HIGH_VOL', 'TREND_UP', 'TREND_DOWN'] }
};

const GLOBAL_PLAN_IDS = Object.values(GLOBAL_STRATEGY_META).map((m) => m.planId);
const GLOBAL_PLAN_SET = new Set(GLOBAL_PLAN_IDS);

function emaSeries(values, period) {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i += 1) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcAtr(candles, period = 14) {
  if (!Array.isArray(candles) || candles.length < 2) return 0;
  const slice = candles.slice(-(period + 1));
  let sum = 0;
  let count = 0;
  for (let i = 1; i < slice.length; i += 1) {
    const h = Number(slice[i].high || 0);
    const l = Number(slice[i].low || 0);
    const pc = Number(slice[i - 1].close || 0);
    const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    if (tr > 0) { sum += tr; count += 1; }
  }
  return count > 0 ? sum / count : 0;
}

function calcRsi(closes, period = 14) {
  if (closes.length < period + 2) return 50;
  let gains = 0;
  let losses = 0;
  const start = closes.length - period - 1;
  for (let i = start + 1; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gains += diff;
    else losses -= diff;
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss <= 1e-12) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function calcBollinger(closes, period = 20, mult = 2) {
  if (closes.length < period) return null;
  const slice = closes.slice(-period);
  const mean = slice.reduce((s, v) => s + v, 0) / period;
  const variance = slice.reduce((s, v) => s + (v - mean) ** 2, 0) / period;
  const std = Math.sqrt(variance);
  return { mid: mean, upper: mean + mult * std, lower: mean - mult * std, std, width: mean > 0 ? (2 * mult * std) / mean : 0 };
}

function calcVwap(candles, lookback = 30) {
  const slice = candles.slice(-lookback);
  let pv = 0;
  let volSum = 0;
  for (const c of slice) {
    const tp = (Number(c.high || 0) + Number(c.low || 0) + Number(c.close || 0)) / 3;
    const v = Math.max(1, Number(c.volume || c.tickVolume || 1));
    pv += tp * v;
    volSum += v;
  }
  return volSum > 0 ? pv / volSum : 0;
}

/**
 * สร้างแผน SL/TP ที่ปลอดภัย (คุมเพดาน SL รายคู่เงิน + TP ไปถึงได้จริง 1.8–2.4 ATR)
 * (28 ธ.ค. 2026 รอบที่ 6) [RULE-17, RULE-28]
 */
function buildSafeStops({ marketId, side, price, atr, slAtr = 1.4, tpAtr = 2.0, spread = 0 }) {
  const dir = side === 'BUY' ? 1 : -1;
  const mId = String(marketId || '').toUpperCase();
  const maxSl = MAX_SL_DIST_BY_MARKET[mId];
  let slDist = Math.max(atr * slAtr, Number(spread || 0) * 2.5, 1e-6);
  if (Number.isFinite(maxSl) && maxSl > 0) slDist = Math.min(slDist, maxSl);
  const tpDist = Math.max(atr * Math.min(tpAtr, 2.5), slDist * 1.15);
  return {
    sl: Number((price - dir * slDist).toFixed(6)),
    tp: Number((price + dir * tpDist).toFixed(6)),
    slDist,
    tpDist
  };
}

/**
 * ประเมินสัญญาณของกลยุทธ์มาตรฐานโลก 1 ตัว จากแท่งเทียนล่าสุด
 * คืนค่า null (ยังไม่เข้าเงื่อนไข) หรือ { planId, side, sl, tp, reason }
 */
function evaluateGlobalStrategy(planId, { marketId, candles = [], livePrice = 0, spread = 0 } = {}) {
  if (!Array.isArray(candles) || candles.length < 35) return null;
  const bars = candles.slice(-80);
  const closes = bars.map((c) => Number(c.close || 0));
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2];
  const price = Number(livePrice || last.close || 0);
  const atr = calcAtr(bars, 14);
  if (!(price > 0) || !(atr > 0)) return null;

  const lastBody = Number(last.close) - Number(last.open);
  const prevBody = Number(prev.close) - Number(prev.open);

  // 1) GLOBAL_EMA_PULLBACK: เทรนด์ EMA9 > EMA21 ย่อแตะ EMA9/21 แล้วปิดแท่งเขียว (และกลับกันฝั่ง SELL)
  if (planId === 'GLOBAL_EMA_PULLBACK') {
    const e9 = emaSeries(closes, 9);
    const e21 = emaSeries(closes, 21);
    const cur9 = e9[e9.length - 1];
    const cur21 = e21[e21.length - 1];
    if (cur9 > cur21 + atr * 0.15 && Number(last.low) <= cur9 + atr * 0.15 && lastBody > atr * 0.2 && price > cur9) {
      const stops = buildSafeStops({ marketId, side: 'BUY', price, atr, slAtr: 1.3, tpAtr: 2.1, spread });
      return { planId, side: 'BUY', ...stops, reason: 'EMA 9/21 Pullback ขาขึ้นดีดตัว' };
    }
    if (cur9 < cur21 - atr * 0.15 && Number(last.high) >= cur9 - atr * 0.15 && lastBody < -atr * 0.2 && price < cur9) {
      const stops = buildSafeStops({ marketId, side: 'SELL', price, atr, slAtr: 1.3, tpAtr: 2.1, spread });
      return { planId, side: 'SELL', ...stops, reason: 'EMA 9/21 Pullback ขาลงดีดตัว' };
    }
    return null;
  }

  // 2) GLOBAL_MACD_CROSS: MACD(12,26,9) Histogram ตัดข้าม 0
  if (planId === 'GLOBAL_MACD_CROSS') {
    const e12 = emaSeries(closes, 12);
    const e26 = emaSeries(closes, 26);
    const macd = e12.map((v, i) => v - e26[i]);
    const sig = emaSeries(macd, 9);
    const hCur = macd[macd.length - 1] - sig[sig.length - 1];
    const hPrev = macd[macd.length - 2] - sig[sig.length - 2];
    if (hPrev <= 0 && hCur > 0 && lastBody > 0) {
      const stops = buildSafeStops({ marketId, side: 'BUY', price, atr, slAtr: 1.4, tpAtr: 2.2, spread });
      return { planId, side: 'BUY', ...stops, reason: 'MACD Histogram ตัดขึ้นเหนือ 0' };
    }
    if (hPrev >= 0 && hCur < 0 && lastBody < 0) {
      const stops = buildSafeStops({ marketId, side: 'SELL', price, atr, slAtr: 1.4, tpAtr: 2.2, spread });
      return { planId, side: 'SELL', ...stops, reason: 'MACD Histogram ตัดลงต่ำกว่า 0' };
    }
    return null;
  }

  // 3) GLOBAL_SUPERTREND: กลับทิศ Supertrend (Mid ± 2.0 ATR)
  if (planId === 'GLOBAL_SUPERTREND') {
    const prevMid = (Number(prev.high) + Number(prev.low)) / 2;
    const upperBand = prevMid + 2.0 * atr;
    const lowerBand = prevMid - 2.0 * atr;
    if (Number(prev.close) <= upperBand && price > upperBand && lastBody > atr * 0.25) {
      const stops = buildSafeStops({ marketId, side: 'BUY', price, atr, slAtr: 1.5, tpAtr: 2.3, spread });
      return { planId, side: 'BUY', ...stops, reason: 'Supertrend Flip ขาขึ้น' };
    }
    if (Number(prev.close) >= lowerBand && price < lowerBand && lastBody < -atr * 0.25) {
      const stops = buildSafeStops({ marketId, side: 'SELL', price, atr, slAtr: 1.5, tpAtr: 2.3, spread });
      return { planId, side: 'SELL', ...stops, reason: 'Supertrend Flip ขาลง' };
    }
    return null;
  }

  // 4) GLOBAL_RSI_REVERSAL: RSI(14) < 30 แล้วแท่งล่าสุดปิดเขียวกลับตัว (หรือ > 70 ปิดแดงกลับตัว)
  if (planId === 'GLOBAL_RSI_REVERSAL') {
    const prevRsi = calcRsi(closes.slice(0, -1), 14);
    const curRsi = calcRsi(closes, 14);
    if (prevRsi < 32 && curRsi > prevRsi && lastBody > atr * 0.15) {
      const stops = buildSafeStops({ marketId, side: 'BUY', price, atr, slAtr: 1.3, tpAtr: 1.9, spread });
      return { planId, side: 'BUY', ...stops, reason: `RSI(${prevRsi.toFixed(0)}) Oversold กลับตัวขึ้น` };
    }
    if (prevRsi > 68 && curRsi < prevRsi && lastBody < -atr * 0.15) {
      const stops = buildSafeStops({ marketId, side: 'SELL', price, atr, slAtr: 1.3, tpAtr: 1.9, spread });
      return { planId, side: 'SELL', ...stops, reason: `RSI(${prevRsi.toFixed(0)}) Overbought กลับตัวลง` };
    }
    return null;
  }

  // 5) GLOBAL_BB_REVERT: ราคาแตะ/ทะลุขอบ Bollinger(20,2) แล้วดีดกลับเข้ากรอบ
  if (planId === 'GLOBAL_BB_REVERT') {
    const bb = calcBollinger(closes.slice(0, -1), 20, 2);
    if (!bb) return null;
    if (Number(last.low) <= bb.lower && price > bb.lower && lastBody > 0) {
      const stops = buildSafeStops({ marketId, side: 'BUY', price, atr, slAtr: 1.25, tpAtr: 1.85, spread });
      return { planId, side: 'BUY', ...stops, reason: 'Bollinger Lower Band ดีดกลับเข้ากรอบ' };
    }
    if (Number(last.high) >= bb.upper && price < bb.upper && lastBody < 0) {
      const stops = buildSafeStops({ marketId, side: 'SELL', price, atr, slAtr: 1.25, tpAtr: 1.85, spread });
      return { planId, side: 'SELL', ...stops, reason: 'Bollinger Upper Band ดีดกลับเข้ากรอบ' };
    }
    return null;
  }

  // 6) GLOBAL_VWAP_REVERT: ราคาฉีกห่างจาก VWAP เกิน 1.4 ATR แล้วเกิดแท่งกลับตัวเข้าหา VWAP
  if (planId === 'GLOBAL_VWAP_REVERT') {
    const vwap = calcVwap(bars, 30);
    if (!(vwap > 0)) return null;
    if (Number(prev.close) < vwap - 1.4 * atr && lastBody > atr * 0.2 && prevBody < 0) {
      const stops = buildSafeStops({ marketId, side: 'BUY', price, atr, slAtr: 1.3, tpAtr: 1.9, spread });
      return { planId, side: 'BUY', ...stops, reason: 'ราคาต่ำกว่า VWAP เกิน 1.4 ATR ดีดกลับ' };
    }
    if (Number(prev.close) > vwap + 1.4 * atr && lastBody < -atr * 0.2 && prevBody > 0) {
      const stops = buildSafeStops({ marketId, side: 'SELL', price, atr, slAtr: 1.3, tpAtr: 1.9, spread });
      return { planId, side: 'SELL', ...stops, reason: 'ราคาสูงกว่า VWAP เกิน 1.4 ATR ดึงกลับ' };
    }
    return null;
  }

  // 7) GLOBAL_DONCHIAN_BREAK: สูตรเต่า (Turtle) ทะลุ High/Low 20 แท่งก่อนหน้า
  if (planId === 'GLOBAL_DONCHIAN_BREAK') {
    const prev20 = bars.slice(-21, -1);
    const hi20 = Math.max(...prev20.map((c) => Number(c.high || 0)));
    const lo20 = Math.min(...prev20.map((c) => Number(c.low || 0)));
    if (price > hi20 && lastBody > 0) {
      const stops = buildSafeStops({ marketId, side: 'BUY', price, atr, slAtr: 1.5, tpAtr: 2.4, spread });
      return { planId, side: 'BUY', ...stops, reason: 'Donchian 20 ทะลุแนวต้านขาขึ้น' };
    }
    if (price < lo20 && lastBody < 0) {
      const stops = buildSafeStops({ marketId, side: 'SELL', price, atr, slAtr: 1.5, tpAtr: 2.4, spread });
      return { planId, side: 'SELL', ...stops, reason: 'Donchian 20 ทะลุแนวรับขาลง' };
    }
    return null;
  }

  // 8) GLOBAL_BB_SQUEEZE: กรอบ BB แคบ (บีบตัว) แล้วแท่งล่าสุดระเบิดทะลุขอบพร้อมบอดี้แรง
  if (planId === 'GLOBAL_BB_SQUEEZE') {
    const bbPrev = calcBollinger(closes.slice(0, -1), 20, 2);
    const bbOlder = calcBollinger(closes.slice(0, -11), 20, 2);
    if (!bbPrev || !bbOlder) return null;
    const squeezed = bbPrev.width < bbOlder.width * 0.85;
    if (squeezed && price > bbPrev.upper && lastBody > atr * 0.35) {
      const stops = buildSafeStops({ marketId, side: 'BUY', price, atr, slAtr: 1.35, tpAtr: 2.3, spread });
      return { planId, side: 'BUY', ...stops, reason: 'BB Squeeze ระเบิดทะลุบน' };
    }
    if (squeezed && price < bbPrev.lower && lastBody < -atr * 0.35) {
      const stops = buildSafeStops({ marketId, side: 'SELL', price, atr, slAtr: 1.35, tpAtr: 2.3, spread });
      return { planId, side: 'SELL', ...stops, reason: 'BB Squeeze ระเบิดทะลุล่าง' };
    }
    return null;
  }

  // 9) GLOBAL_M15_PULLBACK: เทรนด์ภาพใหญ่ (EMA20 vs EMA50) ชัดเจน + แท่ง M1 ย่อแตะ EMA9 แล้วดีดกลับตามเทรนด์ใหญ่ (28 ธ.ค. 2026 รอบที่ 12) [RULE-17, RULE-28]
  if (planId === 'GLOBAL_M15_PULLBACK') {
    const e9 = emaSeries(closes, 9);
    const e20 = emaSeries(closes, 20);
    const e50 = emaSeries(closes, 50);
    const cur9 = e9[e9.length - 1];
    const cur20 = e20[e20.length - 1];
    const cur50 = e50[e50.length - 1];
    if (cur20 > cur50 + atr * 0.35 && Number(last.low) <= cur9 + atr * 0.1 && lastBody > atr * 0.25 && price > cur9) {
      const stops = buildSafeStops({ marketId, side: 'BUY', price, atr, slAtr: 1.25, tpAtr: 2.2, spread });
      return { planId, side: 'BUY', ...stops, reason: 'M15 เทรนด์ขาขึ้นชัด + M1 ย่อแตะ EMA9 ดีดกลับ' };
    }
    if (cur20 < cur50 - atr * 0.35 && Number(last.high) >= cur9 - atr * 0.1 && lastBody < -atr * 0.25 && price < cur9) {
      const stops = buildSafeStops({ marketId, side: 'SELL', price, atr, slAtr: 1.25, tpAtr: 2.2, spread });
      return { planId, side: 'SELL', ...stops, reason: 'M15 เทรนด์ขาลงชัด + M1 เด้งแตะ EMA9 ทุบต่อ' };
    }
    return null;
  }

  // 10) GLOBAL_ICT_SWEEP_FVG: กวาดสภาพคล่องทะลุ High/Low 15 แท่งก่อนหน้าแล้วดึงปิดกลับเข้ากรอบพร้อมแรงปฏิเสธ (28 ธ.ค. 2026 รอบที่ 12) [RULE-17, RULE-28]
  if (planId === 'GLOBAL_ICT_SWEEP_FVG') {
    const prev15 = bars.slice(-16, -1);
    if (prev15.length < 15) return null;
    const hi15 = Math.max(...prev15.map((c) => Number(c.high || 0)));
    const lo15 = Math.min(...prev15.map((c) => Number(c.low || 0)));
    if (Number(last.low) < lo15 && price > lo15 && lastBody > atr * 0.2) {
      const stops = buildSafeStops({ marketId, side: 'BUY', price, atr, slAtr: 1.3, tpAtr: 2.3, spread });
      return { planId, side: 'BUY', ...stops, reason: 'ICT กวาด Low 15 แท่งแล้วดึงกลับเข้ากรอบ (Sweep BUY)' };
    }
    if (Number(last.high) > hi15 && price < hi15 && lastBody < -atr * 0.2) {
      const stops = buildSafeStops({ marketId, side: 'SELL', price, atr, slAtr: 1.3, tpAtr: 2.3, spread });
      return { planId, side: 'SELL', ...stops, reason: 'ICT กวาด High 15 แท่งแล้วดึงกลับเข้ากรอบ (Sweep SELL)' };
    }
    return null;
  }

  // 11) GLOBAL_BOUNDED_GRID: กริดปลอดภัยเฉพาะตลาด Sideway (EMA9-EMA21 แคบ < 0.45 ATR) เก็บสั้นกรอบ 20 แท่ง + SL ตายตัว ไม่เบิ้ล Martingale (28 ธ.ค. 2026 รอบที่ 12) [RULE-17, RULE-28]
  if (planId === 'GLOBAL_BOUNDED_GRID') {
    const e9 = emaSeries(closes, 9);
    const e21 = emaSeries(closes, 21);
    const flatTrend = Math.abs(e9[e9.length - 1] - e21[e21.length - 1]) <= atr * 0.45;
    if (!flatTrend) return null;
    const prev20 = bars.slice(-21, -1);
    const hi20 = Math.max(...prev20.map((c) => Number(c.high || 0)));
    const lo20 = Math.min(...prev20.map((c) => Number(c.low || 0)));
    const range20 = Math.max(1e-6, hi20 - lo20);
    const posInRange = (price - lo20) / range20;
    if (posInRange <= 0.22 && lastBody > 0) {
      const stops = buildSafeStops({ marketId, side: 'BUY', price, atr, slAtr: 1.35, tpAtr: 1.35, spread });
      return { planId, side: 'BUY', ...stops, reason: 'Bounded Sideway Grid โซนล่างกรอบ 20 แท่ง (ไม่เบิ้ล Lot)' };
    }
    if (posInRange >= 0.78 && lastBody < 0) {
      const stops = buildSafeStops({ marketId, side: 'SELL', price, atr, slAtr: 1.35, tpAtr: 1.35, spread });
      return { planId, side: 'SELL', ...stops, reason: 'Bounded Sideway Grid โซนบนกรอบ 20 แท่ง (ไม่เบิ้ล Lot)' };
    }
    return null;
  }

  // 12) HYBRID_BB_SWEEP_RR2: ขอบ BB(20,2) + ไส้กวาดกลับตัว >= 45% + RR 2.0 + Momentum Guard + Spread-to-SL Guard (29 ธ.ค. 2026 รอบที่ 22) [RULE-17, RULE-28, RULE-34]
  if (planId === 'HYBRID_BB_SWEEP_RR2') {
    const bb = calcBollinger(closes, 20, 2);
    if (!bb || bars.length < 5) return null;
    const h = Number(last.high || price);
    const l = Number(last.low || price);
    const o = Number(last.open || price);
    const c = Number(last.close || price);
    const barRange = Math.max(1e-6, h - l);
    const lowerWick = Math.min(o, c) - l;
    const upperWick = h - Math.max(o, c);
    // Momentum Guard: ห้ามสวนถ้า 3 แท่งล่าสุดพุ่งทางเดียวกันแรงเกิน 2.5 ATR
    const disp3 = c - Number(bars[bars.length - 4]?.open || o);
    if (l <= bb.lower && price > bb.lower && (lowerWick / barRange) >= 0.45 && disp3 > -atr * 2.5) {
      const rawSlDist = Math.max(atr * 0.6, (price - l) + atr * 0.2);
      if (spread > 0 && spread > rawSlDist * 0.25) return null;
      const stops = buildSafeStops({ marketId, side: 'BUY', price, atr, slAtr: rawSlDist / atr, tpAtr: (rawSlDist * 2.0) / atr, spread });
      if (spread > 0 && spread > Math.abs(price - stops.sl) * 0.25) return null;
      return { planId, side: 'BUY', ...stops, reason: 'Hybrid BB ล่าง + ไส้กวาดกลับตัว >= 45% (RR 2.0)' };
    }
    if (h >= bb.upper && price < bb.upper && (upperWick / barRange) >= 0.45 && disp3 < atr * 2.5) {
      const rawSlDist = Math.max(atr * 0.6, (h - price) + atr * 0.2);
      if (spread > 0 && spread > rawSlDist * 0.25) return null;
      const stops = buildSafeStops({ marketId, side: 'SELL', price, atr, slAtr: rawSlDist / atr, tpAtr: (rawSlDist * 2.0) / atr, spread });
      if (spread > 0 && spread > Math.abs(price - stops.sl) * 0.25) return null;
      return { planId, side: 'SELL', ...stops, reason: 'Hybrid BB บน + ไส้กวาดกลับตัว >= 45% (RR 2.0)' };
    }
    return null;
  }

  // 13) HYBRID_SR_SWEEP_FVG: ไส้กวาดหลุดแนวรับ/ต้านย่อย 12 แท่งแล้วปิดกลับเข้ากรอบพร้อมแรงส่ง + RR 2.0 + Momentum/Spread Guard (29 ธ.ค. 2026 รอบที่ 22) [RULE-17, RULE-28, RULE-34]
  if (planId === 'HYBRID_SR_SWEEP_FVG') {
    const prev12 = bars.slice(-13, -1);
    if (prev12.length < 12) return null;
    const res12 = Math.max(...prev12.map((x) => Number(x.high || 0)));
    const sup12 = Math.min(...prev12.map((x) => Number(x.low || 0)));
    const h = Number(last.high || price);
    const l = Number(last.low || price);
    const o = Number(last.open || price);
    const c = Number(last.close || price);
    const disp3 = c - Number(bars[bars.length - 4]?.open || o);
    if (l < sup12 && price > sup12 && lastBody > atr * 0.25 && disp3 > -atr * 2.5) {
      const rawSlDist = Math.max(atr * 0.65, (price - l) + atr * 0.2);
      if (spread > 0 && spread > rawSlDist * 0.25) return null;
      const stops = buildSafeStops({ marketId, side: 'BUY', price, atr, slAtr: rawSlDist / atr, tpAtr: (rawSlDist * 2.0) / atr, spread });
      if (spread > 0 && spread > Math.abs(price - stops.sl) * 0.25) return null;
      return { planId, side: 'BUY', ...stops, reason: 'Hybrid กวาดแนวรับย่อย 12 แท่ง + แรงส่งกลับตัว (RR 2.0)' };
    }
    if (h > res12 && price < res12 && lastBody < -atr * 0.25 && disp3 < atr * 2.5) {
      const rawSlDist = Math.max(atr * 0.65, (h - price) + atr * 0.2);
      if (spread > 0 && spread > rawSlDist * 0.25) return null;
      const stops = buildSafeStops({ marketId, side: 'SELL', price, atr, slAtr: rawSlDist / atr, tpAtr: (rawSlDist * 2.0) / atr, spread });
      if (spread > 0 && spread > Math.abs(price - stops.sl) * 0.25) return null;
      return { planId, side: 'SELL', ...stops, reason: 'Hybrid กวาดแนวต้านย่อย 12 แท่ง + แรงส่งกลับตัว (RR 2.0)' };
    }
    return null;
  }

  return null;
}

/** รันประเมินครบทั้ง 8 กลยุทธ์มาตรฐานโลกพร้อมกัน (ใช้ใน Shadow Lab) */
function evaluateAllGlobalStrategies(params) {
  const results = [];
  for (const planId of GLOBAL_PLAN_IDS) {
    const sig = evaluateGlobalStrategy(planId, params);
    if (sig) results.push(sig);
  }
  return results;
}

module.exports = {
  GLOBAL_STRATEGY_META,
  GLOBAL_PLAN_IDS,
  GLOBAL_PLAN_SET,
  evaluateGlobalStrategy,
  evaluateAllGlobalStrategies,
  buildSafeStops
};
