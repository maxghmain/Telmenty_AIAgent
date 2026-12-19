// ทดสอบ: SL/TP ต้องคิดจากราคาที่ได้จริง (BUY = Ask, SELL = Bid) (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bridge = require('../electron/mt5Bridge.cjs');
const { resolveEntryFillPrice } = require('../electron/tradingEngine.cjs');
after(() => {
  try { bridge.stopMt5Daemon('TEST_SUITE_END'); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 500);
});

test('buy fills at the ask, sell at the bid', () => {
  assert.equal(resolveEntryFillPrice('BUY', 4000, { ask: 4000.23 }), 4000.23);
  assert.equal(resolveEntryFillPrice('SELL', 4000, { ask: 4000.23 }), 4000);
});

test('without a usable ask the spread is added to the bid', () => {
  assert.equal(resolveEntryFillPrice('BUY', 4000, { spread: 0.25 }), 4000.25);
  assert.equal(resolveEntryFillPrice('BUY', 4000, { ask: 3999, spread: 0.25 }), 4000.25);
  assert.equal(resolveEntryFillPrice('BUY', 4000, null), 4000);
});

test('the live cycle builds stop and target from the fill price', () => {
  const src = fs.readFileSync(new URL('../electron/tradingEngine.cjs', import.meta.url), 'utf8');
  assert.match(src, /entryPrice: fillPrice, brokerCap, slSettings/);
  assert.match(src, /let entryPrice = Number\(fillPrice\.toFixed/);
});
