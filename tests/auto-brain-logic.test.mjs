// ทดสอบ: ตรรกะสมองเลือกกลยุทธ์, การเก็บไฟล์สถานะ, คิวส่งประวัติ Order และ Shadow Lab (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ) [RULE-28]
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { selectAutoBrainStrategy, getIctSessionWindow } = require('../electron/autoBrainRouter.cjs');
const { stepShadowLab } = require('../electron/shadowLab.cjs');
const { writeJsonAtomic } = require('../electron/safeStore.cjs');
const { enqueueOrder, flushOrders, queuePath } = require('../electron/pendingOrderQueue.cjs');
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');

const { stopMt5Daemon } = require('../electron/mt5Bridge.cjs');
// engine.init() เปิด Python daemon ค้างไว้ ต้องปิดไม่งั้นชุดเทสต์ไม่จบ
after(() => stopMt5Daemon('TEST_END'));

const NOW = Date.UTC(2026, 11, 29, 2, 0);
const flat = Array.from({ length: 60 }, (_, i) => ({ open: 100, high: 101, low: 99, close: 100 + (i % 2 ? 0.2 : -0.2) }));
const up = Array.from({ length: 60 }, (_, i) => ({ open: 100 + i * 0.3, high: 101 + i * 0.3, low: 99 + i * 0.3, close: 100 + i * 0.3 }));
const bucket = (planId, extra = {}) => ({
  marketId: 'XAUUSD', planId, sessionWindow: getIctSessionWindow(NOW),
  trades: 10, winRate: 70, netPnlUsd: 50, consecutiveLosses: 0, ...extra
});
const pick = (candles, buckets) => selectAutoBrainStrategy({ marketId: 'XAUUSD', candles, brainBuckets: buckets, nowMs: NOW }).activeKey;
const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'tel-'));

test('quarantine blocks for 60 minutes only, and not before it happened', () => {
  const held = (until) => bucket('M1_MICRO_SR', { quarantined: true, consecutiveLosses: 3, quarantinedUntil: until });
  assert.equal(pick(flat, [held(NOW + 30 * 60_000)]), 'HOLD');
  assert.equal(pick(flat, [held(NOW - 60_000)]), 'microSr');
  assert.equal(pick(flat, [held(NOW + 24 * 3600_000)]), 'microSr');
});

test('full bar reads the plan id that live trades are recorded under', () => {
  assert.equal(pick(up, [bucket('M5_FULL_BAR')]), 'fullBar');
});

test('a proven strategy wins over an unproven one with a higher regime bonus', () => {
  assert.equal(pick(flat, [bucket('M5_FULL_BAR')]), 'fullBar');
});

test('statistics from another session or from hub users are ignored', () => {
  assert.equal(pick(flat, [bucket('M1_MICRO_SR', { sessionWindow: 'other' })]), 'HOLD');
  assert.equal(pick(flat, [bucket('HUB:M1_MICRO_SR')]), 'HOLD');
});

test('shadow lab opens at most once per strategy per bar', () => {
  const ledger = {};
  const bars = Array.from({ length: 40 }, (_, i) => ({ openTime: i * 60_000, open: 100, high: 100.5, low: 99.5, close: 100.1 }));
  bars[39] = { openTime: 39 * 60_000, open: 100, high: 102.1, low: 99.9, close: 102 };
  stepShadowLab(ledger, { marketId: 'XAUUSD', candles: bars, livePrice: 102, nowMs: NOW });
  const opened = ledger.shadowLab.openOrders.length;
  assert.ok(opened > 0);
  stepShadowLab(ledger, { marketId: 'XAUUSD', candles: bars, livePrice: 80, nowMs: NOW + 1000 });
  stepShadowLab(ledger, { marketId: 'XAUUSD', candles: bars, livePrice: 102, nowMs: NOW + 2000 });
  const reopened = ledger.shadowLab.openOrders.filter((o) => o.openedAt > NOW && o.planId !== 'M5_BREAKOUT_TRAIL');
  assert.deepEqual(reopened.map((o) => o.planId).filter((p) => p.startsWith('M1_ENGULF') || p === 'M5_FULL_BAR'), []);
});

test('concurrent atomic writes leave one complete file', async () => {
  const file = path.join(await tempDir(), 'state.json');
  await Promise.all(Array.from({ length: 20 }, (_, i) => writeJsonAtomic(file, { i, pad: 'x'.repeat(5000) })));
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).i, 19);
});

test('an unreadable ledger is backed up before it is replaced', async () => {
  const dir = await tempDir();
  await fs.mkdir(path.join(dir, 'trading'), { recursive: true });
  await fs.writeFile(path.join(dir, 'trading', 'ledger.json'), '{"balanceUsd": 12', 'utf8');
  const engine = new AutoTradingEngine({ dataDir: dir, getMt5Auth: async () => ({ autoLaunch: false }) });
  await engine.init();
  engine.stopLoop();
  const backups = (await fs.readdir(path.join(dir, 'trading'))).filter((n) => n.startsWith('ledger.json.corrupt-'));
  assert.equal(backups.length, 1);
});

test('orders that fail to upload are queued per owner and sent later', async () => {
  const dir = await tempDir();
  await enqueueOrder(dir, { id: 'a' }, 'user1');
  await enqueueOrder(dir, { id: 'a' }, 'user1');
  await enqueueOrder(dir, { id: 'b' }, 'user2');
  assert.deepEqual(await flushOrders(dir, async () => ({ ok: false }), 'user1'), { sent: 0, left: 2 });
  const sent = [];
  assert.deepEqual(await flushOrders(dir, async (o) => { sent.push(o.id); return { ok: true }; }, 'user1'), { sent: 1, left: 1 });
  assert.deepEqual(sent, ['a']);
  assert.equal(JSON.parse(await fs.readFile(queuePath(dir), 'utf8'))[0].order.id, 'b');
});

test('backtest in auto mode holds without proven stats and trades once they exist', async () => {
  const run = async (buckets) => {
    const engine = new AutoTradingEngine({ dataDir: await tempDir(), getMt5Auth: async () => ({ autoLaunch: false }) });
    engine.aiMemory.buckets = buckets;
    const start = Date.UTC(2026, 11, 22, 1, 0);
    let price = 2000;
    const candles = Array.from({ length: 900 }, (_, i) => {
      const open = price;
      price = 2000 + Math.sin(i / 6) * 4 + Math.sin(i / 2.3) * 1.2;
      return { openTime: new Date(start + i * 60_000).toISOString(), open, close: price, high: Math.max(open, price) + 0.6, low: Math.min(open, price) - 0.6 };
    });
    return engine.runSevenDayBacktest({ marketId: 'XAUUSD', days: 1, candlesByMarket: { XAUUSD: candles } });
  };
  const none = await run({});
  assert.equal(none.ok, true);
  assert.equal(none.trades?.length ?? none.totalTrades, 0);
  const windows = ['03:00-07:00', '07:00-11:00', '11:00-15:00', '15:00-19:00', '19:00-23:00', '23:00-03:00'];
  const proven = Object.fromEntries(windows.map((w) => [w, {
    marketId: 'XAUUSD', planId: 'M1_MICRO_SR', sessionWindow: `${w} ICT`,
    trades: 20, winRate: 70, netPnlUsd: 100, consecutiveLosses: 0
  }]));
  const some = await run(proven);
  assert.ok((some.trades?.length ?? some.totalTrades) > 0);
});
