// ทดสอบ: ดึงประวัติไม้จาก MT5 เติมลงตาราง agent_trade_orders (17 ธ.ค. 2026 ผู้ใช้สั่ง)
// ใช้ bridge และ Cloud ปลอมทั้งหมด ไม่แตะ MT5 หรือ D1 จริง
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-reconcile-'));
process.env.USERPROFILE = home;
process.env.HOME = home;

const require = createRequire(import.meta.url);
const bridge = require('../electron/mt5Bridge.cjs');
let history, fromTsSeen;
bridge.getMt5HistoryPositions = async (fromTs) => { fromTsSeen = fromTs; return { ok: true, positions: history }; };
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');

const T = Math.floor(Date.now() / 1000) - 7200;
const pos = (ticket, over = {}) => ({ ticket, symbol: 'XAUUSDm', side: 'BUY', volume: 0.03, openPrice: 3680.5, closePrice: 3676, openTime: T - 300, closeTime: T, netProfit: -13.5, ...over });
let eng, pushed, cloudRows, pushResult;
beforeEach(() => {
  fs.rmSync(path.join(home, '.telmenty'), { recursive: true, force: true });
  pushed = []; cloudRows = []; history = [];
  pushResult = { ok: true };
  eng = new AutoTradingEngine({
    dataDir: fs.mkdtempSync(path.join(home, 'data-')),
    getMt5Auth: async () => ({}),
    pushCloudTradeOrder: async (o) => { if (pushResult.ok) pushed.push(o); return pushResult; },
    fetchCloudTradeOrders: async () => ({ ok: true, orders: cloudRows })
  });
  eng.ledger.executionMode = 'MT5_LOCAL';
  eng.reconcileGapMs = 0;
  eng.tradeHistoryStartMs = 0; // เทสต์ใช้ไม้จำลองวันที่เก่า จึงปิดเส้นตัดประวัติ
});

test('a stop-loss that was never recorded is added from MT5 history', async () => {
  history = [pos(1001)];
  const res = await eng.reconcileMt5HistoryToCloud();
  assert.equal(res.ok, true);
  assert.equal(res.added, 1);
  assert.equal(pushed[0].id, 'mt5pos_1001');
  assert.equal(pushed[0].pnlUsd, -13.5);
  assert.equal(pushed[0].closeReason, 'MT5_RECONCILED');
});

test('the first run looks back five days', async () => {
  await eng.reconcileMt5HistoryToCloud();
  assert.ok(Math.abs((Date.now() / 1000 - fromTsSeen) - 120 * 3600) < 120);
});

test('a trade already recorded under its ticket is not added again', async () => {
  history = [pos(1002)];
  cloudRows = [{ id: 'MT5_1002', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3681.9, lot: 0.03, pnlUsd: -13.5, closedAt: new Date(T * 1000 + 600_000).toISOString() }];
  const res = await eng.reconcileMt5HistoryToCloud();
  assert.equal(res.added, 0);
  assert.deepEqual(pushed, []);
});

test('a trade recorded with a slightly different entry price is matched and corrected, not duplicated', async () => {
  history = [pos(1003)];
  cloudRows = [{ id: 'pos_XAUUSD_m1eb_1', marketId: 'XAUUSD', side: 'BUY', entryPrice: 3680.9, lot: 0.03, pnlUsd: -12, closedAt: new Date(T * 1000 + 20_000).toISOString() }];
  const res = await eng.reconcileMt5HistoryToCloud();
  assert.equal(res.added, 0);
  assert.equal(res.fixed, 1);
  assert.deepEqual(pushed.map((o) => [o.id, o.reconcile, o.pnlUsd]), [['pos_XAUUSD_m1eb_1', true, -13.5]]);
});

test('a trade the server refused is sent again on the next run', async () => {
  history = [pos(1004)];
  pushResult = { ok: false, error: 'Too Many Requests' };
  const first = await eng.reconcileMt5HistoryToCloud();
  assert.equal(first.added, 0);
  assert.equal(first.pending, 1);
  pushResult = { ok: true };
  const second = await eng.reconcileMt5HistoryToCloud();
  assert.equal(second.added, 1);
});

test('a large backlog is sent in batches so it stays under the server rate limit', async () => {
  history = Array.from({ length: 30 }, (_, i) => pos(2000 + i, { closeTime: T - i * 400 }));
  const first = await eng.reconcileMt5HistoryToCloud();
  assert.equal(first.added, 20);
  assert.equal(first.pending, 10);
  const second = await eng.reconcileMt5HistoryToCloud();
  assert.equal(second.added, 10);
  assert.equal(second.pending, 0);
  assert.equal(new Set(pushed.map((o) => o.id)).size, 30);
});

test('positions opened before the history was reset are not added back to D1', async () => {
  const src = fs.readFileSync(new URL('../electron/tradingEngine.cjs', import.meta.url), 'utf8');
  assert.match(src, /TRADE_HISTORY_START_MS = Date\.parse\('2026-12-22T09:20:00Z'\)/);
  assert.match(src, /openTime\) \* 1000 < \(this\.tradeHistoryStartMs \?\? TRADE_HISTORY_START_MS\)\) continue;/);
});
