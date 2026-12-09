/**
 * ============================================================================
 * บริการ Normalize ข้อมูลและประกอบ Master Prompt (src/services/normalize.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   ป้องกันข้อผิดพลาด TypeError จากข้อมูล Path หรือ Rules ที่อาจเข้ามาเป็น String หรือ Array
 *   และสร้าง Master Prompt แบบเรียลไทม์พร้อมการนับจำนวนคำ (Word Count)
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-26 | Thanaphon Phetsuwan | สร้าง Normalize Helpers และ Live Master Prompt Builder
 */

export function toSafeArray(value) {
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

export function toLines(value) {
  return toSafeArray(value).join('\n');
}

export function countWords(text) {
  const clean = String(text || '').trim();
  if (!clean) return 0;
  return clean.split(/\s+/).length;
}

export function buildMasterPrompt(state = {}) {
  const role = String(state.role || '').trim();
  const objective = String(state.objective || '').trim();
  const context = String(state.context || '').trim();
  const workspaceRoot = String(state.workspaceRoot || '').trim();
  const paths = toSafeArray(state.referencePaths);
  const rules = toSafeArray(state.rules);
  const anchor = String(state.attentionAnchor || '').trim();

  const sections = [];
  if (role) sections.push(`# ROLE & PERSONA\n${role}`);
  if (objective) sections.push(`# OBJECTIVE\n${objective}`);
  if (context) sections.push(`# CONTEXT & ARCHITECTURE\n${context}`);
  if (workspaceRoot || paths.length > 0) {
    const pathLines = [];
    if (workspaceRoot) pathLines.push(`- Workspace Root: \`${workspaceRoot}\``);
    paths.forEach((p, idx) => pathLines.push(`- Reference Path #${idx + 1}: \`${p}\``));
    sections.push(`# TARGET PATHS & FILES\n${pathLines.join('\n')}`);
  }
  if (rules.length > 0) {
    sections.push(`# STRICT RULES & CONSTRAINTS\n${rules.map((r, i) => `${i + 1}. ${r}`).join('\n')}`);
  }
  if (anchor) {
    sections.push(`# ATTENTION ANCHOR (MANDATORY CHECK)\n> ${anchor}`);
  }

  return sections.join('\n\n');
}
