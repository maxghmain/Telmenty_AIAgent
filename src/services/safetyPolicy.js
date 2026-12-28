/**
 * ============================================================================
 * นโยบายความปลอดภัยและควบคุมสิทธิ์ Tool Call แบบละเอียด (src/services/safetyPolicy.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   การเปิด Auto Mode ไม่ควรปล่อยผ่านคำสั่งทำลายล้าง (ลบไฟล์ถาวร, git reset --hard,
 *   DROP/TRUNCATE ตาราง, หรือ SQL String Concatenation ตาม RULE-1) โมดูลนี้ทำหน้าที่
 *   จำแนกความเสี่ยงเป็น SAFE / MODERATE / CRITICAL และบังคับ Forced Approval Gate
 *   สำหรับคำสั่งระดับ CRITICAL เสมอ (30 พ.ย. ผู้ใช้สั่ง)
 */

const SAFE_TOOLS = new Set([
  'list_files',
  'read_file',
  'search_text',
  'web_search',
  'web_read',
  'web_visit',
  'search_sessions'
]);

const DESTRUCTIVE_CMD_RE = /\b(?:rm\s+-rf|remove-item\b[^\n]*(?:-recurse|-force)|del\s+\/[sfq]|rmdir\s+\/s|format\s+[a-z]:|diskpart|git\s+reset\s+--hard|git\s+clean\s+-fd|git\s+push\s+--force|taskkill\b|stop-process\b)/i;
const DESTRUCTIVE_SQL_RE = /\b(?:drop\s+(?:table|database|schema)|truncate\s+table)\b|\bdelete\s+from\s+[a-z0-9_."`\[\]]+\s*(?:;|$)/i;
const SQL_CONCAT_RE = /(?:["'`]\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^"'`\n]*["'`]\s*\+|\$\{[^}]+\}[^"'`\n]*(?:FROM|WHERE|INTO|VALUES)|f["']\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^"'\n]*\{[^}]+\})/i;
const PYTHON_DESTRUCTIVE_RE = /\b(?:shutil\.rmtree|os\.remove|os\.unlink|subprocess\.(?:run|Popen)\s*\([^)]*(?:rm|del|taskkill|format))/i;

/**
 * ประเมินระดับความเสี่ยงและสิทธิ์การรัน Tool Call ก่อนส่งให้ Main Process
 * @param {object} toolCall
 * @returns {{ riskLevel: 'SAFE'|'MODERATE'|'CRITICAL', forceApproval: boolean, warnings: string[], sqlViolation: boolean }}
 */
export function evaluateToolSafetyPolicy(toolCall = {}) {
  const tool = String(toolCall?.tool || '');
  const args = toolCall?.args && typeof toolCall.args === 'object' ? toolCall.args : {};
  const warnings = [];
  let sqlViolation = false;

  if (SAFE_TOOLS.has(tool)) {
    return { riskLevel: 'SAFE', forceApproval: false, warnings, sqlViolation };
  }

  // ความจำถาวรมีผลกับทุกเซสชันถัดไป ต้องให้ผู้ใช้อนุมัติเสมอแม้เปิด Auto กันข้อความจากเว็บแอบฝังคำสั่ง (28 ธ.ค. 2026)
  if (tool === 'remember' || tool === 'forget') {
    return { riskLevel: 'MODERATE', forceApproval: true, warnings: ['แก้ไขความจำถาวรของ Agent'], sqlViolation };
  }

  if (tool === 'run_command') {
    const cmd = String(args.command || '');
    if (DESTRUCTIVE_CMD_RE.test(cmd)) {
      warnings.push('พบคำสั่งระดับทำลายล้างระบบไฟล์/Process/Git History');
    }
    if (DESTRUCTIVE_SQL_RE.test(cmd)) {
      warnings.push('พบคำสั่ง SQL ระดับทำลายข้อมูล (DROP/TRUNCATE หรือ DELETE ไม่มี WHERE)');
    }
  }

  if (tool === 'python_exec') {
    const script = String(args.script || '');
    if (PYTHON_DESTRUCTIVE_RE.test(script)) {
      warnings.push('สคริปต์ Python มีคำสั่งลบไฟล์/โฟลเดอร์หรือรันคำสั่งระบบ');
    }
    if (DESTRUCTIVE_SQL_RE.test(script)) {
      warnings.push('สคริปต์ Python มีคำสั่ง SQL ระดับทำลายข้อมูล');
    }
    if (SQL_CONCAT_RE.test(script)) {
      sqlViolation = true;
      warnings.push('[RULE-1] ตรวจพบการต่อสตริงในคำสั่ง SQL — ต้องใช้ Parameterized Query เท่านั้น');
    }
  }

  if (tool === 'write_file' || tool === 'edit_file') {
    const code = String(args.content ?? args.replacement ?? '');
    if (SQL_CONCAT_RE.test(code)) {
      sqlViolation = true;
      warnings.push('[RULE-1] ตรวจพบการต่อสตริงในคำสั่ง SQL ในโค้ดที่จะบันทึก — เสี่ยง SQL Injection');
    }
    if (DESTRUCTIVE_SQL_RE.test(code)) {
      warnings.push('โค้ดที่จะบันทึกมีคำสั่ง DROP/TRUNCATE หรือ DELETE ไม่มี WHERE');
    }
  }

  if (warnings.length > 0) {
    return {
      riskLevel: 'CRITICAL',
      forceApproval: true,
      warnings,
      sqlViolation
    };
  }

  return {
    riskLevel: 'MODERATE',
    forceApproval: false,
    warnings,
    sqlViolation
  };
}
