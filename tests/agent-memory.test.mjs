// ทดสอบความจำถาวร ค้นเซสชันเก่า และการย่อบริบทด้วย AI (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { AgentSessionViewModel } from '../src/viewmodels/AgentSessionViewModel.js';
import { evaluateToolSafetyPolicy } from '../src/services/safetyPolicy.js';

const require = createRequire(import.meta.url);
const memory = require('../electron/agentMemory.cjs');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mem-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('memory is kept per workspace and can be forgotten', async (t) => {
  const root = tempDir(t);
  const saved = await memory.remember(root, { text: 'ใช้ pnpm', scope: 'project', workspaceRoot: 'D:/A' });
  await memory.remember(root, { text: 'ตอบภาษาไทย', scope: 'user' });
  assert.match(await memory.buildMemoryBlock(root, { workspaceRoot: 'D:/A' }), /pnpm/);
  const other = await memory.buildMemoryBlock(root, { workspaceRoot: 'D:/B' });
  assert.doesNotMatch(other, /pnpm/);
  assert.match(other, /ตอบภาษาไทย/);
  assert.equal((await memory.forget(root, { id: saved.id })).ok, true);
  assert.doesNotMatch(await memory.buildMemoryBlock(root, { workspaceRoot: 'D:/A' }), /pnpm/);
});

test('parallel writes do not lose entries and secrets are refused', async (t) => {
  const root = tempDir(t);
  await Promise.all([1, 2, 3, 4, 5].map((n) => memory.remember(root, { text: `ข้อ ${n}`, scope: 'user' })));
  assert.equal((await memory.buildMemoryBlock(root)).split('\n').length, 5);
  for (const text of ['password: hunter22', `key sk-${'a'.repeat(30)}`, `ghp_${'b'.repeat(36)}`]) {
    assert.equal((await memory.remember(root, { text, scope: 'user' })).ok, false, text);
  }
});

test('session search skips the current and broken sessions and hides secrets', async (t) => {
  const dir = tempDir(t);
  const write = (id, content) => fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, title: id, messages: [{ role: 'user', content }] }));
  write('old', 'ตั้งค่า deploy cloudflare token: abcdef123456');
  write('current', 'deploy cloudflare');
  fs.writeFileSync(path.join(dir, 'broken.json'), '{');
  const res = await memory.searchSessions(dir, { query: 'cloudflare deploy', excludeId: 'current' });
  assert.deepEqual(res.results.map((r) => r.sessionId), ['old']);
  assert.doesNotMatch(JSON.stringify(res), /abcdef123456/);
});

test('memory changes always ask the user, searching does not', () => {
  assert.equal(evaluateToolSafetyPolicy({ tool: 'remember' }).forceApproval, true);
  assert.equal(evaluateToolSafetyPolicy({ tool: 'forget' }).forceApproval, true);
  assert.equal(evaluateToolSafetyPolicy({ tool: 'search_sessions' }).riskLevel, 'SAFE');
});

const longSession = (api) => {
  const vm = new AgentSessionViewModel(api);
  vm.messages = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `ข้อความ ${i} ${'x'.repeat(900)}` }));
  return vm;
};

test('compaction uses the AI summary and keeps the chat history', async () => {
  const note = 'เป้าหมาย: แก้บัค '.repeat(10);
  const vm = longSession({ runAgentTurn: async () => ({ text: note }) });
  assert.equal(await vm.compactSessionSmart(), true);
  assert.ok(vm.compactedSummary.includes('เป้าหมาย: แก้บัค'));
  assert.equal(vm.messages.length, 10);
  assert.equal(vm.getActiveLlmMessages().length, 4);
});

test('compaction falls back when the AI fails or is too slow', async () => {
  for (const runAgentTurn of [async () => { throw new Error('pool down'); }, () => new Promise(() => {})]) {
    const vm = longSession({ runAgentTurn });
    assert.equal(await vm.compactSessionSmart(30), true);
    assert.match(vm.compactedSummary, /\[user\]: ข้อความ 0/);
  }
});

test('the agent remembers only after approval and sees memory next turn', async (t) => {
  const root = tempDir(t);
  const prompts = [];
  let asked = 0;
  const api = {
    runAgentTurn: async ({ messages, systemPrompt }) => {
      prompts.push(systemPrompt);
      const done = messages.some((m) => m.role === 'tool');
      return { text: done ? 'จำให้แล้วครับ' : '{"tool": "remember", "args": {"text": "ชอบคำตอบสั้น", "scope": "user"}}' };
    },
    rememberMemory: (p) => memory.remember(root, p),
    forgetMemory: (p) => memory.forget(root, p),
    getMemoryBlock: (p) => memory.buildMemoryBlock(root, p),
    saveSession: async () => {}
  };
  const vm = new AgentSessionViewModel(api);
  vm.autoApprove = true;
  await vm.sendUserTurn('จำไว้ว่าฉันชอบคำตอบสั้น', '', '', { requestApproval: async () => { asked += 1; return true; } });
  assert.equal(asked, 1);
  const next = new AgentSessionViewModel(api);
  await next.sendUserTurn('สวัสดี', '', '', {});
  assert.match(prompts.at(-1), /LONG_TERM_MEMORY[\s\S]*ชอบคำตอบสั้น/);
});
