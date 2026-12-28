/**
 * ความจำถาวรของ AI Agent และการค้นเซสชันเก่า [RULE-19, RULE-23]
 * บริบทธุรกิจ: เดิม Agent ลืมความชอบของผู้ใช้และข้อเท็จจริงของโปรเจกต์ทุกครั้งที่เปิดเซสชันใหม่
 * จึงเก็บใน ~/.telmenty/agent-memory/memory.json และค้นบทสนทนาเดิมจาก ~/.telmenty/sessions/*.json
 * ห้ามเก็บรหัสลับ: ข้อความที่มีลักษณะเป็น Key/Password ถูกปฏิเสธตอนบันทึก และถูกปิดบังในผลค้นหา
 * (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ)
 */
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeJsonAtomic, backupCorrupt } = require('./safeStore.cjs');

const SCOPES = ['user', 'project'];
const MAX_TEXT = 400;
const MAX_PER_BUCKET = 40;
const MAX_BLOCK_CHARS = 2500;
const MAX_SESSION_FILES = 200;

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}/g,
  /\b(?:gh[pousr]_|github_pat_|glpat-|gsk_|xox[abprs]-)[A-Za-z0-9_-]{16,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  /(?:password|passwd|pwd|api[_ -]?key|secret|token|รหัสผ่าน)\s*(?:[:=]|คือ|is)\s*["']?[^\s"',;]{4,}/gi
];

function redactSecrets(text) {
  return SECRET_PATTERNS.reduce((out, re) => out.replace(re, '[REDACTED]'), String(text || ''));
}

const memoryPath = (dataRoot) => path.join(dataRoot, 'agent-memory', 'memory.json');
const workspaceKey = (root) => (root ? path.resolve(String(root)).replace(/\\/g, '/').toLowerCase() : '');

async function readEntries(file) {
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  try {
    const data = JSON.parse(raw);
    return Array.isArray(data?.entries) ? data.entries : [];
  } catch {
    await backupCorrupt(file);
    return [];
  }
}

let chain = Promise.resolve();
/** แก้ไฟล์ทีละงาน กันสองคำสั่งอ่านค่าเดิมแล้วเขียนทับกัน */
function locked(job) {
  const next = chain.then(job, job);
  chain = next.catch(() => {});
  return next;
}

function remember(dataRoot, { text = '', scope = 'project', workspaceRoot = '' } = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return Promise.resolve({ ok: false, error: 'ไม่มีข้อความให้จำ' });
  if (clean.length > MAX_TEXT) return Promise.resolve({ ok: false, error: `ข้อความยาวเกิน ${MAX_TEXT} ตัวอักษร ให้สรุปให้สั้นลง` });
  if (redactSecrets(clean) !== clean) return Promise.resolve({ ok: false, error: 'ไม่บันทึกรหัสผ่าน / API Key / Token ลงความจำ' });
  const kind = SCOPES.includes(scope) ? scope : 'project';
  const workspace = kind === 'project' ? workspaceKey(workspaceRoot) : '';
  if (kind === 'project' && !workspace) return Promise.resolve({ ok: false, error: 'ความจำระดับโปรเจกต์ต้องเปิด Workspace ก่อน' });

  return locked(async () => {
    const file = memoryPath(dataRoot);
    const entries = await readEntries(file);
    const sameBucket = entries.filter((e) => e.scope === kind && e.workspace === workspace);
    const duplicate = sameBucket.find((e) => e.text === clean);
    if (duplicate) return { ok: true, id: duplicate.id, duplicate: true };
    if (sameBucket.length >= MAX_PER_BUCKET) return { ok: false, error: 'ความจำเต็มแล้ว ให้ใช้ forget ลบรายการเก่าก่อน' };
    const entry = { id: `mem_${crypto.randomUUID().slice(0, 8)}`, scope: kind, workspace, text: clean, createdAt: new Date().toISOString() };
    await writeJsonAtomic(file, { version: 1, entries: [...entries, entry] });
    return { ok: true, id: entry.id };
  });
}

function forget(dataRoot, { id = '' } = {}) {
  return locked(async () => {
    const file = memoryPath(dataRoot);
    const entries = await readEntries(file);
    const left = entries.filter((e) => e.id !== String(id));
    if (left.length === entries.length) return { ok: false, error: 'ไม่พบรายการความจำนี้' };
    await writeJsonAtomic(file, { version: 1, entries: left });
    return { ok: true, id: String(id) };
  });
}

/** ข้อความความจำที่แนบใน System Prompt: ของผู้ใช้ + ของ Workspace ปัจจุบันเท่านั้น ใหม่สุดได้ก่อน */
async function buildMemoryBlock(dataRoot, { workspaceRoot = '' } = {}) {
  const workspace = workspaceKey(workspaceRoot);
  const entries = (await readEntries(memoryPath(dataRoot)))
    .filter((e) => e.scope === 'user' || (workspace && e.workspace === workspace))
    .reverse();
  const lines = [];
  let size = 0;
  for (const e of entries) {
    const line = `- (${e.id}) [${e.scope}] ${e.text}`;
    if (size + line.length > MAX_BLOCK_CHARS) break;
    lines.push(line);
    size += line.length;
  }
  return lines.join('\n');
}

/** ค้นบทสนทนาเก่าแบบนับคำที่ตรง เรียงตามจำนวนคำที่พบแล้วตามความใหม่ */
async function searchSessions(sessionsDir, { query = '', excludeId = '', limit = 5 } = {}) {
  const terms = [...new Set(String(query || '').toLowerCase().split(/\s+/).filter((t) => t.length >= 2))].slice(0, 8);
  if (!terms.length) return { ok: false, error: 'ระบุคำค้นอย่างน้อย 2 ตัวอักษร' };
  let names = [];
  try {
    names = (await fs.readdir(sessionsDir)).filter((n) => n.endsWith('.json'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const dated = await Promise.all(names.map(async (name) => {
    const stat = await fs.stat(path.join(sessionsDir, name)).catch(() => null);
    return { name, mtime: stat?.mtimeMs || 0 };
  }));
  dated.sort((a, b) => b.mtime - a.mtime);

  const hits = [];
  for (const { name, mtime } of dated.slice(0, MAX_SESSION_FILES)) {
    let data;
    try {
      data = JSON.parse(await fs.readFile(path.join(sessionsDir, name), 'utf8'));
    } catch {
      continue; // ไฟล์เสียหายไม่ควรทำให้การค้นทั้งหมดล้ม
    }
    if (!data || data.id === excludeId) continue;
    const found = new Set();
    const snippets = [];
    for (const m of Array.isArray(data.messages) ? data.messages : []) {
      if (m?.role !== 'user' && m?.role !== 'assistant') continue;
      const content = redactSecrets(m.content).replace(/\s+/g, ' ');
      const lower = content.toLowerCase();
      const matched = terms.filter((t) => lower.includes(t));
      if (!matched.length) continue;
      matched.forEach((t) => found.add(t));
      if (snippets.length < 3) {
        const at = Math.max(0, lower.indexOf(matched[0]) - 80);
        snippets.push(`[${m.role}] ${content.slice(at, at + 240)}`);
      }
    }
    if (found.size) {
      hits.push({ sessionId: data.id, title: redactSecrets(data.title), updatedAt: data.updatedAt || '', score: found.size, mtime, snippets });
    }
  }
  hits.sort((a, b) => b.score - a.score || b.mtime - a.mtime);
  const top = hits.slice(0, Math.min(10, Math.max(1, Number(limit) || 5)));
  return { ok: true, totalMatches: hits.length, results: top.map(({ score, mtime, ...rest }) => rest) };
}

module.exports = { remember, forget, buildMemoryBlock, searchSessions, redactSecrets, memoryPath };
