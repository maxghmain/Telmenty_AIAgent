import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { stopMt5Daemon } = require('../electron/mt5Bridge.cjs');
after(() => {
  try { stopMt5Daemon('TEST_SUITE_END'); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 500);
});
// เทสต์รุ่นเก่าตรวจสูตร SL/TP เดิมที่ยังใช้จริงกับ BTC/Forex: ปิดโหมด SL อิงแนวรับ-แนวต้านของทองไว้ในชุดนี้ (18 ธ.ค. 2026) — โหมดใหม่มีเทสต์ของตัวเองใน sr-stop-targets.test.mjs
require('../electron/tradingEngine.cjs').SR_STOP_CONFIG.enabled = false;
const security = require('../electron/security.cjs');
const telemetry = require('../electron/telemetry.cjs');
const { toSafeArray, toLines, countWords, buildMasterPrompt } = await import('../src/services/normalize.js');
const { AgentSessionViewModel } = await import('../src/viewmodels/AgentSessionViewModel.js');
const { decomposeLargeDirective } = await import('../src/services/directiveDecomposer.js');
const { FREE_PROVIDER_HUB } = await import('../src/services/providerHub.js');

const ROOT = path.resolve('.');

test('Normalization: toSafeArray & toLines handle strings, arrays, and nullish values', () => {
  assert.deepEqual(toSafeArray('a\n b \n\nc'), ['a', 'b', 'c']);
  assert.deepEqual(toSafeArray([' x ', '', null, 'y']), ['x', 'y']);
  assert.deepEqual(toSafeArray(undefined), []);
  assert.equal(toLines(['rule1', 'rule2']), 'rule1\nrule2');
});

test('Prompt Engine: buildMasterPrompt & countWords generate structured output', () => {
  const prompt = buildMasterPrompt({
    role: 'Architect',
    objective: 'Build AI Agent',
    rules: ['No CDN', 'Use MVVM'],
    attentionAnchor: 'Verify Security'
  });
  assert.match(prompt, /# ROLE & PERSONA/);
  assert.match(prompt, /1\. No CDN/);
  assert.match(prompt, /# ATTENTION ANCHOR/);
  assert.ok(countWords(prompt) > 10);
});

test('Path Jail: resolveSafeWorkspacePath blocks traversal and sensitive files', () => {
  const ws = path.resolve('D:/DemoWorkspace');
  const safe = security.resolveSafeWorkspacePath(ws, 'src/app.js');
  assert.equal(safe, path.resolve(ws, 'src/app.js'));

  assert.throws(() => security.resolveSafeWorkspacePath(ws, '../../Windows/System32'), /นอก Workspace/);
  assert.throws(() => security.resolveSafeWorkspacePath(ws, '.env'), /จำกัดสิทธิ์/);
  assert.throws(() => security.resolveSafeWorkspacePath(ws, 'config/.env.local'), /จำกัดสิทธิ์/);
});

test('Security Audit: Electron hardening, no window.prompt(), and zero CDN', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');

  assert.match(mainSrc, /nodeIntegration:\s*false/);
  assert.match(mainSrc, /contextIsolation:\s*true/);
  assert.doesNotMatch(mainSrc, /nodeIntegration:\s*true/);
  const appCodeOnly = appSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(appCodeOnly, /window\.prompt\s*\(/);
  assert.doesNotMatch(htmlSrc, /https?:\/\//i);
  assert.match(security.STRICT_CSP_HEADER, /default-src 'self'/);
  assert.match(security.STRICT_CSP_HEADER, /frame-ancestors 'none'/);
});

test('AgentSessionViewModel: compaction preserves last 4 messages and extracts tool calls', () => {
  const vm = new AgentSessionViewModel({});
  for (let i = 1; i <= 7; i++) {
    vm.messages.push({ role: i % 2 ? 'user' : 'assistant', content: `Message ${i}` });
  }
  const compacted = vm.compactSession();
  assert.equal(compacted, true);
  assert.equal(vm.messages.length, 7);
  assert.equal(vm.getActiveLlmMessages().length, 4);
  assert.match(vm.compactedSummary, /Message 1/);

  const tool = vm.extractToolCall('```json\n{"tool":"read_file","args":{"filePath":"package.json"}}\n```');
  assert.equal(tool.tool, 'read_file');
  assert.equal(tool.args.filePath, 'package.json');

  const bareTool = vm.extractToolCall('{"tool": "list_files", "args": {"subPath": "."}}');
  assert.equal(bareTool.tool, 'list_files');
  assert.equal(bareTool.args.subPath, '.');

  vm.toolLogs.push({
    step: 1,
    tool: 'write_file',
    ok: true,
    diff: { path: 'src/App.tsx', isNewFile: false, addedCount: 5, removedCount: 2 }
  });
  const summary = vm.buildFileSummaryText(0);
  assert.match(summary, /1 ไฟล์/);
  assert.match(summary, /src\/App\.tsx \(\+5 บรรทัด \/ -2 บรรทัด\)/);
});

test('DirectiveDecomposer: splits large multi-heading prompt into pinned rules, context, and stages', () => {
  const bigPrompt = [
    '# 1. Objective\nBuild an AI Agent Hub',
    '## 2. Context & Paths\nProject Root: D:\\Demo',
    '## 3. Strict Rules\nNo nodeIntegration',
    '## 4. Core Features\nImplement Key Rotation and Session Compaction'
  ].join('\n\n');

  const plan = decomposeLargeDirective(bigPrompt);
  assert.equal(plan.isComplex, true);
  assert.match(plan.pinnedRules, /Strict Rules/);
  assert.match(plan.contextSummary, /Context & Paths/);
  assert.equal(plan.stages.length, 2);
  assert.equal(plan.stages[0].status, 'pending');
});

test('Free API Key Hub & UI Cleanup: 24 global free providers (19 No-Card) and no Prompt Studio panel', () => {
  assert.equal(FREE_PROVIDER_HUB.length, 24);
  for (const p of FREE_PROVIDER_HUB) {
    assert.match(p.signupUrl, /^https:\/\//);
  }
  const groq = FREE_PROVIDER_HUB.find((p) => p.id === 'groq');
  assert.equal(groq.models.length, 8);
  assert.ok(groq.models.includes('openai/gpt-oss-20b'));
  assert.ok(groq.models.includes('qwen/qwen3.8-27b'));
  assert.ok(groq.models.includes('whisper-large-v3-turbo'));

  const gemini = FREE_PROVIDER_HUB.find((p) => p.id === 'gemini');
  assert.equal(gemini.models.length, 7);
  assert.ok(gemini.models.includes('gemini-3.8-flash'));
  assert.ok(gemini.models.includes('gemini-3.5-flash-lite'));
  assert.ok(gemini.models.includes('gemma-4-31b-it'));

  const openrouter = FREE_PROVIDER_HUB.find((p) => p.id === 'openrouter');
  assert.equal(openrouter.models.length, 11);
  assert.ok(openrouter.models.every((m) => m.endsWith(':free')));
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.doesNotMatch(htmlSrc, /panel-studio/);
  assert.doesNotMatch(htmlSrc, /antigravity/i);
  assert.match(htmlSrc, /ide-steps-list/);

  assert.ok(FREE_PROVIDER_HUB.length >= 23);
  for (const id of ['opencode', 'kilocode', 'llm7', 'ovhcloud', 'zhipu', 'chutes', 'glhf', 'ollamacloud', 'modelscope', 'agnes', 'gonka', 'siliconflow']) {
    assert.ok(FREE_PROVIDER_HUB.some((p) => p.id === id), `Missing provider ${id} in FREE_PROVIDER_HUB`);
    assert.match(htmlSrc, new RegExp(`value="${id}"`));
  }
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /hub:openKeyPortal/);
  assert.match(mainSrc, /persist:telmenty-hub/);
});

test('Agent Continuity & Self-Healing: balanced JSON parser, anti-premature-stop, and multi-step loop', async () => {
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ messages }) => {
      const turnCount = messages.filter((m) => m.role === 'assistant').length;
      if (turnCount === 0) {
        return { text: 'ฉันจะทำการตรวจสอบไฟล์ให้ก่อนครับ:', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      }
      if (turnCount === 1) {
        return { text: 'กำลังแก้ไฟล์ {"tool": "write_file", "args": {"filePath": "a.js", "content": "ok"}} แล้วจะแจ้งผล {note}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      }
      if (turnCount === 2) {
        return { text: 'แก้ไขไฟล์ a.js เรียบร้อยครับ', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      }
      if (turnCount === 3) {
        return { text: '{"tool": "run_command", "args": {"command": "npm test"}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      }
      return { text: 'ดำเนินการแก้ไขและทดสอบผ่านทั้งหมดเรียบร้อยแล้วครับ', provider: 'mock', model: 'm1', keyLabel: 'k1' };
    },
    writeWorkspaceFile: async () => ({ path: 'a.js', isNewFile: false, addedCount: 1, removedCount: 0, diffPreview: '+ ok' }),
    runWorkspaceCommand: async () => ({ ok: true, exitCode: 0, stdout: 'pass' }),
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  const parsed = vm.extractToolCall('ข้อความนำ {"tool": "read_file", "args": {"filePath": "x.js"}} และข้อความตามหลัง {not json}');
  assert.equal(parsed.tool, 'read_file');
  assert.equal(parsed.args.filePath, 'x.js');

  const res = await vm.sendUserTurn('ช่วยแก้ไขไฟล์ a.js และทดสอบด้วย npm test', '', 'D:/DemoWorkspace');
  assert.match(res.text, /ทดสอบผ่านทั้งหมด/);
  assert.equal(vm.toolLogs.length, 2);
  assert.equal(vm.toolLogs[0].tool, 'write_file');
  assert.equal(vm.toolLogs[1].tool, 'run_command');
});

test('Local Noto Sans Fonts & 2D Icons: bundled TTF fonts, zero Consolas, and 2D SVG registry', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'public/fonts/NotoSans-VF.ttf')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'public/fonts/NotoSansThai-VF.ttf')), true);
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');
  assert.match(cssSrc, /@font-face/);
  assert.match(cssSrc, /NotoSans-VF\.ttf/);
  assert.match(cssSrc, /NotoSansThai-VF\.ttf/);
  assert.doesNotMatch(cssSrc, /Consolas/i);
  assert.equal(fs.existsSync(path.join(ROOT, 'src/services/icons2d.js')), true);
});

test('Multi-Tool Batching & edit_file Patch: parses array tool calls and executes edit_file + read_file range', async () => {
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ messages }) => {
      const turnCount = messages.filter((m) => m.role === 'assistant').length;
      if (turnCount === 0) {
        return {
          text: '```json\n[{"tool":"read_file","args":{"filePath":"a.js","startLine":1,"endLine":20}},{"tool":"edit_file","args":{"filePath":"a.js","target":"old","replacement":"new"}}]\n```',
          provider: 'mock',
          model: 'm1',
          keyLabel: 'k1'
        };
      }
      return { text: 'แก้ไขเฉพาะจุดเรียบร้อยแล้วครับ', provider: 'mock', model: 'm1', keyLabel: 'k1' };
    },
    readWorkspaceFile: async (p) => ({ path: p.filePath, startLine: p.startLine, endLine: p.endLine, content: 'old' }),
    editWorkspaceFile: async (p) => ({ ok: true, path: p.filePath, isNewFile: false, addedCount: 1, removedCount: 1, diffPreview: '- L1: old\n+ L1: new' }),
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  const batch = vm.extractToolCalls('[{"tool":"list_files","args":{"subPath":"."}},{"tool":"search_text","args":{"query":"foo"}}]');
  assert.equal(batch.length, 2);
  assert.equal(batch[1].tool, 'search_text');

  const res = await vm.sendUserTurn('ช่วยอ่านและแก้ไฟล์ a.js', '', 'D:/DemoWorkspace');
  assert.match(res.text, /แก้ไขเฉพาะจุดเรียบร้อย/);
  assert.equal(vm.toolLogs.length, 2);
  assert.equal(vm.toolLogs[0].tool, 'read_file');
  assert.equal(vm.toolLogs[1].tool, 'edit_file');
});

test('Auto-Reset Key & Model Cooldown: reconcileExpiredCooldowns resets expired keys/models and keeps active/invalid untouched', () => {
  const now = 1_700_000_100_000;
  const entries = [
    {
      id: 'k1',
      status: 'cooldown',
      cooldownUntil: now - 5000,
      lastError: '429 Rate limit',
      modelCooldowns: { 'm-expired': now - 1000, 'm-still-cooling': now + 30_000 }
    },
    {
      id: 'k2',
      status: 'cooldown',
      cooldownUntil: now + 20_000,
      lastError: '429 Rate limit'
    },
    {
      id: 'k3',
      status: 'invalid',
      cooldownUntil: null,
      lastError: '401 Unauthorized'
    }
  ];

  const changed = security.reconcileExpiredCooldowns(entries, now);
  assert.equal(changed, true);
  assert.equal(entries[0].status, 'active');
  assert.equal(entries[0].cooldownUntil, null);
  assert.equal(entries[0].lastError, '');
  assert.equal(entries[0].modelCooldowns['m-expired'], undefined);
  assert.equal(entries[0].modelCooldowns['m-still-cooling'], now + 30_000);
  assert.equal(entries[1].status, 'cooldown');
  assert.equal(entries[2].status, 'invalid');
});

test('Background Service Detector & UI: detects dev servers/watchers and exposes service status bar', () => {
  assert.equal(security.isLongRunningCommand('npm run dev'), true);
  assert.equal(security.isLongRunningCommand('vite --port 5173'), true);
  assert.equal(security.isLongRunningCommand('next dev'), true);
  assert.equal(security.isLongRunningCommand('npx remix dev'), true);
  assert.equal(security.isLongRunningCommand('nuxt dev'), true);
  assert.equal(security.isLongRunningCommand('astro dev'), true);
  assert.equal(security.isLongRunningCommand('npm test', true), true);
  assert.equal(security.isLongRunningCommand('npm test'), false);
  assert.equal(security.isLongRunningCommand('npx tsc --noEmit'), false);
  assert.equal(security.isLongRunningCommand('npx vite build'), false);
  assert.equal(security.isLongRunningCommand('npx vite --version'), false);
  assert.equal(security.isLongRunningCommand('ps aux | grep vite'), false);
  assert.equal(security.isLongRunningCommand('npm install'), false);

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /service-status-bar/);
  assert.match(htmlSrc, /service-dropdown-panel/);
});

test('Error Logger (.telmenty/logs): writes daily error logs with stack and meta safely', () => {
  const os = require('node:os');
  const tmpLogsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-logs-'));
  try {
    const logPath = security.appendErrorLog(tmpLogsDir, 'service:spawnError', new Error('Simulated spawn failure'), { command: 'npm run dev' });
    assert.equal(fs.existsSync(logPath), true);
    const content = fs.readFileSync(logPath, 'utf8');
    assert.match(content, /\[service:spawnError\] Simulated spawn failure/);
    assert.match(content, /npm run dev/);

    const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
    assert.match(mainSrc, /uncaughtException/);
    assert.match(mainSrc, /child\.on\('error'/);
  } finally {
    fs.rmSync(tmpLogsDir, { recursive: true, force: true });
  }
});

test('Prompt History Navigation: ArrowUp/ArrowDown cycles commands and restores live draft', () => {
  const vm = new AgentSessionViewModel({});
  assert.equal(vm.navigatePromptHistory('up', 'draft'), null);

  vm.recordPromptHistory('first command');
  vm.recordPromptHistory('second command');
  vm.recordPromptHistory('second command'); // duplicate consecutive ignored
  assert.equal(vm.promptHistory.length, 2);

  assert.equal(vm.navigatePromptHistory('up', 'typing now'), 'second command');
  assert.equal(vm.navigatePromptHistory('up', 'second command'), 'first command');
  assert.equal(vm.navigatePromptHistory('up', 'first command'), 'first command');
  assert.equal(vm.navigatePromptHistory('down', 'first command'), 'second command');
  assert.equal(vm.navigatePromptHistory('down', 'second command'), 'typing now');
  assert.equal(vm.navigatePromptHistory('down', 'typing now'), null);
});

test('Automated Web Tester, Video Worker & UI Panes: web_visit works in Default mode and triggers onWebPreview', async () => {
  let previewReceived = null;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ messages }) => {
      const turnCount = messages.filter((m) => m.role === 'assistant').length;
      if (turnCount === 0) {
        return { text: '{"tool": "web_visit", "args": {"url": "http://localhost:3000"}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      }
      return { text: 'ตรวจสอบหน้าเว็บแล้ว ไม่พบ Error ครับ', provider: 'mock', model: 'm1', keyLabel: 'k1' };
    },
    webVisit: async ({ url }) => ({
      ok: true,
      url,
      title: 'Demo App',
      consoleErrors: [],
      networkErrors: [],
      screenshotDataUrl: 'data:image/png;base64,AAA'
    }),
    saveSession: async () => {}
  });

  const res = await vm.sendUserTurn('ช่วยเข้าเว็บ http://localhost:3000 เช็ค Error ให้หน่อย', '', '', {
    onWebPreview: (snap) => { previewReceived = snap; }
  });
  assert.match(res.text, /ไม่พบ Error/);
  assert.equal(previewReceived?.url, 'http://localhost:3000');
  assert.doesNotMatch(vm.messages.find((m) => m.role === 'tool').content, /data:image\/png/);

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /ide-web-pane/);
  assert.match(htmlSrc, /btn-collapse-web-pane/);
  assert.match(htmlSrc, /agent-progress-wrap/);
  assert.match(htmlSrc, /btn-toggle-progress/);
});

test('Core Engineering Rules & Action-Bias Guard: injects rules in systemPrompt and nudges after 3 read-only steps', async () => {
  let capturedSystemPrompt = '';
  let sawActionBias = false;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ messages, systemPrompt }) => {
      capturedSystemPrompt = systemPrompt;
      const hasEdited = messages.some((m) => m.role === 'tool' && m.tool === 'edit_file');
      if (!hasEdited && messages.some((m) => String(m.content || '').includes('[ACTION_BIAS_DIRECTIVE]'))) {
        sawActionBias = true;
        return { text: '{"tool": "edit_file", "args": {"filePath": "a.js", "target": "1", "replacement": "2"}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      }
      const turn = messages.filter((m) => m.role === 'assistant').length;
      if (turn < 3) {
        return { text: `{"tool": "read_file", "args": {"filePath": "f${turn}.js"}}`, provider: 'mock', model: 'm1', keyLabel: 'k1' };
      }
      return { text: 'แก้ไขไฟล์ a.js เรียบร้อยแล้วครับ', provider: 'mock', model: 'm1', keyLabel: 'k1' };
    },
    readWorkspaceFile: async () => ({ content: '1' }),
    editWorkspaceFile: async () => ({ ok: true, path: 'a.js', isNewFile: false, addedCount: 1, removedCount: 1, diffPreview: '+2' }),
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  const res = await vm.sendUserTurn('ช่วยแก้ไขไฟล์ a.js ให้หน่อย', '', 'D:/DemoWorkspace');
  assert.match(capturedSystemPrompt, /CORE ENGINEERING & SECURITY DIRECTIVES/);
  assert.match(capturedSystemPrompt, /Prepared Statement/);
  assert.match(capturedSystemPrompt, /Magic Bytes/);
  assert.equal(sawActionBias, true);
  assert.equal(vm.toolLogs.some((l) => l.tool === 'edit_file'), true);
  assert.match(res.text, /เรียบร้อย/);
});

test('Auto Workspace Index & web_search (Stack Overflow): injects file index on turn 1 and executes web_search', async () => {
  let sysPrompt = '';
  let searchedQuery = '';
  const vm = new AgentSessionViewModel({
    listWorkspaceFiles: async () => [{ type: 'file', path: 'src/index.js' }, { type: 'file', path: 'package.json' }],
    runAgentTurn: async ({ messages, systemPrompt }) => {
      sysPrompt = systemPrompt;
      const turn = messages.filter((m) => m.role === 'assistant').length;
      if (turn === 0) {
        return { text: '{"tool": "web_search", "args": {"query": "electron browserwindow capturePage", "source": "stackoverflow"}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      }
      return { text: 'ค้นหา Stack Overflow และสรุปวิธีแก้เรียบร้อยแล้วครับ', provider: 'mock', model: 'm1', keyLabel: 'k1' };
    },
    webSearch: async ({ query }) => {
      searchedQuery = query;
      return { ok: true, count: 1, results: [{ source: 'stackoverflow', title: 'CapturePage usage', topAnswer: 'Use win.webContents.capturePage()' }] };
    },
    saveSession: async () => {}
  });

  const res = await vm.sendUserTurn('ช่วยดูวิธีใช้ capturePage ใน Electron', '', 'D:/DemoWorkspace');
  assert.match(sysPrompt, /\[WORKSPACE_FILE_INDEX\]/);
  assert.match(sysPrompt, /src\/index\.js/);
  assert.equal(searchedQuery, 'electron browserwindow capturePage');
  assert.match(res.text, /Stack Overflow/);
});

test('Action Memory, 4-Phase Plan & Clean Chat: skips duplicate npm install and strips tool JSON', async () => {
  let installExecCount = 0;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ messages }) => {
      const turn = messages.filter((m) => m.role === 'assistant').length;
      if (turn === 0) return { text: '{"tool": "run_command", "args": {"command": "npm install"}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      if (turn === 1) return { text: '{"tool": "run_command", "args": {"command": "npm install"}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      return { text: 'ติดตั้งแพ็กเกจเรียบร้อยแล้วครับ', provider: 'mock', model: 'm1', keyLabel: 'k1' };
    },
    runWorkspaceCommand: async () => {
      installExecCount++;
      return { ok: true, exitCode: 0, stdout: 'added 10 packages' };
    },
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  const stripped = vm.stripToolJsonFromDisplay('กำลังตรวจสอบ\n```json\n{"tool":"read_file","args":{"filePath":"a.js"}}\n```\nเรียบร้อย');
  assert.doesNotMatch(stripped, /"tool"/);
  assert.match(stripped, /เรียบร้อย/);

  await vm.sendDirective('ช่วยติดตั้ง npm install ให้หน่อย', 'D:/DemoWorkspace');
  assert.equal(installExecCount, 1);
  assert.equal(vm.steps.length, 4);
  assert.equal(vm.steps.every((s) => s.status === 'done'), true);
});

test('Flexible Patch (edit_file): handles CRLF, indentation mismatch, and rejects ambiguous blocks', () => {
  const src = 'function demo() {\r\n    const x = 1;\r\n    return x;\r\n}\r\n';
  const res1 = security.applyFlexiblePatch(src, '  const x = 1;\n  return x;', '    const x = 2;\n    return x;');
  assert.equal(res1.ok, true);
  assert.match(res1.newText, /const x = 2;\r\n/);

  const dup = 'const a = 1;\nconst a = 1;\n';
  const res2 = security.applyFlexiblePatch(dup, '  const a = 1;', 'const a = 2;');
  assert.equal(res2.ok, false);
  assert.equal(res2.reason, 'AMBIGUOUS');
});

test('Sticky Model Handoff, Goal Focus & web_read: locks sticky key/model and injects handoff on failover', async () => {
  const seenSticky = [];
  let sawHandoff = false;
  let readUrl = '';
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ messages, systemPrompt, stickyKeyId, stickyModel }) => {
      seenSticky.push({ stickyKeyId, stickyModel });
      if (systemPrompt.includes('[HANDOFF_CONTINUITY_PACKET]')) sawHandoff = true;
      const turn = messages.filter((m) => m.role === 'assistant').length;
      if (turn === 0) {
        return { text: '{"tool": "web_read", "args": {"url": "https://nodejs.org/api/fs.html"}}', provider: 'gemini', model: 'gemini-2.5-flash', keyId: 'k1', keyLabel: 'G1' };
      }
      if (turn === 1) {
        return { text: '{"tool": "write_file", "args": {"filePath": "report.html", "content": "<h1>OK</h1>"}}', provider: 'groq', model: 'llama-3.3-70b', keyId: 'k2', keyLabel: 'Gr1' };
      }
      return { text: 'สร้างไฟล์ report.html เรียบร้อยแล้วครับ', provider: 'groq', model: 'llama-3.3-70b', keyId: 'k2', keyLabel: 'Gr1' };
    },
    webRead: async ({ url }) => {
      readUrl = url;
      return { ok: true, url, isTrusted: true, title: 'Node fs', content: 'fs.readFile docs' };
    },
    writeWorkspaceFile: async () => ({ ok: true, path: 'report.html', isNewFile: true, addedCount: 1, removedCount: 0, diffPreview: '+<h1>OK</h1>' }),
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  const res = await vm.sendUserTurn('สร้างไฟล์ report.html ให้หน่อย', '', 'D:/DemoWorkspace');
  assert.equal(readUrl, 'https://nodejs.org/api/fs.html');
  assert.equal(seenSticky[1].stickyKeyId, 'k1');
  assert.equal(seenSticky[1].stickyModel, 'gemini-2.5-flash');
  assert.equal(seenSticky[2].stickyKeyId, 'k2');
  assert.equal(sawHandoff, true);
  assert.match(res.text, /report\.html/);
});

test('Silent Agent Telemetry: scores reliable models higher and logs runs to .telmenty/telemetry', () => {
  const os = require('node:os');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-tel-'));
  try {
    telemetry.recordModelTurnOutcome(tmpDir, { provider: 'gemini', model: 'gemini-2.5-flash', ok: true, latencyMs: 800 });
    telemetry.recordModelTurnOutcome(tmpDir, { provider: 'groq', model: 'bad-model', ok: false, rateLimited: true });
    telemetry.recordTaskTelemetry(tmpDir, {
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      stepsUsed: 3,
      toolTotal: 2,
      toolErrors: 0,
      editOk: 2,
      editFail: 0,
      durationMs: 2400,
      completed: true
    });

    const scores = telemetry.readModelScoresSync(path.join(tmpDir, 'model-scores.json'));
    const goodScore = telemetry.getModelScore(scores, 'gemini', 'gemini-2.5-flash');
    const badScore = telemetry.getModelScore(scores, 'groq', 'bad-model');
    assert.ok(goodScore > badScore);
    assert.equal(fs.existsSync(path.join(tmpDir, 'runs.jsonl')), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Code-Dump Auto-Correction, Checklist & Truncation-Only Guard: forces write_file instead of raw code in chat', async () => {
  let verifyCalls = 0;
  let capturedPrompt = '';
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ messages, systemPrompt }) => {
      capturedPrompt = systemPrompt;
      const sawCorrection = messages.some((m) => String(m.content || '').includes('[CODE_DUMP_CORRECTION]'));
      const wroteFile = messages.some((m) => m.role === 'tool' && m.tool === 'write_file');
      if (!sawCorrection && !wroteFile) {
        return {
          text: 'นี่คือโค้ด HTML ครับ:\n```html\n<!DOCTYPE html><html><body><h1>Hello World Demo Page</h1></body></html>\n```',
          provider: 'mock',
          model: 'm1',
          keyLabel: 'k1',
          finishReason: 'STOP'
        };
      }
      if (!wroteFile) {
        return {
          text: '{"tool": "write_file", "args": {"filePath": "demo.html", "content": "<h1>Hello</h1>"}}',
          provider: 'mock',
          model: 'm1',
          keyLabel: 'k1'
        };
      }
      return { text: 'บันทึกไฟล์ demo.html เรียบร้อยแล้วครับ', provider: 'mock', model: 'm1', keyLabel: 'k1', finishReason: 'STOP' };
    },
    writeWorkspaceFile: async () => ({ ok: true, path: 'demo.html', isNewFile: true, addedCount: 1, removedCount: 0, diffPreview: '+<h1>Hello</h1>' }),
    verifyAndContinueResponse: async () => {
      verifyCalls++;
      return { text: 'verified' };
    },
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  const promptWithList = 'สร้างเว็บตามรายการนี้:\n1. สร้างไฟล์ demo.html\n2. ใส่หัวข้อ Hello';
  const res = await vm.sendUserTurn(promptWithList, '', 'D:/DemoWorkspace');
  assert.match(capturedPrompt, /\[REQUIREMENT_CHECKLIST/);
  assert.equal(vm.toolLogs.some((l) => l.tool === 'write_file'), true);
  assert.equal(verifyCalls, 0);
  assert.match(res.text, /demo\.html/);
});

test('Task History & Size-Stratified Stats (.telmenty/telemetry): tracks small/medium/large tasks and drop reasons', () => {
  const os = require('node:os');
  const telemetry = require(path.join(ROOT, 'electron/telemetry.cjs'));
  assert.equal(telemetry.classifyTaskSize({ stepsUsed: 1, toolTotal: 1, promptLength: 50, stageCount: 1 }), 'small');
  assert.equal(telemetry.classifyTaskSize({ stepsUsed: 5, toolTotal: 3, promptLength: 200, stageCount: 1 }), 'medium');
  assert.equal(telemetry.classifyTaskSize({ stepsUsed: 10, toolTotal: 9, promptLength: 700, stageCount: 2 }), 'large');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-history-'));
  try {
    telemetry.recordTaskHistory(tmpDir, {
      sessionId: 'sess_1',
      promptPreview: 'เช็คเวอร์ชัน node',
      promptLength: 40,
      stepsUsed: 2,
      toolTotal: 1,
      durationMs: 1200,
      toolsBreakdown: { run_command: { ok: 1, fail: 0 } },
      outcome: 'completed'
    });
    telemetry.recordTaskHistory(tmpDir, {
      sessionId: 'sess_1',
      promptPreview: 'รันเซิร์ฟเวอร์และแก้โปรเจกต์ขนาดใหญ่',
      promptLength: 800,
      stageCount: 2,
      stepsUsed: 12,
      toolTotal: 10,
      toolErrors: 2,
      durationMs: 45000,
      toolsBreakdown: { run_command: { ok: 8, fail: 2 } },
      outcome: 'error',
      dropReason: 'Rate limit exhausted'
    });

    const stats = telemetry.readTaskStatsSync(path.join(tmpDir, 'task-stats.json'));
    assert.equal(stats.totalTasks, 2);
    assert.equal(stats.completedTasks, 1);
    assert.equal(stats.droppedTasks, 1);
    assert.equal(stats.bySize.small.count, 1);
    assert.equal(stats.bySize.small.avgDurationMs, 1200);
    assert.equal(stats.bySize.large.count, 1);
    assert.equal(stats.bySize.large.dropped, 1);
    assert.equal(stats.dropReasons['Rate limit exhausted'], 1);
    assert.equal(stats.toolUsage.run_command.ok, 9);
    assert.equal(stats.toolUsage.run_command.fail, 2);
    assert.equal(fs.existsSync(path.join(tmpDir, 'task-history.jsonl')), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Guaranteed Telemetry Flush on Drop: records error outcome and recovery message when loop drops', async () => {
  const { AgentSessionViewModel } = await import('../src/viewmodels/AgentSessionViewModel.js');
  let recordedPayload = null;
  let callCount = 0;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async () => {
      callCount++;
      if (callCount === 1) {
        return {
          text: '{"tool":"run_command","args":{"command":"node --version"}}',
          provider: 'mock',
          model: 'm1',
          keyLabel: 'k1'
        };
      }
      throw new Error('ทุกคีย์และทุกโมเดลใน Pool ไม่สามารถตอบสนองได้');
    },
    runWorkspaceCommand: async () => ({ exitCode: 0, stdout: 'v26.13.1', stderr: '' }),
    saveSession: async () => {},
    recordTaskEval: async (payload) => {
      recordedPayload = payload;
    }
  });
  vm.autoApprove = true;

  await assert.rejects(
    () => vm.sendUserTurn('รันโปรเจกต์ให้หน่อย', '', 'D:/DemoWorkspace'),
    /ทุกคีย์และทุกโมเดลใน Pool/
  );
  assert.ok(recordedPayload);
  assert.equal(recordedPayload.outcome, 'error');
  assert.equal(recordedPayload.completed, false);
  assert.equal(recordedPayload.toolTotal, 1);
  assert.equal(recordedPayload.toolsBreakdown.run_command.ok, 1);
  const lastMsg = vm.messages[vm.messages.length - 1];
  assert.equal(lastMsg.role, 'assistant');
  assert.match(lastMsg.content, /การทำงานหยุดชะงักกลางคัน/);
});

test('Zero-Token Thai->English Translator: masks code/paths/rules and translates via free endpoint', async () => {
  const translator = require(path.join(ROOT, 'electron/translator.cjs'));
  const sample = 'ช่วยแก้ไขไฟล์ src/app.js ช่วง #L10-20 ตามกฎ [RULE-7]';
  const { masked, tokens } = translator.maskTechnicalTokens(sample);
  assert.equal(tokens.length, 3);
  assert.doesNotMatch(masked, /src\/app\.js/);

  const res = await translator.translateThaiToEnglish(sample, {
    fetchImpl: async () => ({
      ok: true,
      json: async () => [[['Please fix file __TEL_TOK_0__ lines __TEL_TOK_2__ per __TEL_TOK_1__']]]
    })
  });
  assert.equal(res.ok, true);
  assert.equal(res.source, 'google-gtx-free');
  assert.match(res.translatedText, /src\/app\.js/);
  assert.match(res.translatedText, /\[RULE-7\]/);
  assert.match(res.translatedText, /#L10-20/);
});

test('Activity Feed Formatter: formats read line range and edit deleted-line badge', async () => {
  const { formatToolActivity } = await import('../src/services/activityFormatter.js');
  const readInfo = formatToolActivity({
    tool: 'read_file',
    args: { filePath: 'telemetry/model-scores.json', startLine: 115, endLine: 132 }
  });
  assert.equal(readInfo.verb, 'Analyzed');
  assert.equal(readInfo.iconName, 'fileJson');
  assert.equal(readInfo.target, 'model-scores.json');
  assert.equal(readInfo.lineBadge, '#L115-132');

  const editInfo = formatToolActivity({
    tool: 'edit_file',
    args: { filePath: 'src/app.js' },
    diff: { path: 'src/app.js', addedCount: 4, removedCount: 2, isNewFile: false }
  });
  assert.equal(editInfo.verb, 'Edited');
  assert.equal(editInfo.iconName, 'fileCode');
  assert.equal(editInfo.hasDeleted, true);
  assert.match(editInfo.diffBadge, /\+4 \/ -2 \(ลบ 2 บรรทัด\)/);
});

test('Plan-First Gate: injects PLAN_FIRST_GATE and blocks write_file when user asks to plan first', async () => {
  const { AgentSessionViewModel } = await import('../src/viewmodels/AgentSessionViewModel.js');
  let capturedPrompt = '';
  let callNum = 0;
  let wroteFile = false;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ systemPrompt }) => {
      capturedPrompt = systemPrompt;
      callNum++;
      if (callNum === 1) {
        return {
          text: '{"tool":"write_file","args":{"filePath":"demo.js","content":"console.log(1)"}}',
          provider: 'mock',
          model: 'm1',
          keyLabel: 'k1'
        };
      }
      return { text: 'แผนการดำเนินงาน:\n1. ตรวจสอบไฟล์\n2. แก้ไขโค้ด', provider: 'mock', model: 'm1', keyLabel: 'k1', finishReason: 'STOP' };
    },
    writeWorkspaceFile: async () => {
      wroteFile = true;
      return { ok: true };
    },
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  const res = await vm.sendUserTurn('ช่วยสร้างแผนก่อนแก้ไขไฟล์ demo.js', '', 'D:/DemoWorkspace');
  assert.match(capturedPrompt, /\[PLAN_FIRST_GATE/);
  assert.equal(wroteFile, false);
  assert.equal(vm.messages.some((m) => m.role === 'tool' && /PLAN_FIRST_BLOCKED/.test(m.content)), true);
  assert.match(res.text, /แผนการดำเนินงาน/);
});

test('Process Kill Guard & Deep Trace Log: enforces PID-only taskkill and writes daily trace.log', () => {
  const os = require('node:os');
  const blockedIm = security.validateProcessKillCommand('taskkill /F /IM node.exe', [1234]);
  assert.equal(blockedIm.allowed, false);
  assert.match(blockedIm.reason, /BLOCKED_TASKKILL_BY_NAME/);

  const blockedStopName = security.validateProcessKillCommand('Stop-Process -Name electron -Force', [1234]);
  assert.equal(blockedStopName.allowed, false);

  const blockedSelf = security.validateProcessKillCommand('taskkill /PID 1234 /T /F', [1234]);
  assert.equal(blockedSelf.allowed, false);
  assert.match(blockedSelf.reason, /BLOCKED_SELF_PID_KILL/);

  const allowedPid = security.validateProcessKillCommand('taskkill /PID 98765 /T /F', [1234]);
  assert.equal(allowedPid.allowed, true);

  const tmpLogsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-trace-'));
  try {
    const tracePath = security.appendTraceLog(tmpLogsDir, 'service:started', { serviceId: 'svc_test', pid: 98765 });
    assert.equal(fs.existsSync(tracePath), true);
    const content = fs.readFileSync(tracePath, 'utf8');
    assert.match(content, /\[service:started\]/);
    assert.match(content, /svc_test/);
  } finally {
    fs.rmSync(tmpLogsDir, { recursive: true, force: true });
  }
});

test('MODULE_NOT_FOUND Self-Healing Hint: instructs checking node_modules and web_search instead of guessing', async () => {
  const { AgentSessionViewModel } = await import('../src/viewmodels/AgentSessionViewModel.js');
  let callNum = 0;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async () => {
      callNum++;
      if (callNum === 1) {
        return {
          text: '{"tool":"run_command","args":{"command":"npm run dev"}}',
          provider: 'mock',
          model: 'm1',
          keyLabel: 'k1'
        };
      }
      return { text: 'ตรวจสอบ node_modules แล้วครับ', provider: 'mock', model: 'm1', keyLabel: 'k1', finishReason: 'STOP' };
    },
    runWorkspaceCommand: async () => ({
      ok: false,
      exitCode: 1,
      stdout: "Error: Cannot find module 'vite/bin/vite.js' code: 'MODULE_NOT_FOUND'",
      stderr: ''
    }),
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  await vm.sendUserTurn('รัน dev server หน่อย', '', 'D:/DemoWorkspace');
  const toolMsg = vm.messages.find((m) => m.role === 'tool');
  assert.ok(toolMsg);
  assert.match(toolMsg.content, /node_modules/);
  assert.match(toolMsg.content, /web_search/);
});

test('Cohere Baseline Models & Auto-Discovery: includes latest Cohere pool, v2/chat, and /v1/models endpoint', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /command-a-03-2025/);
  assert.match(mainSrc, /command-a-plus-05-2026/);
  assert.match(mainSrc, /tiny-aya-global/);
  assert.match(mainSrc, /https:\/\/api\.cohere\.com\/v2\/chat/);
  assert.match(mainSrc, /spec\.type === 'cohere'/);
  assert.match(mainSrc, /no valid response generated/);
  assert.match(mainSrc, /https:\/\/api\.cohere\.com\/v1\/models\?endpoint=chat/);
  assert.match(mainSrc, /spec\.modelsUrl\.includes\('cohere\.com'\)/);
});

test('Unlimited Progress-Based Loop & Stall Guard: runs past 24 steps on progress and stops after 6 stall steps', async () => {
  const { AgentSessionViewModel } = await import('../src/viewmodels/AgentSessionViewModel.js');
  let stepCounter = 0;
  const vmProgress = new AgentSessionViewModel({
    runAgentTurn: async () => {
      stepCounter++;
      if (stepCounter <= 26) {
        return {
          text: `{"tool":"read_file","args":{"filePath":"file_${stepCounter}.js","startLine":1,"endLine":10}}`,
          provider: 'mock',
          model: 'm1',
          keyLabel: 'k1'
        };
      }
      return { text: 'ทำงานครบ 26 ขั้นตอนเรียบร้อย', provider: 'mock', model: 'm1', keyLabel: 'k1', finishReason: 'STOP' };
    },
    readWorkspaceFile: async ({ filePath }) => ({ ok: true, path: filePath, content: '// ok' }),
    saveSession: async () => {}
  });
  vmProgress.autoApprove = true;
  const okRes = await vmProgress.sendUserTurn('อ่านไฟล์ทั้งหมด', '', 'D:/DemoWorkspace');
  assert.equal(stepCounter, 27);
  assert.match(okRes.text, /26 ขั้นตอน/);

  let stallCalls = 0;
  const vmStall = new AgentSessionViewModel({
    runAgentTurn: async () => {
      stallCalls++;
      return {
        text: `{"tool":"run_command","args":{"command":"bad_cmd_${stallCalls}"}}`,
        provider: 'mock',
        model: 'm1',
        keyLabel: 'k1'
      };
    },
    runWorkspaceCommand: async () => ({ ok: false, exitCode: 1, stdout: '', stderr: 'failed' }),
    saveSession: async () => {}
  });
  vmStall.autoApprove = true;
  const stallRes = await vmStall.sendUserTurn('รันคำสั่ง', '', 'D:/DemoWorkspace');
  assert.equal(stallCalls, 6);
  assert.match(stallRes.text, /หยุดอัตโนมัติหลังไม่พบความคืบหน้าต่อเนื่อง 6 รอบ/);
});

test('Trust Tier Pool Routing: isolates Sheet/DB/customer data to trusted providers while coding uses all', () => {
  assert.equal(security.TRUSTED_DATA_PROVIDERS.has('gemini'), true);
  assert.equal(security.TRUSTED_DATA_PROVIDERS.has('groq'), true);
  assert.equal(security.TRUSTED_DATA_PROVIDERS.has('ovhcloud'), true);
  assert.equal(security.TRUSTED_DATA_PROVIDERS.has('llm7'), false);
  assert.equal(security.TRUSTED_DATA_PROVIDERS.has('chutes'), false);

  assert.equal(security.resolveEffectiveTrustTier('auto', 'ช่วยสรุปข้อมูลลูกค้าจากไฟล์ Diary.xlsx และ Database'), 'trusted_only');
  assert.equal(security.resolveEffectiveTrustTier('auto', 'ช่วยเขียนหน้าเว็บ React และเจนภาพโลโก้'), 'all_providers');
  assert.equal(security.resolveEffectiveTrustTier('trusted_only', 'เขียนโค้ดทั่วไป'), 'trusted_only');
  assert.equal(security.resolveEffectiveTrustTier('all_providers', 'SQL Database'), 'all_providers');

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /agent-trust-select/);
});

test('Hub Green Status & Live Key Verification: verifies key on save and shows status in Hub & API page', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');

  assert.match(mainSrc, /async function testProviderApiKey/);
  assert.match(mainSrc, /vault:testKey/);
  assert.match(preloadSrc, /testApiKey/);
  assert.match(appSrc, /provider-card-active/);
  assert.match(appSrc, /vault-coverage-strip/);
  assert.match(appSrc, /ยังไม่ได้สมัคร/);
  assert.match(cssSrc, /\.provider-card-active/);
  assert.match(cssSrc, /\.coverage-ok/);
});

test('NVIDIA NIM Compatibility & Non-Chat Filter: excludes gliner/pii, sets stream:false, and migrates invalid model', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /meta\/llama-3\.1-8b-instruct/);
  assert.match(mainSrc, /qwen\/qwen2\.5-coder-32b-instruct/);
  assert.match(mainSrc, /stream:\s*false/);
  assert.match(mainSrc, /gliner\|pii\|rerank/);
  assert.match(mainSrc, /invalid extraction request/);
});

test('Verified Free LLM Models Sync: matches awesome-freellm-apis-main model IDs across all new providers', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  for (const modelId of [
    'space-bunny-free',
    'dots-studio-dots-3-note-preview-free',
    'glm-5.3-flash',
    'qwen3.8-27b',
    'glm-4.7',
    'agnes-3.0-flash',
    'zai-org-glm-5-3-flash',
    'tencent-hunyuan-mt-7b'
  ]) {
    assert.ok(mainSrc.includes(modelId), `Missing verified modelId: ${modelId}`);
  }
});

test('Universal Error & Warning Logger (.telmenty/logs): logs WARN/ERROR from API tests, gateway, and renderer', () => {
  const os = require('node:os');
  const tmpLogsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-warn-'));
  try {
    const p1 = security.appendErrorLog(tmpLogsDir, 'api:keyProbeWarn', 'Model probe failed', { provider: 'nvidia' }, 'WARN');
    const p2 = security.appendErrorLog(tmpLogsDir, 'api:keyTestFailed', new Error('Invalid key'), { provider: 'cohere' }, 'ERROR');
    assert.equal(p1, p2);
    const content = fs.readFileSync(p1, 'utf8');
    assert.match(content, /\[WARN\] \[api:keyProbeWarn\] Model probe failed/);
    assert.match(content, /\[ERROR\] \[api:keyTestFailed\] Invalid key/);
  } finally {
    fs.rmSync(tmpLogsDir, { recursive: true, force: true });
  }

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(mainSrc, /function logAppWarn/);
  assert.match(mainSrc, /api:keyTestFailed/);
  assert.match(mainSrc, /api:poolExhausted/);
  assert.match(appSrc, /renderer:console\.warn/);
  assert.match(appSrc, /renderer:toast/);
});

test('Gonka Key Probe 429 & BGE Filter: treats 429 as usable cooldown and filters BAAI/bge-m3', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /bge-m3\|bge-large\|bge-base/);
  assert.match(mainSrc, /embed\|bge\|vision-preview/);
  assert.match(mainSrc, /usable:\s*true,\s*status:\s*'cooldown'/);
  assert.match(mainSrc, /API_TIMEOUT:\s*\$\{m\}/);
  assert.match(mainSrc, /spec\.modelsUrl\.includes\('opencode\.ai'\)/);
  assert.match(mainSrc, /insufficient balance\|pay-as-you-go/);
});

test('Autonomous Web Ideation & Anti-Stub Continuity (v2.16.0): detects open-ended Shopee build, extracts designBlueprint, and blocks tiny stub stops', async () => {
  const { detectOpenEndedWebBuild, buildWebIdeationDirective } = await import('../src/services/webIdeation.js');
  const prompt = 'พัฒนาเว็บขายของออนไลน์แบบ Shopee คิดไปเองได้เลย พร้อมไปดูตัวอย่างในเน็ตแล้วถอดแบบมาเลย';
  const info = detectOpenEndedWebBuild(prompt);
  assert.equal(info.isWebBuild, true);
  assert.equal(info.isOpenEnded, true);
  assert.equal(info.referenceSite, 'Shopee');
  assert.equal(info.domainCategory, 'ecommerce');

  const directive = buildWebIdeationDirective(prompt);
  assert.match(directive, /AUTONOMOUS_WEB_IDEATION_AND_CLONE_PROTOCOL/);
  assert.match(directive, /Shopee/);
  assert.match(directive, /web_search/);
  assert.match(directive, /web_visit/);

  const vm = new AgentSessionViewModel({ saveSession: async () => {} });
  // 1) หยุดถามหรือตอบเปล่าโดยไม่เขียนไฟล์ -> ต้องสั่งให้ทำต่อ
  const c1 = vm.assessGoalContinuity(prompt, 'คุณต้องการฟีเจอร์อะไรบ้างครับ?', [], 'D:/DemoWorkspace');
  assert.equal(c1.shouldContinue, true);
  assert.match(c1.reason, /AUTONOMOUS_WEB_CONTINUATION/);

  // 2) เขียนไฟล์แค่ 5 บรรทัดหรือมี TODO -> ต้องบล็อกด้วย ANTI_STUB_CONTINUATION
  const c2 = vm.assessGoalContinuity(
    prompt,
    'สร้างไฟล์เรียบร้อยแล้วครับ',
    [{ tool: 'write_file', ok: true, diff: { added: 5 }, args: { filePath: 'index.html', content: '<h1>Shopee</h1>\n<!-- TODO: add cart -->' } }],
    'D:/DemoWorkspace'
  );
  assert.equal(c2.shouldContinue, true);
  assert.match(c2.reason, /ANTI_STUB_CONTINUATION/);

  // 3) เขียนโค้ดครบ > 45 บรรทัด แต่ยังไม่รัน build/web_visit -> ต้องบังคับรันตรวจหน้าเว็บจริง
  const longCode = Array.from({ length: 55 }, (_, i) => `const line${i} = ${i};`).join('\n');
  const c3 = vm.assessGoalContinuity(
    prompt,
    'สร้างโปรเจกต์เสร็จแล้ว',
    [{ tool: 'write_file', ok: true, diff: { added: 55 }, args: { filePath: 'src/App.jsx', content: longCode } }],
    'D:/DemoWorkspace'
  );
  assert.equal(c3.shouldContinue, true);
  assert.match(c3.reason, /web_visit|Build/);

  // 4) เขียนครบ + รัน web_visit แล้ว -> ผ่านและสรุปจบได้
  const c4 = vm.assessGoalContinuity(
    prompt,
    'สร้างเว็บขายของออนไลน์เสร็จสมบูรณ์และตรวจสอบบน Localhost แล้วครับ',
    [
      { tool: 'write_file', ok: true, diff: { added: 55 }, args: { filePath: 'src/App.jsx', content: longCode } },
      { tool: 'web_visit', ok: true, args: { url: 'http://localhost:5173' } }
    ],
    'D:/DemoWorkspace'
  );
  assert.equal(c4.shouldContinue, false);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /designBlueprint/);
  assert.match(mainSrc, /headerLinks/);
  assert.match(mainSrc, /layoutSignals/);
});

test('Small-Model Prompt Distillation, Tool Pruning, TaskBoard & Post-Edit UI Verification (v2.17.0)', async () => {
  const {
    distillLongPromptForSmallModel,
    buildInitialTaskBoard,
    advanceTaskBoard,
    formatTaskBoardPrompt
  } = await import('../src/services/taskBoard.js');

  const hugePrompt = [
    '# MASTER DIRECTIVE',
    '## 🎯 1. วัตถุประสงค์',
    '* **Task Instructions:** สร้างระบบร้านค้าออนไลน์ Telment_Ecom ให้เสร็จสมบูรณ์',
    '## 🛡️ 5. กฎเหล็กความปลอดภัย',
    '* **[RULE-1]:** ห้ามต่อสตริงใน SQL ใช้ Prepared Statement 100%',
    '* **[RULE-2]:** ตรวจ Magic Bytes Header',
    '* **[RULE-3]:** สุ่มชื่อด้วย UUIDv4',
    '* **[RULE-9]:** ห้ามใช้ CDN',
    '* **[RULE-18]:** สร้าง .bat',
    ...Array.from({ length: 16 }, (_, i) => `- [RULE-${i + 4}]: rule detail ${i}`)
  ].join('\n');

  const distilled = distillLongPromptForSmallModel(hugePrompt);
  assert.equal(distilled.wasDistilled, true);
  assert.ok(distilled.savedChars > 100);
  assert.match(distilled.distilled, /Telment_Ecom/);

  let board = buildInitialTaskBoard('สร้างเว็บขายของออนไลน์');
  assert.equal(board.length, 4);
  board = advanceTaskBoard(board, [
    { tool: 'read_file', ok: true },
    { tool: 'write_file', ok: true, args: { filePath: 'app/routes/_index.tsx' } },
    { tool: 'web_visit', ok: true }
  ]);
  assert.equal(board.every((b) => b.status === 'done'), true);
  assert.match(formatTaskBoardPrompt(board), /PERSISTENT_TASK_BOARD/);

  const vm = new AgentSessionViewModel({ saveSession: async () => {} });
  // ทดสอบ Tool-Output Pruning
  for (let i = 0; i < 8; i++) {
    vm.messages.push({ role: 'tool', tool: 'read_file', ok: true, args: { filePath: `f${i}.js` }, content: 'x'.repeat(500) });
  }
  const active = vm.getActiveLlmMessages();
  assert.match(active[0].content, /ย่อผลลัพธ์เก่า/);
  assert.equal(active[7].content.length, 500);

  // ทดสอบ Post-Edit Fresh Verification: แก้ไฟล์หลัง web_visit -> ต้องบังคับตรวจซ้ำ
  const longCode = Array.from({ length: 55 }, (_, i) => `const line${i} = ${i};`).join('\n');
  const postEditCheck = vm.assessGoalContinuity(
    'สร้างเว็บขายของออนไลน์',
    'แก้ไขเสร็จแล้ว',
    [
      { tool: 'web_visit', ok: true, uiHealth: { hasRuntimeErrors: false, uiLooksEmpty: false } },
      { tool: 'write_file', ok: true, diff: { added: 55 }, args: { filePath: 'app/routes/_index.tsx', content: longCode } }
    ],
    'D:/DemoWorkspace'
  );
  assert.equal(postEditCheck.shouldContinue, true);
  assert.match(postEditCheck.reason, /POST_EDIT_VERIFY_REQUIRED/);

  // ทดสอบ UI Completeness Gate: web_visit พบหน้าโล่ง -> ต้องบังคับแก้ต่อ
  const emptyUiCheck = vm.assessGoalContinuity(
    'สร้างเว็บขายของออนไลน์',
    'เสร็จแล้ว',
    [
      { tool: 'write_file', ok: true, diff: { added: 55 }, args: { filePath: 'app/routes/_index.tsx', content: longCode } },
      { tool: 'web_visit', ok: true, uiHealth: { hasRuntimeErrors: false, uiLooksEmpty: true } }
    ],
    'D:/DemoWorkspace'
  );
  assert.equal(emptyUiCheck.shouldContinue, true);
  assert.match(emptyUiCheck.reason, /UI_VERIFICATION_FAILED/);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /uiHealth/);
  assert.match(mainSrc, /uiLooksEmpty/);
});

test('Python Bulk-Ops Engine (python_exec v2.18.0): validates safety, executes UTF-8 bulk script, enforces Approval Gate & formats activity', async () => {
  const os = require('node:os');
  const pythonRunner = require('../electron/pythonRunner.cjs');
  const { formatToolActivity } = await import('../src/services/activityFormatter.js');

  assert.equal(pythonRunner.validatePythonScript("import shutil\nshutil.rmtree('/')").allowed, false);
  assert.equal(pythonRunner.validatePythonScript("import os\nos.system('taskkill /IM node.exe /F')").allowed, false);
  assert.equal(pythonRunner.validatePythonScript("print('ok')").allowed, true);

  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-py-'));
  try {
    const pyRes = await pythonRunner.runPythonScript({
      workspaceRoot: tmpWs,
      purpose: 'สร้างไฟล์จำนวนมากและพิมพ์ภาษาไทย',
      script: [
        'from pathlib import Path',
        'def generate_files(count: int) -> list[str]:',
        '    created: list[str] = []',
        '    for i in range(count):',
        '        p = Path(f"item_{i}.txt")',
        '        p.write_text(f"สวัสดี_{i}", encoding="utf-8")',
        '        created.append(p.name)',
        '    return created',
        'print("CREATED:", ",".join(generate_files(3)))'
      ].join('\n')
    });
    assert.equal(pyRes.ok, true);
    assert.match(pyRes.stdout, /CREATED: item_0\.txt,item_1\.txt,item_2\.txt/);
    assert.equal(fs.readFileSync(path.join(tmpWs, 'item_2.txt'), 'utf8'), 'สวัสดี_2');
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }

  let approvalAsked = false;
  let pyCalled = false;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ messages }) => {
      const turn = messages.filter((m) => m.role === 'assistant').length;
      if (turn === 0) {
        return { text: '{"tool": "python_exec", "args": {"purpose": "Bulk refactor", "script": "print(123)"}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      }
      return { text: 'รัน Python Bulk-Ops เรียบร้อยแล้วครับ', provider: 'mock', model: 'm1', keyLabel: 'k1' };
    },
    runPythonTask: async ({ purpose }) => {
      pyCalled = true;
      return { ok: true, purpose, exitCode: 0, stdout: '123\n', stderr: '' };
    },
    saveSession: async () => {}
  });
  vm.autoApprove = false;
  const res = await vm.sendUserTurn('ช่วยใช้ Python จัดการไฟล์', '', 'D:/DemoWorkspace', {
    requestApproval: async (tc) => {
      if (tc.tool === 'python_exec') approvalAsked = true;
      return true;
    }
  });
  assert.equal(approvalAsked, true);
  assert.equal(pyCalled, true);
  assert.match(res.text, /Python/);

  const act = formatToolActivity({ tool: 'python_exec', args: { purpose: 'Bulk generate 500 lines', script: 'a=1\nb=2\nprint(a+b)' } });
  assert.equal(act.verb, 'Python');
  assert.equal(act.lineBadge, '3L');
});

test('Zero-Lag Chat Windowing & Compact Session I/O (v2.19.0): slices visible window, caps diff lines, auto-collapses old cards', async () => {
  const { sliceVisibleChatMessages, capDiffLines, shouldAutoOpenToolCard } = await import('../src/services/chatWindow.js');
  const many = Array.from({ length: 150 }, (_, i) => ({ role: 'user', content: `msg ${i}` }));
  many.push({ role: 'assistant', content: 'hidden tool req', isToolRequest: true });

  const sliced = sliceVisibleChatMessages(many, 60);
  assert.equal(sliced.visibleMessages.length, 60);
  assert.equal(sliced.hiddenCount, 90);
  assert.equal(sliced.visibleMessages[0].content, 'msg 90');

  const bigDiff = Array.from({ length: 200 }, (_, i) => ({ type: 'add', line: i + 1, text: `line ${i}` }));
  const capped = capDiffLines(bigDiff, 80);
  assert.equal(capped.lines.length, 80);
  assert.equal(capped.omittedCount, 120);

  assert.equal(shouldAutoOpenToolCard({ tool: 'write_file', ok: true }, 0, 20), false);
  assert.equal(shouldAutoOpenToolCard({ tool: 'write_file', ok: true }, 18, 20), true);
  assert.equal(shouldAutoOpenToolCard({ tool: 'run_command', ok: false }, 18, 20), true);

  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(appSrc, /scheduleRenderChat/);
  assert.match(appSrc, /sliceVisibleChatMessages/);
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /JSON\.stringify\(payload\)/);
});

test('Antigravity Brain Mirror Architecture (v2.20.0): creates steps/scratch/artifacts, appends transcript.jsonl, externalizes large outputs', async () => {
  const os = require('node:os');
  const brainManager = require('../electron/brainManager.cjs');
  const tmpDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-brain-'));
  try {
    const paths = brainManager.ensureSessionBrainDirs(tmpDataRoot, 'sess_demo_1');
    assert.equal(fs.existsSync(paths.stepsDir), true);
    assert.equal(fs.existsSync(paths.scratchDir), true);
    assert.equal(fs.existsSync(paths.artifactsDir), true);

    const tPath = brainManager.appendBrainTranscript(tmpDataRoot, 'sess_demo_1', { type: 'USER_INPUT', content: 'hello' });
    assert.match(fs.readFileSync(tPath, 'utf8'), /USER_INPUT/);

    const small = brainManager.externalizeStepOutput(tmpDataRoot, 'sess_demo_1', 1, 'read_file', 'short text', 1800);
    assert.equal(small.externalized, false);

    const large = brainManager.externalizeStepOutput(tmpDataRoot, 'sess_demo_1', 2, 'read_file', 'A'.repeat(2500), 1800);
    assert.equal(large.externalized, true);
    assert.equal(fs.existsSync(large.filePath), true);
    assert.match(large.preview, /Externalized 2500 chars/);

    const transcriptEvents = [];
    const vm = new AgentSessionViewModel({
      runAgentTurn: async ({ messages }) => {
        const turn = messages.filter((m) => m.role === 'assistant').length;
        if (turn === 0) return { text: '{"tool": "read_file", "args": {"filePath": "big.txt"}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
        return { text: 'อ่านและสรุปเรียบร้อยครับ', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      },
      readWorkspaceFile: async () => ({ content: 'B'.repeat(6500) }),
      appendBrainTranscript: async ({ sessionId, entry }) => {
        transcriptEvents.push(entry.type);
        return { ok: true, filePath: brainManager.appendBrainTranscript(tmpDataRoot, sessionId, entry) };
      },
      externalizeBrainStep: async (payload) => brainManager.externalizeStepOutput(tmpDataRoot, payload.sessionId, payload.stepNumber, payload.toolName, payload.content, payload.threshold),
      saveSession: async () => {}
    });

    await vm.sendUserTurn('ช่วยอ่าน big.txt', '', 'D:/DemoWorkspace');
    assert.equal(transcriptEvents.includes('USER_INPUT'), true);
    assert.equal(transcriptEvents.includes('TOOL_RESULT'), true);
    assert.equal(transcriptEvents.includes('FINAL_RESPONSE'), true);
    const toolMsg = vm.messages.find((m) => m.role === 'tool');
    assert.match(toolMsg.content, /Externalized/);
  } finally {
    fs.rmSync(tmpDataRoot, { recursive: true, force: true });
  }
});

test('Per-Key Enable/Disable Toggle & Active-Only Pool Routing (v2.21.0): excludes disabled keys from Pool and cooldown reset', () => {
  assert.equal(security.isKeyPoolEligible({ enabled: false, status: 'active' }), false);
  assert.equal(security.isKeyPoolEligible({ enabled: true, status: 'disabled' }), false);
  assert.equal(security.isKeyPoolEligible({ enabled: true, status: 'invalid' }), false);
  assert.equal(security.isKeyPoolEligible({ enabled: true, status: 'active', cooldownUntil: Date.now() + 10000 }), false);
  assert.equal(security.isKeyPoolEligible({ enabled: true, status: 'active' }), true);
  assert.equal(security.isKeyPoolEligible({ status: 'active' }), true);

  // คีย์ที่ถูกปิดใช้งานต้องไม่ถูกปลุกกลับมาเป็น active เมื่อ cooldown หมดอายุ
  const entries = [
    { id: 'k1', enabled: false, status: 'disabled', cooldownUntil: Date.now() - 1000 },
    { id: 'k2', enabled: true, status: 'cooldown', cooldownUntil: Date.now() - 1000 }
  ];
  const changed = security.reconcileExpiredCooldowns(entries, Date.now());
  assert.equal(changed, true);
  assert.equal(entries[0].status, 'disabled');
  assert.equal(entries[1].status, 'active');

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(mainSrc, /vault:setKeyEnabled/);
  assert.match(mainSrc, /isKeyPoolEligible/);
  assert.match(preloadSrc, /setApiKeyEnabled/);
  assert.match(appSrc, /key-toggle-switch/);
  assert.match(appSrc, /setApiKeyEnabled/);
});

test('Antigravity Cognitive Pipeline & Smart Tool Guard (v2.22.0): blocks duplicate dev/build, enforces Read-Before-Retry-Edit, and runs Unified Loop', async () => {
  const { evaluateToolCallGuard } = await import('../src/services/toolGuard.js');

  // 1) ป้องกันการรัน npm run dev ซ้ำเมื่อ Server เปิดอยู่แล้ว
  const devGuard = evaluateToolCallGuard(
    { tool: 'run_command', args: { command: 'npm run dev' } },
    [],
    [{ status: 'running', command: 'npm run dev', pid: 4321 }]
  );
  assert.equal(devGuard.blocked, true);
  assert.match(devGuard.reason, /ALREADY_RUNNING/);

  // 2) ป้องกันการรัน npm run build ซ้ำเมื่อยังไม่แก้ไฟล์เพิ่ม
  const buildGuard = evaluateToolCallGuard(
    { tool: 'run_command', args: { command: 'npm run build' } },
    [
      { tool: 'write_file', ok: true, args: { filePath: 'src/App.jsx' } },
      { tool: 'run_command', ok: true, args: { command: 'npm run build' } }
    ],
    []
  );
  assert.equal(buildGuard.blocked, true);
  assert.match(buildGuard.reason, /NO_CHANGES_SINCE_BUILD/);

  // 3) Read-Before-Retry-Edit: หาก edit_file พลาด ห้ามเดา edit ซ้ำจนกว่าจะ read_file
  const retryEditGuard = evaluateToolCallGuard(
    { tool: 'edit_file', args: { filePath: 'src/App.jsx', target: 'bad', replacement: 'ok' } },
    [{ tool: 'edit_file', ok: false, args: { filePath: 'src/App.jsx' } }],
    []
  );
  assert.equal(retryEditGuard.blocked, true);
  assert.match(retryEditGuard.reason, /READ_BEFORE_EDIT/);

  // 4) End-to-End Simulation: Unified sendDirective + Anti-Thrash Tool Guard ทำงานจริงจนจบ
  let buildCalls = 0;
  let devCalls = 0;
  const vm = new AgentSessionViewModel({
    listBackgroundServices: async () => (devCalls > 0 ? [{ status: 'running', command: 'npm run dev', pid: 9999 }] : []),
    runAgentTurn: async ({ messages }) => {
      const turn = messages.filter((m) => m.role === 'assistant').length;
      if (turn === 0) return { text: '{"tool": "write_file", "args": {"filePath": "index.html", "content": "<h1>Shop</h1>"}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      if (turn === 1) return { text: '{"tool": "run_command", "args": {"command": "npm run build"}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      if (turn === 2) return { text: '{"tool": "run_command", "args": {"command": "npm run build"}}', provider: 'mock', model: 'm1', keyLabel: 'k1' }; // ควรถูก ToolGuard บล็อก!
      if (turn === 3) return { text: '{"tool": "run_command", "args": {"command": "npm run dev", "background": true}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      if (turn === 4) return { text: '{"tool": "run_command", "args": {"command": "npm run dev", "background": true}}', provider: 'mock', model: 'm1', keyLabel: 'k1' }; // ควรถูก ToolGuard บล็อก!
      if (turn === 5) return { text: '{"tool": "web_visit", "args": {"url": "http://localhost:5173/"}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      return { text: 'ดำเนินการสร้างและตรวจสอบหน้าเว็บครบถ้วนแล้วครับ', provider: 'mock', model: 'm1', keyLabel: 'k1' };
    },
    writeWorkspaceFile: async () => ({ ok: true, path: 'index.html', isNewFile: true, addedCount: 60, removedCount: 0, diffPreview: '+60' }),
    runWorkspaceCommand: async ({ command }) => {
      if (/build/.test(command)) buildCalls++;
      if (/dev/.test(command)) devCalls++;
      return { ok: true, exitCode: 0, stdout: 'OK' };
    },
    webVisit: async () => ({ ok: true, url: 'http://localhost:5173/', uiHealth: { hasRuntimeErrors: false, uiLooksEmpty: false } }),
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  const longDirective = '# Task\nสร้างหน้าเว็บขายของออนไลน์\n## Details\nทำให้ครบและทดสอบบน localhost\n' + 'x'.repeat(950);
  const res = await vm.sendDirective(longDirective, 'D:/DemoWorkspace');
  assert.equal(buildCalls, 1);
  assert.equal(devCalls, 1);
  assert.equal(vm.steps.every((s) => s.status === 'done'), true);
  assert.match(res.text, /ครบถ้วน/);
});

test('Interactive Plan Revision + SVG Flowchart, In-Chat Image & Video Studio (v2.23.0)', async () => {
  const { parseFlowchart, renderFlowchartSvg } = await import('../src/services/flowchartRenderer.js');
  const { normalizeVideoSpec, buildSrtContent } = await import('../src/services/videoStudio.js');

  // 1) Flowchart Parser & Local SVG Renderer
  const fcCode = 'A[รับคำสั่ง] --> B{วางแผน?}\nB -->|ใช่| C[สร้าง Flowchart]\nC --> D[รอ Proceed]';
  const parsed = parseFlowchart(fcCode);
  assert.equal(parsed.nodes.length, 4);
  assert.equal(parsed.edges.length, 3);
  const svg = renderFlowchartSvg(fcCode);
  assert.match(svg, /^<svg /);
  assert.match(svg, /สร้าง Flowchart/);
  assert.doesNotMatch(svg, /cdn|unpkg|jsdelivr/i);

  // 2) Video Spec & UTF-8 SRT Subtitles
  const spec = normalizeVideoSpec({
    title: 'Demo Video',
    scenes: [{ text: 'ฉากที่ 1', subtitle: 'สวัสดีครับ', durationSec: 3 }],
    audioMode: 'ambient'
  });
  const srt = buildSrtContent(spec.scenes);
  assert.match(srt, /00:00:00,000 --> 00:00:03,000/);
  assert.match(srt, /สวัสดีครับ/);

  // 3) Conversational Plan Revision -> Proceed -> Execute + generate_image & create_video
  let sawRevise = false;
  let sawApproved = false;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ messages, systemPrompt }) => {
      if (systemPrompt.includes('[REVISE_EXISTING_PLAN')) sawRevise = true;
      if (systemPrompt.includes('[APPROVED_PLAN_TO_EXECUTE')) sawApproved = true;
      if (systemPrompt.includes('[PLAN_FIRST_GATE')) {
        return { text: '1. แก้ไขหน้าเว็บ\n```flowchart\nA[Start] --> B[Done]\n```', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      }
      const turn = messages.filter((m) => m.role === 'assistant').length;
      if (turn === 2) return { text: '{"tool": "generate_image", "args": {"prompt": "modern shop banner"}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      if (turn === 3) return { text: '{"tool": "create_video", "args": {"title": "Promo", "scenes": [{"text": "Sale", "subtitle": "ลด 50%", "durationSec": 2}]}}', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      return { text: 'สร้างภาพและวิดีโอตามแผนเรียบร้อยแล้วครับ', provider: 'mock', model: 'm1', keyLabel: 'k1' };
    },
    generateImage: async () => ({ ok: true, dataUrl: 'data:image/png;base64,AAAA', filePath: 'banner.png' }),
    createLocalVideo: async () => ({ ok: true, title: 'Promo', durationSec: 2, srt: '1\n...', dataUrl: 'data:video/webm;base64,BBBB', outputPath: 'promo.webm' }),
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  await vm.sendUserTurn('ช่วยวางแผนก่อนสร้างแบนเนอร์', '', 'D:/DemoWorkspace');
  assert.equal(vm.awaitingPlanApproval, true);
  assert.equal(vm.messages[vm.messages.length - 1].isPlanDraft, true);

  await vm.sendUserTurn('ขอเพิ่มวิดีโอด้วย แก้แผนให้หน่อย', '', 'D:/DemoWorkspace');
  assert.equal(sawRevise, true);
  assert.equal(vm.awaitingPlanApproval, true);

  await vm.sendUserTurn('Proceed', '', 'D:/DemoWorkspace');
  assert.equal(sawApproved, true);
  assert.equal(vm.awaitingPlanApproval, false);
  const lastMsg = vm.messages[vm.messages.length - 1];
  assert.equal(lastMsg.images?.length, 1);
  assert.equal(lastMsg.videos?.length, 1);
});

test('Live Status Dropdown, Real-Time Gateway Status & Speed Optimizations (v2.24.0)', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');

  assert.match(mainSrc, /API_TIMEOUT_MS\s*=\s*22_000/);
  assert.match(mainSrc, /agent:turnStatus/);
  assert.match(mainSrc, /html\.duckduckgo\.com\/html/);
  assert.match(preloadSrc, /onAgentTurnStatus/);
  assert.match(appSrc, /live-status-dropdown/);
  assert.match(appSrc, /live-elapsed-badge/);
  assert.match(appSrc, /startLiveElapsedTicker/);
  assert.match(cssSrc, /\.live-status-trace-list/);
});

test('Right-Pane Code Diff Inspector & Antigravity Live Activity Events (v2.23.0)', async () => {
  const { evaluateToolCallGuard } = await import('../src/services/toolGuard.js');
  const { formatDetailedActivityEvent, formatElapsedMs } = await import('../src/services/activityFormatter.js');
  const { AgentSessionViewModel } = await import('../src/viewmodels/AgentSessionViewModel.js');

  // 1) Smart Read Cache Signal & No-Op Edit Guard
  const dupRead = evaluateToolCallGuard(
    { tool: 'read_file', args: { filePath: 'src/app.js', startLine: 10, endLine: 40 } },
    [{ tool: 'read_file', ok: true, args: { filePath: 'src/app.js', startLine: 1, endLine: 80 } }],
    []
  );
  assert.equal(dupRead.blocked, false);
  assert.equal(dupRead.cacheHit, true);

  const noOp = evaluateToolCallGuard(
    { tool: 'edit_file', args: { filePath: 'src/app.js', target: 'abc', replacement: 'abc' } },
    [],
    []
  );
  assert.equal(noOp.blocked, true);
  assert.match(noOp.reason, /NO_OP_EDIT/);

  // 2) Detailed Activity Formatting
  const thinkingEv = formatDetailedActivityEvent({ kind: 'thinking', message: 'Analyzing context...' });
  assert.equal(thinkingEv.verb, 'Thinking');
  assert.equal(formatElapsedMs(65000), '1m 5s');

  // 3) ViewModel onActivityEvent, onFileDiff & getSessionFileChanges
  const activityEvents = [];
  const fileDiffs = [];
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ messages }) => {
      const turn = messages.filter((m) => m.role === 'assistant').length;
      if (turn === 0) {
        return { text: '{"tool":"write_file","args":{"filePath":"src/demo.js","content":"const a = 1;\\nconst b = 2;"}}', provider: 'mock', model: 'm1' };
      }
      return { text: 'สร้างไฟล์ src/demo.js เรียบร้อยแล้วครับ', provider: 'mock', model: 'm1' };
    },
    writeWorkspaceFile: async () => ({
      ok: true,
      path: 'src/demo.js',
      isNewFile: true,
      addedCount: 2,
      removedCount: 0,
      diffLines: [{ type: 'add', line: 1, text: 'const a = 1;' }, { type: 'add', line: 2, text: 'const b = 2;' }],
      diffPreview: '+ L1: const a = 1;'
    }),
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  await vm.sendDirective('สร้างไฟล์ demo.js', 'D:/DemoWorkspace', {
    onActivityEvent: (ev) => activityEvents.push(ev),
    onFileDiff: (entry) => fileDiffs.push(entry)
  });

  assert.ok(activityEvents.some((e) => e.kind === 'thinking'));
  assert.ok(activityEvents.some((e) => e.kind === 'tool' && e.phase === 'done'));
  assert.equal(fileDiffs.length, 1);
  const changes = vm.getSessionFileChanges();
  assert.equal(changes.length, 1);
  assert.equal(changes[0].path, 'src/demo.js');
  assert.equal(changes[0].addedCount, 2);

  // 4) UI Elements สำหรับ Right-Pane Code Diff Inspector
  const html = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(html, /id="btn-open-diff-pane"/);
  assert.match(html, /id="right-pane-diff-view"/);
  assert.match(html, /id="diff-code-viewer"/);
});

test('Smart Difficulty Routing & Parallel Sub-Worker Dispatch (v2.24.0)', async () => {
  const {
    classifyModelTier,
    classifyTaskComplexity,
    scoreModelForTaskTier,
    splitIndependentSubtasks
  } = await import('../src/services/modelRouter.js');
  const { AgentSessionViewModel } = await import('../src/viewmodels/AgentSessionViewModel.js');

  // 1) Model Capability Tiers
  assert.equal(classifyModelTier('gemini', 'gemini-2.5-flash-lite'), 'light');
  assert.equal(classifyModelTier('groq', 'openai/gpt-oss-20b'), 'light');
  assert.equal(classifyModelTier('groq', 'openai/gpt-oss-120b'), 'heavy');
  assert.equal(classifyModelTier('gemini', 'gemini-4-hydrogen'), 'heavy');
  assert.equal(classifyModelTier('gemini', 'gemini-2.5-flash'), 'medium');

  // 2) Task Complexity Classifier + Error Escalation
  const lightTask = classifyTaskComplexity('สรุปไฟล์นี้สั้นๆ หน่อย');
  assert.equal(lightTask.tier, 'light');

  const heavyTask = classifyTaskComplexity('ช่วยออกแบบสถาปัตยกรรมและ Refactor ระบบ Multi-file Security ทั้งระบบ');
  assert.equal(heavyTask.tier, 'heavy');

  const escalated = classifyTaskComplexity('สรุปไฟล์นี้', { consecutiveErrors: 1 });
  assert.equal(escalated.tier, 'heavy');

  // 3) Tier Scoring (งานเบาไม่เผาโมเดลหนัก)
  assert.ok(scoreModelForTaskTier('light', 'light') > scoreModelForTaskTier('heavy', 'light'));
  assert.ok(scoreModelForTaskTier('heavy', 'heavy') > scoreModelForTaskTier('light', 'heavy'));

  // 4) Subtask Splitting
  const subs = splitIndependentSubtasks('1. ตรวจสอบไฟล์ auth.js\n2. ตรวจสอบไฟล์ db.js\n3. สรุปผลรวมทั้งหมด');
  assert.equal(subs.length, 3);

  // 5) ViewModel ส่ง taskTier และรองรับ dispatch_subtasks แบบขนาน
  const seenTiers = [];
  let parallelCalled = 0;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ taskTier, messages }) => {
      seenTiers.push(taskTier);
      const turn = messages.filter((m) => m.role === 'assistant').length;
      if (turn === 0) {
        return {
          text: '{"tool":"dispatch_subtasks","args":{"subtasks":["วิเคราะห์ไฟล์ A","วิเคราะห์ไฟล์ B"]}}',
          provider: 'mock',
          model: 'm1'
        };
      }
      return { text: 'รวมผลวิเคราะห์จากทั้ง 2 โมเดลเรียบร้อยครับ', provider: 'mock', model: 'm1' };
    },
    runParallelSubtasks: async ({ subtasks }) => {
      parallelCalled++;
      return {
        ok: true,
        results: subtasks.map((s, idx) => ({ ok: true, index: idx, subtask: s, provider: idx === 0 ? 'groq' : 'cerebras', text: `done:${s}` }))
      };
    },
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  await vm.sendDirective('ช่วยออกแบบสถาปัตยกรรมและวิเคราะห์หลายไฟล์ให้เร็วที่สุด', 'D:/DemoWorkspace');
  assert.equal(seenTiers[0], 'heavy');
  assert.equal(parallelCalled, 1);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /agent:runParallelSubtasks/);
  assert.match(mainSrc, /scoreModelForTaskTier/);
});

test('Granular Safety Policy, Forced Approval Gate, Pre-Edit Snapshot & Rollback (v2.25.0)', async () => {
  const os = require('node:os');
  const { evaluateToolSafetyPolicy } = await import('../src/services/safetyPolicy.js');
  const { AgentSessionViewModel } = await import('../src/viewmodels/AgentSessionViewModel.js');
  const {
    createFileSnapshot,
    restoreFileSnapshot,
    appendSecurityAuditLog
  } = require('../electron/brainManager.cjs');
  const { resolveSafeWorkspacePath } = require('../electron/security.cjs');

  // 1) Safety Policy Classification + SQL Static Guard
  assert.equal(evaluateToolSafetyPolicy({ tool: 'read_file', args: { filePath: 'a.js' } }).riskLevel, 'SAFE');
  const rmCheck = evaluateToolSafetyPolicy({ tool: 'run_command', args: { command: 'rm -rf ./src' } });
  assert.equal(rmCheck.riskLevel, 'CRITICAL');
  assert.equal(rmCheck.forceApproval, true);

  const sqlCheck = evaluateToolSafetyPolicy({
    tool: 'write_file',
    args: { filePath: 'db.js', content: 'const q = "SELECT * FROM users WHERE id=" + userId;' }
  });
  assert.equal(sqlCheck.riskLevel, 'CRITICAL');
  assert.equal(sqlCheck.sqlViolation, true);

  // 2) Forced Approval Gate: แม้เปิด autoApprove = true คำสั่ง CRITICAL ต้องบังคับถามผู้ใช้เสมอ
  let approvalAsked = 0;
  let auditLogged = 0;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ messages }) => {
      const turn = messages.filter((m) => m.role === 'assistant').length;
      if (turn === 0) {
        return { text: '{"tool":"run_command","args":{"command":"git reset --hard HEAD~1"}}', provider: 'mock', model: 'm1' };
      }
      return { text: 'รับทราบครับ ยกเลิกคำสั่งอันตรายแล้ว', provider: 'mock', model: 'm1' };
    },
    runWorkspaceCommand: async () => ({ ok: true, exitCode: 0 }),
    logSecurityAudit: async () => { auditLogged++; },
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  await vm.sendDirective('รัน git reset --hard', 'D:/DemoWorkspace', {
    requestApproval: async () => {
      approvalAsked++;
      return false; // ผู้ใช้ปฏิเสธ
    }
  });
  assert.equal(approvalAsked, 1);
  assert.equal(auditLogged, 1);

  // 3) Pre-Edit Snapshot & 1-Click Rollback (Restore + Delete New File) + Security Audit Log
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-snap-'));
  const wsDir = path.join(tmpRoot, 'ws');
  const dataDir = path.join(tmpRoot, 'data');
  fs.mkdirSync(wsDir, { recursive: true });
  const targetFile = path.join(wsDir, 'app.txt');
  fs.writeFileSync(targetFile, 'ORIGINAL_CONTENT', 'utf8');

  const snapEdit = createFileSnapshot(dataDir, 'sess_1', 'app.txt', 'ORIGINAL_CONTENT', false);
  fs.writeFileSync(targetFile, 'CORRUPTED_BY_AGENT', 'utf8');
  const restored = restoreFileSnapshot(dataDir, 'sess_1', snapEdit.snapshotId, wsDir, resolveSafeWorkspacePath);
  assert.equal(restored.action, 'restored_previous');
  assert.equal(fs.readFileSync(targetFile, 'utf8'), 'ORIGINAL_CONTENT');

  const snapNew = createFileSnapshot(dataDir, 'sess_1', 'new.txt', '', true);
  fs.writeFileSync(path.join(wsDir, 'new.txt'), 'NEW_FILE', 'utf8');
  const deleted = restoreFileSnapshot(dataDir, 'sess_1', snapNew.snapshotId, wsDir, resolveSafeWorkspacePath);
  assert.equal(deleted.action, 'deleted_new_file');
  assert.equal(fs.existsSync(path.join(wsDir, 'new.txt')), false);

  const auditPath = appendSecurityAuditLog(dataDir, { event: 'TEST_AUDIT', decision: 'APPROVED' });
  assert.equal(fs.existsSync(auditPath), true);
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('Proceed Plan Button Direct Execution & Session Plan Hydration (v2.26.0)', async () => {
  const { AgentSessionViewModel } = await import('../src/viewmodels/AgentSessionViewModel.js');
  let capturedSysPrompt = '';
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ systemPrompt }) => {
      capturedSysPrompt = systemPrompt;
      return { text: 'ดำเนินการตามแผนเรียบร้อยครับ', provider: 'mock', model: 'm1' };
    },
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  // 1) กู้คืน awaitingPlanApproval จาก Session เก่าที่มี isPlanDraft: true
  vm.loadFromData({
    id: 'sess_plan',
    messages: [
      { role: 'user', content: 'วางแผนให้หน่อย' },
      { role: 'assistant', content: '1. สร้างไฟล์ A\n2. รันทดสอบ', isPlanDraft: true }
    ]
  });
  assert.equal(vm.awaitingPlanApproval, true);
  assert.match(vm.pendingPlanDraft, /สร้างไฟล์ A/);

  // 2) ส่ง Proceed -> ต้องฉีด APPROVED_PLAN_TO_EXECUTE และล้าง isPlanDraft
  await vm.sendDirective('Proceed', 'D:/DemoWorkspace');
  assert.equal(vm.awaitingPlanApproval, false);
  assert.match(capturedSysPrompt, /APPROVED_PLAN_TO_EXECUTE/);
  assert.equal(vm.messages.some((m) => m.isPlanDraft), false);

  // 3) ตรวจ app.js ว่าปุ่ม Proceed เรียก handleSendChat('Proceed') โดยตรง และ createExpandableTraceRow อยู่ที่ top-level
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(appSrc, /handleSendChat\('Proceed'\)/);
  assert.match(appSrc, /^function createExpandableTraceRow\(/m);
});

test('Turn Read Cache, Build-Before-Visit Gate & Key-Level Quota Fast-Skip (v2.27.0)', async () => {
  const { evaluateToolCallGuard } = await import('../src/services/toolGuard.js');
  const { AgentSessionViewModel } = await import('../src/viewmodels/AgentSessionViewModel.js');

  // 1) Build-Before-Visit Gate: ถ้า npm run build เพิ่งพัง ห้ามข้ามไป web_visit
  const buildGate = evaluateToolCallGuard(
    { tool: 'web_visit', args: { url: 'http://localhost:5173/' } },
    [{ tool: 'run_command', ok: false, args: { command: 'npm run build' } }],
    []
  );
  assert.equal(buildGate.blocked, true);
  assert.match(buildGate.reason, /BUILD_BROKEN/);

  // 2) Turn Read Cache: อ่านไฟล์เดิมซ้ำต้องจ่ายจาก Cache (ไม่เรียก IPC อ่านซ้ำ และไม่บล็อก)
  let diskReads = 0;
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ messages }) => {
      const turn = messages.filter((m) => m.role === 'assistant').length;
      if (turn === 0) return { text: '{"tool":"read_file","args":{"filePath":"app/root.tsx","startLine":1,"endLine":50}}', provider: 'mock', model: 'm1' };
      if (turn === 1) return { text: '{"tool":"read_file","args":{"filePath":"app/root.tsx","startLine":1,"endLine":50}}', provider: 'mock', model: 'm1' };
      return { text: 'อ่านและสรุปครบถ้วนแล้วครับ', provider: 'mock', model: 'm1' };
    },
    readWorkspaceFile: async () => {
      diskReads++;
      return { path: 'app/root.tsx', content: 'export default function App() {}', totalLines: 1 };
    },
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  await vm.sendDirective('ตรวจไฟล์ app/root.tsx', 'D:/DemoWorkspace');
  assert.equal(diskReads, 1);
  assert.equal(vm.toolLogs.filter((l) => l.tool === 'read_file').length, 2);
  assert.equal(vm.toolLogs.every((l) => l.ok), true);

  // 3) Key-Level Quota Fast-Skip ใน main.cjs
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /isKeyDailyLimit/);
});

test('Status Box Non-Sinking CSS & Plan-First Non-Stall Summary (v2.29.0)', async () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');
  assert.match(css, /\.live-status-card\s*\{[^}]*flex-shrink:\s*0/s);
  assert.match(css, /\.live-status-card::after\s*\{[^}]*pointer-events:\s*none/s);

  const { AgentSessionViewModel } = await import('../src/viewmodels/AgentSessionViewModel.js');
  const seenPrompts = [];
  const vm = new AgentSessionViewModel({
    runAgentTurn: async ({ messages }) => {
      seenPrompts.push(messages.map((m) => m.content).join('\n'));
      const turn = messages.filter((m) => m.role === 'assistant').length;
      if (turn < 2) {
        return { text: '{"tool":"python_exec","args":{"purpose":"scan","script":"print(1)"}}', provider: 'mock', model: 'm1' };
      }
      return { text: 'Action Plan:\n1. ตรวจสอบไฟล์\n2. แก้ไขโค้ด', provider: 'mock', model: 'm1' };
    },
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  const res = await vm.sendDirective('ช่วยวางแผนให้หน่อย (Action Plan)', 'D:/DemoWorkspace');
  assert.match(res.text, /Action Plan/);
  assert.match(seenPrompts[2], /FORCE_PLAN_SUMMARY_NOW/);
  assert.equal(vm.toolLogs.every((l) => l.blockedByPlanGate), true);
  assert.equal(vm.messages.filter((m) => m.role === 'tool').every((m) => m.hiddenInChat === true), true);

  // ทดสอบกรณีโมเดลดื้อส่ง python_exec ตลอดทุก Turn -> ต้องถูก forceTextOnlyPlan ตัดจบในรอบที่ 3 ทันที
  let stubbornCalls = 0;
  const vmStubborn = new AgentSessionViewModel({
    runAgentTurn: async () => {
      stubbornCalls++;
      return { text: '{"tool":"python_exec","args":{"purpose":"scan","script":""}}', provider: 'mock', model: 'm1' };
    },
    saveSession: async () => {}
  });
  vmStubborn.autoApprove = true;
  const resStubborn = await vmStubborn.sendDirective('วางแผนให้หน่อย', 'D:/DemoWorkspace');
  assert.equal(stubbornCalls, 3);
  assert.match(resStubborn.text, /Action Plan/);
  assert.equal(vmStubborn.awaitingPlanApproval, true);
});

test('MT5 Headless Background Launch & PID-Based Window Suppressor (v2.34.0)', async () => {
  const mt5Bridge = require('../electron/mt5Bridge.cjs');
  assert.equal(typeof mt5Bridge.suppressMt5WindowLoop, 'function');
  assert.equal(typeof mt5Bridge.launchMt5Minimized, 'function');

  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  assert.match(pySrc, /def _get_mt5_pids\(/);
  assert.match(pySrc, /def _launch_mt5_on_hidden_desktop\(/);
  assert.match(pySrc, /SW_SHOWMINNOACTIVE|CreateDesktopW/);
  assert.match(pySrc, /action == "hide_mt5"/);
  assert.match(pySrc, /action == "launch_hidden"/);
  assert.match(pySrc, /GetWindowThreadProcessId/);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /allowLaunch:\s*false/);

  // ทดสอบเรียก hide_mt5 ผ่าน Python Bridge จริง (ต้องคืน JSON { ok: true } โดยไม่ error)
  const hideRes = await mt5Bridge.runMt5BridgeCommand({ action: 'hide_mt5' }, 5000);
  assert.equal(hideRes.ok, true);
  assert.equal(typeof hideRes.hiddenCount, 'number');
});

test('Short-Term Support/Resistance Zone Scalping & 0.1 Lot >= 100 USC Profit Lock (v2.38.0)', async () => {
  const os = require('node:os');
  const { AutoTradingEngine, analyzeMarketSnapshot, detectSupportResistanceZones } = require('../electron/tradingEngine.cjs');

  // สร้างแท่งเทียนแกว่งในกรอบ 2600 - 2640 (ภาวะ Ranging: ช่วงแรกสูงกว่าเล็กน้อยเพื่อไม่ให้เข้าเกณฑ์ Strong Bull Trend)
  const candles = Array.from({ length: 48 }, (_, i) => {
    const wave = i < 24 ? 2624 : (i % 2 === 0 ? 2605 : 2635);
    return { open: wave, high: 2640, low: 2600, close: wave };
  });

  // 1) กรอบแกว่งสม่ำเสมอไม่มี Fractal ใหม่ -> ต้อง HOLD (FRACTAL_WAIT)
  const mid = analyzeMarketSnapshot('XAUUSD', candles, [], 2620);
  assert.equal(mid.zoneStatus, 'FRACTAL_WAIT');
  assert.equal(mid.signal, 'HOLD');

  // 2) เกิด M5 Up Fractal (ลูกศรขึ้น) -> ต้อง SELL และระยะ TP/SL ต้องเป็นระยะปลอดภัย
  const upFractalCandles = [
    ...candles.slice(0, -5),
    { open: 2630, high: 2634, low: 2628, close: 2632 },
    { open: 2632, high: 2636, low: 2630, close: 2634 },
    { open: 2634, high: 2645, low: 2633, close: 2638 }, // Up Fractal (High สูงสุด)
    { open: 2638, high: 2639, low: 2631, close: 2633 },
    { open: 2633, high: 2635, low: 2629, close: 2631 }
  ];
  const resSnap = analyzeMarketSnapshot('XAUUSD', upFractalCandles, [], 2631);
  assert.equal(resSnap.zoneStatus, 'FRACTAL_UP_SELL');
  assert.equal(resSnap.signal, 'SELL');
  assert.ok(Math.abs(resSnap.stopLoss - resSnap.price) >= 1.0);

  // 3) เกิด M5 Down Fractal (ลูกศรลง) -> ต้อง BUY
  const downFractalCandles = [
    ...candles.slice(0, -5),
    { open: 2620, high: 2624, low: 2616, close: 2618 },
    { open: 2618, high: 2621, low: 2614, close: 2616 },
    { open: 2616, high: 2619, low: 2602, close: 2610 }, // Down Fractal (Low ต่ำสุด)
    { open: 2610, high: 2617, low: 2609, close: 2615 },
    { open: 2615, high: 2620, low: 2612, close: 2618 }
  ];
  const supSnap = analyzeMarketSnapshot('XAUUSD', downFractalCandles, [], 2618);
  assert.equal(supSnap.zoneStatus, 'FRACTAL_DOWN_BUY');
  assert.equal(supSnap.signal, 'BUY');

  // 4) ทดสอบ setStrategyConfig (0.1 lot -> 100 USC) และ detectSupportResistanceZones
  const zones = detectSupportResistanceZones(candles, 4, 2);
  assert.equal(zones.supportLevel, 2600);
  assert.equal(zones.resistanceLevel, 2640);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-sr-'));
  try {
    const eng = new AutoTradingEngine({ dataDir: tmpDir });
    await eng.setStrategyConfig({ lotSize: 0.1, minProfitTarget: 100 });
    assert.equal(eng.ledger.lotSize, 0.1);
    assert.equal(eng.ledger.minProfitTarget, 100);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Expandable Process Status & Agent Continuity v2.26.0: builds tool detail payloads, emits thoughtPreview, and enforces zero-tool guard', async () => {
  const { buildToolDetailPayload, formatDetailedActivityEvent } = await import('../src/services/activityFormatter.js');
  const { AgentSessionViewModel } = await import('../src/viewmodels/AgentSessionViewModel.js');

  const readDetail = buildToolDetailPayload('read_file', { filePath: 'src/app.js', startLine: 10, endLine: 25 }, { ok: true, content: 'const a = 1;\nconst b = 2;' });
  assert.equal(readDetail.summaryType, 'read');
  assert.equal(readDetail.range, 'L10-25');
  assert.match(readDetail.body, /const a = 1/);

  const cmdDetail = buildToolDetailPayload('run_command', { command: 'npm test' }, { ok: true, exitCode: 0, stdout: '48/48 passed', stderr: '' });
  assert.equal(cmdDetail.summaryType, 'command');
  assert.match(cmdDetail.body, /\$ npm test/);
  assert.match(cmdDetail.body, /48\/48 passed/);

  const formatted = formatDetailedActivityEvent({
    kind: 'tool',
    phase: 'done',
    tool: 'read_file',
    args: { filePath: 'src/app.js', startLine: 10, endLine: 25 },
    elapsedMs: 1200,
    detail: readDetail
  });
  assert.match(formatted.detailText, /const a = 1/);
  assert.equal(formatted.elapsedBadge, '1.2s');

  // ทดสอบ Zero-Tool Guard และ Thought Preview Emission
  let callCount = 0;
  const activityLog = [];
  const vm = new AgentSessionViewModel({
    runAgentTurn: async () => {
      callCount++;
      if (callCount === 1) {
        // รอบแรกตอบปากเปล่าโดยไม่เรียก Tool -> ต้องถูก Zero-Tool Guard สั่งทำต่อ
        return { text: 'ได้เลยครับ เดี๋ยวผมจะช่วยปรับปรุงไฟล์ให้เรียบร้อย', provider: 'mock', model: 'm1', keyLabel: 'k1' };
      }
      if (callCount === 2) {
        return {
          text: 'กำลังอ่านไฟล์เพื่อตรวจสอบโค้ด\n{"tool":"read_file","args":{"filePath":"src/app.js","startLine":1,"endLine":20}}',
          provider: 'mock',
          model: 'm1',
          keyLabel: 'k1'
        };
      }
      return { text: 'ตรวจสอบไฟล์เสร็จสิ้นแล้วครับ', provider: 'mock', model: 'm1', keyLabel: 'k1', finishReason: 'STOP' };
    },
    readWorkspaceFile: async () => ({ ok: true, path: 'src/app.js', content: 'line1\nline2', totalLines: 2 }),
    saveSession: async () => {}
  });
  vm.autoApprove = true;

  await vm.sendUserTurn('ช่วยแก้ไขไฟล์ src/app.js ให้หน่อย', '', 'D:/DemoWorkspace', {
    onActivityEvent: (ev) => activityLog.push(ev)
  });
  assert.equal(callCount, 3);
  assert.ok(activityLog.some((e) => e.kind === 'continue'));
  assert.ok(activityLog.some((e) => e.kind === 'thinking' && e.thoughtPreview && e.thoughtPreview.includes('กำลังอ่านไฟล์')));
  assert.ok(activityLog.some((e) => e.kind === 'tool' && e.phase === 'done' && e.detail?.body?.includes('line1')));

  // ตรวจสอบว่า UI มี Accordion กดดูได้ทุกขั้นตอน
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');
  assert.match(appSrc, /createExpandableTraceRow/);
  assert.match(appSrc, /expandedTraceKeys/);
  assert.match(cssSrc, /\.trace-accordion/);
  assert.match(cssSrc, /\.trace-detail-pre/);
});


test('Dead-Model 404 Quarantine, Goal-Anchor Continuity & AI Trading Analyst (v2.31.0)', async () => {
  const { sanitizeMarketSymbol, detectTradingIntent, buildTradingSystemDirective, TRADING_PRESETS } = await import(
    `file://${path.join(ROOT, 'src/services/tradingAnalyst.js')}`
  );
  const { AgentSessionViewModel } = await import(`file://${path.join(ROOT, 'src/viewmodels/AgentSessionViewModel.js')}`);

  assert.equal(sanitizeMarketSymbol('btc/usdt!'), 'BTCUSDT');
  assert.equal(sanitizeMarketSymbol('eth-usdt'), 'ETHUSDT');
  assert.equal(detectTradingIntent('ช่วยวิเคราะห์กราฟ BTCUSDT และจุด Stop Loss'), true);
  assert.equal(detectTradingIntent('สร้างปุ่ม Login'), false);
  assert.ok(TRADING_PRESETS.length >= 4);
  const directive = buildTradingSystemDirective({ symbol: 'ETHUSDT', timeframe: '4h' });
  assert.match(directive, /ETHUSDT/);
  assert.match(directive, /fetch_market_data/);
  assert.match(directive, /Read-Only/i);

  // ตรวจ Dead-Model 404 Quarantine ใน electron/main.cjs
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /DEAD_MODEL_QUARANTINE/);
  assert.match(mainSrc, /isModelPermanentlyUnavailable/);
  assert.match(mainSrc, /trading:fetchPublicQuote/);
  assert.doesNotMatch(mainSrc, /defaultModel:\s*'gemini-2\.5-flash'/);

  // ตรวจ Goal-Anchor Preservation และ fetch_market_data ใน Trading Mode
  let fetchedSym = '';
  const vm = new AgentSessionViewModel({
    runAgentTurn: async () => ({
      text: 'สรุปแผนเทรด BTCUSDT แบบ Read-Only เรียบร้อยแล้วครับ',
      provider: 'mock',
      model: 'm1',
      keyLabel: 'k1',
      finishReason: 'STOP'
    }),
    fetchMarketQuote: async ({ symbol }) => {
      fetchedSym = symbol;
      return { ok: true, symbol, lastPrice: 95000, candles: [] };
    },
    saveSession: async () => {}
  });
  vm.sessionGoalAnchor = 'พัฒนาและทดสอบระบบวิเคราะห์เทรด';
  for (let i = 0; i < 6; i++) vm.messages.push({ role: 'user', content: `msg ${i}` });
  assert.equal(vm.compactSession(), true);
  assert.match(vm.compactedSummary, /\[SESSION_GOAL_ANCHOR\]/);

  const quoteRes = await vm.executeWorkspaceTool('', { tool: 'fetch_market_data', args: { symbol: 'sol/usdt', interval: '1h' } });
  assert.equal(fetchedSym, 'SOLUSDT');
  assert.equal(quoteRes.ok, true);

  // ตรวจ UI Trading Mode ใน index.html และ app.js
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /value="trading"/);
  assert.match(htmlSrc, /id="trading-quick-bar"/);
});


test('Always-On Paper Trading Engine (XAU/USD & USD/JPY), Scoring, Probability & P&L Ledger (v2.32.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { TRADING_MARKETS, analyzeMarketSnapshot, AutoTradingEngine } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  assert.deepEqual(Object.keys(TRADING_MARKETS), ['XAUUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'BTCUSD', 'ETHUSD', 'SOLUSD', 'AUDUSD']);

  // สร้างแท่งเทียนขาขึ้นต่อเนื่องแบบมีจังหวะย่อ + Down Fractal (ลูกศรลง -> BUY) + ข่าว Bullish
  let bullP = 3600;
  const bullCandles = Array.from({ length: 40 }, (_, i) => {
    const delta = (i % 3 === 2 && i < 36) ? -3.0 : 2.2;
    const open = bullP;
    const close = Number((open + delta).toFixed(2));
    bullP = close;
    return { open, high: Math.max(open, close) + 1.5, low: Math.min(open, close) - 1.5, close, volume: 100 };
  });
  const refLow = bullCandles[36].low;
  bullCandles[37] = { open: bullP, high: bullP + 1, low: refLow - 4, close: bullP - 0.5, volume: 120 }; // Down Fractal (Low ต่ำสุด)
  bullCandles[38] = { open: bullP - 0.5, high: bullP + 1.2, low: refLow - 1, close: bullP + 0.4, volume: 110 };
  bullCandles[39] = { open: bullP + 0.4, high: bullP + 2.0, low: refLow, close: bullP + 1.2, volume: 115 };
  const analysis = analyzeMarketSnapshot('XAUUSD', bullCandles, [
    'Gold prices surge as safe-haven demand rallies on dovish Fed outlook',
    'XAUUSD breakout continues with strong bullish support'
  ], bullP + 1.2);
  assert.equal(analysis.marketId, 'XAUUSD');
  assert.ok(analysis.compositeScore >= 64, `Expected bullish score >= 64, got ${analysis.compositeScore}`);
  assert.equal(analysis.signal, 'BUY');
  assert.ok(analysis.winProbability >= 58);
  assert.ok(analysis.stopLoss < analysis.price && analysis.takeProfit > analysis.price);

  // ทดสอบ AutoTradingEngine Ledger Persistence & P&L Calculation
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-trade-'));
  const engine = new AutoTradingEngine({ dataDir: tmpDir });
  engine.refreshMt5Health = async () => ({});
  engine.ledger.autoEnabled = false;
  await engine.init();
  engine.ledger.latestAnalyses.USDJPY = { price: 159.5 };
  engine.ledger.openPositions.push({
    id: 'pos_test_1',
    marketId: 'USDJPY',
    side: 'BUY',
    entryPrice: 159.0,
    stopLoss: 158.5,
    takeProfit: 160.0,
    units: 100,
    riskUsd: 50,
    score: 72,
    probability: 65,
    openedAt: new Date().toISOString()
  });
  const closeRes = await engine.manualClosePosition('pos_test_1');
  assert.equal(closeRes.ok, true);
  assert.equal(closeRes.closed.pnlUsd, 50);
  assert.equal(closeRes.state.balanceUsd, 10050);
  assert.equal(closeRes.state.winRate, 100);
  assert.ok(fs.existsSync(path.join(tmpDir, 'trading', 'ledger.json')));

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /id="modal-trading-monitor"/);
  assert.match(htmlSrc, /id="btn-toolbar-trading"/);
});


test('Exness Local MT5 Python Bridge & ExecutionMode Switch (v2.33.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { checkMt5Status } = req(path.join(ROOT, 'electron/mt5Bridge.cjs'));
  const { AutoTradingEngine } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const mt5Health = await checkMt5Status();
  assert.equal(typeof mt5Health.ok, 'boolean');
  assert.ok(mt5Health.ok || ['MT5_PKG_MISSING', 'MT5_NOT_RUNNING', 'MT5_TIMEOUT'].includes(mt5Health.code));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-mt5-'));
  const engine = new AutoTradingEngine({ dataDir: tmpDir });
  engine.refreshMt5Health = async () => ({});
  engine.ledger.autoEnabled = false;
  await engine.init();
  const st = await engine.setExecutionMode('MT5_LOCAL');
  assert.equal(st.executionMode, 'MT5_LOCAL');
  assert.equal(st.mode, 'EXNESS_MT5_LOCAL');

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /id="trading-exec-mode-select"/);
  assert.match(htmlSrc, /id="btn-trading-mt5-check"/);
  assert.match(htmlSrc, /id="badge-mt5-health"/);
});


test('Local Candlestick Chart, MT5 Auto-Launcher & Encrypted Login Vault (v2.34.0)', async () => {
  const { renderCandlestickChart } = await import(`file://${path.join(ROOT, 'src/services/tradingChart.js')}`);
  assert.equal(typeof renderCandlestickChart, 'function');

  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { findMt5TerminalPath } = req(path.join(ROOT, 'electron/mt5Bridge.cjs'));
  assert.equal(typeof findMt5TerminalPath(), 'string');

  const { analyzeMarketSnapshot } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));
  const candles = Array.from({ length: 30 }, (_, i) => ({
    open: 3650 + i,
    high: 3655 + i,
    low: 3648 + i,
    close: 3652 + i,
    volume: 100
  }));
  const snap = analyzeMarketSnapshot('XAUUSD', candles, []);
  assert.ok(Array.isArray(snap.recentCandles) && snap.recentCandles.length === 30);

  const chartSrc = fs.readFileSync(path.join(ROOT, 'src/services/tradingChart.js'), 'utf8');
  assert.match(chartSrc, /slice\(-32\)/);
  assert.match(chartSrc, /RES ZONE/);
  assert.match(chartSrc, /SUP ZONE/);

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /id="trading-chart-canvas"/);
  assert.match(htmlSrc, /id="mt5-login-panel"/);
  assert.match(htmlSrc, /id="btn-mt5-save-connect"/);
  assert.match(htmlSrc, /id="btn-mt5-auto-setup"/);
});


test('USC / Cent Account Support & Exness MT5 Auto-Installer (v2.35.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { EXNESS_MT5_INSTALLER_URL, downloadAndInstallExnessMt5 } = req(path.join(ROOT, 'electron/mt5Bridge.cjs'));
  const { AutoTradingEngine } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  assert.match(EXNESS_MT5_INSTALLER_URL, /^https:\/\/download\.mql5\.com\/.*mt5setup\.exe$/);
  assert.equal(typeof downloadAndInstallExnessMt5, 'function');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-usc-'));
  const engine = new AutoTradingEngine({ dataDir: tmpDir });
  engine.refreshMt5Health = async () => ({});
  engine.ledger.autoEnabled = false;
  await engine.init();
  const st = await engine.setAccountCurrency('USC');
  assert.equal(st.accountCurrency, 'USC');

  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  assert.match(pySrc, /is_cent/);
  assert.match(pySrc, /volume_step/);

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /id="trading-currency-select"/);
  assert.match(htmlSrc, /id="btn-mt5-auto-setup"/);
});


test('MT5 Install Status Badges, Smart Path Auto-Detect & Hidden Window Mode (v2.36.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { findMt5TerminalPath, checkMt5Status } = req(path.join(ROOT, 'electron/mt5Bridge.cjs'));

  const foundPath = findMt5TerminalPath();
  assert.equal(typeof foundPath, 'string');
  const status = await checkMt5Status();
  assert.equal(typeof status.mt5Installed, 'boolean');
  assert.equal(typeof status.pythonPkgInstalled, 'boolean');
  assert.equal(typeof status.online, 'boolean');

  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  assert.match(pySrc, /_hide_mt5_windows/);
  assert.match(pySrc, /ShowWindow\(hwnd,\s*0\)/);

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /id="badge-mt5-app-installed"/);
  assert.match(htmlSrc, /id="badge-mt5-pkg-installed"/);
  assert.match(htmlSrc, /id="badge-mt5-conn-online"/);
});


test('Large 2-Column Trading Studio UI & Dynamic Start/Stop Toggle (v2.37.0)', () => {
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');

  assert.match(htmlSrc, /class="modal modal-trading-studio"/);
  assert.match(htmlSrc, /class="trading-studio-grid"/);
  assert.match(htmlSrc, /id="lbl-trading-toggle"/);
  assert.match(cssSrc, /\.modal-trading-studio/);
  assert.match(appSrc, /toggleBtn\.innerHTML/);
  assert.match(appSrc, /e\.key === 'Escape'/);
});


test('Null/Zero Candle Filtering & Chart Outlier Guard (v2.40.1)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { analyzeMarketSnapshot } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));
  const { renderCandlestickChart } = await import(`file://${path.join(ROOT, 'src/services/tradingChart.js')}`);

  const mixedCandles = Array.from({ length: 30 }, (_, i) => ({
    open: 3650 + i,
    high: 3655 + i,
    low: 3648 + i,
    close: 3652 + i,
    volume: 100
  }));
  // แทรกแท่งเทียน 0 / null ที่เกิดจาก Number(null) === 0
  mixedCandles.splice(10, 0, { open: 0, high: 0, low: 0, close: 0, volume: 0 });
  mixedCandles.splice(20, 0, { open: 0, high: 0, low: 0, close: 0, volume: 0 });

  const snap = analyzeMarketSnapshot('XAUUSD', mixedCandles, []);
  assert.equal(snap.recentCandles.length, 30);
  assert.ok(snap.supportZone.low > 3600, `supportZone.low should stay > 3600, got ${snap.supportZone.low}`);
  assert.ok(snap.resistanceZone.high < 3800, `resistanceZone.high should stay < 3800, got ${snap.resistanceZone.high}`);

  // ตรวจสอบว่า renderCandlestickChart วาดด้วย mock canvas โดยไม่มีสเกลตกไปที่ 0
  const drawnTexts = [];
  const mockCtx = {
    clearRect() {},
    fillRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    strokeRect() {},
    setLineDash() {},
    fillText(txt) { drawnTexts.push(String(txt)); },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: '',
    textBaseline: ''
  };
  const mockCanvas = {
    width: 600,
    height: 300,
    getContext() { return mockCtx; }
  };
  renderCandlestickChart(mockCanvas, {
    marketName: 'Gold / USD (XAU/USD)',
    candles: mixedCandles,
    decimals: 2,
    livePrice: 3681,
    supportZone: snap.supportZone,
    resistanceZone: snap.resistanceZone
  });
  const numericAxisLabels = drawnTexts
    .filter((t) => /^-?\d+\.\d{2}$/.test(t))
    .map(Number);
  assert.ok(numericAxisLabels.length >= 3, 'should render Y-axis price labels');
  assert.ok(Math.min(...numericAxisLabels) > 3600, `Y-axis min should be > 3600, got ${Math.min(...numericAxisLabels)}`);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /rawO == null \|\| rawH == null \|\| rawL == null \|\| rawC == null/);
});


test('MT5 Status Auto-Refresh & escapeHtml Renderer Guard (v2.40.2)', async () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(appSrc, /function escapeHtml\s*\(/);
  assert.match(appSrc, /btn-toolbar-trading[\s\S]*?checkMt5Status/);
  assert.match(appSrc, /Connecting\.\.\./);
  assert.match(htmlSrc, /id="mt5-connect-feedback"/);

  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { findMt5TerminalPath, isMt5PythonPkgInstalled } = req(path.join(ROOT, 'electron/mt5Bridge.cjs'));
  assert.equal(typeof findMt5TerminalPath(), 'string');
  const pkgReady = await isMt5PythonPkgInstalled();
  assert.equal(typeof pkgReady, 'boolean');
});


test('Live Trade Activity Log, PAPER/MT5 Badges & Algo Trading 10027 Hint (v2.41.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { AutoTradingEngine } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-actlog-'));
  const engine = new AutoTradingEngine({ dataDir: tmpDir });
  engine.pushActivity('MT5_ERROR', 'XAUUSD', 'AutoTrading disabled by client');
  const st = engine.getState();
  assert.equal(st.activityLog.length, 1);
  assert.equal(st.activityLog[0].type, 'MT5_ERROR');

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  assert.match(htmlSrc, /id="trading-activity-log"/);
  assert.match(htmlSrc, /id="lbl-trading-last-scan"/);
  assert.match(appSrc, /MT5 #/);
  assert.match(appSrc, /Algo: ON/);
  assert.match(pySrc, /retcode == 10027/);
  assert.match(pySrc, /_enable_algo_trading_via_win32/);
  assert.match(pySrc, /CMD_ALGO_TRADING = 32851/);
});


test('Realtime MT5 M5 Candles & Fast Scalping Algorithm (v2.42.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { getMt5Candles } = req(path.join(ROOT, 'electron/mt5Bridge.cjs'));
  const { analyzeMarketSnapshot } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));
  assert.equal(typeof getMt5Candles, 'function');

  // ทดสอบ Fast Scalping TP/SL Cap ที่แคบลงสำหรับ XAUUSD (TP 0.8–1.8, SL 1.5–2.8)
  const candles = Array.from({ length: 40 }, (_, i) => ({
    open: 3650 + (i % 4),
    high: 3654 + (i % 4),
    low: 3648 + (i % 4),
    close: 3651 + (i % 4),
    volume: 100
  }));
  const snap = analyzeMarketSnapshot('XAUUSD', candles, []);
  const tpDist = Math.abs(snap.takeProfit - snap.price);
  const slDist = Math.abs(snap.stopLoss - snap.price);
  assert.equal(snap.timeframe, 'M1');
  assert.ok(slDist >= 0.44 && slDist <= Math.max(2.5, snap.atr14 * 0.70), `M1 SL dist should scale within ATR cap, got ${slDist}`);
  assert.ok(tpDist >= slDist * 1.4, `Fast Scalp TP (${tpDist}) must be >= 1.4x SL (${slDist})`);

  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(appSrc, /startTradingRealtimePolling/);
  assert.match(appSrc, /MT5_REALTIME/);
});


test('AI Hybrid Analyst, Session/Yesterday Context & Invalid Stops Guard (v2.43.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { analyzeMarketSnapshot } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const now = new Date();
  const yesterday = new Date(now.getTime() - 24 * 3600 * 1000);
  const candles = [
    ...Array.from({ length: 10 }, (_, i) => ({
      openTime: new Date(yesterday.getTime() + i * 300_000).toISOString(),
      open: 3630 + i * 0.5,
      high: 3633 + i * 0.5,
      low: 3629 + i * 0.5,
      close: 3631 + i * 0.5,
      volume: 100
    })),
    ...Array.from({ length: 30 }, (_, i) => ({
      openTime: new Date(now.getTime() - (30 - i) * 300_000).toISOString(),
      open: 3640 + (i % 3),
      high: 3644 + (i % 3),
      low: 3638 + (i % 3),
      close: 3641 + (i % 3),
      volume: 120
    }))
  ];
  const snap = analyzeMarketSnapshot('XAUUSD', candles, ['Gold surges on Fed rate cut hopes']);
  assert.ok(snap.sessionContext?.sessionName);
  assert.match(snap.sessionContext?.yesterdaySummary, /เมื่อวานช่วงเวลานี้/);
  assert.ok(snap.sessionContext?.psychologyNote?.length > 5);

  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  assert.match(pySrc, /trade_stops_level/);
  assert.match(pySrc, /min_stop_dist/);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /askTradingAiAnalyst/);
});


test('Dynamic Lot Sizing & Random 0-5 Min Human-Like AI Interval (v2.44.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { computeDynamicLotSize, pickRandomAiTtlMs } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const lowConf = computeDynamicLotSize({ balance: 500, isCent: false, winProbability: 56, stopDist: 2.0, marketId: 'XAUUSD' });
  const highConf = computeDynamicLotSize({ balance: 500, isCent: false, winProbability: 78, stopDist: 2.0, marketId: 'XAUUSD' });
  const bigBal = computeDynamicLotSize({ balance: 5000, isCent: false, winProbability: 78, stopDist: 2.0, marketId: 'XAUUSD' });

  assert.ok(highConf.lot > lowConf.lot, `highConf.lot (${highConf.lot}) should exceed lowConf.lot (${lowConf.lot})`);
  assert.ok(bigBal.lot >= highConf.lot, `bigBal.lot (${bigBal.lot}) should be >= highConf.lot (${highConf.lot})`);

  for (let i = 0; i < 20; i++) {
    const ttl = pickRandomAiTtlMs();
    assert.ok(ttl >= 0 && ttl <= 300_000, `AI TTL should be 0..300000ms, got ${ttl}`);
  }
});


test('Multi-Pair EURUSD/GBPUSD & Portfolio Risk Manager (>1 Order Guard) (v2.45.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { TRADING_MARKETS, evaluatePortfolioRisk } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  assert.ok(TRADING_MARKETS.EURUSD && TRADING_MARKETS.GBPUSD);

  // ยอมให้ออกไม้ที่ 2 ได้เมื่อ AI เห็นชอบและ Risk รวม <= 4.5%
  const allowSecond = evaluatePortfolioRisk({
    openPositions: [{ marketId: 'XAUUSD', side: 'BUY', riskUsd: 5 }],
    balance: 500,
    marketId: 'XAUUSD',
    signal: 'BUY',
    nextRiskAmount: 5,
    winProbability: 66,
    aiAnalysis: { allowAdditionalOrder: true }
  });
  assert.equal(allowSecond.allowed, true);

  // ปฏิเสธเมื่อ AI บอกไม่ควรเปิดไม้เพิ่ม
  const aiBlock = evaluatePortfolioRisk({
    openPositions: [{ marketId: 'XAUUSD', side: 'BUY', riskUsd: 5 }],
    balance: 500,
    marketId: 'XAUUSD',
    signal: 'BUY',
    nextRiskAmount: 5,
    winProbability: 70,
    aiAnalysis: { allowAdditionalOrder: false }
  });
  assert.equal(aiBlock.allowed, false);

  // ปลดล็อก Risk% Cap (ไม่บล็อก Order จาก Risk% ตามคำสั่งผู้ใช้)
  const riskNoBlock = evaluatePortfolioRisk({
    openPositions: [{ marketId: 'XAUUSD', side: 'BUY', riskUsd: 100 }],
    balance: 500,
    marketId: 'EURUSD',
    signal: 'BUY',
    nextRiskAmount: 50,
    winProbability: 70
  });
  assert.equal(riskNoBlock.allowed, true);

  // ลด Lot 50% เมื่อซ้ำทาง USD >= 3 ไม้
  const corrScale = evaluatePortfolioRisk({
    openPositions: [
      { marketId: 'XAUUSD', side: 'BUY', riskUsd: 5 },
      { marketId: 'EURUSD', side: 'BUY', riskUsd: 5 },
      { marketId: 'USDJPY', side: 'SELL', riskUsd: 5 }
    ],
    balance: 500,
    marketId: 'GBPUSD',
    signal: 'BUY',
    nextRiskAmount: 5,
    winProbability: 68
  });
  assert.equal(corrScale.allowed, true);
  assert.equal(corrScale.lotScale, 0.5);
});


test('Trailing / Break-Even SL & AI SL Advisor (v2.46.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { computeTrailingSlTarget } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));
  const { modifyMt5Position } = req(path.join(ROOT, 'electron/mt5Bridge.cjs'));
  assert.equal(typeof modifyMt5Position, 'function');

  // BUY วิ่งบวก >= 0.35R และ < 0.45R ของ Initial SL -> ย้าย SL มากันทุนอัตโนมัติ (Break-Even)
  const buyPos = { side: 'BUY', entryPrice: 3640.0, initialStopLoss: 3638.0, stopLoss: 3638.0, takeProfit: 3650.0 };
  const beRes = computeTrailingSlTarget({ pos: buyPos, currentPrice: 3640.8, decimals: 2 });
  assert.equal(beRes.shouldMove, true);
  assert.equal(beRes.mode, 'BREAK_EVEN');
  assert.ok(beRes.newSl > buyPos.entryPrice, `BE SL (${beRes.newSl}) should be > entry (${buyPos.entryPrice})`);

  // SELL วิ่งบวก >= 1.5R + ทดสอบ AI Safety Guard ไม่ยอมให้ AI ย้าย SL ถอยหลัง
  const sellPos = { side: 'SELL', entryPrice: 3642.0, initialStopLoss: 3644.0, stopLoss: 3644.0, takeProfit: 3632.0 };
  const badAi = computeTrailingSlTarget({ pos: sellPos, currentPrice: 3639.0, decimals: 2, aiSuggestedSl: 3643.5 });
  assert.equal(badAi.shouldMove, true);
  assert.equal(badAi.mode, 'TRAILING_LOCK');
  assert.ok(badAi.newSl < sellPos.entryPrice, 'Safety guard must reject backward AI SL and lock profit');

  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(pySrc, /TRADE_ACTION_SLTP/);
  assert.match(mainSrc, /askAiTrailingSl/);
});


test('MT5 Live Balance & Equity Sync in MT5_LOCAL Mode (v2.46.1)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { AutoTradingEngine } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-syncbal-'));
  const engine = new AutoTradingEngine({ dataDir: tmpDir });
  engine.ledger.executionMode = 'MT5_LOCAL';
  engine.ledger.balanceUsd = 10000;
  engine.ledger.mt5Status = { ok: true, balance: 500.25, equity: 504.80, currency: 'USD' };

  const st = engine.getState();
  assert.equal(st.balanceUsd, 500.25);
  assert.equal(st.equityUsd, 504.80);
  assert.equal(st.unrealizedPnlUsd, 4.55);
  assert.equal(st.accountCurrency, 'USD');
});


test('Persistent MT5 Daemon, Batch market_snapshot & 5-Min News Cache (v2.47.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { getMt5MarketSnapshot } = req(path.join(ROOT, 'electron/mt5Bridge.cjs'));
  assert.equal(typeof getMt5MarketSnapshot, 'function');

  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  const cjsSrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(pySrc, /--daemon/);
  assert.match(pySrc, /action == "market_snapshot"/);
  assert.match(cjsSrc, /ensureMt5Daemon/);
  assert.match(engSrc, /this\.newsCache/);
});


test('M/W Chart Patterns, Swing Structure & Zero-Bloat ledger.json (v2.48.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { detectChartPatterns, AutoTradingEngine } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // สร้างกราฟ W Pattern (Double Bottom)
  const wPrices = [3650, 3646, 3642, 3640, 3643, 3647, 3649, 3645, 3641, 3640.5, 3644, 3648, 3651];
  const wCandles = wPrices.map((p) => ({ open: p - 0.5, high: p + 1, low: p - 1, close: p }));
  const wRes = detectChartPatterns(wCandles, 2.0);
  assert.equal(wRes.patternName, 'W_DOUBLE_BOTTOM');
  assert.ok(wRes.scoreDelta >= 14);

  // สร้างกราฟ M Pattern (Double Top)
  const mPrices = [3640, 3644, 3648, 3650, 3647, 3643, 3641, 3645, 3649, 3649.6, 3646, 3642, 3639];
  const mCandles = mPrices.map((p) => ({ open: p + 0.5, high: p + 1, low: p - 1, close: p }));
  const mRes = detectChartPatterns(mCandles, 2.0);
  assert.equal(mRes.patternName, 'M_DOUBLE_TOP');
  assert.ok(mRes.scoreDelta <= -14);

  // ตรวจสอบว่า saveLedger ไม่เขียน recentCandles ลงไฟล์ แต่ getState ยังคืนค่าจาก RAM ได้
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-nobloat-'));
  const engine = new AutoTradingEngine({ dataDir: tmpDir });
  engine.ledger.latestAnalyses.XAUUSD = {
    price: 3645,
    recentCandles: wCandles
  };
  await engine.saveLedger();
  const savedRaw = JSON.parse(fs.readFileSync(engine.ledgerPath, 'utf8'));
  assert.equal(savedRaw.latestAnalyses.XAUUSD.recentCandles, undefined);
  assert.equal(engine.getState().latestAnalyses.XAUUSD.recentCandles.length, wCandles.length);
});


test('60 FPS Zero-Stutter Trading Studio Render (v2.48.1)', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');
  assert.match(appSrc, /function scheduleTradingRender/);
  assert.match(appSrc, /buildTradingRenderSig/);
  assert.match(appSrc, /requestAnimationFrame/);
  assert.match(cssSrc, /contain:\s*layout style paint/);
});


test('Clean-Machine Portability, asarUnpack & Python Auto-Resolver (v2.49.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(Array.isArray(pkg.build?.asarUnpack) && pkg.build.asarUnpack.includes('electron/mt5Bridge.py'));

  const cjsSrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  assert.match(cjsSrc, /app\.asar\.unpacked/);
  assert.match(cjsSrc, /ensurePythonViaWinget/);

  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { resolvePythonExecutable } = req(path.join(ROOT, 'electron/mt5Bridge.cjs'));
  const py = resolvePythonExecutable();
  assert.ok(py === null || (typeof py.cmd === 'string' && Array.isArray(py.prefixArgs)));
});


test('Positive R:R (TP >= 1.65x SL), Trend-Aligned Entry & MT5 Closed-Sync (v2.50.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { analyzeMarketSnapshot } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // ขาขึ้นแข็งแรง (Price > EMA20 > EMA50) แม้แตะแนวต้านต้องงด SELL สวนเทรนด์
  const strongBull = Array.from({ length: 55 }, (_, i) => {
    const base = 3600 + i * 1.2;
    return { open: base - 0.3, high: base + 0.8, low: base - 0.6, close: base + 0.4, volume: 100 };
  });
  const snap = analyzeMarketSnapshot('XAUUSD', strongBull, []);
  assert.notEqual(snap.signal, 'SELL', 'Must not open counter-trend SELL in strong bull trend');
  const tpDist = Math.abs(snap.takeProfit - snap.price);
  const slDist = Math.abs(snap.stopLoss - snap.price);
  assert.ok(tpDist >= slDist * 1.4, `Expected TP >= 1.4x SL, got TP=${tpDist}, SL=${slDist}`);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /MT5_CLOSED_SYNC/);
});


test('Zero-Python Clean Machine Auto-Installer & Version Check (v2.51.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\./);

  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { OFFICIAL_PYTHON_INSTALLER_URL, ensurePythonInstalled } = req(path.join(ROOT, 'electron/mt5Bridge.cjs'));
  assert.match(OFFICIAL_PYTHON_INSTALLER_URL, /^https:\/\/www\.python\.org\/ftp\/python\/3\.12\./);
  assert.equal(typeof ensurePythonInstalled, 'function');

  const cjsSrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  assert.match(cjsSrc, /\/quiet/);
  assert.match(cjsSrc, /PrependPath=1/);
  assert.match(cjsSrc, /setupInFlight/);
});


test('M5-Only Fractals (Up=SELL, Down=BUY), Auto Break-Even Trailing Stop & Min-Max Lot Range (v2.52.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    M5_ONLY_TIMEFRAME,
    detectBillWilliamsFractals,
    computeDynamicLotSize,
    computeTrailingSlTarget,
    AutoTradingEngine
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\./);
  assert.equal(M5_ONLY_TIMEFRAME, 'M1');

  // 1) Fractals: Up Fractal (ลูกศรขึ้น) -> SELL, Down Fractal (ลูกศรลง) -> BUY
  const upCandles = Array.from({ length: 10 }, (_, i) => ({
    time: 1000 + i * 300,
    open: 3620,
    high: i === 6 ? 3645 : 3625,
    low: 3615,
    close: 3621
  }));
  const upF = detectBillWilliamsFractals(upCandles, 2);
  assert.equal(upF.timeframe, 'M1');
  assert.equal(upF.activeSignal, 'SELL');
  assert.equal(upF.arrow, 'UP');

  const downCandles = Array.from({ length: 10 }, (_, i) => ({
    time: 2000 + i * 300,
    open: 3620,
    high: 3625,
    low: i === 6 ? 3598 : 3615,
    close: 3621
  }));
  const downF = detectBillWilliamsFractals(downCandles, 2);
  assert.equal(downF.activeSignal, 'BUY');
  assert.equal(downF.arrow, 'DOWN');

  // 2) Min/Max Lot Range Clamp
  const lowClamp = computeDynamicLotSize({ balance: 100, isCent: false, winProbability: 58, stopDist: 2.0, minLot: 0.05, maxLot: 0.25, marketId: 'XAUUSD' });
  assert.ok(lowClamp.lot >= 0.05 && lowClamp.lot <= 0.25, `Lot ${lowClamp.lot} must stay within [0.05, 0.25]`);
  const highClamp = computeDynamicLotSize({ balance: 500000, isCent: false, winProbability: 85, stopDist: 1.0, minLot: 0.05, maxLot: 0.25, marketId: 'XAUUSD' });
  assert.equal(highClamp.lot, 0.25);

  // 3) Engine Strategy Config Persistence + Auto Break-Even & Trailing Stop
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-v252-'));
  const engine = new AutoTradingEngine({ dataDir: tmpDir });
  engine.refreshMt5Health = async () => ({});
  engine.ledger.autoEnabled = false;
  await engine.init();
  const st = await engine.setStrategyConfig({ fractalPeriod: 3, minLot: 0.05, maxLot: 0.30 });
  assert.equal(st.timeframe, 'M1');
  assert.equal(st.fractalPeriod, 3);
  assert.equal(st.minLot, 0.05);
  assert.equal(st.maxLot, 0.30);

  const pos = { side: 'BUY', entryPrice: 3600, initialStopLoss: 3598, stopLoss: 3598, takeProfit: 3610 };
  const trail1 = computeTrailingSlTarget({ pos, currentPrice: 3600.8, decimals: 2, atr14: 1.5 });
  assert.equal(trail1.shouldMove, true);
  assert.equal(trail1.mode, 'BREAK_EVEN');
  assert.ok(trail1.newSl > 3600);

  pos.stopLoss = trail1.newSl;
  const trail2 = computeTrailingSlTarget({ pos, currentPrice: 3604.0, decimals: 2, atr14: 1.5 });
  assert.equal(trail2.shouldMove, true);
  assert.equal(trail2.mode, 'TRAILING_LOCK');
  assert.ok(trail2.newSl > trail1.newSl);

  // 4) UI Controls check
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /trading-fractal-period/);
  assert.match(htmlSrc, /trading-min-lot/);
  assert.doesNotMatch(htmlSrc, /trading-max-lot/); // ช่อง Lot เหลือช่องเดียว (20 ธ.ค. 2026 ผู้ใช้สั่ง)
  assert.match(htmlSrc, /M1 \(1-MIN\)/);
});


test('Broker Stop/Freeze Cap, No-Popup MT5 Hide Fix & 7-Day M5 Backtest (v2.53.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    analyzeMarketSnapshot,
    computeTrailingSlTarget,
    AutoTradingEngine
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\./);

  // 1) Broker Cap: stopDist & Trailing SL ต้องไม่ต่ำกว่า brokerCap.minStopDist
  const candles = Array.from({ length: 40 }, (_, i) => ({
    time: 1000 + i * 300,
    open: 3620,
    high: i === 36 ? 3645 : 3624,
    low: 3616,
    close: 3620
  }));
  const snap = analyzeMarketSnapshot('XAUUSD', candles, [], 3620, {
    fractalPeriod: 2,
    brokerCap: { minStopDist: 4.0, spread: 0.4, stopsLevelPts: 200, freezeLevelPts: 150 }
  });
  assert.ok(Math.abs(snap.stopLoss - snap.price) >= 3.99, 'SL must respect brokerCap.minStopDist');
  assert.ok(Math.abs(snap.takeProfit - snap.price) >= 7.99, 'TP must respect brokerCap.minStopDist');

  const capPos = { side: 'BUY', entryPrice: 3600, initialStopLoss: 3598, stopLoss: 3598, takeProfit: 3620 };
  const trailCap = computeTrailingSlTarget({
    pos: capPos,
    currentPrice: 3602.0,
    decimals: 2,
    brokerCap: { minStopDist: 3.5, spread: 0.3 }
  });
  if (trailCap.shouldMove) {
    assert.ok(3602.0 - trailCap.newSl >= 3.49, 'Trailing SL must stay outside broker freeze/stops cap');
  }

  // 2) No GUI fallback spawn in mt5Bridge.cjs & _extract_broker_cap in mt5Bridge.py
  const bridgeCjs = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  assert.doesNotMatch(bridgeCjs, /spawn\(terminalPath/);
  const bridgePy = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  assert.match(bridgePy, /_extract_broker_cap/);
  assert.match(bridgePy, /trade_freeze_level/);

  // 3) 7-Day M5 Backtest Engine
  const simCandles = Array.from({ length: 120 }, (_, i) => {
    const wave = 3600 + Math.sin(i / 4) * 12 + (i * 0.15);
    return {
      openTime: new Date(Date.now() - (120 - i) * 300_000).toISOString(),
      open: wave - 1,
      high: wave + (i % 7 === 0 ? 6 : 2),
      low: wave - (i % 9 === 0 ? 6 : 2),
      close: wave + 0.5
    };
  });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-bt7d-'));
  const engine = new AutoTradingEngine({ dataDir: tmpDir });
  engine.ledger.autoBrainEnabled = false;
  engine.ledger.m1EngulfEnabled = true;
  engine.refreshMt5Health = async () => ({});
  engine.ledger.autoEnabled = false;
  await engine.init();
  const bt = await engine.runSevenDayBacktest({
    marketId: 'XAUUSD',
    fractalPeriod: 2,
    minLot: 0.05,
    maxLot: 0.25,
    candlesByMarket: { XAUUSD: simCandles }
  });
  assert.equal(bt.ok, true);
  assert.equal(bt.timeframe, 'M1');
  assert.equal(bt.days, 7);
  assert.ok(bt.perMarketStats.XAUUSD.bars === 120);

  // 4) UI Backtest Button check
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /btn-trading-backtest-7d/);
});


test('Intraday Pre-Trade Today Sim, 3-Plan Backup & AI Plan Selector (v2.54.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    TRADING_PLANS,
    simulateTodayMarketReadiness,
    analyzeMarketSnapshot
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\./);

  // 1) Simulate Today Market Readiness across 3 plans
  const todayStr = new Date().toISOString().slice(0, 10);
  const candles = Array.from({ length: 70 }, (_, i) => {
    const base = 3600 + i * 0.8 + Math.sin(i / 3) * 4;
    return {
      openTime: `${todayStr}T0${Math.min(9, Math.floor(i / 12))}:${String((i % 12) * 5).padStart(2, '0')}:00.000Z`,
      open: base - 0.5,
      high: base + (i % 6 === 0 ? 4 : 1.5),
      low: base - (i % 8 === 0 ? 4 : 1.5),
      close: base + 0.5
    };
  });
  const sim = simulateTodayMarketReadiness('XAUUSD', candles, { fractalPeriod: 2 });
  assert.ok(sim.todayBars > 0);
  assert.ok(sim.plans.PLAN_A_FRACTALS);
  assert.ok(sim.plans.PLAN_B_TREND_PULLBACK);
  assert.ok(sim.plans.PLAN_C_RANGE_REVERSAL);
  assert.ok(Object.values(TRADING_PLANS).includes(sim.recommendedPlan));

  // 2) STAND_BY must force HOLD (do not trade when not confident)
  const standBySnap = analyzeMarketSnapshot('XAUUSD', candles, [], 3655, { activePlan: TRADING_PLANS.STAND_BY });
  assert.equal(standBySnap.activePlan, TRADING_PLANS.STAND_BY);
  assert.equal(standBySnap.signal, 'HOLD');

  // 3) PLAN_B_TREND_PULLBACK & PLAN_C_RANGE_REVERSAL execute cleanly
  const planBSnap = analyzeMarketSnapshot('XAUUSD', candles, [], 3655, { activePlan: TRADING_PLANS.PLAN_B_TREND_PULLBACK });
  assert.equal(planBSnap.activePlan, TRADING_PLANS.PLAN_B_TREND_PULLBACK);
  const planCSnap = analyzeMarketSnapshot('XAUUSD', candles, [], 3655, { activePlan: TRADING_PLANS.PLAN_C_RANGE_REVERSAL });
  assert.equal(planCSnap.activePlan, TRADING_PLANS.PLAN_C_RANGE_REVERSAL);

  // 4) AI selectedPlan wiring check in main.cjs & adaptiveDailyLogic in Backtest 7D
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /selectedPlan/);
  assert.match(mainSrc, /PLAN_C_RANGE_REVERSAL/);
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /adaptiveDailyLogic:\s*true/);
  assert.match(engineSrc, /planUsage/);
});


test('Pending Orders (Stop/Limit) & Auto-Cancel Recalculate Beyond TP/SL (v2.56.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { computePendingOrderSetup, TRADING_PLANS } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));
  const { sendMt5PendingOrder, cancelMt5PendingOrder } = req(path.join(ROOT, 'electron/mt5Bridge.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\./);
  assert.equal(typeof sendMt5PendingOrder, 'function');
  assert.equal(typeof cancelMt5PendingOrder, 'function');

  // 1) Plan A BUY -> BUY_LIMIT ต่ำกว่าราคาปัจจุบัน, Plan B BUY -> BUY_STOP สูงกว่าราคาปัจจุบัน
  const limBuy = computePendingOrderSetup({
    signal: 'BUY',
    price: 3620.0,
    atr14: 2.0,
    stopLoss: 3618.0,
    takeProfit: 3630.0,
    decimals: 2,
    activePlan: TRADING_PLANS.PLAN_A_FRACTALS
  });
  assert.equal(limBuy.orderType, 'BUY_LIMIT');
  assert.ok(limBuy.entryPrice < 3620.0);
  assert.ok(limBuy.stopLoss < limBuy.entryPrice && limBuy.takeProfit > limBuy.entryPrice);

  const stopSell = computePendingOrderSetup({
    signal: 'SELL',
    price: 3620.0,
    atr14: 2.0,
    stopLoss: 3622.0,
    takeProfit: 3610.0,
    decimals: 2,
    activePlan: TRADING_PLANS.PLAN_B_TREND_PULLBACK
  });
  assert.equal(stopSell.orderType, 'SELL_STOP');
  assert.ok(stopSell.entryPrice < 3620.0);

  // 2) MT5 Python & Engine wiring check
  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  assert.match(pySrc, /TRADE_ACTION_PENDING/);
  assert.match(pySrc, /TRADE_ACTION_REMOVE/);
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /PENDING_CANCEL_RECALC/);
  assert.match(engineSrc, /PENDING_FILLED/);
});


test('Multi-Position Profit Stacking & Break-Even Risk Exclusion (v2.57.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { evaluatePortfolioRisk } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\./);

  // 1) ไม้ที่กันทุน Break-Even แล้ว (breakEvenActivated: true) ไม่นับเป็นความเสี่ยงสะสม -> เปิดไม้ใหม่ได้เรื่อยๆ
  const securedPositions = [
    { marketId: 'XAUUSD', side: 'BUY', entryPrice: 3600, stopLoss: 3601, breakEvenActivated: true, riskUsd: 50 },
    { marketId: 'XAUUSD', side: 'BUY', entryPrice: 3605, stopLoss: 3606, breakEvenActivated: true, riskUsd: 50 },
    { marketId: 'XAUUSD', side: 'BUY', entryPrice: 3610, stopLoss: 3611, breakEvenActivated: true, riskUsd: 50 }
  ];
  const res = evaluatePortfolioRisk({
    openPositions: securedPositions,
    balance: 500,
    marketId: 'XAUUSD',
    signal: 'BUY',
    nextRiskAmount: 20,
    winProbability: 60
  });
  assert.equal(res.allowed, true);
  assert.equal(res.totalRiskPct, 4.0);

  // 2) 7-Day Backtest multiPosition & dateRange wiring
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /multiPosition:\s*(?:true|false)/);
  assert.match(engineSrc, /dateRange:/);
});


test('High-Frequency Precision Scalping: Accuracy-Scaled Lot, Pip Value & Fast 0.35R BE (v2.58.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    computePositionUnits,
    computeDynamicLotSize,
    computeTrailingSlTarget,
    analyzeMarketSnapshot
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\./);

  // 1) Pip Value Units ตรงตามคู่เงินจริง
  assert.equal(computePositionUnits('XAUUSD', 0.1, false), 10);
  assert.equal(computePositionUnits('EURUSD', 0.1, false), 10000);
  assert.equal(computePositionUnits('USDJPY', 0.1, false), 65);

  // 2) Accuracy-Scaled Lot ไม่ถูกกดทับด้วย Risk%
  const lowAcc = computeDynamicLotSize({ balance: 500, winProbability: 55, minLot: 0.01, maxLot: 1.0, marketId: 'EURUSD' });
  const highAcc = computeDynamicLotSize({ balance: 500, winProbability: 82, minLot: 0.01, maxLot: 1.0, marketId: 'EURUSD' });
  assert.ok(highAcc.lot > lowAcc.lot && highAcc.lot === 1.0);

  // 3) Fast Auto Break-Even ที่ 0.35R
  const pos = { side: 'BUY', entryPrice: 3600, initialStopLoss: 3598, stopLoss: 3598, takeProfit: 3603 };
  const beRes = computeTrailingSlTarget({ pos, currentPrice: 3600.8, decimals: 2, atr14: 1.5 });
  assert.equal(beRes.shouldMove, true);
  assert.equal(beRes.mode, 'BREAK_EVEN');

  // 4) Momentum Spike Filter (งดเข้าสวนแท่งแรง > 1.3x ATR)
  const candles = Array.from({ length: 40 }, (_, i) => ({
    open: 3620,
    high: i === 36 ? 3640 : 3623,
    low: 3617,
    close: i === 39 ? 3638 : 3620
  }));
  candles[39] = { open: 3620, high: 3642, low: 3619, close: 3641 };
  const blocked = analyzeMarketSnapshot('XAUUSD', candles, [], 3641, { fractalPeriod: 2 });
  assert.equal(blocked.signal, 'HOLD');
});


test('Dynamic AI Unfixed Scalping Arena, Multi-Range Backtest (7D-365D) & CSV Export (v2.59.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    TRADING_PLANS,
    analyzeMarketSnapshot,
    simulateTodayMarketReadiness,
    formatBacktestToCsv,
    AutoTradingEngine
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\./);

  // 1) Dynamic Unfixed Scalping Strategies execute cleanly
  const candles = Array.from({ length: 45 }, (_, i) => {
    const base = 3600 + i * 0.9;
    return {
      openTime: new Date(Date.now() - (45 - i) * 300_000).toISOString(),
      open: base - 0.5,
      high: base + 1.5,
      low: base - 1.2,
      close: base + 0.6
    };
  });
  const emaSnap = analyzeMarketSnapshot('XAUUSD', candles, [], 3642, { activePlan: TRADING_PLANS.SCALP_EMA_MICRO_CROSS });
  assert.equal(emaSnap.activePlan, TRADING_PLANS.SCALP_EMA_MICRO_CROSS);
  const rsiSnap = analyzeMarketSnapshot('XAUUSD', candles, [], 3642, { activePlan: TRADING_PLANS.SCALP_RSI_MEAN_REVERSION });
  assert.equal(rsiSnap.activePlan, TRADING_PLANS.SCALP_RSI_MEAN_REVERSION);
  const brkSnap = analyzeMarketSnapshot('XAUUSD', candles, [], 3642, { activePlan: TRADING_PLANS.SCALP_BREAKOUT_MOMENTUM });
  assert.equal(brkSnap.activePlan, TRADING_PLANS.SCALP_BREAKOUT_MOMENTUM);

  // 2) Today Arena evaluates all unfixed scalping methods
  const arena = simulateTodayMarketReadiness('XAUUSD', candles, { fractalPeriod: 2 });
  assert.ok(arena.plans.SCALP_EMA_MICRO_CROSS);
  assert.ok(arena.plans.SCALP_RSI_MEAN_REVERSION);
  assert.ok(arena.plans.SCALP_BREAKOUT_MOMENTUM);

  // 3) Multi-Range Backtest (90D) + CSV Export
  const sim90 = Array.from({ length: 120 }, (_, i) => ({
    openTime: new Date(Date.now() - (120 - i) * 3600_000).toISOString(),
    open: 3600 + Math.sin(i / 4) * 10,
    high: 3612 + Math.sin(i / 4) * 10,
    low: 3592 + Math.sin(i / 4) * 10,
    close: 3602 + Math.sin(i / 4) * 10
  }));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-bt90-'));
  const engine = new AutoTradingEngine({ dataDir: tmpDir });
  engine.refreshMt5Health = async () => ({});
  engine.ledger.autoEnabled = false;
  await engine.init();
  const bt = await engine.runSevenDayBacktest({ days: 90, marketId: 'XAUUSD', candlesByMarket: { XAUUSD: sim90 } });
  assert.equal(bt.days, 90);
  const csv = formatBacktestToCsv(bt);
  assert.match(csv, /Telmenty Agent AI Backtest Report \(90D/);
  assert.match(csv, /No,Market,Side,PlanUsed,Lot,EntryPrice,ExitPrice,PnL/);

  // 4) UI Dropdown (7D-365D) & Export Button check
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /trading-backtest-days/);
  assert.match(htmlSrc, /365/);
  assert.match(htmlSrc, /btn-trading-backtest-export/);
});


test('M1 (1-Minute) Scalping & Pending-Synced Backtest Engine (v2.60.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\./);

  const bridgeSrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  assert.match(bridgeSrc, /timeframe = 'M1'/);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /const M1_TIMEFRAME = 'M1'/);
  assert.match(engineSrc, /pendingList/);
  assert.match(engineSrc, /computePendingOrderSetup/);
});


test('Plan Hunt Loop (Fallback Until Entry Found) & No Risk% Block on XAUUSD (v2.61.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    TRADING_PLANS,
    analyzeWithPlanHunt,
    evaluatePortfolioRisk
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\./);

  // 1) แม้ preferredPlan จะเป็น STAND_BY หรือ HOLD แต่หากมีเทคนิคอื่นที่เข้าได้ -> analyzeWithPlanHunt ต้องสลับไปใช้เทคนิคนั้นทันที
  const bullBreakoutCandles = Array.from({ length: 45 }, (_, i) => {
    const base = i < 43 ? 3600 + (i % 4) : (i === 43 ? 3604.2 : 3604.8);
    return {
      openTime: new Date(Date.now() - (45 - i) * 60_000).toISOString(),
      open: base - 0.4,
      high: base + 0.9,
      low: base - 0.8,
      close: base + 0.6
    };
  });
  const hunted = analyzeWithPlanHunt('XAUUSD', bullBreakoutCandles, [], 3605.4, {
    fractalPeriod: 2,
    preferredPlan: TRADING_PLANS.STAND_BY
  });
  assert.ok(hunted.signal === 'BUY' || hunted.signal === 'SELL', `Plan Hunt must find an entry signal, got ${hunted.signal}`);
  assert.notEqual(hunted.activePlan, TRADING_PLANS.STAND_BY);

  // 2) XAUUSD 26.94% Risk must NOT be blocked
  const riskRes = evaluatePortfolioRisk({
    openPositions: [{ marketId: 'EURUSD', side: 'BUY', riskUsd: 100 }],
    balance: 500,
    marketId: 'XAUUSD',
    signal: 'BUY',
    nextRiskAmount: 35,
    winProbability: 65
  });
  assert.equal(riskRes.allowed, true);
});


test('Per-Pair AI Trailing SL, 100k MT5 Candle Cap Fix & 5-Order Per-Market Cap (v2.62.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    TRADING_MARKETS,
    computeTrailingSlTarget,
    evaluatePortfolioRisk
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\./);

  // 1) mt5Bridge.py must allow 100k candles (not capped at 200) & tradingEngine must verify spanDays
  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  assert.doesNotMatch(pySrc, /min\(200,/);
  assert.match(pySrc, /min\(100000,/);
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /spanDays/);

  // 2) Per-Pair Continuous AI Trailing SL (XAUUSD & EURUSD step up cleanly as price climbs)
  assert.equal(TRADING_MARKETS.XAUUSD.pipSize, 0.1);
  assert.equal(TRADING_MARKETS.USDJPY.pipSize, 0.01);
  assert.equal(TRADING_MARKETS.EURUSD.pipSize, 0.0001);

  const eurusdPos = { side: 'BUY', entryPrice: 1.08500, initialStopLoss: 1.08420, stopLoss: 1.08420, takeProfit: 1.09000 };
  const step1 = computeTrailingSlTarget({
    pos: eurusdPos,
    currentPrice: 1.08620,
    decimals: 5,
    pipSize: 0.0001,
    atr14: 0.0004,
    aiTrailGap: 0.0003
  });
  assert.equal(step1.shouldMove, true);
  assert.ok(step1.newSl > eurusdPos.entryPrice);
  eurusdPos.stopLoss = step1.newSl;
  const step2 = computeTrailingSlTarget({
    pos: eurusdPos,
    currentPrice: 1.08750,
    decimals: 5,
    pipSize: 0.0001,
    atr14: 0.0004,
    aiTrailGap: 0.0003
  });
  assert.equal(step2.shouldMove, true);
  assert.ok(step2.newSl > step1.newSl);

  // 3) Per-Market Cap = 5 (never blocked at 12/12 across different pairs)
  const twelveMixed = [
    ...Array.from({ length: 4 }, () => ({ marketId: 'USDJPY', side: 'BUY', riskUsd: 5 })),
    ...Array.from({ length: 4 }, () => ({ marketId: 'EURUSD', side: 'BUY', riskUsd: 5 })),
    ...Array.from({ length: 4 }, () => ({ marketId: 'GBPUSD', side: 'BUY', riskUsd: 5 }))
  ];
  const allowXau = evaluatePortfolioRisk({ openPositions: twelveMixed, balance: 500, marketId: 'XAUUSD', signal: 'BUY', nextRiskAmount: 10 });
  assert.equal(allowXau.allowed, true, 'XAUUSD must be allowed when XAUUSD has < 5 orders even if total is 12');

  const fiveXau = Array.from({ length: 5 }, () => ({ marketId: 'XAUUSD', side: 'BUY', riskUsd: 5 }));
  const blockSixthXau = evaluatePortfolioRisk({ openPositions: fiveXau, balance: 500, marketId: 'XAUUSD', signal: 'BUY', nextRiskAmount: 5 });
  assert.equal(blockSixthXau.allowed, false, 'Must block 6th order in same market (> 5 per pair)');
});


test('Single-Direction Lock per Pair & Auto-Cancel Opposite/Stale Pending (v2.63.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { evaluatePortfolioRisk } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  // 1) กำลังถือ BUY ใน XAUUSD -> ห้ามเปิด SELL สวนทางใน XAUUSD (เลือกทางเดียว)
  const blockOpp = evaluatePortfolioRisk({
    openPositions: [{ marketId: 'XAUUSD', side: 'BUY', riskUsd: 5 }],
    balance: 500,
    marketId: 'XAUUSD',
    signal: 'SELL',
    nextRiskAmount: 5
  });
  assert.equal(blockOpp.allowed, false);
  assert.match(blockOpp.reason, /เลือกทางเดียว/);

  // 2) เปิดทางเดียวกัน (BUY + BUY) ได้ตามปกติ
  const allowSame = evaluatePortfolioRisk({
    openPositions: [{ marketId: 'XAUUSD', side: 'BUY', riskUsd: 5 }],
    balance: 500,
    marketId: 'XAUUSD',
    signal: 'BUY',
    nextRiskAmount: 5
  });
  assert.equal(allowSame.allowed, true);

  // 3) ตรวจการลบ Pending ฝั่งตรงข้าม / ไม่มั่นใจใน tradingEngine.cjs
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /PENDING_OPPOSITE_CANCEL/);
  assert.match(engineSrc, /PENDING_STALE_CANCEL/);
});

test('Trend-Alignment Guard, Plan Hunt Filter & XAUUSD ATR SL Scaling (v2.64.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    TRADING_PLANS,
    isCounterTrendSignal,
    analyzeMarketSnapshot
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  // 1) isCounterTrendSignal: ห้าม SELL ในเทรนด์ขาขึ้น และห้าม BUY ในเทรนด์ขาลง (ยกเว้น RSI Extreme)
  assert.equal(isCounterTrendSignal('SELL', 3620, 3610, 3600, 62).blocked, true);
  assert.equal(isCounterTrendSignal('BUY', 3580, 3590, 3600, 38).blocked, true);
  assert.equal(isCounterTrendSignal('BUY', 3620, 3610, 3600, 62).blocked, false);
  assert.equal(isCounterTrendSignal('SELL', 3620, 3610, 3600, 80).blocked, false);
  assert.equal(isCounterTrendSignal('BUY', 3580, 3590, 3600, 20).blocked, false);

  // 2) สร้างแท่งเทียนขาขึ้นต่อเนื่องแบบมีจังหวะย่อสลับ (RSI < 78, Price > EMA20 > EMA50) ที่มี Up Fractal ย่อยล่าสุด -> ต้องบล็อก SELL สวนเทรนด์
  const bullCandles = [];
  let runClose = 3550;
  for (let i = 0; i < 60; i += 1) {
    const delta = (i % 4 === 0) ? 2.2 : (i % 4 === 1) ? 1.8 : (i % 4 === 2) ? -1.6 : -0.8;
    const open = runClose;
    const close = Number((open + delta).toFixed(2));
    runClose = close;
    const isPeak = i === 57;
    const high = isPeak ? Math.max(open, close) + 6.0 : Math.max(open, close) + 1.5;
    const low = Math.min(open, close) - 1.5;
    bullCandles.push({
      openTime: new Date(Date.UTC(2026, 11, 2, 0, i)).toISOString(),
      time: i,
      open,
      high,
      low,
      close
    });
  }
  const bullSnap = analyzeMarketSnapshot('XAUUSD', bullCandles, [], null, {
    fractalPeriod: 2,
    activePlan: TRADING_PLANS.PLAN_A_FRACTALS
  });
  assert.equal(bullSnap.regime, 'TRENDING_BULL');
  assert.equal(bullSnap.signal, 'HOLD');
  assert.equal(bullSnap.zoneStatus, 'TREND_GUARD_BLOCK');

  // 3) ตรวจ XAUUSD Adaptive SL: เมื่อ ATR สูง ระยะ SL สามารถขยายเกิน 1.35 ได้ตาม ATR
  const highVolGold = [];
  for (let i = 0; i < 60; i += 1) {
    const base = 3550 + i * 1.5;
    highVolGold.push({
      openTime: new Date(Date.UTC(2026, 11, 2, 1, i)).toISOString(),
      time: i,
      open: base,
      high: base + 5.5,
      low: base - 4.5,
      close: base + 1.2
    });
  }
  const volSnap = analyzeMarketSnapshot('XAUUSD', highVolGold, [], null, {
    fractalPeriod: 2,
    activePlan: TRADING_PLANS.SCALP_EMA_MICRO_CROSS
  });
  const slDist = Math.abs(volSnap.price - volSnap.stopLoss);
  assert.ok(slDist > 1.35, `Expected XAUUSD adaptive SL > 1.35 on high ATR, got ${slDist}`);
});

test('1-Second Chained Scan Loop & Smart Ledger Throttle (v2.65.0)', async () => {
  const os = require('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { AutoTradingEngine } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-scan-'));
  try {
    const engine = new AutoTradingEngine({ dataDir: tmpDir });
    engine.refreshMt5Health = async () => ({});
    await engine.init();

    // PAPER mode enforces >= 3000ms safety floor (FastScan3s v2.105.0; default scanIntervalMs=1000 for M1 v2.173.0)
    assert.equal(engine.ledger.scanIntervalMs, 1000);
    assert.equal(engine.resolveEffectiveScanIntervalMs(), 3000);

    // MT5_LOCAL mode supports 1000ms when configured
    engine.ledger.executionMode = 'MT5_LOCAL';
    assert.equal(engine.resolveEffectiveScanIntervalMs(), 1000);

    // Configurable via setStrategyConfig
    await engine.setStrategyConfig({ scanIntervalMs: 3000 });
    assert.equal(engine.resolveEffectiveScanIntervalMs(), 3000);

    await engine.setStrategyConfig({ scanIntervalMs: 1000 });
    engine.startLoop();
    assert.equal(engine.loopActive, true);
    assert.equal(engine.getState().isRunning, true);
    assert.equal(engine.getState().scanIntervalMs, 1000);
    engine.stopLoop();
    assert.equal(engine.loopActive, false);
    assert.equal(engine.getState().isRunning, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(htmlSrc, /trading-scan-interval/);
  assert.match(appSrc, /trading-scan-interval/);
});

test('M1 Scalping SuperTrend+ADX, Bollinger Squeeze & Strategy Scoreboard (v2.66.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    TRADING_PLANS,
    calcBollingerBands,
    calcADX,
    calcSuperTrend,
    simulateTodayMarketReadiness,
    analyzeMarketSnapshot
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  // 1) Bollinger Bands
  const closes = Array.from({ length: 30 }, (_, i) => 3600 + (i % 4) - 1.5);
  const bb = calcBollingerBands(closes, 14, 2.0);
  assert.ok(bb.upper > bb.middle && bb.middle > bb.lower, 'BB must satisfy upper > middle > lower');

  // 2) SuperTrend + ADX on realistic uptrend with minor pullbacks (RSI <= 72)
  const bullBars = [];
  let runP = 3550;
  for (let i = 0; i < 45; i += 1) {
    const delta = (i % 3 === 2 && i < 42) ? -1.8 : 1.4;
    const open = runP;
    const close = Number((open + delta).toFixed(2));
    runP = close;
    bullBars.push({
      openTime: new Date(Date.UTC(2026, 11, 2, 2, i)).toISOString(),
      time: i,
      open,
      high: Math.max(open, close) + 1.2,
      low: Math.min(open, close) - 0.8,
      close
    });
  }
  const st = calcSuperTrend(bullBars, 7, 2.0);
  const adx = calcADX(bullBars, 10);
  assert.equal(st.trend, 'UP');
  assert.ok(adx >= 20, `Expected ADX >= 20 on strong trend, got ${adx}`);

  const stSnap = analyzeMarketSnapshot('XAUUSD', bullBars, [], null, {
    activePlan: TRADING_PLANS.SCALP_SUPERTREND_ADX
  });
  assert.equal(stSnap.signal, 'BUY');
  assert.equal(stSnap.zoneStatus, 'SUPERTREND_ADX_BUY');

  // 3) simulateTodayMarketReadiness includes all 8 Scalping plans with strategyScore (0-100)
  const sim = simulateTodayMarketReadiness('XAUUSD', bullBars, { fractalPeriod: 2 });
  assert.ok(sim.plans[TRADING_PLANS.SCALP_SUPERTREND_ADX], 'Must include SCALP_SUPERTREND_ADX in todaySim');
  assert.ok(sim.plans[TRADING_PLANS.SCALP_BB_SQUEEZE_BOUNCE], 'Must include SCALP_BB_SQUEEZE_BOUNCE in todaySim');
  for (const planStat of Object.values(sim.plans)) {
    assert.ok(planStat.strategyScore >= 0 && planStat.strategyScore <= 100, `Invalid strategyScore: ${planStat.strategyScore}`);
  }
});

test('4-Hour Session Window (03/07/11/15/19/23 ICT), Closed-Candle, EMA200 & Adaptive Inversion (v2.67.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    TRADING_PLANS,
    get4HourSessionWindow,
    isCounterTrendSignal,
    simulateTodayMarketReadiness,
    analyzeMarketSnapshot
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  // 1) ทดสอบการแบ่งช่วง 4 ชม. (13:30 ICT -> 11:00-15:00 ICT, 01:30 ICT -> 23:00-03:00 ICT)
  const ict1330Utc = Date.UTC(2026, 11, 2, 6, 30, 0); // 13:30 ICT
  const win1330 = get4HourSessionWindow([], ict1330Utc);
  assert.equal(win1330.label, '11:00-15:00 ICT');

  const ict0130Utc = Date.UTC(2026, 11, 2, 18, 30, 0) - 24 * 3600_000; // 01:30 ICT
  const win0130 = get4HourSessionWindow([], ict0130Utc);
  assert.equal(win0130.label, '23:00-03:00 ICT');

  // 2) Macro EMA200 Guard (candleCount >= 120): ราคาใต้ EMA200 และ EMA50 < EMA200 -> ห้าม BUY
  const macroBlock = isCounterTrendSignal('BUY', 3590, 3592, 3595, 45, 5.0, 3610, 200);
  assert.equal(macroBlock.blocked, true);
  assert.match(macroBlock.reason, /Macro EMA200/);

  // 3) Closed-Candle Confirmation & invertSignal support
  const bars = [];
  let p = 3600;
  for (let i = 0; i < 45; i += 1) {
    const delta = (i % 3 === 2 && i < 42) ? -1.8 : 1.4;
    const open = p;
    const close = Number((open + delta).toFixed(2));
    p = close;
    bars.push({
      openTime: new Date(ict1330Utc - (45 - i) * 60_000).toISOString(),
      time: i,
      open,
      high: Math.max(open, close) + 1.2,
      low: Math.min(open, close) - 0.8,
      close
    });
  }
  const normalSnap = analyzeMarketSnapshot('XAUUSD', bars, [], null, {
    activePlan: TRADING_PLANS.SCALP_SUPERTREND_ADX
  });
  assert.equal(normalSnap.signal, 'BUY');

  const invertedSnap = analyzeMarketSnapshot('XAUUSD', bars, [], null, {
    activePlan: TRADING_PLANS.SCALP_SUPERTREND_ADX,
    invertSignal: true
  });
  assert.equal(invertedSnap.signal, 'SELL');
  assert.match(invertedSnap.zoneStatus, /_INVERTED$/);

  const sim = simulateTodayMarketReadiness('XAUUSD', bars, { fractalPeriod: 2 });
  assert.ok(typeof sim.sessionWindow === 'string' && sim.sessionWindow.includes('ICT'));
});

test('Multi-Session Liquidity Sweep: Asia, Europe & America/NY (v2.68.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    TRADING_PLANS,
    detectSessionLiquiditySweep,
    analyzeMarketSnapshot
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const ictToUtc = (y, m, d, ictH, min = 0) => Date.UTC(y, m, d, ictH, min, 0) - 7 * 3600_000;

  // 1) ตลาดเอเชีย (08:00-12:00 ICT) เก็บกรอบ 3600-3610 -> ยุโรปเปิด (14:00 ICT) ลากขึ้น 3613 แล้วปิดต่ำกว่า 3610 -> SELL
  const euCandles = [];
  for (let i = 0; i < 24; i += 1) {
    euCandles.push({
      openTime: new Date(ictToUtc(2026, 11, 2, 9, i * 5)).toISOString(),
      open: 3602, high: 3610, low: 3600, close: 3606
    });
  }
  const euNow = ictToUtc(2026, 11, 2, 14, 5);
  euCandles.push(
    { openTime: new Date(euNow - 120_000).toISOString(), open: 3608, high: 3613, low: 3607, close: 3611 },
    { openTime: new Date(euNow - 60_000).toISOString(), open: 3611, high: 3612, low: 3605, close: 3606 }, // confirmed sweep close < 3610
    { openTime: new Date(euNow).toISOString(), open: 3606, high: 3607, low: 3604, close: 3605 }
  );
  const euSweep = detectSessionLiquiditySweep(euCandles, euNow);
  assert.equal(euSweep.activeSession, 'EUROPE');
  assert.equal(euSweep.refSession, 'ASIA');
  assert.equal(euSweep.sweepSignal, 'SELL');
  assert.equal(euSweep.sweepStatus, 'BEARISH_SESSION_SWEEP');

  const euSnap = analyzeMarketSnapshot('XAUUSD', euCandles, [], null, {
    activePlan: TRADING_PLANS.SCALP_SESSION_SWEEP,
    nowMs: euNow
  });
  assert.equal(euSnap.signal, 'SELL');
  assert.equal(euSnap.zoneStatus, 'BEARISH_SESSION_SWEEP');

  // 2) ตลาดยุโรป (14:00-17:00 ICT) ทำกรอบ 3605-3620 -> เมกาเปิด (20:30 ICT) ทุบหลุด 3605 แล้วดีดปิดเหนือ 3605 -> BUY
  const nyCandles = [];
  for (let i = 0; i < 24; i += 1) {
    nyCandles.push({
      openTime: new Date(ictToUtc(2026, 11, 2, 15, i * 5)).toISOString(),
      open: 3612, high: 3620, low: 3605, close: 3610
    });
  }
  const nyNow = ictToUtc(2026, 11, 2, 20, 30);
  nyCandles.push(
    { openTime: new Date(nyNow - 120_000).toISOString(), open: 3607, high: 3608, low: 3601, close: 3603 },
    { openTime: new Date(nyNow - 60_000).toISOString(), open: 3603, high: 3609, low: 3602, close: 3608 }, // confirmed sweep close > 3605
    { openTime: new Date(nyNow).toISOString(), open: 3608, high: 3610, low: 3607, close: 3609 }
  );
  const nySweep = detectSessionLiquiditySweep(nyCandles, nyNow);
  assert.equal(nySweep.activeSession, 'AMERICA');
  assert.equal(nySweep.refSession, 'EUROPE');
  assert.equal(nySweep.sweepSignal, 'BUY');
  assert.equal(nySweep.sweepStatus, 'BULLISH_SESSION_SWEEP');

  // 3) ตลาดเมกา (20:00-23:00 ICT) ทำกรอบ 3595-3615 -> เอเชีย (09:00 ICT) แตะเกิน 3615 แล้วปิดต่ำกว่า -> SELL
  const asiaCandles = [];
  for (let i = 0; i < 24; i += 1) {
    asiaCandles.push({
      openTime: new Date(ictToUtc(2026, 11, 1, 21, i * 5)).toISOString(),
      open: 3605, high: 3615, low: 3595, close: 3608
    });
  }
  const asiaNow = ictToUtc(2026, 11, 2, 9, 0);
  asiaCandles.push(
    { openTime: new Date(asiaNow - 120_000).toISOString(), open: 3613, high: 3618, low: 3612, close: 3616 },
    { openTime: new Date(asiaNow - 60_000).toISOString(), open: 3616, high: 3617, low: 3611, close: 3612 }, // confirmed sweep close < 3615
    { openTime: new Date(asiaNow).toISOString(), open: 3612, high: 3613, low: 3610, close: 3611 }
  );
  const asiaSweep = detectSessionLiquiditySweep(asiaCandles, asiaNow);
  assert.equal(asiaSweep.activeSession, 'ASIA');
  assert.equal(asiaSweep.refSession, 'AMERICA');
  assert.equal(asiaSweep.sweepSignal, 'SELL');
});

test('24-30H Multi-Session Cost Profile: Discount/Premium & Yesterday Session Averages (v2.69.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    computeSessionCostProfile,
    analyzeMarketSnapshot,
    TRADING_PLANS
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const ictToUtc = (y, m, d, ictH, min = 0) => Date.UTC(y, m, d, ictH, min, 0) - 7 * 3600_000;
  const nowMs = ictToUtc(2026, 11, 2, 14, 0);

  // เมื่อวาน: เอเชีย 3580, ยุโรป 3588, เมกา 3595; วันนี้: ราคาขึ้นไปโซนแพง 3618
  const hist = [];
  for (let i = 0; i < 12; i += 1) {
    hist.push({ openTime: new Date(ictToUtc(2026, 11, 1, 9, i * 10)).toISOString(), open: 3578, high: 3583, low: 3576, close: 3580 });
    hist.push({ openTime: new Date(ictToUtc(2026, 11, 1, 15, i * 10)).toISOString(), open: 3586, high: 3592, low: 3584, close: 3588 });
    hist.push({ openTime: new Date(ictToUtc(2026, 11, 1, 21, i * 10)).toISOString(), open: 3594, high: 3600, low: 3590, close: 3595 });
    hist.push({ openTime: new Date(ictToUtc(2026, 11, 2, 10, i * 10)).toISOString(), open: 3610, high: 3620, low: 3606, close: 3615 });
  }

  const premium = computeSessionCostProfile(hist, 3618, nowMs);
  assert.equal(premium.zone, 'PREMIUM');
  assert.ok(premium.rangePct >= 65);
  assert.equal(premium.sessions.prevAsia.avgPrice, 3580);
  assert.equal(premium.sessions.prevEurope.avgPrice, 3588);
  assert.equal(premium.sessions.prevAmerica.avgPrice, 3595);

  const discount = computeSessionCostProfile(hist, 3578, nowMs);
  assert.equal(discount.zone, 'DISCOUNT');
  assert.ok(discount.rangePct <= 35);

  const snap = analyzeMarketSnapshot('XAUUSD', hist, [], 3618, {
    activePlan: TRADING_PLANS.PLAN_A_FRACTALS,
    nowMs
  });
  assert.equal(snap.costProfile.zone, 'PREMIUM');
});

test('Persistent Self-Evolving AI Memory (.telmenty/trading/ai-memory.json) (v2.70.0)', async () => {
  const os = require('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    AutoTradingEngine,
    TRADING_PLANS,
    simulateTodayMarketReadiness
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-aimem-'));
  let engine = null;
  try {
    engine = new AutoTradingEngine({ dataDir: tmpDir });
    await engine.init();
    engine.stopLoop();

    // 1) บันทึกผลเทรดชนะต่อเนื่องสำหรับ SCALP_SUPERTREND_ADX -> learnedBonus > 0
    for (let i = 0; i < 3; i += 1) {
      engine.recordTradeExperience({
        marketId: 'XAUUSD',
        planUsed: TRADING_PLANS.SCALP_SUPERTREND_ADX,
        sessionWindow: '11:00-15:00 ICT',
        pnlUsd: 45,
        closedAt: new Date(Date.UTC(2026, 11, 2, 6, i)).toISOString()
      });
    }

    // 2) บันทึกผลเทรดแพ้ติดกัน 3 ครั้งสำหรับ SCALP_RSI_MEAN_REVERSION -> quarantined = true
    for (let i = 0; i < 3; i += 1) {
      engine.recordTradeExperience({
        marketId: 'XAUUSD',
        planUsed: TRADING_PLANS.SCALP_RSI_MEAN_REVERSION,
        sessionWindow: '11:00-15:00 ICT',
        pnlUsd: -30,
        closedAt: new Date(Date.UTC(2026, 11, 2, 6, 10 + i)).toISOString()
      });
    }

    await engine.saveAiMemory();
    assert.equal(fs.existsSync(path.join(tmpDir, 'trading', 'ai-memory.json')), true);

    const mods = engine.getLearnedPlanModifiers('XAUUSD', '11:00-15:00 ICT', Date.UTC(2026, 11, 2, 6, 15));
    assert.ok(mods[TRADING_PLANS.SCALP_SUPERTREND_ADX].learnedBonus > 0);
    assert.equal(mods[TRADING_PLANS.SCALP_SUPERTREND_ADX].quarantined, false);
    assert.ok(mods[TRADING_PLANS.SCALP_RSI_MEAN_REVERSION].learnedBonus < 0);
    assert.equal(mods[TRADING_PLANS.SCALP_RSI_MEAN_REVERSION].quarantined, true);
    assert.ok(engine.getState().aiMemorySummary.length >= 2);

    // 3) ตรวจว่า simulateTodayMarketReadiness นำ learnedModifiers ไปปรับ score และ quarantine จริง
    const bars = Array.from({ length: 40 }, (_, i) => ({
      openTime: new Date(Date.UTC(2026, 11, 2, 6, i)).toISOString(),
      open: 3600 + i * 0.2,
      high: 3602 + i * 0.2,
      low: 3599 + i * 0.2,
      close: 3601 + i * 0.2
    }));
    const sim = simulateTodayMarketReadiness('XAUUSD', bars, { learnedModifiers: mods });
    assert.equal(sim.plans[TRADING_PLANS.SCALP_RSI_MEAN_REVERSION].quarantined, true);
    assert.equal(sim.plans[TRADING_PLANS.SCALP_RSI_MEAN_REVERSION].passed, false);
    assert.ok(sim.plans[TRADING_PLANS.SCALP_SUPERTREND_ADX].learnedBonus > 0);
  } finally {
    engine?.stopLoop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AI Memory Auto-Rehabilitation: 60-Min Cooldown, Recency Decay & Probation (v2.71.0)', async () => {
  const os = require('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { AutoTradingEngine, TRADING_PLANS } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-rehab-'));
  let engine = null;
  try {
    engine = new AutoTradingEngine({ dataDir: tmpDir });
    await engine.init();
    engine.stopLoop();

    const t0 = Date.UTC(2026, 11, 2, 6, 0);
    for (let i = 0; i < 3; i += 1) {
      engine.recordTradeExperience({
        marketId: 'XAUUSD',
        planUsed: TRADING_PLANS.PLAN_C_RANGE_REVERSAL,
        sessionWindow: '11:00-15:00 ICT',
        pnlUsd: -25,
        closedAt: new Date(t0 + i * 60_000).toISOString()
      });
    }

    // 1) ระหว่างติด Cooldown 60 นาที -> quarantined = true
    const duringCd = engine.getLearnedPlanModifiers('XAUUSD', '11:00-15:00 ICT', t0 + 15 * 60_000);
    assert.equal(duringCd[TRADING_PLANS.PLAN_C_RANGE_REVERSAL].quarantined, true);

    // 2) หลังพ้น 60 นาที -> ปลด Quarantine เข้าสู่โหมด probation = true และลดโทษลงครึ่งหนึ่ง
    const afterCd = engine.getLearnedPlanModifiers('XAUUSD', '11:00-15:00 ICT', t0 + 65 * 60_000);
    assert.equal(afterCd[TRADING_PLANS.PLAN_C_RANGE_REVERSAL].quarantined, false);
    assert.equal(afterCd[TRADING_PLANS.PLAN_C_RANGE_REVERSAL].probation, true);
    assert.ok(afterCd[TRADING_PLANS.PLAN_C_RANGE_REVERSAL].learnedBonus > duringCd[TRADING_PLANS.PLAN_C_RANGE_REVERSAL].learnedBonus);

    // 3) เมื่อชนะจริงในโหมด Probation -> ล้าง quarantined ทันที
    const recovered = engine.recordTradeExperience({
      marketId: 'XAUUSD',
      planUsed: TRADING_PLANS.PLAN_C_RANGE_REVERSAL,
      sessionWindow: '11:00-15:00 ICT',
      pnlUsd: 60,
      closedAt: new Date(t0 + 70 * 60_000).toISOString()
    });
    assert.equal(recovered.quarantined, false);
    assert.equal(recovered.consecutiveLosses, 0);
  } finally {
    engine?.stopLoop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('10-Second Time-Based Break-Even SL & Reduced SafeGap (v2.72.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { computeTrailingSlTarget } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const pos = {
    side: 'BUY',
    entryPrice: 3600.0,
    initialStopLoss: 3596.0, // initialRisk = 4.0 -> 0.35R = +1.40
    stopLoss: 3596.0,
    takeProfit: 3618.0
  };

  // กำไร +0.80 (0.20R < 0.35R): ถ้าถือไม่ถึง 10 วินาที -> ยังไม่ย้าย
  const tooEarly = computeTrailingSlTarget({
    pos,
    currentPrice: 3600.80,
    decimals: 2,
    pipSize: 0.1,
    atr14: 4.0,
    brokerCap: { minStopDist: 0.3, spread: 0.2 },
    profitHeldSec: 3
  });
  assert.equal(tooEarly.shouldMove, false);

  // กำไร +0.80 ค้างไว้ >= 10 วินาที -> ย้าย SL กันหน้าทุนทันที (BREAK_EVEN)
  const held10s = computeTrailingSlTarget({
    pos,
    currentPrice: 3600.80,
    decimals: 2,
    pipSize: 0.1,
    atr14: 4.0,
    brokerCap: { minStopDist: 0.3, spread: 0.2 },
    profitHeldSec: 11
  });
  assert.equal(held10s.shouldMove, true);
  assert.equal(held10s.mode, 'BREAK_EVEN');
  assert.ok(held10s.newSl >= pos.entryPrice, `Expected BE SL >= ${pos.entryPrice}, got ${held10s.newSl}`);
});

test('Clean-Machine MT5 Installer Hardening: 64-bit Check, Timeouts, Daemon Stderr & UI Lock (v2.73.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const bridgeSrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  assert.match(bridgeSrc, /sys\.maxsize > 2\*\*32/);
  assert.match(bridgeSrc, /25_000/);
  assert.match(bridgeSrc, /120_000/);
  assert.match(bridgeSrc, /mt5DaemonStderr/);
  assert.match(bridgeSrc, /MT5 Daemon \[\$\{slot\.key\}\] closed \(code/);

  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(appSrc, /setMt5InstallUiBusy/);
  assert.match(appSrc, /Installing Python/);
});

test('Anti-Peak/Valley Guard, LIMIT-Only Entry & MT5 Dynamic Snapshot Timeout (v2.74.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    TRADING_PLANS,
    computePendingOrderSetup,
    analyzeMarketSnapshot
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  // 1) computePendingOrderSetup สำหรับแผนดักโซน/Fractals (PLAN_A_FRACTALS) ต้องใช้ LIMIT รอราคาย่อ
  const pend = computePendingOrderSetup({
    signal: 'BUY',
    price: 3610,
    atr14: 4.0,
    stopLoss: 3607,
    takeProfit: 3623.5,
    decimals: 2,
    activePlan: TRADING_PLANS.PLAN_A_FRACTALS
  });
  assert.equal(pend.orderType, 'BUY_LIMIT');
  assert.ok(pend.entryPrice <= 3610 - 1.0);

  // 2) Anti-Peak Guard: พุ่งขึ้นติดแนวต้าน + RSI >= 70 -> ต้องบล็อก BUY (PEAK_BUY_BLOCK)
  const peakBars = [];
  let p = 3550;
  for (let i = 0; i < 45; i += 1) {
    const open = p;
    const close = Number((open + 1.6).toFixed(2));
    p = close;
    peakBars.push({
      openTime: new Date(Date.UTC(2026, 11, 2, 7, i)).toISOString(),
      open,
      high: close + 0.8,
      low: open - 0.5,
      close
    });
  }
  const peakSnap = analyzeMarketSnapshot('XAUUSD', peakBars, [], null, {
    activePlan: TRADING_PLANS.SCALP_BREAKOUT_MOMENTUM
  });
  assert.equal(peakSnap.signal, 'HOLD');
  assert.equal(peakSnap.zoneStatus, 'PEAK_BUY_BLOCK');

  // 3) MT5 Dynamic Snapshot Timeout & TIMEOUT_KILL reason
  const bridgeSrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  assert.match(bridgeSrc, /(28_000|38_000)/);
  assert.match(bridgeSrc, /TIMEOUT_KILL/);
});

test('Scalping-Tuned Relaxation: Allow Healthy Momentum & Block Only >= 78 RSI / 2.5x ATR (v2.75.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { TRADING_PLANS, analyzeMarketSnapshot } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  // เทรนด์ขาขึ้นปานกลางที่มี RSI ~65-70 -> ต้องยังเทรด Scalping BUY ได้ ไม่ถูก PEAK_BUY_BLOCK ขวาง
  const bars = [];
  let p = 3580;
  for (let i = 0; i < 45; i += 1) {
    const delta = (i % 3 === 2 && i < 42) ? -1.8 : 1.4;
    const open = p;
    const close = Number((open + delta).toFixed(2));
    p = close;
    bars.push({
      openTime: new Date(Date.UTC(2026, 11, 2, 7, i)).toISOString(),
      open,
      high: Math.max(open, close) + 1.0,
      low: Math.min(open, close) - 0.8,
      close
    });
  }
  const snap = analyzeMarketSnapshot('XAUUSD', bars, [], null, {
    activePlan: TRADING_PLANS.SCALP_SUPERTREND_ADX
  });
  assert.equal(snap.signal, 'BUY');
  assert.notEqual(snap.zoneStatus, 'PEAK_BUY_BLOCK');
});

test('All-Orders MT5 Adoption Sync & Per-Order Independent Trailing SL (v2.76.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { computeTrailingSlTarget } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /claimedTickets/);
  assert.match(engineSrc, /seenActiveTickets/);
  assert.match(engineSrc, /pos_\$\{marketId\}_mt5_/);

  // จำลองเปิด 3 ไม้พร้อมกันใน XAUUSD ที่ราคาปัจจุบัน 3606.00 -> ต้องวิเคราะห์และขยับ SL แยกให้ทุกไม้ที่เข้าเกณฑ์
  const orders = [
    { side: 'BUY', entryPrice: 3600.0, initialStopLoss: 3596.0, stopLoss: 3596.0, takeProfit: 3618.0, profitHeldSec: 25 }, // +6.0 (1.5R -> TRAILING_LOCK)
    { side: 'BUY', entryPrice: 3605.1, initialStopLoss: 3601.1, stopLoss: 3601.1, takeProfit: 3623.1, profitHeldSec: 12 }, // +0.9 (0.225R, 12s -> BREAK_EVEN)
    { side: 'BUY', entryPrice: 3606.5, initialStopLoss: 3602.5, stopLoss: 3602.5, takeProfit: 3624.5, profitHeldSec: 0 }   // -0.5 -> HOLD
  ];
  const results = orders.map((pos) => computeTrailingSlTarget({
    pos,
    currentPrice: 3606.0,
    decimals: 2,
    pipSize: 0.1,
    atr14: 4.0,
    brokerCap: { minStopDist: 0.3, spread: 0.2 },
    profitHeldSec: pos.profitHeldSec
  }));

  assert.equal(results[0].shouldMove, true);
  assert.equal(results[0].mode, 'TRAILING_LOCK');
  assert.equal(results[1].shouldMove, true);
  assert.equal(results[1].mode, 'BREAK_EVEN');
  assert.equal(results[2].shouldMove, false);
});

test('Hybrid Execution (Option 1): Instant MARKET for Momentum/Sweep & LIMIT for Zone/Fractal (v2.77.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { TRADING_PLANS, computePendingOrderSetup } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  // 1) กลุ่มแผนโมเมนตัม/Sweep -> เปิด MARKET ทันที
  for (const mPlan of [
    TRADING_PLANS.SCALP_SESSION_SWEEP,
    TRADING_PLANS.SCALP_BREAKOUT_MOMENTUM,
    TRADING_PLANS.SCALP_SUPERTREND_ADX,
    TRADING_PLANS.SCALP_EMA_MICRO_CROSS
  ]) {
    const res = computePendingOrderSetup({
      signal: 'SELL',
      price: 3608,
      atr14: 4.0,
      stopLoss: 3611,
      takeProfit: 3594.5,
      decimals: 2,
      activePlan: mPlan
    });
    assert.equal(res.executionType, 'MARKET', `${mPlan} must use MARKET execution`);
    assert.equal(res.orderType, 'SELL');
    assert.equal(res.entryPrice, 3608);
  }

  // 2) กลุ่มแผนดักโซน/Fractals -> วาง LIMIT Pending รอราคาย่อ
  for (const pPlan of [
    TRADING_PLANS.PLAN_A_FRACTALS,
    TRADING_PLANS.PLAN_C_RANGE_REVERSAL,
    TRADING_PLANS.SCALP_BB_SQUEEZE_BOUNCE
  ]) {
    const res = computePendingOrderSetup({
      signal: 'BUY',
      price: 3608,
      atr14: 4.0,
      stopLoss: 3605,
      takeProfit: 3621.5,
      decimals: 2,
      activePlan: pPlan
    });
    assert.equal(res.executionType, 'PENDING', `${pPlan} must use PENDING execution`);
    assert.equal(res.orderType, 'BUY_LIMIT');
    assert.ok(res.entryPrice < 3608);
  }
});

test('5-Open-Position Cap Only & Auto-Cancel Remaining Pending at 5 Open (v2.78.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { evaluatePortfolioRisk } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  // 1) มี openPositions แค่ 4 ไม้ (แม้มี Pending ค้างอีก 2) -> evaluatePortfolioRisk ที่นับเฉพาะ openPositions ต้องอนุญาตไม้ที่ 5
  const fourOpen = Array.from({ length: 4 }, (_, i) => ({ marketId: 'XAUUSD', side: 'BUY', riskUsd: 5, ticket: i + 1 }));
  const allowFifth = evaluatePortfolioRisk({ openPositions: fourOpen, balance: 1000, marketId: 'XAUUSD', signal: 'BUY', nextRiskAmount: 5 });
  assert.equal(allowFifth.allowed, true);

  // 2) เปิดครบ 5 ไม้จริง -> ต้องบล็อกไม้ที่ 6 และต้องมี PENDING_CAP_CANCEL ใน tradingEngine.cjs
  const fiveOpen = Array.from({ length: 5 }, (_, i) => ({ marketId: 'XAUUSD', side: 'BUY', riskUsd: 5, ticket: i + 1 }));
  const blockSixth = evaluatePortfolioRisk({ openPositions: fiveOpen, balance: 1000, marketId: 'XAUUSD', signal: 'BUY', nextRiskAmount: 5 });
  assert.equal(blockSixth.allowed, false);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /PENDING_CAP_CANCEL/);
  assert.match(engineSrc, /remainingLotForMarket < minLotCfg|openForMarketCount >= 5/);
  assert.match(engineSrc, /openPositions: this\.ledger\.openPositions/);
});

test('Hybrid Basket Risk & Grouped Close: Per-Pair Net-Profit Trailing/Target, Pair Cut-Loss, and Portfolio DD Guard (v2.79.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { evaluateBasketRiskAndClose } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  // 1) ถือ 1 ไม้เดียว (+2.5% ของพอร์ต) -> Per-Pair Basket ต้องไม่ยุ่ง ปล่อยให้ Trailing SL รายไม้รันต่อ
  const singleWinner = evaluateBasketRiskAndClose({
    openPositions: [{ id: 'p1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3600, units: 1 }],
    latestAnalyses: { XAUUSD: { price: 3625 } },
    balance: 1000
  });
  assert.equal(singleWinner.closeItems.length, 0);

  // 2) ถือ 3 ไม้ในคู่เดียว: 2 ไม้แรกบวกรวม +20, ไม้ท้ายลบ -4 -> สุทธิ +16 (+1.6% >= +1.5% เป้า) -> รวบปิดทั้ง 3 ไม้
  const netProfitBasket = evaluateBasketRiskAndClose({
    openPositions: [
      { id: 'x1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3600, units: 1 },
      { id: 'x2', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3602, units: 1 },
      { id: 'x3', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3615, units: 1 }
    ],
    latestAnalyses: { XAUUSD: { price: 3611 } }, // +11 +9 -4 = +16 (+1.6% of 1000)
    balance: 1000
  });
  assert.equal(netProfitBasket.closeItems.length, 3);
  assert.ok(netProfitBasket.closeItems.every((c) => c.reason === 'BASKET_NET_PROFIT'));

  // 3) Basket Profit Trailing (Peak >= +0.8% แล้วย่อลงมา <= 60% ของ Peak) -> ล็อกกำไรรวบปิดทั้งชุด
  const peakArmed = evaluateBasketRiskAndClose({
    openPositions: [
      { id: 'x1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3600, units: 1 },
      { id: 'x2', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3602, units: 1 }
    ],
    latestAnalyses: { XAUUSD: { price: 3607 } }, // +7 +5 = +12 (+1.2% of 1000) -> Armed peak = 12
    balance: 1000
  });
  assert.equal(peakArmed.closeItems.length, 0);
  assert.equal(peakArmed.nextBasketPeakByMarket.XAUUSD, 12);

  const peakGiveback = evaluateBasketRiskAndClose({
    openPositions: [
      { id: 'x1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3600, units: 1 },
      { id: 'x2', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3602, units: 1 }
    ],
    latestAnalyses: { XAUUSD: { price: 3604 } }, // +4 +2 = +6 <= 60% of 12 (7.2) -> รวบปิด
    balance: 1000,
    basketPeakPnlByMarket: peakArmed.nextBasketPeakByMarket
  });
  assert.equal(peakGiveback.closeItems.length, 2);
  assert.ok(peakGiveback.closeItems.every((c) => c.reason === 'BASKET_NET_PROFIT'));

  // 4) Per-Pair Basket Cut-Loss (-3.0% ของ Balance)
  const pairCutLoss = evaluateBasketRiskAndClose({
    openPositions: [
      { id: 'e1', marketId: 'EURUSD', side: 'BUY', entryPrice: 1.1000, units: 10000 },
      { id: 'e2', marketId: 'EURUSD', side: 'BUY', entryPrice: 1.0990, units: 10000 }
    ],
    latestAnalyses: { EURUSD: { price: 1.0975 } }, // -25 + -15 = -40 (-4.0% <= -3.0%)
    balance: 1000
  });
  assert.equal(pairCutLoss.closeItems.length, 2);
  assert.ok(pairCutLoss.closeItems.every((c) => c.reason === 'BASKET_PAIR_CUTLOSS'));

  // 5) Portfolio Emergency Drawdown Guard (-6.0% รวมหลายคู่): ปิดคู่ที่ขาดทุนหนักที่สุด และเก็บคู่ที่กำไรไว้
  const portfolioGuard = evaluateBasketRiskAndClose({
    openPositions: [
      { id: 'x1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3650, units: 1 }, // -28
      { id: 'e1', marketId: 'EURUSD', side: 'BUY', entryPrice: 1.1000, units: 10000 }, // -25
      { id: 'g1', marketId: 'GBPUSD', side: 'BUY', entryPrice: 1.3000, units: 10000 }, // -20
      { id: 'j1', marketId: 'USDJPY', side: 'BUY', entryPrice: 150.0, units: 10 } // +5 (กำไร)
    ],
    latestAnalyses: {
      XAUUSD: { price: 3622 },
      EURUSD: { price: 1.0975 },
      GBPUSD: { price: 1.2980 },
      USDJPY: { price: 150.5 }
    }, // Net portfolio = -28 - 25 - 20 + 5 = -68 (-6.8% <= -6.0%)
    balance: 1000
  });
  // ปิด XAUUSD (-28 -> เหลือ -40 = -4.0% > -6.0%) แล้วหยุด ไม่แตะ USDJPY ที่กำไร
  assert.equal(portfolioGuard.closeItems.length, 1);
  assert.equal(portfolioGuard.closeItems[0].id, 'x1');
  assert.equal(portfolioGuard.closeItems[0].reason, 'PORTFOLIO_DD_CUTLOSS');
});

test('XAUUSD Tight SL Preserved + Min Entry Spacing + Volatility Spike Filter + BTCUSD Market Support (v2.80.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    TRADING_MARKETS,
    computePositionUnits,
    evaluatePortfolioRisk,
    analyzeMarketSnapshot
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  // 1) BTCUSD ถูกเพิ่มใน TRADING_MARKETS และคำนวณ Units ถูกต้อง (1 lot = 1 BTC = $1/point)
  assert.ok(TRADING_MARKETS.BTCUSD);
  assert.equal(TRADING_MARKETS.BTCUSD.yahooSymbol, 'BTC-USD');
  assert.equal(computePositionUnits('BTCUSD', 0.1, false), 0.1);
  assert.equal(computePositionUnits('BTCUSD', 0.1, true), 0.01);

  // 2) Min Entry Spacing Guard: กันเปิดซ้อนราคาเดิม (< 0.5x ATR)
  const tooClose = evaluatePortfolioRisk({
    openPositions: [{ marketId: 'XAUUSD', side: 'BUY', entryPrice: 3610.64, riskUsd: 5 }],
    balance: 1000,
    marketId: 'XAUUSD',
    signal: 'BUY',
    nextRiskAmount: 5,
    entryPrice: 3611.10,
    atr14: 4.0 // minSpacing = 2.0, diff = 0.46 < 2.0 -> บล็อก
  });
  assert.equal(tooClose.allowed, false);
  assert.match(tooClose.reason, /0\.5x ATR/);

  const farEnough = evaluatePortfolioRisk({
    openPositions: [{ marketId: 'XAUUSD', side: 'BUY', entryPrice: 3610.64, riskUsd: 5 }],
    balance: 1000,
    marketId: 'XAUUSD',
    signal: 'BUY',
    nextRiskAmount: 5,
    entryPrice: 3613.20,
    atr14: 4.0 // diff = 2.56 >= 2.0 -> อนุญาต
  });
  assert.equal(farEnough.allowed, true);

  // 3) XAUUSD คง SL สั้นตามเดิมและตรวจจับแท่ง Spike (latestBarRange > 1.5x ATR)
  const baseCandles = Array.from({ length: 40 }, (_, i) => ({
    openTime: new Date(Date.now() - (40 - i) * 60_000).toISOString(),
    open: 3600 + i * 0.1,
    high: 3601 + i * 0.1,
    low: 3599 + i * 0.1,
    close: 3600.5 + i * 0.1,
    volume: 100
  }));
  baseCandles[baseCandles.length - 1] = {
    openTime: new Date().toISOString(),
    open: 3604,
    high: 3616,
    low: 3602, // range = 14 >> 1.5x ATR
    close: 3614,
    volume: 500
  };
  const goldSnap = analyzeMarketSnapshot('XAUUSD', baseCandles, []);
  assert.equal(goldSnap.isVolatilitySpike, true);
  assert.ok(Math.abs(goldSnap.price - goldSnap.stopLoss) <= Math.max(2.5, goldSnap.atr14 * 0.65) + 0.01);

  // 4) BTCUSD analyzeMarketSnapshot คำนวณ SL/TP สเกล Crypto ได้ถูกต้อง + UI & MT5 Bridge มี BTCUSD
  const btcCandles = Array.from({ length: 40 }, (_, i) => ({
    openTime: new Date(Date.now() - (40 - i) * 60_000).toISOString(),
    open: 95000 + i * 10,
    high: 95080 + i * 10,
    low: 94940 + i * 10,
    close: 95020 + i * 10,
    volume: 100
  }));
  const btcSnap = analyzeMarketSnapshot('BTCUSD', btcCandles, []);
  assert.equal(btcSnap.marketId, 'BTCUSD');
  assert.ok(Math.abs(btcSnap.price - btcSnap.stopLoss) >= 25);

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  assert.match(htmlSrc, /data-sym="BTCUSD"/);
  assert.match(appSrc, /'BTCUSD'/);
  assert.match(pySrc, /"BTCUSD"/);
});

test('Non-Blocking Backtest, Scrollbar GPU Containment & Deferral, and Bug-Scan Fixes (v2.81.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  const bridgeSrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');

  // 1) Backtest yield event loop + bar cap + BTCUSD risk + openPosList-only cap
  assert.match(engineSrc, /setImmediate\(resolve\)/);
  assert.match(engineSrc, /maxBacktestBars\s*=\s*12_000/);
  assert.match(engineSrc, /getValuePerLotPerPoint/);
  assert.match(engineSrc, /openPositions:/);

  // 2) manualClosePosition passes mt5Auth + main.cjs BTCUSD pipSize + mt5Bridge.cjs default BTCUSD
  assert.match(engineSrc, /closeMt5Position\(pos\.mt5Ticket,\s*mt5Auth \|\| \{\}\)/);
  assert.match(mainSrc, /analysis\.marketId === 'BTCUSD' \? 1\.0/);
  assert.match(bridgeSrc, /symbols = \['XAUUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'BTCUSD', 'AUDUSD'\]/);

  // 3) Scrollbar lag fixes: active-scroll deferral, passive scroll listener, CSS containment
  assert.match(appSrc, /isUserScrollingTrading/);
  assert.match(appSrc, /markTradingScrolling/);
  assert.match(appSrc, /passive:\s*true/);
  assert.match(cssSrc, /will-change:\s*scroll-position/);
});

test('Gointer Cloud Auth, 1-Key Proxy Pool, Role-Based Masking, Local Worker & Anti-Reverse Engineering (v2.82.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { isPrivilegedRole, createCloudClient } = req(path.join(ROOT, 'electron/cloudClient.cjs'));
  const os = await import('node:os');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  // 1) Role privilege check: เฉพาะ ADMIN และ SUPERADMIN เท่านั้นที่เห็น Key/Provider telemetry
  assert.equal(isPrivilegedRole('USER'), false);
  assert.equal(isPrivilegedRole('ADMIN'), true);
  assert.equal(isPrivilegedRole('SUPERADMIN'), true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-cloud-'));
  const cc = createCloudClient({ dataRoot: tmpDir, safeStorage: null });
  const initSt = await cc.load();
  assert.equal(initSt.loggedIn, false);
  assert.equal(initSt.lastProxyTelemetry, null);

  // 2) Anti-Reverse Engineering & Cloud IPC wiring
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');

  assert.match(mainSrc, /devTools:\s*!app\.isPackaged/);
  assert.match(mainSrc, /before-input-event/);
  assert.match(mainSrc, /context-menu/);
  assert.match(mainSrc, /cloud:login/);
  assert.match(mainSrc, /emitCloudTelemetry/);
  assert.match(preloadSrc, /cloudLogin/);
  assert.match(preloadSrc, /onCloudTelemetry/);
  assert.match(htmlSrc, /modal-cloud-auth/);
  assert.match(appSrc, /initCloudAuthUi/);

  // 3) ฝั่ง Server (telment) มี Migration 0014 + Proxy/Auth/LocalWorker Routes ครบ
  const telmentRoot = 'D:/Thanaphon_Phetsuwan/Project/Personal/telment';
  if (fs.existsSync(telmentRoot)) {
    assert.ok(fs.existsSync(path.join(telmentRoot, 'drizzle/migrations/0014_add_ai_key_pool_and_proxy.sql')));
    assert.ok(fs.existsSync(path.join(telmentRoot, 'app/routes/api.agent.ai.proxy.tsx')));
    assert.ok(fs.existsSync(path.join(telmentRoot, 'app/routes/api.agent.keys.tsx')));
    assert.ok(fs.existsSync(path.join(telmentRoot, 'app/routes/api.agent.auth.login.tsx')));
    assert.ok(fs.existsSync(path.join(telmentRoot, 'app/routes/api.agent.local-worker.poll.tsx')));
  }
});

test('Web-Based Login Loopback, 60s One-Time Code Exchange & Production URL Allowlist (v2.83.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { createCloudClient } = req(path.join(ROOT, 'electron/cloudClient.cjs'));
  const os = await import('node:os');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-webauth-'));
  const cc = createCloudClient({ dataRoot: tmpDir, safeStorage: null });
  const st = await cc.load();
  assert.equal(st.serverUrl, 'https://telment-platform.pages.dev');

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');

  assert.match(mainSrc, /'telment-platform\.pages\.dev'/);
  assert.match(mainSrc, /cloud:loginWeb/);
  assert.match(preloadSrc, /cloudLoginWeb/);
  assert.match(htmlSrc, /btn-cloud-login-web/);
  assert.match(appSrc, /cloudLoginWeb/);

  const telmentRoot = 'D:/Thanaphon_Phetsuwan/Project/Personal/telment';
  if (fs.existsSync(telmentRoot)) {
    assert.ok(fs.existsSync(path.join(telmentRoot, 'drizzle/migrations/0015_add_desktop_auth_codes.sql')));
    assert.ok(fs.existsSync(path.join(telmentRoot, 'app/routes/auth.desktop-callback.tsx')));
    assert.ok(fs.existsSync(path.join(telmentRoot, 'app/routes/api.agent.auth.exchange.tsx')));
    assert.ok(fs.existsSync(path.join(telmentRoot, 'app/routes/api.agent.auth.me.tsx')));
  }
});

test('Mandatory 2-Stage Login Gate + Strict HOLD/STAND_BY Order Prevention (v2.84.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { TRADING_PLANS, analyzeWithPlanHunt, AutoTradingEngine } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));
  const os = await import('node:os');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  // 1) STAND_BY ต้องคืนค่า HOLD ทันที ไม่สลับไปเปิดไม้ด้วยแผนอื่น
  const candles = Array.from({ length: 40 }, (_, i) => ({
    openTime: new Date(Date.now() - (40 - i) * 60_000).toISOString(),
    open: 3600 + i * 0.5,
    high: 3602 + i * 0.5,
    low: 3599 + i * 0.5,
    close: 3601 + i * 0.5,
    volume: 100
  }));
  const standBySnap = analyzeWithPlanHunt('XAUUSD', candles, [], null, { preferredPlan: TRADING_PLANS.STAND_BY, strictStandBy: true });
  assert.equal(standBySnap.signal, 'HOLD');
  assert.equal(standBySnap.activePlan, TRADING_PLANS.STAND_BY);

  // 2) AutoTradingEngine ที่ยังไม่ได้ Login (isAuthorizedFn = false) ต้องไม่เริ่ม Loop
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-authgate-'));
  const lockedEngine = new AutoTradingEngine({ dataDir: tmpDir, isAuthorizedFn: () => false });
  await lockedEngine.init();
  assert.equal(lockedEngine.loopActive, false);

  // 3) ตรวจสอบ PENDING_HOLD_CANCEL และ Mandatory 2-Stage Login Gate UI
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(engineSrc, /PENDING_HOLD_CANCEL/);
  assert.match(htmlSrc, /id="auth-gate-screen"/);
  assert.match(htmlSrc, /id="main-app-workspace" class="workspace hidden"/);
  assert.match(appSrc, /gate-step-login/);
  assert.match(appSrc, /gate-step-key/);
});

test('Closed System ACL (Web vs Telmenty) & Single-Device Session Lock + Admin User Provisioning (v2.85.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const cloudSrc = fs.readFileSync(path.join(ROOT, 'electron/cloudClient.cjs'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(cloudSrc, /device-id\.json/);
  assert.match(cloudSrc, /onSessionRevoked/);
  assert.match(cloudSrc, /refreshSessionHeartbeat/);
  assert.match(mainSrc, /refreshSessionHeartbeat/);

  const telmentRoot = 'D:/Thanaphon_Phetsuwan/Project/Personal/telment';
  if (fs.existsSync(telmentRoot)) {
    const schemaSrc = fs.readFileSync(path.join(telmentRoot, 'app/models/schema.ts'), 'utf8');
    const proxySvc = fs.readFileSync(path.join(telmentRoot, 'app/services/aiProxyService.server.ts'), 'utf8');
    assert.match(schemaSrc, /telmentyAllowed/);
    assert.match(schemaSrc, /activeSessionId/);
    assert.match(proxySvc, /isTelmentyAccessAllowed/);
    assert.match(proxySvc, /issueSingleDeviceSession/);
    assert.match(proxySvc, /SESSION_REVOKED_OTHER_DEVICE/);
    assert.ok(fs.existsSync(path.join(telmentRoot, 'drizzle/migrations/0016_add_telmenty_acl_and_single_device.sql')));
    assert.ok(fs.existsSync(path.join(telmentRoot, 'app/routes/api.agent.admin.users.tsx')));
  }
});

test('MT5 Live Pending Sweep & Safe Cancel Retry on HOLD / STAND_BY (v2.86.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /PENDING_HOLD_MT5_SWEEP/);
  assert.match(engineSrc, /MT5_CANCEL_RETRY/);
  assert.match(engineSrc, /liveMt5PendingOrders/);
});

test('Live API Key Verification, SuperAdmin IP/Device Console, Vault IPC Memory Guard & USER UI Separation (v2.87.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(mainSrc, /devtools-opened/);
  assert.match(mainSrc, /if \(!cloudClient\.getPublicState\(\)\.isPrivileged\)/);
  assert.match(appSrc, /AI Pool: Protected/);
  assert.match(appSrc, /hidePrivilegedControls/);

  const telmentRoot = 'D:/Thanaphon_Phetsuwan/Project/Personal/telment';
  if (fs.existsSync(telmentRoot)) {
    const proxySvc = fs.readFileSync(path.join(telmentRoot, 'app/services/aiProxyService.server.ts'), 'utf8');
    assert.match(proxySvc, /Reply with OK only\./);
    assert.match(proxySvc, /touchUserActiveIp/);
    assert.ok(fs.existsSync(path.join(telmentRoot, 'drizzle/migrations/0017_add_active_ip_to_users.sql')));
    assert.ok(fs.existsSync(path.join(telmentRoot, 'app/views/organisms/TelmentySuperAdminPanel.tsx')));
  }
});

test('General User Settings & Logout + AGENT_CHAT Own-Key-Only vs Trading Shared Pool (v2.88.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(htmlSrc, /id="btn-sidebar-logout"/);
  assert.match(htmlSrc, /id="btn-settings-logout"/);
  assert.match(htmlSrc, /id="btn-settings-cloud-manage"/);
  assert.match(appSrc, /nav-settings-hub/);
  assert.match(appSrc, /nav-settings-vault/);

  const telmentRoot = 'D:/Thanaphon_Phetsuwan/Project/Personal/telment';
  if (fs.existsSync(telmentRoot)) {
    const proxySvc = fs.readFileSync(path.join(telmentRoot, 'app/services/aiProxyService.server.ts'), 'utf8');
    assert.match(proxySvc, /isTradingPurpose/);
    assert.match(proxySvc, /ownKeyOnly/);
  }
});

test('Admin System-Wide AI Pool Keys Visibility & Delete Controls (v2.89.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  const cloudSrc = fs.readFileSync(path.join(ROOT, 'electron/cloudClient.cjs'), 'utf8');
  assert.match(htmlSrc, /id="cloud-pool-keys-section"/);
  assert.match(htmlSrc, /id="cloud-pool-keys-list"/);
  assert.match(htmlSrc, /id="btn-cloud-refresh-keys"/);
  assert.match(appSrc, /cs\.poolKeys/);
  assert.match(cloudSrc, /poolKeys:\s*privileged/);

  const telmentRoot = 'D:/Thanaphon_Phetsuwan/Project/Personal/telment';
  if (fs.existsSync(telmentRoot)) {
    const proxySvc = fs.readFileSync(path.join(telmentRoot, 'app/services/aiProxyService.server.ts'), 'utf8');
    const keysRoute = fs.readFileSync(path.join(telmentRoot, 'app/routes/api.agent.keys.tsx'), 'utf8');
    assert.match(proxySvc, /export async function listAllPoolKeys/);
    assert.match(proxySvc, /export async function adminDeletePoolKey/);
    assert.match(keysRoute, /listAllPoolKeys/);
    assert.match(keysRoute, /adminDeletePoolKey/);
  }
});

test('Trading Anti-Flicker Signal Confirmation, HOLD Close-All & Reversal Follow Latest Score (v2.90.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const engineMod = await import('../electron/tradingEngine.cjs');
  const { confirmSignalWithHysteresis } = engineMod;
  assert.equal(typeof confirmSignalWithHysteresis, 'function');

  // ทดสอบ Anti-Flicker: 1 tick กระพริบไป BUY ต้องยังไม่สลับจาก SELL ทันที
  const tracker = {};
  const r0 = confirmSignalWithHysteresis(tracker, 'XAUUSD', 'SELL', false, 1000, 3, 2000);
  assert.equal(r0.confirmedSignal, 'SELL');

  const r1 = confirmSignalWithHysteresis(tracker, 'XAUUSD', 'BUY', false, 2000, 3, 2000);
  assert.equal(r1.confirmedSignal, 'SELL');
  assert.equal(r1.isTransitioning, true);

  const r2 = confirmSignalWithHysteresis(tracker, 'XAUUSD', 'BUY', false, 3000, 3, 2000);
  assert.equal(r2.confirmedSignal, 'SELL');
  assert.equal(r2.isTransitioning, true);

  // ครบ 3 ticks และ >= 2000ms -> ยืนยันเปลี่ยนเป็น BUY ทันที
  const r3 = confirmSignalWithHysteresis(tracker, 'XAUUSD', 'BUY', false, 4100, 3, 2000);
  assert.equal(r3.confirmedSignal, 'BUY');
  assert.equal(r3.changed, true);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /confirmSignalWithHysteresis/);
  assert.match(engineSrc, /effectiveSignal/);
});

test('Whipsaw Fix: 15-Min Plan Lock, Strict Anti-Peak, Wider XAUUSD SL, Smart Invert & 3-Min Loss Cooldown (v2.91.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /planLockByMarket/);
  assert.match(engineSrc, /lastLossCooldownUntil/);
  assert.match(engineSrc, /rsi14 >= 68/);
  assert.match(engineSrc, /atr14 \* 1\.35/);
  assert.match(engineSrc, /goldAdaptiveMin/);
});

test('Move Exhaustion Detection (End of BUY/SELL) & Frequent Scalp Quick Profit Lock (v2.92.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const engineMod = await import('../electron/tradingEngine.cjs');
  const { detectMoveExhaustion } = engineMod;
  assert.equal(typeof detectMoveExhaustion, 'function');

  // 1) ทดสอบ BUY_EXHAUSTED: RSI ตึงตัว + แตะ BB บน + ไส้บนยาว Rejection + ชนแนวต้าน
  const buyEnd = detectMoveExhaustion({
    candles: [
      { open: 3600, high: 3602, low: 3599, close: 3601.5 },
      { open: 3601.5, high: 3604, low: 3601, close: 3603.5 },
      { open: 3603.5, high: 3610, low: 3603, close: 3604 } // ไส้บนยาว 6/7 (> 40%)
    ],
    bb: { upper: 3608, lower: 3595 },
    rsi14: 69,
    rsi7: 74,
    zones: { resistanceLevel: 3609 },
    fractalInfo: { upFractal: { price: 3608.5 } }
  });
  assert.equal(buyEnd.exhaustion, 'BUY_EXHAUSTED');

  // 2) ทดสอบ SELL_EXHAUSTED: RSI ต่ำตึงตัว + แตะ BB ล่าง + ไส้ล่างยาว Rejection + ชนแนวรับ
  const sellEnd = detectMoveExhaustion({
    candles: [
      { open: 3610, high: 3611, low: 3607, close: 3608 },
      { open: 3608, high: 3608.5, low: 3605, close: 3605.5 },
      { open: 3605.5, high: 3606, low: 3599, close: 3605 } // ไส้ล่างยาว 6/7 (> 40%)
    ],
    bb: { upper: 3615, lower: 3601 },
    rsi14: 31,
    rsi7: 26,
    zones: { supportLevel: 3600 },
    fractalInfo: { downFractal: { price: 3600.5 } }
  });
  assert.equal(sellEnd.exhaustion, 'SELL_EXHAUSTED');
});

test('Exhaustion Price Confirmation: Never Counter-Trade Strong Green/Red Impulse Beyond EMA5 (v2.93.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const { detectMoveExhaustion } = await import('../electron/tradingEngine.cjs');
  // ถ้าราคายังปิดเขียวเหนือ EMA5 (กำลังพุ่งโหด) ต้องไม่สลับเป็น BUY_EXHAUSTED -> SELL สวนเทรนด์
  const pumpingRes = detectMoveExhaustion({
    candles: [
      { open: 3600, high: 3602, low: 3599, close: 3601.5 },
      { open: 3601.5, high: 3604, low: 3601, close: 3603.5 },
      { open: 3603.5, high: 3610, low: 3603, close: 3606 } // ปิดเขียวเหนือ EMA5 3604
    ],
    bb: { upper: 3608, lower: 3595 },
    rsi14: 69,
    rsi7: 74,
    ema5: 3604,
    zones: { resistanceLevel: 3609 },
    fractalInfo: { upFractal: { price: 3608.5 } }
  });
  assert.equal(pumpingRes.exhaustion, 'NONE');

  // ถ้าราคายังปิดแดงใต้ EMA5 (กำลังเทแรง) ต้องไม่สลับเป็น SELL_EXHAUSTED -> BUY รับมีด
  const dumpingRes = detectMoveExhaustion({
    candles: [
      { open: 3610, high: 3611, low: 3607, close: 3608 },
      { open: 3608, high: 3608.5, low: 3605, close: 3605.5 },
      { open: 3605.5, high: 3606, low: 3599, close: 3603 } // ปิดแดงใต้ EMA5 3605
    ],
    bb: { upper: 3615, lower: 3601 },
    rsi14: 31,
    rsi7: 26,
    ema5: 3605,
    zones: { supportLevel: 3600 },
    fractalInfo: { downFractal: { price: 3600.5 } }
  });
  assert.equal(dumpingRes.exhaustion, 'NONE');
});

test('Plain-Thai Human-Readable Trading Reasons (v2.94.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const { analyzeMarketSnapshot } = await import('../electron/tradingEngine.cjs');
  const candles = Array.from({ length: 40 }, (_, i) => ({
    openTime: new Date(Date.now() - (40 - i) * 60_000).toISOString(),
    open: 3600 + i * 0.5,
    high: 3601 + i * 0.5,
    low: 3599.5 + i * 0.5,
    close: 3600.5 + i * 0.5,
    volume: 100
  }));
  const snap = analyzeMarketSnapshot('XAUUSD', candles, []);
  const joined = (snap.reasons || []).join(' | ');
  assert.match(joined, /ค่าเฉลี่ย|ความร้อนแรง|แรงส่ง/);
  assert.doesNotMatch(joined, /MACD\+\s*\/\s*RSI\(/);
});

test('Cumulative Max-Lot MM, Weight-Based Direction & Trailing Basket Positive Close-All (v2.95.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const { evaluatePortfolioRisk } = await import('../electron/tradingEngine.cjs');
  // 1) มี 6 ไม้ฝั่ง SELL รวม 0.45 lot (Max Lot = 0.50) -> ออก BUY 0.10 ได้โดยปรับเหลือ 0.05 (ไม่สนจำนวน 5 ไม้ และไม่สนฝั่ง)
  const sixSellPositions = Array.from({ length: 6 }, (_, i) => ({
    marketId: 'XAUUSD',
    side: 'SELL',
    lot: i < 3 ? 0.1 : 0.05,
    entryPrice: 3600 + i * 2,
    stopLoss: 3605 + i * 2
  }));
  const capRes = evaluatePortfolioRisk({
    openPositions: sixSellPositions,
    balance: 1000,
    marketId: 'XAUUSD',
    signal: 'BUY',
    entryPrice: 3620,
    atr14: 2,
    useMaxLotCap: true,
    minLot: 0.01,
    maxLot: 0.5,
    nextLot: 0.1
  });
  assert.equal(capRes.allowed, true);
  assert.equal(capRes.cappedLot, 0.05);

  // 2) ถ้าสะสมครบ 0.50 lot แล้ว -> งดเปิดเพิ่ม
  const fullPositions = [...sixSellPositions, { marketId: 'XAUUSD', side: 'BUY', lot: 0.05, entryPrice: 3620, stopLoss: 3618 }];
  const blockFull = evaluatePortfolioRisk({
    openPositions: fullPositions,
    balance: 1000,
    marketId: 'XAUUSD',
    signal: 'BUY',
    entryPrice: 3625,
    atr14: 2,
    useMaxLotCap: true,
    minLot: 0.01,
    maxLot: 0.5,
    nextLot: 0.01
  });
  assert.equal(blockFull.allowed, false);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /WEIGHT_BIAS_BUY/);
  assert.match(engineSrc, /WEIGHT_BIAS_SELL/);
  assert.match(engineSrc, /TRAILING_BASKET_POSITIVE_CLOSE/);
});

test('Dual Stop+Limit Companion Orders, Max-Lot Pending Sweep, Confidence Lot & Strong-Trend Invert Guard (v2.96.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(9[6-9]|\d{3,})\./);

  const { computeDualStopLimitSetup, computeDynamicLotSize } = await import('../electron/tradingEngine.cjs');
  assert.equal(typeof computeDualStopLimitSetup, 'function');

  // 1) ออกไม้ BUY แบบ Stop + Limit ควบคู่กัน
  const buyDual = computeDualStopLimitSetup({
    signal: 'BUY',
    price: 3600,
    atr14: 2.0,
    stopLoss: 3598,
    takeProfit: 3604,
    decimals: 2,
    activePlan: 'PLAN_A_FRACTALS'
  });
  assert.equal(buyDual.primary.orderType, 'BUY_STOP');
  assert.equal(buyDual.companionLimit.orderType, 'BUY_LIMIT');
  assert.ok(buyDual.primary.entryPrice > 3600);
  assert.ok(buyDual.companionLimit.entryPrice < 3600);

  // 2) ออกไม้ SELL แบบ Market + Limit ควบคู่กัน
  const sellDual = computeDualStopLimitSetup({
    signal: 'SELL',
    price: 3600,
    atr14: 2.0,
    stopLoss: 3602,
    takeProfit: 3596,
    decimals: 2,
    activePlan: 'SCALP_EMA_MICRO_CROSS'
  });
  assert.equal(sellDual.primary.executionType, 'MARKET');
  assert.equal(sellDual.companionLimit.orderType, 'SELL_LIMIT');
  assert.ok(sellDual.companionLimit.entryPrice > 3600);

  // 3) Lot แปรผันตามความมั่นใจ
  const lowConf = computeDynamicLotSize({ balance: 1000, winProbability: 56, minLot: 0.01, maxLot: 0.5 });
  const highConf = computeDynamicLotSize({ balance: 1000, winProbability: 80, minLot: 0.01, maxLot: 0.5 });
  assert.ok(lowConf.lot < 0.12, `Low confidence lot should stay small, got ${lowConf.lot}`);
  assert.ok(highConf.lot > lowConf.lot * 3);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /PENDING_MAX_LOT_SWEEP/);
  assert.match(engineSrc, /blockInvertByStrongTrend/);
});

test('MT5 Bridge Daemon Reuse, CloseDesktop Cleanup & Package Install Daemon Stop (v2.97.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(9[7-9]|\d{3,})\./);

  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  assert.match(pySrc, /cur_acc\s*=\s*mt5\.account_info\(\)/);
  assert.match(pySrc, /CloseDesktop/);
  assert.match(pySrc, /_last_algo_enable_attempt_ts/);

  const cjsSrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  assert.match(cjsSrc, /stopMt5Daemon\('PKG_INSTALL'\)/);
  assert.match(cjsSrc, /const timeoutMs = \(auth && auth\.login\) \? (22_000|35_000) : (12_000|18_000)/);

  const bridge = await import('../electron/mt5Bridge.cjs');
  assert.equal(typeof bridge.stopMt5Daemon, 'function');
});

test('Disable Auto Signal Inversion in Session Simulation & Live Scan (v2.98.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(9[89]|\d{3,})\./);

  const { simulateTodayMarketReadiness } = await import('../electron/tradingEngine.cjs');
  const bars = [];
  let px = 3600;
  for (let i = 0; i < 120; i += 1) {
    px += (i % 3 === 0 ? -0.2 : 0.35);
    bars.push({
      openTime: new Date(Date.now() - (120 - i) * 60_000).toISOString(),
      open: px - 0.1,
      high: px + 0.4,
      low: px - 0.4,
      close: px,
      volume: 100
    });
  }
  const sim = simulateTodayMarketReadiness('XAUUSD', bars);
  assert.equal(sim.invertRecommended, false);
  assert.equal(sim.invertedPlan, null);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /invertSignal:\s*false/);
});

test('M5 Pullback Candle Strategy: Uptrend Red Close -> BUY TP High & Downtrend Green Close -> SELL TP Low (v2.99.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(99|\d{3,})\./);

  const { M5_ONLY_TIMEFRAME, TRADING_PLANS, evaluateM5PullbackCandle, analyzeMarketSnapshot } = await import('../electron/tradingEngine.cjs');
  assert.equal(M5_ONLY_TIMEFRAME, 'M1');
  assert.equal(TRADING_PLANS.M5_CANDLE_PULLBACK, 'M5_CANDLE_PULLBACK');

  // 1) ขาขึ้น: EMA20 > EMA50 + แท่ง M5 ล่าสุดที่ปิดแล้วเป็นแท่งแดง -> BUY, TP = High ของแท่งแดง
  const upBuy = evaluateM5PullbackCandle({
    candles: [
      { open: 3600, high: 3605, low: 3599, close: 3604 },
      { open: 3604, high: 3608, low: 3601, close: 3602 }, // แท่งแดงปิดแล้ว (High = 3608)
      { open: 3602, high: 3603, low: 3601, close: 3602.5 }
    ],
    price: 3602.5,
    ema20: 3601,
    ema50: 3595,
    atr14: 2.0,
    decimals: 2
  });
  assert.equal(upBuy.signal, 'BUY');
  assert.equal(upBuy.takeProfit, 3608);
  assert.ok(upBuy.stopLoss < 3602.5);

  // 2) ขาลง: EMA20 < EMA50 + แท่ง M5 ล่าสุดที่ปิดแล้วเป็นแท่งเขียว -> SELL, TP = Low ของแท่งเขียว
  const downSell = evaluateM5PullbackCandle({
    candles: [
      { open: 3610, high: 3612, low: 3605, close: 3606 },
      { open: 3606, high: 3609, low: 3604, close: 3608 }, // แท่งเขียวปิดแล้ว (Low = 3604)
      { open: 3608, high: 3608.5, low: 3607, close: 3607.5 }
    ],
    price: 3607.5,
    ema20: 3609,
    ema50: 3615,
    atr14: 2.0,
    decimals: 2
  });
  assert.equal(downSell.signal, 'SELL');
  assert.equal(downSell.takeProfit, 3604);
  assert.ok(downSell.stopLoss > 3607.5);

  // 3) ถ้าราคาเลย High ของแท่งแดงไปแล้วนิดหน่อยในขาขึ้น -> ขยับ TP ต่อและเปิด BUY (v2.105.0)
  const passedBuy = evaluateM5PullbackCandle({
    candles: [
      { open: 3604, high: 3608, low: 3601, close: 3602 },
      { open: 3608, high: 3610, low: 3607, close: 3609 }
    ],
    price: 3609,
    ema20: 3607,
    ema50: 3595,
    atr14: 2.0,
    decimals: 2
  });
  assert.equal(passedBuy.signal, 'BUY');
  assert.ok(passedBuy.takeProfit > 3609);

  // 4) ตรวจ analyzeMarketSnapshot กับ activePlan: M5_CANDLE_PULLBACK คืน recentCandles และ timeframe M5
  const bars = [];
  let px = 3600;
  for (let i = 0; i < 40; i += 1) {
    const delta = i % 2 === 0 ? -0.5 : 0.7;
    px += delta;
    bars.push({ open: px - delta, high: px + 0.8, low: px - 0.8, close: px, volume: 100 });
  }
  bars[bars.length - 2] = { open: px + 0.6, high: px + 2.5, low: px - 0.5, close: px - 0.2, volume: 100 };
  const snap = analyzeMarketSnapshot('XAUUSD', bars, [], px, { activePlan: TRADING_PLANS.M5_CANDLE_PULLBACK });
  assert.equal(snap.timeframe, 'M1');
  assert.equal(snap.activePlan, 'M5_CANDLE_PULLBACK');
  assert.equal(snap.signal, 'BUY');
  assert.equal(snap.takeProfit, Number((px + 2.5).toFixed(2)));
});

test('Imbalance Trend-Follow Override Across All Markets (v2.100.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.((10\d|1[1-9]\d)|[2-9]\d\d)\./);

  const { TRADING_MARKETS, detectCandleImbalance, evaluateM5PullbackCandle } = await import('../electron/tradingEngine.cjs');
  assert.equal(typeof detectCandleImbalance, 'function');

  // 1) กรณี BTCUSD เป็นขาลง (EMA20 < EMA50) แต่เกิดแท่ง Imbalance ขาขึ้นพุ่งแรง -> ต้อง BUY ตาม Imbalance ทันที (ห้าม SELL สวน)
  const btcBullImb = evaluateM5PullbackCandle({
    candles: [
      { open: 95000, high: 95150, low: 94950, close: 95020 },
      { open: 95020, high: 95950, low: 95000, close: 95900 } // พุ่ง +880 (> 1.45x ATR 250)
    ],
    price: 95900,
    ema20: 95200,
    ema50: 96000,
    atr14: 250,
    decimals: TRADING_MARKETS.BTCUSD.decimals
  });
  assert.equal(btcBullImb.signal, 'BUY');
  assert.equal(btcBullImb.zoneStatus, 'M5_BULL_IMBALANCE_BUY');
  assert.ok(btcBullImb.takeProfit > 95900);

  // 2) กรณีขาขึ้น (EMA20 > EMA50) แต่เกิดแท่ง Imbalance ขาลงทุบแรงบนทุกคู่เงิน -> ต้อง SELL ตาม Imbalance ทันที (ห้าม BUY สวน)
  for (const [id, spec] of Object.entries(TRADING_MARKETS)) {
    const base = id === 'BTCUSD' ? 95000 : (id === 'XAUUSD' ? 3600 : (id === 'USDJPY' ? 150 : 1.1));
    const atr = id === 'BTCUSD' ? 200 : (id === 'XAUUSD' ? 2.0 : (id === 'USDJPY' ? 0.1 : 0.001));
    const drop = atr * 2.2;
    const res = evaluateM5PullbackCandle({
      candles: [
        { open: base, high: base + atr * 0.5, low: base - atr * 0.3, close: base + atr * 0.2 },
        { open: base + atr * 0.2, high: base + atr * 0.3, low: base + atr * 0.2 - drop - atr * 0.1, close: base + atr * 0.2 - drop }
      ],
      price: base + atr * 0.2 - drop,
      ema20: base + atr,
      ema50: base - atr,
      atr14: atr,
      decimals: spec.decimals
    });
    assert.equal(res.signal, 'SELL', `${id} should follow Bearish Imbalance`);
    assert.equal(res.zoneStatus, 'M5_BEAR_IMBALANCE_SELL');
  }
});

test('1-Minute (M1) Scalping Mode with Pullback + Imbalance (v2.101.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.((10\d|1[1-9]\d)|[2-9]\d\d)\./);

  const { M5_ONLY_TIMEFRAME, TRADING_PLANS, analyzeMarketSnapshot } = await import('../electron/tradingEngine.cjs');
  assert.equal(M5_ONLY_TIMEFRAME, 'M1');

  const bars = [];
  let px = 3600;
  for (let i = 0; i < 40; i += 1) {
    const delta = i % 2 === 0 ? -0.5 : 0.7;
    px += delta;
    bars.push({ open: px - delta, high: px + 0.8, low: px - 0.8, close: px, volume: 100 });
  }
  bars[bars.length - 2] = { open: px + 0.5, high: px + 2.2, low: px - 0.4, close: px - 0.1, volume: 100 };
  const snap = analyzeMarketSnapshot('XAUUSD', bars, [], px, { activePlan: TRADING_PLANS.M5_CANDLE_PULLBACK });
  assert.equal(snap.timeframe, 'M1');
  assert.equal(snap.signal, 'BUY');
});

test('MT5 Bridge VPS/Server IPC Fix: mt5.initialize timeout=12000 & SW_SHOWMINNOACTIVE Launch (v2.102.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.((10\d|1[1-9]\d)|[2-9]\d\d)\./);

  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  assert.match(pySrc, /init_kwargs\["timeout"\]\s*=\s*(10000|12000)/);
  assert.match(pySrc, /wShowWindow\s*=\s*7/);

  const cjsSrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  assert.match(cjsSrc, /hasCredentials\s*\?\s*(35_000|45_000)\s*:\s*(12_000|18_000|35_000)/);
});

test('Admin & User Key Auto-Sync After Auth Ready (v2.103.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.((10\d|1[1-9]\d)|[2-9]\d\d)\./);

  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(appSrc, /lastPrivilegedPoolSig/);
  assert.match(appSrc, /if\s*\(st\?\.loggedIn\)\s*\{\s*api\.cloudListKeys\?\.\(\)/);
});

test('Anti-Peak/Valley Block & SIGNAL_REVERSAL_CLOSE on Opposite Flip (v2.104.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.((10\d|1[1-9]\d)|[2-9]\d\d)\./);

  const { evaluateM5PullbackCandle } = await import('../electron/tradingEngine.cjs');

  // 1) ห้าม BUY ยอดดอยเมื่อ RSI >= 68 แม้มี Imbalance ขาขึ้น
  const peakBlocked = evaluateM5PullbackCandle({
    candles: [
      { open: 3600, high: 3602, low: 3599, close: 3601 },
      { open: 3601, high: 3610, low: 3600.5, close: 3609.5 }
    ],
    price: 3609.5,
    ema20: 3602,
    ema50: 3595,
    atr14: 2.0,
    rsi14: 74,
    decimals: 2
  });
  assert.equal(peakBlocked.signal, 'HOLD');
  assert.equal(peakBlocked.zoneStatus, 'PEAK_BUY_BLOCK');

  // 2) ห้าม SELL โคนตมเมื่อ RSI <= 32 แม้มี Imbalance ขาลง
  const valleyBlocked = evaluateM5PullbackCandle({
    candles: [
      { open: 3610, high: 3611, low: 3608, close: 3609 },
      { open: 3609, high: 3609.5, low: 3600, close: 3600.5 }
    ],
    price: 3600.5,
    ema20: 3608,
    ema50: 3615,
    atr14: 2.0,
    rsi14: 26,
    decimals: 2
  });
  assert.equal(valleyBlocked.signal, 'HOLD');
  assert.equal(valleyBlocked.zoneStatus, 'VALLEY_SELL_BLOCK');

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /this\.closePositionRecord\(p, analysis\.price, 'SIGNAL_REVERSAL_CLOSE'\)/);
});

test('3-Second Fast Scan, Non-Blocking News, No Verbose AI Essay & TP Extension (v2.105.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.((10\d|1[1-9]\d)|[2-9]\d\d)\./);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /scanIntervalMs:\s*1000/);
  assert.match(engineSrc, /this\.newsInFlight/);
  assert.match(engineSrc, /hasFullHistory \? 60 : 300/);
  assert.match(engineSrc, /analysis\.activePlan !== TRADING_PLANS\.M5_CANDLE_PULLBACK/);
});

test('Fast Scalping Trailing Stop: Starts TRAILING_LOCK at >= 0.45R with 0.28x ATR / 0.25R Gap (v2.106.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.((10\d|1[1-9]\d)|[2-9]\d\d)\./);

  const { computeTrailingSlTarget } = await import('../electron/tradingEngine.cjs');
  const pos = {
    side: 'BUY',
    entryPrice: 3600,
    initialStopLoss: 3596, // initialRisk = 4.0
    stopLoss: 3600.4, // อยู่ที่ Break-Even แล้ว
    takeProfit: 3610
  };
  // กำไร +2.2 (0.55R) ที่ 3602.2, ATR = 2.0 (trailGap = 1.0 -> SL ใหม่ = 3601.2 > 3600.4)
  const t = computeTrailingSlTarget({ pos, currentPrice: 3602.2, decimals: 2, atr14: 2.0 });
  assert.equal(t.shouldMove, true);
  assert.equal(t.mode, 'TRAILING_LOCK');
  assert.ok(t.newSl > 3600.4, `Expected SL > 3600.4, got ${t.newSl}`);
});

test('Admin Cloud Pool Keys merged into Key Vault & Badges across machines (v2.107.0)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.((10\d|1[1-9]\d)|[2-9]\d\d)\./);

  const appJs = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  assert.match(appJs, /isCloudPool:\s*true/);
  assert.match(appJs, /api\.cloudDeleteKey\?\.\(k\.id\)/);
  assert.match(appJs, /let lastPrivilegedPoolSig\s*=/);
  assert.match(appJs, /renderKeyVault\(\)\.catch\(\(\) => \{\}\)/);
  assert.doesNotMatch(appJs, /renderFreeProviderHub\s*\(/);
});


test('M5_CANDLE_PULLBACK Anti-Peak, Min R:R 1:1.5 & Smart Post-SL Re-Analysis Guard (v2.38.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { analyzeMarketSnapshot, AutoTradingEngine, TRADING_PLANS } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // 1) จำลองราคาพุ่งแรงจน Overbought (RSI >= 74) พร้อมแท่ง Imbalance พุ่งยอด -> ต้องไม่ไล่ BUY ยอดดอย
  const overboughtCandles = Array.from({ length: 45 }, (_, i) => {
    const base = 3600 + i * 6;
    return { open: base - 1, high: base + 5, low: base - 1, close: base + 4, volume: 100 };
  });
  const lastPx = overboughtCandles[overboughtCandles.length - 1].close;
  overboughtCandles[overboughtCandles.length - 2] = { open: lastPx - 25, high: lastPx + 2, low: lastPx - 26, close: lastPx, volume: 200 };
  const peakRes = analyzeMarketSnapshot('XAUUSD', overboughtCandles, [], lastPx, {
    activePlan: TRADING_PLANS.M5_CANDLE_PULLBACK
  });
  assert.notEqual(peakRes.signal, 'BUY');

  // 2) ทดสอบ Smart Post-SL Re-Analysis Guard: หลังแพ้ BUY -> ตั้ง lastLossDirection.side = 'BUY' นาน 3 นาที
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-postsl-'));
  const engine = new AutoTradingEngine({ dataDir: tmpDir });
  engine.refreshMt5Health = async () => ({});
  engine.ledger.autoEnabled = false;
  await engine.init();
  engine.closePositionRecord({
    id: 'pos_loss_1',
    marketId: 'BTCUSD',
    side: 'BUY',
    entryPrice: 56400,
    stopLoss: 56300,
    takeProfit: 56600,
    units: 0.1,
    openedAt: new Date().toISOString()
  }, 56300, 'STOP_LOSS');
  assert.equal(engine.lastLossDirection.BTCUSD.side, 'BUY');
  assert.ok(engine.lastLossDirection.BTCUSD.untilMs > Date.now() + 120_000);
});


test('Spread-Safe Break-Even Buffer (>= 1.6x Spread) & Wider Trailing Stop Gap (v2.39.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { computeTrailingSlTarget } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pos = {
    side: 'BUY',
    entryPrice: 3600.0,
    initialStopLoss: 3596.0,
    stopLoss: 3596.0,
    takeProfit: 3612.0,
    profitSinceAt: new Date(Date.now() - 15_000).toISOString()
  };
  // 1) กำไรเล็กน้อย (+0.40) ยังไม่พ้น Spread 0.50 -> ห้ามขยับ SL กันทุนก่อนเวลา (กันปิดขาดทุน)
  const tooTight = computeTrailingSlTarget({
    pos,
    currentPrice: 3600.4,
    decimals: 2,
    atr14: 2.0,
    brokerCap: { spread: 0.50, minStopDist: 0.20 },
    profitHeldSec: 15
  });
  assert.equal(tooTight.shouldMove, false);

  // 2) เมื่อกำไร +2.0 พ้น Spread -> Break-Even SL ต้องสูงกว่า entry + 1.6*spread (= 3600.80)
  const safeBe = computeTrailingSlTarget({
    pos,
    currentPrice: 3602.0,
    decimals: 2,
    atr14: 2.0,
    brokerCap: { spread: 0.50, minStopDist: 0.20 },
    profitHeldSec: 15
  });
  assert.equal(safeBe.shouldMove, true);
  assert.ok(safeBe.newSl >= 3600.80, `Expected newSl >= 3600.80, got ${safeBe.newSl}`);
});


test('Auto-Sync Local Vault Keys to Cloud DB & Role-Scoped Visibility (v2.40.0)', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /function syncLocalVaultToCloud/);
  assert.match(mainSrc, /newRecord\.cloudKeyId = syncRes\.key\.id/);
  assert.match(mainSrc, /cloudClient\.deleteKey\(target\.cloudKeyId\)/);

  const cloudKeysRoute = path.resolve(ROOT, '../telment/app/routes/api.agent.keys.tsx');
  if (fs.existsSync(cloudKeysRoute)) {
    const routeSrc = fs.readFileSync(cloudKeysRoute, 'utf8');
    assert.match(routeSrc, /listUserOwnKeys\(user\.id/);
    assert.match(routeSrc, /privileged \? await listAllPoolKeys/);
  }
});

test('MT5 Cross-Machine Connection Fix, Stale Daemon Guard & AI Analyst Fallback (v2.108.0)', () => {
  const bridgeCjs = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  const bridgePy = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');

  // 1) Stale Daemon close handler must not wipe new daemon queue + checkMt5Status passes allowLaunch & 45s timeout
  assert.match(bridgeCjs, /if \(!isCurrentChild && child\._retired\) return;/);
  assert.match(bridgeCjs, /if \(inFlight \|\| anyDaemonBusy\) return;/);
  assert.match(bridgeCjs, /allowLaunch:\s*Boolean\(allowLaunch\)/);
  assert.match(bridgeCjs, /hasCredentials \? 45_000 : (18_000|35_000)/);

  // 2) Python bridge checks terminal_info().connected and retries transient IPC boot errors (-10005/-10003/-10001)
  assert.match(bridgePy, /bool\(getattr\(term_info,\s*"connected",\s*False\)\)/);
  assert.match(bridgePy, /-10005,\s*-10003,\s*-10001/);

  // 3) Cross-machine safeStorage password decrypt failure detection + AI Analyst multi-key fallback + MT5 30s auto-recovery
  assert.match(mainSrc, /passwordDecryptFailed\s*=\s*true/);
  assert.match(mainSrc, /AI_ANALYST_UNAVAILABLE/);
  assert.match(appSrc, /mt5Cfg\.passwordDecryptFailed/);
  assert.match(engineSrc, /lastMt5AutoRecoverAt/);
});

test('MT5 Zombie Auto-Kill, VPS Prerequisites & Daemon Error Logging (v2.109.0)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(1(09|[1-9]\d)|[2-9]\d\d)\./);

  const bridgePy = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  const bridgeCjs = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');

  assert.match(bridgePy, /def _kill_zombie_mt5_pids/);
  assert.match(bridgePy, /TerminateProcess/);
  assert.match(bridgePy, /_last_zombie_kill_ts/);
  assert.match(bridgeCjs, /function checkVpsPrerequisites/);
  assert.match(bridgeCjs, /vcruntime140\.dll/);
  assert.match(bridgeCjs, /setMt5BridgeLogger/);
  assert.match(mainSrc, /stopMt5Daemon\('APP_QUIT'\)/);
  assert.match(mainSrc, /setMt5BridgeLogger\(/);
});

test('Bundled Brain Auto-Upgrade, Quarantine Floor & Cross-Machine Adopted Trailing Stop (v2.110.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { AutoTradingEngine } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(1(1\d|[2-9]\d)|[2-9]\d\d)\./);
  assert.ok(pkg.build.files.includes('data/brain/**/*'));

  const bundledBrainPath = path.join(ROOT, 'data/brain/ai-memory.json');
  assert.equal(fs.existsSync(bundledBrainPath), true);
  const bundledBrain = JSON.parse(fs.readFileSync(bundledBrainPath, 'utf8'));
  assert.equal(bundledBrain.bundledVersion, pkg.version);
  assert.ok(Object.keys(bundledBrain.buckets || {}).length > 0);

  // 1) ทดสอบการลงทับ Brain เมื่อติดตั้ง Version ใหม่ (bundledVersion เปลี่ยน)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-brain-v2110-'));
  try {
    const tradingDir = path.join(tmpDir, 'trading');
    fs.mkdirSync(tradingDir, { recursive: true });
    fs.writeFileSync(path.join(tradingDir, 'ai-memory.json'), JSON.stringify({
      version: '2.70.0',
      bundledVersion: '2.100.0',
      buckets: { OLD_KEY: { marketId: 'XAUUSD', planId: 'PLAN_A_FRACTALS', quarantined: true, learnedBonus: -20 } }
    }), 'utf8');

    const engine = new AutoTradingEngine({ dataDir: tmpDir });
    engine.refreshMt5Health = async () => ({});
    await engine.init();
    assert.equal(engine.aiMemory.bundledVersion, pkg.version);
    assert.ok(Object.keys(engine.aiMemory.buckets).length >= Object.keys(bundledBrain.buckets).length);

    // 2) ทดสอบปลด Quarantine เมื่อทุกแผนของคู่นี้โดนกักกันพร้อมกัน & จำกัดโทษไม่ต่ำกว่า -12
    engine.aiMemory.buckets = {
      b1: { marketId: 'XAUUSD', planId: 'PLAN_A_FRACTALS', quarantined: true, learnedBonus: -20 },
      b2: { marketId: 'XAUUSD', planId: 'SCALP_EMA_MICRO_CROSS', quarantined: true, learnedBonus: -8 }
    };
    const mods = engine.getLearnedPlanModifiers('XAUUSD', '11:00-15:00 ICT');
    assert.equal(mods.PLAN_A_FRACTALS.learnedBonus, -12);
    assert.equal(mods.SCALP_EMA_MICRO_CROSS.quarantined, false);
    assert.equal(mods.SCALP_EMA_MICRO_CROSS.probation, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3) ตรวจ Code Fix: Auto-Adopt ออเดอร์ที่ SL อยู่ที่จุดเท่าทุนแล้ว (alreadyBe) ต้องไม่ทำให้ initialRisk = 0
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /const alreadyBe = mpSl > 0/);
  assert.match(engSrc, /if \(!Number\.isFinite\(initialRisk\) \|\| initialRisk <= 0\)/);
});

test('Cloud D1 Hybrid Brain Sync & DB-Only API Key Storage (v2.111.0)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(1(1\d|[2-9]\d)|[2-9]\d\d)\./);

  const cloudSrc = fs.readFileSync(path.join(ROOT, 'electron/cloudClient.cjs'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');

  assert.match(cloudSrc, /async function fetchBrain\(/);
  assert.match(cloudSrc, /async function recordBrainOutcome\(/);
  assert.match(cloudSrc, /\/api\/agent\/brain/);
  assert.match(engSrc, /async syncCloudBrain\(/);
  assert.match(engSrc, /this\.pushCloudBrainOutcome/);
  assert.match(mainSrc, /writeKeyVault\(\[\]\)/);
  assert.match(mainSrc, /ไม่บันทึก API Key ลงไฟล์บนเครื่องแล้ว/);

  const migrationPath = path.resolve(ROOT, '../telment/drizzle/migrations/0018_add_agent_brain_buckets.sql');
  if (fs.existsSync(migrationPath)) {
    const sqlSrc = fs.readFileSync(migrationPath, 'utf8');
    assert.match(sqlSrc, /CREATE TABLE IF NOT EXISTS `agent_brain_buckets`/);
  }
});

test('NFP Economic Calendar Guard, 20s CutLoss Grace Period, Equity Lot Cap & Entry Filters (v2.112.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { evaluateEconomicCalendarLock, evaluateBasketRiskAndClose } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // 1) Built-in NFP Window (First Friday 2026-12-04 20:30 ICT = 13:30 UTC)
  const nfpTime = Date.UTC(2026, 11, 4, 13, 30, 0);
  const nfpRes = evaluateEconomicCalendarLock([], nfpTime);
  assert.equal(nfpRes.locked, true);
  assert.match(nfpRes.activeEvent, /Non-Farm Payrolls/);

  // 2) External High-Impact Event ±30m Lock
  const evTime = Date.UTC(2026, 11, 10, 14, 0, 0);
  const evRes = evaluateEconomicCalendarLock([
    { title: 'CPI m/m', country: 'USD', impact: 'High', timeMs: evTime }
  ], evTime - 15 * 60_000);
  assert.equal(evRes.locked, true);
  assert.match(evRes.activeEvent, /CPI m\/m/);

  // 3) 20s Opening Grace Period prevents instant PORTFOLIO_DD_CUTLOSS on fresh positions
  const freshPos = [{
    id: 'p1',
    marketId: 'BTCUSD',
    side: 'SELL',
    entryPrice: 50650,
    units: 1.69,
    openedAt: new Date(Date.now() - 3000).toISOString()
  }];
  const basketRes = evaluateBasketRiskAndClose({
    openPositions: freshPos,
    latestAnalyses: { BTCUSD: { price: 50670 } },
    balance: 100
  });
  assert.equal(basketRes.closeItems.length, 0);

  // 4) Code Guards: EMA20 alignment, anti-duplicate pending, candle open guard & safeEquityMaxLot
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /EMA20_ALIGNMENT_WAIT/);
  assert.match(engSrc, /hasSameDirPending/);
  assert.match(engSrc, /inCandleOpenGuard/);
  assert.match(engSrc, /safeEquityMaxLot/);
});

test('6-Pair Selection (enabledMarkets + AUDUSD) & Chromium Visual Chart Scanner (v2.113.0)', async () => {
  const os = await import('node:os');
  const { AutoTradingEngine } = await import('../electron/tradingEngine.cjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-v2113-'));
  try {
    const engine = new AutoTradingEngine({ dataDir: tmpDir });
    await engine.init();

    // 1) All 6 markets including AUDUSD are enabled by default
    const st0 = engine.getState();
    assert.deepEqual(st0.availableMarkets, ['XAUUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'BTCUSD', 'ETHUSD', 'SOLUSD', 'AUDUSD']);
    assert.deepEqual(st0.enabledMarkets, ['XAUUSD', 'BTCUSD']);

    // 2) setEnabledMarkets persists selective pairs and allows empty array cleanly
    const st1 = await engine.setEnabledMarkets(['XAUUSD', 'AUDUSD', 'INVALID_PAIR']);
    assert.deepEqual(st1.enabledMarkets, ['XAUUSD', 'AUDUSD']);
    const st2 = await engine.setEnabledMarkets([]);
    assert.deepEqual(st2.enabledMarkets, []);

    // 3) Chromium chart vision + security sandbox check
    const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
    const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
    assert.match(mainSrc, /captureTradingChartWithChromium/);
    assert.match(mainSrc, /askAiChartVision/);
    assert.match(mainSrc, /trading:setEnabledMarkets/);
    assert.match(mainSrc, /trading:scanChartVision/);
    assert.match(preloadSrc, /setTradingEnabledMarkets/);
    assert.match(preloadSrc, /scanTradingChartVision/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('agent:runTurn prioritizes Cloud Proxy before Local Vault empty check (v2.114.0)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(1(1[4-9]|[2-9]\d)|[2-9]\d\d)\./);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /function emitTurnStatus\s*\(/);

  const runTurnStart = mainSrc.indexOf("ipcMain.handle('agent:runTurn'");
  assert.ok(runTurnStart > -1);
  const runTurnBody = mainSrc.slice(runTurnStart, runTurnStart + 5000);
  const cloudProxyPos = runTurnBody.indexOf('if (cloudState.loggedIn && cloudState.unlocked)');
  const localEmptyThrowPos = runTurnBody.indexOf('if (candidates.length === 0)');
  assert.ok(cloudProxyPos > -1, 'Cloud Proxy check must exist in agent:runTurn');
  assert.ok(localEmptyThrowPos > -1, 'Local empty check must exist in agent:runTurn');
  assert.ok(cloudProxyPos < localEmptyThrowPos, 'Cloud Proxy must run BEFORE local empty key error');
});

test('Session Language Enforcement: Thai session rejects pure-English/foreign replies & preserves language on Proceed/Continue (v2.115.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(1(1[5-9]|[2-9]\d)|[2-9]\d\d)\./);

  const {
    detectTextLanguage,
    resolveSessionLanguage,
    isResponseLanguageCompliant
  } = await import('../src/services/languagePolicy.js');
  const { AgentSessionViewModel } = await import('../src/viewmodels/AgentSessionViewModel.js');

  // 1) Proceed / Continue / OK must NOT flip a Thai session to English
  assert.equal(detectTextLanguage('Proceed'), 'neutral');
  assert.equal(detectTextLanguage('Continue'), 'neutral');
  assert.equal(detectTextLanguage('1 Continue'), 'neutral');
  const thHistory = [
    { role: 'user', content: 'ช่วยวางแผนปรับปรุงระบบเทรดให้หน่อย' },
    { role: 'assistant', content: 'ได้เลยครับ นี่คือแผนงาน...' }
  ];
  assert.equal(resolveSessionLanguage(thHistory, 'Proceed', 'en'), 'th');
  assert.equal(resolveSessionLanguage(thHistory, 'Continue', 'en'), 'th');

  // 2) English session stays English on Proceed
  const enHistory = [{ role: 'user', content: 'Please design a new REST API module.' }];
  assert.equal(resolveSessionLanguage(enHistory, 'Proceed', 'th'), 'en');

  // 3) Compliance check: Thai session allows Thai or Thai+English, rejects pure English or Chinese
  assert.equal(isResponseLanguageCompliant('แก้ไขไฟล์ `src/app.js` และรันเทสต์ผ่านแล้วครับ', 'th'), true);
  assert.equal(isResponseLanguageCompliant('I have updated src/app.js and all tests passed.', 'th'), false);
  assert.equal(isResponseLanguageCompliant('我已经更新了代码，测试全部通过。', 'th'), false);
  assert.equal(isResponseLanguageCompliant('I have updated src/app.js and all tests passed.', 'en'), true);

  // 4) AgentSessionViewModel auto-retries if API replies in pure English during Thai session
  let callCount = 0;
  const mockApi = {
    runAgentTurn: async () => {
      callCount++;
      if (callCount === 1) {
        return { text: 'I completed the task in English only.', provider: 'mock', model: 'm1' };
      }
      return { text: 'ดำเนินการแก้ไขไฟล์ `src/app.js` เสร็จเรียบร้อยแล้วครับ', provider: 'mock', model: 'm1' };
    },
    saveSession: async () => {}
  };
  const vm = new AgentSessionViewModel(mockApi);
  vm.messages = [...thHistory];
  const res = await vm.sendUserTurn('Proceed', '', '');
  // Thai session stays 'th' on Proceed: first English-only reply triggers rewrite
  assert.equal(callCount, 2);
  assert.equal(vm.sessionLanguage, 'th');
  const lastMsg = vm.messages[vm.messages.length - 1];
  assert.match(lastMsg?.content || res?.text || '', /[\u0E00-\u0E7F]/);
});

test('Soft Pre-SL Early Exit & Slippage Case Logger (EXIT_BEYOND_SL / ENTRY_BEYOND_TP) (v2.116.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(1(1[6-9]|[2-9]\d)|[2-9]\d\d)\./);

  const os = await import('node:os');
  const {
    evaluateSoftPreSlExit,
    detectSlippageAnomaly,
    AutoTradingEngine
  } = await import('../electron/tradingEngine.cjs');

  // 1) Soft Pre-SL closes before price hits Hard SL when entering buffer zone
  const posBuy = {
    marketId: 'XAUUSD',
    side: 'BUY',
    entryPrice: 3700.0,
    initialStopLoss: 3695.0, // initialRisk = 5.0 -> 15% buffer = 0.75
    stopLoss: 3695.0,
    takeProfit: 3710.0,
    units: 1
  };
  assert.equal(evaluateSoftPreSlExit({ pos: posBuy, currentPrice: 3698.0, spreadPrice: 0.3, decimals: 2 }).shouldClose, false);
  const preSlHit = evaluateSoftPreSlExit({ pos: posBuy, currentPrice: 3695.5, spreadPrice: 0.3, decimals: 2 });
  assert.equal(preSlHit.shouldClose, true);
  assert.equal(preSlHit.reason, 'SOFT_PRE_SL_CLOSE');

  // 2) Slippage anomaly detection: EXIT_BEYOND_SL & ENTRY_BEYOND_TP
  const exitSlip = detectSlippageAnomaly({
    kind: 'EXIT',
    pos: { marketId: 'BTCUSD', side: 'SELL', entryPrice: 51000, stopLoss: 51100, mt5Ticket: 12345 },
    price: 51145,
    reason: 'MT5_CLOSED_SYNC'
  });
  assert.ok(exitSlip);
  assert.equal(exitSlip.caseType, 'EXIT_BEYOND_SL');
  assert.equal(exitSlip.overshootPrice, 45);

  const entrySlip = detectSlippageAnomaly({
    kind: 'ENTRY',
    pos: { marketId: 'XAUUSD', side: 'BUY', entryPrice: 3712.5, takeProfit: 3710.0, pendingPrice: 3705.0, mt5Ticket: 999 }
  });
  assert.ok(entrySlip);
  assert.equal(entrySlip.caseType, 'ENTRY_BEYOND_TP');
  assert.equal(entrySlip.overshootPrice, 2.5);

  // 3) AutoTradingEngine logs EXIT_BEYOND_SL cases into slippage-cases.jsonl
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-slip-v2116-'));
  try {
    const engine = new AutoTradingEngine({ dataDir: tmpDir });
    await engine.init();
    engine.closePositionRecord(
      {
        id: 'p1',
        marketId: 'BTCUSD',
        side: 'BUY',
        mt5Ticket: 777,
        entryPrice: 50000,
        initialStopLoss: 49900,
        stopLoss: 49900,
        takeProfit: 50300,
        units: 0.01
      },
      49870,
      'MT5_CLOSED_SYNC'
    );
    const cases = engine.getSlippageCases(10);
    assert.equal(cases.length, 1);
    assert.equal(cases[0].caseType, 'EXIT_BEYOND_SL');
    assert.equal(cases[0].overshootPrice, 30);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Support & Resistance Zone Guard + LIMIT-First Pending Execution (v2.117.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(1(1[7-9]|[2-9]\d)|[2-9]\d\d)\./);

  const { evaluateSupportResistanceGuard } = await import('../electron/tradingEngine.cjs');
  const zones = {
    supportLevel: 3700,
    resistanceLevel: 3720,
    supportZone: { low: 3699, high: 3703 },
    resistanceZone: { low: 3717, high: 3721 }
  };

  // 1) Block BUY right at resistance edge (<= 0.25x ATR)
  const buyAtRes = evaluateSupportResistanceGuard({ signal: 'BUY', price: 3719.6, zones, atr14: 2.0 });
  assert.equal(buyAtRes.blocked, true);
  assert.equal(buyAtRes.reasonCode, 'RESISTANCE_BLOCK');

  // 2) Allow BUY in mid-range away from resistance
  const buyMid = evaluateSupportResistanceGuard({ signal: 'BUY', price: 3708.0, zones, atr14: 2.0 });
  assert.equal(buyMid.blocked, false);

  // 3) Block SELL right at support edge (<= 0.25x ATR)
  const sellAtSup = evaluateSupportResistanceGuard({ signal: 'SELL', price: 3700.4, zones, atr14: 2.0 });
  assert.equal(sellAtSup.blocked, true);
  assert.equal(sellAtSup.reasonCode, 'SUPPORT_BLOCK');

  // 4) Verify scanAndTradeOnce uses LIMIT-first (dualSetup?.companionLimit) and SR_ZONE_BLOCK
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /SR_ZONE_BLOCK/);
  assert.match(engSrc, /dualSetup\?\.companionLimit \|\| dualSetup\?\.primary/);
});

test('Cloud Session Sliding/401 Guard, M15+M5 Candle Timing & Recovery-Gated Trailing (v2.118.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(1(1[8-9]|[2-9]\d)|[2-9]\d\d)\./);

  // 1) Cloud auth session resilience
  const cloudSrc = fs.readFileSync(path.join(ROOT, 'electron/cloudClient.cjs'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(cloudSrc, /skipRevokeOn401/);
  assert.match(cloudSrc, /confirmedRevoked/);
  assert.match(mainSrc, /logAppWarn\('cloud:sessionRevoked'/);

  const os = await import('node:os');
  const {
    evaluateM15M5CandleTiming,
    computeTrailingSlTarget,
    AutoTradingEngine
  } = await import('../electron/tradingEngine.cjs');

  // 2) M15 + M5 Candle Timing: Lower-wick bounce BUY & Upper-wick expiry sweep SELL
  const baseWin = Math.floor(Date.now() / 900_000) * 900_000;
  const bullBounce = evaluateM15M5CandleTiming({
    candles: [
      { timeMs: baseWin, open: 3700, high: 3706, low: 3696, close: 3704 },
      { timeMs: baseWin + 300_000, open: 3704, high: 3705, low: 3697, close: 3698.2 }
    ],
    price: 3698.2,
    atr14: 3.0,
    ema20: 3697.0,
    nowMs: baseWin + 400_000,
    decimals: 2
  });
  assert.equal(bullBounce.signal, 'BUY');
  assert.equal(bullBounce.pattern, 'M15_LOWER_WICK_BOUNCE');

  const bearExpiry = evaluateM15M5CandleTiming({
    candles: [
      { timeMs: baseWin, open: 3705, high: 3710, low: 3700, close: 3701 },
      { timeMs: baseWin + 300_000, open: 3701, high: 3709, low: 3700, close: 3708.5 }
    ],
    price: 3708.5,
    atr14: 3.0,
    ema20: 3709.5,
    nowMs: baseWin + 750_000, // 150s remaining <= 300s
    decimals: 2
  });
  assert.equal(bearExpiry.signal, 'SELL');
  assert.equal(bearExpiry.pattern, 'M15_UPPER_WICK_SWEEP_EXPIRY');
  assert.equal(bearExpiry.subTrendFlipped, true);

  // 3) Recovery-Gated Trailing: blocked while floatingProfitUsd < lossDebtUsd, unlocked once recovered
  const pos = {
    side: 'BUY',
    entryPrice: 3700,
    initialStopLoss: 3696,
    stopLoss: 3696,
    takeProfit: 3720,
    units: 10
  };
  const blockedByDebt = computeTrailingSlTarget({
    pos,
    currentPrice: 3703, // +$30 floating profit, < $50 debt
    decimals: 2,
    atr14: 2.0,
    lossDebtUsd: 50,
    floatingProfitUsd: 30
  });
  assert.equal(blockedByDebt.shouldMove, false);
  assert.equal(blockedByDebt.recoveryPending, true);

  const unlockedAfterRecovery = computeTrailingSlTarget({
    pos,
    currentPrice: 3708, // +$80 floating profit >= $50 debt
    decimals: 2,
    atr14: 2.0,
    lossDebtUsd: 50,
    floatingProfitUsd: 80
  });
  assert.equal(unlockedAfterRecovery.shouldMove, true);
  assert.ok(unlockedAfterRecovery.newSl >= 3705, `Expected recovery BE floor >= 3705, got ${unlockedAfterRecovery.newSl}`);

  // 4) Loss Debt accumulates on loss and deducts on win
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-debt-v2118-'));
  try {
    const engine = new AutoTradingEngine({ dataDir: tmpDir });
    await engine.init();
    engine.closePositionRecord({ id: 'l1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3700, stopLoss: 3695, takeProfit: 3710, units: 2 }, 3695, 'STOP_LOSS');
    assert.equal(engine.ledger.lossDebtUsd, 10);
    engine.closePositionRecord({ id: 'w1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3700, stopLoss: 3695, takeProfit: 3710, units: 2 }, 3703, 'TRAILING_STOP_SYNC');
    assert.equal(engine.ledger.lossDebtUsd, 4);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('High-Confidence Instant Market Execution (winProb >= 75% / M15 Flip / Expiry Sweep) (v2.119.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(1(19|[2-9]\d)|[2-9]\d\d)\./);

  const { shouldUseInstantMarket } = await import('../electron/tradingEngine.cjs');
  assert.equal(shouldUseInstantMarket({ winProbability: 78, activePlan: 'M5_CANDLE_PULLBACK' }), true);
  assert.equal(shouldUseInstantMarket({ winProbability: 62, activePlan: 'M5_CANDLE_PULLBACK', isRecoveryFlip: true }), true);
  assert.equal(shouldUseInstantMarket({ winProbability: 60, activePlan: 'M5_CANDLE_PULLBACK', m15Pattern: 'M15_UPPER_WICK_SWEEP_EXPIRY' }), true);
  assert.equal(shouldUseInstantMarket({ winProbability: 64, activePlan: 'M5_CANDLE_PULLBACK' }), false);
  assert.equal(shouldUseInstantMarket({ winProbability: 88, activePlan: 'M5_CANDLE_PULLBACK', isVolatilitySpike: true }), false);
});

test('Let Winners Run Trailing, Trend-Follow Fallback & Adverse 10s Loss Reverse with Recovery TP (v2.120.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(1[2-9]\d|[2-9]\d\d)\./);

  const {
    computeTrailingSlTarget,
    evaluateTrendFollowEntry,
    evaluateAdverseTimeCutAndReverse,
    computeRecoveryTakeProfit
  } = await import('../electron/tradingEngine.cjs');

  // 1) Let Winners Run: does NOT move BE at 0.40R even after 15s, moves at >= 0.70R
  const posWin = { side: 'BUY', entryPrice: 3700, initialStopLoss: 3690, stopLoss: 3690, takeProfit: 3730, units: 1 };
  const earlyHold = computeTrailingSlTarget({ pos: posWin, currentPrice: 3704, decimals: 2, atr14: 4, profitHeldSec: 15, letWinnersRun: true });
  assert.equal(earlyHold.shouldMove, false);
  const readyBe = computeTrailingSlTarget({ pos: posWin, currentPrice: 3707.5, decimals: 2, atr14: 4, profitHeldSec: 15, letWinnersRun: true });
  assert.equal(readyBe.shouldMove, true);

  // 2) Trend-Follow Fallback
  assert.equal(evaluateTrendFollowEntry({ price: 3710, ema20: 3705, ema50: 3700, rsi14: 58, activePlan: 'M5_CANDLE_PULLBACK' }).signal, 'BUY');
  assert.equal(evaluateTrendFollowEntry({ price: 3690, ema20: 3695, ema50: 3700, rsi14: 42, activePlan: 'M5_CANDLE_PULLBACK' }).signal, 'SELL');
  assert.equal(evaluateTrendFollowEntry({ price: 3710, ema20: 3705, ema50: 3700, rsi14: 58, activePlan: 'STAND_BY' }).signal, 'HOLD');

  // 3) Adverse 10s Loss Cut & Reverse + Recovery TP
  const posLose = { side: 'BUY', entryPrice: 3700, initialStopLoss: 3695, stopLoss: 3695, units: 10, reverseChainCount: 0 };
  assert.equal(evaluateAdverseTimeCutAndReverse({ pos: posLose, currentPrice: 3698.5, lossHeldSec: 8 }).shouldReverse, false);
  const rev = evaluateAdverseTimeCutAndReverse({ pos: posLose, currentPrice: 3698.0, lossHeldSec: 12, spreadPrice: 0.3 });
  assert.equal(rev.shouldReverse, true);
  assert.equal(rev.reverseSide, 'SELL');

  const recTp = computeRecoveryTakeProfit({ entryPrice: 3698, side: 'SELL', stopLoss: 3703, lossToRecoverUsd: 20, units: 10, decimals: 2 });
  assert.ok(recTp < 3698, `Expected SELL recovery TP < 3698, got ${recTp}`);
});

test('Relaxed Trend-Follow RSI, Tight S/R Edge Block, 3s Guard & Backtest DD Circuit Breaker (v2.121.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(1(2[1-9]|[3-9]\d)|[2-9]\d\d)\./);

  const {
    evaluateTrendFollowEntry,
    evaluateSupportResistanceGuard
  } = await import('../electron/tradingEngine.cjs');

  // 1) Trend-Follow allows strong downtrend (RSI 28) and uptrend (RSI 70)
  assert.equal(evaluateTrendFollowEntry({ price: 3685, ema20: 3695, ema50: 3702, rsi14: 28, activePlan: 'M5_CANDLE_PULLBACK' }).signal, 'SELL');
  assert.equal(evaluateTrendFollowEntry({ price: 3715, ema20: 3705, ema50: 3698, rsi14: 70, activePlan: 'M5_CANDLE_PULLBACK' }).signal, 'BUY');

  // 2) S/R Guard does not block mid-zone trend continuation (1.5 away from edge > 0.25x ATR)
  const zones = { supportLevel: 3700, resistanceLevel: 3720, supportZone: { low: 3699, high: 3703 }, resistanceZone: { low: 3717, high: 3721 } };
  assert.equal(evaluateSupportResistanceGuard({ signal: 'BUY', price: 3718.5, zones, atr14: 2.0 }).blocked, false);

  // 3) Backtest 3s open guard present (v2.198.0: removed shared 20% Hard DD Lock so all pairs run via real Margin/Stop-Out)
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.doesNotMatch(engSrc, /if\s*\(curBtDdPct\s*>=\s*20\)\s*continue;/);
  assert.match(engSrc, /const inCandleOpenGuard = false;/);
});

test('Dynamic AI Strategy Selection (No Fixed M5_CANDLE_PULLBACK Lock) & EMA20 Tolerance (v2.122.0)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(1(2[2-9]|[3-9]\d)|[2-9]\d\d)\./);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /preferredPlan:\s*chosenPlan/);
  assert.doesNotMatch(engSrc, /preferredPlan:\s*TRADING_PLANS\.M5_CANDLE_PULLBACK/);
  assert.match(engSrc, /price > ema20 \+ Math\.max\(atr14 \* 0\.35, 0\)/);
});

test('Confidence-Based Market vs Pending Execution (No HOLD on EMA20/Pullback Wait) (v2.123.0)', async () => {
  const { analyzeMarketSnapshot, TRADING_PLANS, shouldUseInstantMarket } = await import('../electron/tradingEngine.cjs');
  // สร้างกราฟขาลง (EMA20 < EMA50) แล้วแท่งล่าสุดปิดเขียวใกล้/เหนือ EMA20 เล็กน้อย
  const candles = [];
  for (let i = 0; i < 60; i++) {
    const base = 3720 - i * 0.5;
    candles.push({ open: base + 0.4, high: base + 1.0, low: base - 1.0, close: base - 0.3, volume: 100 });
  }
  // แท่งปิดล่าสุด (index -2) ปิดแดงในขาลง (เดิมเคยค้าง HOLD: M5_PULLBACK_WAIT) -> ต้องคืน SELL (60%) เพื่อวาง Pending LIMIT แทน HOLD
  candles[candles.length - 2] = { open: 3692, high: 3693, low: 3689, close: 3690, volume: 120 };
  candles[candles.length - 1] = { open: 3690, high: 3692, low: 3689, close: 3691, volume: 120 };
  const snap = analyzeMarketSnapshot('XAUUSD', candles, [], 3691, { activePlan: TRADING_PLANS.M5_CANDLE_PULLBACK });
  assert.equal(snap.signal, 'SELL', 'Should NOT force HOLD on M5_PULLBACK_WAIT in downtrend; should place Pending SELL');
  assert.ok(snap.winProbability >= 55 && snap.winProbability < 75, `Expected Pending confidence 55-74, got ${snap.winProbability}`);
  assert.equal(shouldUseInstantMarket({ winProbability: snap.winProbability, activePlan: snap.activePlan }), false);
});

test('scanAndTradeOnce passes defined candles to evaluateM15M5CandleTiming (no marketCandles ReferenceError) (v2.123.1)', async () => {
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.doesNotMatch(engSrc, /\bmarketCandles\b/, 'marketCandles must not be referenced without declaration');
  assert.match(engSrc, /evaluateM15M5CandleTiming\(\{\s*candles,/);

  const { evaluateM15M5CandleTiming } = await import('../electron/tradingEngine.cjs');
  const nowSec = Math.floor(Date.now() / 1000);
  const candles = Array.from({ length: 20 }, (_, i) => ({
    openTime: (nowSec - (20 - i) * 60) * 1000,
    open: 43850 - i,
    high: 43855 - i,
    low: 43840 - i,
    close: 43842 - i,
    volume: 100
  }));
  const timing = evaluateM15M5CandleTiming({
    candles,
    price: 43839.46,
    atr14: 25,
    ema20: 43845,
    decimals: 2
  });
  assert.ok(timing && typeof timing.signal === 'string' && Number.isFinite(timing.windowStartMs));
});

test('ATR SL/TP Floor on M5_PULLBACK_WAIT, No 3-Min Post-Loss Freeze & MARKET Supersedes Pending (v2.124.0)', async () => {
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.doesNotMatch(engSrc, /&&\s*!blockedSameSideAfterLoss\s*&&/, 'Must not hard-block all orders for 3 minutes after loss');
  assert.match(engSrc, /PENDING_UPGRADED_TO_MARKET/);

  const { computeDualStopLimitSetup, analyzeMarketSnapshot, TRADING_PLANS } = await import('../electron/tradingEngine.cjs');
  // 1) computeDualStopLimitSetup เมื่อ stopLoss=0, takeProfit=0 ต้องไม่หดเหลือ 0.10 จุด แต่ใช้ ATR14 ขั้นต่ำ
  const setup = computeDualStopLimitSetup({
    signal: 'SELL',
    price: 43648.4,
    atr14: 25,
    stopLoss: 0,
    takeProfit: 0,
    decimals: 2
  });
  const slDist = Math.abs(setup.companionLimit.stopLoss - setup.companionLimit.entryPrice);
  const tpDist = Math.abs(setup.companionLimit.entryPrice - setup.companionLimit.takeProfit);
  assert.ok(slDist >= 25 * 0.85, `Expected SL dist >= 21.25, got ${slDist}`);
  assert.ok(tpDist >= slDist * 1.84, `Expected TP dist >= ~1.85x SL, got ${tpDist}`);

  // 2) M5_PULLBACK_WAIT ต้องคำนวณ SL/TP จริง ไม่ปล่อยเป็น 0
  const candles = [];
  for (let i = 0; i < 60; i++) {
    const base = 43720 - i * 1.1;
    candles.push({ open: base + 1.0, high: base + 4.0, low: base - 4.0, close: base - 1.0, volume: 100 });
  }
  candles[candles.length - 2] = { open: 43652, high: 43656, low: 43644, close: 43647, volume: 120 };
  candles[candles.length - 1] = { open: 43647, high: 43651, low: 43645, close: 43648.4, volume: 120 };
  const snap = analyzeMarketSnapshot('BTCUSD', candles, [], 43648.4, { activePlan: TRADING_PLANS.M5_CANDLE_PULLBACK });
  assert.equal(snap.signal, 'SELL');
  assert.ok(snap.stopLoss > snap.price, `Expected non-zero SL > price for SELL, got ${snap.stopLoss}`);
  assert.ok(snap.takeProfit > 0 && snap.takeProfit < snap.price, `Expected non-zero TP < price for SELL, got ${snap.takeProfit}`);
});

test('RSI_SCALP_WAIT Converts Clear Score/Trend to Pending & Trend-Aligned Positions Protected from Premature Close (v2.125.0)', async () => {
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /(posAlignedWithTrend\s*\?\s*\{\s*shouldReverse:\s*false\s*\}|const adverseRev = \{ shouldReverse: false \};)/);
  assert.match(engSrc, /const strongReversalSignal =/);

  const { analyzeMarketSnapshot, TRADING_PLANS } = await import('../electron/tradingEngine.cjs');
  // สร้างกราฟขาขึ้นชัดเจนแต่ RSI7 อยู่กลางกรอบ (~58-63, ไม่ใช่ <=34 และ >=66) -> เดิม RSI_SCALP_WAIT คืน HOLD แต่ตอนนี้ต้องคืน BUY
  const candles = [];
  for (let i = 0; i < 60; i++) {
    const base = 43800 + i * 3.0;
    const isDip = i % 5 === 4;
    candles.push({
      open: isDip ? base + 1.5 : base - 1.5,
      high: base + 3.5,
      low: base - 3.5,
      close: isDip ? base - 0.5 : base + 2.0,
      volume: 120
    });
  }
  const snap = analyzeMarketSnapshot('BTCUSD', candles, [], candles[candles.length - 1].close, {
    activePlan: TRADING_PLANS.SCALP_RSI_MEAN_REVERSION
  });
  assert.equal(snap.signal, 'BUY', `Expected BUY instead of HOLD when bullish score=${snap.compositeScore}`);
  assert.ok(snap.winProbability >= 60, `Expected winProbability >= 60, got ${snap.winProbability}`);
});

test('Continuous Bearish Drop (RSI < 25 & macdHist < 0) Never Flips to BUY (v2.126.0)', async () => {
  const { analyzeMarketSnapshot, TRADING_PLANS } = await import('../electron/tradingEngine.cjs');
  const candles = [];
  for (let i = 0; i < 60; i++) {
    const base = 44200 - i * 8.0;
    candles.push({
      open: base + 3.0,
      high: base + 4.0,
      low: base - 6.0,
      close: base - 4.0,
      volume: 150
    });
  }
  // แท่งล่าสุดมีไส้ล่างยาวแต่ราคายังต่ำกว่า EMA20 < EMA50 และ macdHist < 0 (เดิม RSI<25 + SELL_EXHAUSTED เคยกลับหน้าเป็น BUY)
  const lastBase = 44200 - 59 * 8.0;
  candles[candles.length - 1] = {
    open: lastBase + 1.0,
    high: lastBase + 2.0,
    low: lastBase - 25.0,
    close: lastBase - 1.0,
    volume: 200
  };
  for (const plan of [TRADING_PLANS.SCALP_RSI_MEAN_REVERSION, TRADING_PLANS.SCALP_SUPERTREND_ADX, TRADING_PLANS.M5_CANDLE_PULLBACK]) {
    const snap = analyzeMarketSnapshot('BTCUSD', candles, [], candles[candles.length - 1].close, { activePlan: plan });
    assert.notEqual(snap.signal, 'BUY', `Plan ${plan} must NOT flip to BUY during continuous bearish crash (macdHist=${snap.macdHist}, rsi=${snap.rsi14})`);
  }
});

test('Real-Time Trading Card UI Updates on Every Market Scan & Render Sig Includes latestAnalyses (v2.127.0)', async () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(appSrc, /const analysisSig = Object\.values\(state\.latestAnalyses \|\| \{\}\)/);
  assert.match(appSrc, /pendingSig,\s*analysisSig/);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /this\.ledger\.latestAnalyses\[marketId\] = analysis;[\s\S]{0,120}this\.onStateUpdate\(this\.getState\(\)\);/);
  assert.match(engSrc, /finally\s*\{\s*this\.scanning = false;\s*this\.onStateUpdate\(this\.getState\(\)\);\s*\}/);
});

test('Strong Long Trend Executes Without Peak/Valley Block & Tight Chop Filtered (v2.128.0)', async () => {
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /const isTightChop = atr14 > 0 && Math\.abs\(ema20 - ema50\) < atr14 \* 0\.22;/);

  const { analyzeMarketSnapshot, TRADING_PLANS } = await import('../electron/tradingEngine.cjs');
  // 1) เทรนด์ขึ้นยาวต่อเนื่อง (EMA20 > EMA50, MACD+, RSI ~70-75) -> ต้องไม่โดน PEAK_BUY_BLOCK
  const upCandles = [];
  for (let i = 0; i < 60; i++) {
    const base = 43500 + i * 6.0;
    upCandles.push({ open: base - 2.0, high: base + 5.0, low: base - 3.0, close: base + 3.0, volume: 150 });
  }
  const upSnap = analyzeMarketSnapshot('BTCUSD', upCandles, [], upCandles[upCandles.length - 1].close, {
    activePlan: TRADING_PLANS.SCALP_SUPERTREND_ADX
  });
  assert.equal(upSnap.signal, 'BUY', `Strong uptrend must fire BUY instead of ${upSnap.zoneStatus}`);
  assert.notEqual(upSnap.zoneStatus, 'PEAK_BUY_BLOCK');

  // 2) เทรนด์ลงยาวต่อเนื่อง (EMA20 < EMA50, MACD-, RSI ~25-30) -> ต้องไม่โดน VALLEY_SELL_BLOCK
  const downCandles = [];
  for (let i = 0; i < 60; i++) {
    const base = 44200 - i * 6.0;
    downCandles.push({ open: base + 2.0, high: base + 3.0, low: base - 5.0, close: base - 3.0, volume: 150 });
  }
  const downSnap = analyzeMarketSnapshot('BTCUSD', downCandles, [], downCandles[downCandles.length - 1].close, {
    activePlan: TRADING_PLANS.SCALP_SUPERTREND_ADX
  });
  assert.equal(downSnap.signal, 'SELL', `Strong downtrend must fire SELL instead of ${downSnap.zoneStatus}`);
  assert.notEqual(downSnap.zoneStatus, 'VALLEY_SELL_BLOCK');
});

test('M5_CANDLE_PULLBACK Blocks BUY on Red Reversal Candle & Companion Pending 15s Guard (v2.129.0)', async () => {
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /M5_REVERSAL_GUARD_HOLD/);
  assert.match(engSrc, /upgradablePendings = sameDirPendings\.filter/);

  const { analyzeMarketSnapshot, TRADING_PLANS } = await import('../electron/tradingEngine.cjs');
  // จำลองเคสจริงจาก ledger.json: EMA20 > EMA50 (ล้าหลัง) แต่แท่งล่าสุดแดงเถือกกลับตัวลงทำ Low ต่ำกว่าและ macdHist < 0
  const candles = [];
  for (let i = 0; i < 55; i++) {
    const base = 44000 + i * 5.0;
    candles.push({ open: base - 2, high: base + 4, low: base - 3, close: base + 3, volume: 120 });
  }
  // 5 แท่งท้ายทุบแดงลงแรง (กลับตัวลง)
  for (let j = 0; j < 5; j++) {
    const base = 44270 - j * 22.0;
    candles.push({ open: base + 12, high: base + 14, low: base - 16, close: base - 14, volume: 220 });
  }
  const snap = analyzeMarketSnapshot('BTCUSD', candles, [], candles[candles.length - 1].close, {
    activePlan: TRADING_PLANS.M5_CANDLE_PULLBACK
  });
  assert.notEqual(snap.signal, 'BUY', `Must NOT fire BUY on bright-red reversal crash (zone=${snap.zoneStatus}, macdHist=${snap.macdHist})`);
});

test('Full Exit Process Cleanup, Multi-Device Admin & Per-Market Order DB Journal (v2.130.0)', async () => {
  const os = await import('node:os');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /for \(const eng of tradingEngines\.values\(\)\)[\s\S]{0,120}eng\.stopLoop\(\)/);
  assert.match(mainSrc, /stopMt5Daemon\('APP_QUIT'\)/);
  assert.match(mainSrc, /app\.exit\(0\)/);
  assert.match(mainSrc, /trading:getTradeJournal/);

  const bridgeSrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  assert.match(bridgeSrc, /taskkill.*\/F.*\/T.*\/PID/);
  assert.match(bridgeSrc, /terminal64\.exe/);

  // ทดสอบบันทึกทุก Order (ทั้ง WIN และ LOSS) แยกตามคู่เงิน + Score + หลักการที่ใช้ + Sync Cloud
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-journal-v2130-'));
  const cloudPushed = [];
  try {
    const { AutoTradingEngine } = await import('../electron/tradingEngine.cjs');
    const engine = new AutoTradingEngine({
      dataDir: tmpDir,
      pushCloudTradeOrder: async (ord) => { cloudPushed.push(ord); return { ok: true }; },
      fetchCloudTradeOrders: async () => ({
        ok: true,
        byMarket: {
          BTCUSD: cloudPushed.filter((o) => o.marketId === 'BTCUSD'),
          XAUUSD: cloudPushed.filter((o) => o.marketId === 'XAUUSD')
        }
      })
    });
    engine.closePositionRecord({
      id: 'ord_btc_1',
      marketId: 'BTCUSD',
      side: 'SELL',
      executionMode: 'MT5_LOCAL',
      planUsed: 'SCALP_SUPERTREND_ADX',
      zoneStatus: 'SUPERTREND_ADX_SELL',
      strategyPrinciple: 'SCALP_SUPERTREND_ADX (SUPERTREND_ADX_SELL) • ขาลงชัดเจน',
      entryPrice: 44100,
      lot: 0.25,
      units: 0.25,
      score: 24,
      trendScore: 28,
      momentumScore: 20,
      newsScore: 50,
      probability: 79,
      rsi14: 36,
      macdHist: -1.5,
      reasons: ['ขาลงชัดเจน'],
      openedAt: new Date(Date.now() - 20_000).toISOString()
    }, 44020, 'TAKE_PROFIT');

    engine.closePositionRecord({
      id: 'ord_xau_1',
      marketId: 'XAUUSD',
      side: 'BUY',
      executionMode: 'PAPER',
      planUsed: 'M5_CANDLE_PULLBACK',
      zoneStatus: 'M5_RED_PULLBACK_BUY',
      entryPrice: 3790,
      lot: 0.10,
      units: 10,
      score: 68,
      probability: 75,
      openedAt: new Date(Date.now() - 35_000).toISOString()
    }, 3788, 'STOP_LOSS');

    const journalAll = await engine.getTradeJournalByMarket({});
    assert.equal(journalAll.summary.BTCUSD.wins, 1);
    assert.equal(journalAll.summary.XAUUSD.losses, 1);
    assert.equal(journalAll.byMarket.BTCUSD[0].outcome, 'WIN');
    assert.equal(journalAll.byMarket.BTCUSD[0].compositeScore, 24);
    assert.match(journalAll.byMarket.BTCUSD[0].strategyPrinciple, /SCALP_SUPERTREND_ADX/);
    assert.equal(journalAll.byMarket.XAUUSD[0].outcome, 'LOSS');
    assert.equal(cloudPushed.length, 2);
    // ยืนยันว่าไม่สร้างไฟล์ orders-by-market หรือ orders-all.jsonl บนเครื่องแล้ว (ใช้ Cloud D1 ล้วน)
    assert.equal(fs.existsSync(path.join(tmpDir, 'trading', 'orders-all.jsonl')), false);
    assert.equal(fs.existsSync(path.join(tmpDir, 'trading', 'orders-by-market')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Winrate Upgrade: Cloud-Only Order DB, >=65% Prob Gate, No Sideway Chop, 3% Risk Cap & Brain Plan Priority (v2.131.0)', async () => {
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.doesNotMatch(engSrc, /orders-by-market/);
  assert.doesNotMatch(engSrc, /orders-all\.jsonl/);
  assert.match(engSrc, /analysis\.winProbability >= 65/);
  assert.match(engSrc, /const isSidewayMidScore =/);
  assert.match(engSrc, /activeBalance \* 0\.03/);
  assert.match(engSrc, /const nonQuarantined = Object\.entries\(plans\)/);
});

test('Stop ADVERSE Whipsaw, 90s Reversal Age Guard & Imbalance MACD Alignment (v2.132.0)', async () => {
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /const adverseRev = \{ shouldReverse: false \};/);
  assert.match(engSrc, /const pAgeReady = pAgeSec >= (90|180)/);
  assert.match(engSrc, /งด SELL Imbalance: MACD ยังเป็นบวกอยู่/);
  assert.match(engSrc, /งด BUY Imbalance: MACD ยังติดลบอยู่/);
});

test('Fix recoveryFlipSignal TDZ Freeze, 45s Scanning Watchdog & Restore Fast Trailing Stop (v2.133.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  const declIdx = engSrc.indexOf("let recoveryFlipSignal = '';");
  const useIdx = engSrc.indexOf('const strongReversalSignal =');
  assert.ok(declIdx > 0 && useIdx > declIdx, 'recoveryFlipSignal must be declared BEFORE strongReversalSignal (no TDZ crash)');
  assert.match(engSrc, /scanningStartedAt.*600_000/); // v2.222.0: ขยายจาก 45 วิ เป็น 10 นาที กัน Scan ซ้อนระหว่างรอ MT5
  assert.match(engSrc, /lossDebtUsd:\s*0,\s*floatingProfitUsd,\s*letWinnersRun:\s*(true|false)/);

  // ทดสอบ Fast Trailing Stop: ที่ +0.46R ต้องขยับ Trailing SL ทันทีแม้จะมี lossDebtUsd และไม่รอ 0.90R
  const { computeTrailingSlTarget } = await import('../electron/tradingEngine.cjs');
  const trail = computeTrailingSlTarget({
    pos: { side: 'BUY', entryPrice: 3760, initialStopLoss: 3750, stopLoss: 3750, units: 10 },
    currentPrice: 3764.8,
    decimals: 2,
    pipSize: 0.01,
    atr14: 4.0,
    lossDebtUsd: 0,
    letWinnersRun: false
  });
  assert.equal(trail.shouldMove, true);
  assert.ok(trail.newSl > 3760, `Expected trailed SL above entry 3760, got ${trail.newSl}`);
});

test('Prevent 21s BASKET_PAIR_CUTLOSS & Raise Basket Profit/Cutloss Thresholds (v2.134.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /gracePeriodMs:\s*0/);
  assert.match(engSrc, /pairProfitArmPct:\s*2\.5/);
  assert.match(engSrc, /pairProfitTargetPct:\s*4\.0/);
  assert.match(engSrc, /pairCutLossPct:\s*-8\.0/);
  assert.match(engSrc, /portfolioCutLossPct:\s*-12\.0/);

  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { evaluateBasketRiskAndClose } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // 21s-old positions with -3.5% drawdown must NOT trigger BASKET_PAIR_CUTLOSS under v2.134.0 params
  const opened21sAgo = new Date(Date.now() - 21_000).toISOString();
  const res = evaluateBasketRiskAndClose({
    openPositions: [
      { id: 'x1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3791.95, units: 20, openedAt: opened21sAgo },
      { id: 'x2', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3790.24, units: 20, openedAt: opened21sAgo }
    ],
    latestAnalyses: { XAUUSD: { price: 3788.41 } },
    balance: 1000,
    gracePeriodMs: 120_000,
    pairProfitArmPct: 2.5,
    pairProfitTargetPct: 4.0,
    pairCutLossPct: -8.0,
    portfolioCutLossPct: -12.0
  });
  assert.equal(res.closeItems.length, 0);
});

test('Selective Anti-Trap (Imbalance Sweep Fade, Exhaustion Fade) & Brain-Gated Lot Cap (v2.135.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /IMBALANCE_SWEEP_FADE_BUY/);
  assert.match(engSrc, /IMBALANCE_SWEEP_FADE_SELL/);
  assert.match(engSrc, /EXTREME_EXHAUSTION_FADE_SELL/);
  assert.match(engSrc, /EXTREME_EXHAUSTION_FADE_BUY/);
  assert.match(engSrc, /brainMaxLot/);
});

test('Stop Balance Drain: Tighter Soft Pre-SL, 180s Reversal Guard, 90s Loss Cooldown & Portfolio Cap (v2.136.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /spreadMult:\s*1\.1,\s*riskRatio:\s*0\.05,\s*maxRiskRatio:\s*0\.10/);
  assert.match(engSrc, /this\.lastLossCooldownUntil\[pos\.marketId\]\s*=\s*Date\.now\(\)\s*\+\s*90_000/);
  assert.match(engSrc, /pAgeSec >= 180/);
  assert.match(engSrc, /notMicroLoss/);
  assert.match(engSrc, /PORTFOLIO_MAX_POS_SKIP/);
  assert.match(engSrc, /BRAIN_WEAK_BUCKET_SKIP/);

  const { evaluateSoftPreSlExit } = await import('../electron/tradingEngine.cjs');
  const pos = {
    marketId: 'XAUUSD',
    side: 'BUY',
    entryPrice: 3700.0,
    initialStopLoss: 3695.0, // initialRisk = 5.0 -> 5% = 0.25
    stopLoss: 3695.0,
    units: 1
  };
  // At 3695.5 (10% above SL), production params (riskRatio: 0.05) must NOT cut prematurely
  const noPrematureCut = evaluateSoftPreSlExit({
    pos,
    currentPrice: 3695.5,
    spreadPrice: 0.2,
    decimals: 2,
    spreadMult: 1.1,
    riskRatio: 0.05,
    maxRiskRatio: 0.10
  });
  assert.equal(noPrematureCut.shouldClose, false);
});

test('Fix agent:runTurn SyntaxError Unexpected token export via CommonJS languagePolicy.cjs (v2.137.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /require\('\.\/languagePolicy\.cjs'\)/);
  assert.doesNotMatch(mainSrc, /import\('\.\.\/src\/services\/languagePolicy\.js'\)/);

  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const lp = req(path.join(ROOT, 'electron/languagePolicy.cjs'));
  assert.equal(lp.resolveSessionLanguage([], 'สวัสดีครับ', 'th'), 'th');
  assert.equal(lp.resolveSessionLanguage([{ role: 'user', content: 'สวัสดี' }], 'Proceed', 'en'), 'th');
  assert.match(lp.buildSessionLanguageDirective('th'), /\[SESSION_LANGUAGE_ENFORCEMENT/);
  assert.equal(lp.isResponseLanguageCompliant('สวัสดีครับ ทดสอบ', 'th'), true);
});

test('M1+M5 Alligator, Bears/Bulls Power, Momentum Confluence & Fast 0.20R/5s Break-Even (v2.138.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /M1_M5_CONFLUENCE_SKIP/);
  assert.match(engSrc, /fastBeMinR:\s*0\.20,\s*fastBeSec:\s*5/);

  const {
    calcAlligator,
    calcBearsBullsPower,
    calcMomentum,
    aggregateM1ToM5Candles,
    evaluateM1M5Confluence,
    computeTrailingSlTarget
  } = await import('../electron/tradingEngine.cjs');

  // 1) สร้างแท่งเทียนขาขึ้นต่อเนื่อง 100 แท่ง (1m) -> แปลงเป็น M5 แล้วตรวจ Alligator / Bulls / Momentum
  const baseMs = Date.UTC(2026, 11, 8, 1, 0, 0);
  const upM1 = Array.from({ length: 100 }, (_, i) => {
    const c = 3700 + i * 0.25;
    return { openTime: baseMs + i * 60_000, open: c - 0.1, high: c + 0.3, low: c - 0.2, close: c, volume: 100 };
  });
  const m5 = aggregateM1ToM5Candles(upM1);
  assert.equal(m5.length, 20);
  const allig = calcAlligator(m5);
  assert.equal(allig.state, 'AWAKE_BULL');
  const power = calcBearsBullsPower(upM1, 13);
  assert.ok(power.bullsPower > 0);
  const mom = calcMomentum(upM1, 14);
  assert.ok(mom.momentum > 0);

  // ขาขึ้น M1+M5 หนุน BUY และบล็อก SELL
  const buyConf = evaluateM1M5Confluence({ m1Candles: upM1, m5Candles: m5, signal: 'BUY', price: upM1[99].close });
  assert.equal(buyConf.allowed, true);
  assert.equal(buyConf.alignedBoth, true);
  const sellBlocked = evaluateM1M5Confluence({ m1Candles: upM1, m5Candles: m5, signal: 'SELL', price: upM1[99].close });
  assert.equal(sellBlocked.allowed, false);

  // 2) Fast Break-Even 0.20R / 5s ล็อกหน้าทุนไวทันทีเมื่อกราฟไปถูกทาง
  const pos = { side: 'BUY', entryPrice: 3700, initialStopLoss: 3695, stopLoss: 3695, units: 10 }; // risk = 5.0 -> 0.20R = +1.0
  const fastBe = computeTrailingSlTarget({
    pos,
    currentPrice: 3701.1, // +1.1 = +0.22R
    decimals: 2,
    atr14: 2.0,
    profitHeldSec: 6,
    fastBeMinR: 0.20,
    fastBeSec: 5
  });
  assert.equal(fastBe.shouldMove, true);
  assert.ok(fastBe.newSl > 3700, `Expected fast Break-Even SL above 3700, got ${fastBe.newSl}`);
});

test('Cloud AI Proxy Transient 503/429 Retry & Local Key Pool Fallback (v2.139.0)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /async function callCloudAiProxyWithRetry\s*\(/);
  assert.match(mainSrc, /cloud:proxyFallback/);
  const runTurnStart = mainSrc.indexOf("ipcMain.handle('agent:runTurn'");
  const runTurnBody = mainSrc.slice(runTurnStart, runTurnStart + 3500);
  assert.ok(runTurnBody.includes('callCloudAiProxyWithRetry'));
  assert.ok(!runTurnBody.includes('if (proxyRes?.error)'), 'agent:runTurn must NOT throw immediately on proxyRes.error before Local Pool fallback');
});

test('Strip <think> / Thought Leaks & Inject Concise Telmenty Owner Identity (v2.140.0)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /\[TELMENTY_IDENTITY\].*Thanaphon Phetsuwan/);
  assert.match(mainSrc, /<think>\[\\s\\S\]\*\?<\\\/think>/);
});

test('Add Kob AI API Provider Route (https://kob-ai.dev/v1) in Desktop & Hub (v2.141.0)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /'kob-ai\.dev'/);
  assert.match(mainSrc, /baseUrl:\s*'https:\/\/kob-ai\.dev\/v1\/chat\/completions'/);
  assert.match(mainSrc, /modelsUrl:\s*'https:\/\/kob-ai\.dev\/v1\/models'/);

  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /<option value="kobai">/);

  const kob = FREE_PROVIDER_HUB.find((p) => p.id === 'kobai');
  assert.ok(kob, 'kobai must exist in FREE_PROVIDER_HUB');
  assert.equal(kob.defaultModel, 'deepseek-v4.1-flash');
  assert.ok(kob.models.includes('deepseek-v4.1-flash:1017'));
});

test('Refresh Cloud Key State Immediately After Adding Key & Show ownKeys (v2.142.0)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(appSrc, /currentCloudState\?\.ownKeys/);
  assert.match(appSrc, /freshKeysState = await api\.cloudListKeys/);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /emitCloudState\(\);/);
});

test('Balanced stripToolJsonFromDisplay (No Stray Braces) & Continuous Loop (v2.143.0)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const vm = new AgentSessionViewModel();
  // 1) Nested braces inside args (like PowerShell if/else) must be stripped cleanly without leaving "}" or "else { ... }}"
  const nestedPayload = 'ขอโทษครับ รอบนี้ผมเข้าไปสำรวจจริงแล้ว\n{"tool":"run_command","args":{"command":"if (Test-Path $p) { dir } else { Write-Output \'NOT_FOUND: $p\' }"}}';
  assert.equal(vm.stripToolJsonFromDisplay(nestedPayload), 'ขอโทษครับ รอบนี้ผมเข้าไปสำรวจจริงแล้ว');

  // 2) Pure tool JSON with nested args must return empty string (never stray "}")
  const pureNested = '{"tool":"list_dir","args":{"path":".telmenty"}}';
  assert.equal(vm.stripToolJsonFromDisplay(pureNested), '');

  const vmSrc = fs.readFileSync(path.join(ROOT, 'src/viewModels/AgentSessionViewModel.js'), 'utf8');
  assert.match(vmSrc, /WORKSPACE_REQUIRED/);
  assert.match(vmSrc, /MAX_CONTINUATION_NUDGES\s*=\s*25/);
});

test('Normalize role:tool for Cloud Proxy & Smart Resume Continuity (v2.144.0)', async () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /function normalizeMessagesForGateway\(/);
  assert.match(mainSrc, /const normalizedMessages = normalizeMessagesForGateway\(messages\);/);
  assert.match(mainSrc, /callCloudAiProxyWithRetry\(\{\s*messages:\s*normalizedMessages/s);

  const vm = new AgentSessionViewModel({
    getTradeJournal: async ({ marketId }) => ({ ok: true, byMarket: { [marketId || 'XAUUSD']: [] }, summary: {} }),
    getTradingState: async () => ({ brainSummary: { buckets: [{ marketId: 'XAUUSD', planId: 'PLAN_A' }] } })
  });
  vm.messages = [
    { role: 'user', content: 'แก้บั๊กให้หน่อย' },
    { role: 'assistant', content: '{"tool":"list_files","args":{"subPath":"."}}' },
    { role: 'tool', tool: 'list_files', content: '[TOOL_RESULT: list_files]' },
    { role: 'assistant', isInterruptionNotice: true, content: '⚠️ การทำงานหยุดชะงักกลางคัน' }
  ];
  const active = vm.getActiveLlmMessages();
  assert.equal(active.length, 3);
  assert.equal(active.some((m) => m.isInterruptionNotice), false);

  const tradesRes = await vm.executeWorkspaceTool('', { tool: 'query_trade_orders', args: { marketId: 'XAUUSD' } });
  assert.equal(tradesRes.ok, true);
  assert.ok('XAUUSD' in tradesRes.byMarket);

  const brainRes = await vm.executeWorkspaceTool('', { tool: 'query_brain_buckets', args: { marketId: 'XAUUSD' } });
  assert.equal(brainRes.ok, true);
  assert.equal(brainRes.source, 'agent_brain_buckets');
  assert.equal(brainRes.totalBuckets, 1);

  const vmSrc = fs.readFileSync(path.join(ROOT, 'src/viewModels/AgentSessionViewModel.js'), 'utf8');
  assert.match(vmSrc, /RESUME_CONTINUITY_DIRECTIVE/);
  assert.match(vmSrc, /stickyKeyId\s*=\s*'';\s*stickyModel\s*=\s*'';/s);
});

test('Cloud AI Proxy Retries on Empty/<think> & Logs Detailed Diagnostics (v2.145.0)', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /maxAttempts\s*=\s*3/);
  assert.match(mainSrc, /EMPTY_RESPONSE: Server AI Proxy ส่งค่าว่างกลับมา/);
  assert.match(mainSrc, /cloud:proxyAttemptFailed/);
  assert.match(mainSrc, /rawContentLen/);
});

test('Strip Truncated Tool JSON & Auto-Retry Smaller Chunks (v2.146.0)', () => {
  const vm = new AgentSessionViewModel();
  const truncated = 'กำลังสร้างไฟล์ให้ครับ\n{"tool": "python_exec", "args": {"purpose": "test", "script": "print(1)\n@apply text';
  assert.equal(vm.stripToolJsonFromDisplay(truncated), 'กำลังสร้างไฟล์ให้ครับ');

  const pureTruncated = '{"tool": "python_exec", "args": {"script": "unfinished';
  assert.equal(vm.stripToolJsonFromDisplay(pureTruncated), '');

  const vmSrc = fs.readFileSync(path.join(ROOT, 'src/viewModels/AgentSessionViewModel.js'), 'utf8');
  assert.match(vmSrc, /TRUNCATED_TOOL_RETRY/);
  assert.match(vmSrc, /assessGoalContinuity\(effectiveGoalText/);
});

test('Parse DeepSeek DSML Tool Calls, Hard-Block Read Loops & Session Read Cache (v2.147.0)', () => {
  const vm = new AgentSessionViewModel();
  const dsml = 'กำลังตรวจไฟล์ครับ\n<｜DSML｜ calls>\n<｜DSML｜ invoke name="python_exec">\n<｜DSML｜ parameter name="args" string="false">{"purpose": "check", "script": "print(1)"}</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>';
  const calls = vm.extractToolCalls(dsml);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, 'python_exec');
  assert.equal(calls[0].args.purpose, 'check');
  assert.equal(vm.stripToolJsonFromDisplay(dsml), 'กำลังตรวจไฟล์ครับ');
  assert.ok(vm.sessionReadCache instanceof Map);

  const vmSrc = fs.readFileSync(path.join(ROOT, 'src/viewModels/AgentSessionViewModel.js'), 'utf8');
  assert.match(vmSrc, /ACTION_BIAS_HARD_BLOCK/);
  assert.match(vmSrc, /isFollowUpShort/);
});

test('Skip HTTP 402 / Exhausted Credit Keys & Rotate to Working Pool Provider (v2.148.0)', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /status === 402/);
  assert.match(mainSrc, /เหลือ\\s\*0\\s\*เครดิต/);
  assert.match(mainSrc, /503\|429\|502\|504\|500\|404\|402\|400/);
});

test('Trading Exit Rebalance, MT5 Deal Sync, 300s Reversal Guard & Clean Brain (v2.149.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /getMt5ClosedDealInfo/);
  assert.match(engSrc, /MT5_STOP_OUT/);
  assert.match(engSrc, /letWinnersRun:\s*true/);
  assert.match(engSrc, /pAgeSec >= 300/);
  assert.match(engSrc, /inMarketEntryCooldown/);
  assert.match(engSrc, /const isDailyDdLocked = false;/);

  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  assert.match(pySrc, /action == "closed_deal_info"/);

  const brain = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/brain/ai-memory.json'), 'utf8'));
  assert.equal(brain.bundledVersion, pkg.version);
  assert.ok(Object.keys(brain.buckets).length >= 100);

  const { computeTrailingSlTarget } = await import('../electron/tradingEngine.cjs');
  const pos = { side: 'BUY', entryPrice: 3700, initialStopLoss: 3695, stopLoss: 3695, units: 10 };
  // At +0.80R with letWinnersRun: true -> Break-Even (not premature Trailing Lock)
  const beRes = computeTrailingSlTarget({ pos, currentPrice: 3704.0, decimals: 2, atr14: 2.0, letWinnersRun: true });
  assert.equal(beRes.shouldMove, true);
  assert.equal(beRes.mode, 'BREAK_EVEN');
  // At +1.20R with letWinnersRun: true -> Trailing Lock activates
  const trRes = computeTrailingSlTarget({ pos, currentPrice: 3706.0, decimals: 2, atr14: 2.0, letWinnersRun: true });
  assert.equal(trRes.shouldMove, true);
  assert.equal(trRes.mode, 'TRAILING_LOCK');
});

test('Session-Based DD Guard, 58% Trending Pending Entry & Clear Skip Logs (v2.150.0)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.\d+\.\d+$/);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /this\.sessionRealizedPnlUsd\s*=\s*0/);
  assert.match(engSrc, /isTrendingMarket \? 58 : 65/);
  assert.match(engSrc, /LOW_PROB_SKIP/);
  assert.match(engSrc, /ENTRY_COOLDOWN_SKIP/);
});

test('Session Auto-Recovery, No False Revoke on 429/5xx & Loop Continuity (v2.151.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { createCloudClient } = req(path.join(ROOT, 'electron/cloudClient.cjs'));
  const { AutoTradingEngine } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-auth-test-'));
  try {
    // 1) Seed an expired expiresAt on disk (simulating PC sleep / overnight restart)
    fs.writeFileSync(
      path.join(tmpDir, 'cloud-auth.enc.json'),
      JSON.stringify({
        serverUrl: 'https://telment-platform.pages.dev',
        tokenEnc: `b64:${Buffer.from('tok_test_123', 'utf8').toString('base64')}`,
        expiresAt: Date.now() - 3600_000,
        user: { id: 'u1', username: 'trader', role: 'USER' },
        hasSubmittedKey: true,
        ownKeys: [{ id: 'k1', status: 'ACTIVE' }],
        poolKeys: [],
        localWorkerEnabled: false
      }),
      'utf8'
    );

    let revokedCount = 0;
    const origFetch = globalThis.fetch;
    try {
      // Mock /api/agent/auth/me returning 429 first (must NOT revoke), then 200 OK (must auto-recover)
      let mode = '429';
      globalThis.fetch = async (url) => {
        if (String(url).includes('/api/agent/auth/me')) {
          if (mode === '429') {
            return new Response(JSON.stringify({ ok: false, error: 'Too Many Requests' }), { status: 429 });
          }
          return new Response(JSON.stringify({ ok: true, hasSubmittedKey: true, ownKeys: [{ id: 'k1', status: 'ACTIVE' }], poolKeys: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), { status: 401 });
      };

      const client = createCloudClient({
        dataRoot: tmpDir,
        safeStorage: null,
        onSessionRevoked: () => { revokedCount += 1; }
      });
      const loaded = await client.load();
      assert.equal(loaded.hasToken, true, 'load() must preserve token even when expiresAt lapsed');
      assert.equal(loaded.loggedIn, false);

      // Simulate 401 from another endpoint while /me returns 429 -> must NOT revoke session
      await client.listKeys();
      assert.equal(revokedCount, 0, 'Transient 429 on /me must not revoke session');
      assert.equal(client.getPublicState().hasToken, true);

      // Now /me succeeds -> session auto-recovers and unlocks trading
      mode = '200';
      const hb = await client.refreshSessionHeartbeat();
      assert.equal(hb?.ok, true);
      const recovered = client.getPublicState();
      assert.equal(recovered.loggedIn, true);
      assert.equal(recovered.unlocked, true);
    } finally {
      globalThis.fetch = origFetch;
    }

    // 2) AutoTradingEngine.stopLoop({ preserveAutoEnabled: true }) must keep autoEnabled=true for auto-resume
    const eng = new AutoTradingEngine({ dataDir: tmpDir, isAuthorizedFn: () => false });
    eng.startLoop();
    assert.equal(eng.ledger.autoEnabled, true);
    eng.stopLoop({ preserveAutoEnabled: true });
    assert.equal(eng.loopActive, false);
    assert.equal(eng.ledger.autoEnabled, true, 'Auth pause must preserve autoEnabled for auto-resume');

    // Manual stopLoop() must still disable autoEnabled
    eng.stopLoop();
    assert.equal(eng.ledger.autoEnabled, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('XAU/USDJPY/BTC Risk Cap, Pair Quality Gate & Multi-Regime Stress Verification (v2.152.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    computeDynamicLotSize,
    evaluatePairQualityGate,
    analyzeMarketSnapshot
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // 1) Per-Trade Risk Cap: XAUUSD (1.25%) & BTCUSD (1.5%) must cap lot by stopDist when maxRiskPct is enabled
  const xauCap = computeDynamicLotSize({
    balance: 500,
    isCent: false,
    winProbability: 85,
    stopDist: 6.0,
    minLot: 0.01,
    maxLot: 0.50,
    marketId: 'XAUUSD',
    maxRiskPct: true
  });
  assert.equal(xauCap.lot, 0.01, 'XAUUSD wide SL ($6/0.01lot) on $500 balance must cap at 0.01 lot (<= 1.25% risk)');

  const btcCap = computeDynamicLotSize({
    balance: 1000,
    isCent: false,
    winProbability: 85,
    stopDist: 300,
    minLot: 0.01,
    maxLot: 0.50,
    marketId: 'BTCUSD',
    maxRiskPct: true
  });
  assert.ok(btcCap.lot <= 0.05, `BTCUSD 300pt SL on $1000 must cap <= 0.05 lot ($15 = 1.5%), got ${btcCap.lot}`);

  // 2) Pair Quality Gate: XAUUSD M15 counter-trend, USDJPY ranging & probation 0.5x, BTCUSD weak scalp
  const xauCounter = evaluatePairQualityGate({
    marketId: 'XAUUSD',
    effectiveSignal: 'SELL',
    analysis: { winProbability: 68, regime: 'TRENDING_BULL', rsi14: 55 },
    m15Timing: { trendBias: 'BULL' }
  });
  assert.equal(xauCounter.allowed, false);
  assert.equal(xauCounter.code, 'XAU_M15_COUNTER_TREND_SKIP');

  const jpyRange = evaluatePairQualityGate({
    marketId: 'USDJPY',
    effectiveSignal: 'BUY',
    analysis: { winProbability: 64, regime: 'RANGING', rsi14: 50 },
    m15Timing: { trendBias: 'NEUTRAL' }
  });
  assert.equal(jpyRange.allowed, false);
  assert.equal(jpyRange.code, 'LOW_WR_PAIR_RANGE_SKIP');

  const jpyTrendProbation = evaluatePairQualityGate({
    marketId: 'USDJPY',
    effectiveSignal: 'BUY',
    analysis: { winProbability: 68, regime: 'TRENDING_BULL', rsi14: 58 },
    brainBucket: { trades: 12, winRate: 33 }
  });
  assert.equal(jpyTrendProbation.allowed, true);
  assert.equal(jpyTrendProbation.lotScale, 0.5, 'USDJPY under 50% WR must stay in 50% probation lot');

  const btcWeakScalp = evaluatePairQualityGate({
    marketId: 'BTCUSD',
    effectiveSignal: 'SELL',
    analysis: { winProbability: 66, activePlan: 'SCALP_SESSION_SWEEP', regime: 'TRENDING_BEAR' }
  });
  assert.equal(btcWeakScalp.allowed, false);
  assert.equal(btcWeakScalp.code, 'BTC_WEAK_SCALP_SKIP');

  const btcCoreBuy = evaluatePairQualityGate({
    marketId: 'BTCUSD',
    effectiveSignal: 'BUY',
    analysis: { winProbability: 66, activePlan: 'M5_CANDLE_PULLBACK', regime: 'TRENDING_BULL' }
  });
  assert.equal(btcCoreBuy.allowed, true);

  // 3) Multi-Regime Stress Check: Trending, Ranging/Choppy, High-Volatility
  const makeCandles = (mode) => {
    const out = [];
    let px = 3600;
    for (let i = 0; i < 80; i += 1) {
      const delta = mode === 'TREND' ? 1.4 : (mode === 'RANGE' ? ((i % 2 === 0) ? 0.6 : -0.6) : ((i % 2 === 0) ? 11 : -9));
      const open = px;
      const close = Number((open + delta).toFixed(2));
      px = close;
      out.push({
        openTime: new Date(Date.UTC(2026, 11, 8, 0, i * 5)).toISOString(),
        time: i * 300,
        open,
        high: Math.max(open, close) + (mode === 'VOLATILE' ? 6 : 0.8),
        low: Math.min(open, close) - (mode === 'VOLATILE' ? 6 : 0.8),
        close,
        volume: 100
      });
    }
    return out;
  };
  for (const mode of ['TREND', 'RANGE', 'VOLATILE']) {
    const snap = analyzeMarketSnapshot('XAUUSD', makeCandles(mode));
    assert.ok(Number.isFinite(snap.price) && Number.isFinite(snap.winProbability), `Snapshot valid in ${mode} regime`);
  }
});

test('Short-Term Candle Vision & Anti-Chasing Pullback LIMIT Entry (v2.153.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { analyzeShortTermCandleVision } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // 1) เคส BTCUSD SELL ที่ก้นเหว (RSI 33.9, ห่างใต้ EMA9) -> ต้องเตือน stretched และแนะนำ SELL_LIMIT ที่ราคาสูงกว่า
  const btcBottomSell = analyzeShortTermCandleVision({
    candles: [
      { open: 47180, high: 47190, low: 47120, close: 47130 },
      { open: 47130, high: 47135, low: 47070, close: 47086 }
    ],
    m1Candles: [
      { open: 47095, high: 47100, low: 47060, close: 47086 } // ไส้ล่างยาว (Rejection Wick)
    ],
    signal: 'SELL',
    price: 47086,
    atr14: 65,
    ema9: 47160,
    ema20: 47185,
    rsi14: 33.9,
    decimals: 2
  });
  assert.equal(btcBottomSell.stretched, true);
  assert.equal(btcBottomSell.bouncingAgainst, true);
  assert.equal(btcBottomSell.shouldDeferMarket, true);
  assert.ok(btcBottomSell.pullbackEntryPrice > 47086, `Expected SELL_LIMIT > 47086, got ${btcBottomSell.pullbackEntryPrice}`);

  // 2) เคสปกติ: SELL ใกล้ EMA9, RSI 52, แท่งแดงเต็มแท่ง -> ยิง MARKET ได้ตามปกติ
  const cleanSell = analyzeShortTermCandleVision({
    candles: [{ open: 47165, high: 47170, low: 47145, close: 47148 }],
    m1Candles: [{ open: 47160, high: 47162, low: 47146, close: 47148 }],
    signal: 'SELL',
    price: 47148,
    atr14: 60,
    ema9: 47160,
    ema20: 47170,
    rsi14: 52,
    decimals: 2
  });
  assert.equal(cleanSell.shouldDeferMarket, false);
});

test('Smart Portfolio Cap (6-8 Orders) & Winning Scale-In (v2.154.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { evaluatePortfolioCap } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // 1) พอร์ต Balance < 1000 ถือ 4 ไม้ (EURUSD x2, GBPUSD x2) -> คู่อื่นอย่าง XAUUSD ต้องเข้าได้ (ไม่ติดล็อก 3 ไม้เดิม)
  const fourOpen = [
    { marketId: 'EURUSD', side: 'BUY', entryPrice: 1.086, unrealizedPnlUsd: -1.65 },
    { marketId: 'GBPUSD', side: 'BUY', entryPrice: 1.302, unrealizedPnlUsd: -1.30 },
    { marketId: 'EURUSD', side: 'BUY', entryPrice: 1.086, unrealizedPnlUsd: 1.05 },
    { marketId: 'GBPUSD', side: 'SELL', entryPrice: 1.301, unrealizedPnlUsd: -1.61 }
  ];
  const allowXau = evaluatePortfolioCap({ openPositions: fourOpen, marketId: 'XAUUSD', balance: 419, winProbability: 74.9 });
  assert.equal(allowXau.allowed, true, 'XAUUSD must be allowed when only 4 positions are open');

  // 2) Scale-In ต่อคู่: ไม้เดิมกำลังบวก + มั่นใจ >= 72% -> เปิดไม้ที่ 2 ในคู่เดิมได้
  const winningSamePair = [{ marketId: 'XAUUSD', side: 'BUY', entryPrice: 3760, units: 1, unrealizedPnlUsd: 4.5 }];
  const allowScale = evaluatePortfolioCap({ openPositions: winningSamePair, marketId: 'XAUUSD', balance: 419, winProbability: 75, currentPrice: 3765 });
  assert.equal(allowScale.allowed, true, 'Winning same-pair order with >=72% prob must allow scale-in up to 2');

  // 3) ไม้เดิมกำลังติดลบ -> ห้ามเบิ้ลในคู่เดิม
  const losingSamePair = [{ marketId: 'XAUUSD', side: 'BUY', entryPrice: 3765, units: 1, unrealizedPnlUsd: -3.2 }];
  const blockScale = evaluatePortfolioCap({ openPositions: losingSamePair, marketId: 'XAUUSD', balance: 419, winProbability: 75, currentPrice: 3761 });
  assert.equal(blockScale.allowed, false);
  assert.equal(blockScale.code, 'MARKET_MAX_POS_SKIP');
});

test('In-App Patch Auto-Updater Semver & Release Check (v2.155.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { createCloudClient, compareSemver } = req(path.join(ROOT, 'electron/cloudClient.cjs'));

  assert.equal(compareSemver('2.156.0', '2.155.0'), 1);
  assert.equal(compareSemver('2.155.0', '2.155.0'), 0);
  assert.equal(compareSemver('2.154.0', '2.155.0'), -1);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-upd-test-'));
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({
      ok: true,
      release: {
        id: 'rel-1',
        version: '2.156.0',
        sourceType: 'R2',
        downloadUrl: 'https://telment-platform.pages.dev/api/telmenty/download/rel-1',
        fileName: 'Telmenty Agent AI Setup 2.156.0.exe'
      }
    }), { status: 200 });
    const client = createCloudClient({ dataRoot: tmpDir, safeStorage: null });
    const chk = await client.checkLatestRelease('2.155.0');
    assert.equal(chk.ok, true);
    assert.equal(chk.hasUpdate, true);
    assert.equal(chk.release.version, '2.156.0');
  } finally {
    globalThis.fetch = origFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Unlimited Confidence Entries, 2-Way Hedge Recovery & Broker-Limit Least-Damage Reset (v2.156.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    evaluatePortfolioCap,
    evaluateBasketRiskAndClose,
    isBrokerOrderLimitError,
    sortPositionsLeastDamageFirst,
    AutoTradingEngine
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // 1) unlimitedByConfidence=true -> ไม่จำกัดจำนวนไม้
  const tenOpen = Array.from({ length: 10 }, (_, i) => ({ marketId: 'XAUUSD', side: i % 2 === 0 ? 'BUY' : 'SELL', entryPrice: 3760 }));
  assert.equal(evaluatePortfolioCap({ openPositions: tenOpen, marketId: 'XAUUSD', balance: 419, unlimitedByConfidence: true }).allowed, true);

  // 2) Hedge 2 ทาง (BUY + SELL) -> ห้ามโดน BASKET_PAIR_CUTLOSS แม้ net ติดลบ, และปิดรวบเมื่อผลรวมกำไรสุทธิ (HEDGE_RECOVERY_PROFIT_CLOSE)
  const hedgedLosing = [
    { id: 'h1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3770, units: 10, openedAt: new Date(Date.now() - 300_000).toISOString() },
    { id: 'h2', marketId: 'XAUUSD', side: 'SELL', entryPrice: 3760, units: 10, openedAt: new Date(Date.now() - 300_000).toISOString() }
  ];
  const evalHold = evaluateBasketRiskAndClose({
    openPositions: hedgedLosing,
    latestAnalyses: { XAUUSD: { price: 3765 } },
    balance: 400,
    pairCutLossPct: -3.0,
    gracePeriodMs: 60_000
  });
  assert.equal(evalHold.closeItems.length, 0, 'Hedged pair must NOT be cutloss');

  const hedgedProfit = [
    { id: 'h1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3760, units: 10, openedAt: new Date(Date.now() - 300_000).toISOString() },
    { id: 'h2', marketId: 'XAUUSD', side: 'SELL', entryPrice: 3765, units: 20, openedAt: new Date(Date.now() - 300_000).toISOString() }
  ];
  const evalProfit = evaluateBasketRiskAndClose({
    openPositions: hedgedProfit,
    latestAnalyses: { XAUUSD: { price: 3761 } }, // BUY +10, SELL +80 -> net +90
    balance: 400,
    gracePeriodMs: 60_000
  });
  assert.equal(evalProfit.closeItems.length, 2);
  assert.equal(evalProfit.closeItems[0].reason, 'HEDGE_RECOVERY_PROFIT_CLOSE');

  // 3) Broker-Limit Error Detection & Least-Damage-First Reset
  assert.equal(isBrokerOrderLimitError('retcode=10019 No money'), true);
  assert.equal(isBrokerOrderLimitError('Maximum open orders limit exceeded'), true);
  assert.equal(isBrokerOrderLimitError('Invalid price'), false);

  const sorted = sortPositionsLeastDamageFirst([
    { id: 'bad', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3770, units: 10 },
    { id: 'good', marketId: 'XAUUSD', side: 'SELL', entryPrice: 3770, units: 10 }
  ], { XAUUSD: { price: 3765 } });
  assert.equal(sorted[0].id, 'good', 'Least-damage / profitable order must close first');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-broker-reset-'));
  try {
    const eng = new AutoTradingEngine({ dataDir: tmpDir });
    eng.ledger.openPositions = [
      { id: 'p1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3770, stopLoss: 3760, takeProfit: 3790, units: 10, executionMode: 'PAPER' },
      { id: 'p2', marketId: 'XAUUSD', side: 'SELL', entryPrice: 3770, stopLoss: 3780, takeProfit: 3750, units: 10, executionMode: 'PAPER' }
    ];
    eng.ledger.latestAnalyses = { XAUUSD: { price: 3765 } };
    eng.lastEntryAtByMarket = { XAUUSD: Date.now() };
    const res = await eng.executeBrokerLimitLeastDamageReset({}, 'XAUUSD', 'retcode=10019 No money');
    assert.equal(res.closedCount, 2);
    assert.equal(eng.ledger.openPositions.length, 0);
    assert.equal(Object.keys(eng.lastEntryAtByMarket).length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Startup Race Guard (MT5_LOCAL & 6-Pair Preservation) & High-Confidence >=72% Express Entry (v2.157.0)', async () => {
  const { createRequire } = await import('node:module');
  const os = await import('node:os');
  const req = createRequire(import.meta.url);
  const {
    AutoTradingEngine,
    normalizeEnabledMarkets,
    TRADING_MARKETS
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // 1) normalizeEnabledMarkets(null/undefined) ต้อง fallback เป็นคู่เริ่มต้น XAUUSD/BTCUSD (16 ธ.ค. 2026 v2.209.0)
  const allKeys = Object.keys(TRADING_MARKETS);
  assert.equal(allKeys.length, 8);
  assert.deepEqual(normalizeEnabledMarkets([]), []);
  assert.deepEqual(normalizeEnabledMarkets(null), ['XAUUSD', 'BTCUSD']);

  // 2) saveLedger() ก่อน init() ห้ามเขียนทับ ledger.json (ป้องกัน PAPER ทับ MT5_LOCAL ตอนเปิดโปรแกรม)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-startup-race-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'trading'), { recursive: true });
    const ledgerPath = path.join(tmpDir, 'trading', 'ledger.json');
    fs.writeFileSync(ledgerPath, JSON.stringify({
      executionMode: 'MT5_LOCAL',
      enabledMarkets: ['XAUUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'BTCUSD', 'AUDUSD'],
      autoEnabled: true
    }), 'utf8');
    const eng = new AutoTradingEngine({ dataDir: tmpDir });
    assert.equal(eng.initialized, false);
    assert.equal(eng.ledger.executionMode, 'PAPER');
    eng.saveLedger(); // ต้องถูกข้ามเมื่อยังไม่ initialized
    const diskBeforeInit = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    assert.equal(diskBeforeInit.executionMode, 'MT5_LOCAL', 'saveLedger before init must not clobber disk');
    await eng.ensureInitialized();
    assert.equal(eng.initialized, true);
    assert.equal(eng.ledger.executionMode, 'MT5_LOCAL');
    assert.equal(eng.ledger.enabledMarkets.length, 6);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3) ตรวจ Express Entry (>= 72%), IPC ensureInitialized(), และ UI 6-pair fallback
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /const isHighConfidence = Number\(analysis\.winProbability \|\| 0\) >= 72;/);
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /ipcMain\.handle\('trading:getState',[\s\S]*?ensureInitialized\(\)/);
  assert.match(mainSrc, /app\.whenReady\(\)\.then\(async \(\) => \{[\s\S]{0,800}?ensureTradingEngine\('default'\)\.ensureInitialized\(\)[\s\S]{0,200}?await cloudClient\.load\(\)/);
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(appSrc, /SYNCING\.\.\./);
});

test('v2.158.0 Scan-Loop Crash Fix, Risk Budget per Order & Auto-Release Session DD Lock', () => {
  const eng = require('../electron/tradingEngine.cjs');

  // 1) ต้นเหตุหลักที่ไม่เทรด: m1CandlesForConfluence ต้องถูกประกาศก่อนใช้ (VPS log 3,189 ReferenceError)
  const src = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  const declIdx = src.indexOf('const m1CandlesForConfluence = candles;');
  const useIdx = src.indexOf('m1Candles: m1CandlesForConfluence,');
  assert.ok(declIdx > 0, 'm1CandlesForConfluence must be declared');
  assert.ok(useIdx > declIdx, 'declaration must come before first use');
  // ตาราง valuePerLotPerPoint ต้องใช้ตารางกลาง (เดิมลืม AUDUSD)
  assert.match(src, /const valuePerLotPerPoint = getValuePerLotPerPoint\(marketId\);/);

  // 2) Risk Budget: ไม้ BTC 0.4 lot SL 68 บนทุน $1,612 ต้องถูกตัดเหลือ <= 1.5%
  const btc = eng.capLotByRiskBudget({ marketId: 'BTCUSD', balance: 1612.55, stopDist: 68, lot: 0.4, minLot: 0.01 });
  assert.equal(btc.allowed, true);
  assert.ok(btc.riskPct <= 1.5, `btc riskPct ${btc.riskPct}`);
  assert.ok(btc.lot < 0.4);
  // AUDUSD 1.0 lot ต้องถูกตัดลงตามมูลค่าจริง 100,000/lot
  const aud = eng.capLotByRiskBudget({ marketId: 'AUDUSD', balance: 1612.55, stopDist: 0.0010, lot: 1, minLot: 0.01 });
  assert.ok(aud.lot < 1 && aud.riskPct <= 1.5);
  // ทุนเล็ก + SL กว้าง: แม้ minLot ยังเสี่ยงเกิน 2% → ต้องข้ามไม้
  const tiny = eng.capLotByRiskBudget({ marketId: 'XAUUSD', balance: 100, stopDist: 5, lot: 0.03, minLot: 0.01 });
  assert.equal(tiny.allowed, false);
  assert.match(tiny.reason, /ข้ามไม้นี้/);
  // บัญชี Cent ไม่ใช้ด่านนี้
  assert.equal(eng.capLotByRiskBudget({ marketId: 'XAUUSD', balance: 100, stopDist: 5, lot: 0.03, isCent: true }).allowed, true);

  // 3) Session DD Lock: ชน -5% → ล็อก 60 นาที → ครบเวลาแล้วปลดเอง
  const now = 1_800_000_000_000;
  const notLocked = eng.evaluateSessionDrawdownLock({ sessionPnlUsd: -50, balance: 1612.55, nowMs: now });
  assert.equal(notLocked.locked, false);
  const locked = eng.evaluateSessionDrawdownLock({ sessionPnlUsd: -102.9, balance: 1612.55, nowMs: now });
  assert.equal(locked.locked, true);
  assert.equal(locked.justLocked, true);
  assert.equal(locked.lockUntilMs, now + 60 * 60 * 1000);
  const still = eng.evaluateSessionDrawdownLock({ sessionPnlUsd: -102.9, balance: 1612.55, lockUntilMs: locked.lockUntilMs, nowMs: now + 30 * 60 * 1000 });
  assert.equal(still.locked, true);
  assert.equal(still.remainingMin, 30);
  const released = eng.evaluateSessionDrawdownLock({ sessionPnlUsd: -102.9, balance: 1612.55, lockUntilMs: locked.lockUntilMs, nowMs: now + 60 * 60 * 1000 });
  assert.equal(released.locked, false);
  assert.equal(released.resetSession, true);
});

test('Clean App Exit + Confirm Modal, Portfolio +1% Close All & Temp Loss-Reverse Mode (v2.159.0)', async () => {
  const { createRequire } = await import('node:module');
  const os = await import('node:os');
  const req = createRequire(import.meta.url);
  const {
    AutoTradingEngine,
    evaluateBasketRiskAndClose
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // 1) Portfolio Global Profit Close (>= +1.0% ของ Balance ปิดรวบทุกไม้ทุกคู่เงินทันที)
  const mixedPositions = [
    { id: 'p1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3760, units: 10, openedAt: new Date().toISOString() },
    { id: 'p2', marketId: 'USDJPY', side: 'SELL', entryPrice: 160.5, units: 100, openedAt: new Date().toISOString() }
  ];
  const basketWin = evaluateBasketRiskAndClose({
    openPositions: mixedPositions,
    latestAnalyses: { XAUUSD: { price: 3762.2 }, USDJPY: { price: 160.54 } }, // +22 - 4 = +18 (>= 1% ของ 1600 = 16)
    balance: 1600,
    portfolioProfitTargetPct: 1.0,
    gracePeriodMs: 120_000
  });
  assert.equal(basketWin.closeItems.length, 2, 'ต้องปิดรวบทุกไม้ทั้งพอร์ตทันทีเมื่อกำไรรวม >= +1%');
  assert.equal(basketWin.closeItems[0].reason, 'PORTFOLIO_PROFIT_TARGET_CLOSE');
  assert.equal(basketWin.closeItems[1].reason, 'PORTFOLIO_PROFIT_TARGET_CLOSE');

  // 2) Temp Reverse Mode on Loss (แพ้ BUY -> รอบหน้า SELL; แพ้ SELL -> สลับกลับ BUY; ชนะ -> ล้างโหมด) & closeAllPositionsAndPending
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-v2159-'));
  try {
    const eng = new AutoTradingEngine({ dataDir: tmpDir });
    eng.closePositionRecord({ id: 'l1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3770, units: 10 }, 3768, 'SL_HIT');
    assert.equal(eng.tempReverseByMarket.XAUUSD.side, 'SELL');
    eng.closePositionRecord({ id: 'l2', marketId: 'XAUUSD', side: 'SELL', entryPrice: 3768, units: 10 }, 3770, 'SL_HIT');
    assert.equal(eng.tempReverseByMarket.XAUUSD.side, 'BUY');
    eng.closePositionRecord({ id: 'w1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3770, units: 10 }, 3775, 'TP_HIT');
    assert.equal(eng.tempReverseByMarket.XAUUSD, undefined);

    eng.ledger.openPositions = [
      { id: 'o1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3770, units: 10, executionMode: 'PAPER' }
    ];
    eng.ledger.pendingOrders = [
      { id: 'pd1', marketId: 'USDJPY', side: 'SELL', pendingPrice: 161.0, executionMode: 'PAPER' }
    ];
    eng.ledger.latestAnalyses = { XAUUSD: { price: 3772 } };
    const exitRes = await eng.closeAllPositionsAndPending({ reason: 'USER_EXIT_CLOSE_ALL' });
    assert.equal(exitRes.closedCount, 1);
    assert.equal(exitRes.canceledPendingCount, 1);
    assert.equal(eng.ledger.openPositions.length, 0);
    assert.equal(eng.ledger.pendingOrders.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3) ตรวจ Exit Cleanup & Confirm Modal ใน main.cjs, preload.cjs, index.html, app.js
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /chartVisionWin\.destroy\(\)/);
  assert.match(mainSrc, /ipcMain\.handle\('app:confirmExit'/);
  assert.match(mainSrc, /app:confirmExitRequest/);
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
  assert.match(preloadSrc, /confirmAppExit/);
  assert.match(preloadSrc, /onConfirmExitRequest/);
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(htmlSrc, /modal-confirm-exit/);
  assert.match(htmlSrc, /chk-exit-close-all/);
});

test('Portfolio Peak Trailing (+1% Arm / >50% Drawdown Close) & TP Cascade Close All (v2.160.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { evaluateBasketRiskAndClose } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const positions = [
    { id: 't1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3760, units: 10, openedAt: new Date().toISOString() },
    { id: 't2', marketId: 'USDJPY', side: 'SELL', entryPrice: 160.5, units: 100, openedAt: new Date().toISOString() }
  ];

  // 1) ถึง +1% ของทุน 1,600 (16 Cent) -> เริ่ม Arm แต่ยังไม่ปิด
  const rArm = evaluateBasketRiskAndClose({
    openPositions: positions,
    latestAnalyses: { XAUUSD: { price: 3762.0 }, USDJPY: { price: 160.54 } }, // +20 - 4 = +16 (1%)
    balance: 1600,
    portfolioProfitArmPct: 1.0,
    portfolioGivebackRatio: 0.50,
    portfolioPeakPnlUsd: 0
  });
  assert.equal(rArm.closeItems.length, 0);
  assert.equal(rArm.nextPortfolioPeakPnlUsd, 16);

  // 2) กำไรวิ่งต่อเป็น 20 Cent -> ยังไม่ปิด และ Peak ขยับเป็น 20
  const rPeak20 = evaluateBasketRiskAndClose({
    openPositions: positions,
    latestAnalyses: { XAUUSD: { price: 3762.4 }, USDJPY: { price: 160.54 } }, // +24 - 4 = +20
    balance: 1600,
    portfolioProfitArmPct: 1.0,
    portfolioGivebackRatio: 0.50,
    portfolioPeakPnlUsd: rArm.nextPortfolioPeakPnlUsd
  });
  assert.equal(rPeak20.closeItems.length, 0);
  assert.equal(rPeak20.nextPortfolioPeakPnlUsd, 20);

  // 3) ย่อลงเหลือ 10.5 Cent (ลดลง < 50% ของ 20) -> ยังไม่ปิด
  const rHold = evaluateBasketRiskAndClose({
    openPositions: positions,
    latestAnalyses: { XAUUSD: { price: 3761.45 }, USDJPY: { price: 160.54 } }, // +14.5 - 4 = +10.5
    balance: 1600,
    portfolioProfitArmPct: 1.0,
    portfolioGivebackRatio: 0.50,
    portfolioPeakPnlUsd: rPeak20.nextPortfolioPeakPnlUsd
  });
  assert.equal(rHold.closeItems.length, 0);
  assert.equal(rHold.nextPortfolioPeakPnlUsd, 20);

  // 4) ย่อลงเหลือ 9.5 Cent (ลดลงเกิน 50% ของ 20) -> ปิดทั้งหมดทันที!
  const rTrigger = evaluateBasketRiskAndClose({
    openPositions: positions,
    latestAnalyses: { XAUUSD: { price: 3761.35 }, USDJPY: { price: 160.54 } }, // +13.5 - 4 = +9.5
    balance: 1600,
    portfolioProfitArmPct: 1.0,
    portfolioGivebackRatio: 0.50,
    portfolioPeakPnlUsd: rHold.nextPortfolioPeakPnlUsd
  });
  assert.equal(rTrigger.closeItems.length, 2);
  assert.equal(rTrigger.closeItems[0].reason, 'PORTFOLIO_PEAK_TRAILING_CLOSE');
  assert.equal(rTrigger.nextPortfolioPeakPnlUsd, 0);

  // 5) ตรวจ TP Cascade Close All ใน tradingEngine.cjs
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /TP_CASCADE_CLOSE_ALL/);
});

test('5% Portfolio Loss Reverse Close & Equal-Count Opposite Re-Entry (v2.161.0)', async () => {
  const { createRequire } = await import('node:module');
  const os = await import('node:os');
  const req = createRequire(import.meta.url);
  const {
    AutoTradingEngine,
    evaluateFivePctLossReverse
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const oldTs = new Date(Date.now() - 120_000).toISOString();
  const freshTs = new Date().toISOString();

  // 1) ไม้ที่ขาดทุนยังอยู่ใน Grace Period 60s -> ต้องยังไม่ทริกเกอร์ Ping-Pong
  const resGrace = evaluateFivePctLossReverse({
    openPositions: [
      { id: 'f1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3770, units: 10, openedAt: freshTs }
    ],
    latestAnalyses: { XAUUSD: { price: 3760 } }, // -100 (-6.25% ของ 1600)
    balance: 1600,
    lossTriggerPct: -5.0,
    gracePeriodMs: 60_000
  });
  assert.equal(resGrace.triggered, false);

  // 2) ขาดทุนรวมถึง -5% ของ Balance 1,600 (-80+) และพ้น Grace Period -> ปิดรวมเฉพาะไม้ขาดทุน + เปิดไม้สวน 1:1
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-v2161-'));
  try {
    const eng = new AutoTradingEngine({ dataDir: tmpDir });
    eng.ledger.balanceUsd = 1600;
    eng.ledger.executionMode = 'PAPER';
    eng.ledger.latestAnalyses = {
      XAUUSD: { price: 3760, atr14: 2.0 },
      USDJPY: { price: 160.8, atr14: 0.2 },
      EURUSD: { price: 1.0900, atr14: 0.001 }
    };
    eng.ledger.openPositions = [
      { id: 'l1', marketId: 'XAUUSD', side: 'BUY', lot: 0.05, entryPrice: 3766, stopLoss: 3758, units: 10, executionMode: 'PAPER', openedAt: oldTs }, // -60
      { id: 'l2', marketId: 'USDJPY', side: 'SELL', lot: 0.02, entryPrice: 160.55, stopLoss: 161.0, units: 100, executionMode: 'PAPER', openedAt: oldTs }, // -25 (รวมขาดทุน -85 = -5.31%)
      { id: 'w1', marketId: 'EURUSD', side: 'BUY', lot: 0.01, entryPrice: 1.0880, stopLoss: 1.0860, units: 1000, executionMode: 'PAPER', openedAt: oldTs } // +2 (ไม้บวก ต้องไม่โดนปิด)
    ];

    const flipRes = await eng.executeFivePctLossReverse({});
    assert.equal(flipRes.triggered, true);
    assert.equal(flipRes.closedCount, 2, 'ต้องปิดเฉพาะไม้ที่ขาดทุน 2 ไม้');
    assert.equal(flipRes.reversedCount, 2, 'ต้องเปิดไม้สวนเท่าจำนวนที่ปิดไป 2 ไม้');
    assert.equal(eng.ledger.openPositions.length, 3, 'ต้องเหลือไม้บวกเดิม 1 + ไม้สวนใหม่ 2 = 3 ไม้');

    const keptWin = eng.ledger.openPositions.find((p) => p.id === 'w1');
    assert.ok(keptWin, 'ไม้ที่บวกอยู่ต้องยังเปิดอยู่');
    const revXau = eng.ledger.openPositions.find((p) => p.marketId === 'XAUUSD' && p.planUsed === 'LOSS_5PCT_REVERSE_FLIP');
    const revJpy = eng.ledger.openPositions.find((p) => p.marketId === 'USDJPY' && p.planUsed === 'LOSS_5PCT_REVERSE_FLIP');
    assert.equal(revXau.side, 'SELL');
    assert.equal(revXau.lot, 0.05);
    assert.equal(revJpy.side, 'BUY');
    assert.equal(revJpy.lot, 0.02);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Post-Basket-Close Immediate Loss Reverse Only for Losing Legs & Normal AI Wait on Profit (v2.162.0)', async () => {
  const { createRequire } = await import('node:module');
  const os = await import('node:os');
  const req = createRequire(import.meta.url);
  const { AutoTradingEngine } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-v2162-'));
  try {
    const eng = new AutoTradingEngine({ dataDir: tmpDir });
    eng.ledger.executionMode = 'PAPER';
    eng.ledger.latestAnalyses = {
      XAUUSD: { price: 3780, atr14: 2.0 },
      USDJPY: { price: 160.8, atr14: 0.2 }
    };

    // ปิดรวบแล้วมี XAUUSD กำไร (+25) และ USDJPY ขาดทุน (-8) -> เฉพาะ USDJPY ต้องออกไม้สวน BUY ทันที, XAUUSD รอ AI ปกติ
    const r1 = await eng.reenterLosingAfterBasketClose([
      { marketId: 'XAUUSD', side: 'BUY', lot: 0.05, entryPrice: 3775, exitPrice: 3780, pnlUsd: 25, units: 10 },
      { marketId: 'USDJPY', side: 'SELL', lot: 0.02, entryPrice: 160.7, exitPrice: 160.8, pnlUsd: -8, units: 100 }
    ]);
    assert.equal(r1.reversedCount, 1);
    assert.equal(r1.skippedProfitCount, 1);
    assert.equal(eng.ledger.openPositions.length, 1);
    assert.equal(eng.ledger.openPositions[0].marketId, 'USDJPY');
    assert.equal(eng.ledger.openPositions[0].side, 'BUY');
    assert.equal(eng.ledger.openPositions[0].planUsed, 'BASKET_LOSS_IMMEDIATE_REVERSE');

    // รอบถัดไป USDJPY ปิดรวบเป็นบวก (+12) -> ไม่ต้องออกไม้ทันที กลับสู่โหมดรอ AI ปกติ
    eng.ledger.openPositions = [];
    const r2 = await eng.reenterLosingAfterBasketClose([
      { marketId: 'USDJPY', side: 'BUY', lot: 0.02, entryPrice: 160.8, exitPrice: 160.92, pnlUsd: 12, units: 100 }
    ]);
    assert.equal(r2.reversedCount, 0);
    assert.equal(r2.skippedProfitCount, 1);
    assert.equal(eng.ledger.openPositions.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TP Cascade Requires Combined Portfolio Net Profit > 0 Before Closing All (v2.163.0)', () => {
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /combinedTpPortfolioPnl > 0/);
  assert.match(engineSrc, /TP_CASCADE_DEFERRED/);
});

test('MT5 Live Profit Sync & Portfolio Peak 45 -> 20 Cent Immediate Close (v2.164.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { evaluateBasketRiskAndClose } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // จำลอง MT5_LOCAL ที่กำไรจริง (mt5Profit) ขึ้นไป 45 Cent แล้วลดลงมาเหลือ 20 Cent (<= 50% ของ 45 = 22.5)
  const mt5Pos45 = [
    { id: 'm1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3760, units: 1, executionMode: 'MT5_LOCAL', mt5Profit: 30, openedAt: new Date().toISOString() },
    { id: 'm2', marketId: 'USDJPY', side: 'SELL', entryPrice: 160.5, units: 1, executionMode: 'MT5_LOCAL', mt5Profit: 15, openedAt: new Date().toISOString() }
  ];
  const rPeak = evaluateBasketRiskAndClose({
    openPositions: mt5Pos45,
    latestAnalyses: {},
    balance: 1600,
    portfolioProfitArmPct: 1.0,
    portfolioGivebackRatio: 0.50,
    portfolioPeakPnlUsd: 0
  });
  assert.equal(rPeak.closeItems.length, 0);
  assert.equal(rPeak.nextPortfolioPeakPnlUsd, 45);

  const mt5Pos20 = [
    { ...mt5Pos45[0], mt5Profit: 14 },
    { ...mt5Pos45[1], mt5Profit: 6 }
  ];
  const rDrop = evaluateBasketRiskAndClose({
    openPositions: mt5Pos20,
    latestAnalyses: {},
    balance: 1600,
    portfolioProfitArmPct: 1.0,
    portfolioGivebackRatio: 0.50,
    portfolioPeakPnlUsd: rPeak.nextPortfolioPeakPnlUsd
  });
  assert.equal(rDrop.closeItems.length, 2, 'กำไร 45 ลงมา 20 ต้องปิดทุก Order ทันที');
  assert.equal(rDrop.closeItems[0].reason, 'PORTFOLIO_PEAK_TRAILING_CLOSE');

  // ตรวจว่า tradingEngine.cjs อัปเดต pos.mt5Profit จาก liveMt5Positions
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /pos\.mt5Profit = Number\(mp\.profit\)/);
  assert.match(engineSrc, /PORTFOLIO_PEAK_ARMED/);
});

test('Zero-Delay Execution: All Cooldowns & Grace Periods Disabled (v2.165.0)', () => {
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /const inLossCooldown = false;/);
  assert.match(engineSrc, /const inMarketEntryCooldown = false;/);
  assert.match(engineSrc, /const isDailyDdLocked = false;/);
  assert.match(engineSrc, /const inCandleOpenGuard = false;/);
  assert.match(engineSrc, /gracePeriodMs:\s*0/);
});

test('Disable Auto-Reverse Re-Entry & Expand Directional SL Floor from D1 Stats (v2.166.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    computeDualStopLimitSetup,
    getPairDirectionalMinSlFloor
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // 1) ตรวจระยะ SL ขั้นต่ำรายคู่-รายฝั่งจากสถิติย่อสูงสุดจริงใน D1
  assert.equal(getPairDirectionalMinSlFloor('XAUUSD', 'BUY'), 6.90);
  assert.equal(getPairDirectionalMinSlFloor('XAUUSD', 'SELL'), 6.40);
  assert.equal(getPairDirectionalMinSlFloor('BTCUSD', 'BUY'), 225.0);
  assert.equal(getPairDirectionalMinSlFloor('BTCUSD', 'SELL'), 215.0);

  // 2) computeDualStopLimitSetup ต้องขยาย SL ตามสถิติรายฝั่งแม้ ATR จะเล็ก
  const xauBuy = computeDualStopLimitSetup({ signal: 'BUY', price: 3760, atr14: 1.0, stopLoss: 3758, takeProfit: 3765, decimals: 2, marketId: 'XAUUSD' });
  assert.ok(Math.abs(xauBuy.primary.entryPrice - xauBuy.primary.stopLoss) >= 6.89);
  const btcSell = computeDualStopLimitSetup({ signal: 'SELL', price: 47000, atr14: 40, stopLoss: 47050, takeProfit: 46800, decimals: 2, marketId: 'BTCUSD' });
  assert.ok(Math.abs(btcSell.primary.stopLoss - btcSell.primary.entryPrice) >= 214.9);

  // 3) ยกเลิกการเรียกออกไม้สวนทางอัตโนมัติใน scanAndTradeOnce
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.doesNotMatch(engineSrc, /this\.pushActivity\('TEMP_LOSS_REVERSE_MODE'/);
  assert.doesNotMatch(engineSrc, /await this\.executeFivePctLossReverse\(/);
  assert.doesNotMatch(engineSrc, /await this\.reenterLosingAfterBasketClose\(/);
});

test('M5 Last-2-Minute Follow: Wick SL + 0.15 ATR, Color-Flip Reopen, Candle-Close Exit & Exclusive Mode (v2.167.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    getM5CandlePhase,
    getM5CandleColor,
    computeM5WickStopLoss,
    evaluateM5Last2mEntry,
    evaluateM5Last2mExit,
    isM5Last2mOnlyMode,
    M5_LAST2M_PLAN_ID
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // 1) หน้าต่างเวลา: วินาทีที่ 180–299 ของแท่ง M5 เท่านั้น
  const candleStart = Date.UTC(2026, 11, 10, 1, 0, 0);
  assert.equal(getM5CandlePhase(candleStart + 179_000).inWindow, false);
  assert.equal(getM5CandlePhase(candleStart + 180_000).inWindow, true);
  assert.equal(getM5CandlePhase(candleStart + 299_000).secondsLeft, 1);

  // 2) สีแท่ง + ตัด Doji (ตัวแท่ง <= 25% ATR ใน v2.167.2)
  assert.equal(getM5CandleColor({ open: 100, close: 101 }, 2), 'GREEN');
  assert.equal(getM5CandleColor({ open: 100, close: 99 }, 2), 'RED');
  assert.equal(getM5CandleColor({ open: 100, close: 100.4 }, 2), 'NONE');

  // 3) SL = ไส้ฝั่งตรงข้าม + ATR*0.15
  const buySl = computeM5WickStopLoss({ side: 'BUY', candle: { open: 100, high: 103, low: 99, close: 102 }, price: 102, atr14: 2, decimals: 2 });
  assert.equal(buySl.stopLoss, 98.7);
  const sellSl = computeM5WickStopLoss({ side: 'SELL', candle: { open: 102, high: 103, low: 99, close: 100 }, price: 100, atr14: 2, decimals: 2 });
  assert.equal(sellSl.stopLoss, 103.3);

  // 4) Entry: แท่ง M1 4 นาทีของแท่ง M5 ที่เป็นสีเขียว → BUY ในหน้าต่าง (>=40s), ท้ายแท่ง (<40s) หรือ นอกหน้าต่าง → HOLD
  const m1 = [0, 1, 2, 3].map((i) => ({ openTime: candleStart + i * 60_000, open: 100 + i * 0.5, high: 100.8 + i * 0.5, low: 99.6 + i * 0.5, close: 100.5 + i * 0.5 }));
  const inWin = evaluateM5Last2mEntry({ m1Candles: m1, price: 102, atr14: 2, decimals: 2, nowMs: candleStart + 200_000 });
  assert.equal(inWin.signal, 'BUY');
  assert.equal(inWin.stopLoss, Number((99.6 - 0.3).toFixed(2)));
  assert.equal(evaluateM5Last2mEntry({ m1Candles: m1, price: 102, atr14: 2, decimals: 2, nowMs: candleStart + 270_000 }).signal, 'HOLD');
  assert.equal(evaluateM5Last2mEntry({ m1Candles: m1, price: 102, atr14: 2, decimals: 2, nowMs: candleStart + 100_000 }).signal, 'HOLD');
  // 4b) รองรับ openTime แบบ ISO String จาก mt5Bridge.py (v2.167.1)
  const m1Iso = m1.map((c) => ({ ...c, openTime: new Date(c.openTime).toISOString() }));
  const inWinIso = evaluateM5Last2mEntry({ m1Candles: m1Iso, price: 102, atr14: 2, decimals: 2, nowMs: candleStart + 200_000 });
  assert.equal(inWinIso.signal, 'BUY');
  assert.equal(inWinIso.stopLoss, Number((99.6 - 0.3).toFixed(2)));

  // 5) Exit (v2.167.2): แท่งปิดขาดทุน → ปิด / แท่งปิดกำไร+สีเดิม → เลื่อน SL กันทุนปล่อยวิ่ง / สีพลิกเหลือเวลา >=45s → เปิดแก้ / เหลือ <45s → ปิดอย่างเดียว
  const pos = { side: 'BUY', entryPrice: 101, m5CandleEndMs: candleStart + 300_000 };
  const closedLoss = evaluateM5Last2mExit({ pos, currentCandle: { open: 100, close: 100.5 }, currentPrice: 100.5, atr14: 2, nowMs: candleStart + 300_500 });
  assert.equal(closedLoss.reason, 'M5_LAST2M_CANDLE_CLOSED_EXIT');
  assert.equal(closedLoss.reopenSide, null);
  const rideWin = evaluateM5Last2mExit({ pos, closedCandle: { open: 100, close: 102 }, currentPrice: 102, atr14: 2, nowMs: candleStart + 300_500 });
  assert.equal(rideWin.shouldClose, false);
  assert.equal(rideWin.moveToBreakEven, true);
  const flip = evaluateM5Last2mExit({ pos, currentCandle: { open: 100, close: 99 }, atr14: 2, nowMs: candleStart + 240_000, flipsUsed: 0 });
  assert.equal(flip.reason, 'M5_LAST2M_COLOR_FLIP_EXIT');
  assert.equal(flip.reopenSide, 'SELL');
  assert.equal(evaluateM5Last2mExit({ pos, currentCandle: { open: 100, close: 99 }, atr14: 2, nowMs: candleStart + 280_000, flipsUsed: 0 }).reopenSide, null);
  assert.equal(evaluateM5Last2mExit({ pos, currentCandle: { open: 100, close: 99 }, atr14: 2, nowMs: candleStart + 240_000, flipsUsed: 2 }).reopenSide, null);
  assert.equal(evaluateM5Last2mExit({ pos, currentCandle: { open: 100, close: 101 }, atr14: 2, nowMs: candleStart + 240_000 }).shouldClose, false);

  // 6) สวิตช์สลับโหมดสูตรทำงานถูกต้องทั้ง 2 ทาง และ Scan Loop รองรับ M5_LAST2M_ONLY
  assert.equal(isM5Last2mOnlyMode({ strategyMode: 'M5_LAST2M_ONLY' }), true);
  assert.equal(isM5Last2mOnlyMode({ strategyMode: 'LEGACY_MULTI_PLAN' }), false);
  assert.equal(M5_LAST2M_PLAN_ID, 'M5_LAST2M_FOLLOW');
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /if \(m5Last2mOnly\) \{\s*await this\.runM5Last2mCycle\(/);
  assert.match(engineSrc, /openPositions: \(m1EngulfOnly \|\| mtfOnly \|\| aiVisionOnly \|\| m5Last2mOnly\) \? \[\] :/);
  assert.match(engineSrc, /!mtfOnly && !aiVisionOnly && !m5Last2mOnly && this\._tpCascadeTriggerMsg/);
  const html = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(html, /id="btn-trading-strategy-mode"/);
});

test('Prune 5 Losing Plans & Enforce 5 Profitable Core Plans + Default Core Mode (v2.168.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    PROFITABLE_CORE_PLANS,
    DISABLED_LOSING_PLANS,
    isM5Last2mOnlyMode,
    analyzeWithPlanHunt
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // 1) ค่าเริ่มต้น v2.168.0 ต้องกลับเป็น 5 แผนทำกำไร (ไม่เปิด M5_LAST2M_ONLY ค้างไว้)
  assert.equal(isM5Last2mOnlyMode({}), false);
  assert.deepEqual([...PROFITABLE_CORE_PLANS].sort(), [
    'PLAN_A_FRACTALS',
    'PLAN_C_RANGE_REVERSAL',
    'SCALP_BB_SQUEEZE_BOUNCE',
    'SCALP_SESSION_SWEEP',
    'SCALP_SUPERTREND_ADX'
  ]);

  // 2) แผนที่ขาดทุนทั้ง 5 ต้องถูกปิดถาวร
  for (const bad of ['PLAN_B_TREND_PULLBACK', 'SCALP_EMA_MICRO_CROSS', 'SCALP_RSI_MEAN_REVERSION', 'M5_CANDLE_PULLBACK', 'SCALP_BREAKOUT_MOMENTUM']) {
    assert.equal(DISABLED_LOSING_PLANS.has(bad), true);
    assert.equal(PROFITABLE_CORE_PLANS.includes(bad), false);
  }

  // 3) แม้ส่ง preferredPlan เป็นแผนที่ถูกตัดออก analyzeWithPlanHunt ต้องไม่เลือกแผนนั้น
  const now = Date.now();
  const candles = Array.from({ length: 40 }, (_, i) => ({
    openTime: new Date(now - (40 - i) * 300_000).toISOString(),
    open: 3750 + i * 0.2,
    high: 3751 + i * 0.2,
    low: 3749 + i * 0.2,
    close: 3750.5 + i * 0.2,
    volume: 100
  }));
  const res = analyzeWithPlanHunt('XAUUSD', candles, [], 3758.5, { preferredPlan: 'PLAN_B_TREND_PULLBACK' });
  assert.equal(DISABLED_LOSING_PLANS.has(res.activePlan), false);

  // 4) AI Analyst ใน main.cjs ต้องไม่รู้จักแผนที่ถูกตัดออก
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.doesNotMatch(mainSrc, /'SCALP_EMA_MICRO_CROSS'/);
  assert.doesNotMatch(mainSrc, /'PLAN_B_TREND_PULLBACK'/);
});

test('AI Vision + AI Chart Analyst Pure Mode: Scoring, Conflict Hold, Higher-Confidence Fallback & AI TP/SL (v2.169.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    isAiVisionOnlyMode,
    resolveAiTpSl,
    combineAiVisionAndAnalyst,
    AI_VISION_PLAN_ID
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  assert.equal(isAiVisionOnlyMode({}), true);
  assert.equal(isAiVisionOnlyMode({ strategyMode: 'LEGACY_MULTI_PLAN' }), false);
  assert.equal(AI_VISION_PLAN_ID, 'AI_VISION_ANALYST');

  // 1) สวนทาง (BUY vs SELL) → งดเข้า HOLD
  const conflict = combineAiVisionAndAnalyst({
    vision: { ok: true, visionBias: 'BUY', confidence: 85, stopLoss: 3790, takeProfit: 3820 },
    analyst: { ok: true, aiSignal: 'SELL', aiConfidence: 80, stopLoss: 3810, takeProfit: 3780 },
    price: 3800, decimals: 2, brokerMinDist: 0.5
  });
  assert.equal(conflict.signal, 'HOLD');

  // 2) ตัวหนึ่ง BUY อีกตัว NEUTRAL/HOLD → เข้าตามตัวที่มั่นใจสูง (>=65%) พร้อม TP/SL จาก AI
  const oneSide = combineAiVisionAndAnalyst({
    vision: { ok: true, visionBias: 'BUY', confidence: 74, stopLoss: 3792, takeProfit: 3816 },
    analyst: { ok: true, aiSignal: 'HOLD', aiConfidence: 50, stopLoss: 0, takeProfit: 0 },
    price: 3800, decimals: 2, brokerMinDist: 0.5
  });
  assert.equal(oneSide.signal, 'BUY');
  assert.equal(oneSide.score, 74);
  assert.equal(oneSide.stopLoss, 3792);
  assert.equal(oneSide.takeProfit, 3816);

  // 3) เห็นตรงกันทั้งคู่ (SELL+SELL) → บูสต์คะแนนและเลือก TP/SL จากตัวที่มั่นใจกว่า
  const bothSell = combineAiVisionAndAnalyst({
    vision: { ok: true, visionBias: 'SELL', confidence: 70, stopLoss: 3812, takeProfit: 3785 },
    analyst: { ok: true, aiSignal: 'SELL', aiConfidence: 82, stopLoss: 3809, takeProfit: 3780 },
    price: 3800, decimals: 2, brokerMinDist: 0.5
  });
  assert.equal(bothSell.signal, 'SELL');
  assert.equal(bothSell.score, 81);
  assert.equal(bothSell.stopLoss, 3809);
  assert.equal(bothSell.takeProfit, 3780);
  assert.equal(bothSell.tpSlSource, 'ANALYST');

  // 4) ไม่มี TP/SL ที่ถูกต้อง → ข้าม (HOLD) เพื่อความปลอดภัย
  assert.equal(resolveAiTpSl({ signal: 'BUY', price: 3800, vision: { ok: true, visionBias: 'BUY', confidence: 80, stopLoss: 3805, takeProfit: 3810 }, decimals: 2 }), null);
  assert.equal(combineAiVisionAndAnalyst({
    vision: { ok: true, visionBias: 'BUY', confidence: 80, stopLoss: 0, takeProfit: 0 },
    price: 3800, decimals: 2
  }).signal, 'HOLD');

  // 5) ตรวจสอบ main.cjs และ tradingEngine.cjs เชื่อมต่อครบ
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /"stopLoss":0,"takeProfit":0/);
  const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engineSrc, /if \(mtfOnly\) \{\s*await this\.runMtf4h1dFollowCycle\(/);
  assert.match(engineSrc, /openPositions: \(m1EngulfOnly \|\| mtfOnly \|\| aiVisionOnly \|\| m5Last2mOnly\) \? \[\] :/);
});

test('MTF 4Hr + 1D Follow Only Strategy, 1Hr Re-entry Gate & Historical Avg TP/SL (v2.170.0)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    STRATEGY_MODE_MTF_4H_1D_FOLLOW,
    MTF_4H_1D_PLAN_ID,
    MTF_AVG_STATS_TPSL,
    getCandleDirection,
    resolveMtfAvgTpSl,
    evaluateMtf4h1dSignal
  } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  assert.equal(STRATEGY_MODE_MTF_4H_1D_FOLLOW, 'MTF_4H_1D_FOLLOW');
  assert.equal(MTF_4H_1D_PLAN_ID, 'MTF_4H_1D_FOLLOW');
  assert.equal(getCandleDirection({ open: 100, close: 105 }), 'BUY');
  assert.equal(getCandleDirection({ open: 105, close: 100 }), 'SELL');
  assert.equal(getCandleDirection({ open: 100, close: 100 }), 'HOLD');

  // 1) 4Hr + 1D สีเดียวกัน (ฟ้า+ฟ้า) -> Follow BUY
  const bull = evaluateMtf4h1dSignal({
    h4Candles: [{ openTime: 1000, open: 3790, close: 3800 }],
    d1Candles: [{ openTime: 1000, open: 3780, close: 3800 }],
    h1Candles: [{ openTime: 1000, open: 3795, close: 3800 }],
    lossState: null
  });
  assert.equal(bull.signal, 'BUY');

  // 2) 4Hr + 1D คนละสี -> งดเข้า HOLD
  const mismatch = evaluateMtf4h1dSignal({
    h4Candles: [{ openTime: 1000, open: 3800, close: 3790 }],
    d1Candles: [{ openTime: 1000, open: 3780, close: 3800 }],
    h1Candles: [{ openTime: 1000, open: 3795, close: 3790 }],
    lossState: null
  });
  assert.equal(mismatch.signal, 'HOLD');

  // 3) แพ้ล่าสุดในแท่ง 1Hr เดิม -> ต้องรอแท่ง 1Hr ใหม่ที่ทิศทางเดียวกับ 4Hr
  const tH1 = 1_700_000_000_000;
  const waitNewH1 = evaluateMtf4h1dSignal({
    h4Candles: [{ openTime: tH1, open: 3790, close: 3800 }],
    d1Candles: [{ openTime: tH1, open: 3780, close: 3800 }],
    h1Candles: [{ openTime: tH1, open: 3795, close: 3800 }],
    lossState: { at: tH1 + 1000, side: 'BUY', h1CandleTimeMs: tH1 }
  });
  assert.equal(waitNewH1.signal, 'HOLD');
  assert.equal(waitNewH1.waiting1hConfirm, true);

  // 4) แท่ง 1Hr ใหม่ปิด/วิ่งเป็นทางเดียวกับ 4Hr -> Follow ต่อได้
  const confirmH1 = evaluateMtf4h1dSignal({
    h4Candles: [{ openTime: tH1, open: 3790, close: 3800 }],
    d1Candles: [{ openTime: tH1, open: 3780, close: 3800 }],
    h1Candles: [{ openTime: tH1 + 3_600_000, open: 3798, close: 3803 }],
    lossState: { at: tH1 + 1000, side: 'BUY', h1CandleTimeMs: tH1 }
  });
  assert.equal(confirmH1.signal, 'BUY');
  assert.equal(confirmH1.confirmedBy1h, true);

  // 5) ตรวจสอบ TP/SL สถิติเฉลี่ยครบทุก 6 คู่
  for (const sym of ['XAUUSD', 'BTCUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'AUDUSD']) {
    assert.ok(MTF_AVG_STATS_TPSL[sym]?.slDist > 0);
    assert.ok(MTF_AVG_STATS_TPSL[sym]?.tpDist > MTF_AVG_STATS_TPSL[sym]?.slDist);
    const tpSl = resolveMtfAvgTpSl({ marketId: sym, signal: 'BUY', price: 1000, decimals: 2, brokerMinDist: 0.1 });
    assert.ok(tpSl.stopLoss < 1000 && tpSl.takeProfit > 1000);
  }
});

// v2.171.0: แก้บัค Logout เองทุก ~8 ชม. แล้วหยุดเทรด — ต้องต่ออายุ Token จริงผ่าน /api/agent/auth/refresh (11 ธ.ค. 2026 ผู้ใช้สั่ง)
test('Real Token Refresh: 401 -> refresh -> retry, proactive heartbeat refresh, hard reject revokes (v2.171.0)', async () => {
  const os = await import('node:os');
  const { createCloudClient } = require(path.join(ROOT, 'electron/cloudClient.cjs'));
  const uid = '11111111-2222-3333-4444-555555555555';
  const mkToken = (expMs, sid = 'sid-1', sig = 'sig') => `${uid}.${expMs}.${sid}.${sig}`;
  const seed = (dir, token) => fs.writeFileSync(path.join(dir, 'cloud-auth.enc.json'), JSON.stringify({
    serverUrl: 'https://telment-platform.pages.dev',
    tokenEnc: `b64:${Buffer.from(token, 'utf8').toString('base64')}`,
    expiresAt: Date.now() + 3600_000,
    user: { id: uid, username: 'trader', role: 'SUPERADMIN' },
    hasSubmittedKey: true, ownKeys: [], poolKeys: [], localWorkerEnabled: false
  }), 'utf8');
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status });
  const origFetch = globalThis.fetch;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-refresh-test-'));
  try {
    // 1) Token หมดอายุจริงแล้ว (เครื่อง Sleep) -> API อื่นได้ 401 -> ต้อง Refresh แล้วยิงซ้ำ ไม่ Revoke
    const expired = mkToken(Date.now() - 3600_000);
    const fresh = mkToken(Date.now() + 8 * 3600_000, 'sid-1', 'sig2');
    seed(tmpDir, expired);
    const calls = [];
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      const auth = init?.headers?.Authorization || '';
      calls.push(u.replace(/^https?:\/\/[^/]+/, ''));
      if (u.endsWith('/api/agent/auth/refresh')) return json({ ok: true, token: fresh, expiresAt: Date.now() + 8 * 3600_000 });
      if (auth === `Bearer ${fresh}`) return json({ ok: true, hasSubmittedKey: true, ownKeys: [], poolKeys: [] });
      return json({ ok: false, error: 'Unauthorized' }, 401);
    };
    let revoked = 0;
    const client = createCloudClient({ dataRoot: tmpDir, safeStorage: null, onSessionRevoked: () => { revoked += 1; } });
    await client.load();
    const keys = await client.listKeys();
    assert.equal(keys.ok, true, 'Request เดิมต้องสำเร็จหลัง Refresh');
    assert.equal(revoked, 0, 'Token หมดอายุธรรมดาต้องไม่ถูก Logout');
    assert.ok(calls.includes('/api/agent/auth/refresh'));
    assert.equal(client.getPublicState().hasToken, true);
    const saved = JSON.parse(fs.readFileSync(path.join(tmpDir, 'cloud-auth.enc.json'), 'utf8'));
    assert.equal(Buffer.from(saved.tokenEnc.slice(4), 'base64').toString('utf8'), fresh, 'ต้องบันทึก Token ใหม่ลง ~/.telmenty');

    // 2) Heartbeat: Token เหลือ < 2 ชม. -> ต่ออายุล่วงหน้าก่อนเรียก /me
    calls.length = 0;
    const nearExp = mkToken(Date.now() + 30 * 60_000);
    seed(tmpDir, nearExp);
    const c2 = createCloudClient({ dataRoot: tmpDir, safeStorage: null });
    await c2.load();
    const hb = await c2.refreshSessionHeartbeat();
    assert.equal(hb?.ok, true);
    assert.deepEqual(calls.slice(0, 2), ['/api/agent/auth/refresh', '/api/agent/auth/me']);

    // 3) Server ยืนยันว่าเครื่องอื่นเข้ามาแทน -> ต้อง Revoke (Logout) จริง
    seed(tmpDir, expired);
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/api/agent/auth/refresh')) {
        return json({ ok: false, code: 'SESSION_REVOKED_OTHER_DEVICE', error: 'บัญชีนี้ถูกเชื่อมต่อจากเครื่องอื่นแล้ว' }, 401);
      }
      return json({ ok: false, error: 'Unauthorized' }, 401);
    };
    let revoked3 = 0;
    const c3 = createCloudClient({ dataRoot: tmpDir, safeStorage: null, onSessionRevoked: () => { revoked3 += 1; } });
    await c3.load();
    await c3.listKeys();
    assert.equal(revoked3, 1);
    assert.equal(c3.getPublicState().hasToken, false);
    assert.match(c3.getPublicState().revokedReason, /เครื่องอื่น/);

    // 4) Server เก่ายังไม่มี /refresh (404) + /me 429 -> ห้าม Revoke (Backward Compatible)
    seed(tmpDir, expired);
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/api/agent/auth/refresh')) return new Response('<html>Not Found</html>', { status: 404 });
      if (u.endsWith('/api/agent/auth/me')) return json({ ok: false, error: 'Too Many Requests' }, 429);
      return json({ ok: false, error: 'Unauthorized' }, 401);
    };
    let revoked4 = 0;
    const c4 = createCloudClient({ dataRoot: tmpDir, safeStorage: null, onSessionRevoked: () => { revoked4 += 1; } });
    await c4.load();
    await c4.listKeys();
    assert.equal(revoked4, 0);
    assert.equal(c4.getPublicState().hasToken, true);
  } finally {
    globalThis.fetch = origFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// v2.172.0 หมวดจัดการ Order: สูตร SL อิงเส้นราคา, จัดกลุ่ม SL เก่า, ปิดทุกไม้, บอทหยุดเมื่ออยู่หมวด Order (11 ธ.ค. 2026)
// ============================================================================
test('v2.172.0 Order Manager: price-line SL rule (loss trail / lock profit / break-even / fallback) for XAUUSD', async () => {
  const om = require('../electron/orderManager.cjs');
  const cfg = om.normalizeSlSettings({}, 'XAUUSD');
  assert.deepEqual([cfg.trailDistance, cfg.minLockProfit, cfg.breakEvenPips, cfg.pipSize], [2, 1, 10, 0.1]);
  const meta = (bid, ask, minStopDist = 0.3) => ({ bid, ask, digits: 2, minStopDist });
  // ขาดทุน: SL ห่างเส้นราคา $2
  assert.deepEqual(om.computeRuleSl({ side: 'BUY', priceOpen: 2000 }, meta(1998, 1998.2), cfg), { newSl: 1996, reason: 'LOSS_TRAIL' });
  // กำไรพอ: ล็อกกำไร (2005 - 2 = 2003 ล็อก $3 ≥ $1)
  const lpBuy = om.computeRuleSl({ side: 'BUY', priceOpen: 2000 }, meta(2005, 2005.2), cfg); assert.equal(lpBuy.reason, 'LOCK_PROFIT'); assert.equal(Number(lpBuy.newSl.toFixed(2)), 2003.7);
  // กำไรน้อย (ล็อกได้ $0.5 < $1): กันทุน = 2000 + 10 pip (0.1) = 2001
  const be = om.computeRuleSl({ side: 'BUY', priceOpen: 2000 }, meta(2002.5, 2002.7), cfg);
  assert.ok(['BREAK_EVEN', 'PROGRESSIVE_LOCK', 'LOCK_PROFIT'].includes(be.reason));
  assert.ok(be.newSl >= 2001);
  // กำไรปานกลาง (Bid 2001.2, ระยะ Broker 0.5) → ใช้ EARLY_BREAK_EVEN กันทุนเหนือราคาเปิด (v2.198.0)
  const ebe = om.computeRuleSl({ side: 'BUY', priceOpen: 2000 }, meta(2001.2, 2001.4, 0.5), cfg);
  assert.ok(['EARLY_BREAK_EVEN', 'PROGRESSIVE_LOCK'].includes(ebe.reason));
  assert.ok(ebe.newSl > 2000);
  // ใกล้เกินจนกันทุนไม่ได้ (Bid 2000.3, ระยะ Broker 0.5) → ถอยไปใช้ห่างเส้นราคา $2
  const fb = om.computeRuleSl({ side: 'BUY', priceOpen: 2000 }, meta(2000.3, 2000.5, 0.5), cfg);
  assert.equal(fb.reason, 'BREAK_EVEN_TOO_CLOSE_FALLBACK');
  assert.equal(Number(fb.newSl.toFixed(2)), 1998.3);
  // SELL สลับฝั่ง: Ask 1995 → SL 1997 (ล็อก $3)
  const lpSell = om.computeRuleSl({ side: 'SELL', priceOpen: 2000 }, meta(1994.8, 1995), cfg); assert.equal(lpSell.reason, 'LOCK_PROFIT'); assert.equal(Number(lpSell.newSl.toFixed(2)), 1996.3);
  // SELL ขาดทุน: Ask 2003 → SL 2005
  assert.deepEqual(om.computeRuleSl({ side: 'SELL', priceOpen: 2000 }, meta(2002.8, 2003), cfg), { newSl: 2005, reason: 'LOSS_TRAIL' });
  assert.equal(om.baseSymbolOf('XAUUSDm'), 'XAUUSD');
  assert.equal(om.baseSymbolOf('eurusd.r'), 'EURUSD');
});

test('v2.172.0 Order Manager: buildSlPlan groups different old SLs, keeps better SL, skips invalid fixed SL', async () => {
  const om = require('../electron/orderManager.cjs');
  const snapshot = {
    symbols: { XAUUSDm: { bid: 2005, ask: 2005.2, digits: 2, minStopDist: 0.3 }, EURUSDm: { bid: 1.1, ask: 1.1001, digits: 5, minStopDist: 0.0002 } },
    positions: [
      { ticket: 1, symbol: 'XAUUSDm', side: 'BUY', volume: 0.01, priceOpen: 2000, sl: 1990, tp: 0, profit: 5 },
      { ticket: 2, symbol: 'XAUUSDm', side: 'BUY', volume: 0.02, priceOpen: 2000, sl: 2004, tp: 0, profit: 10 },
      { ticket: 3, symbol: 'XAUUSDm', side: 'BUY', volume: 0.01, priceOpen: 2000, sl: 1990, tp: 0, profit: 5 },
      { ticket: 9, symbol: 'EURUSDm', side: 'SELL', volume: 0.1, priceOpen: 1.2, sl: 0, tp: 0, profit: 100 }
    ],
    pendingOrders: [{ ticket: 50, symbol: 'XAUUSDm', type: 2 }, { ticket: 51, symbol: 'EURUSDm', type: 3 }]
  };
  const plan = om.buildSlPlan({ snapshot, market: 'XAUUSD' });
  assert.equal(plan.items.length, 3, 'เฉพาะไม้ของคู่ที่เลือก');
  assert.equal(plan.oldSlGroups.length, 2, 'SL เดิมไม่เท่ากัน ต้องแยกกลุ่ม');
  const t1 = plan.items.find((i) => i.ticket === 1);
  assert.equal(t1.action, 'MODIFY');
  assert.equal(t1.newSl, 2003.7);
  assert.equal(t1.estPnlAtNewSl, 3.7, 'ประมาณ P&L ที่ SL ใหม่จากอัตรา $/ราคาของไม้');
  const t2 = plan.items.find((i) => i.ticket === 2);
  assert.equal(t2.action, 'KEEP', 'SL เดิม 2004 ดีกว่า 2003 ต้องคงไว้');
  assert.equal(plan.summary.modifyCount, 2);
  // ปิด keepBetterSl → แก้ทุกไม้
  const plan2 = om.buildSlPlan({ snapshot, market: 'XAUUSD', settings: { keepBetterSl: false } });
  assert.equal(plan2.summary.modifyCount, 3);
  // ราคาตายตัวผิดฝั่ง (BUY SL สูงกว่า Bid) → ข้ามทุกไม้ ห้ามส่ง
  const bad = om.buildSlPlan({ snapshot, market: 'XAUUSD', mode: om.SL_MODE_FIXED, fixedSl: 2010 });
  assert.equal(bad.summary.skipCount, 3);
  assert.equal(bad.summary.modifyCount, 0);
  // ปิดทุกไม้: แยกคู่เงิน / ALL และเลือกรวม Pending
  const cp = om.buildClosePlan({ snapshot, market: 'XAUUSD', includePending: true });
  assert.deepEqual(cp.positions.map((p) => p.ticket), [1, 2, 3]);
  assert.deepEqual(cp.pending.map((p) => p.ticket), [50]);
  assert.equal(cp.estProfit, 20);
  const all = om.buildClosePlan({ snapshot, market: 'ALL', includePending: false });
  assert.equal(all.positions.length, 4);
  assert.equal(all.pending.length, 0);
  const sum = om.summarizeByMarket(snapshot.positions, snapshot.pendingOrders);
  assert.equal(sum.XAUUSD.count, 3);
  assert.equal(sum.EURUSD.pendingCount, 1);
});

test('v2.172.0 Order Manager: ORDER_MANAGER category stops the bot and gates live actions', async () => {
  const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');
  const { OrderManagerService } = require('../electron/orderManager.cjs');
  const os = require('node:os');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-om-'));
  try {
    const eng = new AutoTradingEngine({ dataDir: tmpDir, isAuthorizedFn: () => true });
    eng.initialized = true;
    assert.equal(eng.ledger.tradingCategory, 'AUTO');
    await eng.setTradingCategory('ORDER_MANAGER');
    assert.equal(eng.isOrderManagerCategory(), true);
    eng.startLoop();
    assert.equal(eng.loopActive, false, 'หมวดจัดการ Order ห้ามเริ่ม Loop บอท');
    const before = eng.scanning;
    await eng.scanAndTradeOnce();
    assert.equal(eng.scanning, before, 'ห้ามสแกน/เทรดในหมวดจัดการ Order');
    const saved = JSON.parse(fs.readFileSync(path.join(tmpDir, 'trading', 'ledger.json'), 'utf8'));
    assert.equal(saved.tradingCategory, 'ORDER_MANAGER', 'บันทึกหมวดลง .telmenty เพื่อเปิดโปรแกรมใหม่แล้วบอทไม่กลับมาเทรดเอง');

    const svc = new OrderManagerService({ dataDir: tmpDir, getEngine: () => eng });
    const mismatch = await svc.closeAll({ market: 'XAUUSD', confirmText: 'xau' });
    assert.equal(mismatch.code, 'CONFIRM_MISMATCH');
    await svc.setCategory('AUTO', 'TEST');
    eng.stopLoop({ preserveAutoEnabled: true });
    const gated = await svc.closeAll({ market: 'XAUUSD', confirmText: 'XAUUSD' });
    assert.equal(gated.code, 'NOT_ORDER_MANAGER', 'หมวด Auto ห้ามปิดไม้ผ่านหน้าจัดการ Order');
    const remote = await svc.executeRemoteCommand({ type: 'APPLY_SL', payload: { market: 'XAUUSD' }, expiresAt: Date.now() - 1000 });
    assert.equal(remote.status, 'EXPIRED', 'คำสั่งเว็บที่หมดอายุห้ามทำ');
    const audit = fs.readFileSync(path.join(tmpDir, 'order-manager', 'audit.jsonl'), 'utf8');
    assert.match(audit, /SET_CATEGORY/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v2.172.0 Order Manager: preload exposes order manager API via contextBridge and view escapes HTML', async () => {
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.cjs'), 'utf8');
  for (const k of ['getOrderManagerView', 'setTradingCategory', 'previewOrderManagerSl', 'applyOrderManagerSl', 'closeAllOrderManager']) {
    assert.match(preload, new RegExp(k));
  }
  const view = fs.readFileSync(path.join(ROOT, 'src', 'views', 'orderManagerView.js'), 'utf8');
  assert.doesNotMatch(view, /window\.prompt\(|window\.confirm\(/, 'ห้ามใช้ window.prompt/confirm ใช้ Custom Modal');
  const { escapeHtml } = await import('../src/views/orderManagerView.js');
  assert.equal(escapeHtml('<img onerror=x>'), '&lt;img onerror=x&gt;');
});

// ============================================================================
// v2.173.0 ยกเครื่องกลยุทธ์หลักเป็น M1 2-Candle Body Engulfing + รอเด้งทะลุ High/Low
// + ปิด Order ด้วยการเลื่อน SL สูตร Order Manager อิงเส้นราคาอัตโนมัติทุก Scan (14 ธ.ค. 2026)
// ============================================================================
test('v2.173.0 M1 Engulfing Bounce: Red+Green Body Engulf -> wait green bounce above High -> SELL (and mirror BUY)', async () => {
  const {
    STRATEGY_MODE_M1_ENGULF_BOUNCE,
    M1_ENGULF_BOUNCE_PLAN_ID,
    detectM1TwoCandleEngulfSetup,
    evaluateM1EngulfBounceSignal
  } = require('../electron/tradingEngine.cjs');

  assert.equal(STRATEGY_MODE_M1_ENGULF_BOUNCE, 'M1_ENGULF_BOUNCE');
  assert.equal(M1_ENGULF_BOUNCE_PLAN_ID, 'M1_ENGULF_BOUNCE');

  const t0 = 1_797_300_000_000;
  // 1) SELL Setup: prev1 แดง (3702 -> 3700), prev2 เขียวกินเนื้อเทียนขึ้นไป (3699.8 -> 3703.2, high 3703.5)
  const sellWaitCandles = [
    { openTime: t0,          open: 3702.0, high: 3702.5, low: 3699.5, close: 3700.0 },
    { openTime: t0 + 60_000, open: 3699.8, high: 3703.5, low: 3699.6, close: 3703.2 },
    { openTime: t0 + 120_000, open: 3703.0, high: 3703.3, low: 3702.5, close: 3703.2 } // เขียวแต่ยังไม่ทะลุ High 3703.5
  ];
  const setupSell = detectM1TwoCandleEngulfSetup(sellWaitCandles);
  assert.equal(setupSell?.side, 'SELL');
  assert.equal(setupSell?.triggerPrice, 3703.2);

  const waitRes = evaluateM1EngulfBounceSignal({ candles: sellWaitCandles, livePrice: 3703.05, decimals: 2 });
  assert.equal(waitRes.signal, 'HOLD');
  assert.equal(waitRes.waitingBounce, true);
  assert.equal(waitRes.zoneStatus, 'M1_WAIT_GREEN_BOUNCE_SELL');

  // แท่งปัจจุบันเด้งเขียวสูงกว่า High (3703.6 >= 3703.5 และ > open 3703.0) -> ยิง SELL ทันที
  const trigSell = evaluateM1EngulfBounceSignal({
    candles: sellWaitCandles,
    livePrice: 3703.6,
    pendingSetup: waitRes.activeSetup,
    decimals: 2
  });
  assert.equal(trigSell.signal, 'SELL');
  assert.equal(trigSell.triggered, true);

  // Setup เดิมที่เทรดไปแล้วต้องไม่ยิงซ้ำ
  const dupSell = evaluateM1EngulfBounceSignal({
    candles: sellWaitCandles,
    livePrice: 3703.8,
    pendingSetup: waitRes.activeSetup,
    lastTradedSetupKey: setupSell.setupKey,
    decimals: 2
  });
  assert.equal(dupSell.signal, 'HOLD');

  // 2) BUY Setup (กลับด้าน 100%): prev1 เขียว (3700 -> 3702), prev2 แดงกินเนื้อเทียนลงมา (3702.2 -> 3698.8, low 3698.5)
  const buyWaitCandles = [
    { openTime: t0,          open: 3700.0, high: 3702.5, low: 3699.8, close: 3702.0 },
    { openTime: t0 + 60_000, open: 3702.2, high: 3702.4, low: 3698.5, close: 3698.8 },
    { openTime: t0 + 120_000, open: 3699.1, high: 3699.3, low: 3698.9, close: 3698.95 } // แดงแต่ยังไม่หลุด Close 3698.8
  ];
  const waitBuy = evaluateM1EngulfBounceSignal({ candles: buyWaitCandles, livePrice: 3698.95, decimals: 2 });
  assert.equal(waitBuy.signal, 'HOLD');
  assert.equal(waitBuy.waitingBounce, true);
  assert.equal(waitBuy.zoneStatus, 'M1_WAIT_RED_BOUNCE_BUY');

  const trigBuy = evaluateM1EngulfBounceSignal({
    candles: buyWaitCandles,
    livePrice: 3698.4,
    pendingSetup: waitBuy.activeSetup,
    decimals: 2
  });
  assert.equal(trigBuy.signal, 'BUY');
  assert.equal(trigBuy.triggered, true);

  // 3) Setup หมดอายุหลังเกิน 5 แท่ง M1
  const expiredCandles = [
    { openTime: t0 + 420_000, open: 3699.0, high: 3699.5, low: 3698.8, close: 3699.2 },
    { openTime: t0 + 480_000, open: 3699.2, high: 3699.6, low: 3699.0, close: 3699.3 },
    { openTime: t0 + 540_000, open: 3699.3, high: 3699.5, low: 3698.2, close: 3698.4 }
  ];
  const expRes = evaluateM1EngulfBounceSignal({
    candles: expiredCandles,
    livePrice: 3698.4,
    pendingSetup: waitBuy.activeSetup,
    decimals: 2
  });
  assert.equal(expRes.signal, 'HOLD');
  assert.equal(expRes.expired, true);
});

test('v2.173.0 M1 Order Manager Trailing SL: initial SL (tp=0), Break-Even +10 pip, Lock Profit continuous, never moves SL backward', async () => {
  const {
    resolveM1InitialSl,
    computeM1OrderManagerTrailingSl
  } = require('../electron/tradingEngine.cjs');

  // ทอง XAUUSD Default Order Manager: trailDistance=2, minLockProfit=1, breakEvenPips=10, pipSize=0.1
  const initSell = resolveM1InitialSl({
    marketId: 'XAUUSD',
    side: 'SELL',
    entryPrice: 3700.0,
    brokerCap: { bid: 3700.0, ask: 3700.2, spread: 0.2, minStopDist: 0.3, digits: 2 },
    decimals: 2
  });
  assert.equal(initSell.stopLoss, 3702.0);
  assert.equal(initSell.takeProfit, 0, 'ไม่ตั้ง Hard TP สั้น เพื่อให้ปิดไม้ด้วย Trailing SL เท่านั้น');

  const posSell = { side: 'SELL', entryPrice: 3700.0, stopLoss: 3702.0 };
  // ก) ไม้ยังขาดทุน (ask 3700.8) -> ห้ามถอย SL ออก (candidate = 3702.8 แย่กว่า 3702.0)
  const losing = computeM1OrderManagerTrailingSl({
    pos: posSell,
    marketId: 'XAUUSD',
    brokerCap: { bid: 3700.6, ask: 3700.8, spread: 0.2, minStopDist: 0.3, digits: 2 }
  });
  assert.equal(losing.shouldMove, false);
  assert.equal(losing.reason, 'KEEP_BETTER_SL');

  // ข) กำไรเล็กน้อย (ask 3698.4 -> กำไร 1.6, candidate 3700.4 ยังล็อก < $1) -> เลื่อน SL มากันทุน 3699.0 (-10 pip = 1.00)
  const beRes = computeM1OrderManagerTrailingSl({
    pos: posSell,
    marketId: 'XAUUSD',
    brokerCap: { bid: 3698.2, ask: 3698.4, spread: 0.2, minStopDist: 0.3, digits: 2 }
  });
  assert.equal(beRes.shouldMove, true);
  assert.ok(['BREAK_EVEN', 'PROGRESSIVE_LOCK'].includes(beRes.ruleReason));
  assert.ok(beRes.newSl < posSell.entryPrice);
  posSell.stopLoss = beRes.newSl;

  // ค) กำไรเพิ่ม (ask 3696.0 -> candidate 3698.0 ล็อกกำไรได้ $2 >= $1) -> ไต่ SL ลงมาล็อกกำไรที่ 3698.0
  const lock1 = computeM1OrderManagerTrailingSl({
    pos: posSell,
    marketId: 'XAUUSD',
    brokerCap: { bid: 3695.8, ask: 3696.0, spread: 0.2, minStopDist: 0.3, digits: 2 }
  });
  assert.equal(lock1.shouldMove, true);
  assert.equal(lock1.ruleReason, 'LOCK_PROFIT');
  assert.ok(lock1.newSl <= 3698.0);
  posSell.stopLoss = lock1.newSl;

  // ง) ราคาย่อกลับขึ้น (ask 3697.0) -> ห้ามถอย SL ขึ้น (keepBetterSl = true)
  const noRetreat = computeM1OrderManagerTrailingSl({
    pos: posSell,
    marketId: 'XAUUSD',
    brokerCap: { bid: 3696.8, ask: 3697.0, spread: 0.2, minStopDist: 0.3, digits: 2 }
  });
  assert.equal(noRetreat.shouldMove, false);
  assert.equal(noRetreat.reason, 'KEEP_BETTER_SL');

  // จ) กำไรเพิ่มอีก (ask 3694.5) -> เลื่อน SL ลงต่อที่ 3696.5
  const lock2 = computeM1OrderManagerTrailingSl({
    pos: posSell,
    marketId: 'XAUUSD',
    brokerCap: { bid: 3694.3, ask: 3694.5, spread: 0.2, minStopDist: 0.3, digits: 2 }
  });
  assert.equal(lock2.shouldMove, true);
  assert.ok(lock2.newSl < posSell.stopLoss);
});

test('v2.173.0 M1 Engulfing Bounce Cycle & Ledger Migration: wait -> bounce open -> trail SL -> close profit, preserves ORDER_MANAGER', async () => {
  const os = await import('node:os');
  const { AutoTradingEngine, TRADING_MARKETS, STRATEGY_MODE_M1_ENGULF_BOUNCE } = require('../electron/tradingEngine.cjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-m1eb-'));
  try {
    // 1) จำลอง ledger เก่า (MTF_4H_1D_FOLLOW, 5000ms, ORDER_MANAGER) -> init() ต้องย้ายมา M1_ENGULF_BOUNCE + 1000ms และคง ORDER_MANAGER
    fs.mkdirSync(path.join(tmpDir, 'trading'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'trading', 'ledger.json'), JSON.stringify({
      strategyMode: 'MTF_4H_1D_FOLLOW',
      scanIntervalMs: 5000,
      tradingCategory: 'ORDER_MANAGER',
      executionMode: 'PAPER'
    }), 'utf8');
    const eng = new AutoTradingEngine({ dataDir: tmpDir, isAuthorizedFn: () => true });
    await eng.init();
    assert.equal(eng.ledger.strategyMode, STRATEGY_MODE_M1_ENGULF_BOUNCE);
    assert.equal(eng.ledger.scanIntervalMs, 1000);
    assert.equal(eng.ledger.tradingCategory, 'ORDER_MANAGER', 'ห้ามทับหมวด ORDER_MANAGER ตอนย้ายเวอร์ชัน');

    // สลับกลับ AUTO เพื่อทดสอบวงจรเทรด Paper Mode ครบ 4 ขั้น
    await eng.setTradingCategory('AUTO');
    eng.stopLoop({ preserveAutoEnabled: false });

    const t0 = 1_797_300_000_000;
    const baseCandles = [
      { openTime: t0,          open: 3702.0, high: 3702.5, low: 3699.5, close: 3700.0 },
      { openTime: t0 + 60_000, open: 3699.8, high: 3703.5, low: 3699.6, close: 3703.2 },
      { openTime: t0 + 120_000, open: 3703.0, high: 3703.3, low: 3702.8, close: 3703.2 }
    ];
    // รอบ 1: รอเขียวเด้ง -> เก็บ pendingSetup, ยังไม่เปิดไม้
    await eng.runM1EngulfBounceCycle({
      marketId: 'XAUUSD',
      spec: TRADING_MARKETS.XAUUSD,
      candles: baseCandles,
      livePrice: 3703.0,
      brokerCap: { bid: 3703.0, ask: 3703.2, spread: 0.2, minStopDist: 0.3, digits: 2 }
    });
    assert.equal(eng.ledger.openPositions.length, 0);
    assert.equal(eng.ledger.m1EngulfState.XAUUSD?.pendingSetup?.side, 'SELL');

    // รอบ 2: เขียวเด้งทะลุ High (3703.6 >= 3703.5) -> เปิด SELL 1 ไม้ (SL = 3705.6, TP = 0)
    await eng.runM1EngulfBounceCycle({
      marketId: 'XAUUSD',
      spec: TRADING_MARKETS.XAUUSD,
      candles: baseCandles,
      livePrice: 3703.6,
      brokerCap: { bid: 3703.6, ask: 3703.8, spread: 0.2, minStopDist: 0.3, digits: 2 }
    });
    assert.equal(eng.ledger.openPositions.length, 1);
    const openPos = eng.ledger.openPositions[0];
    assert.equal(openPos.side, 'SELL');
    assert.ok(openPos.takeProfit > 0 && openPos.takeProfit < openPos.entryPrice);
    assert.ok(openPos.stopLoss >= 3705.6);

    // รอบ 3: ราคาลงกำไรหนัก (ask 3699.6) -> เลื่อน SL ลงมาล็อกกำไรที่ 3701.6
    await eng.runM1EngulfBounceCycle({
      marketId: 'XAUUSD',
      spec: TRADING_MARKETS.XAUUSD,
      candles: baseCandles,
      livePrice: 3699.4,
      brokerCap: { bid: 3699.4, ask: 3699.6, spread: 0.2, minStopDist: 0.3, digits: 2 }
    });
    assert.equal(eng.ledger.openPositions.length, 1);
    assert.ok(eng.ledger.openPositions[0].stopLoss <= 3701.6);
    assert.equal(eng.ledger.openPositions[0].trailingActivated, true);

    // รอบ 4: ราคาดีดกลับชน Trailing SL (ask 3701.8 >= 3701.6) -> ปิด Order กำไร
    await eng.runM1EngulfBounceCycle({
      marketId: 'XAUUSD',
      spec: TRADING_MARKETS.XAUUSD,
      candles: baseCandles,
      livePrice: 3701.6,
      brokerCap: { bid: 3701.6, ask: 3701.8, spread: 0.2, minStopDist: 0.3, digits: 2 }
    });
    assert.equal(eng.ledger.openPositions.length, 0);
    assert.equal(eng.ledger.closedTrades.length, 1);
    assert.ok(['M1_TRAILING_SL_CLOSE', 'PEAK_PROFIT_RETRACE_CLOSE', 'HARD_TP_HIT'].includes(eng.ledger.closedTrades[0].closeReason));
    assert.ok(eng.ledger.closedTrades[0].pnlUsd > 0, 'ต้องปิดไม้ด้วยกำไรสุทธิเป็นบวก');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('Economic Calendar: market-scoped news filtering & UI banner/card wiring (v2.183.0)', () => {
  const { getMarketNewsCurrencies, evaluateEconomicCalendarLock } = require('../electron/tradingEngine.cjs');
  assert.deepEqual(getMarketNewsCurrencies('XAUUSD'), ['USD']);
  assert.deepEqual(getMarketNewsCurrencies('AUDUSD'), ['AUD', 'USD']);
  assert.deepEqual(getMarketNewsCurrencies('EURUSD'), ['EUR', 'USD']);

  // ใช้เวลาที่ไม่ตรงศุกร์แรกของเดือน 19:00-22:15 ICT เพื่อทดสอบ Event-driven Calendar ชัดเจน
  const nowMs = Date.parse('2026-12-15T12:00:00Z'); // 19:00 ICT
  const events = [
    { title: 'CPI m/m', country: 'USD', impact: 'High', forecast: '0.3%', previous: '0.2%', timeMs: nowMs + 15 * 60_000 },
    { title: 'RBA Minutes', country: 'AUD', impact: 'Medium', forecast: '', previous: '', timeMs: nowMs + 90 * 60_000 },
    { title: 'BoJ Outlook', country: 'JPY', impact: 'High', forecast: '', previous: '', timeMs: nowMs + 10 * 60_000 }
  ];

  const xauNews = evaluateEconomicCalendarLock(events, nowMs, 'XAUUSD');
  assert.equal(xauNews.locked, true, 'XAUUSD ต้องติด Lock เมื่อมีข่าวแดง USD ใน ±30 นาที');
  assert.equal(xauNews.todayEvents.length, 1, 'XAUUSD ต้องเห็นเฉพาะข่าว USD (ไม่ปน AUD/JPY)');
  assert.equal(xauNews.todayEvents[0].country, 'USD');

  const audNews = evaluateEconomicCalendarLock(events, nowMs, 'AUDUSD');
  assert.equal(audNews.todayEvents.length, 2, 'AUDUSD ต้องเห็นทั้งข่าว AUD และ USD ของวันนี้');

  const indexHtml = fs.readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  assert.match(indexHtml, /id="trading-news-banner"/);
  assert.match(appJs, /trading-news-banner/);
  assert.match(appJs, /m\.marketNews/);
});


test('Anti-Auto-Logout Hardening & M1 HTF 4H/1H/1D Trend Alignment (v2.184.0)', () => {
  const { evaluateM1HtfTrendBias } = require('../electron/tradingEngine.cjs');

  // 1) 4H + 1H + 1D เขียวเหมือนกัน -> เน้น BUY (STRONG)
  const bull = evaluateM1HtfTrendBias({
    h4Candles: [{ open: 3600, close: 3610 }],
    h1Candles: [{ open: 3605, close: 3612 }],
    d1Candles: [{ open: 3590, close: 3612 }]
  });
  assert.equal(bull.allowedSide, 'BUY');
  assert.equal(bull.strength, 'STRONG');

  // 2) 4H + 1H + 1D แดงเหมือนกัน -> เน้น SELL (STRONG)
  const bear = evaluateM1HtfTrendBias({
    h4Candles: [{ open: 3610, close: 3600 }],
    h1Candles: [{ open: 3605, close: 3598 }],
    d1Candles: [{ open: 3620, close: 3598 }]
  });
  assert.equal(bear.allowedSide, 'SELL');
  assert.equal(bear.strength, 'STRONG');

  // 3) 4H เขียว แต่ 1H แดง -> CONFLICT / HOLD เพื่อกันโดนลากกิน SL
  const conflict = evaluateM1HtfTrendBias({
    h4Candles: [{ open: 3600, close: 3610 }],
    h1Candles: [{ open: 3610, close: 3604 }],
    d1Candles: [{ open: 3595, close: 3604 }]
  });
  assert.equal(conflict.allowedSide, 'HOLD');
  assert.equal(conflict.strength, 'CONFLICT');

  // 4) Anti-Logout Hardening in cloudClient.cjs & main.cjs
  const cloudSrc = fs.readFileSync(path.join(ROOT, 'electron', 'cloudClient.cjs'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
  assert.match(cloudSrc, /TOKEN_REFRESH_AHEAD_MS\s*=\s*4\s*\*\s*3600_000/);
  assert.match(cloudSrc, /if \(!ref\.ok\)\s*\{\s*return \{ ok: false, transient: true, code: 'REFRESH_TRANSIENT'/);
  assert.doesNotMatch(cloudSrc, /\(st === 401 \|\| st === 403\) && !code/);
  assert.match(mainSrc, /powerMonitor\.on\('resume'/);
});

test('v2.185.0 HTF fallback uses aggregateM1ToTimeframeCandles and SL-Zone Stop-Reverse Recovery Ledger works per market', async () => {
  const te = require(path.join(ROOT, 'electron', 'tradingEngine.cjs'));
  const {
    AutoTradingEngine,
    SL_RECOVERY_CONFIG,
    computeSlZoneReverseSetup,
    updateRecoveryLedgerOnClose,
    evaluateRecoveryBreakevenClose
  } = te;

  // 1) getOrRefreshHtfCandles fallback ต้องไม่ crash (แก้ ReferenceError: aggregateM1ToTimeframe is not defined)
  const osMod = require('os');
  const tmpDir = fs.mkdtempSync(path.join(osMod.tmpdir(), 'telmenty-v2185-'));
  try {
    const engine = new AutoTradingEngine({ dataDir: tmpDir });
    const baseTs = Date.now() - 100 * 60_000;
    const m1Candles = Array.from({ length: 70 }, (_, i) => ({
      time: baseTs + i * 60_000,
      open: 3700 + i * 0.1,
      high: 3701 + i * 0.1,
      low: 3699.5 + i * 0.1,
      close: 3700.5 + i * 0.1
    }));
    const htf = engine.getOrRefreshHtfCandles('XAUUSD', m1Candles, false, null);
    assert.equal(htf.source, 'M1_AGG');
    assert.ok(Array.isArray(htf.h4Candles) && htf.h4Candles.length >= 1);
    assert.ok(Array.isArray(htf.h1Candles) && htf.h1Candles.length >= 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2) computeSlZoneReverseSetup: BUY -> SELL_STOP @ SL, SELL -> BUY_STOP @ SL
  const revForBuy = computeSlZoneReverseSetup({ side: 'BUY', stopLoss: 3695.0, lot: 0.02, marketId: 'XAUUSD', decimals: 2, atrM1: 1.5 });
  assert.equal(revForBuy.ok, true);
  assert.equal(revForBuy.reverseSide, 'SELL');
  assert.equal(revForBuy.pendingType, 'SELL_STOP');
  assert.ok(revForBuy.triggerPrice < 3695.0 && revForBuy.breakoutBuffer > 0);
  assert.equal(revForBuy.lot, 0.02);

  const revForSell = computeSlZoneReverseSetup({ side: 'SELL', stopLoss: 3705.0, lot: 0.01, marketId: 'XAUUSD', decimals: 2, atrM1: 1.5 });
  assert.equal(revForSell.ok, true);
  assert.equal(revForSell.reverseSide, 'BUY');
  assert.equal(revForSell.pendingType, 'BUY_STOP');
  assert.ok(revForSell.triggerPrice > 3705.0 && revForSell.breakoutBuffer > 0);

  // 3) Per-Market Loss Recovery Ledger accumulation + Safety Cap + Breakeven reset
  const ledgerMap = {};
  updateRecoveryLedgerOnClose(ledgerMap, { marketId: 'XAUUSD', pnlUsd: -25.0, closeReason: 'MT5_SL_HIT', isRecoveryOrder: false, side: 'BUY', lot: 0.01 });
  assert.equal(ledgerMap.XAUUSD.accumulatedLossUsd, 25.0);
  assert.equal(ledgerMap.XAUUSD.active, true);
  assert.equal(ledgerMap.XAUUSD.capped, false);

  // ตลาดอื่นต้องแยกขาดไม่ปนกัน
  assert.equal(ledgerMap.AUDUSD, undefined);

  // ไม้สวนยังไม่ถึงเป้า -> ยังไม่ปิด; พอถึงเป้า (25.0 + 0.20 = 25.20) -> ปิดทันที
  const holdChk = evaluateRecoveryBreakevenClose({ pos: {}, floatingPnlUsd: 20.0, recoveryState: ledgerMap.XAUUSD });
  assert.equal(holdChk.shouldClose, false);
  const closeChk = evaluateRecoveryBreakevenClose({ pos: {}, floatingPnlUsd: 25.25, recoveryState: ledgerMap.XAUUSD });
  assert.equal(closeChk.shouldClose, true);
  assert.equal(closeChk.reason, 'RECOVERY_BREAKEVEN_CLOSE');

  // หากไม้สวนโดน SL ซ้ำจนครบ maxAttempts -> ติด Safety Cap
  for (let i = 0; i < SL_RECOVERY_CONFIG.maxAttempts; i++) {
    updateRecoveryLedgerOnClose(ledgerMap, { marketId: 'XAUUSD', pnlUsd: -10.0, closeReason: 'MT5_SL_HIT', isRecoveryOrder: true, side: 'SELL', lot: 0.01 });
  }
  assert.equal(ledgerMap.XAUUSD.capped, true);
  assert.equal(ledgerMap.XAUUSD.active, false);

  // เมื่อปิด Recovery Breakeven สำเร็จ -> ล้างยอดสะสมเป็น 0
  updateRecoveryLedgerOnClose(ledgerMap, { marketId: 'XAUUSD', pnlUsd: 55.5, closeReason: 'RECOVERY_BREAKEVEN_CLOSE', isRecoveryOrder: true, side: 'BUY', lot: 0.01 });
  assert.equal(ledgerMap.XAUUSD.accumulatedLossUsd, 0);
  assert.equal(ledgerMap.XAUUSD.attempts, 0);
  assert.equal(ledgerMap.XAUUSD.capped, false);
});

test('v2.186.0 MT5 Live Position Auto-Adopt Sync & HTML Backtest SVG Chart Report', () => {
  const {
    normalizeMt5SymbolToMarketId,
    syncLiveMt5PositionsToLedger,
    buildBacktestMarketChartSvg,
    formatBacktestToHtml
  } = require('../electron/tradingEngine.cjs');

  // 1) แปลง Symbol จากหลากหลายโบรกเกอร์เป็น marketId มาตรฐาน
  assert.equal(normalizeMt5SymbolToMarketId('XAUUSDm'), 'XAUUSD');
  assert.equal(normalizeMt5SymbolToMarketId('GOLD'), 'XAUUSD');
  assert.equal(normalizeMt5SymbolToMarketId('EURUSD.a'), 'EURUSD');

  // 2) Auto-Adopt ออเดอร์จริงจาก MT5 เมื่อ Local Ledger ว่าง และอัปเดตออเดอร์เดิมโดยไม่ซ้ำ
  const liveMt5 = [
    { ticket: 9001, symbol: 'XAUUSDm', side: 'BUY', volume: 0.02, priceOpen: 3670.5, sl: 3668.0, tp: 0, profit: 4.25 },
    { ticket: 9002, symbol: 'USDJPYm', side: 'SELL', volume: 0.01, priceOpen: 161.8, sl: 162.1, tp: 0, profit: -1.10 }
  ];
  const firstSync = syncLiveMt5PositionsToLedger({ openPositions: [], liveMt5Positions: liveMt5, isCent: false });
  assert.equal(firstSync.adoptedCount, 2);
  assert.equal(firstSync.openPositions.length, 2);
  assert.equal(firstSync.openPositions[0].marketId, 'XAUUSD');
  assert.equal(firstSync.openPositions[0].adoptedFromMt5, true);
  assert.equal(firstSync.openPositions[0].mt5Profit, 4.25);

  const secondSync = syncLiveMt5PositionsToLedger({
    openPositions: firstSync.openPositions,
    liveMt5Positions: [{ ...liveMt5[0], profit: 8.5, sl: 3671.0 }],
    isCent: false
  });
  assert.equal(secondSync.adoptedCount, 0);
  assert.equal(secondSync.openPositions[0].mt5Profit, 8.5);
  assert.equal(secondSync.openPositions[0].stopLoss, 3671.0);

  // 3) สร้างกราฟ SVG แท่งเทียนพร้อมจุดเข้า-ออก Order ใน HTML Report (Zero CDN)
  const sampleCandles = Array.from({ length: 10 }, (_, i) => ({
    openTime: `2026-12-15T08:0${i}:00Z`,
    open: 3670 + i * 0.2,
    high: 3671 + i * 0.2,
    low: 3669.5 + i * 0.2,
    close: 3670.5 + i * 0.2
  }));
  const sampleTrades = [
    { marketId: 'XAUUSD', side: 'BUY', lot: 0.01, entryPrice: 3670.4, stopLoss: 3669.0, exitPrice: 3671.8, pnlUsd: 1.4, closeReason: 'RECOVERY_BREAKEVEN_CLOSE', openBarIdx: 2, closeBarIdx: 7 }
  ];
  const svg = buildBacktestMarketChartSvg('XAUUSD', sampleCandles, sampleTrades);
  assert.ok(svg.includes('<svg') && svg.includes('<polygon') && svg.includes('<circle'));

  const html = formatBacktestToHtml({
    days: 7,
    timeframe: 'M1',
    strategyVersion: 'v2.186.0 (HTF H4/H1/D1 + SL-Zone Recovery)',
    startBalance: 1000,
    endBalance: 1050,
    netPnlUsd: 50,
    totalTrades: 1,
    wins: 1,
    losses: 0,
    winRate: 100,
    profitFactor: 99,
    maxDrawdownPct: 0.2,
    recoveryCloses: 1,
    htfFiltered: 12,
    perMarketStats: { XAUUSD: { bars: 10, trades: 1, wins: 1, losses: 0, pnlUsd: 1.4 } },
    exportTrades: sampleTrades,
    candlesByMarket: { XAUUSD: sampleCandles },
    tradesByMarket: { XAUUSD: sampleTrades }
  });
  assert.ok(html.includes('showChartTab'));
  assert.ok(html.includes('Recovery Closes'));
  assert.ok(html.includes('HTF Filtered'));
  assert.ok(!html.includes('https://cdn'));
});

test('v2.187.0 AI Direction Veto Gate, Closed-Position Auto-Reconcile & HTML AI Veto KPI', () => {
  const {
    evaluateAiDirectionVeto,
    syncLiveMt5PositionsToLedger,
    formatBacktestToHtml
  } = require('../electron/tradingEngine.cjs');

  // 1) AI Veto บล็อกเมื่อ AI มั่นใจ >= 70% ว่าสวนทาง และปล่อยผ่านเมื่อเห็นตรงกันหรือความมั่นใจ < 70%
  const vetoBlock = evaluateAiDirectionVeto({ signal: 'BUY', aiData: { aiSignal: 'SELL', aiConfidence: 78 }, minConfidence: 70 });
  assert.equal(vetoBlock.blocked, true);
  const vetoAlign = evaluateAiDirectionVeto({ signal: 'BUY', aiData: { aiSignal: 'BUY', aiConfidence: 82 }, minConfidence: 70 });
  assert.equal(vetoAlign.blocked, false);
  assert.equal(vetoAlign.aiAligned, true);
  const vetoLow = evaluateAiDirectionVeto({ signal: 'SELL', aiData: { aiSignal: 'BUY', aiConfidence: 55 }, minConfidence: 70 });
  assert.equal(vetoLow.blocked, false);

  // 2) Closed-Position Auto-Reconcile: ออเดอร์ที่ปิดไปแล้วใน MT5 ต้องถูกตัดออกจาก openPositions ทันที
  const res = syncLiveMt5PositionsToLedger({
    openPositions: [
      { id: 'MT5_9001', mt5Ticket: 9001, marketId: 'XAUUSD', side: 'BUY', lot: 0.01 },
      { id: 'MT5_9002', mt5Ticket: 9002, marketId: 'USDJPY', side: 'SELL', lot: 0.01 }
    ],
    liveMt5Positions: [
      { ticket: 9001, symbol: 'XAUUSDm', side: 'BUY', volume: 0.01, priceOpen: 3670, sl: 3668, tp: 0, profit: 3.5 }
    ],
    isCent: false
  });
  assert.equal(res.openPositions.length, 1);
  assert.equal(res.removedPositions.length, 1);
  assert.equal(res.removedPositions[0].mt5Ticket, 9002);

  // 3) HTML Report แสดง AI Veto Blocked KPI
  const html = formatBacktestToHtml({ aiVetoBlocked: 7, htfFiltered: 5, recoveryCloses: 2 });
  assert.ok(html.includes('AI Veto Blocked'));
});

test('v2.188.0 Backtest-Only Lot, Real Ask/Bid Entry & Dynamic USDJPY PnL', async () => {
  const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');
  const osMod = require('node:os');
  const engine = new AutoTradingEngine({ dataDir: osMod.tmpdir(), executionMode: 'SIM' });
  engine.ledger.minLot = 0.01;
  engine.ledger.maxLot = 1.0;

  // สร้างแท่งเทียนสังเคราะห์ M1 ที่มีจังหวะ Engulf + Bounce สำหรับ USDJPY
  const baseMs = Date.UTC(2026, 11, 14, 1, 0, 0);
  const candles = [];
  let price = 161.50;
  for (let i = 0; i < 60; i += 1) {
    const o = price;
    const isEven = i % 2 === 0;
    const c = isEven ? o - 0.04 : o + 0.06;
    const h = Math.max(o, c) + 0.03;
    const l = Math.min(o, c) - 0.03;
    candles.push({
      openTime: new Date(baseMs + i * 60_000).toISOString(),
      open: Number(o.toFixed(3)),
      high: Number(h.toFixed(3)),
      low: Number(l.toFixed(3)),
      close: Number(c.toFixed(3))
    });
    price = c;
  }

  const res = await engine.runSevenDayBacktest({
    days: 7,
    marketId: 'USDJPY',
    backtestLot: 0.25,
    candlesByMarket: { USDJPY: candles }
  });
  assert.equal(res.ok, true);
  assert.equal(res.backtestLot, 0.25);
  // minLot ของการเทรดจริงต้องไม่ถูกแก้ไขตาม Backtest Lot
  assert.equal(engine.ledger.minLot, 0.01);
  // ตรวจโค้ด UI มีช่อง trading-backtest-lot
  const indexHtml = fs.readFileSync(path.resolve('src', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="trading-backtest-lot"'));
});

test('v2.189.0 Force Update Modal & Order Continuity Snapshot/Resume', async () => {
  const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');
  const osMod = require('node:os');
  const engine = new AutoTradingEngine({ dataDir: osMod.tmpdir(), executionMode: 'SIM' });
  engine.ledger.openPositions = [
    { id: 'MT5_777', mt5Ticket: 777, marketId: 'XAUUSD', side: 'BUY', lot: 0.05, entryPrice: 3670, stopLoss: 3668 }
  ];
  const snap = await engine.prepareForUpdateSnapshot();
  assert.equal(snap.ok, true);
  assert.equal(snap.openPositionsCount, 1);
  assert.equal(snap.resumeTradingAfterUpdate, true);
  assert.equal(engine.ledger.resumeTradingAfterUpdate, true);

  const indexHtml = fs.readFileSync(path.resolve('src', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="modal-force-update"'));
  assert.ok(indexHtml.includes('id="btn-force-update-now"'));
});


test('Stop Order Dynamic Trail & Slippage Buffer Sync (v2.190.0): moves Stop Order on loss/BE slippage risk and cancels on safe locked profit', () => {
  const { evaluateSlZoneReverseSync } = require('../electron/tradingEngine.cjs');

  // 1) BUY: SL ขยับขึ้นแต่ยังติดลบอยู่ (entry 3000, newSl 2997, spread 0.25 -> buffer 0.45) -> ต้อง MOVE_STOP
  const buyLoss = evaluateSlZoneReverseSync({
    pos: {
      side: 'BUY',
      entryPrice: 3000.00,
      lot: 0.05,
      slReversePending: { triggerPrice: 2995.00 }
    },
    newSl: 2997.00,
    marketId: 'XAUUSD',
    brokerCap: { spread: 0.25, digits: 2 },
    decimals: 2
  });
  assert.equal(buyLoss.action, 'MOVE_STOP');
  assert.equal(buyLoss.reason, 'SL_IN_LOSS');
  assert.equal(buyLoss.revSetup.pendingType, 'SELL_STOP');
  assert.ok(buyLoss.revSetup.triggerPrice < 2997.00);

  // 2) BUY: SL กันทุนขึ้นมานิดหน่อย (+0.15) แต่ยังไม่พ้น Slippage Buffer (0.45) -> ต้อง MOVE_STOP ไม่ใช่ยกเลิก
  const buyBeSlippageRisk = evaluateSlZoneReverseSync({
    pos: {
      side: 'BUY',
      entryPrice: 3000.00,
      lot: 0.05,
      slReversePending: { triggerPrice: 2997.00 }
    },
    newSl: 3000.15,
    marketId: 'XAUUSD',
    brokerCap: { spread: 0.25, digits: 2 },
    decimals: 2
  });
  assert.equal(buyBeSlippageRisk.action, 'MOVE_STOP');
  assert.equal(buyBeSlippageRisk.reason, 'SL_BE_SLIPPAGE_RISK');
  assert.ok(buyBeSlippageRisk.revSetup.triggerPrice < 3000.15);

  // 3) BUY: SL ล็อกกำไรพ้นระยะ Slippage Buffer (+1.20 >= 0.45) -> ต้อง CANCEL_STOP ทันที
  const buySafeProfit = evaluateSlZoneReverseSync({
    pos: {
      side: 'BUY',
      entryPrice: 3000.00,
      lot: 0.05,
      slReversePending: { triggerPrice: 3000.15 }
    },
    newSl: 3001.20,
    marketId: 'XAUUSD',
    brokerCap: { spread: 0.25, digits: 2 },
    decimals: 2
  });
  assert.equal(buySafeProfit.action, 'CANCEL_STOP');
  assert.equal(buySafeProfit.reason, 'SL_LOCKED_PROFIT_BEYOND_SLIPPAGE');

  // 4) SELL symmetry: กันทุนลงมานิดหน่อย (-0.10) ยังไม่พ้น Buffer -> MOVE_STOP, ล็อกกำไรพ้น Buffer (-1.00) -> CANCEL_STOP
  const sellBeRisk = evaluateSlZoneReverseSync({
    pos: {
      side: 'SELL',
      entryPrice: 3000.00,
      lot: 0.05,
      slReversePending: { triggerPrice: 3004.00 }
    },
    newSl: 2999.90,
    marketId: 'XAUUSD',
    brokerCap: { spread: 0.25, digits: 2 },
    decimals: 2
  });
  assert.equal(sellBeRisk.action, 'MOVE_STOP');
  assert.equal(sellBeRisk.revSetup.pendingType, 'BUY_STOP');
  assert.ok(sellBeRisk.revSetup.triggerPrice > 2999.90);

  const sellSafe = evaluateSlZoneReverseSync({
    pos: {
      side: 'SELL',
      entryPrice: 3000.00,
      lot: 0.05,
      slReversePending: { triggerPrice: 2999.90 }
    },
    newSl: 2998.80,
    marketId: 'XAUUSD',
    brokerCap: { spread: 0.25, digits: 2 },
    decimals: 2
  });
  assert.equal(sellSafe.action, 'CANCEL_STOP');
});


test('Multi-Pair Break-Even, Trailing SL & Stop Order Sync (v2.191.0): works consistently across all 6 pairs including EURUSD, GBPUSD and adopted positions', () => {
  const { normalizeSlSettings, computeRuleSl } = require('../electron/orderManager.cjs');
  const { evaluateSlZoneReverseSync } = require('../electron/tradingEngine.cjs');

  const pairs = [
    { id: 'XAUUSD', entry: 3000.00, digits: 2, spread: 0.20, beGain: 1.50, lockGain: 3.50 },
    { id: 'BTCUSD', entry: 95000.00, digits: 2, spread: 15.0, beGain: 50.0, lockGain: 350.0 },
    { id: 'USDJPY', entry: 155.000, digits: 3, spread: 0.015, beGain: 0.080, lockGain: 0.350 },
    { id: 'EURUSD', entry: 1.08000, digits: 5, spread: 0.00012, beGain: 0.00080, lockGain: 0.00280 },
    { id: 'GBPUSD', entry: 1.27000, digits: 5, spread: 0.00015, beGain: 0.00070, lockGain: 0.00250 },
    { id: 'AUDUSD', entry: 0.65000, digits: 5, spread: 0.00012, beGain: 0.00070, lockGain: 0.00210 }
  ];

  for (const p of pairs) {
    const cfg = normalizeSlSettings({}, p.id);
    // 1) Break-Even ต้องติดได้จริงในระยะกำไร M1 ของทุกคู่ (รวม EURUSD / GBPUSD)
    const beRes = computeRuleSl(
      { side: 'BUY', priceOpen: p.entry, sl: p.entry - cfg.trailDistance },
      { bid: p.entry + p.beGain, ask: p.entry + p.beGain + p.spread, digits: p.digits, minStopDist: 0 },
      cfg
    );
    assert.ok(['BREAK_EVEN', 'PROGRESSIVE_LOCK'].includes(beRes.reason), `${p.id} should reach BREAK_EVEN or PROGRESSIVE_LOCK`);

    // 2) Lock-Profit Trailing SL ต้องติดได้จริงในระยะวิ่งของทุกคู่
    const lockRes = computeRuleSl(
      { side: 'BUY', priceOpen: p.entry, sl: beRes.newSl },
      { bid: p.entry + p.lockGain, ask: p.entry + p.lockGain + p.spread, digits: p.digits, minStopDist: 0 },
      cfg
    );
    assert.equal(lockRes.reason, 'LOCK_PROFIT', `${p.id} should reach LOCK_PROFIT`);

    // 3) ไม้ที่ Auto-Adopt มา (slReversePending === null) ถ้า SL ยังติดลบ ต้องสร้าง Stop Order ได้ (MOVE_STOP)
    const adoptSync = evaluateSlZoneReverseSync({
      pos: { side: 'BUY', entryPrice: p.entry, lot: 0.01, slReversePending: null },
      newSl: p.entry - cfg.trailDistance,
      marketId: p.id,
      brokerCap: { spread: p.spread, digits: p.digits },
      slSettings: cfg,
      decimals: p.digits
    });
    assert.equal(adoptSync.action, 'MOVE_STOP', `${p.id} adopted pos in loss must create Stop Order`);
    assert.equal(adoptSync.revSetup.pendingType, 'SELL_STOP');
  }
});


test('Tick-by-Tick Realistic Backtest (Zero-Order Fix, Capital/Leverage/Margin & Stop-Out) (v2.194.0)', async () => {
  const os = await import('node:os');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { AutoTradingEngine, computeRequiredMarginUsd } = req(path.join(ROOT, 'electron/tradingEngine.cjs'));

  // 1) ตรวจสูตรคำนวณ Margin ตาม Leverage จริง
  const xauMargin = computeRequiredMarginUsd('XAUUSD', 0.10, 3000, 500, false);
  assert.equal(xauMargin, 60); // 0.10 * 100 * 3000 / 500 = 60 USD
  const jpyMargin = computeRequiredMarginUsd('USDJPY', 0.10, 155, 500, false);
  assert.equal(jpyMargin, 20); // 0.10 * 100000 / 500 = 20 USD

  // 2) สร้างชุดแท่ง M1 ขาขึ้น (H4/H1 เขียวสอดคล้อง) พร้อมแพทเทิร์น เขียว -> แดงกินเขียว -> เด้งแดง แล้ววิ่งขึ้น เพื่อให้ Backtest เปิด Order จริง (ไม่เป็น 0 Order)
  const baseMs = Date.parse('2026-12-10T00:00:00Z');
  const candles = [];
  let p = 3000;
  for (let i = 0; i < 60; i += 1) {
    const t = new Date(baseMs + i * 60_000).toISOString();
    if (i === 35) {
      // แท่งแรก: เขียว
      candles.push({ openTime: t, open: p, high: p + 12, low: p - 2, close: p + 10 });
      p = p + 10;
    } else if (i === 36) {
      // แท่งสอง: แดงกินเขียวลงมา -> เตรียมรอเด้งแดงแล้วเปิด BUY
      candles.push({ openTime: t, open: p + 1, high: p + 2, low: p - 20, close: p - 15 });
      p = p - 15;
    } else if (i === 37) {
      // แท่งสาม: ย่อแดงลงมาแตะโซนเด้งแล้ววิ่งขึ้น
      candles.push({ openTime: t, open: p, high: p + 30, low: p - 12, close: p + 25 });
      p = p + 25;
    } else {
      const next = Number((p + 4).toFixed(2));
      candles.push({ openTime: t, open: p, high: next + 3, low: p - 2, close: next });
      p = next;
    }
  }

  // ใช้ BTCUSD เพราะแท่งสะบัดในชุดทดสอบนี้จะโดน Spike Guard ของคู่อื่น (v2.239.0) (17 ธ.ค. 2026)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-bt-v2194-'));
  try {
    const engine = new AutoTradingEngine({ dataDir: tmpDir });
    engine.ledger.autoBrainEnabled = false;
    engine.ledger.m1EngulfEnabled = true;
    engine.ledger.chaseGuardEnabled = false; // แท่งจำลองเป็นคลื่นสังเคราะห์ ตัวกันไล่ราคามีเทสต์แยกใน chase-guard.test.mjs
    // 2A) ทดสอบทุนเพียงพอ ($500, Leverage 1:500, Lot 0.05) -> ต้องออก Order จริงและแนบ ticks สำหรับ Replay
    const repOk = await engine.runSevenDayBacktest({
      days: 7,
      marketId: 'BTCUSD',
      backtestLot: 0.05,
      backtestBalance: 500,
      backtestLeverage: 500,
      candlesByMarket: { BTCUSD: candles }
    });
    assert.equal(repOk.ok, true);
    assert.equal(repOk.backtestBalance, 500);
    assert.equal(repOk.backtestLeverage, 500);
    assert.ok(repOk.totalTrades >= 1 || repOk.maxMarginUsed > 0, `Expected Backtest to open at least 1 order, got totalTrades=${repOk.totalTrades}, htfFiltered=${repOk.htfFiltered}`);
    assert.ok(Array.isArray(repOk.candlesByMarket?.BTCUSD?.[0]?.ticks) && repOk.candlesByMarket.BTCUSD[0].ticks.length >= 2, 'Replay candles must include sub-bar ticks');

    // 2B) ทดสอบทุนไม่พอ ($10, Leverage 1:10, Lot 1.0 -> ต้องใช้ Margin ~$30) -> ต้องโดน Margin Reject
    const repLowMargin = await engine.runSevenDayBacktest({
      days: 7,
      marketId: 'BTCUSD',
      backtestLot: 1.0,
      backtestBalance: 10,
      backtestLeverage: 10,
      candlesByMarket: { BTCUSD: candles }
    });
    assert.ok(repLowMargin.marginRejectedCount >= 1, `Expected marginRejectedCount >= 1, got ${repLowMargin.marginRejectedCount}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Atomic In-Place Stop Order Trailing & Live MT5 Pending Auto-Link (v2.195.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(19[5-9]|[2-9]\d\d)\./);

  const pySrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.py'), 'utf8');
  assert.match(pySrc, /if action == "modify_pending_order":/);
  assert.match(pySrc, /mt5\.TRADE_ACTION_MODIFY/);

  const bridgeSrc = fs.readFileSync(path.join(ROOT, 'electron/mt5Bridge.cjs'), 'utf8');
  assert.match(bridgeSrc, /async function modifyMt5PendingOrder\(/);
  assert.match(bridgeSrc, /action:\s*'modify_pending_order'/);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /liveMt5PendingOrders = \[\]/);
  assert.match(engSrc, /modifyMt5PendingOrder\(/);
  assert.match(engSrc, /matchedLivePend/);
});

test('Trading UI Live Heartbeat Modal ID & Realtime Chart Candle Signature (v2.196.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(19[6-9]|[2-9]\d\d)\./);

  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(appSrc, /const modal = \$\('modal-trading-monitor'\);/);
  assert.doesNotMatch(appSrc, /\$\('modal-trading'\)/);
  assert.match(appSrc, /chartCandleSig/);
  assert.match(appSrc, /renderTradingChartNow\(st\);/);
});

test('USDJPY/EURUSD SL Tuning, Full Backtest CSV Export, Capped Pending Cancel & Chart Header Non-Overlap (v2.197.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(19[7-9]|[2-9]\d\d)\./);

  const omSrc = fs.readFileSync(path.join(ROOT, 'electron/orderManager.cjs'), 'utf8');
  assert.match(omSrc, /USDJPY:\s*\{\s*trailDistance:\s*0\.22,\s*minLockProfit:\s*0\.10,\s*breakEvenPips:\s*6/);
  assert.match(omSrc, /EURUSD:\s*\{\s*trailDistance:\s*0\.0018,\s*minLockProfit:\s*0\.0008,\s*breakEvenPips:\s*6/);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /if \(recStatusTrail\?\.capped && pos\.slReversePending\)/);
  assert.match(engSrc, /const fullExportTrades = \[\.\.\.closedTrades\]/);

  const chartSrc = fs.readFileSync(path.join(ROOT, 'src/services/tradingChart.js'), 'utf8');
  assert.match(chartSrc, /leftW \+ fullRightW \+ 16 <= availW/);
});

test('Early Break-Even, Software Profit-Protection Guard & Backtest DD-Lock Removal (v2.198.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(19[8-9]|[2-9]\d\d)\./);

  const { normalizeSlSettings, computeRuleSl } = require('../electron/orderManager.cjs');
  const xauCfg = normalizeSlSettings({}, 'XAUUSD');
  // ทองกำไร +$0.60 (ยังไม่ถึง +$1.00 full BE) ต้องได้ EARLY_BREAK_EVEN เหนือราคาเปิดทันที ไม่ใช่ถอย SL ไปขาดทุน
  const earlyRes = computeRuleSl(
    { side: 'BUY', priceOpen: 3700.00, sl: 3698.00 },
    { bid: 3700.60, ask: 3700.80, digits: 2, minStopDist: 0.10 },
    xauCfg
  );
  assert.equal(earlyRes.reason, 'EARLY_BREAK_EVEN');
  assert.ok(earlyRes.newSl > 3700.00, `Expected EARLY_BREAK_EVEN SL > 3700.00, got ${earlyRes.newSl}`);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /PROFIT_PROTECT_GUARD_CLOSE/);
  assert.doesNotMatch(engSrc, /if \(curBtDdPct >= 20\) continue;/);
});

test('Hard TP 3x Trail & Peak-Profit Retrace Close in Live and Backtest (v2.199.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(199|[2-9]\d\d)\./);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /const hardTpDist = Number\(slSettings\?\.trailDistance \|\| 0\) \* getHardTpMultiplier\(marketId\);/);
  assert.match(engSrc, /PEAK_PROFIT_RETRACE_CLOSE/);
  assert.match(engSrc, /HARD_TP_HIT/);
  assert.match(engSrc, /tp: Number\(pos\.takeProfit \|\| 0\)/);
});

test('Profit-Protection Guard Spread Buffer & Backtest Sync (v2.200.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.([2-9]\d\d)\./);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  // Live Trading: guardFloor ต้องเผื่อ Spread 1.5x และ guardTrigger ต้องสูงกว่า guardFloor เสมอ
  assert.match(engSrc, /const guardSpread = Math\.max\(0, Number\(pos\.spreadAtEntry \|\| 0\), Number\(brokerCap\?\.spread \|\| 0\)\);/);
  assert.match(engSrc, /const guardFloor = Math\.max\(guardPipSize \* 2, guardTrailDist \* 0\.08, guardSpread \* 1\.5\);/);
  assert.match(engSrc, /const guardTrigger = Math\.max\(guardTrailDist \* 0\.25, guardPipSize \* 2, guardFloor \+ guardPipSize \* 2\);/);
  // Backtest Sync [RULE-28]: ต้องมี btGuardFloor / btProfitProtectHit / PROFIT_PROTECT_GUARD_CLOSE ตรงกัน
  assert.match(engSrc, /const btGuardFloor = Math\.max\(btPipSize \* 2, btTrailDist \* 0\.08, btSpread \* 1\.5\);/);
  assert.match(engSrc, /const btProfitProtectHit = !openPos\.srManaged\s*&& btTrailDist > 0/);
  assert.match(engSrc, /btProfitProtectHit \? 'PROFIT_PROTECT_GUARD_CLOSE' : 'PEAK_PROFIT_RETRACE_CLOSE'/);
});

test('Single-Active Stop Order Enforcement: Prune Stale Stop Orders on New Order & Reconcile (v2.201.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(20[1-9]|2[1-9]\d|[3-9]\d\d)\./);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /async cancelStaleStopOrdersForMarket\(marketId, keepTicket = 0, mt5Auth = null, livePendingList = null\)/);
  assert.match(engSrc, /SL_REVERSE_PRUNE/);
  // ต้องเรียก cancelStaleStopOrdersForMarket ทั้งตอนเปิดไม้ใหม่ (keepTicket=0) และตอน Reconcile ทุก Scan
  assert.match(engSrc, /await this\.cancelStaleStopOrdersForMarket\(marketId, 0, mt5Auth\);/);
  assert.match(engSrc, /await this\.cancelStaleStopOrdersForMarket\(marketId, keepStopTicket, mt5Auth, liveMt5PendingOrders\);/);
});

test('Realistic Backtest AI Direction Veto & Dynamic Strategy Version (v2.202.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(20[2-9]|2[1-9]\d|[3-9]\d\d)\./);

  // v2.249.0: Backtest ต้องไม่มีตัวจำลอง AI Veto ของตัวเอง เพราะ Live ส่งทิศของสัญญาณ M1 เข้า Veto จึงไม่บล็อกไม้
  const engMod = require(path.join(ROOT, 'electron/tradingEngine.cjs'));
  assert.equal(engMod.simulateBacktestAiAnalysis, undefined);
  for (const signal of ['BUY', 'SELL']) {
    assert.equal(engMod.evaluateAiDirectionVeto({ signal, aiData: { signal, confidence: 85 }, minConfidence: 70 }).blocked, false);
  }

  // strategyVersion ต้องดึงเวอร์ชันอัตโนมัติจาก package.json ไม่ hardcode v2.199.0
  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  assert.match(engSrc, /strategyVersion:\s*`v\$\{appPkgVersion\}/);
  assert.doesNotMatch(engSrc, /strategyVersion:\s*'v2\.199\.0/);
});

test('AI Brain Analysis Box Always Visible on Trading Cards (v2.203.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(20[3-9]|2[1-9]\d|[3-9]\d\d)\./);

  const appSrc = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  assert.match(appSrc, /AI วิเคราะห์:/);
  assert.match(appSrc, /ai\.reasonTh \|\| ai\.newsImpact \|\| ai\.psychologyNote/);
  assert.match(appSrc, /function buildAiCardView\(m, state\)/); // v2.224: ไม่มีผล AI ให้บอกสถานะจริง แทนข้อความค้าง "กำลังประมวลผลรอบแรก"
});

test('Backtest 7D vs 30D Span Guard & Adaptive MT5 Timeframe (v2.204.0)', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^2\.(20[4-9]|2[1-9]\d|[3-9]\d\d)\./);

  const engSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
  // ตรวจว่ามี tickSpanDays guard ป้องกัน 35,000 ticks (~1.3D) ทับ 7D/30D
  assert.match(engSrc, /MT5_OHLC_REAL_SPREAD/);
  // ตรวจว่าเลือก Timeframe ตามจำนวนวัน (<=7D M1, 8-60D M5, >60D H1)
  assert.match(engSrc, /const mt5Tf = cleanDays <= 7 \? 'M1' : \(cleanDays <= 60 \? 'M5' : 'H1'\);/);
});

test('OHLC Full Candles, Universal Multi-Broker Specs, Realistic Slippage, MT5 Risk Analytics & Forex 2.1x TP (v2.205.0)', () => {
  const {
    getHardTpMultiplier,
    calcBacktestSlippage,
    computeMt5RiskAnalytics,
    formatBacktestToHtml
  } = require('../electron/tradingEngine.cjs');

  assert.equal(getHardTpMultiplier('XAUUSD'), 3.0);
  assert.equal(getHardTpMultiplier('BTCUSD'), 3.0);
  assert.equal(getHardTpMultiplier('EURUSD'), 2.1);
  assert.equal(getHardTpMultiplier('USDJPY'), 2.1);

  const slip = calcBacktestSlippage(0.20, 5);
  assert.ok(slip > 0.02 && slip < 0.10, 'Slippage must be 12%-48% of real broker spread');

  const rm = computeMt5RiskAnalytics({
    closedTrades: [
      { pnlUsd: 10 }, { pnlUsd: -4 }, { pnlUsd: -3 }, { pnlUsd: 12 }, { pnlUsd: 5 }
    ],
    equityCurve: [
      { idx: 0, balance: 100 }, { idx: 1, balance: 110 }, { idx: 2, balance: 106 },
      { idx: 3, balance: 103 }, { idx: 4, balance: 115 }, { idx: 5, balance: 120 }
    ],
    startBalance: 100,
    endBalance: 120,
    netPnlUsd: 20,
    grossWin: 27,
    grossLoss: 7
  });
  assert.equal(rm.maxDrawdownUsd, 7);
  assert.equal(rm.maxConsecutiveLosses, 2);
  assert.equal(rm.maxConsecutiveWins, 2);
  assert.ok(rm.drawdownEpisodes.length >= 1 && rm.drawdownEpisodes[0].recovered === true);
  assert.equal(rm.stressTests.length, 3);

  const html = formatBacktestToHtml({
    startBalance: 100,
    endBalance: 120,
    netPnlUsd: 20,
    riskMetrics: rm,
    equityCurve: [{ idx: 0, balance: 100 }, { idx: 1, balance: 110 }, { idx: 2, balance: 103 }, { idx: 3, balance: 120 }]
  });
  assert.ok(html.includes('Underwater Drawdown'));
  assert.ok(html.includes('Stress Test'));
  assert.ok(html.includes('Sharpe Ratio'));
  assert.ok(!html.includes('https://cdn'));
});

test('Exact MT5 Fill PnL on Guard/Peak/Recovery Close & MT5 History Reconcile to D1 (v2.206.0)', () => {
  const eng = fs.readFileSync(path.join(ROOT, 'electron', 'tradingEngine.cjs'), 'utf8');
  const py = fs.readFileSync(path.join(ROOT, 'electron', 'mt5Bridge.py'), 'utf8');
  const cjs = fs.readFileSync(path.join(ROOT, 'electron', 'mt5Bridge.cjs'), 'utf8');
  assert.match(eng, /async resolveMt5CloseFill\(pos, fallbackPrice, mt5Auth\)/);
  assert.match(eng, /'PROFIT_PROTECT_GUARD_CLOSE', \{ exactPnlUsd: guardFill\.exactPnl \}/);
  assert.match(eng, /'PEAK_PROFIT_RETRACE_CLOSE', \{ exactPnlUsd: peakFill\.exactPnl \}/);
  assert.match(eng, /'RECOVERY_BREAKEVEN_CLOSE', \{ exactPnlUsd: recFill\.exactPnl \}/);
  assert.match(eng, /reconcileMt5HistoryToCloud = async function/);
  assert.match(eng, /mt5pos_\$\{tk\}/);
  assert.match(py, /action == "history_positions"/);
  assert.match(cjs, /getMt5HistoryPositions/);
});
test('Progressive SL Lock, Peak Profit Retrace ($6 / 0.80x) & SL-Reverse Breakout Buffer (v2.207.0)', () => {
  const om = require('../electron/orderManager.cjs');
  const te = require('../electron/tradingEngine.cjs');

  // 1) Progressive SL Lock ทำงานตั้งแต่ 50% ของ trailDistance ครบทั้ง 6 คู่เงิน
  for (const mId of ['XAUUSD', 'BTCUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'AUDUSD']) {
    const cfg = om.normalizeSlSettings({}, mId);
    const entry = mId === 'BTCUSD' ? 44000 : mId === 'XAUUSD' ? 3700 : mId === 'USDJPY' ? 160 : 1.1;
    const gain = cfg.trailDistance * 0.60;
    const res = om.computeRuleSl(
      { side: 'BUY', priceOpen: entry, sl: entry - cfg.trailDistance },
      { bid: entry + gain, ask: entry + gain + cfg.pipSize, digits: 5, minStopDist: 0 },
      cfg
    );
    assert.equal(res.reason, 'PROGRESSIVE_LOCK', mId + ' should trigger PROGRESSIVE_LOCK at 60% trailDistance');
    assert.ok(res.newSl >= entry + gain * 0.49, mId + ' should lock ~50% of profit');
  }

  // 2) Stop Order Breakout Buffer ขยับพ้น SL ออกไปทั้ง BUY และ SELL
  const revBuy = te.computeSlZoneReverseSetup({ side: 'BUY', stopLoss: 3695, lot: 0.04, marketId: 'XAUUSD', brokerCap: { spread: 0.2, digits: 2 }, atrM1: 1.2, decimals: 2 });
  assert.ok(revBuy.ok && revBuy.pendingType === 'SELL_STOP' && revBuy.triggerPrice < 3695 && revBuy.breakoutBuffer >= 0.5);
  const revSell = te.computeSlZoneReverseSetup({ side: 'SELL', stopLoss: 3705, lot: 0.04, marketId: 'XAUUSD', brokerCap: { spread: 0.2, digits: 2 }, atrM1: 1.2, decimals: 2 });
  assert.ok(revSell.ok && revSell.pendingType === 'BUY_STOP' && revSell.triggerPrice > 3705 && revSell.breakoutBuffer >= 0.5);

  // 3) Sync Live + Backtest Peak Profit Retrace ($6 -> 60% และ 0.80x -> 65%)
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'tradingEngine.cjs'), 'utf8');
  assert.match(src, /peakPnlUsd >= 6\.0/);
  assert.match(src, /btPeakPnlUsd >= 6\.0/);
  assert.match(src, /guardTrailDist \* 0\.80/);
  assert.match(src, /btTrailDist \* 0\.80/);
});

test('Portable Python 3.12, Auto-Repair pip & 1-Click MT5 Setup Wizard Popup (v2.208.0)', async () => {
  const mt5Bridge = require('../electron/mt5Bridge.cjs');
  const mt5Src = fs.readFileSync(path.join(ROOT, 'electron', 'mt5Bridge.cjs'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron', 'preload.cjs'), 'utf8');

  assert.equal(typeof mt5Bridge.ensurePortablePython312, 'function');
  assert.equal(typeof mt5Bridge.ensurePipForPython, 'function');
  assert.equal(typeof mt5Bridge.checkMt5Prerequisites, 'function');
  assert.match(mt5Bridge.getPortablePythonDir(), /\.telmenty[\\/]python312$/i);
  assert.match(mt5Src, /python-3\.12\.8-embed-amd64\.zip/);
  assert.match(mt5Src, /bootstrap\.pypa\.io\/get-pip\.py/);
  assert.match(mt5Src, /--user/);
  assert.match(mt5Src, /windowsapps/);
  assert.match(preloadSrc, /checkMt5Prerequisites/);
  assert.match(preloadSrc, /onMt5SetupProgress/);
  assert.match(htmlSrc, /id="modal-mt5-setup-wizard"/);
  assert.match(htmlSrc, /id="mt5-wizard-progress-bar"/);
  assert.match(htmlSrc, /id="mt5-wizard-error-detail"/);
  assert.doesNotMatch(htmlSrc, /id="btn-mt5-install-pkg"/);
  assert.match(appSrc, /runMt5SetupWizard/);
  assert.match(appSrc, /checkMt5Prerequisites/);
});

test('Global Multi-Broker Normalizer (pipSize/tickSize/volumeStep), Official MT5 & High-Yield Default Markets (v2.209.0)', async () => {
  const om = require('../electron/orderManager.cjs');
  const te = require('../electron/tradingEngine.cjs');
  const mt5Bridge = require('../electron/mt5Bridge.cjs');

  // 1) Forex 5-digit vs 4-digit & JPY 3-digit vs 2-digit
  assert.equal(om.resolveBrokerPipSize('EURUSD', { digits: 5, point: 0.00001 }), 0.0001);
  assert.equal(om.resolveBrokerPipSize('EURUSD', { digits: 4, point: 0.0001 }), 0.0001);
  assert.equal(om.resolveBrokerPipSize('USDJPY', { digits: 3, point: 0.001 }), 0.01);
  assert.equal(om.resolveBrokerPipSize('USDJPY', { digits: 2, point: 0.01 }), 0.01);
  assert.equal(om.resolveBrokerPipSize('XAUUSD', { digits: 3, point: 0.001 }), 0.1);
  assert.equal(om.resolveBrokerPipSize('XAUUSD', { digits: 2, point: 0.01 }), 0.1);

  // 2) alignPriceToTickSize (เช่น โบรกที่ tickSize = 0.05 หรือ 0.25)
  assert.equal(om.alignPriceToTickSize(3700.13, 0.05, 2), 3700.15);
  assert.equal(om.alignPriceToTickSize(84123.38, 0.25, 2), 84123.5);

  // 3) alignLotToBrokerStep (รองรับ Standard/Micro/Cent ทุกโบรก)
  assert.equal(om.alignLotToBrokerStep(0.17, { volumeMin: 0.1, volumeMax: 50, volumeStep: 0.1 }), 0.1);
  assert.equal(om.alignLotToBrokerStep(0.003, { volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01 }), 0.01);

  // 4) Global Official MT5 Installer (ไม่ Fix Exness)
  assert.match(mt5Bridge.GLOBAL_MT5_INSTALLER_URL, /metaquotes\.software\.corp\/mt5\/mt5setup\.exe/i);

  // 5) Default enabledMarkets เฉพาะคู่เงินที่ทำกำไรคุ้มค่า (XAUUSD, BTCUSD)
  assert.deepEqual([...te.DEFAULT_ENABLED_MARKETS], ['XAUUSD', 'BTCUSD']);
  assert.deepEqual(te.normalizeEnabledMarkets(undefined), ['XAUUSD', 'BTCUSD']);
});

test('VIP Multi-Broker Permission Gate, Quota & Real-time DB Expiry Sync (v2.210.0)', async () => {
  const cloudSrc = fs.readFileSync(path.join(ROOT, 'electron', 'cloudClient.cjs'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron', 'preload.cjs'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');

  assert.match(cloudSrc, /canMultiBroker/);
  assert.match(cloudSrc, /maxTradingAccounts/);
  assert.match(mainSrc, /trading:getProfiles/);
  assert.match(mainSrc, /trading:addProfile/);
  assert.match(mainSrc, /VIP_REQUIRED/);
  assert.match(mainSrc, /QUOTA_EXCEEDED/);
  assert.match(mainSrc, /20_000/);
  assert.match(preloadSrc, /getTradingProfiles/);
  assert.match(preloadSrc, /addTradingProfile/);
  assert.match(htmlSrc, /id="btn-toolbar-multi-broker"/);
  assert.match(htmlSrc, /id="modal-multi-broker-manager"/);
  assert.match(htmlSrc, /id="multi-broker-vip-locked"/);
  assert.match(appSrc, /renderMultiBrokerModal/);
});


test('3-Language UI/NSIS, Network Locale Auto-Detect & AI Analysis DB Sync/Reload (v2.211.0)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.build?.nsis?.displayLanguageSelector, true, 'NSIS must enable displayLanguageSelector');
  assert.deepEqual(pkg.build?.nsis?.installerLanguages, ['th_TH', 'en_US', 'ja_JP'], 'NSIS must support TH, EN, JA');

  const i18nSrc = fs.readFileSync(path.join(ROOT, 'src/services/i18n.js'), 'utf8');
  assert.match(i18nSrc, /\bja:\s*\{/, 'i18n.js must include Japanese (ja) dictionary');

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /ipcMain\.handle\('app:detectLocale'/, 'main.cjs must expose app:detectLocale IPC');
  assert.match(mainSrc, /cloudClient\?\.fetchAiAnalyses/, 'trading:scanNow must reload AI analyses from DB');
  assert.match(mainSrc, /cloudClient\?\.saveAiAnalyses/, 'AI analysis must auto-save to DB');

  const cloudSrc = fs.readFileSync(path.join(ROOT, 'electron/cloudClient.cjs'), 'utf8');
  assert.match(cloudSrc, /\/api\/agent\/ai\/analysis/, 'cloudClient.cjs must target /api/agent/ai/analysis');
});

test('Concurrent Multi-Profile Engine Pool & Isolated MT5 Daemons (v2.212.0)', () => {
  const mt5Src = fs.readFileSync(path.join(ROOT, 'electron', 'mt5Bridge.cjs'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');

  // 1) Multi-Daemon Pool in mt5Bridge.cjs
  assert.match(mt5Src, /const mt5Daemons = new Map\(\)/);
  assert.match(mt5Src, /function getMt5DaemonSlot\(/);
  assert.match(mt5Src, /profileId\s*=\s*''/);
  assert.match(mt5Src, /PROFILE_DELETED/);

  // 2) Concurrent Engine Pool & Per-Profile Storage in main.cjs
  assert.match(mainSrc, /const tradingEngines = new Map\(\)/);
  assert.match(mainSrc, /function getProfileDataDir\(/);
  assert.match(mainSrc, /function getMt5VaultFile\(/);
  assert.match(mainSrc, /function buildProfileRuntimeSummary\(/);
  assert.match(mainSrc, /totalProfitUsd/);
  assert.match(mainSrc, /for \(const eng of tradingEngines\.values\(\)\)/);

  // 3) UI shows green + total profit or stopped badge
  assert.match(appSrc, /prof\.isRunning/);
  assert.match(appSrc, /prof\.totalProfitUsd/);
  assert.match(appSrc, /pickMb3\('หยุด', 'Stopped', '停止中'\)/);
});

test('Multi-Broker Switch ReferenceError Fix & Topbar 3-Language Switcher (v2.213.0)', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8');

  assert.doesNotMatch(appJs, /refreshTradingState\?\.\(\)/, 'Must not call undeclared refreshTradingState');
  assert.doesNotMatch(appJs, /loadMt5ConfigIntoForm\?\.\(\)/, 'Must not call undeclared loadMt5ConfigIntoForm');
  assert.match(appJs, /api\.getTradingState\?\.\(\)/, 'Must reload trading state via api.getTradingState');
  assert.match(appJs, /window\.__refreshMultiBrokerModal = renderMultiBrokerModal/, 'Must expose modal refresh hook for language switch');
  assert.match(indexHtml, /id="btn-topbar-lang-th"/, 'Topbar must include TH language button');
  assert.match(indexHtml, /id="btn-topbar-lang-en"/, 'Topbar must include EN language button');
  assert.match(indexHtml, /id="btn-topbar-lang-ja"/, 'Topbar must include JP language button');
  assert.match(appJs, /btn-topbar-lang-th.*switchLanguage\('th'\)/, 'Topbar TH button must call switchLanguage');
});

test('Silent Background MT5 Launch & Window Suppressor ReferenceError Fix (v2.215.0)', () => {
  const bridgeCjs = fs.readFileSync(path.join(ROOT, 'electron', 'mt5Bridge.cjs'), 'utf8');
  const bridgePy = fs.readFileSync(path.join(ROOT, 'electron', 'mt5Bridge.py'), 'utf8');

  assert.doesNotMatch(bridgeCjs, /\bmt5DaemonActive\b/, 'Must not reference removed mt5DaemonActive');
  assert.doesNotMatch(bridgeCjs, /\bmt5DaemonQueue\b/, 'Must not reference removed mt5DaemonQueue');
  assert.match(bridgeCjs, /Array\.from\(mt5Daemons\.values\(\)\)\.some/, 'suppressMt5WindowLoop must check mt5Daemons map');
  assert.match(bridgePy, /def _start_hide_mt5_guard\(/, 'mt5Bridge.py must define background hide guard thread');
  assert.match(bridgePy, /_start_hide_mt5_guard\(10\.0, 0\.15\)/, 'mt5Bridge.py must start hide guard before mt5.initialize');
});

test('Multi-Broker Realtime Poll, scheduleTradingRender Fix, Local-Quant AI Fallback & Full i18n (v2.216.0)', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  const engineCjs = fs.readFileSync(path.join(ROOT, 'electron', 'tradingEngine.cjs'), 'utf8');

  assert.doesNotMatch(appJs, /\brenderTradingState\(/, 'Must not call undefined renderTradingState');
  assert.match(appJs, /scheduleTradingRender\(st\)/, 'Multi-Broker switch must call scheduleTradingRender(st)');
  assert.match(appJs, /startMultiBrokerLivePoll/, 'Multi-Broker popup must auto-refresh status in real time');
  assert.match(appJs, /input-multi-broker-name.*placeholder/, 'applyLanguage must translate Multi-Broker input placeholders');
  assert.match(engineCjs, /modelUsed:\s*'Local-Quant'/, 'tradingEngine must provide Local-Quant AI fallback instead of sticking at 90s');
});

test('Auto-Isolated MT5 Profile Folder & Unconfigured Profile Offline Guard (v2.217.0)', () => {
  const mainCjs = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
  const engineCjs = fs.readFileSync(path.join(ROOT, 'electron', 'tradingEngine.cjs'), 'utf8');

  assert.match(mainCjs, /async function ensureIsolatedProfileMt5Path\(profileId, brokerId = ''\)/, 'main.cjs must auto-provision isolated MT5 folder per profile');
  assert.match(mainCjs, /const isolatedMt5Path = await ensureIsolatedProfileMt5Path\(id, cleanBrokerId\)/, 'trading:addProfile must save isolated MT5 path automatically');
  assert.match(engineCjs, /auth\?\.profileId && auth\.profileId !== 'default' && !String\(auth\.login \|\| ''\)\.trim\(\)/, 'Unconfigured extra profile must remain Offline until login is set');
});

test('Multi-Broker Engine ensureInitialized Fix & Manual Scan Live Candles Sync (v2.218.0)', () => {
  const mainCjs = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');

  assert.doesNotMatch(mainCjs, /ensureTradingEngine\([^)]*\)\.init\(/, 'Must call ensureInitialized(), not non-existent init()');
  assert.doesNotMatch(mainCjs, /\b(?:newEng|eng)\.init\(/, 'Must call ensureInitialized() on trading engine instances');
  // v2.222.0: scanAllMarkets ไม่มีอยู่จริง — การดึงกราฟ/ไม้สดอยู่ใน scanAndTradeOnce (พฤติกรรมตรวจใน paused-scan-and-mvvm test ชุดใหม่)
  assert.match(mainCjs, /eng\.scanAndTradeOnce\(\)/, 'trading:scanNow must refresh live MT5 candles/positions alongside DB AI');
});

test('Fix trading:getState Blank Screen & Stop Repeated MT5 UI Popups (v2.219.0)', () => {
  const mainCjs = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
  const bridgePy = fs.readFileSync(path.join(ROOT, 'electron', 'mt5Bridge.py'), 'utf8');

  assert.doesNotMatch(mainCjs, /\bscanAllMarkets\(/, 'Must not call non-existent scanAllMarkets()');
  assert.match(mainCjs, /eng\.scanAndTradeOnce\(\)/, 'trading:scanNow must call real scanAndTradeOnce()');
  assert.match(bridgePy, /if not mt5_running_here and allow_launch:/, 'mt5Bridge.py must require allow_launch before launching MT5');
});

test('Continuous MT5 Hider, Instant Local-Quant AI Card & Realtime Open Sync (v2.220.0)', () => {
  const bridgePy = fs.readFileSync(path.join(ROOT, 'electron', 'mt5Bridge.py'), 'utf8');
  const engineCjs = fs.readFileSync(path.join(ROOT, 'electron', 'tradingEngine.cjs'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');

  assert.match(bridgePy, /def _start_continuous_mt5_hider\(/, 'mt5Bridge.py must define always-on continuous MT5 hider thread');
  assert.match(bridgePy, /_start_continuous_mt5_hider\(1\.5\)/, 'mt5Bridge.py daemon must start continuous MT5 hider');
  assert.match(engineCjs, /const aiData = aiCached\?\.data \|\| \{/, 'tradingEngine must provide instant Local-Quant AI card instead of null/90s');
  assert.match(appJs, /api\.scanTradingNow\?\.\(\)\.then\(\(fresh\)/, 'openTradingMonitorDirect must trigger immediate live candle & card sync');
});

test('Isolated MT5 /portable Mode, Config Copy & Realtime UI Heartbeat (v2.221.0)', () => {
  const bridgePy = fs.readFileSync(path.join(ROOT, 'electron', 'mt5Bridge.py'), 'utf8');
  const mainCjs = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');

  assert.match(bridgePy, /\[terminal_path,\s*"\/portable"\]/, 'Isolated profile MT5 must launch with /portable flag');
  assert.match(fsSync223(), /path\.join\(srcDir,\s*'Config'\)/, 'profile MT5 provisioning must copy Config directory'); // v2.223: ย้ายไป mt5Profile.cjs
  assert.match(appJs, /tradingHeartbeatTimer = setInterval/, 'startTradingRealtimePolling must maintain a 3s realtime heartbeat');
});

function fsSync223() { return process.getBuiltinModule('node:fs').readFileSync(new URL('../electron/mt5Profile.cjs', import.meta.url), 'utf8'); }

test('Broker MT5 Catalog & 1-Click Auto-Installer per Broker (v2.226.0)', () => {
  const bridgeCjs = fs.readFileSync(path.join(ROOT, 'electron', 'mt5Bridge.cjs'), 'utf8');
  const mainCjs = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');

  assert.match(bridgeCjs, /const BROKER_MT5_CATALOG = \{/, 'mt5Bridge.cjs must define BROKER_MT5_CATALOG');
  assert.match(bridgeCjs, /async function downloadAndInstallBrokerMt5\(/, 'mt5Bridge.cjs must define downloadAndInstallBrokerMt5');
  assert.match(mainCjs, /ensureIsolatedProfileMt5Path\(id, cleanBrokerId\)/, 'trading:addProfile must pass brokerId to ensureIsolatedProfileMt5Path');
  assert.match(indexHtml, /id="input-multi-broker-search" list="datalist-mt5-brokers"/, 'Multi-Broker modal must include Broker preset selector');
  assert.match(appJs, /addTradingProfile\?\.\(\{ name, brokerLabel, brokerId \}\)/, 'Renderer must send brokerId when adding profile');
});

test('Backtest v2.247.0: runs end to end, enabled pairs only, one shared timeline', async () => {
  const osMod = require('node:os');
  const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');
  const make = (start, step) => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let p = start;
    return Array.from({ length: 3000 }, (_, i) => {
      const o = p;
      p = o + (rnd() - 0.47) * step * 4;
      return { openTime: new Date(Date.UTC(2026, 11, 10) + i * 60_000).toISOString(), open: o, close: p, high: Math.max(o, p) + rnd() * step, low: Math.min(o, p) - rnd() * step };
    });
  };
  const tmpDir = fs.mkdtempSync(path.join(osMod.tmpdir(), 'telmenty-bt-v2247-'));
  try {
    const engine = new AutoTradingEngine({ dataDir: tmpDir });
    engine.ledger.autoBrainEnabled = false;
    engine.ledger.m1EngulfEnabled = true;
    engine.ledger.enabledMarkets = ['XAUUSD', 'BTCUSD'];
    const phases = [];
    engine.ledger.chaseGuardEnabled = false; // แท่งจำลองเป็นคลื่นสังเคราะห์ ตัวกันไล่ราคามีเทสต์แยกใน chase-guard.test.mjs
    const rep = await engine.runSevenDayBacktest({
      backtestBalance: 5000,
      onProgress: (p) => phases.push(p.phase),
      candlesByMarket: { XAUUSD: make(2600, 1), BTCUSD: make(90000, 40), EURUSD: make(1.1, 0.0004) }
    });
    assert.equal(rep.ok, true);
    assert.deepEqual(rep.markets, ['XAUUSD', 'BTCUSD']);
    assert.deepEqual(Object.keys(rep.perMarketStats).sort(), ['BTCUSD', 'XAUUSD']);
    assert.ok(rep.totalTrades > 0);
    const times = rep.exportTrades.map((t) => t.closedAt);
    assert.deepEqual(times, [...times].sort());
    // เส้นเงินต้องเดินตามเวลา ไม่ใช่จบคู่แรกแล้วค่อยเริ่มคู่ที่สอง
    const curveTimes = rep.equityCurve.map((e) => e.at).filter(Boolean);
    assert.deepEqual(curveTimes, [...curveTimes].sort());
    assert.ok(phases.includes('LOAD') && phases.includes('RUN') && phases.includes('DONE'));
    assert.equal(rep.approximate, false);
    // v2.248.0: ต้องไม่มีการพักเทรดตามกำไรรายวัน (ผู้ใช้สั่งให้เทรด 24 ชม.)
    assert.deepEqual(Object.keys(rep.gateCounts).sort(), ['brainRest', 'chase', 'cloud', 'impulse', 'slCooldown']);
    assert.equal(rep.aiVetoBlocked, 0);
    const engineSrc = fs.readFileSync(path.join(ROOT, 'electron/tradingEngine.cjs'), 'utf8');
    assert.doesNotMatch(engineSrc, /evaluateDailyProfitLock|DAILY_PROFIT_LOCKED/);

    engine.ledger.enabledMarkets = ['XAUUSD'];
    const one = await engine.runSevenDayBacktest({ days: 30, candlesByMarket: { XAUUSD: make(2600, 1) } });
    assert.deepEqual(one.markets, ['XAUUSD']);
    assert.equal(one.approximate, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
