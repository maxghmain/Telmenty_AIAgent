/**
 * โหมดแท่งอิ่ม: แท่ง M5 อิ่มจบแล้ว แท่งถัดไปเปิดมาสีเดียวกันให้เข้าตาม กลับสีให้ปิด
 * (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
 * เทรดจริงและ Backtest ใช้ฟังก์ชันชุดนี้ร่วมกัน
 */
'use strict';

const FULL_BAR_PLAN_ID = 'M5_FULL_BAR';

const FULL_BAR_CONFIG = {
  minBodyRatio: 0.7, // เนื้อเทียนต่อทั้งแท่ง
  minRangeAtr: 1, // แท่งยาวไม่ต่ำกว่าค่าเฉลี่ย
  retrace: 0.3, // แท่งสวนดันกลับถึงเท่านี้ของเนื้อแท่งฝั่งถูกก่อนหน้า ให้ปิด
  decideAfterMs: 2000, // เปิดแท่งใหม่ครบเท่านี้แล้วจึงดูสี
  decideWithinMs: 20_000 // เห็นแท่งช้ากว่านี้ไม่เข้าย้อนหลัง
};

/** ฝั่งของแท่งอิ่มที่ปิดแล้ว: เขียว = BUY, แดง = SELL, ไม่อิ่ม = null */
function fullBarSide(bar, atr, config = FULL_BAR_CONFIG) {
  const open = Number(bar?.open);
  const close = Number(bar?.close);
  const range = Number(bar?.high) - Number(bar?.low);
  if (!(range > 0) || !(atr > 0) || range < config.minRangeAtr * atr) return null;
  if (Math.abs(close - open) < config.minBodyRatio * range) return null;
  return close > open ? 'BUY' : 'SELL';
}

/** เข้าเมื่อแท่งใหม่เป็นสีเดียวกับแท่งอิ่ม */
function fullBarEntry(signal, open, price) {
  if (signal === 'BUY') return price > open ? 'BUY' : null;
  if (signal === 'SELL') return price < open ? 'SELL' : null;
  return null;
}

/**
 * ระดับราคาที่ต้องปิดของแท่งปัจจุบัน คืน null เมื่อยังไม่มีแท่งฝั่งถูกให้เทียบ
 * แท่งเข้าไม้: กลับสี (ข้ามราคาเปิด) ปิดทันที • แท่งถัดไป: สวนกลับ 30% ของเนื้อแท่งฝั่งถูกล่าสุด
 */
function fullBarExit(side, cur, closedBars, isEntryBar, config = FULL_BAR_CONFIG) {
  const dir = side === 'BUY' ? 1 : -1;
  if (isEntryBar) return { level: Number(cur.open), strict: true };
  for (let i = closedBars.length - 1; i >= 0; i -= 1) {
    const body = (Number(closedBars[i].close) - Number(closedBars[i].open)) * dir;
    if (body > 0) return { level: Number(cur.open) - dir * config.retrace * body, strict: false };
  }
  return null;
}

/** ราคาถึงจุดปิดแล้วหรือยัง */
function fullBarExitHit(side, price, exit) {
  if (!exit) return false;
  const past = (exit.level - price) * (side === 'BUY' ? 1 : -1);
  return exit.strict ? past > 0 : past >= 0;
}

module.exports = { FULL_BAR_PLAN_ID, FULL_BAR_CONFIG, fullBarSide, fullBarEntry, fullBarExit, fullBarExitHit };
