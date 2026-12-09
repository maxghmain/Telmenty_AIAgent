/**
 * ============================================================================
 * บริการจัดหน้าต่างแสดงผลแชทเพื่อความลื่นไหล (src/services/chatWindow.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   เมื่อบทสนทนายาวหลายร้อยข้อความ (เช่น 600+ Messages ในงานสร้างโปรเจกต์ใหญ่)
 *   การเรนเดอร์ DOM ทั้งหมดและกางการ์ด Diff ทุกใบพร้อมกันทำให้ Electron หน่วงและกระตุก
 *   โมดูลนี้ช่วยตัดเฉพาะหน้าต่างข้อความล่าสุด (Default 60 รายการ), จำกัดบรรทัด Diff,
 *   และปิดการ์ดเก่าอัตโนมัติโดยยังคงข้อมูลต้นฉบับไว้ครบ 100%
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-28 | Thanaphon Phetsuwan | สร้าง ChatWindowService (v2.19.0)
 */

export const DEFAULT_CHAT_WINDOW_SIZE = 60;
export const MAX_DIFF_LINES_PER_CARD = 80;

/**
 * ตัดเฉพาะข้อความที่มองเห็นได้ในช่วง Window ล่าสุด พร้อมคำนวณจำนวนข้อความเก่าที่ซ่อนอยู่
 * @param {Array} messages
 * @param {number} windowSize
 */
export function sliceVisibleChatMessages(messages = [], windowSize = DEFAULT_CHAT_WINDOW_SIZE) {
  const list = Array.isArray(messages) ? messages : [];
  const visibleOnly = list.filter((m) => m && !m.isToolRequest && !m.hiddenInChat);
  const safeLimit = Math.max(10, Number(windowSize) || DEFAULT_CHAT_WINDOW_SIZE);
  if (visibleOnly.length <= safeLimit) {
    return {
      visibleMessages: visibleOnly,
      hiddenCount: 0,
      totalVisible: visibleOnly.length
    };
  }
  const startIdx = visibleOnly.length - safeLimit;
  return {
    visibleMessages: visibleOnly.slice(startIdx),
    hiddenCount: startIdx,
    totalVisible: visibleOnly.length
  };
}

/**
 * จำกัดจำนวนบรรทัด Diff ต่อการ์ด เพื่อไม่ให้ DOM มี Node นับหมื่นบรรทัดค้างอยู่
 * @param {Array} diffLines
 * @param {number} maxLines
 */
export function capDiffLines(diffLines = [], maxLines = MAX_DIFF_LINES_PER_CARD) {
  const lines = Array.isArray(diffLines) ? diffLines : [];
  const limit = Math.max(10, Number(maxLines) || MAX_DIFF_LINES_PER_CARD);
  if (lines.length <= limit) {
    return { lines, omittedCount: 0 };
  }
  return {
    lines: lines.slice(0, limit),
    omittedCount: lines.length - limit
  };
}

/**
 * เปิดการ์ด Tool อัตโนมัติเฉพาะ 3 รายการล่าสุดหรือรายการที่ Error (ลด DOM Reflow)
 * @param {object} msg
 * @param {number} indexInWindow
 * @param {number} totalInWindow
 */
export function shouldAutoOpenToolCard(msg, indexInWindow, totalInWindow) {
  if (!msg) return false;
  if (!msg.ok) return indexInWindow >= Math.max(0, totalInWindow - 6);
  const isFileEdit = msg.tool === 'write_file' || msg.tool === 'edit_file';
  return isFileEdit && indexInWindow >= Math.max(0, totalInWindow - 3);
}
