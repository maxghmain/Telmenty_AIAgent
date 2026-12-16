// v2.224.0 — Cloud AI แสดงบนการ์ดอย่างเดียว ไม่มีผลกับการเทรด (16 ธ.ค. 2026 ผู้ใช้สั่ง)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const { AutoTradingEngine, evaluateAiDirectionVeto } = require('../electron/tradingEngine.cjs');
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
const mainSrc = read('../electron/main.cjs');
const engineSrc = read('../electron/tradingEngine.cjs');
const appSrc = read('../src/app.js');

async function withEngine(askAiAnalyst, run, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-224-'));
  const eng = new AutoTradingEngine({ dataDir: dir, askAiAnalyst, isAuthorizedFn: () => true, ...extra });
  eng.initialized = true;
  try { await run(eng, dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const strongSell = async () => ({ ok: true, aiSignal: 'SELL', aiConfidence: 95, allowAdditionalOrder: false, selectedPlan: 'PLAN_A_FRACTALS' });
const snap = { price: 3700 };

test('askTradingAiAnalyst reaches the cloud proxy with the market id of the analysis', async () => {
  const calls = [];
  const ctx = {
    AbortController, setTimeout, clearTimeout,
    cloudClient: {
      getPublicState: () => ({ loggedIn: true }),
      callAiProxy: async (req) => { calls.push(req); return { ok: true, content: '{"aiSignal":"BUY","aiConfidence":80}' }; }
    },
    readKeyVault: async () => [],
    isKeyPoolEligible: () => false,
    emitCloudTelemetry: () => {}
  };
  vm.createContext(ctx);
  vm.runInContext(mainSrc.slice(mainSrc.indexOf('async function askTradingAiAnalyst'), mainSrc.indexOf('async function askAiTrailingSl')), ctx);
  const res = await ctx.askTradingAiAnalyst({ marketId: 'EURUSD', price: 1.1 }, {});
  assert.equal(res.ok, true);
  assert.equal(res.aiSignal, 'BUY');
  assert.equal(calls[0].marketId, 'EURUSD');
  assert.equal(calls[0].cacheKey, 'TRADING_ANALYST::EURUSD');
});

test('a confident opposite AI answer is shown but never reaches aiCache, so the veto stays off', async () => {
  await withEngine(strongSell, async (eng) => {
    await eng.requestAiDisplay('XAUUSD', snap);
    assert.equal(eng.aiDisplay.XAUUSD.status, 'ok');
    assert.equal(eng.aiDisplay.XAUUSD.data.aiSignal, 'SELL');
    assert.deepEqual(eng.aiCache, {});
    assert.equal(evaluateAiDirectionVeto({ signal: 'BUY', aiData: eng.aiCache.XAUUSD?.data }).blocked, false);
  });
});

test('no code path in the engine writes an analyst answer into aiCache', () => {
  assert.doesNotMatch(engineSrc, /this\.aiCache\[[^\]]+\]\s*=[^=]/);
  assert.equal(engineSrc.match(/this\.askAiAnalyst\(/g).length, 1);
});

test('AI display is exposed in state for the UI but not persisted into the ledger', async () => {
  await withEngine(strongSell, async (eng, dir) => {
    eng.ledger.latestAnalyses = { XAUUSD: { marketId: 'XAUUSD', price: 3700 } };
    await eng.requestAiDisplay('XAUUSD', snap);
    assert.equal(eng.getState().latestAnalyses.XAUUSD.aiDisplay.data.aiConfidence, 95);
    eng.ledger.latestAnalyses = eng.getState().latestAnalyses;
    await eng.saveLedger();
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'trading', 'ledger.json'), 'utf8'));
    assert.equal(saved.latestAnalyses.XAUUSD.aiDisplay, undefined);
    assert.ok(fs.existsSync(path.join(dir, 'ai-analysis-cache.json')));
  });
});

test('paused requests are spaced 5 minutes apart, running ones 90 seconds', async () => {
  let calls = 0;
  await withEngine(async () => { calls += 1; return { ok: true }; }, async (eng) => {
    await eng.requestAiDisplay('XAUUSD', snap, { paused: true });
    assert.ok(eng.aiDisplay.XAUUSD.nextAt - Date.now() > 295_000);
    assert.equal(eng.requestAiDisplay('XAUUSD', snap, { paused: true }), null);
    assert.equal(calls, 1);
    await eng.requestAiDisplay('EURUSD', snap);
    assert.ok(eng.aiDisplay.EURUSD.nextAt - Date.now() <= 90_000);
  });
});

test('a failing or hanging AI ends in an error state instead of loading forever', async () => {
  await withEngine(async () => ({ ok: false, error: 'AI_ANALYST_UNAVAILABLE' }), async (eng) => {
    await eng.requestAiDisplay('XAUUSD', snap);
    assert.equal(eng.aiDisplay.XAUUSD.status, 'error');
    assert.equal(eng.aiDisplay.XAUUSD.error, 'AI_ANALYST_UNAVAILABLE');
  });
  await withEngine(() => new Promise(() => {}), async (eng) => {
    eng.aiDisplayTimeoutMs = 20;
    const keepAlive = setTimeout(() => {}, 2000);
    await eng.requestAiDisplay('XAUUSD', snap);
    clearTimeout(keepAlive);
    assert.equal(eng.aiDisplay.XAUUSD.error, 'AI_TIMEOUT');
  });
});

test('no AI call is made without authorization or for a disabled pair', async () => {
  let calls = 0;
  const ask = async () => { calls += 1; return { ok: true }; };
  await withEngine(ask, async (eng) => {
    assert.equal(eng.requestAiDisplay('XAUUSD', snap), null);
  }, { isAuthorizedFn: () => false });
  await withEngine(ask, async (eng) => {
    assert.equal(eng.requestAiDisplay('XAUUSD', snap, { enabled: false }), null);
  });
  assert.equal(calls, 0);
});

test('card view model says why there is no AI result', () => {
  const ctx = { currentLang: 'th', Date };
  vm.createContext(ctx);
  const start = appSrc.indexOf('function buildAiCardView');
  vm.runInContext(appSrc.slice(start, appSrc.indexOf('\n}', start) + 2), ctx);
  const view = (m, state) => ctx.buildAiCardView(m, state);
  const online = { executionMode: 'MT5_LOCAL', mt5Status: { ok: true } };
  assert.match(view({}, { executionMode: 'MT5_LOCAL', mt5Status: { ok: false } }).text, /รอเชื่อมต่อ MT5/);
  assert.match(view({}, online).text, /รอข้อมูลราคา/);
  assert.match(view({ aiDisplay: { inFlight: true, status: 'loading' } }, online).text, /กำลังวิเคราะห์/);
  assert.match(view({ aiDisplay: { status: 'error', nextAt: Date.now() + 42_000 } }, online).text, /AI ไม่ตอบ/);
  assert.equal(view({ aiDisplay: { status: 'ok', data: { aiSignal: 'BUY' } } }, online).ai.aiSignal, 'BUY');
  assert.doesNotMatch(appSrc, /กำลังประมวลผลรอบแรก/);
});
