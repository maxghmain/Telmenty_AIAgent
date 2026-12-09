/**
 * ============================================================================
 * ตัวป้องกันการใช้เครื่องมือซ้ำซ้อนและสะเปะสะปะ (src/services/toolGuard.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   จากหลักฐานใน Log (2026-11-30_trace.log) พบว่าโมเดลขนาดเล็กมักเรียก
 *   npm run dev / npm run build ซ้ำๆ ทั้งที่เปิดอยู่แล้ว หรือยิง edit_file
 *   โดยไม่อ่านไฟล์ก่อนทำให้เกิด TARGET_NOT_FOUND วนลูป
 *   โมดูลนี้ทำหน้าที่เป็น Antigravity Tool Guard ตรวจสอบก่อนรันจริงทุกครั้ง
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-30 | Thanaphon Phetsuwan | สร้าง Smart Tool Guard (v2.22.0)
 */

const DEV_SERVER_CMD_RE = /\b(?:npm\s+run\s+dev|vite(?:\s|$)|remix\s+dev|next\s+dev|pnpm\s+dev|yarn\s+dev)\b/i;
const BUILD_OR_TEST_CMD_RE = /\b(?:npm\s+run\s+build|npm\s+test|npx\s+tsc|tsc\b|vite\s+build|remix\s+build)\b/i;

function normalizePathKey(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').trim().toLowerCase();
}

/**
 * ตรวจสอบความเหมาะสมของ Tool Call ก่อนส่งให้ Main Process ทำงาน
 * @param {object} toolCall
 * @param {Array} turnToolLogs
 * @param {Array} activeServices
 */
export function evaluateToolCallGuard(toolCall, turnToolLogs = [], activeServices = []) {
  if (!toolCall || typeof toolCall !== 'object') {
    return { blocked: false, reason: '' };
  }
  const tool = String(toolCall.tool || '');
  const args = toolCall.args && typeof toolCall.args === 'object' ? toolCall.args : {};

  // 1) ป้องกันการรัน Dev Server ซ้ำเมื่อมี Background Service เปิดอยู่แล้ว
  if (tool === 'run_command') {
    const cmd = String(args.command || '').trim();
    if (DEV_SERVER_CMD_RE.test(cmd)) {
      const runningDev = (Array.isArray(activeServices) ? activeServices : []).find(
        (s) => s?.status === 'running' && DEV_SERVER_CMD_RE.test(String(s.command || ''))
      );
      if (runningDev) {
        return {
          blocked: true,
          reason: `[TOOL_GUARD: ALREADY_RUNNING] Dev Server กำลังทำงานอยู่แล้ว (${runningDev.command}, PID: ${runningDev.pid || 'active'}) — ห้ามรันซ้ำ! ให้เรียก web_visit ตรวจหน้าเว็บที่ http://localhost:5173/ ทันที`
        };
      }
    }

    // 2) ป้องกันการรัน build/test คำสั่งเดิมซ้ำหากยังไม่มีการแก้ไขไฟล์เพิ่มหลังจากรันผ่านล่าสุด
    if (BUILD_OR_TEST_CMD_RE.test(cmd)) {
      let lastSameOkIdx = -1;
      let lastEditIdx = -1;
      turnToolLogs.forEach((l, idx) => {
        if (!l?.ok) return;
        if (l.tool === 'write_file' || l.tool === 'edit_file' || l.tool === 'python_exec') {
          lastEditIdx = idx;
        }
        if (l.tool === 'run_command' && String(l.args?.command || '').trim() === cmd) {
          lastSameOkIdx = idx;
        }
      });
      if (lastSameOkIdx >= 0 && lastEditIdx < lastSameOkIdx) {
        return {
          blocked: true,
          reason: `[TOOL_GUARD: NO_CHANGES_SINCE_BUILD] คำสั่ง "${cmd}" เพิ่งรันผ่านไปแล้วและยังไม่มีการแก้ไขไฟล์เพิ่ม — ห้ามรันซ้ำ ให้ดำเนินการขั้นถัดไป (เช่น web_visit หรือสรุปผล) ทันที`
        };
      }
    }
  }

  // 3) Read-Before-Retry-Edit Guard: หากเคย edit_file ไฟล์นี้พลาดไปแล้ว ห้ามเดา edit_file ซ้ำจนกว่าจะ read_file ดูบรรทัดจริงก่อน
  if (tool === 'edit_file') {
    const targetKey = normalizePathKey(args.filePath);
    if (targetKey) {
      let lastFailIdx = -1;
      let lastReadAfterFailIdx = -1;
      turnToolLogs.forEach((l, idx) => {
        if (normalizePathKey(l?.args?.filePath) !== targetKey) return;
        if (l.tool === 'edit_file' && !l.ok) lastFailIdx = idx;
        if ((l.tool === 'read_file' || l.tool === 'write_file') && l.ok && idx > lastFailIdx) {
          lastReadAfterFailIdx = idx;
        }
      });
      if (lastFailIdx >= 0 && lastReadAfterFailIdx < lastFailIdx) {
        return {
          blocked: true,
          reason: `[TOOL_GUARD: READ_BEFORE_EDIT] การ edit_file "${args.filePath}" เพิ่งพลาดไป — ห้ามเดา target ซ้ำ! กรุณาเรียก read_file (ระบุ startLine/endLine) เพื่อดูโค้ดจริงก่อนแก้ไข`
        };
      }
    }
    // ป้องกัน No-Op Edit (ส่ง target กับ replacement เหมือนกันเป๊ะ)
    if (String(args.target ?? '') === String(args.replacement ?? '')) {
      return {
        blocked: true,
        reason: `[TOOL_GUARD: NO_OP_EDIT] target และ replacement ของ "${args.filePath}" เหมือนกันทุกตัวอักษร — ไม่จำเป็นต้องแก้ไข`
      };
    }
  }

  // 4) Smart Read Cache Signal: หากเคยอ่านไฟล์ช่วงบรรทัดเดิมไปแล้วใน Turn เดียวกันและไฟล์ยังไม่ถูกแก้ไข
  //    ห้ามบล็อกให้ Agent ตาบอด! แต่ส่งสัญญาณ cacheHit เพื่อให้ ViewModel จ่ายจาก Cache ทันที (30 พ.ย. แก้จาก Trace Log)
  if (tool === 'read_file') {
    const targetKey = normalizePathKey(args.filePath);
    const reqStart = Number(args.startLine || 1);
    const reqEnd = Number(args.endLine || 0);
    if (targetKey) {
      let lastEditIdx = -1;
      let duplicateRead = null;
      turnToolLogs.forEach((l, idx) => {
        if (!l?.ok || normalizePathKey(l?.args?.filePath) !== targetKey) return;
        if (l.tool === 'edit_file' || l.tool === 'write_file') {
          lastEditIdx = idx;
        } else if (l.tool === 'read_file' && idx > lastEditIdx) {
          const prevStart = Number(l?.args?.startLine || 1);
          const prevEnd = Number(l?.args?.endLine || 0);
          const coversRange = prevStart <= reqStart && (prevEnd === 0 || (reqEnd > 0 && prevEnd >= reqEnd));
          if (coversRange) duplicateRead = { prevStart, prevEnd };
        }
      });
      if (duplicateRead) {
        return {
          blocked: false,
          cacheHit: true,
          reason: `เสิร์ฟเนื้อหาไฟล์ "${args.filePath}" จาก Turn Cache (อ่านไว้แล้ว #L${duplicateRead.prevStart}-${duplicateRead.prevEnd || 'EOF'})`
        };
      }
    }
  }

  // 5) Build-Before-Visit Gate: หาก build เพิ่งพังและยังไม่แก้ไฟล์ ห้ามข้ามไป web_visit หน้าเว็บที่พัง
  if (tool === 'web_visit') {
    let lastBuildFailIdx = -1;
    let lastFixAfterFailIdx = -1;
    turnToolLogs.forEach((l, idx) => {
      if (l.tool === 'run_command' && BUILD_OR_TEST_CMD_RE.test(String(l.args?.command || '')) && !l.ok) {
        lastBuildFailIdx = idx;
      }
      if (idx > lastBuildFailIdx && ((l.tool === 'write_file' || l.tool === 'edit_file') || (l.tool === 'run_command' && BUILD_OR_TEST_CMD_RE.test(String(l.args?.command || '')) && l.ok))) {
        lastFixAfterFailIdx = idx;
      }
    });
    if (lastBuildFailIdx >= 0 && lastFixAfterFailIdx < lastBuildFailIdx) {
      return {
        blocked: true,
        reason: '[TOOL_GUARD: BUILD_BROKEN] คำสั่ง build/test เพิ่งล้มเหลวและยังไม่มีการแก้ไขไฟล์ — ห้ามข้ามไป web_visit! จงแก้ไขโค้ดให้ build ผ่านก่อน'
      };
    }
  }

  return { blocked: false, reason: '' };
}
