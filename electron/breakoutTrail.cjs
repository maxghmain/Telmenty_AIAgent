/**
 * กฎแท่ง 5 นาที (ใช้กับทุกคู่เงิน 21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง): ทะลุไส้แท่งก่อนหน้า กลับฝั่งเมื่อทะลุอีกด้าน ปิดเมื่อกำไรย่อจากยอด 30%
 * (20 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
 * ขาดทุนสะสมไว้ ทยอยกู้คืนด้วยกำไรทีละไม้ เมื่อคืนครบและมีกำไรจึงพักรอราคาถึงแนวรับ (Buy) หรือแนวต้าน (Sell) ก่อนใช้กฎ 5 นาทีต่อ
 * เทรดจริงและ Backtest ใช้ฟังก์ชันชุดนี้ร่วมกัน
 * SL/TP ที่โบรกเกอร์เป็นตัวกันเหนียวตอนโปรแกรมปิดหรือบอทล่ม การปิดปกติโปรแกรมเป็นคนสั่ง
 */
'use strict';

const BREAKOUT_CONFIG = {
  markets: ['BTCUSD', 'XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD'],
  barMs: 300_000,
  atrBars: 14,
  bufferAtr: 0.1, // ต้องพ้นไส้แท่งก่อนหน้าเท่านี้
  startMove: 500, // BTC: ราคาวิ่งเข้าทางเท่านี้จึงเริ่มจับยอด (0.01 lot = 5 USD) (20 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
  startAtr: 1.0, // คู่อื่น: เริ่มจับยอดเมื่อวิ่งเข้าทาง 1 เท่าของแท่ง 5 นาที (22 ธ.ค. 2026)
  // กลับมาตัดกำไรแบบเดิม: ย่อ 30% หลังถึงเกณฑ์จับยอด (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง ยกเลิกแบบย่อ 50% ทันที ปิดไม้ไวเกินไป)
  retrace: 0.3,
  sideBars: 12, // ตลาดแคบ: ดูแท่ง 5 นาทีที่ปิดแล้ว 12 แท่ง
  sideEfficiency: 0.3, // ระยะสุทธิ / ระยะที่วิ่งรวม ต่ำกว่านี้คือกราฟไม่ไปไหน
  bearsPeriod: 13, // Bears Power M1 = Low แท่ง M1 ที่ปิดล่าสุด − EMA13 ของราคาปิด
  // แรง Bear ถึงค่านี้เปิดได้แค่ Sell แยกตามคู่ คู่ที่ไม่มีค่าไม่กรอง เลือกจากระดับที่เกิดบ่อยและราคาลงต่อเฉลี่ยมากสุด
  // (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง เดิม -1 ทุกคู่ แล้วทอง -2 ก่อนลดเป็น -1.4)
  bearsSellOnly: { XAUUSD: -1.4, BTCUSD: -50 },
  trailStartAtr: 2, // เลื่อน SL (สวิตช์): กำไรวิ่งถึง 2 แท่ง M5 จึงเริ่ม
  trailGapAtr: 2, // ตามห่างยอดกำไรเท่านี้
  trailLockAtr: 0.05, // กันหน้าทุน: ล็อกกำไรอย่างน้อยเท่านี้
  stopAtr: 1, // SL กันเหนียวอยู่เลยจุดกลับฝั่งออกไปเท่านี้
  targetAtr: 5, // TP กันเหนียวห่างจากราคา
  pushAtr: 2, // ราคาเข้าใกล้ TP เท่านี้ให้เลื่อน TP ออก
  moveAtr: 0.1 // ขยับ SL ทีละอย่างน้อยเท่านี้ ไม่ยิง Modify ถี่
};

/**
 * เพดานระยะ SL สูงสุดต่อคู่เงิน (กันโดนไม้เดียว -$8 บน 0.01 lot ทอง เมื่อ ATR พุ่ง) (28 ธ.ค. 2026 รอบที่ 5) [RULE-17, RULE-28]
 * กว้างพอไม่โดนไส้สบัดปกติ (~1.5-2.0 M1 ATR) แต่คุมขาดทุนไม่ให้กลบกำไรหลายไม้
 */
const MAX_SL_DIST_BY_MARKET = Object.freeze({
  XAUUSD: 3.5,    // -$3.50 ที่ 0.01 lot
  BTCUSD: 350,    // -$3.50 ที่ 0.01 lot
  USDJPY: 0.35,   // ~-$2.20 ที่ 0.01 lot
  EURUSD: 0.0025, // -$2.50 ที่ 0.01 lot
  GBPUSD: 0.0030, // -$3.00 ที่ 0.01 lot
  AUDUSD: 0.0025, // -$2.50 ที่ 0.01 lot
  ETHUSD: 25,
  SOLUSD: 2.0
});

/** จำกัดระยะ SL ไม่ให้กว้างเกินเพดานของคู่เงินนั้น (ไม่คลาย SL ที่แคบกว่าอยู่แล้ว และเคารพ minDist ของโบรกเกอร์) */
function clampSlToMarketCap({ side, entryPrice, sl, marketId = '', minDist = 0, digits = null }) {
  const cap = MAX_SL_DIST_BY_MARKET[String(marketId || '').toUpperCase()];
  if (!(cap > 0) || !(entryPrice > 0) || !(sl > 0)) return sl;
  const dir = side === 'BUY' ? 1 : -1;
  const maxDist = Math.max(cap, Number(minDist || 0));
  const curDist = (entryPrice - sl) * dir;
  if (!(curDist > maxDist)) return sl;
  const clamped = entryPrice - dir * maxDist;
  return Number.isFinite(digits) && digits !== null ? Number(clamped.toFixed(digits)) : clamped;
}

/**
 * กันหน้าทุนอัตโนมัติ (Auto Break-Even) สำหรับ Auto Brain:
 * เมื่อกำไรวิ่งเกิน 0.5 ATR (เช่น ทองบวก +$2.00 บน 0.01 lot) ล็อก SL ไว้ที่หน้าทุน +0.05 ATR กันพลิกกลับมาโดน SL เต็ม
 * (28 ธ.ค. 2026 รอบที่ 5) [RULE-17, RULE-28]
 */
function autoBreakEvenFloor(peakMove, atr) {
  if (!(atr > 0) || !(peakMove >= 0.5 * atr)) return null;
  return 0.05 * atr;
}

/** ระดับเข้าไม้จากแท่ง 5 นาทีที่ปิดแล้ว bars = [{openTime(ms), high, low}] แท่งสุดท้ายคือแท่งที่กำลังก่อตัว */
function breakoutLevels(bars, config = BREAKOUT_CONFIG) {
  if (!Array.isArray(bars) || bars.length < config.atrBars + 2) return null;
  const closed = bars.slice(-config.atrBars - 1, -1);
  const atr = closed.reduce((sum, b) => sum + (Number(b.high) - Number(b.low)), 0) / closed.length;
  if (!(atr > 0)) return null;
  const prev = closed[closed.length - 1];
  return {
    barTime: Number(bars[bars.length - 1].openTime),
    buyAbove: Number(prev.high) + config.bufferAtr * atr,
    sellBelow: Number(prev.low) - config.bufferAtr * atr,
    atr
  };
}

/** จุดกลับฝั่งเลื่อนตามไส้แท่งก่อนหน้า ไม่ถอยกลับ */
function nextReverseLevel(side, current, levels) {
  const candidate = side === 'BUY' ? levels.sellBelow : levels.buyAbove;
  if (!(Number(current) > 0)) return candidate;
  return side === 'BUY' ? Math.max(current, candidate) : Math.min(current, candidate);
}

const isReverseHit = (side, price, level) => (side === 'BUY' ? price <= level : price >= level);

/** ระยะวิ่งเข้าทางที่ต้องถึงก่อนเริ่มจับยอด: BTC คงที่ คู่อื่นตามความผันผวนของแท่ง 5 นาที */
function startMoveFor(marketId, atr, config = BREAKOUT_CONFIG) {
  return String(marketId).toUpperCase() === 'BTCUSD' ? config.startMove : config.startAtr * atr;
}

/** ระยะกำไร (ราคา) เคยถึงเกณฑ์แล้วย่อลง 30% จากยอด */
function isPeakExit(peakMove, move, startMove = BREAKOUT_CONFIG.startMove, config = BREAKOUT_CONFIG) {
  return peakMove >= startMove && move <= (1 - config.retrace) * peakMove;
}

/**
 * ตลาดแคบ กราฟไม่ไปไหน: ใช้กับโหมดเทรนด์และข้อความบนหน้าเทรด (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17]
 */
function isSideways(closedM5, config = BREAKOUT_CONFIG) {
  if (!Array.isArray(closedM5) || closedM5.length <= config.sideBars) return false;
  const closes = closedM5.slice(-config.sideBars - 1).map((b) => Number(b.close));
  const path = closes.reduce((sum, c, i) => (i ? sum + Math.abs(c - closes[i - 1]) : 0), 0);
  return path > 0 && Math.abs(closes[closes.length - 1] - closes[0]) / path < config.sideEfficiency;
}

/**
 * โหมดเทรนด์ (สวิตช์): ฝั่งของเทรนด์จากแท่ง 5 นาทีที่ปิดแล้ว คืน null เมื่อตลาดแคบหรือข้อมูลไม่พอ
 * มีเทรนด์ → ให้กำไรวิ่งครบ 1 แท่ง M5 ก่อนจับยอด และหลังรอบกำไรเข้าตามเทรนด์ต่อ ไม่รอแนวรับ/ต้าน
 * (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
 */
function trendDirection(closedM5, config = BREAKOUT_CONFIG) {
  if (!Array.isArray(closedM5) || closedM5.length <= config.sideBars || isSideways(closedM5, config)) return null;
  const change = Number(closedM5[closedM5.length - 1].close) - Number(closedM5[closedM5.length - 1 - config.sideBars].close);
  return change > 0 ? 'BUY' : (change < 0 ? 'SELL' : null);
}

/**
 * ความคิดของบอทตอนนี้ เป็นข้อๆ สำหรับหน้าเทรดในโปรแกรมและเว็บ: ตลาดเป็นแบบไหน รออะไร ติดตัวกรองไหน
 * แสดงอย่างเดียว ไม่มีผลต่อการตัดสินใจเทรด (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17]
 * pos = ไม้ของคู่นี้ที่บอทถืออยู่ (ไม่มีส่งว่าง), sr = แนวที่รอหลังรอบกำไร (ไม่ได้รอส่งว่าง)
 */
function botThinking({ price, digits, levels, sideways, trendDir, trendMode, wedge, trend, pos, sr, waiting, debt, startMove = 0, hold, inverse, bears, marketId, confirm, trailOn, peakClose = true, reverseFlip = true }) {
  const show = (v) => (Number.isFinite(Number(v)) && v !== null && v !== undefined ? Number(v).toFixed(digits) : '-');
  const market = sideways ? 'แคบ (ไซด์เวย์)' : (trendDir ? `มีเทรนด์${trendDir === 'BUY' ? 'ขึ้น' : 'ลง'}` : 'ข้อมูลยังไม่พอ');
  const out = [`ตลาด: ${market} • โหมดเทรนด์${trendMode ? 'เปิด' : 'ปิด'}`];
  if (confirm) out.push('รอแท่ง 1 นาทีปิด: ปิดเลยแนวเข้าตาม แตะแล้วปิดกลับเข้าสวน');
  else if (inverse) out.push('โหมดตรงข้ามเปิด: สัญญาณ BUY จะเปิด SELL และสัญญาณ SELL จะเปิด BUY');
  if (!bearSellAllows('BUY', bears, marketId)) out.push(`แรง Bear ${Number(bears).toFixed(2)} ยังแรง: ตอนนี้เปิดได้แค่ SELL`);
  if (pos) {
    const dir = pos.side === 'BUY' ? 1 : -1;
    const entry = Number(pos.entryPrice);
    const peak = Number(pos.peakMove || 0);
    const floor = trailOn ? trailFloor(peak, levels.atr) : null;
    if (trailOn) out.push(floor === null
      ? `กันทุน: รอกำไรวิ่งถึง ${show(BREAKOUT_CONFIG.trailStartAtr * levels.atr)} ก่อนเลื่อน SL`
      : `เลื่อน SL แล้ว: ปิดเมื่อราคา${dir > 0 ? 'ลง' : 'ขึ้น'}ถึง ${show(entry + dir * floor)}`);
    else if (!peakClose) out.push('ปิดกฎย่อ 30% อยู่');
    else out.push(peak >= startMove
      ? `เก็บกำไร: สูงสุด ${show(peak)} ปิดเมื่อราคา${dir > 0 ? 'ลง' : 'ขึ้น'}ถึง ${show(entry + dir * peak * (1 - BREAKOUT_CONFIG.retrace))}`
      : `เก็บกำไร: รอกำไรวิ่งถึง ${show(startMove)} ก่อนเริ่มจับยอด`);
    out.push(reverseFlip ? `ฝั่งผิดทาง: ปิดเมื่อราคาถึง ${show(pos.reverseLevel)}` : `ฝั่งผิดทาง: ปิดกฎกลับฝั่งอยู่ ตัดที่ SL ${show(pos.stopLoss)}`);
  } else if (waiting) {
    out.push(`รอ: Buy ที่แนวรับ ${show(sr?.buyAt)} (ราคา ${show(price)}) หรือ Sell ที่แนวต้าน ${show(sr?.sellAt)}`);
  } else {
    out.push(`รอ: Buy เมื่อทะลุ ${show(levels.buyAbove)} (อีก ${show(Math.max(0, levels.buyAbove - price))}) หรือ Sell เมื่อหลุด ${show(levels.sellBelow)} (อีก ${show(Math.max(0, price - levels.sellBelow))})`);
  }
  if (wedge) out.push(wedge.type === 'RISING' ? 'เส้นลิ่มขาขึ้น: รอ Sell ตอนหลุดเส้นล่าง' : 'เส้นลิ่มขาลง: รอ Buy ตอนทะลุเส้นบน');
  if (trend && (trend.sellOnly || trend.waitLower)) out.push('เส้นแนวโน้ม: งด Buy จนกว่าจะหลุดเงื่อนไข');
  if (hold) out.push('พักหลังปิดเก็บกำไร: รอแท่งใหม่และสัญญาณรอบใหม่');
  if (debt > 0) out.push(`รอบนี้ยังต้องกู้ขาดทุน ${debt.toFixed(2)}`);
  return out;
}

/** ปิดเก็บกำไรตอนย่อ 30% แล้วหยุดดูท่าทีก่อน ไม่ออกไม้ต่อทันที (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-28] */
function startPeakHold(state, barTime) {
  state.hold = { barTime, armed: false };
}

/**
 * พ้นช่วงหยุดดูหรือยัง: ต้องขึ้นแท่ง 5 นาทีใหม่ และเห็นราคาอยู่นอกเงื่อนไขเข้าก่อนหนึ่งครั้ง (side ว่าง)
 * แล้วจึงนับการเข้าสูตรรอบใหม่ ใช้ร่วมกันทั้งเทรดจริงและ Backtest
 */
function peakHoldAllows(state, side, barTime) {
  const hold = state.hold;
  if (!hold) return true;
  if (!(barTime > hold.barTime)) return false;
  if (!side) hold.armed = true;
  return hold.armed;
}

/** รวมผลไม้ที่ปิดเข้ารอบ: net <= 0 คือขาดทุนที่ยังต้องกู้ เมื่อรอบเป็นบวกให้ล้างยอดและพักรอแนว */
function settleCycle(state, pnl) {
  const net = Number((Number(state.net || 0) + Number(pnl || 0)).toFixed(2));
  state.net = net > 0 ? 0 : net;
  state.wait = net > 0;
  return state;
}

/**
 * แนวรับ-แนวต้านสูตรเดียวกับหน้าเทรดบนเว็บ (decisionLevels.ts) จากแท่ง 15 นาทีที่ปิดแล้ว
 * จุดเข้าอยู่ก่อนถึงแนว 0.2 ATR แนวที่ห่างกันไม่เกิน 1.2 ATR ถือว่าแคบเกินไป
 */
function waitLevels(bars) {
  if (!Array.isArray(bars) || bars.length < 40) return null;
  const closed = bars.slice(0, -1);
  const atr = closed.slice(-14).reduce((sum, b) => sum + (b.high - b.low), 0) / 14;
  const price = closed[closed.length - 1].close;
  const window = closed.slice(-89);
  const lows = [];
  const highs = [];
  for (let i = 3; i < window.length - 3; i += 1) {
    const around = window.slice(i - 3, i + 4);
    if (window[i].low === Math.min(...around.map((b) => b.low))) lows.push(window[i].low);
    if (window[i].high === Math.max(...around.map((b) => b.high))) highs.push(window[i].high);
  }
  // เรียงแนวจากใกล้ราคาออกไปไกล ปิดท้ายด้วยจุดต่ำ/สูงสุดของช่วง
  const supports = [...lows, Math.min(...window.map((b) => b.low))].filter((v) => v < price).sort((a, b) => b - a);
  const resistances = [...highs, Math.max(...window.map((b) => b.high))].filter((v) => v > price).sort((a, b) => a - b);
  // คู่แนวใกล้สุดแคบเกินไป ให้ขยับฝั่งที่แนวถัดไปอยู่ใกล้กว่าออกไป ไม่ทิ้งทั้งสองเส้น
  // (เดิมคืนค่าว่าง หลังชนะครบรอบคู่เงินจึงไม่มีเส้นและไม่เข้าไม้นานหลายชั่วโมง) (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-28]
  let s = 0;
  let r = 0;
  while (s < supports.length && r < resistances.length && resistances[r] - supports[s] <= 1.2 * atr) {
    const stepS = s + 1 < supports.length ? supports[s] - supports[s + 1] : Infinity;
    const stepR = r + 1 < resistances.length ? resistances[r + 1] - resistances[r] : Infinity;
    if (stepS === Infinity && stepR === Infinity) return null;
    if (stepS <= stepR) s += 1;
    else r += 1;
  }
  const support = supports[s];
  const resistance = resistances[r];
  const hasS = support !== undefined;
  const hasR = resistance !== undefined;
  if (!(atr > 0) || (!hasS && !hasR)) return null;
  return {
    support: hasS ? support : null,
    resistance: hasR ? resistance : null,
    buyAt: hasS ? support + 0.2 * atr : null,
    sellAt: hasR ? resistance - 0.2 * atr : null
  };
}

/** Bears Power จากแท่ง M1 ที่ปิดแล้ว คืน null เมื่อข้อมูลไม่พอ */
function bearsPower(closedM1, period = BREAKOUT_CONFIG.bearsPeriod) {
  if (!Array.isArray(closedM1) || closedM1.length < period + 2) return null;
  const win = closedM1.slice(-60);
  const k = 2 / (period + 1);
  let ema = Number(win[0].close);
  for (let i = 1; i < win.length; i += 1) ema = Number(win[i].close) * k + ema * (1 - k);
  const bears = Number(win[win.length - 1].low) - ema;
  return Number.isFinite(bears) ? bears : null;
}

/**
 * กรองแรง Bear (สวิตช์): แรง Bear ยังแรงถึงค่าของคู่นั้น ไม้ที่จะเป็น Buy เปลี่ยนเป็น Sell ตัดสินจากฝั่งที่จะเปิดจริง
 * กันลิ่ม/เส้นแนวโน้มหลุดลงแล้วโหมดตรงข้ามกลับไป Buy สวน (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
 */
function bearSellAllows(side, bears, marketId, config = BREAKOUT_CONFIG) {
  const limit = config.bearsSellOnly[String(marketId).toUpperCase()];
  return !(side === 'BUY' && limit !== undefined && bears !== null && bears !== undefined && bears <= limit);
}

/**
 * รอแท่ง 1 นาทีปิด (สวิตช์): แตะแนวแล้วปิดเลยแนว = ทะลุจริง เข้าตามทิศ / ปิดกลับเข้ามา = ชนแนว เข้าสวน
 * bar = แท่ง M1 ที่ปิดล่าสุดในแท่ง M5 ปัจจุบัน, price = ราคาตอนจะส่งคำสั่ง ต้องยังอยู่ฝั่งเดียวกับที่แท่งปิด
 * คืน { signal: ฝั่งของแนวที่ถูกแตะ, fade: true ถ้าต้องสวน } (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
 */
function confirmEntry(bar, price, levels) {
  if (!bar) return null;
  const up = Number(bar.high) >= levels.buyAbove;
  const down = Number(bar.low) <= levels.sellBelow;
  if (up === down) return null;
  const line = up ? levels.buyAbove : levels.sellBelow;
  const broke = up ? Number(bar.close) > line : Number(bar.close) < line;
  const beyond = up ? price > line : price < line;
  if (broke !== beyond) return null;
  return { signal: up ? 'BUY' : 'SELL', fade: !broke };
}

/**
 * กันหน้าทุนแล้วเลื่อน SL ตามยอดกำไร (สวิตช์ ใช้แทนการย่อ 30%) คืนระยะกำไรที่ล็อกไว้ หรือ null เมื่อยังไม่ถึงจุดเริ่ม
 * (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
 */
function trailFloor(peakMove, atr, config = BREAKOUT_CONFIG) {
  if (!(atr > 0) || !(peakMove >= config.trailStartAtr * atr)) return null;
  return Math.max(config.trailLockAtr * atr, peakMove - config.trailGapAtr * atr);
}

const WEDGE_CONFIG = { bars: 48, swing: 2, points: 3, narrow: 0.8 };

/** เส้นตรงที่พาดผ่านจุดสวิงได้พอดีที่สุด (least squares) points = [[ลำดับแท่ง, ราคา]] */
function fitLine(points) {
  const n = points.length;
  const sx = points.reduce((s, p) => s + p[0], 0);
  const sy = points.reduce((s, p) => s + p[1], 0);
  const sxx = points.reduce((s, p) => s + p[0] * p[0], 0);
  const sxy = points.reduce((s, p) => s + p[0] * p[1], 0);
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  return { slope, base: (sy - slope * sx) / n };
}

/**
 * ตีเส้นเทรนบน-ล่างหาทรงลิ่ม (Wedge) จากแท่ง M5 ที่ปิดแล้ว ใช้ร่วมกันทั้งเทรดจริง Backtest และกราฟ
 * RISING = ยอดและก้นยกขึ้นแต่บีบแคบ (มักหลุดลง), FALLING = กลับกัน คืน null ถ้าไม่ใช่ลิ่มหรือข้อมูลยังไม่ครบ
 * upper/lower = ราคาเส้นที่ตำแหน่งแท่งที่กำลังก่อตัว ส่วน points ใช้วาดบนกราฟ [เวลา ms, ราคา]
 * (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
 */
function wedgeLines(closedM5, config = WEDGE_CONFIG) {
  if (!Array.isArray(closedM5) || closedM5.length < config.bars) return null;
  const win = closedM5.slice(-config.bars);
  const highs = [];
  const lows = [];
  for (let i = config.swing; i < win.length - config.swing; i += 1) {
    const around = win.slice(i - config.swing, i + config.swing + 1);
    if (win[i].high === Math.max(...around.map((b) => b.high))) highs.push([i, Number(win[i].high)]);
    if (win[i].low === Math.min(...around.map((b) => b.low))) lows.push([i, Number(win[i].low)]);
  }
  if (highs.length < config.points || lows.length < config.points) return null;
  const top = highs.slice(-config.points);
  const bottom = lows.slice(-config.points);
  const up = fitLine(top);
  const down = fitLine(bottom);
  const at = (line, x) => line.slope * x + line.base;
  const start = Math.min(top[0][0], bottom[0][0]);
  const end = win.length;
  const gapStart = at(up, start) - at(down, start);
  const gapEnd = at(up, end) - at(down, end);
  if (!(gapEnd > 0 && gapEnd < config.narrow * gapStart)) return null;
  const type = up.slope > 0 && down.slope > 0 ? 'RISING' : (up.slope < 0 && down.slope < 0 ? 'FALLING' : null);
  if (!type) return null;
  const startTime = Number(win[start].openTime);
  const endTime = Number(win[end - 1].openTime) + BREAKOUT_CONFIG.barMs;
  return {
    type,
    upper: at(up, end),
    lower: at(down, end),
    upperPoints: [[startTime, at(up, start)], [endTime, at(up, end)]],
    lowerPoints: [[startTime, at(down, start)], [endTime, at(down, end)]]
  };
}

/** เจอลิ่มต้องรอหลุดเส้นก่อน: ลิ่มขาขึ้นเข้าได้แค่ Sell เมื่อราคาใต้เส้นล่าง ลิ่มขาลงเข้าได้แค่ Buy เมื่อราคาเหนือเส้นบน */
function wedgeAllows(side, price, wedge) {
  if (!wedge) return true;
  if (wedge.type === 'RISING') return side === 'SELL' && price < wedge.lower;
  return side === 'BUY' && price > wedge.upper;
}

/** รวมแท่งเล็กเป็นแท่ง 15 นาที เรียงตามเวลา */
function toM15(candles) {
  const bars = [];
  for (const c of candles || []) {
    const key = Math.floor(new Date(c.openTime).getTime() / 900_000) * 900_000;
    const last = bars[bars.length - 1];
    if (!last || last.openTime !== key) {
      bars.push({ openTime: key, high: Number(c.high), low: Number(c.low), close: Number(c.close) });
    } else {
      last.high = Math.max(last.high, Number(c.high));
      last.low = Math.min(last.low, Number(c.low));
      last.close = Number(c.close);
    }
  }
  return bars;
}

/** ไม้ที่เข้าจากแนว ราคาอาจอยู่เลยจุดกลับฝั่งของแท่ง 5 นาทีแล้ว จึงเริ่มเลื่อนตามเมื่อราคากลับเข้าฝั่งที่ถูกก่อน */
function followReverseLevel(pos, price, levels) {
  // ไม้โหมดตรงข้ามเปิดสวนแนวเบรก: ถ้าเลื่อนไปที่ไส้แท่งก่อนหน้า จุดกลับฝั่งจะอยู่เลยราคาและโดนปิดทันที
  // จึงเลื่อนตามได้แต่ต้องห่างราคาอย่างน้อย 1 แท่ง M5 และไม่ถอยกลับ (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-28]
  if (pos.inverted) {
    const candidate = levelEntryReverse(pos.side, price, levels);
    if (!(Number(pos.reverseLevel) > 0)) return candidate;
    return pos.side === 'BUY' ? Math.max(pos.reverseLevel, candidate) : Math.min(pos.reverseLevel, candidate);
  }
  if (pos.fromLevel) {
    const inside = pos.side === 'BUY' ? price > levels.sellBelow : price < levels.buyAbove;
    if (!inside) return pos.reverseLevel;
    pos.fromLevel = false;
  }
  return nextReverseLevel(pos.side, pos.reverseLevel, levels);
}

/** จุดกลับฝั่งเริ่มต้นของไม้ที่เข้าจากแนว: ไม่ใกล้ราคากว่า 1 ATR */
function levelEntryReverse(side, price, levels) {
  return side === 'BUY' ? Math.min(levels.sellBelow, price - levels.atr) : Math.max(levels.buyAbove, price + levels.atr);
}

/** SL/TP กันเหนียว: SL เลื่อนเข้าหากำไรเท่านั้น TP เลื่อนหนีราคาเท่านั้น (รองรับจำกัดเพดาน SL ต่อคู่เงินและเพดาน TP 2.5 ATR ในโหมด Auto Brain) */
function backstopStops({ side, price, reverseLevel, atr, sl = 0, tp = 0, digits = 2, minDist = 0, marketId = '', capTp = false }, config = BREAKOUT_CONFIG) {
  const dir = side === 'BUY' ? 1 : -1;
  const round = (v) => Number(v.toFixed(digits));
  // โบรกเกอร์ไม่รับ SL/TP ที่ใกล้ราคากว่าระยะขั้นต่ำ (คู่ Forex แท่ง 5 นาทีแคบ)
  const farSl = (price - reverseLevel) * dir + config.stopAtr * atr;
  const rawWantSl = round(price - dir * Math.max(farSl, minDist));
  const wantSl = marketId ? clampSlToMarketCap({ side, entryPrice: price, sl: rawWantSl, marketId, minDist, digits }) : rawWantSl;
  const nextSl = !(sl > 0) || (wantSl - sl) * dir > config.moveAtr * atr ? wantSl : sl;
  const effTargetAtr = capTp ? Math.min(config.targetAtr, 2.5) : config.targetAtr;
  const nextTp = !(tp > 0) || (tp - price) * dir < config.pushAtr * atr ? round(price + dir * Math.max(effTargetAtr * atr, minDist)) : tp;
  return { sl: nextSl, tp: nextTp, changed: nextSl !== sl || nextTp !== tp };
}

/**
 * เส้นแนวโน้มยอดต่อยอด/ก้นต่อก้น จากแท่ง M1 ที่ปิดแล้ว (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
 * เส้นบนลากผ่านยอดสวิง 2 จุดล่าสุด เส้นล่างผ่านก้นสวิง 2 จุดล่าสุด
 * ยอดต่ำลง + ราคาแตะเส้นบน → ห้าม Buy (เหลือ Sell) จนกว่าจะปิดทะลุเส้นขึ้นไปหรือยอดเลิกต่ำลง
 * ขาขึ้น (ยอดและก้นยกขึ้น) + ราคาแตะเส้นบน → ห้าม Buy จนกว่าราคาจะลงมาแตะเส้นล่าง
 * สูตรเดียวกับ src/services/trendLines.js และ app/utils/trendLines.ts ของเว็บ แก้ที่ใดต้องแก้ให้ครบ
 */
// ใช้ทุกคู่เงินของกฎ 5 นาที (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง เดิมเฉพาะทอง)
const TREND_CONFIG = { markets: BREAKOUT_CONFIG.markets, window: 48, swing: 2, replay: 60, tol: 0.2, atrBars: 14 };

function trendState(closed, config = TREND_CONFIG) {
  if (!Array.isArray(closed) || closed.length < 2 * config.swing + 4) return null;
  const rows = closed.slice(-(config.window + config.replay)).map((b) => [Date.parse(b.openTime || '') || Number(b.openTime || b.time), Number(b.high), Number(b.low), Number(b.close)]);
  let sellOnly = false;
  let waitLower = false;
  let lines = null;
  // เล่นซ้ำแท่งล่าสุดทีละแท่ง ผลจึงขึ้นกับแท่งที่ปิดแล้วเท่านั้น (Live กับ Backtest ได้ค่าเดียวกัน)
  for (let j = Math.max(2 * config.swing + 3, rows.length - config.replay); j < rows.length; j += 1) {
    const win = rows.slice(Math.max(0, j - config.window + 1), j + 1);
    const pivots = (col, best) => {
      const out = [];
      for (let i = config.swing; i < win.length - config.swing; i += 1) {
        if (win[i][col] === best(...win.slice(i - config.swing, i + config.swing + 1).map((r) => r[col]))) out.push([i, win[i][col]]);
      }
      return out.slice(-2);
    };
    const hi = pivots(1, Math.max);
    const lo = pivots(2, Math.min);
    if (hi.length < 2 || lo.length < 2) continue;
    const tail = win.slice(-config.atrBars);
    const atr = tail.reduce((s, r) => s + (r[1] - r[2]), 0) / tail.length;
    const at = (p) => p[1][1] + ((p[1][1] - p[0][1]) / (p[1][0] - p[0][0])) * (win.length - p[1][0]);
    const upper = at(hi);
    const lower = at(lo);
    const falling = hi[1][1] < hi[0][1];
    const rising = hi[1][1] > hi[0][1] && lo[1][1] > lo[0][1];
    const tol = config.tol * atr;
    const [, high, low, close] = rows[j];
    if (falling && high >= upper - tol && close <= upper + tol) sellOnly = true;
    if (!falling || close > upper + tol) sellOnly = false;
    if (rising && high >= upper - tol) waitLower = true;
    if (!rising || low <= lower + tol) waitLower = false;
    const endTime = win[win.length - 1][0] + 60_000;
    lines = {
      upper,
      lower,
      upperPoints: [[win[hi[0][0]][0], hi[0][1]], [endTime, upper]],
      lowerPoints: [[win[lo[0][0]][0], lo[0][1]], [endTime, lower]]
    };
  }
  return lines ? { ...lines, sellOnly, waitLower } : null;
}

/** กฎเส้นแนวโน้มกั้นเฉพาะ Buy */
function trendAllows(side, trend) {
  return !(trend && side === 'BUY' && (trend.sellOnly || trend.waitLower));
}

module.exports = { MAX_SL_DIST_BY_MARKET, clampSlToMarketCap, autoBreakEvenFloor, trailFloor, confirmEntry, bearsPower, bearSellAllows, startPeakHold, peakHoldAllows, TREND_CONFIG, trendState, trendAllows, WEDGE_CONFIG, wedgeLines, wedgeAllows, startMoveFor, isSideways, trendDirection, botThinking, BREAKOUT_CONFIG, breakoutLevels, nextReverseLevel, isReverseHit, isPeakExit, backstopStops, settleCycle, waitLevels, toM15, followReverseLevel, levelEntryReverse };
