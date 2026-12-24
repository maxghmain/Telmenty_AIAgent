/**
 * โหมดกวาดไส้ M1: แท่งก่อนเขียว แท่งใหม่ขึ้นเลยไส้บนแล้วย้อนลงเป็นแดง -> Sell (Buy กลับกัน)
 * ปิดกำไรเมื่อแท่งถัดไปทิ่มเลยไส้ของแท่งฝั่งถูกก่อนหน้านิดหนึ่ง (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17]
 */
'use strict';

const SWEEP_PLAN_ID = 'M1_WICK_SWEEP';

const SWEEP_CONFIG = {
  atrBars: 14,
  targetAtr: 0.05, // ทิ่มเลยไส้ก่อนหน้า "นิดนึง"
  stopAtr: 1, // SL เลยยอดไส้ที่กวาด
  backstopTargetAtr: 10 // TP กันเหนียวที่โบรกเกอร์ การเก็บกำไรจริงโปรแกรมเป็นคนปิด
};

/** ความกว้างแท่ง M1 เฉลี่ยจากแท่งที่ปิดแล้ว */
function sweepAtr(closed, config = SWEEP_CONFIG) {
  const bars = (closed || []).slice(-config.atrBars);
  if (bars.length < config.atrBars) return 0;
  return bars.reduce((sum, b) => sum + (Number(b.high) - Number(b.low)), 0) / bars.length;
}

/** กวาดไส้แท่งก่อนแล้วย้อนกลับ: คืนฝั่งและยอดไส้ที่กวาด */
function sweepSignal(prev, cur, price) {
  const green = Number(prev.close) > Number(prev.open);
  const red = Number(prev.close) < Number(prev.open);
  const high = Math.max(Number(cur.high), price);
  const low = Math.min(Number(cur.low), price);
  if (green && high > Number(prev.high) && price < Number(prev.high) && price < Number(cur.open)) return { side: 'SELL', extreme: high };
  if (red && low < Number(prev.low) && price > Number(prev.low) && price > Number(cur.open)) return { side: 'BUY', extreme: low };
  return null;
}

/** เป้ากำไร: เลยไส้ของแท่งฝั่งถูกล่าสุดที่ปิดแล้ว คืน null เมื่อยังไม่มีแท่งแบบนั้น */
function sweepTarget(side, closedSinceEntry, atr, config = SWEEP_CONFIG) {
  const dir = side === 'BUY' ? 1 : -1;
  for (let i = closedSinceEntry.length - 1; i >= 0; i -= 1) {
    const b = closedSinceEntry[i];
    if ((Number(b.close) - Number(b.open)) * dir > 0) return Number(dir > 0 ? b.high : b.low) + dir * config.targetAtr * atr;
  }
  return null;
}

module.exports = { SWEEP_PLAN_ID, SWEEP_CONFIG, sweepAtr, sweepSignal, sweepTarget };
