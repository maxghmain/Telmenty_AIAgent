/**
 * ============================================================================
 * ตัวจัดการ Antigravity-Style Brain ต่อ Session (electron/brainManager.cjs)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   จำลองสถาปัตยกรรมสมองของ Antigravity (~/.gemini/antigravity/brain/<id>/)
 *   มาไว้ใน C:\Users\ASUS\.telmenty\brain\<sessionId>\ (RULE-19):
 *     - transcript.jsonl : บันทึกทุก Turn/Tool แบบ Append-Only JSONL
 *     - steps/step_N.txt : Externalized Tool Outputs (ถ้าผลลัพธ์ > 1,800 ตัวอักษร
 *                          เก็บฉบับเต็มลงไฟล์แยก แล้วส่งเฉพาะ Preview + Path เข้า LLM)
 *     - scratch/         : พื้นที่สคริปต์ชั่วคราว ไม่รก Workspace ผู้ใช้
 *     - artifacts/       : แผนงานและรายงานประจำ Session
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-30 | Thanaphon Phetsuwan | สร้าง Antigravity Brain Manager (v2.20.0)
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_EXTERNALIZE_THRESHOLD = 1800;

function sanitizeSessionId(sessionId) {
  return path.basename(String(sessionId || 'default')).replace(/[^a-zA-Z0-9_-]/g, '') || 'default';
}

function getSessionBrainPaths(dataRoot, sessionId) {
  const safeId = sanitizeSessionId(sessionId);
  const root = path.join(dataRoot, 'brain', safeId);
  return {
    sessionId: safeId,
    root,
    stepsDir: path.join(root, 'steps'),
    scratchDir: path.join(root, 'scratch'),
    artifactsDir: path.join(root, 'artifacts'),
    snapshotsDir: path.join(root, 'snapshots'),
    transcriptFile: path.join(root, 'transcript.jsonl')
  };
}

function ensureSessionBrainDirs(dataRoot, sessionId) {
  const paths = getSessionBrainPaths(dataRoot, sessionId);
  for (const dir of [paths.root, paths.stepsDir, paths.scratchDir, paths.artifactsDir, paths.snapshotsDir]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  return paths;
}

/**
 * บันทึกเหตุการณ์ลง transcript.jsonl แบบ Append-Only (ไม่เขียนทับของเดิม)
 */
function appendBrainTranscript(dataRoot, sessionId, entry = {}) {
  const paths = ensureSessionBrainDirs(dataRoot, sessionId);
  const record = {
    ts: new Date().toISOString(),
    ...entry
  };
  fs.appendFileSync(paths.transcriptFile, `${JSON.stringify(record)}\n`, 'utf8');
  return paths.transcriptFile;
}

/**
 * Externalize ผล Tool ขนาดใหญ่ลง steps/step_<N>.txt แล้วคืน Preview สั้นสำหรับ LLM
 */
function externalizeStepOutput(dataRoot, sessionId, stepNumber, toolName, rawContent, threshold = DEFAULT_EXTERNALIZE_THRESHOLD) {
  const text = String(rawContent || '');
  const paths = ensureSessionBrainDirs(dataRoot, sessionId);
  const safeStep = Math.max(1, Number(stepNumber) || 1);
  const safeTool = String(toolName || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_');

  if (text.length <= threshold) {
    return {
      externalized: false,
      filePath: '',
      totalChars: text.length,
      preview: text
    };
  }

  const filePath = path.join(paths.stepsDir, `step_${safeStep}_${safeTool}.txt`);
  fs.writeFileSync(filePath, text, 'utf8');

  const head = text.slice(0, 900);
  const tail = text.slice(-300);
  const preview = `[TOOL_RESULT: ${toolName}] (Externalized ${text.length} chars -> ${filePath})\n${head}\n... [truncated ${text.length - 1200} chars] ...\n${tail}`;
  return {
    externalized: true,
    filePath,
    totalChars: text.length,
    preview
  };
}

/**
 * สร้าง Pre-Edit Snapshot ของไฟล์ก่อนถูกแก้ไข/สร้างใหม่ เพื่อรองรับ 1-Click Rollback (30 พ.ย. ผู้ใช้สั่ง)
 */
function createFileSnapshot(dataRoot, sessionId, filePath, oldText, wasNewFile = false) {
  const paths = ensureSessionBrainDirs(dataRoot, sessionId);
  const snapshotId = crypto.randomUUID();
  const contentStr = String(oldText ?? '');
  const sha256 = crypto.createHash('sha256').update(contentStr, 'utf8').digest('hex');
  const record = {
    snapshotId,
    ts: new Date().toISOString(),
    filePath: String(filePath || ''),
    wasNewFile: Boolean(wasNewFile),
    sha256,
    oldText: contentStr
  };
  const snapFile = path.join(paths.snapshotsDir, `${snapshotId}.json`);
  fs.writeFileSync(snapFile, JSON.stringify(record, null, 2), 'utf8');
  return { snapshotId, filePath: record.filePath, wasNewFile: record.wasNewFile, sha256 };
}

/**
 * กู้คืนไฟล์จาก Snapshot กลับเป็นสภาพเดิมก่อน Agent แก้ไข (ภายใต้ Path Jail)
 */
function restoreFileSnapshot(dataRoot, sessionId, snapshotId, workspaceRoot, resolveSafePathFn) {
  const paths = ensureSessionBrainDirs(dataRoot, sessionId);
  const cleanId = path.basename(String(snapshotId || '')).replace(/[^a-zA-Z0-9-]/g, '');
  if (!cleanId) throw new Error('ไม่พบ snapshotId ที่ถูกต้อง');
  const snapFile = path.join(paths.snapshotsDir, `${cleanId}.json`);
  if (!fs.existsSync(snapFile)) {
    throw new Error(`ไม่พบข้อมูล Snapshot (${cleanId}) สำหรับกู้คืน`);
  }
  const snap = JSON.parse(fs.readFileSync(snapFile, 'utf8'));
  const safePath = resolveSafePathFn(workspaceRoot, snap.filePath);

  if (snap.wasNewFile) {
    if (fs.existsSync(safePath)) {
      fs.unlinkSync(safePath);
    }
    return { ok: true, filePath: snap.filePath, action: 'deleted_new_file', snapshotId: cleanId };
  }

  fs.mkdirSync(path.dirname(safePath), { recursive: true });
  fs.writeFileSync(safePath, String(snap.oldText ?? ''), 'utf8');
  return { ok: true, filePath: snap.filePath, action: 'restored_previous', snapshotId: cleanId };
}

/**
 * บันทึก Security Audit Log (การอนุมัติ/ปฏิเสธ/บล็อก/Rollback) ลง ~/.telmenty/logs/ (30 พ.ย. ผู้ใช้สั่ง)
 */
function appendSecurityAuditLog(dataRoot, entry = {}) {
  const logsDir = path.join(dataRoot, 'logs');
  if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });
  const dateStr = new Date().toISOString().slice(0, 10);
  const auditFile = path.join(logsDir, `${dateStr}_security_audit.log`);
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry });
  fs.appendFileSync(auditFile, `${line}\n`, 'utf8');
  return auditFile;
}

module.exports = {
  DEFAULT_EXTERNALIZE_THRESHOLD,
  getSessionBrainPaths,
  ensureSessionBrainDirs,
  appendBrainTranscript,
  externalizeStepOutput,
  createFileSnapshot,
  restoreFileSnapshot,
  appendSecurityAuditLog
};
