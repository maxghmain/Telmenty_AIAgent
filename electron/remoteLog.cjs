/**
 * ส่ง Error Log ของโปรแกรมขึ้น D1 (ตาราง app_error_logs) เพื่อ Debug ได้จากเว็บ ไม่ต้องไปเปิดไฟล์ ~/.telmenty/logs ทีละเครื่อง
 * (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-19, RULE-25]
 * ไฟล์ log บนเครื่องยังเขียนเหมือนเดิมเสมอ ตัวนี้เป็นสำเนาที่ส่งขึ้นไปเสริมเท่านั้น
 * ส่งทั้ง Error, Warn และ Trace (วงจรชีวิตของโปรแกรม) พร้อม meta (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง: เก็บทุกอย่างลง D1 เก็บ 10 วัน)
 * ความเป็นส่วนตัว: meta ถูกลบฟิลด์ลับก่อนส่ง (รหัสผ่าน, token, คีย์, ข้อมูลเข้ารหัส) ส่วนเลขบัญชี login ส่งได้ และเว็บลบรูปแบบคีย์/รหัสผ่านซ้ำอีกชั้น
 * ไม่ทำให้เกิดวงวน: ถ้าส่งไม่สำเร็จจะทิ้งรายการ ไม่เขียน Log ใหม่จากความล้มเหลวของการส่งเอง
 */
'use strict';

const MESSAGE_MAX = 300;
const DETAIL_MAX = 800;

/**
 * ฟิลด์ที่ห้ามส่งขึ้นเว็บเด็ดขาด: รหัสผ่าน, token, คีย์, ข้อมูลเข้ารหัส, cookie
 * เลขบัญชี MT5 (login/account) ส่งได้ถ้ามีใน Log เพื่อรู้ว่าเหตุเกิดกับบัญชีไหน (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) ไม่ใช่ความลับ
 */
const SECRET_KEY_RE = /pass|token|secret|cred|key|auth|cookie/i;

/** แปลง meta เป็นข้อความสั้น โดยตัดฟิลด์ลับออก (ซ้อนชั้นลึกไม่เกิน 2 ระดับ) */
function safeMeta(meta, depth = 0) {
  if (!meta || typeof meta !== 'object') return meta;
  const out = Array.isArray(meta) ? [] : {};
  for (const [k, v] of Object.entries(meta).slice(0, 30)) {
    if (SECRET_KEY_RE.test(k)) continue;
    out[k] = v && typeof v === 'object' ? (depth >= 2 ? '[object]' : safeMeta(v, depth + 1)) : v;
  }
  return out;
}
const QUEUE_MAX = 100;
const BATCH_MAX = 20;

/** ข้อความเดียวกันซ้ำภายในช่วงนี้นับเป็นรายการเดียว (กัน Log วนซ้ำทุกรอบ 3 วินาทีดันตารางเต็ม) */
const DEDUPE_MS = 5 * 60 * 1000;

function createRemoteLogger({ send, flushMs = 60_000, now = Date.now, setTimer = setInterval } = {}) {
  let queue = [];
  const seen = new Map();
  let timer = null;
  let flushing = false;

  /** เก็บเข้าคิว ไม่รอผลและไม่โยน Error */
  function enqueue(source, errOrMsg, level = 'ERROR', meta = null) {
    try {
      const message = String(errOrMsg instanceof Error ? errOrMsg.message : errOrMsg ?? '').slice(0, MESSAGE_MAX);
      if (!message) return false;
      const key = `${source}|${message}`;
      const t = now();
      if (seen.has(key) && t - seen.get(key) < DEDUPE_MS) return false;
      seen.set(key, t);
      if (seen.size > 500) for (const [k, at] of seen) if (t - at >= DEDUPE_MS) seen.delete(k);
      if (queue.length >= QUEUE_MAX) queue.shift();
      queue.push({
        scope: String(source || 'desktop').slice(0, 120),
        level: ['WARN', 'TRACE'].includes(String(level).toUpperCase()) ? String(level).toUpperCase() : 'ERROR',
        message,
        detail: [
          meta && Object.keys(meta).length ? `meta: ${JSON.stringify(safeMeta(meta))}` : '',
          errOrMsg instanceof Error && errOrMsg.stack ? errOrMsg.stack : ''
        ].filter(Boolean).join('\n').slice(0, DETAIL_MAX),
        at: t
      });
      return true;
    } catch {
      return false;
    }
  }

  /** ส่งขึ้นเว็บครั้งละไม่เกิน 20 รายการ ล้มเหลวให้ทิ้ง (ไม่ส่งซ้ำ ไม่ Log ซ้อน) */
  async function flush() {
    if (flushing || queue.length === 0) return 0;
    flushing = true;
    const batch = queue.slice(0, BATCH_MAX);
    queue = queue.slice(batch.length);
    try {
      const res = await send(batch);
      return res && res.ok ? batch.length : 0;
    } catch {
      return 0;
    } finally {
      flushing = false;
    }
  }

  function start() {
    if (timer) return;
    timer = setTimer(() => { flush(); }, flushMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { enqueue, flush, start, stop, size: () => queue.length };
}

module.exports = { createRemoteLogger, DEDUPE_MS, safeMeta };
