/**
 * โหมดกวาดไส้ M1: แท่งก่อนเขียว แท่งใหม่ขึ้นเลยไส้บนแล้วย้อนลงเป็นแดง -> Sell (Buy กลับกัน)
 * เปิดและปิดด้วยรูป 2 แท่งนี้เท่านั้น: เจอคู่ฝั่งตรงข้ามจึงปิดแล้วเปิดฝั่งใหม่ (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17]
 */
'use strict';

const SWEEP_PLAN_ID = 'M1_WICK_SWEEP';

const SWEEP_CONFIG = {
  atrBars: 14,
  // SL/TP ฉุกเฉินที่โบรกเกอร์ ไกลมาก ไว้กันเฉพาะตอนโปรแกรมปิดหรือเน็ตหลุด ไม่ใช่จุดปิดปกติ
  emergencyAtr: 20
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

module.exports = { SWEEP_PLAN_ID, SWEEP_CONFIG, sweepAtr, sweepSignal };
