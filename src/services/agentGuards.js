/**
 * ตัวคุมวงจรทำงานของ Agent: กันวนซ้ำ แยกประเภท Error และตรวจผลก่อนบอกว่างานเสร็จ
 * บริบทธุรกิจ: เดิมโมเดลสลับเรียกคำสั่งไปมา (A, B, A, B) ได้ไม่จำกัดจนเปลืองโควตา
 * ลองซ้ำทุก Error แบบเดียวกัน และตอบว่า "เสร็จแล้ว" ทั้งที่ Test ล่าสุดยังพัง
 * (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ)
 */

const EDIT_TOOLS = new Set(['write_file', 'edit_file', 'python_exec', 'scaffold_web']);
// เครื่องมือที่ผลเปลี่ยนได้เองแม้พารามิเตอร์เดิม จึงนับเฉพาะครั้งที่พัง
const STATEFUL_TOOLS = new Set(['web_visit', 'web_action']);
const MAX_SAME_FAILURES = 2;
const MAX_SAME_CALLS = 3;

/**
 * บล็อกคำสั่งเดิมที่พังซ้ำ หรือเรียกซ้ำโดยไม่มีการแก้อะไรเลยระหว่างนั้น (นับใหม่หลังแก้ไฟล์สำเร็จ)
 */
export function evaluateRepetition(toolCall, turnToolLogs = []) {
  const tool = String(toolCall?.tool || '');
  const signature = JSON.stringify(toolCall?.args || {});
  let lastEdit = -1;
  turnToolLogs.forEach((l, i) => { if (l?.ok && EDIT_TOOLS.has(l.tool)) lastEdit = i; });
  const same = turnToolLogs
    .slice(lastEdit + 1)
    .filter((l) => l?.tool === tool && !l.blockedByToolGuard && !l.blockedByPlanGate && JSON.stringify(l.args || {}) === signature);
  const failures = same.filter((l) => !l.ok).length;
  // read_file ซ้ำมี Turn Cache จ่ายให้อยู่แล้ว ไม่ต้องบล็อก
  const tooOften = !STATEFUL_TOOLS.has(tool) && tool !== 'read_file' && same.length >= MAX_SAME_CALLS;
  if (failures < MAX_SAME_FAILURES && !tooOften) return { blocked: false, reason: '' };
  return {
    blocked: true,
    reason: `[TOOL_GUARD: LOOP] เรียก ${tool} แบบเดิมมาแล้ว ${same.length} ครั้ง (พัง ${failures}) โดยไม่มีการแก้ไขระหว่างนั้น ห้ามเรียกซ้ำ ให้เปลี่ยนวิธี หรือสรุปปัญหาให้ผู้ใช้ตามจริง`
  };
}

// โค้ดค้างจริงต้องอยู่ในคอมเมนต์ คำว่า placeholder ของช่องกรอกหรือคลาส CSS ไม่ใช่โค้ดค้าง
// (เดิมจับผิด ทำให้สั่ง AI เขียนใหม่ซ้ำ 4 รอบและหน้าตาเปลี่ยนทุกรอบ 28 ธ.ค. 2026 ผู้ใช้แจ้ง)
const STUB_RE = /(?:(?:^|\s)(?:\/\/|#)|\/\*|<!--)[^\n]*?(?:\b(?:TODO|FIXME)\b|[Cc]oming [Ss]oon|[Pp]laceholder for|[Ii]mplement (?:here|later)|[Rr]est of (?:the )?(?:code|file)|\.\.\.\s*(?:implement|โค้ด))/m;
const normalizePath = (value) => String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();

/** ไฟล์ที่เนื้อหาล่าสุดยังมีโค้ดค้าง (เขียนทับแล้วถือว่าของเก่าหมดไป) */
export function findStubFiles(turnToolLogs = []) {
  const latest = new Map();
  for (const l of turnToolLogs) {
    if (!l?.ok || (l.tool !== 'write_file' && l.tool !== 'edit_file')) continue;
    const file = normalizePath(l.args?.filePath);
    if (l.tool === 'write_file') latest.set(file, String(l.args?.content || ''));
    else latest.set(file, String(latest.get(file) || '').replace(String(l.args?.target || ''), () => '') + '\n' + String(l.args?.replacement || ''));
  }
  return [...latest].filter(([, text]) => STUB_RE.test(text)).map(([file]) => file);
}

/**
 * กันการเขียนทับทั้งไฟล์ซ้ำในงานเดียว ซึ่งทำให้ดีไซน์เปลี่ยนไปมาและงานไม่จบ
 * ไฟล์สไตล์เขียนทั้งไฟล์ได้ครั้งเดียว (โครงจาก scaffold_web นับเป็นครั้งแรก) ไฟล์อื่นได้ 2 ครั้ง
 */
export function evaluateRewrite(toolCall, turnToolLogs = []) {
  const none = { blocked: false, reason: '' };
  if (toolCall?.tool !== 'write_file') return none;
  const file = normalizePath(toolCall.args?.filePath);
  const isStyle = /\.(?:css|scss|less)$/.test(file);
  let writes = turnToolLogs.filter((l) => l?.ok && l.tool === 'write_file' && normalizePath(l.args?.filePath) === file).length;
  if (file === 'src/styles.css' && turnToolLogs.some((l) => l?.ok && l.tool === 'scaffold_web')) writes += 1;
  if (writes < (isStyle ? 1 : 2)) return none;
  return {
    blocked: true,
    reason: `[TOOL_GUARD: REWRITE] ${toolCall.args?.filePath} มีอยู่แล้วในงานนี้ ห้ามเขียนทับทั้งไฟล์ ให้คงดีไซน์และโครงเดิม แล้วแก้เฉพาะจุดด้วย edit_file (อ่านด้วย read_file ก่อนถ้าจำเนื้อหาไม่ได้)`
  };
}

const CONTEXT_RE = /context[_ ]?(?:length|window)|maximum context|too many tokens|request (?:entity )?too large|payload too large|\b413\b/i;

/**
 * แยกประเภท Error จากการเรียกโมเดล เพื่อเลือกว่าจะหยุด ย่อบริบท หรือรอแล้วลองใหม่
 * @returns {{kind: string, retry: boolean, compact: boolean, delayMs: number, hint: string}}
 */
export function classifyModelError(message, attempt = 1) {
  const msg = String(message || '');
  const make = (kind, retry, delayMs, hint, compact = false) => ({ kind, retry, compact, delayMs, hint });
  if (msg === 'ABORTED_BY_USER') return make('aborted', false, 0, '');
  // ต้องตรวจบริบทยาวก่อน เพราะข้อความ "ทุกคีย์ใช้ไม่ได้" อาจมีสาเหตุจริงคือบริบทเกิน
  if (CONTEXT_RE.test(msg)) return make('context_overflow', true, 500, 'บทสนทนายาวเกินที่โมเดลรับได้ ให้เปิดเซสชันใหม่หรือแบ่งงาน', true);
  if (/ทุกคีย์และทุกโมเดลใน Pool/.test(msg)) return make('pool_exhausted', false, 0, 'คีย์ AI ทั้งหมดใช้ไม่ได้ชั่วคราว ให้รอสักครู่หรือเพิ่มคีย์');
  if (/ไม่มี API Key|กรุณาเพิ่ม API Key/.test(msg)) return make('no_key', false, 0, 'ยังไม่มี API Key ที่ใช้ได้ ให้เพิ่มคีย์');
  if (/\b(?:401|403)\b|invalid api key|unauthorized|permission denied/i.test(msg)) return make('auth', true, 500, 'ตรวจสอบ API Key หรือการเข้าสู่ระบบ');
  if (/\b429\b|rate limit|quota|too many requests/i.test(msg)) return make('rate_limit', true, attempt * 4000, 'ติดโควตา ให้รอสักครู่แล้วสั่ง "ทำต่อ"');
  if (/\b5\d\d\b|timeout|timed out|ECONN\w+|ENOTFOUND|EAI_AGAIN|fetch failed|network|overloaded|unavailable/i.test(msg)) {
    return make('network', true, attempt * 1000, 'ตรวจอินเทอร์เน็ตแล้วสั่ง "ทำต่อ"');
  }
  return make('unknown', true, attempt * 1000, 'สั่ง "ทำต่อ" เพื่อลองใหม่');
}

/** คำแนะนำให้โมเดลเมื่อเครื่องมือพังด้วยสาเหตุที่การลองซ้ำไม่ช่วย */
export function toolErrorHint(errorText) {
  const text = String(errorText || '');
  if (/EACCES|EPERM|access is denied|permission denied/i.test(text)) return 'ไม่มีสิทธิ์เข้าถึง ห้ามลองซ้ำแบบเดิม ให้ใช้ path ใน Workspace หรือแจ้งผู้ใช้';
  if (/ETIMEDOUT|timed? ?out/i.test(text)) return 'หมดเวลา ให้แบ่งงานให้เล็กลง หรือรันแบบ background';
  if (/SyntaxError/i.test(text)) return 'โค้ดผิดไวยากรณ์ ให้อ่านบรรทัดที่ระบุใน error แล้วแก้ก่อนรันใหม่';
  return '';
}

const CHECK_CMD_RE = /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:test|build|lint|typecheck)\b|\btsc\b|\bpytest\b|\bnode\s+--(?:test|check)\b|\bvite\s+build\b/i;
const CODE_FILE_RE = /\.(?:[cm]?[jt]sx?|py|php|cs|go|rs|java|sql|vue|svelte)$/i;

/**
 * หลักฐานการตรวจของรอบนี้: คำสั่งตรวจที่ผลล่าสุดยังพัง และมีโค้ดที่แก้หลังการตรวจครั้งสุดท้ายหรือไม่
 */
export function reviewCompletion(turnToolLogs = []) {
  const latest = new Map();
  let lastCodeEdit = -1;
  let lastCheck = -1;
  turnToolLogs.forEach((l, i) => {
    if (!l || l.blockedByToolGuard || l.blockedByPlanGate || l.rejected) return;
    if ((l.tool === 'write_file' || l.tool === 'edit_file') && l.ok && CODE_FILE_RE.test(String(l.args?.filePath || ''))) lastCodeEdit = i;
    const cmd = l.tool === 'run_command' ? String(l.args?.command || '').trim() : '';
    if (!CHECK_CMD_RE.test(cmd)) return;
    lastCheck = i;
    latest.set(cmd.toLowerCase().replace(/\s+run\s+/, ' '), { cmd, ok: Boolean(l.ok) });
  });
  return {
    failed: [...latest.values()].filter((c) => !c.ok).map((c) => c.cmd),
    unverified: lastCodeEdit >= 0 && lastCheck < lastCodeEdit
  };
}
