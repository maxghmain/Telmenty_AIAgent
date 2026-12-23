/**
 * ช่วงห้ามถือไม้ก่อนตลาดปิด: ปิดไม้ของบอทและงดเข้าไม้ใหม่ ก่อนพักตลาดประจำวันและก่อนปิดสุดสัปดาห์
 * (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง: กันถือไม้ข้ามช่วงตลาดปิด ซึ่งราคาเปิดใหม่อาจกระโดดข้าม SL) [RULE-17, RULE-28]
 * อิงเวลานิวยอร์ก (ตลาดทองพัก 16:58–18:00 / ฟอเร็กซ์ปิดศุกร์ 17:00) จึงถูกต้องทั้งช่วงเวลาฤดูร้อนและฤดูหนาว
 * คริปโตเทรด 24 ชั่วโมงทุกวัน ไม่เข้ากฎนี้ • วันหยุดนักขัตฤกษ์ของตลาดยังไม่ครอบคลุม
 */
'use strict';

const CRYPTO = new Set(['BTCUSD', 'ETHUSD', 'SOLUSD']);

/** หน่วยเป็นนาทีของวันตามเวลานิวยอร์ก */
const SESSION = {
  dailyStart: 16 * 60 + 45, // เริ่มปิดไม้ก่อนพักประจำวัน (จันทร์–พฤหัส)
  fridayStart: 16 * 60 + 30, // วันศุกร์เผื่อเวลามากขึ้น
  goldResume: 18 * 60 + 5, // ทองเปิดใหม่ 18:00 เผื่อ 5 นาทีให้สเปรดแคบลง
  fxResume: 17 * 60 + 15 // ฟอเร็กซ์ไม่พัก แต่ช่วง Rollover สเปรดกว้าง
};

const nyFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

/** คืน { active, kind: 'WEEKEND' | 'DAILY' | '' } ของคู่เงิน ณ เวลา nowMs */
function marketCloseGuard(marketId, nowMs = Date.now()) {
  const id = String(marketId || '').toUpperCase();
  const off = { active: false, kind: '' };
  if (CRYPTO.has(id) || !Number.isFinite(Number(nowMs))) return off;
  const parts = Object.fromEntries(nyFormat.formatToParts(new Date(Number(nowMs))).map((p) => [p.type, p.value]));
  const day = parts.weekday;
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  const resume = id === 'XAUUSD' ? SESSION.goldResume : SESSION.fxResume;

  if (day === 'Sat' || (day === 'Fri' && minute >= SESSION.fridayStart) || (day === 'Sun' && minute < resume)) {
    return { active: true, kind: 'WEEKEND' };
  }
  if (day !== 'Fri' && day !== 'Sun' && minute >= SESSION.dailyStart && minute < resume) {
    return { active: true, kind: 'DAILY' };
  }
  return off;
}

module.exports = { marketCloseGuard, SESSION };
