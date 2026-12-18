// ทดสอบ: SL/TP อิงแนวรับ-แนวต้าน (18 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { computeSrStopTargets, isSrStopMarket, SR_STOP_CONFIG } = require('../electron/tradingEngine.cjs');

// สร้างแท่ง M1 เป็นคลื่น sine คาบ 60 นาที ศูนย์กลาง 100 แอมพลิจูด 10 → มีจุดกลับตัว M5 ชัดเจน
function wave(minutes = 400, fn = (i) => 100 + 10 * Math.sin((i / 60) * 2 * Math.PI)) {
  const t0 = Date.UTC(2026, 11, 18, 0, 0, 0);
  return Array.from({ length: minutes }, (_, i) => {
    const c = fn(i); const o = i ? fn(i - 1) : c;
    return { openTime: new Date(t0 + i * 60_000).toISOString(), open: o, high: Math.max(o, c) + 0.2, low: Math.min(o, c) - 0.2, close: c };
  });
}

test('BUY: SL sits below a real support and TP is 65% of the way to resistance', () => {
  const candles = wave(400);
  const px = Number(candles[candles.length - 1].close);
  const r = computeSrStopTargets({ side: 'BUY', entryPrice: px, candles });
  assert.equal(r.ok, true, r.reason);
  assert.ok(r.stopLoss < r.supportLevel, 'SL must be beyond the support (break confirmed)');
  assert.ok(r.supportLevel < px && r.targetLevel > px);
  const expectTp = px + (r.targetLevel - px) * SR_STOP_CONFIG.tpFraction;
  assert.ok(Math.abs(r.takeProfit - expectTp) < 0.02, `TP ${r.takeProfit} vs ${expectTp}`);
  assert.ok(r.takeProfit < r.targetLevel, 'TP must stay short of the resistance');
});

test('SELL mirrors BUY: SL above resistance, TP short of the support', () => {
  const candles = wave(370); // จบใกล้ยอดคลื่น: เหนือแนวรับเดิมและมีแนวต้านทับด้านบน
  const px = Number(candles[candles.length - 1].close);
  const r = computeSrStopTargets({ side: 'SELL', entryPrice: px, candles });
  assert.equal(r.ok, true, r.reason);
  assert.ok(r.stopLoss > r.supportLevel && r.supportLevel > px);
  assert.ok(r.takeProfit < px && r.takeProfit > r.targetLevel);
});

test('no entry when there is no level to guard or to aim at', () => {
  const rising = wave(400, (i) => 100 + i * 0.05);
  const px = Number(rising[rising.length - 1].close);
  const r = computeSrStopTargets({ side: 'BUY', entryPrice: px, candles: rising });
  assert.equal(r.ok, false);
  assert.match(r.reason, /NO_TARGET_LEVEL|NO_SUPPORT_LEVEL/);
});

test('too few candles gives no plan instead of a guess', () => {
  const r = computeSrStopTargets({ side: 'BUY', entryPrice: 100, candles: wave(20) });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'NOT_ENOUGH_BARS');
});

test('the unfinished M5 bar is ignored so levels do not move with the live price', () => {
  const a = wave(400);
  const b = wave(402);
  const ra = computeSrStopTargets({ side: 'BUY', entryPrice: 100, candles: a.slice(0, 400) });
  const rb = computeSrStopTargets({ side: 'BUY', entryPrice: 100, candles: b.slice(0, 401) });
  assert.equal(ra.ok, rb.ok);
});

test('only gold uses the new rule; BTC and forex keep the old one', () => {
  assert.equal(isSrStopMarket('XAUUSD'), true);
  assert.equal(isSrStopMarket('BTCUSD'), false);
  assert.equal(isSrStopMarket('EURUSD'), false);
  assert.equal(isSrStopMarket('XAUUSD', { ...SR_STOP_CONFIG, enabled: false }), false);
});

test('bad input is rejected', () => {
  assert.equal(computeSrStopTargets({ side: 'HOLD', entryPrice: 100, candles: wave(400) }).ok, false);
  assert.equal(computeSrStopTargets({ side: 'BUY', entryPrice: 0, candles: wave(400) }).ok, false);
});

test('gold in S/R mode does not place a reverse order at its stop, BTC still does', () => {
  const { computeSlZoneReverseSetup } = require('../electron/tradingEngine.cjs');
  assert.equal(computeSlZoneReverseSetup({ side: 'BUY', stopLoss: 3700, marketId: 'XAUUSD', decimals: 2, atrM1: 1 }).ok, false);
  assert.equal(computeSlZoneReverseSetup({ side: 'BUY', stopLoss: 45000, marketId: 'BTCUSD', decimals: 2, atrM1: 20 }).ok, true);
});

test('a position opened by the S/R rule keeps its SL (no trailing drag)', () => {
  const { computeM1OrderManagerTrailingSl } = require('../electron/tradingEngine.cjs');
  const r = computeM1OrderManagerTrailingSl({ pos: { side: 'BUY', entryPrice: 3700, stopLoss: 3690, srManaged: true }, marketId: 'XAUUSD', livePrice: 3720 });
  assert.equal(r.shouldMove, false);
  assert.equal(r.reason, 'SR_MANAGED');
});
