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
const path = require('node:path');

// แปลง app.asar -> app.asar.unpacked เพื่อให้ python.exe ภายนอกอ่าน mt5Bridge.py ได้เมื่อ Build เป็น .exe (1 ธ.ค. ผู้ใช้สั่ง)
const BRIDGE_SCRIPT = path.join(__dirname, 'mt5Bridge.py').replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
const EXNESS_MT5_INSTALLER_URL = 'https://download.mql5.com/cdn/web/exness.technologies.ltd/mt5/exness5setup.exe';
const OFFICIAL_PYTHON_INSTALLER_URL = 'https://www.python.org/ftp/python/3.12.8/python-3.12.8-amd64.exe';

const MT5_SUPPORTED_PY_MIN = [3, 8];
const MT5_SUPPORTED_PY_MAX = [3, 12];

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
  // จัดลำดับหา Python 3.12 -> 3.11 -> 3.10 -> 3.9 -> 3.8 ก่อนเสมอ เพื่อไม่ให้หยิบ Python 3.13/3.14 มาติดตั้ง MetaTrader5 แล้วพัง
  const candidates = [
    { cmd: 'py', prefixArgs: ['-3.12'] },
    { cmd: 'py', prefixArgs: ['-3.11'] },
    { cmd: 'py', prefixArgs: ['-3.10'] },
    { cmd: 'py', prefixArgs: ['-3.9'] },
    { cmd: 'py', prefixArgs: ['-3.8'] }
  ];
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

  const pyCheck = 'import sys; v=sys.version_info[:2]; sys.exit(0 if (sys.maxsize > 2**32 and (3,8) <= v <= (3,12)) else 1)';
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
    if (inFlight || mt5DaemonActive || mt5DaemonQueue.length > 0) return;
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
    // Timeout 25 วินาที กัน winget ค้างบนเครื่องเปล่า แล้วสลับไปใช้ python.org Silent Installer ทันที (2 ธ.ค. ผู้ใช้สั่ง)
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(false, null);
    }, 25_000);
    child.on('close', (code) => {
      const py = resolvePythonExecutable(true);
      finish(Boolean(py) || code === 0, py);
    });
    child.on('error', () => finish(false, null));
  });
}

async function ensurePythonInstalled(downloadDir = path.join(require('node:os').homedir(), '.telmenty', 'trading')) {
  let py = resolvePythonExecutable();
  if (py) return { ok: true, py, alreadyInstalled: true };

  // 1) ลองติดตั้งผ่าน winget แบบเงียบก่อน
  const wg = await ensurePythonViaWinget();
  if (wg.py) return { ok: true, py: wg.py, method: 'winget' };

  // 2) Fallback: ดาวน์โหลด Python 3.12.8 Official Installer มาติดตั้งแบบ Silent (/quiet) สำหรับเครื่องเปล่า (1 ธ.ค. ผู้ใช้สั่ง)
  await fsp.mkdir(downloadDir, { recursive: true });
  const pyInstallerPath = path.join(downloadDir, 'python-3.12.8-amd64.exe');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const res = await fetch(OFFICIAL_PYTHON_INSTALLER_URL, { signal: controller.signal });
    if (!res.ok) throw new Error(`ดาวน์โหลดตัวติดตั้ง Python ไม่สำเร็จ (${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    // ตรวจ Magic Bytes ไฟล์ .exe (MZ Header) ตาม RULE-2
    if (buf.length < 1024 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
      throw new Error('ไฟล์ตัวติดตั้ง Python ไม่ถูกต้อง (Invalid PE/MZ Header)');
    }
    await fsp.writeFile(pyInstallerPath, buf);
  } catch (err) {
    return { ok: false, py: null, error: err?.message || 'ไม่สามารถดาวน์โหลด Python ได้' };
  } finally {
    clearTimeout(timer);
  }

  await new Promise((resolve) => {
    const child = spawn(pyInstallerPath, ['/quiet', 'InstallAllUsers=0', 'PrependPath=1', 'Include_pip=1', 'Include_test=0'], {
      windowsHide: true,
      stdio: 'ignore'
    });
    child.on('close', () => resolve());
    child.on('error', () => resolve());
  });

  py = resolvePythonExecutable(true);
  return { ok: Boolean(py), py, method: 'official_silent_installer', installerPath: pyInstallerPath };
}

async function installMt5Package(downloadDir) {
  const pyRes = await ensurePythonInstalled(downloadDir);
  const py = pyRes.py;
  if (!py) {
    return { ok: false, error: pyRes.error || 'ไม่พบ Python ในเครื่อง และไม่สามารถติดตั้งอัตโนมัติได้' };
  }
  // หยุด MT5 Python Daemon ชั่วคราวก่อน pip install/upgrade เพื่อปลดล็อกไฟล์ _core.cp312-win_amd64.pyd (กัน WinError 5 Access is denied) (3 ธ.ค. แก้ Bug VPS)
  stopMt5Daemon('PKG_INSTALL');
  await new Promise((r) => setTimeout(r, 300));
  const hasPip = spawnSync(py.cmd, [...py.prefixArgs, '-m', 'pip', '--version'], { windowsHide: true, timeout: 5000, stdio: 'ignore' }).status === 0;
  if (!hasPip) {
    spawnSync(py.cmd, [...py.prefixArgs, '-m', 'ensurepip', '--upgrade'], { windowsHide: true, timeout: 45_000, stdio: 'ignore' });
  }
  return await new Promise((resolve) => {
    let settled = false;
    const child = spawn(py.cmd, [...py.prefixArgs, '-m', 'pip', 'install', '--prefer-binary', '--upgrade', 'MetaTrader5'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch {}
      resolve({ ok: false, pythonInstalled: true, error: 'pip install MetaTrader5 ใช้เวลาเกิน 120 วินาที' });
    }, 120_000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) cachedPkgInstalled = true;
      const errTail = err.slice(-400);
      const friendlyErr = code !== 0 && /No matching distribution|satisfies the requirement/i.test(errTail)
        ? 'Python ในเครื่องไม่รองรับ MetaTrader5 (ต้องใช้ Python 3.8–3.12 64-bit) — กด Auto-Install MT5 เพื่อให้ระบบติดตั้ง Python 3.12.8 อัตโนมัติ'
        : (code !== 0 ? errTail : '');
      resolve({ ok: code === 0, pythonInstalled: true, stdout: out.slice(-400), stderr: errTail, error: friendlyErr });
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, error: e.message });
    });
  });
}

let mt5Daemon = null;
let mt5DaemonBuffer = '';
const mt5DaemonQueue = [];
let mt5DaemonActive = null;
let mt5BridgeLogger = null;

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

function stopMt5Daemon(reason = 'STOP', { killMt5Terminal = false } = {}) {
  if (reason === 'APP_QUIT' || reason === 'TEST_SUITE_END') {
    if (activeSuppressTimer) {
      clearInterval(activeSuppressTimer);
      activeSuppressTimer = null;
    }
    if (mt5DaemonActive) {
      clearTimeout(mt5DaemonActive.timer);
      mt5DaemonActive.resolve({ ok: false, code: 'MT5_DAEMON_CLOSED', error: `Stopped (${reason})` });
      mt5DaemonActive = null;
    }
    while (mt5DaemonQueue.length > 0) {
      const q = mt5DaemonQueue.shift();
      clearTimeout(q.timer);
      q.resolve({ ok: false, code: 'MT5_DAEMON_CLOSED', error: `Stopped (${reason})` });
    }
  }
  if (mt5Daemon) {
    const pid = mt5Daemon.pid;
    try {
      mt5Daemon._retired = true;
      mt5Daemon._killReason = reason;
      mt5Daemon.kill('SIGKILL');
    } catch { /* ignore */ }
    if (process.platform === 'win32' && pid) {
      try {
        spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true, timeout: 3000, stdio: 'ignore' });
      } catch { /* ignore */ }
    }
    mt5Daemon = null;
  }
  // เมื่อผู้ใช้ออกจากโปรแกรม ต้องปิด MetaTrader / Exness MT5 ที่เกี่ยวข้องทั้งหมดทันทีไม่ให้ค้างใน Process (7 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (process.platform === 'win32' && (reason === 'APP_QUIT' || killMt5Terminal)) {
    for (const exeName of ['terminal64.exe', 'metatester64.exe', 'mt5Bridge.exe']) {
      try {
        spawnSync('taskkill', ['/F', '/IM', exeName], { windowsHide: true, timeout: 3000, stdio: 'ignore' });
      } catch { /* ignore */ }
    }
  }
}

function ensureMt5Daemon() {
  if (mt5Daemon && !mt5Daemon.killed) return mt5Daemon;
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
  mt5DaemonBuffer = '';
  let mt5DaemonStderr = '';
  child.stderr.on('data', (chunk) => {
    mt5DaemonStderr = `${mt5DaemonStderr}${chunk.toString('utf8')}`.slice(-600);
  });
  child.stdout.on('data', (chunk) => {
    mt5DaemonBuffer += chunk.toString('utf8');
    let nlIdx;
    while ((nlIdx = mt5DaemonBuffer.indexOf('\n')) !== -1) {
      const line = mt5DaemonBuffer.slice(0, nlIdx).trim();
      mt5DaemonBuffer = mt5DaemonBuffer.slice(nlIdx + 1);
      if (!line || !mt5DaemonActive) continue;
      const item = mt5DaemonActive;
      mt5DaemonActive = null;
      clearTimeout(item.timer);
      try {
        item.resolve(JSON.parse(line));
      } catch {
        item.resolve({ ok: false, code: 'MT5_PARSE_ERROR', error: line });
      }
      pumpMt5DaemonQueue();
    }
  });
  const resetDaemon = (code, errMsg) => {
    // ป้องกัน Daemon ตัวเก่าที่ถูก Kill ไปแล้วมาล้างคิวของ Daemon ตัวใหม่ที่เพิ่งเกิด (3 ธ.ค. แก้ MT5_DAEMON_CLOSED ข้ามเครื่อง)
    const isCurrentChild = mt5Daemon === child;
    if (isCurrentChild) mt5Daemon = null;
    if (!isCurrentChild && child._retired) return;
    if (mt5DaemonActive) {
      const item = mt5DaemonActive;
      mt5DaemonActive = null;
      clearTimeout(item.timer);
      item.resolve({ ok: false, code, error: errMsg });
    }
    while (mt5DaemonQueue.length > 0) {
      const q = mt5DaemonQueue.shift();
      clearTimeout(q.timer);
      q.resolve({ ok: false, code, error: errMsg });
    }
  };
  child.on('error', (err) => resetDaemon('PYTHON_SPAWN_ERROR', err.message));
  child.on('close', (code, signal) => {
    const detail = mt5DaemonStderr.trim();
    const reasonTag = child._killReason ? `/${child._killReason}` : '';
    const codeTag = `${code ?? signal ?? '?'}${reasonTag}`;
    const msg = detail ? `MT5 Daemon closed (code ${codeTag}): ${detail}` : `MT5 Daemon closed (code ${codeTag})`;
    if (mt5BridgeLogger && child._killReason !== 'APP_QUIT' && child._killReason !== 'PKG_INSTALL' && child._killReason !== 'TEST_SUITE_END' && child._killReason !== 'MT5_RECONFIG') {
      try { mt5BridgeLogger('MT5_DAEMON_CLOSED', msg, { codeTag, stderr: detail }); } catch { /* ignore */ }
    }
    resetDaemon('MT5_DAEMON_CLOSED', msg);
  });
  mt5Daemon = child;
  process.once('exit', () => {
    try { child.kill(); } catch { /* ignore */ }
  });
  return child;
}

function pumpMt5DaemonQueue() {
  if (mt5DaemonActive || mt5DaemonQueue.length === 0) return;
  const next = mt5DaemonQueue.shift();
  const child = ensureMt5Daemon();
  if (!child) {
    clearTimeout(next.timer);
    next.resolve({ ok: false, code: 'PYTHON_MISSING', error: 'ไม่พบ Python ในเครื่อง — แอปทำงานในโหมด Paper Trading ได้ปกติ หรือกด Auto-Install MT5' });
    pumpMt5DaemonQueue();
    return;
  }
  mt5DaemonActive = next;
  try {
    child.stdin.write(`${JSON.stringify(next.payload)}\n`, 'utf8');
  } catch (err) {
    mt5DaemonActive = null;
    clearTimeout(next.timer);
    next.resolve({ ok: false, code: 'PYTHON_WRITE_ERROR', error: err.message });
    pumpMt5DaemonQueue();
  }
}

function runMt5BridgeCommand(payload = {}, timeoutMs = 10_000) {
  return new Promise((resolve) => {
    const entry = {
      payload,
      resolve,
      timer: null
    };
    entry.timer = setTimeout(() => {
      if (mt5DaemonActive === entry) {
        mt5DaemonActive = null;
        try {
          if (mt5Daemon) {
            mt5Daemon._retired = true;
            mt5Daemon._killReason = 'TIMEOUT_KILL';
            mt5Daemon.kill();
          }
        } catch { /* ignore */ }
        mt5Daemon = null;
      } else {
        const idx = mt5DaemonQueue.indexOf(entry);
        if (idx !== -1) mt5DaemonQueue.splice(idx, 1);
      }
      resolve({ ok: false, code: 'MT5_TIMEOUT', error: 'MT5 Bridge ใช้เวลาตอบสนองเกินกำหนด' });
      pumpMt5DaemonQueue();
    }, timeoutMs);
    mt5DaemonQueue.push(entry);
    pumpMt5DaemonQueue();
  });
}

async function checkMt5Status(auth = {}, { allowLaunch = true } = {}) {
  const resolvedPath = (auth.path && fs.existsSync(auth.path)) ? auth.path : findMt5TerminalPath();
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

async function sendMt5Order({ symbol, side, lot = 0.01, sl = 0, tp = 0, ...auth }) {
  const timeoutMs = (auth && auth.login) ? 35_000 : 18_000;
  return await runMt5BridgeCommand({ action: 'order_send', symbol, side, lot, sl, tp, ...auth }, timeoutMs);
}

async function sendMt5PendingOrder({ symbol, orderType = 'BUY_LIMIT', lot = 0.01, price = 0, sl = 0, tp = 0, ...auth }) {
  const timeoutMs = (auth && auth.login) ? 35_000 : 18_000;
  return await runMt5BridgeCommand({ action: 'send_pending_order', symbol, orderType, lot, price, sl, tp, ...auth }, timeoutMs);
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
  if (!force && (now - lastAutoProvisionAt) < 300_000) {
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

let setupInFlight = null;
async function downloadAndInstallExnessMt5(downloadDir) {
  if (setupInFlight) return await setupInFlight;
  setupInFlight = (async () => {
    const existing = findMt5TerminalPath();
    if (existing) {
      const pkgRes = await installMt5Package(downloadDir);
      return { ok: true, alreadyInstalled: true, path: existing, pkgOk: pkgRes.ok };
    }
    await fsp.mkdir(downloadDir, { recursive: true });
    const installerPath = path.join(downloadDir, 'exness5setup.exe');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const res = await fetch(EXNESS_MT5_INSTALLER_URL, { signal: controller.signal });
      if (!res.ok) throw new Error(`ดาวน์โหลดตัวติดตั้ง Exness MT5 ไม่สำเร็จ (${res.status})`);
      const buf = Buffer.from(await res.arrayBuffer());
      // ตรวจ Magic Bytes ไฟล์ .exe (MZ Header) ตาม RULE-2
      if (buf.length < 1024 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
        throw new Error('ไฟล์ตัวติดตั้งไม่ถูกต้อง (Invalid PE/MZ Header)');
      }
      await fsp.writeFile(installerPath, buf);
    } finally {
      clearTimeout(timer);
    }

    // รันตัวติดตั้งแบบ /auto และติดตั้ง Python 3.12 + แพ็กเกจ MetaTrader5 ควบคู่กัน (1 ธ.ค. ผู้ใช้สั่ง)
    const installExit = await new Promise((resolve) => {
      const child = spawn(installerPath, ['/auto'], { windowsHide: false, stdio: 'ignore' });
      child.on('close', (code) => resolve(code));
      child.on('error', () => resolve(-1));
    });
    const pkgRes = await installMt5Package(downloadDir);
    const installedPath = findMt5TerminalPath();
    return {
      ok: Boolean(installedPath) || installExit === 0,
      alreadyInstalled: false,
      installerPath,
      path: installedPath,
      pkgOk: pkgRes.ok
    };
  })().finally(() => { setupInFlight = null; });
  return await setupInFlight;
}

module.exports = {
  EXNESS_MT5_INSTALLER_URL,
  OFFICIAL_PYTHON_INSTALLER_URL,
  runMt5BridgeCommand,
  stopMt5Daemon,
  setMt5BridgeLogger,
  checkVpsPrerequisites,
  findMt5TerminalPath,
  isSupportedMt5PythonSpec,
  resolvePythonExecutable,
  ensurePythonInstalled,
  isMt5PythonPkgInstalled,
  ensureMt5PythonReady,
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
  modifyMt5Position,
  modifyMt5PositionStrict,
  getMt5OrderManagerSnapshot,
  getMt5Positions,
  getMt5Candles,
  getMt5Ticks,
  getMt5MarketSnapshot
};
