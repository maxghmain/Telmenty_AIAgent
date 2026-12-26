/**
 * MT5 ประจำหน้าเทรด (v2.223.0, 16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-4, RULE-17, RULE-19]
 * หน้าเทรดเสริมแต่ละหน้ามี terminal64.exe ของตัวเองที่ ~/.telmenty/trading/profiles/<id>/mt5/
 * รันแบบ /portable จากโฟลเดอร์นั้น จึงไม่แย่ง MT5 กับบัญชีหลักหรือหน้าอื่น
 */
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const PROGRAM_FILE_RE = /\.(exe|dll|dat|ico)$/i;
/** ไฟล์ที่เก็บบัญชีที่เคยล็อกอิน — ห้ามติดไปกับหน้าใหม่ ไม่เช่นนั้นหน้าใหม่จะเข้าบัญชีเดิมเอง */
const ACCOUNT_FILE_RE = /^accounts/i;

function getProfilesRoot(home) {
  return path.join(home, '.telmenty', 'trading', 'profiles');
}

function getOwnTerminalPath(home, profileId) {
  return path.join(getProfilesRoot(home), profileId, 'mt5', 'terminal64.exe');
}

function samePath(a, b) {
  if (!a || !b) return false;
  return path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase();
}

function isInsideDir(child, parent) {
  const rel = path.relative(path.resolve(parent).toLowerCase(), path.resolve(String(child)).toLowerCase());
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** ค้นหา MT5 ที่ติดตั้งในเครื่อง (ชั้นเดียวใต้ Program Files) เพื่อใช้เป็นต้นฉบับสำหรับ copy */
function listInstalledTerminals(roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
  const found = [];
  for (const root of roots) {
    if (!root) continue;
    let dirs = [];
    try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const exe = path.join(root, d.name, 'terminal64.exe');
      if (fs.existsSync(exe)) found.push(exe);
    }
  }
  return found;
}

/** เลือกต้นฉบับให้ตรงโบรกเกอร์ของหน้านั้นก่อน (เช่น หน้า "XM" ใช้ "XM Global MT5") ไม่มีจึงใช้ตัว fallback */
function pickSourceTerminal(brokerLabel, candidates, fallback = '') {
  const tokens = String(brokerLabel || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !['mt5', 'global', 'metatrader'].includes(t));
  for (const exe of candidates) {
    const words = path.basename(path.dirname(exe)).toLowerCase().split(/[^a-z0-9]+/);
    if (tokens.some((t) => words.includes(t))) return exe;
  }
  return fallback || candidates[0] || '';
}

/** โบรกเกอร์ของหน้าเทรด: ใช้ brokerId ที่บันทึกไว้ก่อน หน้าเก่าที่ไม่มีให้เทียบจากชื่อใน Catalog */
function brokerKeyOf(profile, catalog) {
  const id = String(profile?.brokerId || '').trim().toLowerCase();
  if (id) return id;
  const label = String(profile?.brokerLabel || '').trim().toLowerCase();
  if (!label || label === 'global mt5') return 'global';
  const hit = Object.values(catalog).find((e) => String(e.label).toLowerCase() === label);
  return hit ? hit.id : '';
}

/**
 * ชื่อที่ผู้ใช้พิมพ์ หรือส่วนหน้าของ Server -> id โบรกเกอร์ใน Catalog ('' = ไม่แน่ใจ)
 * ต้องตรงทั้งชื่อ (ยอมให้ต่อท้ายได้ 2 ตัว เช่น ICMarketsSC) ห้ามเทียบแบบ "มีคำนี้อยู่ข้างใน"
 * เพราะ MaxMarkets มีตัว xm และผลลัพธ์นี้ถูกใช้ตัดสินใจเขียนทับ MT5 (16 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function catalogKeyForName(name, catalog) {
  const compact = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const wanted = compact(String(name || '').replace(/\(.*?\)/g, '').replace(/metatrader\s*5|\bmt5\b/gi, ''));
  if (!wanted) return '';
  for (const entry of Object.values(catalog)) {
    if (entry.id === 'global') continue;
    const label = compact(String(entry.label).replace(/\(.*?\)/g, ''));
    if (wanted === entry.id || wanted === label) return entry.id;
    if (label.length >= 8 && wanted.startsWith(label) && wanted.length - label.length <= 2) return entry.id;
  }
  return '';
}

/** MT5 ต้นฉบับที่ Server ของบัญชีบ่งบอก เช่น "XMGlobal-MT5 10" -> XM */
function findSourceForServer(server, catalog, findBroker) {
  const key = catalogKeyForName(String(server || '').split('-')[0], catalog);
  return key ? (findBroker(key) || '') : '';
}

/**
 * terminal64.exe ต้นฉบับของหน้าเทรด (16 ธ.ค. 2026 ผู้ใช้สั่ง)
 * หน้าที่ระบุโบรกเกอร์ต้องได้ MT5 ของโบรกเกอร์นั้นเท่านั้น หาไม่เจอให้คืนค่าว่าง ห้ามหยิบของโบรกเกอร์อื่นมาแทน
 * เฉพาะหน้า "Global MT5" ที่ใช้ MT5 ตัวไหนในเครื่องก็ได้
 */
function resolveBrokerSource({ profile, catalog, findBroker, listInstalled, findAny }) {
  // หน้าที่ถูกลบไปแล้วไม่มีข้อมูลโบรกเกอร์ ห้ามนับเป็น Global ไม่งั้นโฟลเดอร์เดิมจะถูกเขียนทับด้วย MT5 ตัวอื่น
  if (!profile) return '';
  const key = brokerKeyOf(profile, catalog);
  if (key === 'global') return findAny() || '';
  if (catalog[key]) return findBroker(key) || '';
  // เลือกจากรายการ "(Installed)": ต้องตรงกับชื่อโฟลเดอร์ทั้งชื่อ
  const label = String(profile?.brokerLabel || '').replace(/\s*\(installed\)\s*$/i, '').trim().toLowerCase();
  if (!label) return '';
  const exact = listInstalled().find((exe) => path.basename(path.dirname(exe)).toLowerCase() === label);
  if (exact) return exact;
  // พิมพ์ชื่อโบรกเกอร์เองโดยไม่เลือกจากรายการ เช่น "XM Global"
  const named = catalogKeyForName(label, catalog);
  return named ? (findBroker(named) || '') : '';
}

async function copyDirWithoutAccounts(src, dst, overwrite) {
  await fsp.mkdir(dst, { recursive: true });
  for (const ent of await fsp.readdir(src, { withFileTypes: true })) {
    if (ACCOUNT_FILE_RE.test(ent.name)) continue;
    const from = path.join(src, ent.name);
    const to = path.join(dst, ent.name);
    if (ent.isDirectory()) await copyDirWithoutAccounts(from, to, overwrite);
    else if (ent.isFile() && (overwrite || !fs.existsSync(to))) await fsp.copyFile(from, to);
  }
}

/**
 * MT5 ที่ติดตั้งแบบปกติเก็บรายชื่อ Server โบรกที่ค้นเพิ่ม (servers.dat) ไว้ใน %APPDATA%\MetaQuotes\Terminal\<hash>\config
 * โดย origin.txt บอกว่าเป็นของโฟลเดอร์ติดตั้งไหน ถ้าไม่ก๊อปไฟล์นี้ MT5 ของลูกค้าจะไม่รู้จัก Server ของโบรกที่ใช้ตัวติดตั้งกลาง
 * (19 ธ.ค. 2026 ผู้ใช้แจ้ง: ลูกค้าเข้า Interstellar ไม่ได้) ไม่ก๊อปไฟล์บัญชี [RULE-17]
 */
async function findDataServersDat(srcDir, appData) {
  const root = path.join(appData || '', 'MetaQuotes', 'Terminal');
  if (!appData || !fs.existsSync(root)) return '';
  for (const ent of await fsp.readdir(root, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    try {
      const origin = (await fsp.readFile(path.join(root, ent.name, 'origin.txt'), 'utf16le')).replace(/^\uFEFF/, '').replace(/\0/g, '').trim();
      if (!origin || !samePath(origin, srcDir)) continue;
      const file = path.join(root, ent.name, 'config', 'servers.dat');
      if (fs.existsSync(file)) return file;
    } catch { /* โฟลเดอร์ Common/Community ไม่มี origin.txt */ }
  }
  return '';
}

/**
 * เตรียม MT5 ลงโฟลเดอร์ของหน้าเทรด
 * - replace=false: มีอยู่แล้วไม่แตะ / ยังไม่มีจึง copy จาก sourceExe
 * - replace=true : ผู้ใช้เลือก terminal64.exe ของโบรกเกอร์ใหม่เอง → เปลี่ยนไฟล์โปรแกรมในโฟลเดอร์ของหน้านี้
 */
async function provisionProfileMt5({ home, profileId, sourceExe = '', replace = false, appData = process.env.APPDATA }) {
  const target = getOwnTerminalPath(home, profileId);
  if (fs.existsSync(target) && !replace) return { ok: true, path: target, copied: false };
  if (!sourceExe || !fs.existsSync(sourceExe)) {
    return { ok: false, path: target, code: 'NO_SOURCE', error: 'ไม่พบ MetaTrader 5 ต้นฉบับในเครื่อง (กดปุ่มติดตั้ง MT5 หรือกดปุ่มโฟลเดอร์เลือก terminal64.exe ของโบรกเกอร์)' };
  }
  if (samePath(sourceExe, target)) return { ok: true, path: target, copied: false };
  const srcDir = path.dirname(sourceExe);
  const dstDir = path.dirname(target);
  try {
    // เช็คว่า .exe ปลายทางไม่ถูก MT5 ล็อกอยู่ก่อนแตะไฟล์อื่น กันได้โฟลเดอร์ครึ่งเก่าครึ่งใหม่
    if (fs.existsSync(target)) await (await fsp.open(target, 'r+')).close();
    await fsp.mkdir(dstDir, { recursive: true });
    for (const ent of await fsp.readdir(srcDir, { withFileTypes: true })) {
      if (!ent.isFile() || !PROGRAM_FILE_RE.test(ent.name) || ACCOUNT_FILE_RE.test(ent.name)) continue;
      if (ent.name.toLowerCase() === 'terminal64.exe') continue;
      const to = path.join(dstDir, ent.name);
      if (replace || !fs.existsSync(to)) await fsp.copyFile(path.join(srcDir, ent.name), to);
    }
    const srcConfig = path.join(srcDir, 'Config');
    if (fs.existsSync(srcConfig)) await copyDirWithoutAccounts(srcConfig, path.join(dstDir, 'Config'), replace);
    const serversDat = await findDataServersDat(srcDir, appData);
    if (serversDat) {
      await fsp.mkdir(path.join(dstDir, 'Config'), { recursive: true });
      await fsp.copyFile(serversDat, path.join(dstDir, 'Config', 'servers.dat'));
    }
    // โหมดประหยัดทรัพยากรสำหรับ MT5 /portable: จำกัด MaxBars=5000 และปิด NewsEnable=0 ลด RAM/CPU เมื่อรันหลายตัว (26 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-19]
    await ensureLightweightMt5Config(dstDir);
    // copy ตัว .exe เป็นไฟล์สุดท้าย: ถ้าล้มกลางทาง รอบหน้าจะยังเห็นว่า "ยังไม่ได้ติดตั้ง" และทำใหม่
    await fsp.copyFile(sourceExe, target);
  } catch (err) {
    const busy = ['EBUSY', 'EPERM', 'EACCES'].includes(err?.code);
    return {
      ok: false,
      path: target,
      code: busy ? 'MT5_IN_USE' : 'COPY_FAILED',
      error: busy
        ? 'MT5 ของหน้านี้กำลังเปิดอยู่ กรุณาปิด MT5 ตัวนั้นก่อนแล้วลองใหม่'
        : `ติดตั้ง MT5 ลงโฟลเดอร์ของหน้านี้ไม่สำเร็จ: ${err?.message || err}`
    };
  }
  return { ok: true, path: target, copied: true };
}

/**
 * ตัดสินว่า Path ที่ผู้ใช้กด Save ใช้ได้ไหม และ Path ที่จะบันทึกจริงคืออะไร
 * - หน้าเสริม: บันทึกเป็น Path ในโฟลเดอร์ตัวเองเสมอ ถ้าเลือกไฟล์จากที่อื่น = copy โปรแกรมนั้นเข้ามา
 * - บัญชีหลัก: ห้ามชี้เข้าโฟลเดอร์ MT5 ของหน้าเสริม
 */
async function resolvePathForSave({ home, profileId, requestedPath = '', fallbackSource = '' }) {
  const requested = String(requestedPath || '').trim();
  const root = getProfilesRoot(home);
  if (profileId === 'default') {
    if (requested && isInsideDir(requested, root)) {
      return { ok: false, error: 'Path นี้เป็น MT5 ของหน้าเทรดอื่น บัญชีหลักใช้ร่วมไม่ได้' };
    }
    return { ok: true, path: requested };
  }
  const own = getOwnTerminalPath(home, profileId);
  if (!requested || samePath(requested, own)) {
    return provisionProfileMt5({ home, profileId, sourceExe: fallbackSource });
  }
  if (isInsideDir(requested, root)) {
    return { ok: false, error: 'Path นี้เป็น MT5 ของหน้าเทรดอื่น กรุณาเลือกตัวอื่น' };
  }
  if (path.basename(requested).toLowerCase() !== 'terminal64.exe') {
    return { ok: false, error: 'กรุณาเลือกไฟล์ terminal64.exe' };
  }
  return provisionProfileMt5({ home, profileId, sourceExe: requested, replace: true });
}

/**
 * สร้าง/อัปเดตไฟล์ Config/common.ini แบบประหยัดทรัพยากรให้ MT5 /portable (26 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-19]
 * ลดการโหลดแท่งเทียนย้อนหลัง (MaxBars=5000) และปิดข่าว (NewsEnable=0) เพื่อลด RAM/CPU เวลารัน MT5 หลายโปรไฟล์พร้อมกัน
 */
async function ensureLightweightMt5Config(mt5Dir) {
  const cfgDir = path.join(mt5Dir, 'Config');
  const iniPath = path.join(cfgDir, 'common.ini');
  await fsp.mkdir(cfgDir, { recursive: true });
  if (fs.existsSync(iniPath)) return false;
  const content = ['[Common]', 'NewsEnable=0', '', '[Charts]', 'MaxBars=5000', 'PrintColor=0', ''].join('\r\n');
  await fsp.writeFile(iniPath, content, 'utf8');
  return true;
}

/** เขียนไฟล์ vault โดยเก็บสำเนาก่อนหน้าไว้เป็น .bak เผื่อต้องกู้ Login/Password */
async function writeVaultFile(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) await fsp.copyFile(file, `${file}.bak`);
  await fsp.writeFile(file, JSON.stringify(data, null, 2), 'utf8');
}

module.exports = {
  getProfilesRoot,
  getOwnTerminalPath,
  samePath,
  isInsideDir,
  listInstalledTerminals,
  pickSourceTerminal,
  brokerKeyOf,
  resolveBrokerSource,
  catalogKeyForName,
  findSourceForServer,
  provisionProfileMt5,
  ensureLightweightMt5Config,
  resolvePathForSave,
  writeVaultFile
};
