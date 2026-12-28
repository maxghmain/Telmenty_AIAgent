// ทดสอบการสร้างเว็บ: โครงตั้งต้น การเลือกโมเดล และการตรวจ CSS (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { AgentSessionViewModel } from '../src/viewmodels/AgentSessionViewModel.js';
import { classifyTaskComplexity } from '../src/services/modelRouter.js';
import { buildWebIdeationDirective } from '../src/services/webIdeation.js';

const require = createRequire(import.meta.url);
const { buildStarterFiles, KINDS } = require('../electron/webStarter.cjs');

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
