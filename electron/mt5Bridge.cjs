/**
 * ============================================================================
 * ตัวกลางเชื่อมต่อ Exness MT5 Python Bridge (electron/mt5Bridge.cjs)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   เรียก electron/mt5Bridge.py ด้วย child_process.spawn (ไม่ผ่าน Shell เพื่อความปลอดภัย)
 *   ส่งคำสั่งผ่าน stdin JSON และรับผลลัพธ์ JSON กลับมาให้ AutoTradingEngine
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-30 | Thanaphon Phetsuwan | สร้าง Exness MT5 Node-to-Python Bridge (v2.33.0)
 */

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

// แปลง app.asar -> app.asar.unpacked เพื่อให้ python.exe ภายนอกอ่าน mt5Bridge.py ได้เมื่อ Build เป็น .exe (1 ธ.ค. ผู้ใช้สั่ง)
const BRIDGE_SCRIPT = path.join(__dirname, 'mt5Bridge.py').replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
// ตัวติดตั้ง MetaTrader 5 Official แยกตาม Broker (HTTP 200 OK จาก MetaQuotes Official CDN) (16 ธ.ค. 2026 ผู้ใช้สั่ง)
const GLOBAL_MT5_INSTALLER_URL = 'https://download.mql5.com/cdn/web/metaquotes.software.corp/mt5/mt5setup.exe';
const EXNESS_MT5_INSTALLER_URL = GLOBAL_MT5_INSTALLER_URL;
const BROKER_MT5_CATALOG = {
  exness: {
    id: 'exness',
    label: 'Exness (Official MT5)',
    installerUrl: 'https://download.mql5.com/cdn/web/exness.technologies.ltd/mt5/exness5setup.exe',
    installerFile: 'exness5setup.exe',
    folderKeywords: ['exness']
  },
  xm: {
    id: 'xm',
    label: 'XM Global (Official MT5)',
    installerUrl: 'https://download.mql5.com/cdn/web/xm.global.limited/mt5/xmglobal5setup.exe',
    installerFile: 'xmglobal5setup.exe',
    folderKeywords: ['xm global', 'xmtrading', 'xm ']
  },
  fbs: {
    id: 'fbs',
    label: 'FBS (Official MT5)',
    installerUrl: 'https://download.mql5.com/cdn/web/fbs.markets.inc/mt5/fbs5setup.exe',
    installerFile: 'fbs5setup.exe',
    folderKeywords: ['fbs']
  },
  iux: {
    id: 'iux',
    label: 'IUX Markets (Official MT5)',
    installerUrl: 'https://download.mql5.com/cdn/web/iux.markets.limited/mt5/iuxmarkets5setup.exe',
    installerFile: 'iuxmarkets5setup.exe',
    folderKeywords: ['iux']
  },
  cxm: {
    id: 'cxm',
    label: 'CXM (Direct / Global MT5)',
    installerUrl: GLOBAL_MT5_INSTALLER_URL,
    installerFile: 'mt5setup.exe',
    folderKeywords: ['cxm']
  },
  pepperstone: {
    id: 'pepperstone',
    label: 'Pepperstone (Official MT5)',
    installerUrl: 'https://download.mql5.com/cdn/web/pepperstone.group.limited/mt5/pepperstone5setup.exe',
    installerFile: 'pepperstone5setup.exe',
    folderKeywords: ['pepperstone']
  },
  fpmarkets: {
    id: 'fpmarkets',
    label: 'FP Markets (Official MT5)',
    installerUrl: 'https://download.mql5.com/cdn/web/first.prudential.markets/mt5/fpmarkets5setup.exe',
    installerFile: 'fpmarkets5setup.exe',
    folderKeywords: ['fp markets', 'fpmarkets']
  },
  tickmill: {
    id: 'tickmill',
    label: 'Tickmill (Official MT5)',
    installerUrl: 'https://download.mql5.com/cdn/web/tickmill.uk.ltd/mt5/tickmill5setup.exe',
    installerFile: 'tickmill5setup.exe',
    folderKeywords: ['tickmill']
  },
  icmarkets: {
    id: 'icmarkets',
    label: 'IC Markets (Global MT5)',
    installerUrl: GLOBAL_MT5_INSTALLER_URL,
    installerFile: 'mt5setup.exe',
    folderKeywords: ['icmarkets', 'ic markets', 'raw trading']
  },
  vantage: {
    id: 'vantage',
    label: 'Vantage (Global MT5)',
    installerUrl: GLOBAL_MT5_INSTALLER_URL,
    installerFile: 'mt5setup.exe',
    folderKeywords: ['vantage']
  },
  fusion: {
    id: 'fusion',
    label: 'Fusion Markets (Global MT5)',
    installerUrl: GLOBAL_MT5_INSTALLER_URL,
    installerFile: 'mt5setup.exe',
    folderKeywords: ['fusion']
  },
  capital: {
    id: 'capital',
    label: 'Capital.com (Global MT5)',
    installerUrl: GLOBAL_MT5_INSTALLER_URL,
    installerFile: 'mt5setup.exe',
    folderKeywords: ['capital.com', 'capital']
  },
  roboforex: {
    id: 'roboforex',
    label: 'RoboForex (Global MT5)',
    installerUrl: GLOBAL_MT5_INSTALLER_URL,
    installerFile: 'mt5setup.exe',
    folderKeywords: ['roboforex']
  },
  axi: {
    id: 'axi',
    label: 'Axi (Official MT5)',
    installerUrl: 'https://download.mql5.com/cdn/web/axicorp.financial.services/mt5/axi5setup.exe',
    installerFile: 'axi5setup.exe',
    folderKeywords: ['axi']
  },
  kvb: {
    id: 'kvb',
    label: 'KVB (Global MT5)',
    installerUrl: GLOBAL_MT5_INSTALLER_URL,
    installerFile: 'mt5setup.exe',
    folderKeywords: ['kvb']
  },
  interstellar: {
    id: 'interstellar',
    label: 'Interstellar (Global MT5)',
    installerUrl: GLOBAL_MT5_INSTALLER_URL,
    installerFile: 'mt5setup.exe',
    folderKeywords: ['interstellar']
  },
  mhmarkets: {
    id: 'mhmarkets',
    label: 'MH Markets (Global MT5)',
    installerUrl: GLOBAL_MT5_INSTALLER_URL,
    installerFile: 'mt5setup.exe',
    folderKeywords: ['mh markets', 'mhmarkets']
  },
  global: {
    id: 'global',
    label: 'Global MT5 (Other Brokers)',
    installerUrl: GLOBAL_MT5_INSTALLER_URL,
    installerFile: 'mt5setup.exe',
    folderKeywords: ['metatrader 5', 'mt5']
  }
};
const OFFICIAL_PYTHON_INSTALLER_URL = 'https://www.python.org/ftp/python/3.12.8/python-3.12.8-amd64.exe';
const PORTABLE_PYTHON_EMBED_URL = 'https://www.python.org/ftp/python/3.12.8/python-3.12.8-embed-amd64.zip';
const GET_PIP_URL = 'https://bootstrap.pypa.io/get-pip.py';

const MT5_SUPPORTED_PY_MIN = [3, 8];
const MT5_SUPPORTED_PY_MAX = [3, 12];

/** คืน Path โฟลเดอร์ Portable Python 3.12.8 ภายใต้ ~/.telmenty (RULE-19) — ไม่ต้องใช้สิทธิ์ Admin และไม่ชน MSI Lock (16 ธ.ค. 2026 ผู้ใช้สั่ง) */
function getPortablePythonDir() {
  return path.join(os.homedir(), '.telmenty', 'python312');
}

function getPortablePythonExe() {
  return path.join(getPortablePythonDir(), 'python.exe');
}

/**
 * ตรวจสอบว่าเป็นเวอร์ชัน Python ที่ MetaTrader5 บน Windows รองรับจริง (3.8 - 3.12, 64-bit)
 * ป้องกัน Error: "No matching distribution found for MetaTrader5" บน Python 3.13+ (14 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 */
function isSupportedMt5PythonSpec(major, minor, is64Bit = true) {
  const maj = Number(major);
  const min = Number(minor);
  if (!is64Bit || !Number.isFinite(maj) || !Number.isFinite(min)) return false;
  if (maj !== MT5_SUPPORTED_PY_MIN[0]) return false;
  return min >= MT5_SUPPORTED_PY_MIN[1] && min <= MT5_SUPPORTED_PY_MAX[1];
}

let cachedPythonSpec = undefined;
function resolvePythonExecutable(forceRefresh = false) {
  if (!forceRefresh && cachedPythonSpec !== undefined) return cachedPythonSpec;
  // จัดลำดับหา Portable Python (~/.telmenty/python312) และ Python 3.12 -> 3.8 ก่อนเสมอ เพื่อไม่ให้หยิบ Python 3.13/3.14 หรือ WindowsApps stub ที่ติดตั้ง MetaTrader5 ไม่ได้ (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  const candidates = [];
  const portableExe = getPortablePythonExe();
  if (fs.existsSync(portableExe)) {
    candidates.push({ cmd: portableExe, prefixArgs: [], isPortable: true });
  }
  candidates.push(
    { cmd: 'py', prefixArgs: ['-3.12'] },
    { cmd: 'py', prefixArgs: ['-3.11'] },
    { cmd: 'py', prefixArgs: ['-3.10'] },
    { cmd: 'py', prefixArgs: ['-3.9'] },
    { cmd: 'py', prefixArgs: ['-3.8'] }
  );
  const roots = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python'),
    'C:\\',
    process.env.ProgramFiles || 'C:\\Program Files'
  ].filter(Boolean);
  const foundExe = [];
  for (const root of roots) {
    try {
      const dirs = fs.readdirSync(root, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory() || !/^python3/i.test(d.name)) continue;
        const exe = path.join(root, d.name, 'python.exe');
        if (fs.existsSync(exe)) foundExe.push({ name: d.name, exe });
      }
    } catch {
      // ignore permission errors
    }
  }
  foundExe.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
  for (const item of foundExe) {
    candidates.push({ cmd: item.exe, prefixArgs: [] });
  }
  candidates.push({ cmd: 'python', prefixArgs: [] }, { cmd: 'py', prefixArgs: ['-3'] });

  const pyCheck = 'import sys; v=sys.version_info[:2]; p=(sys.executable or "").lower(); sys.exit(0 if (sys.maxsize > 2**32 and (3,8) <= v <= (3,12) and "windowsapps" not in p) else 1)';
  for (const c of candidates) {
    try {
      const r = spawnSync(c.cmd, [...c.prefixArgs, '-c', pyCheck], { windowsHide: true, timeout: 3000, stdio: 'ignore' });
      if (r.status === 0) {
        cachedPythonSpec = c;
        return c;
      }
    } catch {
      // ignore missing binary
    }
  }
  cachedPythonSpec = null;
  return null;
}

const COMMON_MT5_PATHS = [
  'C:\\Program Files\\MetaTrader 5 EXNESS\\terminal64.exe',
  'C:\\Program Files\\Exness\\MetaTrader 5\\terminal64.exe',
  'C:\\Program Files\\MetaTrader 5\\terminal64.exe',
  'C:\\Program Files\\XM Global MT5\\terminal64.exe',
  'C:\\Program Files\\ICMarkets - MetaTrader 5\\terminal64.exe',
  'C:\\Program Files\\Pepperstone MetaTrader 5\\terminal64.exe',
  'C:\\Program Files\\FBS MetaTrader 5\\terminal64.exe',
  'C:\\Program Files\\Vantage International MT5\\terminal64.exe',
  'C:\\Program Files\\HFM MetaTrader 5\\terminal64.exe',
  'C:\\Program Files\\OctaFX MetaTrader 5\\terminal64.exe',
  'C:\\Program Files\\RoboForex - MetaTrader 5\\terminal64.exe',
  'C:\\Program Files\\Tickmill MT5 Terminal\\terminal64.exe',
  'C:\\Program Files\\Eightcap MetaTrader 5\\terminal64.exe',
  'C:\\Program Files (x86)\\MetaTrader 5 EXNESS\\terminal64.exe',
  'C:\\Program Files (x86)\\MetaTrader 5\\terminal64.exe'
];

/**
 * ค้นหา terminal64.exe ของทุก Broker บนเครื่อง (Exness, XM, IC Markets, Pepperstone, FBS, Vantage, HFM, OctaFX, RoboForex, Tickmill ฯลฯ)
 * สแกนโฟลเดอร์ย่อยชั้นที่ 1 ทั้งหมดโดยไม่จำกัดเฉพาะชื่อโฟลเดอร์ Exness/MT5 (14 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function findMt5TerminalPath() {
  for (const p of COMMON_MT5_PATHS) {
    if (fs.existsSync(p)) return p;
  }
  const roots = [
    process.env.ProgramFiles || 'C:\\Program Files',
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    path.join(process.env.LOCALAPPDATA || '', 'Programs'),
    'C:\\',
    'D:\\'
  ].filter(Boolean);
  for (const root of roots) {
    try {
      const dirs = fs.readdirSync(root, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const candidate = path.join(root, d.name, 'terminal64.exe');
        if (fs.existsSync(candidate)) return candidate;
      }
    } catch {
      // ignore permission errors or missing drives
    }
  }
  return '';
}

let cachedPkgInstalled = null;
function isMt5PythonPkgInstalled() {
  if (cachedPkgInstalled === true) return Promise.resolve(true);
  const py = resolvePythonExecutable();
  if (!py) return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = spawn(py.cmd, [...py.prefixArgs, '-c', 'import importlib.util; print("1" if importlib.util.find_spec("MetaTrader5") else "0")'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.on('close', () => {
      const ok = out.trim() === '1';
      if (ok) cachedPkgInstalled = true;
      resolve(ok);
    });
    child.on('error', () => resolve(false));
  });
}

let activeSuppressTimer = null;
function suppressMt5WindowLoop(durationMs = 6000, intervalMs = 350) {
  if (activeSuppressTimer) {
    clearInterval(activeSuppressTimer);
    activeSuppressTimer = null;
  }
  const deadline = Date.now() + durationMs;
  let inFlight = false;
  const tick = () => {
    if (Date.now() > deadline) {
      if (activeSuppressTimer) {
        clearInterval(activeSuppressTimer);
        activeSuppressTimer = null;
      }
      return;
    }
    // ตรวจสถานะคิวจากทุกโปรไฟล์ใน mt5Daemons Map (แก้ ReferenceError ตัวแปรคิวเดิม — 16 ธ.ค. 2026)
    const anyDaemonBusy = Array.from(mt5Daemons.values()).some((slot) => slot.active || slot.queue.length > 0);
    if (inFlight || anyDaemonBusy) return;
    inFlight = true;
    runMt5BridgeCommand({ action: 'hide_mt5' }, 2500)
      .catch(() => {})
      .finally(() => { inFlight = false; });
  };
  tick();
  activeSuppressTimer = setInterval(tick, intervalMs);
  if (typeof activeSuppressTimer.unref === 'function') {
    activeSuppressTimer.unref();
  }
}

function launchMt5Minimized(terminalPath) {
  if (!terminalPath || !fs.existsSync(terminalPath)) return false;
  try {
    // เปิด terminal64.exe บน Hidden Virtual Desktop (CreateDesktopW) และห้าม Fallback spawn GUI บนหน้าจอหลัก (2 ธ.ค. ผู้ใช้แจ้ง)
    runMt5BridgeCommand({ action: 'launch_hidden', path: terminalPath }, 7000)
      .then(() => {
        suppressMt5WindowLoop(12000, 250);
      })
      .catch(() => {});
    return true;
  } catch {
    return false;
  }
}

function emitSetupProgress(onProgress, payload) {
  if (typeof onProgress === 'function') {
    try { onProgress(payload); } catch { /* ignore */ }
  }
}

/**
 * ตรวจสอบและซ่อม pip ให้ Python ที่เลือกใช้งานได้จริง (ลอง ensurepip -> fallback ดาวน์โหลด get-pip.py)
 * แก้ปัญหา User เครื่องใหม่ติดตั้ง pip ล้มเหลวหรือได้ Python ที่ไม่มี pip (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 */
async function ensurePipForPython(py, downloadDir = path.join(os.homedir(), '.telmenty', 'trading'), onProgress = null) {
  if (!py) return { ok: false, error: 'ไม่พบ Python executable สำหรับติดตั้ง pip' };
  const checkPip = () => spawnSync(py.cmd, [...py.prefixArgs, '-m', 'pip', '--version'], { windowsHide: true, timeout: 8000, stdio: 'ignore' }).status === 0;
  if (checkPip()) return { ok: true, method: 'existing' };

  emitSetupProgress(onProgress, { step: 'pip', percent: 42, message: 'กำลังติดตั้ง pip ด้วย ensurepip...' });
  const ep = spawnSync(py.cmd, [...py.prefixArgs, '-m', 'ensurepip', '--upgrade'], { windowsHide: true, timeout: 60_000, encoding: 'utf8' });
  if (ep.status === 0 && checkPip()) return { ok: true, method: 'ensurepip' };

  // Fallback: ดาวน์โหลด get-pip.py จาก PyPA มาติดตั้งโดยตรง (จำเป็นสำหรับ Embeddable Python และเครื่องที่ ensurepip พัง)
  emitSetupProgress(onProgress, { step: 'pip', percent: 48, message: 'กำลังดาวน์โหลด get-pip.py เพื่อติดตั้ง pip...' });
  await fsp.mkdir(downloadDir, { recursive: true });
  const getPipPath = path.join(downloadDir, 'get-pip.py');
  const controller = new AbortController();
  const dlTimer = setTimeout(() => controller.abort(), 60_000);
  try {
    const res = await fetch(GET_PIP_URL, { signal: controller.signal });
    if (!res.ok) throw new Error(`ดาวน์โหลด get-pip.py ไม่สำเร็จ (HTTP ${res.status})`);
    const text = await res.text();
    if (!text || text.length < 1024 || !text.includes('def main')) {
      throw new Error('ไฟล์ get-pip.py ไม่สมบูรณ์');
    }
    await fsp.writeFile(getPipPath, text, 'utf8');
  } catch (err) {
    return { ok: false, error: err?.message || 'ดาวน์โหลด get-pip.py ล้มเหลว' };
  } finally {
    clearTimeout(dlTimer);
  }

  emitSetupProgress(onProgress, { step: 'pip', percent: 54, message: 'กำลังรัน get-pip.py ติดตั้ง pip...' });
  const gpRes = await new Promise((resolve) => {
    let settled = false;
    let errBuf = '';
    const child = spawn(py.cmd, [...py.prefixArgs, getPipPath, '--no-warn-script-location', '--disable-pip-version-check'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const t = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch {}
      resolve({ ok: false, error: 'รัน get-pip.py ใช้เวลาเกิน 120 วินาที' });
    }, 120_000);
    child.stderr.on('data', (d) => { errBuf += d.toString('utf8'); });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      resolve({ ok: code === 0, error: code === 0 ? '' : (errBuf.slice(-400) || `get-pip exit code ${code}`) });
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      resolve({ ok: false, error: e.message });
    });
  });

  if (gpRes.ok && checkPip()) return { ok: true, method: 'get-pip' };
  return { ok: false, error: gpRes.error || 'ติดตั้ง pip ไม่สำเร็จหลังรัน get-pip.py' };
}

/**
 * ติดตั้ง Portable Python 3.12.8 (Windows Embeddable Zip) ลง ~/.telmenty/python312 (RULE-19)
 * ข้อดี: ไม่ต้องใช้สิทธิ์ Admin, ไม่ติด MSI Lock (1618), ไม่ยุ่ง System PATH, เปิด import site + ติดตั้ง pip ครบจบในตัว (16 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
async function ensurePortablePython312(downloadDir = path.join(os.homedir(), '.telmenty', 'trading'), onProgress = null) {
  const portableDir = getPortablePythonDir();
  const portableExe = getPortablePythonExe();
  if (fs.existsSync(portableExe)) {
    const py = { cmd: portableExe, prefixArgs: [], isPortable: true };
    const pipRes = await ensurePipForPython(py, downloadDir, onProgress);
    if (pipRes.ok) {
      cachedPythonSpec = py;
      return { ok: true, py, method: 'portable_existing' };
    }
  }

  await fsp.mkdir(downloadDir, { recursive: true });
  await fsp.mkdir(portableDir, { recursive: true });
  const zipPath = path.join(downloadDir, 'python-3.12.8-embed-amd64.zip');

  emitSetupProgress(onProgress, { step: 'python', percent: 15, message: 'กำลังดาวน์โหลด Portable Python 3.12.8...' });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const res = await fetch(PORTABLE_PYTHON_EMBED_URL, { signal: controller.signal });
    if (!res.ok) throw new Error(`ดาวน์โหลด Portable Python 3.12.8 ไม่สำเร็จ (HTTP ${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    // ตรวจ Magic Bytes ไฟล์ .zip (PK Header: 0x50 0x4B) ตาม RULE-2
    if (buf.length < 1024 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
      throw new Error('ไฟล์ Portable Python ZIP ไม่ถูกต้อง (Invalid PK Header)');
    }
    await fsp.writeFile(zipPath, buf);
  } catch (err) {
    return { ok: false, py: null, error: err?.message || 'ดาวน์โหลด Portable Python ล้มเหลว' };
  } finally {
    clearTimeout(timer);
  }

  emitSetupProgress(onProgress, { step: 'python', percent: 28, message: 'กำลังแตกไฟล์ Portable Python 3.12.8 ลง ~/.telmenty/python312...' });
  const unzipRes = await new Promise((resolve) => {
    let settled = false;
    let errBuf = '';
    const psCmd = `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${portableDir.replace(/'/g, "''")}' -Force`;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    });
    const t = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch {}
      resolve({ ok: false, error: 'แตกไฟล์ Portable Python ใช้เวลาเกิน 60 วินาที' });
    }, 60_000);
    child.stderr.on('data', (d) => { errBuf += d.toString('utf8'); });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      resolve({ ok: code === 0, error: code === 0 ? '' : (errBuf.slice(-300) || `Expand-Archive exit ${code}`) });
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      resolve({ ok: false, error: e.message });
    });
  });

  if (!unzipRes.ok || !fs.existsSync(portableExe)) {
    return { ok: false, py: null, error: unzipRes.error || 'ไม่พบ python.exe หลังแตกไฟล์ Portable Python' };
  }

  // เปิดใช้งาน import site ใน python312._pth เพื่อให้ pip และ site-packages (MetaTrader5) ทำงานได้ (16 ธ.ค. 2026)
  try {
    const pthFile = path.join(portableDir, 'python312._pth');
    if (fs.existsSync(pthFile)) {
      const raw = await fsp.readFile(pthFile, 'utf8');
      const patched = raw.replace(/^\s*#\s*import\s+site\s*$/m, 'import site');
      const finalContent = /import\s+site/m.test(patched) ? patched : `${patched.trimEnd()}\nimport site\n`;
      await fsp.writeFile(pthFile, finalContent, 'utf8');
    }
  } catch (err) {
    return { ok: false, py: null, error: `ปรับแต่ง python312._pth ล้มเหลว: ${err?.message || err}` };
  }

  const py = { cmd: portableExe, prefixArgs: [], isPortable: true };
  const pipRes = await ensurePipForPython(py, downloadDir, onProgress);
  if (!pipRes.ok) {
    return { ok: false, py: null, error: `ติดตั้ง pip บน Portable Python ล้มเหลว: ${pipRes.error}` };
  }
  cachedPythonSpec = py;
  return { ok: true, py, method: 'portable_embed_312' };
}

function ensurePythonViaWinget() {
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn('winget', ['install', '-e', '--id', 'Python.Python.3.12', '--accept-package-agreements', '--accept-source-agreements', '--silent'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const finish = (ok, py = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, py });
    };
    // เพิ่ม Timeout เป็น 90 วินาที ป้องกัน kill กลางคันจนเกิด MSI Lock 1618 (16 ธ.ค. 2026 ผู้ใช้สั่ง)
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(false, null);
    }, 90_000);
    child.on('close', (code) => {
      const py = resolvePythonExecutable(true);
      finish(Boolean(py) || code === 0, py);
    });
    child.on('error', () => finish(false, null));
  });
}

async function ensurePythonInstalled(downloadDir = path.join(os.homedir(), '.telmenty', 'trading'), onProgress = null) {
  let py = resolvePythonExecutable();
  if (py) return { ok: true, py, alreadyInstalled: true };

  // 1) วิธีหลักที่เสถียรที่สุดบนทุกเครื่อง: Portable Python 3.12.8 (~/.telmenty/python312) ไม่ต้อง Admin ไม่ชน MSI Lock (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  const portableRes = await ensurePortablePython312(downloadDir, onProgress);
  if (portableRes.ok && portableRes.py) {
    return { ok: true, py: portableRes.py, method: portableRes.method };
  }

  // 2) Fallback 1: ดาวน์โหลด Python 3.12.8 Official Installer มาติดตั้งแบบ Silent (/quiet)
  emitSetupProgress(onProgress, { step: 'python', percent: 25, message: 'กำลังลองติดตั้งผ่าน Python 3.12.8 Official Installer...' });
  await fsp.mkdir(downloadDir, { recursive: true });
  const pyInstallerPath = path.join(downloadDir, 'python-3.12.8-amd64.exe');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  let officialErr = '';
  try {
    const res = await fetch(OFFICIAL_PYTHON_INSTALLER_URL, { signal: controller.signal });
    if (!res.ok) throw new Error(`ดาวน์โหลดตัวติดตั้ง Python ไม่สำเร็จ (${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    // ตรวจ Magic Bytes ไฟล์ .exe (MZ Header) ตาม RULE-2
    if (buf.length < 1024 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
      throw new Error('ไฟล์ตัวติดตั้ง Python ไม่ถูกต้อง (Invalid PE/MZ Header)');
    }
    await fsp.writeFile(pyInstallerPath, buf);
    await new Promise((resolve) => {
      const child = spawn(pyInstallerPath, ['/quiet', 'InstallAllUsers=0', 'PrependPath=1', 'Include_pip=1', 'Include_test=0'], {
        windowsHide: true,
        stdio: 'ignore'
      });
      const t = setTimeout(() => { try { child.kill(); } catch {} resolve(); }, 120_000);
      child.on('close', () => { clearTimeout(t); resolve(); });
      child.on('error', () => { clearTimeout(t); resolve(); });
    });
    py = resolvePythonExecutable(true);
    if (py) return { ok: true, py, method: 'official_silent_installer', installerPath: pyInstallerPath };
  } catch (err) {
    officialErr = err?.message || 'Official Installer ล้มเหลว';
  } finally {
    clearTimeout(timer);
  }

  // 3) Fallback 2: ลองติดตั้งผ่าน winget แบบเงียบ
  emitSetupProgress(onProgress, { step: 'python', percent: 35, message: 'กำลังลองติดตั้ง Python 3.12 ผ่าน winget...' });
  const wg = await ensurePythonViaWinget();
  if (wg.py) return { ok: true, py: wg.py, method: 'winget' };

  return {
    ok: false,
    py: null,
    error: `ติดตั้ง Python 3.12 อัตโนมัติไม่สำเร็จ — Portable: ${portableRes.error || 'failed'} | Official: ${officialErr || 'failed'}`
  };
}

function runPipInstallMt5(py, extraArgs = []) {
  return new Promise((resolve) => {
    let settled = false;
    const args = [
      ...py.prefixArgs, '-m', 'pip', 'install',
      '--prefer-binary', '--disable-pip-version-check', '--no-warn-script-location',
      ...extraArgs, '--upgrade', 'MetaTrader5'
    ];
    const child = spawn(py.cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch {}
      resolve({ ok: false, error: 'pip install MetaTrader5 ใช้เวลาเกิน 120 วินาที', stdout: out.slice(-400), stderr: err.slice(-400) });
    }, 120_000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const errTail = err.slice(-500);
      const friendlyErr = code !== 0 && /No matching distribution|satisfies the requirement/i.test(errTail)
        ? 'Python ในเครื่องไม่รองรับ MetaTrader5 (ต้องใช้ Python 3.8–3.12 64-bit)'
        : (code !== 0 ? (errTail || out.slice(-400) || `pip exit code ${code}`) : '');
      resolve({ ok: code === 0, stdout: out.slice(-400), stderr: errTail, error: friendlyErr });
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, error: e.message, stdout: '', stderr: e.message });
    });
  });
}

async function installMt5Package(downloadDir = path.join(os.homedir(), '.telmenty', 'trading'), onProgress = null) {
  emitSetupProgress(onProgress, { step: 'python', percent: 10, message: 'กำลังตรวจสอบ Python 3.8–3.12...' });
  const pyRes = await ensurePythonInstalled(downloadDir, onProgress);
  let py = pyRes.py;
  if (!py) {
    return { ok: false, error: pyRes.error || 'ไม่พบ Python ในเครื่อง และไม่สามารถติดตั้งอัตโนมัติได้' };
  }
  // หยุด MT5 Python Daemon ชั่วคราวก่อน pip install/upgrade เพื่อปลดล็อกไฟล์ _core.cp312-win_amd64.pyd (กัน WinError 5 Access is denied) (3 ธ.ค. แก้ Bug VPS)
  stopMt5Daemon('PKG_INSTALL');
  await new Promise((r) => setTimeout(r, 300));

  emitSetupProgress(onProgress, { step: 'pip', percent: 40, message: 'กำลังตรวจสอบและเตรียม pip...' });
  let pipReady = await ensurePipForPython(py, downloadDir, onProgress);

  // ถ้า System Python ติดตั้ง pip ไม่สำเร็จ → Fallback สลับไปใช้ Portable Python 3.12.8 ทันที (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (!pipReady.ok && !py.isPortable) {
    emitSetupProgress(onProgress, { step: 'python', percent: 45, message: 'pip บน Python เดิมมีปัญหา — กำลังสลับไปติดตั้ง Portable Python 3.12.8...' });
    const fb = await ensurePortablePython312(downloadDir, onProgress);
    if (fb.ok && fb.py) {
      py = fb.py;
      pipReady = { ok: true, method: 'portable_fallback' };
    }
  }
  if (!pipReady.ok) {
    return { ok: false, pythonInstalled: true, error: `ติดตั้ง pip ล้มเหลว: ${pipReady.error || 'ไม่ทราบสาเหตุ'}` };
  }

  emitSetupProgress(onProgress, { step: 'pkg', percent: 60, message: 'กำลังติดตั้งแพ็กเกจ Python MetaTrader5...' });
  let pipRes = await runPipInstallMt5(py);

  // หากติด PermissionError / Access is denied บน System Python → Retry ด้วย --user
  if (!pipRes.ok && !py.isPortable && /PermissionError|Access is denied|WinError 5|denied/i.test(pipRes.stderr || pipRes.error || '')) {
    emitSetupProgress(onProgress, { step: 'pkg', percent: 66, message: 'ติดสิทธิ์เขียนไฟล์ — กำลังลองติดตั้งแบบ --user...' });
    pipRes = await runPipInstallMt5(py, ['--user']);
  }

  // หากยังติดตั้งบน System Python ไม่สำเร็จ → Fallback สร้าง Portable Python 3.12.8 แล้วติดตั้ง MetaTrader5 ใหม่ (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (!pipRes.ok && !py.isPortable) {
    emitSetupProgress(onProgress, { step: 'pkg', percent: 70, message: 'ติดตั้งบน Python เดิมไม่สำเร็จ — กำลังสลับไปใช้ Portable Python 3.12.8...' });
    const fb = await ensurePortablePython312(downloadDir, onProgress);
    if (fb.ok && fb.py) {
      py = fb.py;
      pipRes = await runPipInstallMt5(py);
    }
  }

  if (pipRes.ok) cachedPkgInstalled = true;
  return {
    ok: pipRes.ok,
    pythonInstalled: true,
    isPortable: Boolean(py.isPortable),
    stdout: pipRes.stdout || '',
    stderr: pipRes.stderr || '',
    error: pipRes.ok ? '' : (pipRes.error || 'ติดตั้งแพ็กเกจ MetaTrader5 ไม่สำเร็จ')
  };
}

// Multi-Daemon Pool แยก Python Process ต่อ profileId เพื่อให้เทรดหลายบัญชี/หลายโบรกเกอร์พร้อมกันได้ไม่ชนกัน (16 ธ.ค. 2026 ผู้ใช้สั่ง)
const mt5Daemons = new Map();
let mt5BridgeLogger = null;

function getMt5DaemonSlot(daemonKey = 'default') {
  const key = String(daemonKey || 'default').trim() || 'default';
  let slot = mt5Daemons.get(key);
  if (!slot) {
    slot = {
      key,
      proc: null,
      buffer: '',
      queue: [],
      active: null,
      warm: false
    };
    mt5Daemons.set(key, slot);
  }
  return slot;
}

function setMt5BridgeLogger(fn) {
  mt5BridgeLogger = typeof fn === 'function' ? fn : null;
}

function checkVpsPrerequisites() {
  if (process.platform !== 'win32') return { ok: true, missingDlls: [] };
  const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const required = ['vcruntime140.dll', 'vcruntime140_1.dll'];
  const missingDlls = required.filter((dll) => !fs.existsSync(path.join(sys32, dll)));
  return { ok: missingDlls.length === 0, missingDlls };
}

function stopSingleDaemonSlot(slot, reason = 'STOP') {
  if (!slot) return;
  if (reason === 'APP_QUIT' || reason === 'TEST_SUITE_END' || reason === 'PROFILE_DELETED') {
    if (slot.active) {
      clearTimeout(slot.active.timer);
      slot.active.resolve({ ok: false, code: 'MT5_DAEMON_CLOSED', error: `Stopped (${reason})` });
      slot.active = null;
    }
    while (slot.queue.length > 0) {
      const q = slot.queue.shift();
      clearTimeout(q.timer);
      q.resolve({ ok: false, code: 'MT5_DAEMON_CLOSED', error: `Stopped (${reason})` });
    }
  }
  if (slot.proc) {
    const pid = slot.proc.pid;
    try {
      slot.proc._retired = true;
      slot.proc._killReason = reason;
      slot.proc.kill('SIGKILL');
    } catch { /* ignore */ }
    if (process.platform === 'win32' && pid) {
      try {
        spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true, timeout: 3000, stdio: 'ignore' });
      } catch { /* ignore */ }
    }
    slot.proc = null;
  }
}

/**
 * ปิดเฉพาะ MT5 ที่ Telmenty เป็นคนเปิด (17 ธ.ค. 2026 ผู้ใช้สั่ง) — MT5 ที่ผู้ใช้เปิดเองหรือมี EA อื่นรันอยู่ห้ามแตะ
 * นับว่าเป็นของ Telmenty เมื่อ
 *   1) รันจากโฟลเดอร์ MT5 ของหน้าเทรดเสริม (~/.telmenty/trading/profiles/) หรือ
 *   2) mt5Bridge.py จดไว้ตอนเปิด (~/.telmenty/trading/mt5-owned/<pid>.json) และ Path + เวลาเริ่ม Process ยังตรง กัน PID ถูกใช้ซ้ำ
 * อ่านรายชื่อ Process ไม่ได้ = ไม่ปิดอะไรเลย
 */
function killOwnedMt5Terminals() {
  const tradingDir = path.join(os.homedir(), '.telmenty', 'trading');
  const ownedDir = path.join(tradingDir, 'mt5-owned');
  const profilesRoot = path.join(tradingDir, 'profiles').toLowerCase() + path.sep;
  const owned = new Map();
  try {
    for (const name of fs.readdirSync(ownedDir)) {
      if (!/^\d+\.json$/.test(name)) continue;
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(ownedDir, name), 'utf8'));
        owned.set(Number.parseInt(name, 10), { exe: String(rec.exe || '').toLowerCase(), created: BigInt(rec.created) });
      } catch { /* ไฟล์เสีย = ไม่นับว่าเป็นของเรา */ }
    }
  } catch { /* ยังไม่เคยเปิด MT5 */ }
  if (owned.size === 0 && !fs.existsSync(profilesRoot)) return;
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='terminal64.exe' OR Name='MetaEditor64.exe' OR Name='metatester64.exe'\" -ErrorAction Stop | Where-Object { $_.ExecutablePath } | ForEach-Object { \"$($_.ProcessId)|$($_.ExecutablePath)|$($_.CreationDate.ToFileTimeUtc())\" }"
  ], { windowsHide: true, timeout: 8000, encoding: 'utf8' });
  if (!res || res.status !== 0) return;
  for (const line of String(res.stdout || '').split(/\r?\n/)) {
    const [pidText, exe, createdText] = line.trim().split('|');
    const pid = Number(pidText);
    if (!(pid > 0) || !exe || !/^\d+$/.test(createdText || '')) continue;
    const exeKey = path.resolve(exe).toLowerCase();
    const rec = owned.get(pid);
    const drift = rec ? BigInt(createdText) - rec.created : 0n;
    // ยอมให้เวลาเริ่มต่างกันไม่เกิน 1 วินาที (หน่วย FILETIME = 100ns)
    const launchedByUs = Boolean(rec) && rec.exe === exeKey && drift < 10_000_000n && drift > -10_000_000n;
    if (!launchedByUs && !exeKey.startsWith(profilesRoot)) continue;
    spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true, timeout: 3000, stdio: 'ignore' });
  }
  for (const pid of owned.keys()) {
    try { fs.rmSync(path.join(ownedDir, `${pid}.json`), { force: true }); } catch { /* ignore */ }
  }
}

function stopMt5Daemon(reason = 'STOP', { killMt5Terminal = false, profileId = '' } = {}) {
  if (profileId) {
    const key = String(profileId).trim() || 'default';
    const slot = mt5Daemons.get(key);
    if (slot) {
      stopSingleDaemonSlot(slot, reason);
      if (reason === 'PROFILE_DELETED') mt5Daemons.delete(key);
    }
    return;
  }
  if (reason === 'APP_QUIT' || reason === 'TEST_SUITE_END') {
    if (activeSuppressTimer) {
      clearInterval(activeSuppressTimer);
      activeSuppressTimer = null;
    }
  }
  for (const slot of mt5Daemons.values()) {
    stopSingleDaemonSlot(slot, reason);
  }
  if (reason === 'APP_QUIT' || reason === 'TEST_SUITE_END') {
    mt5Daemons.clear();
  }
  // ออกจากโปรแกรม: ปิด MT5 ที่ Telmenty เปิดเองไม่ให้ค้าง (7 ธ.ค.) แต่ห้ามปิดตามชื่อไฟล์ เพราะจะโดน MT5 ของผู้ใช้ด้วย (17 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (process.platform === 'win32' && (reason === 'APP_QUIT' || killMt5Terminal)) {
    try { killOwnedMt5Terminals(); } catch { /* ignore */ }
    try {
      spawnSync('taskkill', ['/F', '/IM', 'mt5Bridge.exe'], { windowsHide: true, timeout: 3000, stdio: 'ignore' });
    } catch { /* ignore */ }
  }
}

function ensureMt5Daemon(daemonKey = 'default') {
  const slot = getMt5DaemonSlot(daemonKey);
  if (slot.proc && !slot.proc.killed) return slot.proc;
  const py = resolvePythonExecutable();
  if (!py) return null;
  const child = spawn(py.cmd, [...py.prefixArgs, '-u', BRIDGE_SCRIPT, '--daemon'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  child.unref();
  child.stdin?.unref?.();
  child.stdout?.unref?.();
  child.stderr?.unref?.();
  slot.buffer = '';
  slot.warm = false;
  let mt5DaemonStderr = '';
  child.stderr.on('data', (chunk) => {
    mt5DaemonStderr = `${mt5DaemonStderr}${chunk.toString('utf8')}`.slice(-600);
  });
  child.stdout.on('data', (chunk) => {
    // คำตอบที่ค้างมาจาก Daemon ตัวเก่าห้ามไปตอบคำสั่งของตัวใหม่ (16 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (slot.proc !== child) return;
    slot.buffer += chunk.toString('utf8');
    let nlIdx;
    while ((nlIdx = slot.buffer.indexOf('\n')) !== -1) {
      const line = slot.buffer.slice(0, nlIdx).trim();
      slot.buffer = slot.buffer.slice(nlIdx + 1);
      if (!line || !slot.active) continue;
      const item = slot.active;
      slot.active = null;
      slot.warm = true;
      clearTimeout(item.timer);
      try {
        item.resolve(JSON.parse(line));
      } catch {
        item.resolve({ ok: false, code: 'MT5_PARSE_ERROR', error: line });
      }
      pumpMt5DaemonQueue(slot.key);
    }
  });
  const resetDaemon = (code, errMsg) => {
    // ป้องกัน Daemon ตัวเก่าที่ถูก Kill ไปแล้วมาล้างคิวของ Daemon ตัวใหม่ที่เพิ่งเกิด (3 ธ.ค. แก้ MT5_DAEMON_CLOSED ข้ามเครื่อง)
    const isCurrentChild = slot.proc === child;
    if (isCurrentChild) slot.proc = null;
    if (!isCurrentChild && child._retired) return;
    if (slot.active) {
      const item = slot.active;
      slot.active = null;
      clearTimeout(item.timer);
      item.resolve({ ok: false, code, error: errMsg });
    }
    while (slot.queue.length > 0) {
      const q = slot.queue.shift();
      clearTimeout(q.timer);
      q.resolve({ ok: false, code, error: errMsg });
    }
  };
  child.on('error', (err) => resetDaemon('PYTHON_SPAWN_ERROR', err.message));
  child.on('close', (code, signal) => {
    const detail = mt5DaemonStderr.trim();
    const reasonTag = child._killReason ? `/${child._killReason}` : '';
    const codeTag = `${code ?? signal ?? '?'}${reasonTag}`;
    const msg = detail ? `MT5 Daemon [${slot.key}] closed (code ${codeTag}): ${detail}` : `MT5 Daemon [${slot.key}] closed (code ${codeTag})`;
    if (mt5BridgeLogger && child._killReason !== 'APP_QUIT' && child._killReason !== 'PKG_INSTALL' && child._killReason !== 'TEST_SUITE_END' && child._killReason !== 'MT5_RECONFIG' && child._killReason !== 'PROFILE_DELETED') {
      try { mt5BridgeLogger('MT5_DAEMON_CLOSED', msg, { codeTag, stderr: detail, profileId: slot.key }); } catch { /* ignore */ }
    }
    resetDaemon('MT5_DAEMON_CLOSED', msg);
  });
  slot.proc = child;
  process.once('exit', () => {
    try { child.kill(); } catch { /* ignore */ }
  });
  return child;
}

function pumpMt5DaemonQueue(daemonKey = 'default') {
  const slot = getMt5DaemonSlot(daemonKey);
  if (slot.active || slot.queue.length === 0) return;
  const next = slot.queue.shift();
  const child = ensureMt5Daemon(slot.key);
  if (!child) {
    clearTimeout(next.timer);
    next.resolve({ ok: false, code: 'PYTHON_MISSING', error: 'ไม่พบ Python ในเครื่อง — แอปทำงานในโหมด Paper Trading ได้ปกติ หรือกด Auto-Install MT5' });
    pumpMt5DaemonQueue(slot.key);
    return;
  }
  slot.active = next;
  // เริ่มนับเวลาใหม่เมื่อคำสั่งได้ทำจริง ไม่เอาเวลารอคิวมาคิดเป็นเหตุ kill Daemon (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  next.start();
  try {
    child.stdin.write(`${JSON.stringify(next.payload)}\n`, 'utf8');
  } catch (err) {
    slot.active = null;
    clearTimeout(next.timer);
    next.resolve({ ok: false, code: 'PYTHON_WRITE_ERROR', error: err.message });
    pumpMt5DaemonQueue(slot.key);
  }
}

/**
 * Daemon ที่เพิ่งเกิดต้อง mt5.initialize() ก่อน (default timeout ของ MetaTrader5 Python คือ 60 วิ)
 * จึงต้องให้เวลาคำสั่งแรกอย่างน้อย 65 วิ เพื่อไม่ให้ Node ยิง SIGTERM/TIMEOUT_KILL ตัดหน้า Python (29 ธ.ค. 2026) [RULE-17]
 */
function resolveMt5ExecTimeoutMs(timeoutMs, warm) {
  return warm ? timeoutMs : Math.max(timeoutMs, 65_000);
}

function runMt5BridgeCommand(payload = {}, timeoutMs = 10_000) {
  // MT5 ของหน้านี้ยังเป็นของโบรกเกอร์อื่น (ซ่อมไม่สำเร็จ) ห้ามส่งคำสั่งใดๆ เพราะ initialize() จะเปิดมันขึ้นมา (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (payload?.brokerError) return Promise.resolve({ ok: false, code: 'MT5_WRONG_BROKER', error: payload.brokerError });
  const daemonKey = String(payload?.profileId || 'default').trim() || 'default';
  const slot = getMt5DaemonSlot(daemonKey);
  return new Promise((resolve) => {
    const entry = {
      payload,
      resolve,
      timer: null
    };
    const onTimeout = () => {
      if (slot.active === entry) {
        slot.active = null;
        try {
          if (slot.proc) {
            slot.proc._retired = true;
            slot.proc._killReason = 'TIMEOUT_KILL';
            slot.proc.kill();
          }
        } catch { /* ignore */ }
        slot.proc = null;
      } else {
        const idx = slot.queue.indexOf(entry);
        if (idx !== -1) slot.queue.splice(idx, 1);
      }
      resolve({ ok: false, code: 'MT5_TIMEOUT', error: 'MT5 Bridge ใช้เวลาตอบสนองเกินกำหนด' });
      pumpMt5DaemonQueue(slot.key);
    };
    entry.start = () => {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(onTimeout, resolveMt5ExecTimeoutMs(timeoutMs, slot.warm));
    };
    // ระหว่างรอคิว: เกินเวลาให้ถอนออกจากคิวเฉยๆ (คำสั่งเทรดที่รอนานเกินจะไม่ถูกส่งย้อนหลัง)
    entry.timer = setTimeout(onTimeout, timeoutMs);
    slot.queue.push(entry);
    pumpMt5DaemonQueue(slot.key);
  });
}

async function checkMt5Status(auth = {}, { allowLaunch = true } = {}) {
  // หน้าของ User Hub ห้าม Fallback ไป MT5 ตัวอื่นในเครื่อง (อาจเป็นบัญชีจริงของ Admin) (17 ธ.ค. 2026 ผู้ใช้สั่ง)
  const isHubProfile = String(auth.profileId || '').startsWith('hub_');
  const resolvedPath = (auth.path && fs.existsSync(auth.path)) ? auth.path : (isHubProfile ? '' : findMt5TerminalPath());
  const pkgInstalled = await isMt5PythonPkgInstalled();
  if (!pkgInstalled) {
    return {
      ok: false,
      online: false,
      mt5Installed: Boolean(resolvedPath),
      mt5Path: resolvedPath,
      pythonPkgInstalled: false,
      code: 'MT5_PKG_MISSING',
      error: 'ยังไม่ได้ติดตั้งแพ็กเกจ MetaTrader5 ใน Python (กด Auto-Install MT5 หรือ Install MT5 Pkg)'
    };
  }
  const hasCredentials = Boolean(auth.login && auth.password);
  const res = await runMt5BridgeCommand(
    { action: 'ping', ...auth, path: resolvedPath, allowLaunch: Boolean(allowLaunch) },
    hasCredentials ? 45_000 : 35_000
  );
  if (!res?.ok && res?.error && /-10003|-10004|-10005|MT5_TIMEOUT/i.test(`${res.code || ''} ${res.error}`)) {
    const prereq = checkVpsPrerequisites();
    if (!prereq.ok) {
      res.error = `${res.error} | ขาด ${prereq.missingDlls.join(', ')} (ติดตั้ง Microsoft Visual C++ Redistributable x64)`;
    } else if (!String(res.error).includes('Administrator')) {
      res.error = `${res.error} | หากยังเปิด MT5 ไม่ขึ้นบน VPS ให้ตรวจสิทธิ์ Run as Administrator ให้ตรงกันทั้งคู่`;
    }
  }
  if (res?.ok && res?.connected) {
    suppressMt5WindowLoop(3500, 400);
  }
  return {
    ...res,
    online: Boolean(res.ok && res.connected),
    mt5Installed: Boolean(resolvedPath),
    mt5Path: resolvedPath,
    pythonPkgInstalled: true
  };
}

async function sendMt5Order({ symbol, side, lot = 0.01, sl = 0, tp = 0, comment = '', ...auth }) {
  const timeoutMs = (auth && auth.login) ? 35_000 : 18_000;
  return await runMt5BridgeCommand({ action: 'order_send', symbol, side, lot, sl, tp, comment, ...auth }, timeoutMs);
}

async function sendMt5PendingOrder({ symbol, orderType = 'BUY_LIMIT', lot = 0.01, price = 0, sl = 0, tp = 0, comment = '', ...auth }) {
  const timeoutMs = (auth && auth.login) ? 35_000 : 18_000;
  return await runMt5BridgeCommand({ action: 'send_pending_order', symbol, orderType, lot, price, sl, tp, comment, ...auth }, timeoutMs);
}

async function cancelMt5PendingOrder(ticket, auth = {}) {
  const timeoutMs = (auth && auth.login) ? 35_000 : 18_000;
  return await runMt5BridgeCommand({ action: 'cancel_pending_order', ticket, ...auth }, timeoutMs);
}

/**
 * เลื่อนราคา Pending Order (SELL_STOP / BUY_STOP) บน MT5 แบบ In-Place (TRADE_ACTION_MODIFY) (15 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
async function modifyMt5PendingOrder(ticket, { price = 0, sl = 0, tp = 0 } = {}, auth = {}) {
  const timeoutMs = (auth && auth.login) ? 35_000 : 18_000;
  return await runMt5BridgeCommand({ action: 'modify_pending_order', ticket, price, sl, tp, ...auth }, timeoutMs);
}

async function closeMt5Position(ticket, auth = {}) {
  const timeoutMs = (auth && auth.login) ? 35_000 : 18_000;
  return await runMt5BridgeCommand({ action: 'close_position', ticket, ...auth }, timeoutMs);
}

async function getMt5ClosedDealInfo(ticket, auth = {}) {
  const timeoutMs = (auth && auth.login) ? 20_000 : 8_000;
  return await runMt5BridgeCommand({ action: 'closed_deal_info', ticket, ...auth }, timeoutMs);
}

async function getMt5HistoryPositions(fromTs, toTs = 0, auth = {}) {
  const timeoutMs = (auth && auth.login) ? 40_000 : 20_000;
  return await runMt5BridgeCommand({ action: 'history_positions', fromTs, toTs, ...auth }, timeoutMs);
}

/**
 * ดึงสรุปผลกำไรขาดทุนรายวันจาก MT5 Deal History จริง (ย้อนหลัง daysBack วัน)
 * เพื่อซิงค์ขึ้นตาราง D1 agent_mt5_daily_pnl แสดงบนปฏิทิน P&L Calendar (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-25]
 */
async function getMt5DailyPnl(daysBack = 90, auth = {}) {
  const timeoutMs = (auth && auth.login) ? 40_000 : 25_000;
  return await runMt5BridgeCommand({ action: 'daily_pnl', daysBack, ...auth }, timeoutMs);
}

async function modifyMt5Position(ticket, sl, tp = 0, auth = {}) {
  const timeoutMs = (auth && auth.login) ? 35_000 : 18_000;
  return await runMt5BridgeCommand({ action: 'modify_position', ticket, sl, tp, ...auth }, timeoutMs);
}

/** หน้าจัดการ Order: แก้ SL แบบ strict = ถ้าผิดระยะ Broker ให้ปฏิเสธ ห้ามแอบขยับ SL เอง (11 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17] */
async function modifyMt5PositionStrict(ticket, sl, auth = {}) {
  const timeoutMs = (auth && auth.login) ? 35_000 : 18_000;
  return await runMt5BridgeCommand({ action: 'modify_position', ticket, sl, tp: 0, strict: true, ...auth }, timeoutMs);
}

/** หน้าจัดการ Order: ดึงไม้ทั้งหมด + Bid/Ask + ระยะ SL ขั้นต่ำ Broker ในคำสั่งเดียว (11 ธ.ค. 2026 ผู้ใช้สั่ง) */
async function getMt5OrderManagerSnapshot(auth = {}) {
  const timeoutMs = (auth && auth.login) ? 35_000 : 15_000;
  return await runMt5BridgeCommand({ action: 'order_manager_snapshot', ...auth }, timeoutMs);
}

async function getMt5Positions(auth = {}) {
  const timeoutMs = (auth && auth.login) ? 35_000 : 18_000;
  return await runMt5BridgeCommand({ action: 'positions_get', ...auth }, timeoutMs);
}

async function getMt5Candles(symbol, timeframe = 'M1', count = 60, auth = {}) {
  const timeoutMs = Number(count) > 500 ? 25_000 : 8000;
  return await runMt5BridgeCommand({ action: 'candles', symbol, timeframe, count, ...auth }, timeoutMs);
}

/**
 * ดึงข้อมูล Tick ย้อนหลังจริงจาก Broker MT5 (bid/ask/time_msc) เพื่อใช้ทดสอบ Backtest แบบละเอียดทีละ Tick (15 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
async function getMt5Ticks(symbol, days = 7, maxTicks = 35_000, auth = {}) {
  return await runMt5BridgeCommand({ action: 'ticks', symbol, days, maxTicks, ...auth }, 30_000);
}

async function getMt5MarketSnapshot(symbols = ['XAUUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'BTCUSD', 'AUDUSD'], timeframe = 'M1', count = 300, auth = {}) {
  const timeoutMs = (Number(count) > 500 || (auth && auth.login)) ? 38_000 : 20_000;
  return await runMt5BridgeCommand({ action: 'market_snapshot', symbols, timeframe, count, ...auth }, timeoutMs);
}

let autoProvisionInFlight = null;
let lastAutoProvisionAt = 0;
/**
 * ติดตั้ง Python 3.12.8 + แพ็กเกจ MetaTrader5 ให้อัตโนมัติสำหรับเครื่องผู้ใช้ที่ไม่มี Python เลย
 * ทำงานแบบ Single-Flight และมี Cooldown 5 นาทีเพื่อไม่ให้รันซ้ำซ้อนบนเครื่องที่ออฟไลน์ (14 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
async function ensureMt5PythonReady(downloadDir, { force = false } = {}) {
  const existingPy = resolvePythonExecutable(force);
  if (existingPy && (await isMt5PythonPkgInstalled())) {
    return { ok: true, alreadyReady: true };
  }
  const now = Date.now();
  // ลด Cooldown หลังล้มเหลวจาก 5 นาที เหลือ 30 วินาที เพื่อให้ผู้ใช้กดติดตั้งซ้ำได้ทันที (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (!force && (now - lastAutoProvisionAt) < 30_000) {
    return { ok: false, skippedCooldown: true };
  }
  if (autoProvisionInFlight) return await autoProvisionInFlight;
  lastAutoProvisionAt = now;
  autoProvisionInFlight = (async () => {
    return await installMt5Package(downloadDir);
  })().finally(() => {
    autoProvisionInFlight = null;
  });
  return await autoProvisionInFlight;
}

/**
 * ตรวจสอบความพร้อม 3 อย่างก่อนเข้าหน้าเทรด (Python 3.8-3.12, แพ็กเกจ MetaTrader5, โปรแกรม MT5 Terminal)
 * ใช้เรียกทันทีเมื่อผู้ใช้กดเปิดหน้า Trading Studio (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 */
async function checkMt5Prerequisites({ forceRefresh = false } = {}) {
  const py = resolvePythonExecutable(forceRefresh);
  const pythonOk = Boolean(py);
  if (forceRefresh) cachedPkgInstalled = null;
  const pkgOk = pythonOk ? await isMt5PythonPkgInstalled() : false;
  const mt5Path = findMt5TerminalPath();
  const mt5AppOk = Boolean(mt5Path);
  const ready = pythonOk && pkgOk && mt5AppOk;
  return {
    ok: true,
    ready,
    pythonOk,
    pythonCmd: py?.cmd || '',
    isPortablePython: Boolean(py?.isPortable),
    pkgOk,
    mt5AppOk,
    mt5Path
  };
}

let setupInFlight = null;
async function downloadAndInstallExnessMt5(downloadDir = path.join(os.homedir(), '.telmenty', 'trading'), onProgress = null) {
  if (setupInFlight) return await setupInFlight;
  setupInFlight = (async () => {
    // ขั้นที่ 1-2: เตรียม Python 3.12 + pip + แพ็กเกจ MetaTrader5 อัตโนมัติ (มี Portable Python Fallback ครบทุกเคส) (16 ธ.ค. 2026 ผู้ใช้สั่ง)
    const pkgRes = await installMt5Package(downloadDir, onProgress);
    if (!pkgRes.ok) {
      emitSetupProgress(onProgress, {
        step: 'error',
        percent: 100,
        message: 'ติดตั้ง Python / แพ็กเกจ MetaTrader5 ไม่สำเร็จ',
        error: pkgRes.error || 'ไม่สามารถติดตั้งแพ็กเกจ MetaTrader5 ได้'
      });
      return {
        ok: false,
        pythonOk: Boolean(pkgRes.pythonInstalled),
        pkgOk: false,
        mt5AppOk: Boolean(findMt5TerminalPath()),
        path: findMt5TerminalPath(),
        error: pkgRes.error || 'ไม่สามารถติดตั้งแพ็กเกจ MetaTrader5 ได้',
        errorDetail: [pkgRes.error, pkgRes.stderr].filter(Boolean).join('\n').trim()
      };
    }

    // ขั้นที่ 3: ตรวจสอบหรือดาวน์โหลดติดตั้ง Exness MT5 Terminal (terminal64.exe)
    const existing = findMt5TerminalPath();
    if (existing) {
      emitSetupProgress(onProgress, { step: 'done', percent: 100, message: 'ติดตั้งครบสมบูรณ์พร้อมใช้งานแล้ว!' });
      return {
        ok: true,
        alreadyInstalled: true,
        pythonOk: true,
        pkgOk: true,
        mt5AppOk: true,
        path: existing
      };
    }

    emitSetupProgress(onProgress, { step: 'mt5', percent: 78, message: 'กำลังดาวน์โหลดตัวติดตั้ง MetaTrader 5 (Global Multi-Broker)...' });
    await fsp.mkdir(downloadDir, { recursive: true });
    const installerPath = path.join(downloadDir, 'mt5setup.exe');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    try {
      const res = await fetch(GLOBAL_MT5_INSTALLER_URL, { signal: controller.signal });
      if (!res.ok) throw new Error(`ดาวน์โหลดตัวติดตั้ง MetaTrader 5 ไม่สำเร็จ (${res.status})`);
      const buf = Buffer.from(await res.arrayBuffer());
      // ตรวจ Magic Bytes ไฟล์ .exe (MZ Header) ตาม RULE-2
      if (buf.length < 1024 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
        throw new Error('ไฟล์ตัวติดตั้งไม่ถูกต้อง (Invalid PE/MZ Header)');
      }
      await fsp.writeFile(installerPath, buf);
    } catch (err) {
      const msg = err?.message || 'ดาวน์โหลด MetaTrader 5 ไม่สำเร็จ';
      emitSetupProgress(onProgress, { step: 'error', percent: 100, message: msg, error: msg });
      return {
        ok: false,
        pythonOk: true,
        pkgOk: true,
        mt5AppOk: false,
        path: '',
        error: msg,
        errorDetail: msg
      };
    } finally {
      clearTimeout(timer);
    }

    emitSetupProgress(onProgress, { step: 'mt5', percent: 88, message: 'กำลังติดตั้งโปรแกรม MetaTrader 5...' });
    const installExit = await new Promise((resolve) => {
      const child = spawn(installerPath, ['/auto'], { windowsHide: false, stdio: 'ignore' });
      const t = setTimeout(() => { try { child.kill(); } catch {} resolve(-2); }, 180_000);
      child.on('close', (code) => { clearTimeout(t); resolve(code); });
      child.on('error', () => { clearTimeout(t); resolve(-1); });
    });

    const installedPath = findMt5TerminalPath();
    const mt5AppOk = Boolean(installedPath) || installExit === 0;
    if (!mt5AppOk) {
      const errMsg = `ติดตั้ง Exness MT5 ไม่สำเร็จ (exit=${installExit}) — กรุณาติดตั้ง MT5 หรือเลือก Path เองในหน้าตั้งค่า`;
      emitSetupProgress(onProgress, { step: 'error', percent: 100, message: errMsg, error: errMsg });
      return {
        ok: false,
        alreadyInstalled: false,
        installerPath,
        pythonOk: true,
        pkgOk: true,
        mt5AppOk: false,
        path: installedPath,
        error: errMsg,
        errorDetail: errMsg
      };
    }

    emitSetupProgress(onProgress, { step: 'done', percent: 100, message: 'ติดตั้งครบสมบูรณ์พร้อมใช้งานแล้ว!' });
    return {
      ok: true,
      alreadyInstalled: false,
      installerPath,
      pythonOk: true,
      pkgOk: true,
      mt5AppOk: true,
      path: installedPath
    };
  })().finally(() => { setupInFlight = null; });
  return await setupInFlight;
}

/**
 * จับคู่ชื่อ Broker / Server / Label (เช่น "XM Global MT5 (Installed)", "XMGlobal-MT5 10", "xm")
 * เข้ากับ BROKER_MT5_CATALOG เพื่อป้องกันการ Fallback ผิดไปหยิบโบรกเกอร์อื่นเช่น FBS (16 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function resolveBrokerCatalogEntry(brokerIdOrLabel = '') {
  const raw = String(brokerIdOrLabel || '').trim().toLowerCase();
  if (!raw || raw === 'global' || raw === 'global mt5') return BROKER_MT5_CATALOG.global;
  if (BROKER_MT5_CATALOG[raw]) return BROKER_MT5_CATALOG[raw];
  const compact = raw.replace(/[^a-z0-9]/g, '');
  if (BROKER_MT5_CATALOG[compact]) return BROKER_MT5_CATALOG[compact];
  for (const entry of Object.values(BROKER_MT5_CATALOG)) {
    if (entry.id === 'global') continue;
    const idClean = entry.id.toLowerCase();
    if (compact.startsWith(idClean) || raw.includes(idClean)) return entry;
    const kws = Array.isArray(entry.folderKeywords) ? entry.folderKeywords : [];
    for (const kw of kws) {
      const kwClean = kw.toLowerCase().trim();
      if (!kwClean || kwClean === 'metatrader 5' || kwClean === 'mt5') continue;
      if (raw.includes(kwClean) || compact.includes(kwClean.replace(/[^a-z0-9]/g, ''))) {
        return entry;
      }
    }
  }
  return null;
}

/**
 * ค้นหา terminal64.exe ของ Broker ที่ระบุบนเครื่อง (เช่น XM Global, Exness, FBS)
 * ห้าม Fallback ไปหยิบโบรกเกอร์อื่นแบบสุ่มเมื่อชื่อไม่ตรง (16 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function findBrokerMt5TerminalPath(brokerId = 'global') {
  const raw = String(brokerId || 'global').trim().toLowerCase();
  const entry = resolveBrokerCatalogEntry(raw);
  const isGenericGlobal = raw === 'global' || raw === 'global mt5' || raw === '' || entry?.id === 'global';
  let keywords = [];
  if (entry && entry.id !== 'global') {
    keywords = Array.isArray(entry.folderKeywords) ? entry.folderKeywords : [entry.id];
  } else if (!isGenericGlobal) {
    // สกัดคำสำคัญจากชื่อ Broker/Server ที่ผู้ใช้พิมพ์ (เช่น "XMGlobal-MT5 10" -> ["xmglobal", "xm"])
    const stopWords = new Set(['mt5', 'metatrader', 'global', 'installed', 'official', 'other', 'brokers', 'demo', 'live', 'real', 'trial', 'server', 'markets', 'group', 'limited', 'ltd', 'inc']);
    keywords = raw
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 2 && !stopWords.has(t));
  } else {
    keywords = ['metatrader 5', 'mt5'];
  }
  if (keywords.length === 0) return '';

  const roots = [
    process.env.ProgramFiles || 'C:\\Program Files',
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    path.join(process.env.LOCALAPPDATA || '', 'Programs'),
    'C:\\',
    'D:\\'
  ].filter(Boolean);
  for (const root of roots) {
    try {
      const dirs = fs.readdirSync(root, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const lower = d.name.toLowerCase();
        if (isGenericGlobal) {
          // สำหรับ Global MT5 ให้เลือกโฟลเดอร์กลาง "MetaTrader 5" ก่อน ไม่หยิบโฟลเดอร์เฉพาะโบรกเกอร์อื่น
          if (lower !== 'metatrader 5') continue;
        } else if (!keywords.some((kw) => lower.includes(kw))) {
          continue;
        }
        const candidate = path.join(root, d.name, 'terminal64.exe');
        if (fs.existsSync(candidate)) return candidate;
      }
    } catch {
      // ignore permission errors
    }
  }
  return '';
}

/**
 * อาร์กิวเมนต์ของตัวติดตั้ง MT5 (19 ธ.ค. 2026 ผู้ใช้สั่ง: ติดตั้งโบรก Interstellar ไม่ได้) [RULE-17]
 * โบรกที่ใช้ตัวติดตั้งกลางของ MetaQuotes จะลงในโฟลเดอร์ "MetaTrader 5" เสมอ ทำให้ findBrokerMt5TerminalPath หาไม่เจอ
 * จึงต้องระบุ /path: ให้เป็นโฟลเดอร์ชื่อโบรกนั้น ส่วนตัวติดตั้งของโบรกเองและ Global ใช้ Path เดิม
 */
function brokerInstallArgs(entry) {
  if (entry.id === 'global' || entry.installerUrl !== GLOBAL_MT5_INSTALLER_URL) return ['/auto'];
  const folder = `${entry.label.replace(/\s*\(.*\)\s*$/, '')} MT5`;
  return ['/auto', `/path:"${path.win32.join(process.env.ProgramFiles || 'C:\\Program Files', folder)}"`];
}

/**
 * ดาวน์โหลดและติดตั้งตัว MT5 Official ของ Broker ที่เลือกแบบอัตโนมัติ (/auto) (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-19]
 */
async function downloadAndInstallBrokerMt5(brokerId = 'global', downloadDir = path.join(os.homedir(), '.telmenty', 'trading', 'installers')) {
  const entry = resolveBrokerCatalogEntry(brokerId) || BROKER_MT5_CATALOG.global;
  const existing = findBrokerMt5TerminalPath(brokerId);
  if (existing) {
    return { ok: true, alreadyInstalled: true, terminalPath: existing, broker: entry };
  }
  await fsp.mkdir(downloadDir, { recursive: true });
  const installerPath = path.join(downloadDir, entry.installerFile || 'mt5setup.exe');
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
      const res = await fetch(entry.installerUrl, { signal: controller.signal });
      if (!res.ok) return { ok: false, error: `ดาวน์โหลดตัวติดตั้ง ${entry.label} ไม่สำเร็จ (HTTP ${res.status})` };
      const buf = Buffer.from(await res.arrayBuffer());
      await fsp.writeFile(installerPath, buf);
    } finally {
      clearTimeout(timer);
    }
    // รันตัวติดตั้งแบบ /auto เพื่อติดตั้ง MT5 ของโบรกเกอร์นั้นให้เสร็จสรรพโดยไม่ต้องกด Next เอง
    // verbatim: ตัวติดตั้งต้องได้ /path:"C:\..." ตรงตัว Node ห้ามครอบเครื่องหมายคำพูดซ้ำ
    const child = spawn(installerPath, brokerInstallArgs(entry), {
      argv0: `"${installerPath}"`, windowsVerbatimArguments: true, detached: true, windowsHide: true, stdio: 'ignore'
    });
    // ไม่มี handler = error ของ spawn (เช่น ไม่ได้รับสิทธิ์) จะล้มทั้งโปรแกรม
    let spawnError = '';
    child.on('error', (err) => { spawnError = err?.message || 'เปิดตัวติดตั้งไม่สำเร็จ'; });
    child.unref();
    const deadline = Date.now() + 75_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2500));
      if (spawnError) return { ok: false, error: `ติดตั้ง ${entry.label} ไม่สำเร็จ: ${spawnError}` };
      const found = findBrokerMt5TerminalPath(brokerId);
      if (found) {
        return { ok: true, installed: true, terminalPath: found, broker: entry };
      }
    }
    return { ok: false, error: `ติดตั้ง ${entry.label} ใช้เวลานานเกินกำหนด (กรุณารอสักครู่แล้วลองเชื่อมต่ออีกครั้ง)` };
  } catch (err) {
    return { ok: false, error: err?.message || `ไม่สามารถติดตั้ง ${entry.label} ได้` };
  }
}

/**
 * รวบรวมรายชื่อ Broker จาก Catalog + โฟลเดอร์ MT5 ที่ติดตั้งในเครื่อง + โฟลเดอร์ bases/ ของ MT5 เพื่อให้ผู้ใช้พิมพ์ Search เลือกได้ทันที (16 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function listAvailableMt5Brokers() {
  const byKey = new Map();
  for (const entry of Object.values(BROKER_MT5_CATALOG)) {
    byKey.set(entry.label.toLowerCase(), { id: entry.id, label: entry.label, source: 'catalog' });
  }
  const roots = [
    process.env.ProgramFiles || 'C:\\Program Files',
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    path.join(process.env.LOCALAPPDATA || '', 'Programs')
  ].filter(Boolean);
  for (const root of roots) {
    try {
      const dirs = fs.readdirSync(root, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const termExe = path.join(root, d.name, 'terminal64.exe');
        if (!fs.existsSync(termExe)) continue;
        const label = `${d.name} (Installed)`;
        if (!byKey.has(label.toLowerCase())) {
          byKey.set(label.toLowerCase(), { id: d.name.toLowerCase(), label, source: 'installed' });
        }
        // อ่านชื่อ Server/Broker จากโฟลเดอร์ bases/ ของ MT5 ตัวนี้
        const basesDir = path.join(root, d.name, 'bases');
        if (fs.existsSync(basesDir)) {
          const bDirs = fs.readdirSync(basesDir, { withFileTypes: true });
          for (const bd of bDirs) {
            if (!bd.isDirectory() || bd.name.toLowerCase() === 'default') continue;
            if (!byKey.has(bd.name.toLowerCase())) {
              byKey.set(bd.name.toLowerCase(), { id: bd.name.toLowerCase(), label: bd.name, source: 'mt5_bases' });
            }
          }
        }
      }
    } catch {
      // ignore permission errors
    }
  }
  // สแกน bases/ ใน %APPDATA%\MetaQuotes\Terminal\* เพื่อดึงรายชื่อ Server/Broker ทั้งหมดที่ MT5 บนเครื่องเคยรู้จัก
  const mqRoot = path.join(process.env.APPDATA || '', 'MetaQuotes', 'Terminal');
  if (fs.existsSync(mqRoot)) {
    try {
      for (const td of fs.readdirSync(mqRoot, { withFileTypes: true })) {
        if (!td.isDirectory()) continue;
        const basesDir = path.join(mqRoot, td.name, 'bases');
        if (!fs.existsSync(basesDir)) continue;
        for (const bd of fs.readdirSync(basesDir, { withFileTypes: true })) {
          if (!bd.isDirectory() || bd.name.toLowerCase() === 'default') continue;
          if (!byKey.has(bd.name.toLowerCase())) {
            byKey.set(bd.name.toLowerCase(), { id: bd.name.toLowerCase(), label: bd.name, source: 'mt5_bases' });
          }
        }
      }
    } catch {
      // ignore
    }
  }
  return Array.from(byKey.values()).sort((a, b) => a.label.localeCompare(b.label));
}

module.exports = {
  BROKER_MT5_CATALOG,
  findBrokerMt5TerminalPath,
  brokerInstallArgs,
  downloadAndInstallBrokerMt5,
  listAvailableMt5Brokers,
  GLOBAL_MT5_INSTALLER_URL,
  EXNESS_MT5_INSTALLER_URL,
  OFFICIAL_PYTHON_INSTALLER_URL,
  PORTABLE_PYTHON_EMBED_URL,
  GET_PIP_URL,
  getPortablePythonDir,
  getPortablePythonExe,
  runMt5BridgeCommand,
  stopMt5Daemon,
  setMt5BridgeLogger,
  checkVpsPrerequisites,
  findMt5TerminalPath,
  isSupportedMt5PythonSpec,
  resolvePythonExecutable,
  ensurePipForPython,
  ensurePortablePython312,
  ensurePythonInstalled,
  isMt5PythonPkgInstalled,
  ensureMt5PythonReady,
  checkMt5Prerequisites,
  launchMt5Minimized,
  suppressMt5WindowLoop,
  installMt5Package,
  downloadAndInstallExnessMt5,
  checkMt5Status,
  sendMt5Order,
  sendMt5PendingOrder,
  cancelMt5PendingOrder,
  modifyMt5PendingOrder,
  closeMt5Position,
  getMt5ClosedDealInfo,
  getMt5HistoryPositions,
  getMt5DailyPnl,
  modifyMt5Position,
  modifyMt5PositionStrict,
  getMt5OrderManagerSnapshot,
  getMt5Positions,
  getMt5Candles,
  getMt5Ticks,
  getMt5MarketSnapshot
};
