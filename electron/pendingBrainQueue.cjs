/**
 * คิวผลเรียนรู้สมอง AI ที่ส่งขึ้น Cloud D1 (ตาราง agent_brain_buckets) ไม่สำเร็จ เก็บใน .telmenty แล้วส่งซ้ำ [RULE-19, RULE-25]
 * บริบทธุรกิจ: เมื่อเน็ตหลุดหรือ Server ตอบ 429/5xx ชั่วคราว เดิมผลเทรดจริงและผลเทรดเงา (SHADOW:*) ที่ส่งไม่สำเร็จจะหายทันที
 * ทำให้สมองบน Cloud ไม่ได้เรียนรู้ต่อเนื่อง (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติแผนรอบที่ 3) [RULE-17]
 */
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { writeJsonAtomic, backupCorrupt } = require('./safeStore.cjs');

const MAX_ITEMS = 500;
const PER_FLUSH = 15;
const chains = new Map();

const brainQueuePath = (dataDir) => path.join(dataDir, 'trading', 'pending-brain-outcomes.json');

/** ทำทีละงานต่อไฟล์ กันการเพิ่มคิวกับการส่งคิวเขียนทับกัน */
function locked(file, job) {
  const next = (chains.get(file) || Promise.resolve()).then(job, job);
  chains.set(file, next.catch(() => {}));
  return next;
}

async function read(file) {
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch {
    await backupCorrupt(file);
    return [];
  }
}

function enqueueBrainOutcome(dataDir, outcome, owner = '') {
  if (!dataDir || !outcome || !outcome.marketId || !outcome.planId) return Promise.resolve();
  const file = brainQueuePath(dataDir);
  return locked(file, async () => {
    const list = await read(file);
    list.push({ owner: String(owner || ''), outcome, queuedAt: new Date().toISOString() });
    await writeJsonAtomic(file, list.slice(-MAX_ITEMS));
  });
}

/** ส่งคิวของเจ้าของปัจจุบันขึ้นตาราง agent_brain_buckets หยุดทันทีเมื่อ Server ไม่รับ แล้วรอรอบหน้า */
function flushBrainOutcomes(dataDir, push, owner = '') {
  if (!dataDir || typeof push !== 'function') return Promise.resolve({ sent: 0, left: 0 });
  const file = brainQueuePath(dataDir);
  const normOwner = String(owner || '');
  return locked(file, async () => {
    const list = await read(file);
    const done = new Set();
    for (const item of list) {
      if (done.size >= PER_FLUSH) break;
      if (!item?.outcome || String(item.owner || '') !== normOwner) continue;
      const res = await Promise.resolve(push(item.outcome)).catch(() => null);
      if (!res?.ok) break;
      done.add(item);
    }
    if (done.size) await writeJsonAtomic(file, list.filter((item) => !done.has(item)));
    return { sent: done.size, left: list.length - done.size };
  });
}

module.exports = { enqueueBrainOutcome, flushBrainOutcomes, brainQueuePath };
