// ทดสอบ: ตัวกันไล่ราคา BTC/ทอง (18 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { evaluateChaseGuard } = require('../electron/tradingEngine.cjs');

// กรอบ 30 แท่ง: ต่ำสุด 100 สูงสุด 200
const closedCandles = Array.from({ length: 30 }, (_, i) => ({ high: i === 3 ? 200 : 150, low: i === 7 ? 100 : 140 }));
const at = (side, price, marketId = 'BTCUSD') => evaluateChaseGuard({ marketId, side, price, closedCandles }).blocked;

test('no BUY in the top 30% and no SELL in the bottom 30%', () => {
  assert.equal(at('BUY', 185), true);
  assert.equal(at('SELL', 115), true);
  assert.equal(at('BUY', 160), false);
  assert.equal(at('SELL', 140), false);
});

test('buying low and selling high stay allowed, including gold', () => {
  assert.equal(at('BUY', 105, 'XAUUSD'), false);
  assert.equal(at('SELL', 195, 'XAUUSD'), false);
  assert.equal(at('BUY', 185, 'XAUUSD'), true);
});

test('every traded pair is guarded, short history is never blocked', () => {
  for (const m of ['USDJPY', 'EURUSD', 'GBPUSD', 'AUDUSD']) assert.equal(at('BUY', 199, m), true, m);
  assert.equal(evaluateChaseGuard({ marketId: 'BTCUSD', side: 'BUY', price: 199, closedCandles: closedCandles.slice(0, 10) }).blocked, false);
});
