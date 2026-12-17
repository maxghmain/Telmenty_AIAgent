// ค่าเงินที่ปิดแล้วเปิดใหม่ต้องโหลดข้อมูลครบ (v2.240.0, 17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const bridge = require('../electron/mt5Bridge.cjs');

const T0 = Date.parse('2026-12-17T02:00:00Z');
let now = T0;
let requests = [];
let noCandlesFor = null;
let firstBatchSize = 0;
const mk = (count) => Array.from({ length: count }, (_, i) => ({
  openTime: new Date(Math.floor(now / 60000) * 60000 - (count - 1 - i) * 60000).toISOString(),
  open: 1.1, high: 1.1002, low: 1.0998, close: 1.1001, volume: 1
}));
for (const k of Object.keys(bridge)) {
  if (typeof bridge[k] === 'function') bridge[k] = async () => ({ ok: false });
}
bridge.getMt5MarketSnapshot = async (symbols, _tf, count) => {
  requests.push({ symbols: [...symbols], count });
  const n = firstBatchSize || Math.min(350, count);
  return {
    ok: true, currency: 'USD', balance: 100, equity: 100, positions: [], pendingOrders: [],
    markets: Object.fromEntries(symbols.filter((s) => s !== noCandlesFor)
      .map((s) => [s, { candles: mk(n), livePrice: 1.1001 }]))
  };
};
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');

const M = 'EURUSD';
async function withEngine(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tlm-pair-reload-'));
  const realNow = Date.now;
  const realFetch = global.fetch;
  Date.now = () => now;
  global.fetch = async () => { throw new Error('offline'); };
  now = T0; requests = []; noCandlesFor = null; firstBatchSize = 0;
  const eng = new AutoTradingEngine({ dataDir: dir, isAuthorizedFn: () => true, getMt5Auth: async () => ({}) });
  try {
    await eng.ensureInitialized();
    Object.assign(eng.ledger, { executionMode: 'MT5_LOCAL', autoEnabled: true, latestAnalyses: {}, enabledMarkets: [M, 'BTCUSD'] });
    eng.loopActive = true;
    await run(eng);
  } finally {
    eng.loopActive = false;
    Date.now = realNow;
    global.fetch = realFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const largestGapMin = (list) => list.slice(1)
  .reduce((worst, c, i) => Math.max(worst, (Date.parse(c.openTime) - Date.parse(list[i].openTime)) / 60000), 0);

test('v2.240: chart keeps moving after Stop -> Start', () => withEngine(async (eng) => {
  eng.ledger.autoEnabled = false; eng.loopActive = false;
  await eng.refreshLiveViewReadOnly();
  eng.ledger.autoEnabled = true; eng.loopActive = true;
  now = T0 + 30 * 60000;
  await eng.scanAndTradeOnce();
  const shown = eng.getState().latestAnalyses[M].recentCandles;
  assert.equal(shown.at(-1).openTime, new Date(now).toISOString());
}));

test('v2.240: a pair turned off for hours comes back without a hole', () => withEngine(async (eng) => {
  await eng.scanAndTradeOnce();
  eng.ledger.enabledMarkets = ['BTCUSD'];
  for (let i = 0; i < 48; i++) { now += 600000; await eng.scanAndTradeOnce(); }
  eng.ledger.enabledMarkets = [M, 'BTCUSD'];
  now += 5000;
  requests = [];
  await eng.scanAndTradeOnce();
  assert.equal(requests[0].count, 60);
  assert.ok(requests.some((r) => r.count >= 300 && r.symbols.join() === M), 'full reload for that pair only');
  assert.equal(largestGapMin(eng.historyCandles[M]), 1);
  assert.ok(eng.historyCandles[M].length >= 250);
}));

test('v2.240: if the full reload fails, stale bars are still dropped', () => withEngine(async (eng) => {
  await eng.scanAndTradeOnce();
  now += 8 * 3600000;
  eng.lastYesterdayRefreshAt = now;
  const hist = eng.historyCandles[M];
  firstBatchSize = 60;
  await eng.scanAndTradeOnce();
  assert.ok(eng.historyCandles[M][0].openTime > hist.at(-1).openTime);
  assert.equal(largestGapMin(eng.historyCandles[M]), 1);
}));

test('v2.240: a short first batch merges with later older bars in time order', () => withEngine(async (eng) => {
  firstBatchSize = 40;
  await eng.scanAndTradeOnce();
  firstBatchSize = 0;
  now += 60000;
  await eng.scanAndTradeOnce();
  const times = eng.historyCandles[M].map((c) => c.openTime);
  assert.deepEqual(times, [...times].sort());
  assert.equal(times.at(-1), new Date(now).toISOString());
}));

test('v2.240: one pair without data does not stop the pairs after it', () => withEngine(async (eng) => {
  const all = ['XAUUSD', 'BTCUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'AUDUSD'];
  eng.ledger.enabledMarkets = all;
  noCandlesFor = 'XAUUSD';
  await eng.scanAndTradeOnce();
  const a = eng.ledger.latestAnalyses;
  for (const m of all.filter((x) => x !== 'XAUUSD')) assert.ok(a[m]?.price > 0, `${m} loaded`);
  assert.ok(a.XAUUSD.feedError, 'the failing pair says why');
  assert.equal(a.XAUUSD.signal, 'HOLD');

  eng.ledger.enabledMarkets = all.filter((x) => x !== 'XAUUSD');
  now += 1000;
  await eng.scanAndTradeOnce();
  assert.ok(!eng.ledger.latestAnalyses.XAUUSD, 'turning the pair off removes the message');
  eng.ledger.enabledMarkets = all;

  noCandlesFor = null;
  now += 60000;
  await eng.scanAndTradeOnce();
  assert.ok(!eng.ledger.latestAnalyses.XAUUSD.feedError, 'message clears once data is back');
  assert.ok(eng.ledger.latestAnalyses.XAUUSD.price > 0);
}));
