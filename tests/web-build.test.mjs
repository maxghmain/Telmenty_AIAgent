// ทดสอบการสร้างเว็บ: โครงตั้งต้น การเลือกโมเดล และการตรวจ CSS (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { AgentSessionViewModel } from '../src/viewmodels/AgentSessionViewModel.js';
import { classifyTaskComplexity } from '../src/services/modelRouter.js';
import { findStubFiles, evaluateRewrite } from '../src/services/agentGuards.js';
import { loadProjectSpec, specRequiresApproval, isPlanApproval, missingStack } from '../src/services/projectSpec.js';
import { buildWebIdeationDirective } from '../src/services/webIdeation.js';

const require = createRequire(import.meta.url);
const { buildStarterFiles, findRequiredFramework, KINDS } = require('../electron/webStarter.cjs');

test('every starter links its stylesheet, uses no CDN and escapes the name', () => {
  for (const kind of KINDS) {
    const files = Object.fromEntries(buildStarterFiles({ kind, name: '<img src=x>' }).map((f) => [f.path, f.content]));
    assert.match(files['index.html'], /<link rel="stylesheet" href="\/src\/styles\.css">/);
    assert.doesNotMatch(files['index.html'] + files['src/styles.css'], /(?:src|href)="https?:|@import|url\(https?:/);
    assert.doesNotMatch(files['index.html'], /<img src=x>/);
    assert.match(files['src/styles.css'], /data-theme="dark"/);
  }
});

test('web build writing rounds do not drop to the light model', () => {
  const step = { stepIndex: 2, lastTool: 'read_file' };
  assert.equal(classifyTaskComplexity('ทำหน้าเว็บ', step).tier, 'light');
  assert.notEqual(classifyTaskComplexity('ทำหน้าเว็บ', { ...step, isWebBuild: true }).tier, 'light');
});

test('web research is asked for only when a reference site is named', () => {
  assert.doesNotMatch(buildWebIdeationDirective('ทำเว็บร้านกาแฟ'), /web_search/);
  assert.match(buildWebIdeationDirective('ทำเว็บขายของแบบ Shopee'), /web_search/);
});

test('a page without CSS is not accepted as finished', () => {
  const vm = new AgentSessionViewModel({});
  const logs = [{ tool: 'web_visit', ok: true, args: {}, uiHealth: { cssMissing: true } }];
  assert.match(vm.assessGoalContinuity('ตรวจหน้าจอ', 'เรียบร้อยครับ', logs, 'D:/Demo').reason, /CSS_NOT_LOADED/);
});

const write = (filePath, content) => ({ tool: 'write_file', ok: true, args: { filePath, content } });

test('input placeholders are not unfinished code, real TODO comments are', () => {
  const clean = [write('src/main.js', '<input placeholder="ค้นหา"> // https://via.placeholder.com'), write('a.css', '.qr-placeholder {}')];
  assert.deepEqual(findStubFiles(clean), []);
  assert.deepEqual(findStubFiles([write('a.js', '// TODO: cart')]), ['a.js']);
  assert.deepEqual(findStubFiles([write('a.js', '// TODO: cart'), write('a.js', 'done()')]), []);
});

test('a stylesheet cannot be rewritten over and over, targeted edits still work', () => {
  const call = { tool: 'write_file', args: { filePath: 'src/styles.css' } };
  assert.equal(evaluateRewrite(call, []).blocked, false);
  assert.equal(evaluateRewrite(call, [{ tool: 'scaffold_web', ok: true }]).blocked, true);
  assert.equal(evaluateRewrite(call, [write('src\\styles.css', 'a')]).blocked, true);
  assert.equal(evaluateRewrite({ tool: 'edit_file', args: call.args }, [write('src/styles.css', 'a')]).blocked, false);
});

test('a spec that names a framework wins over the starter', () => {
  assert.equal(findRequiredFramework(['Framework: React Router v7 (SSR)']), 'React Router');
  assert.equal(findRequiredFramework(['ทำเว็บร้านกาแฟ']), '');
});

const SPEC = 'Framework: React Router v7, Tailwind CSS, Drizzle ORM\nห้ามเริ่มเขียนโค้ดจนกว่าจะผ่านขั้นตอนนี้';
const fakeApi = {
  listWorkspaceFiles: async () => [{ type: 'file', path: 'enterprise_directives.md' }, { type: 'file', path: 'README.md' }],
  readWorkspaceFile: async ({ filePath }) => ({ content: filePath.endsWith('directives.md') ? SPEC : '' })
};

test('a spec is loaded only when the chat points at it', async () => {
  const spec = await loadProjectSpec(fakeApi, 'D:/Demo/Shop', ['D:\\Demo\\Shop ทำตามคำสั่ง']);
  assert.deepEqual(spec.files, ['enterprise_directives.md']);
  assert.equal(specRequiresApproval(spec.content), true);
  assert.equal(await loadProjectSpec(fakeApi, 'D:/Demo/Shop', ['สวัสดี']), null);
});

test('Thai approval words are recognised and refusals are not', () => {
  for (const ok of ['อนุมัติ', 'อนุมัติตามแผน', 'แก้ตามแผน', 'Proceed', 'ok']) assert.equal(isPlanApproval(ok), true, ok);
  for (const no of ['ยังไม่อนุมัติ', 'แก้ข้อ 2 ก่อน', 'google']) assert.equal(isPlanApproval(no), false, no);
});

test('missing technologies from the spec are reported', () => {
  assert.deepEqual(missingStack(SPEC, '{"devDependencies":{"vite":"6"}}'), ['React Router', 'Tailwind CSS', 'Drizzle ORM']);
  assert.deepEqual(missingStack(SPEC, '{"dependencies":{"react-router":"7","tailwindcss":"4","drizzle-orm":"1"}}'), []);
});

test('with a gating spec the first turn only plans and never writes, approval unlocks it', async () => {
  const written = [];
  const replies = [
    '{"tool":"write_file","args":{"filePath":"a.js","content":"x"}}',
    'สรุปกฎและแผนงาน รออนุมัติ',
    'รับทราบ'
  ];
  const vm = new AgentSessionViewModel({
    ...fakeApi,
    writeWorkspaceFile: async (p) => { written.push(p.filePath); return { ok: true }; },
    runAgentTurn: async () => ({ text: replies.shift() || 'จบ' })
  });
  await vm.sendUserTurn('D:/Demo/Shop ทำตามคำสั่ง', '', 'D:/Demo/Shop');
  assert.deepEqual(written, []);
  assert.equal(vm.awaitingPlanApproval, true);
  await vm.sendUserTurn('อนุมัติ', '', 'D:/Demo/Shop');
  assert.equal(vm.awaitingPlanApproval, false);
  assert.ok(vm.messages.some((m) => m.planApproved));
});
