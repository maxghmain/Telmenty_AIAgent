/**
 * คิวประวัติ Order ที่ส่งขึ้น Cloud D1 (ตาราง agent_trade_orders) ไม่สำเร็จ เก็บใน .telmenty แล้วส่งซ้ำ [RULE-19, RULE-25]
 * บริบทธุรกิจ: เน็ตหลุดหรือ Server ปฏิเสธชั่วคราว เดิมประวัติไม้นั้นหาย วิเคราะห์กำไรขาดทุนจึงไม่ครบ
 * Server ใช้ id เดิมแบบ onConflictDoNothing จึงส่งซ้ำได้โดยไม่เกิดแถวซ้ำ
 * ผูกเจ้าของบัญชีไว้ กันประวัติของ User หนึ่งถูกส่งเข้าบัญชีของอีก User
 * (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ)
 */
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { writeJsonAtomic, backupCorrupt } = require('./safeStore.cjs');

const MAX_ITEMS = 300;
const PER_FLUSH = 10;
const chains = new Map();

const queuePath = (dataDir) => path.join(dataDir, 'trading', 'pending-cloud-orders.json');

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

function enqueueOrder(dataDir, order, owner = '') {
  const file = queuePath(dataDir);
  return locked(file, async () => {
    const list = (await read(file)).filter((item) => item?.order?.id !== order.id);
    list.push({ owner, order, queuedAt: new Date().toISOString() });
    await writeJsonAtomic(file, list.slice(-MAX_ITEMS));
  });
}

/** ส่งคิวของเจ้าของปัจจุบัน หยุดทันทีเมื่อ Server ไม่รับ แล้วรอรอบหน้า */
function flushOrders(dataDir, push, owner = '') {
  const file = queuePath(dataDir);
  return locked(file, async () => {
    const list = await read(file);
    const done = new Set();
    for (const item of list) {
      if (done.size >= PER_FLUSH) break;
      if (!item?.order || item.owner !== owner) continue;
      const res = await Promise.resolve(push(item.order)).catch(() => null);
      if (!res?.ok) break;
      done.add(item);
    }
    if (done.size) await writeJsonAtomic(file, list.filter((item) => !done.has(item)));
    return { sent: done.size, left: list.length - done.size };
  });
}

module.exports = { enqueueOrder, flushOrders, queuePath };
