/**
 * กฎ BTC แท่ง 5 นาที: ทะลุไส้แท่งก่อนหน้า กลับฝั่งเมื่อทะลุอีกด้าน ปิดเมื่อกำไรย่อจากยอด 30%
 * (20 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
 * เทรดจริงและ Backtest ใช้ฟังก์ชันชุดนี้ร่วมกัน
 * SL/TP ที่โบรกเกอร์เป็นตัวกันเหนียวตอนโปรแกรมปิดหรือบอทล่ม การปิดปกติโปรแกรมเป็นคนสั่ง
 */
'use strict';

const BREAKOUT_CONFIG = {
  markets: ['BTCUSD'],
  barMs: 300_000,
  atrBars: 14,
  bufferAtr: 0.1, // ต้องพ้นไส้แท่งก่อนหน้าเท่านี้
  startMove: 500, // ราคาวิ่งเข้าทางเท่านี้จึงเริ่มจับยอด (BTC 0.01 lot = กำไร 5 USD) ไม่ขึ้นกับ Lot หรือสกุลเงินบัญชี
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

/** ระยะกำไร (ราคา) เคยถึงเกณฑ์แล้วย่อลง 30% จากยอด */
function isPeakExit(peakMove, move, config = BREAKOUT_CONFIG) {
  return peakMove >= config.startMove && move <= (1 - config.retrace) * peakMove;
}

/** SL/TP กันเหนียว: SL เลื่อนเข้าหากำไรเท่านั้น TP เลื่อนหนีราคาเท่านั้น */
function backstopStops({ side, price, reverseLevel, atr, sl = 0, tp = 0, digits = 2 }, config = BREAKOUT_CONFIG) {
  const dir = side === 'BUY' ? 1 : -1;
  const round = (v) => Number(v.toFixed(digits));
  const wantSl = round(reverseLevel - dir * config.stopAtr * atr);
  const nextSl = !(sl > 0) || (wantSl - sl) * dir > config.moveAtr * atr ? wantSl : sl;
  const nextTp = !(tp > 0) || (tp - price) * dir < config.pushAtr * atr ? round(price + dir * config.targetAtr * atr) : tp;
  return { sl: nextSl, tp: nextTp, changed: nextSl !== sl || nextTp !== tp };
}

module.exports = { BREAKOUT_CONFIG, breakoutLevels, nextReverseLevel, isReverseHit, isPeakExit, backstopStops };
