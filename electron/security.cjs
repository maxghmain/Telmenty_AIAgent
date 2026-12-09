/**
 * ============================================================================
 * โมดูลความปลอดภัยและ Sandbox ของระบบไฟล์ (Workspace Path Jail & Security Helpers)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   เพื่อให้ Telmenty Agent AI ทำงานแบบ Antigravity/Claude ที่อ่าน-ค้นหา-แก้ไขไฟล์
 *   ในโปรเจกต์ของผู้ใช้ได้จริงผ่าน Electron Main Process โดยไม่เปิดช่องโหว่ Path Traversal
 *   หรือให้ Renderer เข้าถึง OS โดยตรง
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-26 | Thanaphon Phetsuwan | สร้างโมดูลตรวจสอบ Path Jail, Normalize และขนาดไฟล์ (<= 5MB)
 */

const path = require('node:path');
const crypto = require('node:crypto');
const fsSync = require('node:fs');

/** ขนาดไฟล์สูงสุดที่อนุญาตให้อ่าน/เขียน/นำเข้า (5 MB ตาม RULE-3) */
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;

/** รายชื่อไฟล์/โฟลเดอร์อ่อนไหวที่ห้าม Agent เข้าถึงโดยตรงเพื่อป้องกันความลับรั่วไหล */
const BLOCKED_SEGMENTS = new Set(['.git', 'node_modules', '.env', '.env.local', 'id_rsa', 'id_ed25519']);

/**
 * แปลงค่าที่อาจเป็น String หรือ Array ให้เป็น Array ของข้อความที่สะอาดเสมอ
 * ป้องกัน TypeError เมื่อโหลด Preset เก่าหรือข้อมูลจากผู้ใช้
 * @param {unknown} value
 * @returns {string[]}
 */
function toSafeArray(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : String(item ?? '').trim()))
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * แปลง Array หรือ String ให้เป็นข้อความหลายบรรทัด (\n)
 * @param {unknown} value
 * @returns {string}
 */
function toLines(value) {
  return toSafeArray(value).join('\n');
}

/**
 * ตรวจสอบและแปลง Path ให้อยู่ภายใต้ Workspace Root เท่านั้น (Path Jail)
 * กัน Agent หรือ Payload แปลกปลอมหลุดออกไปอ่านไฟล์ระบบ เช่น C:\Windows หรือ ..\..\
 * @param {string} workspaceRoot โฟลเดอร์โปรเจกต์ที่ผู้ใช้อนุญาต
 * @param {string} targetPath Path เป้าหมาย (Relative หรือ Absolute)
 * @returns {string} Absolute path ที่ปลอดภัย
 */
function resolveSafeWorkspacePath(workspaceRoot, targetPath = '.') {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') {
    throw new Error('ยังไม่ได้เลือก Workspace Root ที่ได้รับอนุญาต');
  }
  const normalizedRoot = path.resolve(workspaceRoot);
  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(normalizedRoot, targetPath);

  const relative = path.relative(normalizedRoot, candidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`ไม่อนุญาตให้เข้าถึงไฟล์นอก Workspace: ${targetPath}`);
  }

  // ตรวจสอบ Segment ต้องห้าม (เช่น .env หรือไฟล์ private key)
  const segments = relative.split(path.sep).filter(Boolean);
  for (const seg of segments) {
    if (BLOCKED_SEGMENTS.has(seg.toLowerCase()) || seg.toLowerCase().startsWith('.env.')) {
      throw new Error(`ไม่อนุญาตให้ Agent เข้าถึงไฟล์/โฟลเดอร์ที่ถูกจำกัดสิทธิ์: ${seg}`);
    }
  }

  return candidate;
}

/**
 * สร้างชื่อไฟล์ปลอดภัยด้วย UUIDv4 ตาม RULE-3
 * @param {string} ext นามสกุลไฟล์ เช่น '.json' หรือ '.md'
 * @returns {string}
 */
function generateSafeFileName(ext = '.json') {
  const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
  return `${crypto.randomUUID()}${cleanExt}`;
}

/**
 * รีเซ็ตสถานะ Key และ Model Cooldown ที่หมดอายุแล้วให้กลับเป็น active อัตโนมัติ (27 พ.ย. ผู้ใช้สั่ง)
 * ป้องกันคีย์ค้างสถานะ cooldown ถาวรจนผู้ใช้ต้องมากด Reset เอง
 * @param {Array<object>} entries รายการคีย์ใน Vault
 * @param {number} [now] เวลาปัจจุบัน (ms)
 * @returns {boolean} true หากมีการอัปเดตสถานะอย่างน้อย 1 รายการ
 */
function isKeyPoolEligible(entry, now = Date.now()) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.enabled === false || entry.status === 'disabled') return false;
  if (entry.status === 'invalid') return false;
  if (entry.cooldownUntil && Number(entry.cooldownUntil) > now) return false;
  return true;
}

function reconcileExpiredCooldowns(entries = [], now = Date.now()) {
  if (!Array.isArray(entries)) return false;
  let changed = false;
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    if (e.enabled !== false && e.status !== 'disabled' && e.status !== 'invalid' && (e.status === 'cooldown' || e.cooldownUntil)) {
      if (!e.cooldownUntil || Number(e.cooldownUntil) <= now) {
        e.status = 'active';
        e.cooldownUntil = null;
        if (e.lastError) e.lastError = '';
        changed = true;
      }
    }
    if (e.modelCooldowns && typeof e.modelCooldowns === 'object') {
      for (const [modelName, until] of Object.entries(e.modelCooldowns)) {
        if (!until || Number(until) <= now) {
          delete e.modelCooldowns[modelName];
          changed = true;
        }
      }
    }
  }
  return changed;
}

/**
 * ตรวจจับคำสั่งระยะยาว (Dev Server / Watcher) เพื่อรันเป็น Background Service แทนการตัด Timeout 15s (27 พ.ย. ผู้ใช้สั่ง)
 * @param {string} command
 * @param {boolean} [explicitBackground]
 * @returns {boolean}
 */
function isLongRunningCommand(command = '', explicitBackground = false) {
  if (explicitBackground === true) return true;
  const cmd = String(command || '').trim();
  if (!cmd) return false;
  // ห้ามจับคำสั่ง build/install/grep/ps/--version/--help เป็น background service (28 พ.ย. แก้จาก Error Log)
  if (/\b(ps\s+aux|grep|rm\s+-rf|npm\s+(?:install|i|ci)|vite\s+(?:build|preview)|npm\s+run\s+build)\b/i.test(cmd) || /(?:--version|--help|\s-v\b|\s-h\b)/i.test(cmd)) {
    return false;
  }
  return /(?:^|[;&|]\s*)(?:npm\s+run\s+(?:dev|start|serve|watch)|pnpm\s+(?:run\s+)?(?:dev|start|serve)|yarn\s+(?:dev|start|serve)|(?:npx\s+)?vite(?:\s+(?!build\b|preview\b)|$)|(?:npx\s+)?remix\s+(?:dev|vite:dev)\b|(?:npx\s+)?(?:next|nuxt|astro)\s+dev\b|nest\s+start\b|nodemon\b|uvicorn\b|flask\s+run\b|python\s+-m\s+http\.server\b|electron\s+\.)/i.test(cmd);
}

/**
 * บันทึก Error Log ลงในโฟลเดอร์ ~/.telmenty/logs/YYYY-MM-DD_error.log แบบ Sync (27 พ.ย. ผู้ใช้สั่ง)
 * เพื่อให้บันทึกทันท่วงทีแม้เกิด Crash หรือ Uncaught Exception ใน Main Process
 * @param {string} logsDir พาธโฟลเดอร์ logs ภายใต้ .telmenty
 * @param {string} source แหล่งที่มา เช่น main:uncaughtException, service:spawnError, renderer:error
 * @param {unknown} errOrMsg Error object หรือข้อความ
 * @param {object} [meta] ข้อมูลประกอบเพิ่มเติม
 * @returns {string} พาธไฟล์ Log ที่บันทึก
 */
function appendErrorLog(logsDir, source, errOrMsg, meta = {}, level = 'ERROR') {
  fsSync.mkdirSync(logsDir, { recursive: true });
  const now = new Date();
  const dateTag = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const logFile = path.join(logsDir, `${dateTag}_error.log`);
  const lvl = String(level || 'ERROR').toUpperCase() === 'WARN' ? 'WARN' : 'ERROR';
  const message = errOrMsg instanceof Error ? errOrMsg.message : String(errOrMsg ?? 'Unknown error');
  const stack = errOrMsg instanceof Error && errOrMsg.stack ? errOrMsg.stack : '';
  const metaLine = meta && Object.keys(meta).length > 0 ? `\n  meta: ${JSON.stringify(meta)}` : '';
  const stackLine = stack ? `\n  stack: ${stack}` : '';
  const entry = `[${now.toISOString()}] [${lvl}] [${source}] ${message}${metaLine}${stackLine}\n---\n`;
  fsSync.appendFileSync(logFile, entry, 'utf8');
  return logFile;
}

/**
 * บันทึก Deep Diagnostic Trace Log รายวันลง ~/.telmenty/logs/YYYY-MM-DD_trace.log
 * เพื่อเก็บหลักฐาน Lifecycle ของ App, Service, Command และ Signal ก่อนโปรแกรมปิดตัว (28 พ.ย. ผู้ใช้สั่ง)
 */
function appendTraceLog(logsDir, event, detail = {}) {
  if (!logsDir) return '';
  fsSync.mkdirSync(logsDir, { recursive: true });
  const now = new Date();
  const dateTag = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const traceFile = path.join(logsDir, `${dateTag}_trace.log`);
  const payload = detail && typeof detail === 'object' ? JSON.stringify(detail) : String(detail ?? '');
  fsSync.appendFileSync(traceFile, `[${now.toISOString()}] [${event}] ${payload}\n`, 'utf8');
  return traceFile;
}

/**
 * ข้อห้ามเด็ดขาดของโปรแกรม: ห้ามใช้ taskkill /IM หรือฆ่าโปรเซสแบบเหมารวม (node.exe / electron.exe)
 * ต้องค้นหา PID เฉพาะเจาะจง (เช่น netstat -ano | findstr :PORT) แล้วใช้ /PID <id> เท่านั้น (28 พ.ย. ผู้ใช้สั่ง)
 * @param {string} command
 * @param {number[]} [protectedPids]
 * @returns {{ allowed: boolean, reason?: string }}
 */
function validateProcessKillCommand(command, protectedPids = []) {
  const cmd = String(command || '').trim();
  if (!cmd) return { allowed: true };

  if (/\b(?:killall|pkill)\b/i.test(cmd) || /\bStop-Process\b(?![^;|&]*-Id\s+\d+)/i.test(cmd)) {
    return {
      allowed: false,
      reason: 'BLOCKED_BLANKET_KILL: ห้ามปิดโปรเซสแบบเหมารวมด้วยชื่อ (Stop-Process -Name / killall / pkill) — กรุณาหา PID เฉพาะเจาะจงก่อนแล้วระบุ /PID หรือ -Id'
    };
  }

  if (/\btaskkill\b/i.test(cmd)) {
    if (/\/IM\b/i.test(cmd) || !/\/PID\s+\d+/i.test(cmd)) {
      return {
        allowed: false,
        reason: 'BLOCKED_TASKKILL_BY_NAME: ข้อห้ามเด็ดขาดของโปรแกรม — ห้ามใช้ taskkill /IM แบบเหมารวม (อาจฆ่า Telmenty/Electron เอง) กรุณาหา PID เฉพาะเจาะจงก่อน (เช่น netstat -ano | findstr :5173) แล้วใช้ taskkill /PID <pid> /T /F เท่านั้น'
      };
    }
    const pidMatches = Array.from(cmd.matchAll(/\/PID\s+(\d+)/gi)).map((m) => Number(m[1]));
    const protectedSet = new Set((protectedPids || []).map((n) => Number(n)).filter((n) => n > 0));
    const hitSelf = pidMatches.find((pid) => protectedSet.has(pid));
    if (hitSelf) {
      return {
        allowed: false,
        reason: `BLOCKED_SELF_PID_KILL: ห้ามปิด PID ${hitSelf} ซึ่งเป็นโปรเซสของ Telmenty Agent AI เอง`
      };
    }
  }

  return { allowed: true };
}

/**
 * รายชื่อผู้ให้บริการระดับองค์กร/EU GDPR ที่น่าเชื่อถือสูงสำหรับงานข้อมูล Sheet / Database / ลูกค้า (28 พ.ย. ผู้ใช้สั่ง)
 */
const TRUSTED_DATA_PROVIDERS = new Set([
  'gemini',
  'groq',
  'mistral',
  'cohere',
  'ovhcloud',
  'nvidia',
  'ollamacloud'
]);

/**
 * ตัดสินใจระดับความน่าเชื่อถือของ Pool ตามโหมดที่ผู้ใช้เลือกและเนื้อหาคำสั่ง
 * - งาน Sheet / Excel / Database / ข้อมูลลูกค้า -> 'trusted_only' (เฉพาะค่ายที่น่าไว้ใจ)
 * - งาน Coding / Image Gen / ทั่วไป -> 'all_providers' (ใช้ได้ทุกค่ายทุกโมเดล)
 * @param {string} trustMode 'auto' | 'trusted_only' | 'all_providers'
 * @param {string} userText
 * @returns {'trusted_only'|'all_providers'}
 */
function resolveEffectiveTrustTier(trustMode = 'auto', userText = '') {
  if (trustMode === 'trusted_only') return 'trusted_only';
  if (trustMode === 'all_providers') return 'all_providers';
  const txt = String(userText || '');
  const isSensitiveData = /(?:\.xlsx\b|\.csv\b|google\s*sheet|spreadsheet|excel|database|\bdb\b|\bsql\b|postgres|mysql|sqlite|prisma|drizzle|ลูกค้า|ข้อมูลส่วนตัว|บัตรประชาชน|เบอร์โทร|ยอดเงิน|บัญชี|pii|customer\s*data)/i.test(txt);
  return isSensitiveData ? 'trusted_only' : 'all_providers';
}

/**
 * แทนที่ข้อความแบบยืดหยุ่น 3 ระดับ (Exact -> CRLF/LF -> Indentation-Tolerant Unique Block)
 * ลด Error เวลาโมเดลฟรีพิมพ์ย่อหน้าหรือ \r\n ต่างจากไฟล์จริงเล็กน้อย (27 พ.ย. ผู้ใช้สั่ง)
 * @param {string} oldText
 * @param {string} targetStr
 * @param {string} replaceStr
 * @returns {{ ok: boolean, newText?: string, reason?: string }}
 */
function applyFlexiblePatch(oldText, targetStr, replaceStr) {
  const src = String(oldText ?? '');
  const target = String(targetStr ?? '');
  const repl = String(replaceStr ?? '');
  if (!target) return { ok: false, reason: 'EMPTY_TARGET' };

  if (src.includes(target)) {
    return { ok: true, newText: src.split(target).join(repl) };
  }

  const usesCrlf = src.includes('\r\n');
  const normSrc = src.replace(/\r\n/g, '\n');
  const normTarget = target.replace(/\r\n/g, '\n');
  const normRepl = repl.replace(/\r\n/g, '\n');

  if (normSrc.includes(normTarget)) {
    const patched = normSrc.split(normTarget).join(normRepl);
    return { ok: true, newText: usesCrlf ? patched.replace(/\n/g, '\r\n') : patched };
  }

  // ระดับ 3: เทียบทีละบรรทัดแบบ trim ช่องว่างหัว-ท้าย (ยอมรับเฉพาะเมื่อเจอจุดเดียวในไฟล์เท่านั้น)
  const srcLines = normSrc.split('\n');
  const tgtLines = normTarget.split('\n');
  while (tgtLines.length > 1 && tgtLines[tgtLines.length - 1].trim() === '') tgtLines.pop();
  if (tgtLines.length === 0) return { ok: false, reason: 'NOT_FOUND' };

  const matchIndices = [];
  for (let i = 0; i <= srcLines.length - tgtLines.length; i++) {
    let allMatch = true;
    for (let k = 0; k < tgtLines.length; k++) {
      if (srcLines[i + k].trim() !== tgtLines[k].trim()) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) matchIndices.push(i);
  }

  if (matchIndices.length === 1) {
    const idx = matchIndices[0];
    const nextLines = [
      ...srcLines.slice(0, idx),
      ...normRepl.split('\n'),
      ...srcLines.slice(idx + tgtLines.length)
    ];
    const joined = nextLines.join('\n');
    return { ok: true, newText: usesCrlf ? joined.replace(/\n/g, '\r\n') : joined };
  }

  return { ok: false, reason: matchIndices.length > 1 ? 'AMBIGUOUS' : 'NOT_FOUND' };
}

/**
 * Content Security Policy (CSP) สำหรับ Electron Renderer (RULE-5 & RULE-9)
 * ไม่อนุญาต CDN ภายนอก อนุญาตเฉพาะ script/style ภายในเครื่องเท่านั้น
 */
const STRICT_CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'"
].join('; ');

module.exports = {
  MAX_FILE_SIZE_BYTES,
  BLOCKED_SEGMENTS,
  toSafeArray,
  toLines,
  resolveSafeWorkspacePath,
  generateSafeFileName,
  isKeyPoolEligible,
  reconcileExpiredCooldowns,
  isLongRunningCommand,
  appendErrorLog,
  appendTraceLog,
  validateProcessKillCommand,
  TRUSTED_DATA_PROVIDERS,
  resolveEffectiveTrustTier,
  applyFlexiblePatch,
  STRICT_CSP_HEADER
};
