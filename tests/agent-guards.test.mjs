// ทดสอบการกันวนซ้ำ การแยกประเภท Error และการตรวจผลก่อนสรุปงาน (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ)
import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentSessionViewModel } from '../src/viewmodels/AgentSessionViewModel.js';
import { evaluateRepetition, classifyModelError, reviewCompletion } from '../src/services/agentGuards.js';

const run = (command, ok) => ({ tool: 'run_command', args: { command }, ok });
const edit = (filePath) => ({ tool: 'edit_file', args: { filePath }, ok: true });

test('repeated calls are blocked until something is edited', () => {
  const call = { tool: 'run_command', args: { command: 'npm test' } };
  const other = run('dir', true);
  const logs = [run('npm test', false), other, run('npm test', false), other];
  assert.equal(evaluateRepetition(call, logs).blocked, true);
  assert.equal(evaluateRepetition(call, [...logs, edit('a.js')]).blocked, false);
  assert.equal(evaluateRepetition({ tool: 'search_text', args: { query: 'x' } }, Array(3).fill({ tool: 'search_text', args: { query: 'x' }, ok: true })).blocked, true);
  assert.equal(evaluateRepetition({ tool: 'web_visit', args: {} }, Array(5).fill({ tool: 'web_visit', args: {}, ok: true })).blocked, false);
});

test('model errors are classified', () => {
  const kinds = {
    'HTTP 429 rate limit': 'rate_limit',
    'maximum context length exceeded': 'context_overflow',
    'fetch failed': 'network',
    '401 invalid api key': 'auth',
    'ทุกคีย์และทุกโมเดลใน Pool ไม่สามารถตอบสนองได้: 429': 'pool_exhausted',
    'ไม่มี API Key ที่พร้อมใช้งานใน Pool': 'no_key'
  };
  for (const [message, kind] of Object.entries(kinds)) assert.equal(classifyModelError(message).kind, kind, message);
  assert.equal(classifyModelError('ทุกคีย์และทุกโมเดลใน Pool: 429').retry, false);
});

test('a failed check is reported until the same command passes', () => {
  assert.deepEqual(reviewCompletion([edit('a.js'), run('npm run build', true), run('npm test', false)]).failed, ['npm test']);
  assert.deepEqual(reviewCompletion([run('npm test', false), run('npm run test', true)]).failed, []);
  assert.equal(reviewCompletion([run('npm test', true), edit('a.js')]).unverified, true);
  assert.equal(reviewCompletion([edit('notes.md')]).unverified, false);
});

const reply = (text) => ({ text, provider: 'mock', model: 'm1', keyLabel: 'k1' });

test('the agent cannot end quietly while tests still fail', async () => {
  let calls = 0;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async () => reply(++calls === 1 ? '{"tool": "run_command", "args": {"command": "npm test"}}' : 'ดำเนินการเรียบร้อยแล้วครับ'),
    runWorkspaceCommand: async () => ({ ok: false, exitCode: 1, stderr: 'boom' }),
    saveSession: async () => {}
  });
  vm.autoApprove = true;
  const res = await vm.sendUserTurn('รันทดสอบให้หน่อย', '', 'D:/Demo');
  assert.equal(calls, 4);
  assert.match(res.text, /การตรวจล่าสุดยังไม่ผ่าน: npm test/);
});

test('a model that keeps repeating a blocked call is stopped', async () => {
  let calls = 0;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async () => { calls += 1; return reply('{"tool": "search_text", "args": {"query": "x"}}'); },
    searchWorkspaceText: async () => [],
    saveSession: async () => {}
  });
  const res = await vm.sendUserTurn('ค้นหาคำว่า x', '', 'D:/Demo');
  assert.match(res.text, /หยุดอัตโนมัติ/);
  assert.ok(calls < 30, `calls=${calls}`);
});

test('a missing key is not retried', async () => {
  let calls = 0;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async () => { calls += 1; throw new Error('ไม่มี API Key ที่พร้อมใช้งานใน Pool'); },
    saveSession: async () => {}
  });
  await assert.rejects(vm.sendUserTurn('สวัสดี', '', ''), /API Key/);
  assert.equal(calls, 1);
});
