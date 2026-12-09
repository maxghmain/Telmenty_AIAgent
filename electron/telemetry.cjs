/**
 * ============================================================================
 * Silent Agent Telemetry & Smart Model Scoreboard (electron/telemetry.cjs)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   เก็บสถิติคุณภาพการทำงานของ AI Agent และคะแนนความแม่นยำราย Provider/Model
 *   ไว้ใน ~/.telmenty/telemetry/ แบบเบื้องหลัง (ไม่แสดงบน UI) เพื่อจัดลำดับ
 *   Auto-Routing ให้เลือกโมเดลที่แม่นยำและเสถียรที่สุดใน Pool ขึ้นก่อนอัตโนมัติ
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-28 | Thanaphon Phetsuwan | สร้างระบบ Silent Telemetry & Model Scoreboard (v2.5.0)
 */

const path = require('node:path');
const fsSync = require('node:fs');

/**
 * คำนวณคะแนนความน่าเชื่อถือและความแม่นยำของโมเดล (0 - 150)
 * โมเดลที่ยังไม่เคยทดสอบจะได้คะแนนเริ่มต้น 105 เพื่อเปิดโอกาสให้ระบบลองใช้งาน
 * @param {object} stat
 * @returns {number}
 */
function computeModelScore(stat) {
  if (!stat || !stat.totalTurns) return 105;
  const total = Math.max(1, Number(stat.totalTurns));
  const successRate = (stat.successTurns || 0) / total;
  const failRate = (stat.failTurns || 0) / total;
  const rateLimitRate = (stat.rateLimitHits || 0) / total;
  const editTotal = (stat.editSuccess || 0) + (stat.editFail || 0);
  const editPrecision = editTotal > 0 ? (stat.editSuccess || 0) / editTotal : 0.7;

  const raw = 100 + successRate * 35 + editPrecision * 25 - failRate * 40 - rateLimitRate * 30;
  return Math.max(10, Math.min(150, Math.round(raw * 10) / 10));
}

function readModelScoresSync(scoresFile) {
  try {
    if (!fsSync.existsSync(scoresFile)) return {};
    const parsed = JSON.parse(fsSync.readFileSync(scoresFile, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeModelScoresSync(scoresFile, scores) {
  fsSync.mkdirSync(path.dirname(scoresFile), { recursive: true });
  fsSync.writeFileSync(scoresFile, JSON.stringify(scores, null, 2), 'utf8');
}

/**
 * บันทึกผลลัพธ์ระดับ Turn ของแต่ละ Provider/Model
 */
function recordModelTurnOutcome(telemetryDir, { provider, model, ok = false, rateLimited = false, latencyMs = 0 } = {}) {
  if (!telemetryDir || !provider || !model) return null;
  const scoresFile = path.join(telemetryDir, 'model-scores.json');
  const scores = readModelScoresSync(scoresFile);
  const key = `${provider}/${model}`;
  const cur = scores[key] || {
    provider,
    model,
    totalTurns: 0,
    successTurns: 0,
    failTurns: 0,
    rateLimitHits: 0,
    editSuccess: 0,
    editFail: 0,
    avgLatencyMs: 0,
    score: 105
  };

  cur.totalTurns += 1;
  if (ok) cur.successTurns += 1;
  else cur.failTurns += 1;
  if (rateLimited) cur.rateLimitHits += 1;
  if (latencyMs > 0) {
    cur.avgLatencyMs = cur.avgLatencyMs > 0
      ? Math.round(cur.avgLatencyMs * 0.7 + latencyMs * 0.3)
      : Math.round(latencyMs);
  }
  cur.score = computeModelScore(cur);
  cur.updatedAt = new Date().toISOString();
  scores[key] = cur;
  writeModelScoresSync(scoresFile, scores);
  return cur;
}

/**
 * บันทึกผลสรุปคุณภาพงานระดับ Task (runs.jsonl) และอัปเดตคะแนนความแม่นยำการแก้ไขไฟล์
 */
function recordTaskTelemetry(telemetryDir, payload = {}) {
  if (!telemetryDir) return null;
  fsSync.mkdirSync(telemetryDir, { recursive: true });
  const runsFile = path.join(telemetryDir, 'runs.jsonl');
  const entry = {
    ts: new Date().toISOString(),
    provider: payload.provider || '',
    model: payload.model || '',
    stepsUsed: Number(payload.stepsUsed || 0),
    toolTotal: Number(payload.toolTotal || 0),
    toolErrors: Number(payload.toolErrors || 0),
    editOk: Number(payload.editOk || 0),
    editFail: Number(payload.editFail || 0),
    durationMs: Number(payload.durationMs || 0),
    completed: Boolean(payload.completed)
  };
  fsSync.appendFileSync(runsFile, `${JSON.stringify(entry)}\n`, 'utf8');

  if (entry.provider && entry.model && (entry.editOk > 0 || entry.editFail > 0)) {
    const scoresFile = path.join(telemetryDir, 'model-scores.json');
    const scores = readModelScoresSync(scoresFile);
    const key = `${entry.provider}/${entry.model}`;
    const cur = scores[key] || {
      provider: entry.provider,
      model: entry.model,
      totalTurns: 0,
      successTurns: 0,
      failTurns: 0,
      rateLimitHits: 0,
      editSuccess: 0,
      editFail: 0,
      avgLatencyMs: 0,
      score: 105
    };
    cur.editSuccess = (cur.editSuccess || 0) + entry.editOk;
    cur.editFail = (cur.editFail || 0) + entry.editFail;
    cur.score = computeModelScore(cur);
    cur.updatedAt = new Date().toISOString();
    scores[key] = cur;
    writeModelScoresSync(scoresFile, scores);
  }
  return entry;
}

function getModelScore(scoresMap, provider, model) {
  const key = `${provider}/${model}`;
  return scoresMap?.[key]?.score ?? 105;
}

/**
 * จำแนกขนาดของคำสั่ง (small / medium / large) เพื่อเก็บสถิติเวลาและความซับซ้อนในการพัฒนาต่อยอด (28 พ.ย. ผู้ใช้สั่ง)
 * @param {object} meta
 * @returns {'small'|'medium'|'large'}
 */
function classifyTaskSize({ stepsUsed = 0, toolTotal = 0, promptLength = 0, stageCount = 1 } = {}) {
  const stages = Number(stageCount || 1);
  const steps = Number(stepsUsed || 0);
  const tools = Number(toolTotal || 0);
  const len = Number(promptLength || 0);
  if (stages > 1 || steps >= 9 || tools >= 8 || len >= 600) return 'large';
  if (steps >= 4 || tools >= 3 || len >= 180) return 'medium';
  return 'small';
}

function createEmptySizeBucket() {
  return {
    count: 0,
    completed: 0,
    dropped: 0,
    aborted: 0,
    totalDurationMs: 0,
    avgDurationMs: 0,
    minDurationMs: 0,
    maxDurationMs: 0,
    totalSteps: 0,
    avgSteps: 0
  };
}

function readTaskStatsSync(statsFile) {
  try {
    if (!fsSync.existsSync(statsFile)) return null;
    const parsed = JSON.parse(fsSync.readFileSync(statsFile, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * บันทึกประวัติการทำงานของ AI Agent ทุกรายการลง ~/.telmenty/telemetry/task-history.jsonl
 * พร้อมอัปเดตสถิติรวมและสถิติแยกขนาดคำสั่ง (เล็ก/กลาง/ใหญ่) ลง task-stats.json (28 พ.ย. ผู้ใช้สั่ง)
 */
function recordTaskHistory(telemetryDir, payload = {}) {
  if (!telemetryDir) return null;
  fsSync.mkdirSync(telemetryDir, { recursive: true });

  const outcome = ['completed', 'step_limit', 'error', 'aborted'].includes(payload.outcome)
    ? payload.outcome
    : (payload.completed ? 'completed' : 'error');
  const durationMs = Math.max(0, Number(payload.durationMs || 0));
  const stepsUsed = Math.max(0, Number(payload.stepsUsed || 0));
  const toolTotal = Math.max(0, Number(payload.toolTotal || 0));
  const promptLength = Math.max(0, Number(payload.promptLength || 0));
  const stageCount = Math.max(1, Number(payload.stageCount || 1));
  const taskSize = payload.taskSize || classifyTaskSize({ stepsUsed, toolTotal, promptLength, stageCount });
  const dropReason = outcome === 'completed' ? '' : String(payload.dropReason || outcome).slice(0, 300);

  const entry = {
    taskId: payload.taskId || `task_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    ts: new Date().toISOString(),
    sessionId: String(payload.sessionId || ''),
    workspace: String(payload.workspace || ''),
    taskSize,
    promptPreview: String(payload.promptPreview || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    promptLength,
    stageCount,
    provider: String(payload.provider || ''),
    model: String(payload.model || ''),
    stepsUsed,
    toolTotal,
    toolErrors: Math.max(0, Number(payload.toolErrors || 0)),
    editOk: Math.max(0, Number(payload.editOk || 0)),
    editFail: Math.max(0, Number(payload.editFail || 0)),
    toolsBreakdown: payload.toolsBreakdown && typeof payload.toolsBreakdown === 'object' ? payload.toolsBreakdown : {},
    modelSwitches: Math.max(0, Number(payload.modelSwitches || 0)),
    durationMs,
    outcome,
    dropReason
  };

  const historyFile = path.join(telemetryDir, 'task-history.jsonl');
  fsSync.appendFileSync(historyFile, `${JSON.stringify(entry)}\n`, 'utf8');

  const statsFile = path.join(telemetryDir, 'task-stats.json');
  const stats = readTaskStatsSync(statsFile) || {
    totalTasks: 0,
    completedTasks: 0,
    droppedTasks: 0,
    abortedTasks: 0,
    bySize: {
      small: createEmptySizeBucket(),
      medium: createEmptySizeBucket(),
      large: createEmptySizeBucket()
    },
    dropReasons: {},
    toolUsage: {},
    updatedAt: ''
  };

  stats.totalTasks += 1;
  if (outcome === 'completed') stats.completedTasks += 1;
  else if (outcome === 'aborted') stats.abortedTasks += 1;
  else stats.droppedTasks += 1;

  stats.bySize = stats.bySize || {};
  const bucket = stats.bySize[taskSize] || createEmptySizeBucket();
  bucket.count += 1;
  if (outcome === 'completed') bucket.completed += 1;
  else if (outcome === 'aborted') bucket.aborted += 1;
  else bucket.dropped += 1;
  bucket.totalDurationMs += durationMs;
  bucket.avgDurationMs = Math.round(bucket.totalDurationMs / bucket.count);
  bucket.minDurationMs = bucket.minDurationMs === 0 ? durationMs : Math.min(bucket.minDurationMs, durationMs);
  bucket.maxDurationMs = Math.max(bucket.maxDurationMs, durationMs);
  bucket.totalSteps += stepsUsed;
  bucket.avgSteps = Math.round((bucket.totalSteps / bucket.count) * 10) / 10;
  stats.bySize[taskSize] = bucket;

  if (dropReason) {
    stats.dropReasons = stats.dropReasons || {};
    const reasonKey = dropReason.slice(0, 100);
    stats.dropReasons[reasonKey] = (stats.dropReasons[reasonKey] || 0) + 1;
  }

  if (entry.toolsBreakdown && typeof entry.toolsBreakdown === 'object') {
    stats.toolUsage = stats.toolUsage || {};
    for (const [toolName, counts] of Object.entries(entry.toolsBreakdown)) {
      const prev = stats.toolUsage[toolName] || { ok: 0, fail: 0 };
      prev.ok += Number(counts?.ok || 0);
      prev.fail += Number(counts?.fail || 0);
      stats.toolUsage[toolName] = prev;
    }
  }

  stats.updatedAt = entry.ts;
  writeModelScoresSync(statsFile, stats);
  return { entry, stats };
}

module.exports = {
  computeModelScore,
  readModelScoresSync,
  recordModelTurnOutcome,
  recordTaskTelemetry,
  getModelScore,
  classifyTaskSize,
  recordTaskHistory,
  readTaskStatsSync
};
