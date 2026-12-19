// กฎยอดเขาต่ำลง/ปลายเขาสูงขึ้น และการ์ดตั้งค่าตัวกัน (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { evaluateChaseGuard, evaluatePeakStructureGuard } = require('../electron/tradingEngine.cjs');

/** สร้างแท่งจากเส้นราคา: จุดกลับตัวกลายเป็นยอด/ปลายเขา */
function path(points, step = 5) {
  const prices = [];
  for (let i = 1; i < points.length; i += 1) {
    for (let k = 0; k < step; k += 1) prices.push(points[i - 1] + ((points[i] - points[i - 1]) * k) / step);
  }
  prices.push(points.at(-1));
  return prices.map((p) => ({ open: p, high: p + 0.1, low: p - 0.1, close: p }));
}
const falling = path([100, 110, 96, 106, 92, 98]); // ยอด 110 > 106, ปลาย 96 > 92
const rising = path([100, 90, 104, 94, 108, 102]); // ปลาย 90 < 94, ยอด 104 < 108

test('falling peaks block a BUY on the bounce but not at the bottom', () => {
  assert.equal(evaluatePeakStructureGuard({ side: 'BUY', price: 101, closedCandles: falling }).blocked, true);
  assert.equal(evaluatePeakStructureGuard({ side: 'BUY', price: 93, closedCandles: falling }).blocked, false);
  assert.equal(evaluateChaseGuard({ marketId: 'XAUUSD', side: 'BUY', price: 101, closedCandles: falling }).blocked, true);
});

test('rising dips block a SELL on the pullback but not near the top', () => {
  assert.equal(evaluatePeakStructureGuard({ side: 'SELL', price: 98, closedCandles: rising }).blocked, true);
  assert.equal(evaluatePeakStructureGuard({ side: 'SELL', price: 107, closedCandles: rising }).blocked, false);
});

test('rising peaks do not block a BUY, and too little data blocks nothing', () => {
  assert.equal(evaluatePeakStructureGuard({ side: 'BUY', price: 103, closedCandles: rising }).blocked, false);
  assert.equal(evaluatePeakStructureGuard({ side: 'BUY', price: 101, closedCandles: falling.slice(-4) }).blocked, false);
});

test('guard switches sit in their own card, not in the pair row', () => {
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="trading-guard-toggles"/);
  for (const cls of ['chase-guard-btn', 'cloud-guard-btn', 'sr-stop-btn', 'peak-retrace-btn', 'sl-reverse-btn']) {
    assert.match(app, new RegExp(`guardsEl\\.querySelector\\('\\.${cls}'\\)`));
  }
});
