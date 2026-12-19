// ทดสอบ: ETH/SOL และด่าน spread 11% (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bridge = require('../electron/mt5Bridge.cjs');
const { TRADING_MARKETS, normalizeEnabledMarkets, evaluateSpreadCost } = require('../electron/tradingEngine.cjs');
const { DEFAULT_SL_SETTINGS, resolveBrokerPipSize } = require('../electron/orderManager.cjs');
after(() => {
  try { bridge.stopMt5Daemon('TEST_SUITE_END'); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 500);
});

// แท่ง M1 ที่ช่วงแกว่งต่อ 5 แท่งเท่ากับ 3 ดอลลาร์
const bars = (n) => Array.from({ length: n }, () => ({ high: 1503, low: 1500 }));

test('new coins exist with their own settings and start switched off', () => {
  for (const m of ['ETHUSD', 'SOLUSD']) {
    assert.ok(TRADING_MARKETS[m]);
    assert.ok(DEFAULT_SL_SETTINGS[m]);
    assert.equal(resolveBrokerPipSize(m, { digits: 2, point: 0.01 }) >= DEFAULT_SL_SETTINGS[m].pipSize, true);
    assert.equal(normalizeEnabledMarkets(undefined).includes(m), false);
  }
});

test('a wide spread or missing data blocks the new coins only', () => {
  const gate = (marketId, spread, n = 100) => evaluateSpreadCost({ marketId, spread, closedCandles: bars(n) }).blocked;
  assert.equal(gate('ETHUSD', 0.3), false);
  assert.equal(gate('ETHUSD', 1.2), true);
  assert.equal(gate('ETHUSD', 0), true);
  assert.equal(gate('SOLUSD', 0.3, 30), true);
  assert.equal(gate('BTCUSD', 100), false);
});

test('M5 candles are compared by their own 5-minute range', () => {
  const m5 = Array.from({ length: 30 }, (_, i) => ({ time: 1_800_000_000 + i * 300, high: 1503, low: 1500 }));
  const gate = evaluateSpreadCost({ marketId: 'ETHUSD', spread: 0.3, closedCandles: m5 });
  assert.equal(gate.blocked, false);
  assert.equal(Math.round(gate.ratio * 100), 10);
});
