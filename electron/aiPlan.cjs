/**
 * AI Vision สั่งเข้าไม้: AI บอกราคา Buy/Sell พร้อม SL/TP แล้วบอทเปิดไม้เมื่อราคาถึง
 * (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17]
 * ไฟล์นี้มีเฉพาะกฎล้วน (สร้าง Prompt, ตรวจคำตอบ, ตัดสินว่าราคาถึงหรือยัง) การส่งคำสั่งอยู่ที่ tradingEngine
 * ไม่มี Backtest คู่กัน เพราะย้อนถาม AI กับภาพกราฟในอดีตให้ตรงของจริงไม่ได้
 */
'use strict';

const AI_PLAN_ID = 'AI_PLAN';

const AI_PLAN_CONFIG = {
  refreshMs: 5 * 60_000, // ถามแผนใหม่ทุกกี่มิลลิวินาที
  expireMs: 15 * 60_000, // แผนเก่ากว่านี้ไม่ใช้
  minConfidence: 60,
  maxEntryAtr: 5, // ราคาเข้าห่างราคาปัจจุบันได้ไม่เกินกี่เท่าของแท่ง 5 นาที
  minStopAtr: 0.3, // SL แคบกว่านี้โดนสะบัดทันที
  maxStopAtr: 5 // SL กว้างกว่านี้เสี่ยงเกิน
};

/** คำถามที่ส่งให้ AI พร้อมภาพกราฟ ใช้ราคาจากโบรกเกอร์เท่านั้น ห้ามให้ AI อ่านราคาจากแหล่งอื่น */
function buildAiPlanPrompt({ marketId, price, atr, bars = [] }) {
  const rows = bars.slice(-36).map((b) => [b.open, b.high, b.low, b.close].join(',')).join('\n');
  return [
    `คุณเป็นเทรดเดอร์ระยะสั้น คู่ ${marketId} กราฟ 5 นาที ราคาปัจจุบัน ${price} ความกว้างแท่งเฉลี่ย ${atr}`,
    'แท่ง 5 นาทีที่ปิดแล้วจากเก่าไปใหม่ (open,high,low,close) เป็นราคาจริงของโบรกเกอร์:',
    rows,
    'ดูโครงสร้าง แนวรับ แนวต้าน เส้นแนวโน้ม ไส้หลอก แล้วบอกว่าควร Buy ที่ราคาไหน และ Sell ที่ราคาไหน พร้อม SL และ TP',
    `ราคาเข้าต้องห่างราคาปัจจุบันไม่เกิน ${AI_PLAN_CONFIG.maxEntryAtr} เท่าของความกว้างแท่ง ฝั่งไหนไม่น่าเข้าให้ใส่ 0`,
    'ตอบ JSON เท่านั้น: {"buyAt":0,"buySl":0,"buyTp":0,"sellAt":0,"sellSl":0,"sellTp":0,"confidence":0,"reasonTh":"เหตุผลสั้นๆ 1 ประโยค"}'
  ].join('\n');
}

/** ตรวจหนึ่งฝั่งของแผน ราคาที่ผิดลำดับ ไกล หรือ SL แคบ/กว้างเกินทิ้งทั้งฝั่ง */
function checkSide(side, entry, sl, tp, price, atr, config) {
  if (![entry, sl, tp].every((v) => Number.isFinite(v) && v > 0)) return null;
  const dir = side === 'BUY' ? 1 : -1;
  const stop = (entry - sl) * dir;
  if (Math.abs(entry - price) > config.maxEntryAtr * atr) return null;
  if (stop < config.minStopAtr * atr || stop > config.maxStopAtr * atr || (tp - entry) * dir <= 0) return null;
  // ราคาวิ่งเลย SL ไปแล้ว แผนฝั่งนั้นใช้ไม่ได้
  if ((price - sl) * dir <= 0) return null;
  // ราคาเข้าอยู่ฝั่งไหนของราคาตอนได้แผน ใช้ตัดสินว่าต้องรอลงมาถึงหรือขึ้นไปถึง
  return { side, entry, sl, tp, when: entry <= price ? 'below' : 'above' };
}

/** แปลงคำตอบของ AI เป็นแผนที่ใช้ได้ คืน null เมื่ออ่านไม่ได้ ความมั่นใจต่ำ หรือไม่เหลือฝั่งที่ผ่านเกณฑ์ */
function parseAiPlan(text, price, atr, config = AI_PLAN_CONFIG) {
  const match = String(text || '').match(/\{[\s\S]*\}/);
  if (!match || !(price > 0) || !(atr > 0)) return null;
  let raw;
  try {
    raw = JSON.parse(match[0]);
  } catch {
    return null;
  }
  const confidence = Math.max(0, Math.min(100, Number(raw.confidence) || 0));
  if (confidence < config.minConfidence) return null;
  const sides = [
    checkSide('BUY', Number(raw.buyAt), Number(raw.buySl), Number(raw.buyTp), price, atr, config),
    checkSide('SELL', Number(raw.sellAt), Number(raw.sellSl), Number(raw.sellTp), price, atr, config)
  ].filter(Boolean);
  if (sides.length === 0) return null;
  return { sides, confidence, reasonTh: String(raw.reasonTh || '').slice(0, 200) };
}

/** ฝั่งที่ราคามาถึงแล้ว และยังไม่เลย SL */
function aiPlanHit(plan, price) {
  return (plan?.sides || []).find((s) => (s.when === 'below' ? price <= s.entry : price >= s.entry)
    && (s.side === 'BUY' ? price > s.sl : price < s.sl)) || null;
}

module.exports = { AI_PLAN_ID, AI_PLAN_CONFIG, buildAiPlanPrompt, parseAiPlan, aiPlanHit };
