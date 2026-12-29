/**
 * Auto your trade: เครื่อง Admin เป็น Server รัน EA ของ User บน MT5 ชุดแยก (19 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-19]
 * แยกจาก Hub Trader ทั้งสวิตช์ กุญแจ ไฟล์สถานะ และโฟลเดอร์ MT5 (profiles/ea_*) จึงไม่ทำงานซ้อนกับบอทของเรา
 * ไฟล์: ~/.telmenty/ea-trading/{state.json,key.json,files/}
 */
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const nodeCrypto = require('node:crypto');
const { spawn: nodeSpawn } = require('node:child_process');
const mt5Profile = require('./mt5Profile.cjs');
const { computeCapacity, createCpuSampler, getDiskFreeBytes, decryptCredential } = require('./hubTrader.cjs');

const DUMP_SOURCE = path.join(__dirname, 'ea', 'telmentyDump.mq5');
const TIMEFRAMES = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'];
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/** MT5 เขียนไฟล์เป็น UTF-16 LE มี BOM บ้าง เป็น ANSI บ้าง */
const DEAL_REASON_EXPERT = 3; // MT5: Deal ที่เปิดโดย Expert Advisor

function decodeMt5Text(buf) {
  return buf[0] === 0xff && buf[1] === 0xfe ? buf.subarray(2).toString('utf16le') : buf.toString('utf8');
}

/** อ่านบล็อก <expert><inputs> จาก Template ของกราฟ ชนิดค่าเดาจากรูปแบบค่าเริ่มต้น */
function parseTemplateInputs(text) {
  const block = /<expert>[\s\S]*?<inputs>([\s\S]*?)<\/inputs>[\s\S]*?<\/expert>/.exec(text);
  if (!block) return /<expert>[\s\S]*?<\/expert>/.test(text) ? [] : null;
  return block[1].split(/\r?\n/).map((line) => {
    const at = line.indexOf('=');
    if (at <= 0) return null;
    const name = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    const type = /^(true|false)$/.test(value) ? 'bool' : /^-?\d+$/.test(value) ? 'int' : /^-?\d+\.\d+$/.test(value) ? 'float' : 'text';
    return name ? { name, value, type } : null;
  }).filter(Boolean);
}

/** ค่าที่จะเขียนลงไฟล์ .ini / .set ห้ามขึ้นบรรทัดใหม่ ไม่เช่นนั้นผู้ใช้จะแทรกคำสั่งตั้งค่า MT5 เพิ่มได้ */
function oneLine(value, label) {
  const s = String(value ?? '');
  if (/[\r\n\0]/.test(s) || s.length > 256) throw new Error(`ค่า ${label} ไม่ถูกต้อง`);
  return s;
}

function buildStartIni({ cred = null, expert = '', preset = '', script = '', symbol = '', timeframe = '', trading = false }) {
  const lines = [];
  if (cred) lines.push('[Common]', `Login=${oneLine(cred.login, 'Login')}`, `Password=${oneLine(cred.password, 'Password')}`, `Server=${oneLine(cred.server, 'Server')}`);
  // ปิด DLL import และ WebRequest เสมอ EA ของผู้ใช้จึงแตะเครื่อง Server ไม่ได้
  lines.push('[Experts]', `AllowLiveTrading=${trading ? 1 : 0}`, 'AllowDllImport=0', 'Enabled=1', 'WebRequest=0');
  if (expert || script) {
    if (!/^[A-Za-z0-9._#+!-]{3,20}$/.test(symbol) || !TIMEFRAMES.includes(timeframe)) throw new Error('คู่เงินหรือกรอบเวลาไม่ถูกต้อง');
    lines.push('[StartUp]', `Symbol=${symbol}`, `Period=${timeframe}`);
    if (expert) lines.push(`Expert=${expert}`);
    if (preset) lines.push(`ExpertParameters=${preset}`);
    if (script) lines.push(`Script=${script}`);
  }
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

/**
 * เลือกบรรทัด Log ที่บอกสาเหตุได้ดีที่สุด (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง ไม่เปิดให้ EA ใช้ DLL)
 * ลำดับ: DLL ก่อน > โหลด EA ไม่ได้ > Log อื่นที่มีคำว่า error/failed ส่วน MCP bind error เป็น Log ปกติของ MT5 หลายตัว จึงข้าม
 */
function pickInspectReason(lines) {
  const usable = lines.filter((line) => line && !/mcp\s+bind error/i.test(line));
  const dll = usable.filter((line) => /dll/i.test(line) && /(not allowed|cannot load|failed|error|denied|disabled|import)/i.test(line));
  const load = usable.filter((line) => /cannot load|not an expert|invalid ex5|unresolved|TELMENTY/i.test(line));
  const other = usable.filter((line) => /failed|error/i.test(line));
  const pick = dll.length ? dll : load.length ? load : other;
  return { usesDll: dll.length > 0, clue: pick.length ? pick[pick.length - 1].trim().slice(-140) : '' };
}

function createEaTrader({
  home, os, safeStorage, fetchSync, fetchFile, isAdmin, getDeviceId, appVersion, listBrokers, sourceExeForBroker, anySourceExe,
  bridge, stopDaemon, listPids, logError = () => {}, onChanged = () => {}, getPeerLoad = () => ({ userCount: 0, startingCount: 0 }), spawn = nodeSpawn, wait = delay, now = Date.now
}) {
  const dir = path.join(home, '.telmenty', 'ea-trading');
  const stateFile = path.join(dir, 'state.json');
  const keyFile = path.join(dir, 'key.json');
  const sampleCpu = typeof os.cpus === 'function' ? createCpuSampler(os) : () => 0;
  let cfg = { enabled: false, serverName: '', sessions: {} };
  try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) }; } catch { /* ยังไม่เคยเปิด */ }
  let keys = null;
  let timer = null;
  let ticking = false;
  let lastSync = { at: 0, ok: false, error: '' };
  /** sessionId -> { status, error, snapshot, busy } */
  const runtime = new Map();
  let inspections = [];
  let inspecting = '';

  function save() {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(cfg), 'utf8');
    fs.renameSync(`${stateFile}.tmp`, stateFile);
    onChanged();
  }

  function loadKeys() {
    if (keys) return keys;
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows ไม่พร้อมเข้ารหัสข้อมูล (safeStorage) จึงเปิด Server EA ไม่ได้');
    if (fs.existsSync(keyFile)) {
      const raw = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
      keys = { publicKey: raw.publicKey, privateKey: safeStorage.decryptString(Buffer.from(raw.privateKeyEnc, 'base64')) };
      return keys;
    }
    const pair = nodeCrypto.generateKeyPairSync('rsa', {
      modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
    keys = { publicKey: pair.publicKey.toString('base64'), privateKey: pair.privateKey };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(keyFile, JSON.stringify({ publicKey: keys.publicKey, privateKeyEnc: safeStorage.encryptString(keys.privateKey).toString('base64') }), 'utf8');
    return keys;
  }

  const profileId = (id) => {
    if (!/^[a-z0-9_]{4,64}$/i.test(id)) throw new Error('Invalid id');
    return `ea_${id.slice(0, 20)}`;
  };
  const rootOf = (pid) => path.dirname(mt5Profile.getOwnTerminalPath(home, pid));
  const exeOf = (pid) => mt5Profile.getOwnTerminalPath(home, pid);

  async function killProfile(pid) {
    await stopDaemon(pid);
    for (let round = 0; round < 5; round += 1) {
      const pids = await listPids(exeOf(pid));
      if (!pids.length) return;
      for (const p of pids) { try { process.kill(p); } catch { /* ปิดไปแล้ว */ } }
      await wait(1000);
    }
    throw new Error('ปิด MT5 ของ EA ไม่สำเร็จ');
  }

  async function prepare(pid, sourceExe) {
    const res = await mt5Profile.provisionProfileMt5({ home, profileId: pid, sourceExe });
    if (!res.ok) throw new Error(res.error);
    await killProfile(pid);
    // คัดลอก config/servers.dat จาก MT5 ต้นฉบับ (ถ้ายังไม่มี) เพื่อให้โหมด /portable รู้จัก Server โบรกเกอร์ตอน Login ครั้งแรก (29 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
    const srcServers = path.join(path.dirname(sourceExe), 'config', 'servers.dat');
    const dstConfigDir = path.join(rootOf(pid), 'config');
    const dstServers = path.join(dstConfigDir, 'servers.dat');
    if (fs.existsSync(srcServers) && !fs.existsSync(dstServers)) {
      await fsp.mkdir(dstConfigDir, { recursive: true }).catch(() => {});
      await fsp.copyFile(srcServers, dstServers).catch(() => {});
    }
    // กราฟเก่ามี EA ติดอยู่ MT5 จะเปิดคืนเอง ต้องล้างก่อนเปิดทุกครั้ง
    await fsp.rm(path.join(rootOf(pid), 'MQL5', 'Profiles', 'charts'), { recursive: true, force: true });
  }

  async function installEa(pid, fileId, sha256) {
    const data = await fsp.readFile(path.join(dir, 'files', `${fileId}.ex5`));
    if (nodeCrypto.createHash('sha256').update(data).digest('hex') !== sha256) throw new Error('ไฟล์ EA ไม่ตรงกับต้นฉบับ');
    const target = path.join(rootOf(pid), 'MQL5', 'Experts', 'telmenty');
    await fsp.mkdir(target, { recursive: true });
    await fsp.writeFile(path.join(target, 'ea.ex5'), data);
  }

  async function launch(pid, ini) {
    const iniPath = path.join(rootOf(pid), 'telmenty-start.ini');
    await fsp.writeFile(iniPath, ini, 'utf16le');
    const exe = exeOf(pid);
    const child = spawn(exe, ['/portable', `/config:"${iniPath}"`], { windowsHide: true, windowsVerbatimArguments: true, argv0: `"${exe}"`, stdio: 'ignore' });
    child.on?.('error', (err) => logError('eaTrader:launch', err));
    // ลด CPU Priority ของ MT5 ฝั่ง EA Server เป็น BELOW_NORMAL เพื่อไม่ให้แย่ง CPU เครื่องหลักเมื่อรันหลายตัว (26 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
    try {
      if (child?.pid && typeof os.setPriority === 'function' && os.constants?.priority?.PRIORITY_BELOW_NORMAL !== undefined) {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      }
    } catch { /* บางสภาพแวดล้อม/เทสต์ไม่รองรับ setPriority */ }
    return iniPath;
  }

  const removeIni = (pid) => fsp.rm(path.join(rootOf(pid), 'telmenty-start.ini'), { force: true }).catch(() => {});

  /** รอจน check() คืนค่าจริง โดยคุมทั้งจำนวนรอบและเวลาจริง (deadline) กันค้างเกินกำหนดเมื่อ IPC ใช้เวลาหลายวินาที (29 ธ.ค. 2026) [RULE-17] */
  async function waitFor(check, seconds) {
    const deadline = Date.now() + Math.max(1, seconds) * 1000;
    for (let i = 0; i < seconds; i += 1) {
      const value = await check();
      if (value) return value;
      if (Date.now() >= deadline) break;
      await wait(1000);
    }
    return null;
  }

  async function downloadEa(fileId) {
    const target = path.join(dir, 'files', `${fileId}.ex5`);
    if (fs.existsSync(target)) return;
    const res = await fetchFile(fileId);
    if (!res?.ok || !res.base64) throw new Error(res?.error || 'ดาวน์โหลด EA ไม่สำเร็จ');
    const data = Buffer.from(res.base64, 'base64');
    if (data.subarray(0, 3).toString('latin1') !== 'EX5' || data.length > 5 * 1024 * 1024) throw new Error('ไฟล์ไม่ใช่ EA .ex5');
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, data);
  }

  /**
   * หาชื่อคู่เงินที่มีข้อมูลจริงในโฟลเดอร์ Bases ของ MT5 (เช่น EURUSDm, XAUUSDm สำหรับ Exness)
   * ป้องกันปัญหา hardcode EURUSD แล้วโบรกเกอร์ที่มี suffix เปิดกราฟไม่ขึ้นตอนอ่าน Input (21 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
   */
  function findInspectSymbol(basesDir) {
    try {
      if (!fs.existsSync(basesDir)) return 'EURUSD';
      const preferred = ['EURUSDm', 'EURUSD', 'EURUSDc', 'XAUUSDm', 'XAUUSD', 'GBPUSDm', 'GBPUSD', 'USDJPYm', 'USDJPY'];
      const found = new Set();
      for (const brokerEntry of fs.readdirSync(basesDir, { withFileTypes: true })) {
        if (!brokerEntry.isDirectory()) continue;
        const histDir = path.join(basesDir, brokerEntry.name, 'history');
        if (!fs.existsSync(histDir)) continue;
        for (const symEntry of fs.readdirSync(histDir, { withFileTypes: true })) {
          if (symEntry.isDirectory() && /^[A-Za-z0-9._#+!-]{3,20}$/.test(symEntry.name)) {
            found.add(symEntry.name);
          }
        }
      }
      for (const p of preferred) if (found.has(p)) return p;
      const first = [...found][0];
      return first || 'EURUSD';
    } catch {
      return 'EURUSD';
    }
  }

  /**
   * อ่านสาเหตุจริงจาก MT5 Logs เมื่อโหลด EA ไม่สำเร็จ เพื่อแสดงให้ผู้ใช้เห็นชัดๆ
   * แก้ไข (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง): ไม่เปิดให้ EA ใช้ DLL เด็ดขาด จึงต้องบอกผู้ใช้ตรงๆ ว่าล้มเพราะ DLL
   * (เดิมเลือกบรรทัดสุดท้ายซึ่งมักเป็น Log ไม่เกี่ยวข้อง ผู้ใช้เลยไม่รู้สาเหตุจริง)
   */
  async function readInspectReason(pid) {
    const dirs = [path.join(rootOf(pid), 'MQL5', 'Logs'), path.join(rootOf(pid), 'logs')];
    const lines = [];
    for (const logDir of dirs) {
      const names = (await fsp.readdir(logDir).catch(() => [])).filter((n) => n.endsWith('.log')).sort().reverse().slice(0, 2);
      for (const name of names) {
        const text = decodeMt5Text(await fsp.readFile(path.join(logDir, name)).catch(() => Buffer.alloc(0)));
        lines.push(...text.split(/\r?\n/));
      }
    }
    return pickInspectReason(lines);
  }

  /** เปิด EA แบบห้ามเทรดและไม่ Login เพื่ออ่านรายการ Input แล้วปิดทันที */
  async function inspect({ fileId, sha256 }) {
    const pid = 'ea_inspect';
    await downloadEa(fileId);
    const source = anySourceExe();
    await prepare(pid, source);
    // ไม่ได้ Login จึงต้องมีข้อมูลคู่เงินตั้งต้น ไม่เช่นนั้นกราฟจะว่างและสคริปต์ไม่ทำงาน
    // กัน EBUSY/EPERM กรณี MT5 ต้นฉบับเปิดไฟล์ Bases ค้างอยู่ (29 ธ.ค. 2026) [RULE-17]
    const bases = path.join(path.dirname(source), 'Bases');
    const dstBases = path.join(rootOf(pid), 'Bases');
    if (fs.existsSync(bases) && !fs.existsSync(dstBases)) {
      await fsp.cp(bases, dstBases, { recursive: true }).catch((err) => logError('eaTrader:copyBases', err));
    }
    const inspectSymbol = findInspectSymbol(bases);
    const mql = path.join(rootOf(pid), 'MQL5');
    await installEa(pid, fileId, sha256);
    await fsp.mkdir(path.join(mql, 'Scripts', 'telmenty'), { recursive: true });
    await fsp.mkdir(path.join(mql, 'Files'), { recursive: true });
    const script = path.join(mql, 'Scripts', 'telmenty', 'dump.mq5');
    const srcBuf = await fsp.readFile(DUMP_SOURCE);
    const prevBuf = await fsp.readFile(script).catch(() => null);
    const sourceChanged = !prevBuf || !prevBuf.equals(srcBuf);
    await fsp.writeFile(script, srcBuf);
    const compiled = script.replace(/mq5$/, 'ex5');
    if (sourceChanged || !fs.existsSync(compiled)) {
      await fsp.rm(compiled, { force: true });
      const editor = path.join(rootOf(pid), 'MetaEditor64.exe');
      spawn(editor, ['/portable', `/compile:"${script}"`], { windowsHide: true, windowsVerbatimArguments: true, argv0: `"${editor}"`, stdio: 'ignore' });
      if (!(await waitFor(async () => fs.existsSync(compiled), 60))) throw new Error('คอมไพล์ตัวอ่าน Input ไม่สำเร็จ (ต้องมี MetaEditor64.exe)');
    }
    // สร้าง Template แปะ EA เพื่อให้ dump.mq5 ใช้ ChartApplyTemplate โดยไม่ต้องใส่ Expert+Script ซ้อนใน [StartUp] (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
    const attachTpl = path.join(mql, 'Files', 'telmenty_attach.tpl');
    const attachContent = '<chart>\r\n<expert>\r\nname=ea\r\npath=Experts\\telmenty\\ea.ex5\r\nexpertmode=1\r\n</expert>\r\n</chart>\r\n';
    await fsp.writeFile(attachTpl, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(attachContent, 'utf16le')]));
    const dump = path.join(mql, 'Files', 'telmenty_inputs.tpl');
    await fsp.rm(dump, { force: true });
    try {
      await launch(pid, buildStartIni({ script: 'telmenty\\dump', symbol: inspectSymbol, timeframe: 'M1' }));
      const found = await waitFor(async () => fs.existsSync(dump) && parseTemplateInputs(decodeMt5Text(await fsp.readFile(dump))), 120);
      if (!found) {
        const { usesDll, clue } = await readInspectReason(pid);
        const detail = clue ? ` (${clue})` : '';
        // ไม่รองรับ DLL (เหมือน VPS ของ MetaQuotes) ต้องบอกผู้ใช้ให้ชัดว่าใช้ EA ตัวนี้ไม่ได้เพราะอะไร
        if (usesDll) throw new Error(`EA นี้ต้องใช้ DLL ซึ่งระบบไม่เปิดให้เพื่อความปลอดภัย กรุณาใช้ EA ที่ไม่ใช้ DLL / EA needs a DLL, which is not allowed${detail}`);
        // กรณี EA เช็คบัญชี/ราคาใน OnInit() ทำให้โหลดแบบ Offline ไม่ได้: อนุญาตให้ผ่านด้วยค่า Default ของ EA แทนการบล็อก FAILED (26 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
        logError('eaTrader:inspectFallback', new Error(`อ่าน Input แบบ Offline ไม่ได้ ใช้ค่า Default ของ EA แทน${detail}`), { fileId });
        return [];
      }
      return found;
    } finally {
      await killProfile(pid);
      await fsp.rm(path.join(mql, 'Experts', 'telmenty', 'ea.ex5'), { force: true });
    }
  }

  /** ส่ง login/password/server ให้ mt5Bridge เมื่อมี cred เพื่อใช้หลักการ mt5.initialize() เดียวกับ hubTrader (ไม่เก็บลง Log/ดิสก์) (29 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17] */
  const authOf = (pid, cred = null) => ({
    profileId: pid,
    path: exeOf(pid),
    allowLaunch: false,
    autoLaunch: false,
    ...(cred?.login ? { login: cred.login, password: cred.password || '', server: cred.server || '' } : {})
  });

  async function connected(pid, credOrLogin, seconds) {
    const cred = typeof credOrLogin === 'object' && credOrLogin ? credOrLogin : { login: String(credOrLogin || '') };
    const login = String(cred.login || '');
    return waitFor(async () => {
      const snap = await bridge.snapshot(authOf(pid, cred)).catch(() => null);
      return snap?.ok && String(snap.login) === login ? snap : null;
    }, seconds);
  }

  function credOf(job) {
    const cred = decryptCredential(loadKeys().privateKey, job.credEnc, job.userId);
    Object.entries(cred).forEach(([k, v]) => oneLine(v, k));
    return cred;
  }

  const journalHas = async (pid, matcher) => {
    // ตรวจทั้งโฟลเดอร์ logs (Journal) และ MQL5/Logs (Experts) และรองรับทั้ง string และ RegExp (29 ธ.ค. 2026) [RULE-17]
    const dirs = [path.join(rootOf(pid), 'logs'), path.join(rootOf(pid), 'MQL5', 'Logs')];
    for (const dirPath of dirs) {
      for (const name of await fsp.readdir(dirPath).catch(() => [])) {
        if (!name.endsWith('.log')) continue;
        const text = decodeMt5Text(await fsp.readFile(path.join(dirPath, name)).catch(() => Buffer.alloc(0)));
        if (matcher instanceof RegExp ? matcher.test(text) : text.includes(matcher)) return true;
      }
    }
    return false;
  };

  /** เข้าบัญชีโดยยังไม่โหลด EA ก่อน (เฉพาะกรณีไม่อนุญาตบัญชีจริง) เพื่อตรวจว่าเป็นบัญชีจริงหรือเดโม แล้วจึงเปิดใหม่พร้อม EA */
  async function startSession(id, job) {
    const pid = profileId(id);
    const cred = credOf(job);
    const { symbol, timeframe, values = {} } = job.config;
    await downloadEa(job.fileId);
    await prepare(pid, sourceExeForBroker(job.broker));
    await installEa(pid, job.fileId, job.sha256);
    const hasPresetValues = Object.keys(values).length > 0;
    if (hasPresetValues) {
      const presets = path.join(rootOf(pid), 'MQL5', 'Presets');
      await fsp.mkdir(presets, { recursive: true });
      await fsp.writeFile(path.join(presets, 'telmenty.set'),
        `\ufeff${Object.entries(values).map(([k, v]) => `${oneLine(k, 'Input')}=${oneLine(v, k)}`).join('\r\n')}\r\n`, 'utf16le');
    }
    try {
      // ถ้าบัญชีได้รับสิทธิ์เทรดเงินจริงแล้ว (เช่น Admin) ไม่ต้องเปิด MT5 สองรอบ ลดเวลาค้างหน้า STARTING (29 ธ.ค. 2026) [RULE-17]
      if (!job.allowReal) {
        await launch(pid, buildStartIni({ cred }));
        await wait(3000);
        const account = await connected(pid, cred, 120);
        if (!account) throw new Error('เข้าบัญชี MT5 ไม่ได้ ตรวจเลขบัญชี รหัสผ่าน และชื่อ Server');
        if (account.tradeMode !== 0) throw new Error('บัญชีเงินจริง แต่ยังไม่ได้รับสิทธิ์ ใช้บัญชีเดโมหรือติดต่อแอดมิน');
        await killProfile(pid);
        await fsp.rm(path.join(rootOf(pid), 'MQL5', 'Profiles', 'charts'), { recursive: true, force: true });
      }
      await fsp.rm(path.join(rootOf(pid), 'logs'), { recursive: true, force: true });
      // โหมด Standby (PAUSE): เปิด MT5 เชื่อมต่อบัญชีแบบยังไม่โหลด EA เพื่อดูพอร์ต/กราฟ/ปรับแต่งก่อนกดเริ่มรัน (29 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
      if (job.desired === 'PAUSE') {
        await launch(pid, buildStartIni({ cred, symbol, timeframe, trading: false }));
        await wait(3000);
        if (!(await connected(pid, cred, 120))) throw new Error('เปิด MT5 (Standby) แล้วแต่เชื่อมต่อบัญชีไม่ได้');
        return;
      }
      // ส่ง ExpertParameters เฉพาะเมื่อมีค่า Input ที่ตั้งไว้ ถ้าว่างให้ MT5 ใช้ค่า Default ในไฟล์ .ex5 โดยตรง (26 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
      await launch(pid, buildStartIni({ cred, expert: 'telmenty\\ea', preset: hasPresetValues ? 'telmenty.set' : '', symbol, timeframe, trading: true }));
      // รอให้ terminal64.exe เปิด IPC ก่อนเรียก mt5Bridge เพื่อลดโอกาส Python initialize() ค้างจนโดน TIMEOUT_KILL (29 ธ.ค. 2026) [RULE-17]
      await wait(3000);
      if (!(await connected(pid, cred, 120))) throw new Error('เปิด MT5 พร้อม EA แล้วแต่เชื่อมต่อบัญชีไม่ได้');
      const escapedSym = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const loadedRe = new RegExp(`expert\\s+(?:telmenty\\\\)?ea\\s*\\(${escapedSym},${timeframe}\\)\\s+loaded successfully`, 'i');
      if (!(await waitFor(() => journalHas(pid, loadedRe), 60))) {
        throw new Error(`โหลด EA บน ${symbol} ${timeframe} ไม่ได้ ตรวจชื่อคู่เงินของโบรกเกอร์`);
      }
    } catch (err) {
      await killProfile(pid).catch(() => {});
      throw err;
    } finally {
      await removeIni(pid);
    }
  }

  /** หยุด EA: ปิด MT5 ของคนนั้น ถ้าสั่งปิดทุกไม้จะเปิดใหม่แบบไม่มี EA เพื่อปิดไม้ให้หมดก่อน แล้วลบโฟลเดอร์ (มีบัญชีค้างอยู่) */
  async function stopSession(id, job, closeAll) {
    const pid = profileId(id);
    await killProfile(pid);
    if (closeAll) {
      const cred = credOf(job);
      await fsp.rm(path.join(rootOf(pid), 'MQL5', 'Profiles', 'charts'), { recursive: true, force: true });
      try {
        await launch(pid, buildStartIni({ cred, trading: true }));
        await wait(3000);
        const snap = await connected(pid, cred, 90);
        if (!snap) throw new Error('เชื่อมต่อบัญชีเพื่อปิดไม้ไม่ได้');
        for (const o of snap.pendingOrders || []) await bridge.cancel(o.ticket, authOf(pid));
        for (const p of snap.positions || []) await bridge.close(p.ticket, authOf(pid));
        const after = await bridge.snapshot(authOf(pid));
        if (!after?.ok || after.positions?.length || after.pendingOrders?.length) throw new Error('ยังปิดไม้ไม่หมด (ตลาดอาจปิด) จะลองใหม่');
      } finally {
        await removeIni(pid);
        await killProfile(pid);
      }
    }
    await fsp.rm(path.dirname(rootOf(pid)), { recursive: true, force: true }).catch((err) => logError('eaTrader:cleanup', err));
  }

  /** อ่าน Log ล่าสุดจากทั้ง MQL5/Logs (Experts) และ logs/ (MT5 Journal) เพื่อเก็บกระบวนการคิดและพฤติกรรมการเทรดของ EA ส่งขึ้นตาราง agent_ea_thought_logs (29 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17][RULE-25] */
  async function readEaLogs(pid) {
    const dirs = [
      { dir: path.join(rootOf(pid), 'MQL5', 'Logs'), tag: 'EA' },
      { dir: path.join(rootOf(pid), 'logs'), tag: 'MT5' }
    ];
    const lines = [];
    for (const { dir, tag } of dirs) {
      const names = (await fsp.readdir(dir).catch(() => [])).filter((n) => n.endsWith('.log')).sort().reverse().slice(0, 1);
      if (!names.length) continue;
      const text = decodeMt5Text(await fsp.readFile(path.join(dir, names[0])).catch(() => Buffer.alloc(0)));
      const recent = text.split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !/mcp\s+bind error|ping|authorized on|network scanning/i.test(l))
        .slice(-20)
        .map((l) => `[${tag}] ${l}`);
      lines.push(...recent);
    }
    return lines.slice(-30);
  }

  // เก็บสถานะ Incremental History Sync ต่อ Session เพื่อไม่ดึงประวัติ 365 วันซ้ำทุก 5 วินาที (Optimize CPU/RAM/Network — 29 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17][RULE-25]
  const historySyncState = new Map();

  async function snapshotOf(id, job) {
    const pid = profileId(id);
    const cred = credOf(job);
    const snap = await bridge.snapshot(authOf(pid));
    if (!snap?.ok) throw new Error(snap?.error || 'อ่านข้อมูลบัญชีไม่ได้');
    if (String(snap.login) !== cred.login) throw new Error('MT5 อยู่คนละบัญชีกับที่สั่ง');
    if (snap.tradeMode !== 0 && !job.allowReal) throw new Error('REAL_NOT_ALLOWED');
    const symbol = job.config.symbol;
    const bars = await bridge.candles(symbol, job.config.timeframe, 100, authOf(pid)).catch(() => null);
    const eaLogs = await readEaLogs(pid).catch(() => []);

    // ประวัติเก็บเฉพาะไม้ที่ EA เปิดหลังเริ่มรัน ไม่เอาประวัติเก่าหรือไม้เปิดมือมานับเป็นผลของ EA (29 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ)
    // ดึงเมื่อครบ 60 วินาทีหรือจำนวนไม้เปิดลดลง ส่งขึ้นตาราง agent_ea_trade_history ทีละ 100 ไม้/รอบ [RULE-17][RULE-25]
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const openCount = (snap.positions || []).length;
    let hState = historySyncState.get(id);
    if (!hState) {
      hState = { lastFetchMs: 0, lastOpenCount: openCount, sentTickets: new Set(), queue: [] };
      historySyncState.set(id, hState);
    }
    const positionClosed = openCount < hState.lastOpenCount;
    hState.lastOpenCount = openCount;
    const needFetch = Boolean(job.startedSec) && typeof bridge.historyPositions === 'function' && (
      hState.lastFetchMs === 0 || positionClosed || (nowMs - hState.lastFetchMs >= 60_000)
    );
    if (needFetch) {
      // เผื่อ 1 วันสำหรับเขตเวลา Server แล้วกรองด้วยเวลาเปิดจริงอีกชั้น
      const histRes = await bridge.historyPositions(job.startedSec - 86400, nowSec + 86400, { ...authOf(pid), offsetSymbol: symbol }).catch(() => null);
      hState.lastFetchMs = nowMs;
      if (Number.isFinite(histRes?.serverOffsetSec) && job.serverOffsetSec !== histRes.serverOffsetSec) {
        job.serverOffsetSec = histRes.serverOffsetSec;
        save();
      }
      // ยังไม่รู้เขตเวลาของโบรกเกอร์ (ตลาดปิด) รอรอบถัดไป ไม่ส่งเวลาที่ผิด
      if (Array.isArray(histRes?.positions) && Number.isFinite(job.serverOffsetSec)) {
        for (const d of histRes.positions) {
          const tk = String(d.ticket || d.order || d.positionId || '');
          if (!tk || hState.sentTickets.has(tk)) continue;
          if (d.openReason !== DEAL_REASON_EXPERT || Number(d.openTime || 0) - job.serverOffsetSec < job.startedSec - 5) continue;
          hState.sentTickets.add(tk);
          hState.queue.push(d);
        }
      }
    }
    // ส่งทีละ 100 รายการต่อรอบ Sync เพื่อไม่ให้ Payload ใหญ่หรือหน่วง Server
    const batchHistory = hState.queue.length > 0 ? hState.queue.splice(0, 100) : [];

    return {
      login: String(snap.login), server: snap.server, real: snap.tradeMode !== 0, balance: snap.balance, equity: snap.equity, currency: snap.currency,
      positions: (snap.positions || []).slice(0, 50).map((p) => ({
        ticket: p.ticket, market: p.symbol, side: p.side, lot: p.volume, profit: p.profit, entry: p.priceOpen, stopLoss: p.sl, takeProfit: p.tp
      })),
      history: batchHistory.map((d) => ({
        ticket: String(d.ticket || d.order || d.positionId || ''),
        symbol: String(d.symbol || symbol),
        side: String(d.side || d.type || ''),
        lot: Number(d.volume || d.lot || 0),
        entry: Number(d.openPrice || d.entryPrice || d.priceOpen || d.price || 0),
        exit: Number(d.closePrice || d.exitPrice || d.priceClose || d.price || 0),
        sl: Number(d.sl || 0),
        tp: Number(d.tp || 0),
        profit: Number(d.netProfit ?? d.profit ?? 0),
        openedAt: (Number(d.openTime) - job.serverOffsetSec) * 1000,
        closedAt: (Number(d.closeTime) - job.serverOffsetSec) * 1000,
        magic: Number(d.magic || 0),
        verified: true,
        comment: String(d.comment || '')
      })).filter((d) => d.ticket),
      eaLogs,
      charts: { [symbol]: (bars?.candles || []).map((c) => [Math.floor(Date.parse(c.openTime) / 1000), c.open, c.high, c.low, c.close]) }
    };
  }

  /** งานหนักของแต่ละ Session ทำเบื้องหลังทีละงาน ไม่ให้รอบ Sync ค้าง */
  function drive(job) {
    const rt = runtime.get(job.id) || { status: 'STARTING', error: '', snapshot: {}, busy: false };
    runtime.set(job.id, rt);
    const isActive = job.desired === 'RUN' || job.desired === 'PAUSE';
    // หยุดสำเร็จแล้วแต่เว็บยังไม่รับรายงาน ห้ามสั่งหยุด/ปิดไม้ซ้ำ
    if (rt.busy || (rt.status === 'STOPPED' && !isActive)) return;
    const saved = cfg.sessions[job.id];
    const next = { ...saved, ...job, credEnc: job.credEnc || saved?.credEnc || '', running: saved?.running === true, runningRevision: saved?.runningRevision, runningDesired: saved?.runningDesired };
    cfg.sessions[job.id] = next;
    save();
    const work = async () => {
      if (!isActive) {
        await stopSession(job.id, next, job.desired === 'CLOSE_ALL');
        rt.status = 'STOPPED';
        rt.error = '';
        next.running = false;
      } else if (!next.running || next.runningRevision !== job.revision || next.runningDesired !== job.desired) {
        rt.status = 'STARTING';
        // จุดเริ่มนับผลของ EA ตั้งครั้งแรกที่สั่งรันจริง (โหมดพักยังไม่โหลด EA)
        if (job.desired === 'RUN' && !next.startedSec) next.startedSec = Math.floor(Date.now() / 1000);
        await startSession(job.id, next);
        Object.assign(next, { running: true, runningRevision: job.revision, runningDesired: job.desired });
        save();
        // ดึงข้อมูลบัญชีและกราฟทันทีหลังเปิด MT5 สำเร็จ หน้าเว็บจะได้ไม่ค้าง 0.00 (29 ธ.ค. 2026) [RULE-17]
        rt.snapshot = await snapshotOf(job.id, next).catch(() => rt.snapshot);
        rt.status = 'RUNNING';
        rt.error = '';
      } else if (!(await listPids(exeOf(profileId(job.id)))).length) {
        next.running = false; // MT5 ดับ รอบหน้าเปิดใหม่
      } else {
        // Session ที่รันค้างมาจากเวอร์ชันก่อน เริ่มนับตั้งแต่ตอนนี้
        if (job.desired === 'RUN' && !next.startedSec) { next.startedSec = Math.floor(Date.now() / 1000); save(); }
        rt.snapshot = await snapshotOf(job.id, next);
        rt.status = 'RUNNING';
        rt.error = '';
      }
    };
    rt.busy = true;
    rt.done = work().catch(async (err) => {
      rt.error = err.message;
      logError('eaTrader:session', err);
      // ปิดไม้ไม่สำเร็จหรืออ่านข้อมูลพลาดชั่วคราวให้ลองใหม่ ส่วนเปิดไม่ได้หรือใช้บัญชีจริงโดยไม่มีสิทธิ์ให้จบ
      if (isActive && (rt.status === 'STARTING' || err.message === 'REAL_NOT_ALLOWED')) {
        await killProfile(profileId(job.id)).catch(() => {});
        rt.status = 'FAILED';
        next.running = false;
      }
    }).finally(() => { rt.busy = false; });
  }

  function reportSessions() {
    return [...runtime].map(([id, rt]) => ({ id, status: rt.status, error: rt.error, snapshot: rt.snapshot }));
  }

  /**
   * คำนวณพื้นที่ว่างของเครื่อง (RAM + Disk Space + CPU) โดยนับรวมผู้ใช้งานที่กำลังเปิดอยู่ของ EA Telmenty (Hub Trader) ด้วย
   * (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
   */
  function capacity() {
    const peer = getPeerLoad() || { userCount: 0, startingCount: 0 };
    const ownStarting = [...runtime.values()].filter((r) => r.status === 'STARTING').length;
    const count = Object.keys(cfg.sessions).length + Number(peer.userCount || 0);
    return computeCapacity({
      freeBytes: os.freemem(),
      diskFreeBytes: getDiskFreeBytes(dir),
      cpuPct: sampleCpu(),
      startingCount: ownStarting + Number(peer.startingCount || 0),
      userCount: count
    }).left;
  }

  async function tick() {
    if (ticking || !cfg.enabled) return;
    ticking = true;
    try {
      if (!isAdmin()) throw new Error('ต้อง Login ด้วยบัญชี Admin');
      const sentInspections = inspections;
      const res = await fetchSync({
        deviceId: await getDeviceId(), name: cfg.serverName, publicKey: loadKeys().publicKey, accepting: true, capacityLeft: capacity(),
        brokers: listBrokers(), appVersion, inspections: sentInspections, sessions: reportSessions()
      });
      if (!res?.ok) throw new Error(res?.error || 'Sync ไม่สำเร็จ');
      inspections = inspections.filter((x) => !sentInspections.includes(x));
      lastSync = { at: now(), ok: true, error: '' };
      const wanted = new Map((res.sessions || []).map((s) => [s.id, s]));
      for (const job of wanted.values()) drive(job);
      // Session ที่เว็บไม่ส่งมาแล้ว (จบแล้ว) ให้ปิดและลืม
      for (const id of Object.keys(cfg.sessions)) {
        const rt = runtime.get(id);
        if (wanted.has(id) || rt?.busy) continue;
        await stopSession(id, cfg.sessions[id], false);
        delete cfg.sessions[id];
        runtime.delete(id);
        save();
      }
      const next = (res.inspect || []).find((f) => !inspections.some((x) => x.fileId === f.fileId));
      if (next && !inspecting) {
        inspecting = next.fileId;
        inspect(next)
          .then((inputs) => inspections.push({ fileId: next.fileId, ok: true, inputs }))
          .catch((err) => { logError('eaTrader:inspect', err); inspections.push({ fileId: next.fileId, ok: false, error: err.message }); })
          .finally(() => { inspecting = ''; });
      }
    } catch (err) {
      lastSync = { at: now(), ok: false, error: err.message };
      // ส่ง Error การ Sync ของ EA Server เข้า D1 app_error_logs ด้วย (26 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-25]
      logError('eaTrader:sync', err);
    } finally {
      ticking = false;
      onChanged();
    }
  }

  function start() {
    if (!cfg.enabled || timer) return;
    timer = setInterval(() => { tick(); }, 3000);
    timer.unref?.();
    tick();
  }

  async function setEnabled(enabled, { serverName } = {}) {
    if (serverName !== undefined) cfg.serverName = String(serverName).slice(0, 80);
    if (enabled) {
      if (!isAdmin()) return { ok: false, error: 'เปิดได้เฉพาะบัญชี Admin' };
      if (!anySourceExe()) return { ok: false, error: 'ต้องติดตั้ง MT5 ในเครื่องนี้ก่อน' };
      try { loadKeys(); } catch (err) { return { ok: false, error: err.message }; }
      cfg.enabled = true;
      save();
      start();
      return { ok: true };
    }
    cfg.enabled = false;
    if (timer) clearInterval(timer);
    timer = null;
    await Promise.all([...runtime.values()].map((r) => r.done));
    for (const [id, job] of Object.entries(cfg.sessions)) {
      await stopSession(id, job, false).catch((err) => logError('eaTrader:stop', err));
      runtime.set(id, { status: 'STOPPED', error: 'Server ปิดแล้ว ไม้ที่เปิดยังอยู่ในบัญชี', snapshot: {}, busy: false });
    }
    if (runtime.size) {
      await fetchSync({ deviceId: await getDeviceId(), name: cfg.serverName, publicKey: loadKeys().publicKey, accepting: false, capacityLeft: 0,
        brokers: listBrokers(), appVersion, inspections: [], sessions: reportSessions() }).catch(() => {});
    }
    cfg.sessions = {};
    runtime.clear();
    save();
    return { ok: true };
  }

  /** หยุด Timer ของ EA Server ตอนปิดโปรแกรม กัน Process ค้าง (28 ธ.ค. 2026 รอบที่ 3) [RULE-17] */
  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return {
    start, stop, tick, setEnabled, inspect,
    isEnabled: () => cfg.enabled === true,
    /** จำนวน Session ปัจจุบันของ EA Server สำหรับให้ Hub Trader (EA Telmenty) นำไปคำนวณพื้นที่ว่างร่วมกัน */
    getLoad: () => ({
      userCount: Object.keys(cfg.sessions).length,
      startingCount: [...runtime.values()].filter((r) => r.status === 'STARTING').length
    }),
    /** รองานเบื้องหลังให้จบ (ใช้ในเทสต์) */
    idle: () => Promise.all([...runtime.values()].map((r) => r.done)),
    getState: () => ({
      isAdmin: isAdmin(),
      enabled: cfg.enabled === true,
      serverName: cfg.serverName,
      brokers: listBrokers(),
      lastSync,
      inspecting: Boolean(inspecting),
      sessions: reportSessions().map((s) => ({ id: s.id, status: s.status, error: s.error }))
    })
  };
}

module.exports = { createEaTrader, parseTemplateInputs, buildStartIni, decodeMt5Text, pickInspectReason };
