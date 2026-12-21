/**
 * กฎแท่ง 5 นาที (ใช้กับทุกคู่เงิน 21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง): ทะลุไส้แท่งก่อนหน้า กลับฝั่งเมื่อทะลุอีกด้าน ปิดเมื่อกำไรย่อจากยอด 30%
 * (20 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
 * ขาดทุนสะสมไว้ ทยอยกู้คืนด้วยกำไรทีละไม้ เมื่อคืนครบและมีกำไรจึงพักรอราคาถึงแนวรับ (Buy) หรือแนวต้าน (Sell) ก่อนใช้กฎ 5 นาทีต่อ
 * เทรดจริงและ Backtest ใช้ฟังก์ชันชุดนี้ร่วมกัน
 * SL/TP ที่โบรกเกอร์เป็นตัวกันเหนียวตอนโปรแกรมปิดหรือบอทล่ม การปิดปกติโปรแกรมเป็นคนสั่ง
 */
'use strict';

const BREAKOUT_CONFIG = {
  // ครอบคลุมครบทุกคู่เงินหลัก 8 คู่ เพื่อให้ Live และ Backtest ตรงกันทุกคู่ (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-28]
  markets: ['BTCUSD', 'XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD', 'ETHUSD', 'SOLUSD'],
  barMs: 300_000,
  atrBars: 14,
  bufferAtr: 0.1, // ต้องพ้นไส้แท่งก่อนหน้าเท่านี้
  startMove: 500, // BTC: เพดานระยะวิ่งเข้าทางสูงสุด (0.01 lot = 5 USD) ใช้คู่กับ btcStartAtr (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
  btcStartAtr: 2.5, // BTC: ช่วงตลาดเงียบลดลงตาม ATR(M5) เป็น Math.min(500, 2.5 * atr) ไม่ให้ไหลโดน BREAKOUT_REVERSE (21 ธ.ค. 2026)
  btcLockTriggerAtr: 1.8, // BTC: เมื่อกำไรแตะ 1.8 ATR(M5) ให้เปิดระบบล็อกกำไร
  btcLockFloorAtr: 0.3, // BTC: พื้นล็อกกำไรขั้นต่ำ (+0.3 ATR เหนือทุน)
  startAtr: 2.5, // XAUUSD: ลดจาก 3.4 -> 2.5 เท่าของแท่ง 5 นาที เพื่อให้เก็บยอดได้บ่อยขึ้นโดยไม่ใส่ Profit-Lock แคบ (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
  // คู่เงิน Forex อื่น (ยกเว้น XAUUSD/BTCUSD) วิ่งเป็นคลื่นสั้นกว่า จึงลดเกณฑ์เริ่มจับยอดและเพิ่ม Profit-Lock
  // เพื่อตัดกำไรให้ได้จริงก่อนกราฟย่อกลับไปขาดทุน (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง — อ้างอิงสถิติ agent_trade_orders)
  forexStartAtr: 1.5, // Forex: เริ่มจับยอดเมื่อวิ่งเข้าทาง 1.5 เท่าของ ATR(M5)
  forexLockTriggerAtr: 1.0, // Forex: เมื่อกำไรแตะ 1.0 ATR(M5) ให้เปิดระบบล็อกกำไรกันไหลกลับขาดทุน
  forexLockFloorAtr: 0.25, // Forex: พื้นล็อกกำไรขั้นต่ำ (+0.25 ATR เหนือทุน) ถ้าย่อมาแตะให้ปิดเก็บกำไรทันที
  retrace: 0.3,
  stopAtr: 1, // SL กันเหนียวอยู่เลยจุดกลับฝั่งออกไปเท่านี้
  targetAtr: 5, // TP กันเหนียวห่างจากราคา
  pushAtr: 2, // ราคาเข้าใกล้ TP เท่านี้ให้เลื่อน TP ออก
  moveAtr: 0.1 // ขยับ SL ทีละอย่างน้อยเท่านี้ ไม่ยิง Modify ถี่
};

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

/** คู่เงิน Forex ที่ไม่ใช่ BTCUSD และ XAUUSD (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) */
function isForexMarket(marketId) {
  const m = String(marketId || '').toUpperCase();
  return m !== 'BTCUSD' && m !== 'XAUUSD';
}

/** ระยะวิ่งเข้าทางที่ต้องถึงก่อนเริ่มจับยอด: BTC = min(500, 2.5 ATR), XAUUSD = 2.5 ATR, คู่ Forex อื่น = 1.5 ATR (21 ธ.ค. 2026) */
function startMoveFor(marketId, atr, config = BREAKOUT_CONFIG) {
  const m = String(marketId || '').toUpperCase();
  if (m === 'BTCUSD') return atr > 0 ? Math.min(config.startMove, config.btcStartAtr * atr) : config.startMove;
  if (m === 'XAUUSD') return config.startAtr * atr;
  return config.forexStartAtr * atr;
}

/** เกณฑ์ Profit-Lock แยกตามประเภทตลาด: Forex (1.0/0.25 ATR), BTCUSD (1.8/0.3 ATR), XAUUSD ไม่ล็อกแคบ (21 ธ.ค. 2026) */
function profitLockRule(marketId, config = BREAKOUT_CONFIG) {
  const m = String(marketId || '').toUpperCase();
  if (m === 'XAUUSD') return null;
  if (m === 'BTCUSD') return { triggerAtr: config.btcLockTriggerAtr, floorAtr: config.btcLockFloorAtr };
  return { triggerAtr: config.forexLockTriggerAtr, floorAtr: config.forexLockFloorAtr };
}

/** ระยะกำไร (ราคา) เคยถึงเกณฑ์แล้วย่อลง 30% จากยอด */
function isPeakExit(peakMove, move, startMove = BREAKOUT_CONFIG.startMove, config = BREAKOUT_CONFIG) {
  return peakMove >= startMove && move <= (1 - config.retrace) * peakMove;
}

/**
 * ล็อกกำไรเมื่อเคยบวกถึง triggerAtr แล้วราคาย่อกลับมาแตะ floorAtr (Forex และ BTCUSD; ไม่ล็อกแคบใน XAUUSD)
 * (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง — อ้างอิงสถิติ agent_trade_orders)
 */
function isProfitLockExit(marketId, peakMove, move, atr, config = BREAKOUT_CONFIG) {
  const rule = profitLockRule(marketId, config);
  if (!rule || !(atr > 0)) return false;
  return peakMove >= rule.triggerAtr * atr && move <= rule.floorAtr * atr;
}

/**
 * ตัดกำไรเมื่อแท่ง M5 ที่ปิดแล้ว 2 แท่งล่าสุดเกิด Engulfing สวนทางไม้ที่ถืออยู่ (และไม้กำลังมีกำไร move > 0)
 * - ถือ SELL + เกิดแท่งเขียวกินแดง (Bullish Engulfing) → ปิดเก็บกำไรทันที
 * - ถือ BUY  + เกิดแท่งแดงกินเขียว (Bearish Engulfing) → ปิดเก็บกำไรทันที
 * (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง — ใช้ร่วมกันทั้ง Live และ Backtest) [RULE-4, RULE-17, RULE-28]
 */
function isEngulfProfitExit(side, move, m5Bars) {
  if (!(Number(move) > 0) || !Array.isArray(m5Bars) || m5Bars.length < 3) return false;
  const prev = m5Bars[m5Bars.length - 3];
  const last = m5Bars[m5Bars.length - 2];
  const pOpen = Number(prev?.open);
  const pClose = Number(prev?.close);
  const lOpen = Number(last?.open);
  const lClose = Number(last?.close);
  if (![pOpen, pClose, lOpen, lClose].every(Number.isFinite)) return false;
  const pBody = Math.abs(pClose - pOpen);
  const lBody = Math.abs(lClose - lOpen);
  if (!(pBody > 0 && lBody >= pBody)) return false;
  if (side === 'SELL') {
    // แท่งก่อนหน้าแดง + แท่งล่าสุดเขียวกินเนื้อเทียนแท่งแดง (Bullish Engulfing)
    return pClose < pOpen && lClose > lOpen && lOpen <= pClose && lClose >= pOpen;
  }
  if (side === 'BUY') {
    // แท่งก่อนหน้าเขียว + แท่งล่าสุดแดงกินเนื้อเทียนแท่งเขียว (Bearish Engulfing)
    return pClose > pOpen && lClose < lOpen && lOpen >= pClose && lClose <= pOpen;
  }
  return false;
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
  const support = Math.max(...lows.filter((v) => v < price));
  const resistance = Math.min(...highs.filter((v) => v > price));
  const hasS = Number.isFinite(support);
  const hasR = Number.isFinite(resistance);
  if (!(atr > 0) || (!hasS && !hasR) || (hasS && hasR && resistance - support <= 1.2 * atr)) return null;
  return {
    support: hasS ? support : null,
    resistance: hasR ? resistance : null,
    buyAt: hasS ? support + 0.2 * atr : null,
    sellAt: hasR ? resistance - 0.2 * atr : null
  };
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

/** SL/TP กันเหนียว: SL เลื่อนเข้าหากำไรเท่านั้น TP เลื่อนหนีราคาเท่านั้น */
function backstopStops({ side, price, reverseLevel, atr, sl = 0, tp = 0, digits = 2, minDist = 0 }, config = BREAKOUT_CONFIG) {
  const dir = side === 'BUY' ? 1 : -1;
  const round = (v) => Number(v.toFixed(digits));
  // โบรกเกอร์ไม่รับ SL/TP ที่ใกล้ราคากว่าระยะขั้นต่ำ (คู่ Forex แท่ง 5 นาทีแคบ)
  const farSl = (price - reverseLevel) * dir + config.stopAtr * atr;
  const wantSl = round(price - dir * Math.max(farSl, minDist));
  const nextSl = !(sl > 0) || (wantSl - sl) * dir > config.moveAtr * atr ? wantSl : sl;
  const nextTp = !(tp > 0) || (tp - price) * dir < config.pushAtr * atr ? round(price + dir * Math.max(config.targetAtr * atr, minDist)) : tp;
  return { sl: nextSl, tp: nextTp, changed: nextSl !== sl || nextTp !== tp };
}

module.exports = { isForexMarket, profitLockRule, startMoveFor, BREAKOUT_CONFIG, breakoutLevels, nextReverseLevel, isReverseHit, isPeakExit, isProfitLockExit, isEngulfProfitExit, backstopStops, settleCycle, waitLevels, toM15, followReverseLevel, levelEntryReverse };
