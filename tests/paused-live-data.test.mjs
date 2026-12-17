// บอทหยุดอยู่ หน้าเทรดต้องไม่โชว์ค่าวิเคราะห์เก่าเหมือนเป็นค่าสด (v2.241.0, 17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const bridge = require('../electron/mt5Bridge.cjs');

const T0 = Date.parse('2026-12-17T02:01:25Z'); // 09:01:25 ICT
const RealDate = Date;
let now = T0;
let px = 3684;
let snapshotMode = 'ok';
let writes = [];
const mk = (count) => Array.from({ length: count }, (_, i) => {
  const t = Math.floor(now / 60000) * 60000 - (count - 1 - i) * 60000;
  const p = px + Math.sin(i / 3);
  return { openTime: new RealDate(t).toISOString(), open: p, high: p + 1, low: p - 1, close: p + 0.3, volume: 1 };
});
for (const k of Object.keys(bridge)) {
  if (typeof bridge[k] !== 'function') continue;
  bridge[k] = async () => {
    if (/^(send|close|modify|cancel)/.test(k)) writes.push(k);
    return { ok: false };
  };
}
bridge.getMt5MarketSnapshot = async (symbols, _tf, count) => {
  if (snapshotMode === 'down') return { ok: false, error: 'No IPC connection' };
  return {
    ok: true, currency: 'USD', balance: 100, equity: 100, positions: [], pendingOrders: [],
    markets: Object.fromEntries(symbols.filter((s) => s !== snapshotMode)
      .map((s) => [s, { candles: mk(Math.min(350, count)), livePrice: px }]))
  };
};
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');

const M = 'XAUUSD';
async function withStoppedEngine(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tlm-paused-live-'));
  const realFetch = global.fetch;
  global.Date = class extends RealDate {
    constructor(...a) { super(...(a.length ? a : [now])); }
    static now() { return now; }
  };
  global.fetch = async () => { throw new Error('offline'); };
  now = T0; px = 3684; snapshotMode = 'ok'; writes = [];
  const eng = new AutoTradingEngine({ dataDir: dir, isAuthorizedFn: () => true, getMt5Auth: async () => ({}) });
  try {
    await eng.ensureInitialized();
    Object.assign(eng.ledger, { executionMode: 'MT5_LOCAL', autoEnabled: true, latestAnalyses: {}, enabledMarkets: [M, 'BTCUSD'] });
    eng.loopActive = true;
    await eng.scanAndTradeOnce();
    // ค่าจากรอบสุดท้ายก่อนกด Stop
    Object.assign(eng.ledger.latestAnalyses[M], { signal: 'BUY', confirmedSignal: 'BUY', compositeScore: 81, winProbability: 81, stopLoss: 3679 });
    eng.loopActive = false;
    eng.ledger.autoEnabled = false;
    writes = [];
    now = T0 + 20 * 60000; px = 3650;
    await run(eng);
  } finally {
    eng.loopActive = false;
    global.Date = RealDate;
    global.fetch = realFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('v2.241: indicators and card time follow live candles while stopped', () => withStoppedEngine(async (eng) => {
  await eng.refreshLiveViewReadOnly();
  const a = eng.getState().latestAnalyses[M];
  assert.equal(a.price, 3650);
  assert.equal(a.sessionContext.ictHour, '09:21 ICT');
  assert.ok(a.supportLevel > 3640 && a.supportLevel < 3655, `support ${a.supportLevel}`);
  assert.ok(a.resistanceLevel > 3645 && a.resistanceLevel < 3660, `resistance ${a.resistanceLevel}`);
  assert.ok(Number.isFinite(a.rsi14));
  assert.equal(a.htfTrend, null);
}));

test('v2.241: old signal, score and SL are not shown as current while stopped', () => withStoppedEngine(async (eng) => {
  await eng.refreshLiveViewReadOnly();
  const a = eng.getState().latestAnalyses[M];
  assert.equal(a.paused, true);
  assert.equal(a.signal, 'HOLD');
  assert.equal(a.confirmedSignal, 'HOLD');
  assert.equal(a.zoneStatus, 'PAUSED');
  assert.equal(a.compositeScore, null);
  assert.equal(a.stopLoss, 0);
  assert.equal(a.aiAnalysis, null);
  assert.deepEqual(writes, [], 'stopped refresh never touches orders');
}));

test('v2.241: the paused flag clears on the first scan after Start', () => withStoppedEngine(async (eng) => {
  await eng.refreshLiveViewReadOnly();
  eng.ledger.autoEnabled = true; eng.loopActive = true;
  now += 60000;
  await eng.scanAndTradeOnce();
  const a = eng.getState().latestAnalyses[M];
  assert.equal(a.paused, false);
  assert.notEqual(a.zoneStatus, 'PAUSED');
}));

test('v2.241: state says when live data was last fetched', () => withStoppedEngine(async (eng) => {
  await eng.refreshLiveViewReadOnly();
  assert.deepEqual(eng.getState().liveView, { at: now, error: '' });
}));

test('v2.241: an MT5 failure is reported and keeps the last good time', () => withStoppedEngine(async (eng) => {
  await eng.refreshLiveViewReadOnly();
  const good = now;
  now += 10000;
  snapshotMode = 'down';
  await eng.refreshLiveViewReadOnly();
  assert.deepEqual(eng.getState().liveView, { at: good, error: 'No IPC connection' });
  now += 10000;
  snapshotMode = 'ok';
  await eng.refreshLiveViewReadOnly();
  assert.deepEqual(eng.getState().liveView, { at: now, error: '' });
}));

test('v2.241: one pair with no candles while stopped is marked, the other is live', () => withStoppedEngine(async (eng) => {
  snapshotMode = 'BTCUSD';
  await eng.refreshLiveViewReadOnly();
  const s = eng.getState().latestAnalyses;
  assert.ok(s.BTCUSD.feedError);
  assert.ok(!s[M].feedError);
}));

const appSrc = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
function renderLabel(state, lang = 'th') {
  const fn = appSrc.match(/function buildTradingStatusLabel[\s\S]*?\r?\n}\r?\n/);
  assert.ok(fn, 'buildTradingStatusLabel exists');
  return vm.runInNewContext(`${fn[0]}; buildTradingStatusLabel(state)`, { state, currentLang: lang });
}

test('v2.241: status label says the bot is stopped and how fresh the data is', () => {
  const at = Date.parse('2026-12-17T02:21:25Z');
  const clock = new Date(at).toLocaleTimeString('th-TH');
  assert.equal(renderLabel({ isRunning: false, liveView: { at, error: '' } }).text, `บอทหยุดอยู่ • ข้อมูลล่าสุด ${clock}`);
  const bad = renderLabel({ isRunning: false, liveView: { at, error: 'No IPC connection' } });
  assert.equal(bad.text, `⚠️ บอทหยุดอยู่ • ดึงข้อมูลไม่ได้ • ข้อมูลล่าสุด ${clock}`);
  assert.equal(bad.tip, 'No IPC connection');
  assert.match(renderLabel({ isRunning: false, liveView: null }).text, /กำลังดึงข้อมูล/);
  assert.match(renderLabel({ isRunning: true, lastScanAt: new Date(at).toISOString() }).text, /^สแกนล่าสุด: /);
  assert.match(renderLabel({ isRunning: false, liveView: { at, error: '' } }, 'en').text, /^Bot stopped/);
  assert.match(renderLabel({ isRunning: false, liveView: { at, error: '' } }, 'ja').text, /^ボット停止中/);
});
