/**
 * ตรวจและซ่อม MT5 ของหน้าเทรดเสริมที่ได้ไฟล์ของโบรกเกอร์อื่นมา (v2.234.0, 16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-4, RULE-17, RULE-19]
 *
 * ปัญหาเดิม : terminal64.exe ของ XM กับ FBS เป็นไฟล์เดียวกัน ตัวที่บอกว่าเป็นโบรกเกอร์ไหนคือ Config/terminal.lic
 *             หน้า XM ที่เคยได้ไฟล์ FBS ไป ซ่อมไม่ได้เพราะ MT5 ของหน้านั้นเปิดค้างและล็อกไฟล์อยู่
 * ลำดับที่ใช้ : 1) เทียบ terminal.lic ของหน้ากับของโบรกเกอร์ที่ถูกต้อง
 *              2) ถ้าเป็นของโบรกเกอร์อื่น: หยุด Daemon -> ปิดเฉพาะโปรแกรม MT5 ที่รันจากโฟลเดอร์ของหน้านี้ -> copy ทับ -> เทียบซ้ำ
 *              3) ซ่อมไม่ได้: คืน error ให้ผู้เรียกงดสั่ง MT5 ตัวนั้น
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const mt5Profile = require('./mt5Profile.cjs');

/** มีไฟล์นี้ = เคยเริ่มซ่อมแล้วยังไม่จบ ไฟล์ในโฟลเดอร์อาจผสมสองโบรกเกอร์ ดู terminal.lic อย่างเดียวไม่ได้ */
const PENDING_FILE = '.telmenty-repair-pending';

function readLicense(terminalExe) {
  try { return fs.readFileSync(path.join(path.dirname(terminalExe), 'Config', 'terminal.lic')); } catch { return null; }
}

/**
 * คืน true เฉพาะเมื่อ "แน่ใจ" ว่าเป็นของโบรกเกอร์อื่น คือ license ไม่ตรงต้นฉบับ และตรงกับ MT5 ตัวอื่นที่ติดตั้งอยู่
 * license ที่ไม่ตรงกับใครเลย (เช่น MT5 อัปเดตตัวเอง) ไม่แตะ กันการปิด MT5 วนไม่จบ
 */
function hasForeignLicense(ownExe, expectedExe, installedExes) {
  const own = readLicense(ownExe);
  const expected = readLicense(expectedExe);
  if (!own || !expected || own.equals(expected)) return false;
  return installedExes.some((exe) => !mt5Profile.samePath(exe, expectedExe) && readLicense(exe)?.equals(own));
}

function run(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 15_000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

/**
 * PID ของโปรแกรม MT5 ทุกตัวที่รันจากโฟลเดอร์ของหน้านี้เท่านั้น — MT5 ของบัญชีอื่นต้องไม่ติดมา
 * ต้องรวม MetaEditor64 / metatester64 ด้วย: MT5 เปิด MetaEditor ขึ้นมา compile เอง และมันล็อกไฟล์ต่อแม้ปิด terminal64 แล้ว
 */
async function listTerminalPids(terminalExe) {
  if (process.platform !== 'win32') return [];
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='terminal64.exe' OR Name='MetaEditor64.exe' OR Name='metatester64.exe'\" | ForEach-Object { \"$($_.ProcessId)|$($_.ExecutablePath)\" }"]);
  const dir = path.dirname(terminalExe);
  return out.split(/\r?\n/)
    .map((line) => line.split('|'))
    .filter(([, exe]) => exe && mt5Profile.isInsideDir(exe.trim(), dir))
    .map(([pid]) => Number(pid))
    .filter((pid) => pid > 0);
}

async function killPid(pid) {
  await run('taskkill', ['/F', '/PID', String(pid)]).catch(() => {});
}

function createBrandGuard({
  home,
  resolveExpectedSource,
  stopDaemon,
  logError = () => {},
  listInstalled = mt5Profile.listInstalledTerminals,
  listPids = listTerminalPids,
  kill = killPid,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now
}) {
  const inFlight = new Map();
  const lastFailure = new Map();

  async function check(profileId, server) {
    const own = mt5Profile.getOwnTerminalPath(home, profileId);
    if (!fs.existsSync(own)) return { ok: true };
    const expected = await resolveExpectedSource(profileId, server);
    const pending = path.join(path.dirname(own), PENDING_FILE);
    const unfinished = fs.existsSync(pending);
    if (!expected) {
      return unfinished ? { ok: false, error: 'MT5 ของหน้านี้ซ่อมค้างไว้ และหา MT5 ต้นฉบับของโบรกเกอร์ไม่พบ' } : { ok: true };
    }
    if (!unfinished && !hasForeignLicense(own, expected, listInstalled())) {
      lastFailure.delete(profileId);
      return { ok: true };
    }
    const failed = lastFailure.get(profileId);
    if (failed && now() - failed.at < 30_000) return { ok: false, error: failed.error };

    const brand = path.basename(path.dirname(expected));
    let detail = '';
    fs.writeFileSync(pending, new Date(now()).toISOString());
    for (let attempt = 0; attempt < 4; attempt += 1) {
      stopDaemon(profileId);
      try {
        for (const pid of await listPids(own)) await kill(pid);
      } catch (err) {
        detail = err?.message || String(err);
      }
      await sleep(700);
      const res = await mt5Profile.provisionProfileMt5({ home, profileId, sourceExe: expected, replace: true });
      if (res.ok && readLicense(own)?.equals(readLicense(expected))) {
        fs.rmSync(pending, { force: true });
        lastFailure.delete(profileId);
        return { ok: true, healed: true };
      }
      detail = res.error || detail || 'terminal.lic ยังไม่ตรงหลัง copy';
    }
    const error = `MT5 ของหน้านี้เป็นของโบรกเกอร์อื่น และเปลี่ยนเป็น ${brand} ไม่สำเร็จ: ${detail}`;
    lastFailure.set(profileId, { at: now(), error });
    logError(new Error(error), { profileId });
    return { ok: false, error };
  }

  /** คำขอที่เข้ามาพร้อมกันของหน้าเดียวกันรอผลการซ่อมรอบเดียวกัน */
  return function ensureBrand(profileId, server = '') {
    if (!inFlight.has(profileId)) {
      inFlight.set(profileId, check(profileId, server).finally(() => inFlight.delete(profileId)));
    }
    return inFlight.get(profileId);
  };
}

module.exports = { createBrandGuard, hasForeignLicense, listTerminalPids };
