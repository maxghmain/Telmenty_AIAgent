/**
 * ============================================================================
 * บริการ Task-Board ถาวรและตัวกลั่น Prompt สำหรับโมเดลขนาดเล็ก
 * (src/services/taskBoard.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   1) แก้ปัญหา Agent ทำไม่กี่ไฟล์แล้วหยุดหรือลืมเป้าหมายหลัง compactSession()
 *      โดยสร้าง Persistent Task-Board ประจำงานและอัปเดตสถานะตาม Tool ที่รันจริง
 *   2) แก้ปัญหา Prompt หลายบรรทัดเกินขีดจำกัดความจำของโมเดลเล็ก (7B-14B / Flash-Lite)
 *      ด้วย distillLongPromptForSmallModel() ที่ตัดกฎที่ซ้ำกับ System Prompt ออก
 *      แต่ยังคง Objective, Task, Constraints และ File Paths ครบ 100%
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-28 | Thanaphon Phetsuwan | สร้าง TaskBoard & Prompt Distillation Service (v2.17.0)
 */

import { detectOpenEndedWebBuild } from './webIdeation.js';

const BOILERPLATE_RULE_LINE_RE = /(?:\[RULE-(?:1|2|3|4|5|6|7|8|9|10|11|12|13|14|15|16|17|18|19|20|21)\]|Chronological Traversal|ห้ามเปิด nodeIntegration|contextIsolation|window\.prompt\(\)|Prepared Statement|Magic Bytes|UUIDv4|SameSite=Strict|ห้ามใช้ CDN|Diary-ประจำวัน|PRE-FLIGHT RULE REVIEW)/i;

/**
 * กลั่น Prompt ยาวหลายบรรทัดสำหรับโมเดลขนาดเล็ก:
 * ตัดบรรทัดกฎซ้ำซ้อนที่มีใน CORE_ENGINEERING_RULES ออก แต่เก็บ Objective / Task / Constraints / Paths ไว้ครบ
 * @param {string} rawText
 */
export function distillLongPromptForSmallModel(rawText) {
  const text = String(rawText || '').trim();
  const lines = text.split(/\r?\n/);
  if (lines.length <= 15 && text.length <= 900) {
    return { distilled: text, wasDistilled: false, savedChars: 0 };
  }

  const kept = [];
  let skipSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^#{1,3}\s+.*(?:กฎเหล็ก|Strict Directives|Electron Desktop Security|ขั้นตอนการส่งมอบงาน|FINAL MANDATORY DIRECTIVE)/i.test(trimmed)) {
      skipSection = true;
      continue;
    }
    if (/^#{1,3}\s+/.test(trimmed)) {
      skipSection = false;
    }
    if (skipSection) continue;
    if (BOILERPLATE_RULE_LINE_RE.test(trimmed)) continue;
    kept.push(line);
  }

  const compact = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!compact || compact.length >= text.length * 0.9) {
    return { distilled: text, wasDistilled: false, savedChars: 0 };
  }
  return {
    distilled: compact,
    wasDistilled: true,
    savedChars: text.length - compact.length
  };
}

/**
 * สร้าง Task-Board ประจำคำสั่งเพื่อให้โมเดลเล็กทำงานต่อเนื่องจนจบทั้งระบบ
 * @param {string} userText
 */
export function buildInitialTaskBoard(userText) {
  const webInfo = detectOpenEndedWebBuild(userText);
  if (webInfo.isWebBuild) {
    return [
      { id: 1, key: 'research', title: 'สำรวจโครงสร้างและค้นคว้าเว็บอ้างอิง', status: 'in_progress' },
      { id: 2, key: 'backend', title: 'สร้าง Backend / API / Data Seed', status: 'pending' },
      { id: 3, key: 'ui', title: 'สร้างหน้า UI และ Components หลักให้ครบ', status: 'pending' },
      { id: 4, key: 'verify', title: 'Build + รัน Localhost + ตรวจ web_visit 0 Error', status: 'pending' }
    ];
  }
  return [
    { id: 1, key: 'inspect', title: 'สำรวจไฟล์และวิเคราะห์สาเหตุ', status: 'in_progress' },
    { id: 2, key: 'implement', title: 'แก้ไขและพัฒนาโค้ดให้สมบูรณ์', status: 'pending' },
    { id: 3, key: 'verify', title: 'รัน Build/Test และตรวจผลลัพธ์จริง', status: 'pending' }
  ];
}

/**
 * อัปเดตสถานะ Task-Board ตามประวัติ Tool ที่รันสำเร็จจริง
 * @param {Array} board
 * @param {Array} toolLogs
 */
export function advanceTaskBoard(board = [], toolLogs = []) {
  if (!Array.isArray(board) || board.length === 0) return board;
  const next = board.map((item) => ({ ...item }));

  let lastEditIdx = -1;
  let lastVerifyIdx = -1;
  let hasResearch = false;
  let hasUiEdit = false;
  let hasBackendEdit = false;

  toolLogs.forEach((l, idx) => {
    if (!l?.ok) return;
    if (l.tool === 'read_file' || l.tool === 'list_files' || l.tool === 'search_text' || l.tool === 'web_search' || l.tool === 'web_read') {
      hasResearch = true;
    }
    if (l.tool === 'write_file' || l.tool === 'edit_file' || l.tool === 'python_exec') {
      lastEditIdx = idx;
      const fp = String(l.args?.filePath || '').toLowerCase();
      if (l.tool === 'python_exec' || /(?:component|route|page|index|app\.|style|css|html|tsx|jsx|vue)/.test(fp)) {
        hasUiEdit = true;
      } else {
        hasBackendEdit = true;
      }
    }
    if ((l.tool === 'run_command' && /test|build|lint|tsc|vite|remix/i.test(String(l.args?.command || ''))) || l.tool === 'web_visit') {
      lastVerifyIdx = idx;
    }
  });

  const isFreshVerified = lastVerifyIdx >= 0 && (lastEditIdx < 0 || lastVerifyIdx > lastEditIdx);
  for (const item of next) {
    if (item.key === 'research' || item.key === 'inspect') {
      item.status = hasResearch || lastEditIdx >= 0 ? 'done' : 'in_progress';
    } else if (item.key === 'backend') {
      item.status = hasBackendEdit ? 'done' : (hasUiEdit ? 'done' : (hasResearch ? 'in_progress' : 'pending'));
    } else if (item.key === 'ui' || item.key === 'implement') {
      item.status = lastEditIdx >= 0 && isFreshVerified ? 'done' : (lastEditIdx >= 0 || hasResearch ? 'in_progress' : 'pending');
    } else if (item.key === 'verify') {
      item.status = isFreshVerified ? 'done' : (lastEditIdx >= 0 ? 'in_progress' : 'pending');
    }
  }
  return next;
}

/**
 * แปลง Task-Board เป็นข้อความสั้นสำหรับปักหมุดใน System Prompt
 * @param {Array} board
 */
export function formatTaskBoardPrompt(board = []) {
  if (!Array.isArray(board) || board.length === 0) return '';
  const icon = (s) => (s === 'done' ? '✅' : s === 'in_progress' ? '🔄' : '⏳');
  const lines = board.map((b) => `${icon(b.status)} ${b.id}. ${b.title}`);
  return `[PERSISTENT_TASK_BOARD — ห้ามหยุดจนกว่าทุกข้อจะเป็น ✅]\n${lines.join('\n')}`;
}
