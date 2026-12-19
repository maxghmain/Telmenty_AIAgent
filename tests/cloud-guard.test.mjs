// ทดสอบ: กันเมฆ Ichimoku เฉพาะทอง (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bridge = require('../electron/mt5Bridge.cjs');
const { AutoTradingEngine, evaluateCloudGuard } = require('../electron/tradingEngine.cjs');

// engine ตั้ง timer ค้างไว้ ปิด process หลังจบเหมือนชุดเทสต์หลัก
after(() => {
  try { bridge.stopMt5Daemon('TEST_SUITE_END'); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 500);
});

// แท่งแกว่งกรอบ 3990-4010 ทั้งหมด เมฆจึงอยู่ที่ 4000 พอดี
const flat = (n) => Array.from({ length: n }, () => ({ open: 4000, high: 4010, low: 3990, close: 4000 }));

test('gold inside the cloud is blocked, outside is allowed', () => {
  const at = (price) => evaluateCloudGuard({ marketId: 'XAUUSD', price, closedCandles: flat(100) }).blocked;
  assert.equal(at(4000), true);
  assert.equal(at(4001), false);
  assert.equal(at(3999), false);
});

test('the cloud is built from bars 26 back, not from the newest ones', () => {
  const bars = [...flat(74), ...Array.from({ length: 26 }, () => ({ open: 4100, high: 4110, low: 4090, close: 4100 }))];
  assert.equal(evaluateCloudGuard({ marketId: 'XAUUSD', price: 4000, closedCandles: bars }).blocked, true);
});

test('every traded pair is guarded, short history is never blocked', () => {
  for (const marketId of ['XAUUSD', 'BTCUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'AUDUSD']) {
    assert.equal(evaluateCloudGuard({ marketId, price: 4000, closedCandles: flat(100) }).blocked, true, marketId);
  }
  assert.equal(evaluateCloudGuard({ marketId: 'XAUUSD', price: 4000, closedCandles: flat(77) }).blocked, false);
});

test('the switch is on by default and can be turned off', async () => {
  const eng = new AutoTradingEngine({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-cloud-')), getMt5Auth: async () => ({}) });
  eng.refreshMt5Health = async () => ({});
  await eng.init();
  assert.equal(eng.ledger.cloudGuardEnabled !== false, true);
  await eng.setStrategyConfig({ cloudGuard: false });
  assert.equal(eng.ledger.cloudGuardEnabled, false);
});
