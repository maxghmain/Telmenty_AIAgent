/**
 * บันทึกไฟล์สถานะใน .telmenty แบบไม่ให้ข้อมูลหาย [RULE-19]
 * บริบทธุรกิจ: ledger.json (พอร์ต/ไม้ค้าง) และ ai-memory.json (สมอง) ถูกเขียนถี่จากหลายจุดพร้อมกัน
 * ถ้าโปรแกรมดับกลางการเขียน ไฟล์จะขาดครึ่งและรอบเปิดใหม่จะเขียนทับด้วยค่าว่าง
 * (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ)
 */
'use strict';

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');

const queues = new Map();
let seq = 0;
const tmpName = (file) => `${file}.${process.pid}.${seq += 1}.tmp`;

/** เขียนลงไฟล์ชั่วคราวแล้วสลับชื่อ เรียงคิวต่อไฟล์เพื่อไม่ให้การเขียนซ้อนกัน */
function writeJsonAtomic(file, data) {
  const body = JSON.stringify(data, null, 2);
  const run = async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = tmpName(file);
    await fs.writeFile(tmp, body, 'utf8');
    try {
      await fs.rename(tmp, file);
    } catch {
      // Windows: โปรแกรมสแกนไวรัสอาจจับไฟล์ปลายทางอยู่ชั่วคราว จึงเขียนตรงแทนเพื่อไม่ให้ข้อมูลรอบนี้หาย
      await fs.writeFile(file, body, 'utf8');
      await fs.rm(tmp, { force: true });
    }
  };
  const next = (queues.get(file) || Promise.resolve()).then(run, run);
  queues.set(file, next);
  return next;
}

function writeJsonAtomicSync(file, data) {
  fsSync.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = tmpName(file);
  fsSync.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  try {
    fsSync.renameSync(tmp, file);
  } catch {
    fsSync.copyFileSync(tmp, file);
    fsSync.rmSync(tmp, { force: true });
  }
}

/** เก็บสำเนาไฟล์ที่อ่านไม่ได้ไว้กู้ด้วยมือ ก่อนที่โปรแกรมจะเขียนค่าใหม่ทับ */
async function backupCorrupt(file) {
  const target = `${file}.corrupt-${Date.now()}`;
  await fs.copyFile(file, target);
  return target;
}

module.exports = { writeJsonAtomic, writeJsonAtomicSync, backupCorrupt };
