/**
 * ============================================================================
 * สเปกของโปรเจกต์ (src/services/projectSpec.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   ผู้ใช้วางเอกสารคำสั่งไว้ในโฟลเดอร์งานแล้วสั่ง "ทำตาม" เดิมโปรแกรมตัดสินใจจากข้อความในแชตอย่างเดียว
 *   จึงเขียนโค้ดทันทีทั้งที่เอกสารสั่งให้เสนอแผนก่อน และใช้เครื่องมือผิดจากที่กำหนด
 * ประวัติ: 28 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง
 */

const MAX_SPEC_CHARS = 24000;
const SPEC_NAME_RE = /directive|spec|requirement|prompt|brief|คำสั่ง|สเปก|ข้อกำหนด/i;
const SPEC_REFERENCE_RE = /\.md\b|สเปก|เอกสารคำสั่ง|ตามคำสั่ง|ตามเอกสาร|ตามไฟล์|ข้อกำหนด/i;
const APPROVAL_GATE_RE = /ห้าม(?:เริ่ม)?เขียนโค้ด[^\n]{0,80}จนกว่า|Freeze on Doubt|(?:do not|don't) (?:start )?writ\w* (?:any )?code (?:until|before)|wait for (?:my )?approval|รอ(?:การ)?อนุมัติ/i;
const APPROVAL_REPLY_RE = /^(?:(?:อนุมัติ|ตกลง|ดำเนินการต่อ|ดำเนินการตามแผน|ทำตามแผน|แก้ตามแผน|ทำเลย|เริ่มเลย)|(?:proceed|approved?|ok|go|execute\s*plan)\b)/i;
const STACK = [
  { name: 'React Router', re: /React Router/i, dep: '"react-router' },
  { name: 'Tailwind CSS', re: /Tailwind/i, dep: '"tailwindcss"' },
  { name: 'Drizzle ORM', re: /Drizzle/i, dep: '"drizzle-orm"' }
];

/** คำตอบอนุมัติแผน (เดิมใช้ \b หลังคำไทยซึ่งจับไม่ได้ ทำให้พิมพ์ "อนุมัติ" แล้วยังวนแก้แผน) */
export function isPlanApproval(text) {
  return APPROVAL_REPLY_RE.test(String(text || '').trim());
}

export function specRequiresApproval(content) {
  return APPROVAL_GATE_RE.test(String(content || ''));
}

/** ข้อความในแชตชี้ไปที่เอกสารหรือโฟลเดอร์งานหรือไม่ */
export function referencesSpec(text, workspaceRoot) {
  const normalize = (v) => String(v || '').replace(/\\/g, '/').toLowerCase();
  const root = normalize(workspaceRoot).replace(/\/+$/, '');
  return SPEC_REFERENCE_RE.test(String(text || '')) || Boolean(root && normalize(text).includes(root));
}

/** เลือกเอกสารสเปกจากไฟล์ .md ชั้นบนสุด: ที่ถูกเอ่ยชื่อก่อน แล้วจึงชื่อที่สื่อว่าเป็นคำสั่ง */
export function pickSpecFiles(items = [], text = '') {
  const docs = items
    .filter((it) => it?.type !== 'dir')
    .map((it) => String(it.path || '').replace(/\\/g, '/'))
    .filter((p) => /\.md$/i.test(p) && !p.includes('/'));
  const lower = String(text || '').toLowerCase();
  const named = docs.filter((p) => lower.includes(p.toLowerCase()));
  return (named.length ? named : docs.filter((p) => SPEC_NAME_RE.test(p))).slice(0, 3);
}

/** อ่านสเปกเต็มไฟล์ คืน null เมื่อแชตไม่ได้อ้างถึงหรือไม่มีเอกสาร */
export async function loadProjectSpec(api, workspaceRoot, chatTexts = []) {
  const text = chatTexts.join('\n');
  if (!workspaceRoot || !api?.listWorkspaceFiles || !api?.readWorkspaceFile || !referencesSpec(text, workspaceRoot)) return null;
  try {
    const items = await api.listWorkspaceFiles({ workspaceRoot, subPath: '.', maxDepth: 1 });
    const files = pickSpecFiles(Array.isArray(items) ? items : [], text);
    const parts = [];
    for (const filePath of files) {
      const res = await api.readWorkspaceFile({ workspaceRoot, filePath });
      if (res?.content) parts.push(`### ${filePath}\n${res.content}`);
    }
    if (!parts.length) return null;
    const full = parts.join('\n\n');
    return { files, content: full.slice(0, MAX_SPEC_CHARS), truncated: full.length > MAX_SPEC_CHARS };
  } catch {
    return null;
  }
}

export function buildSpecBlock(spec) {
  const note = spec.truncated ? '\n(เอกสารยาวเกิน ให้ read_file อ่านส่วนที่เหลือให้ครบก่อนลงมือ)' : '';
  return `[PROJECT_SPEC — เอกสารที่ผู้ใช้สั่งให้ทำตาม: ${spec.files.join(', ')}]
ต้องใช้เทคโนโลยี สถาปัตยกรรม และกฎตามเอกสารนี้ ทำทีละขั้นตามแผน ก่อนสรุปว่าเสร็จให้ตรวจเทียบทีละข้อ และบอกตามจริงว่าข้อใดยังไม่ได้ทำ${note}
${spec.content}`;
}

/** เทคโนโลยีที่สเปกกำหนดแต่ยังไม่อยู่ใน package.json */
export function missingStack(specContent, packageJsonText) {
  return STACK
    .filter((s) => s.re.test(String(specContent || '')) && !String(packageJsonText || '').includes(s.dep))
    .map((s) => s.name);
}
