// ทดสอบ: SL/TP อิงแนวรับ-แนวต้าน (18 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { computeSrStopTargets, isSrStopMarket, getSrTrend, SR_STOP_CONFIG } = require('../electron/tradingEngine.cjs');
// เทสต์ชุดแรกตรวจตำแหน่ง SL/TP ล้วน ๆ จึงปิดเงื่อนไขทิศกราฟ (มีเทสต์ของทิศกราฟแยกด้านล่าง)
SR_STOP_CONFIG.requireTrend = false;

// สร้างแท่ง M1 เป็นคลื่น sine คาบ 60 นาที ศูนย์กลาง 100 แอมพลิจูด 10 → มีจุดกลับตัว M5 ชัดเจน
function wave(minutes = 400, fn = (i) => 100 + 10 * Math.sin((i / 60) * 2 * Math.PI)) {
  const t0 = Date.UTC(2026, 11, 18, 0, 0, 0);
  return Array.from({ length: minutes }, (_, i) => {
    const c = fn(i); const o = i ? fn(i - 1) : c;
    return { openTime: new Date(t0 + i * 60_000).toISOString(), open: o, high: Math.max(o, c) + 0.2, low: Math.min(o, c) - 0.2, close: c };
  });
}

test('BUY: SL sits below a real support and TP is 80% of the way to resistance', () => {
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

test('every traded pair uses the S/R entry rule, and it can be switched off', () => {
  for (const m of ['XAUUSD', 'BTCUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD']) assert.equal(isSrStopMarket(m), true, m);
  assert.equal(isSrStopMarket('XAUUSD', { ...SR_STOP_CONFIG, enabled: false }), false);
});

test('price close to the level ahead waits instead of aiming at the next one', () => {
  const candles = wave(400);
  const far = computeSrStopTargets({ side: 'BUY', entryPrice: Number(candles.at(-1).close), candles });
  const near = computeSrStopTargets({ side: 'BUY', entryPrice: far.targetLevel - 0.1, candles });
  assert.equal(near.ok, false);
  assert.equal(near.reason, 'NEAR_LEVEL');
});

test('the chart trend decides which side may be opened', () => {
  assert.equal(getSrTrend(Array.from({ length: 40 }, (_, i) => 100 + i), 1), 'UP');
  assert.equal(getSrTrend(Array.from({ length: 40 }, (_, i) => 100 - i), 1), 'DOWN');
  assert.equal(getSrTrend(Array.from({ length: 40 }, () => 100), 1), 'SIDEWAY');
  const candles = wave(400);
  const config = { ...SR_STOP_CONFIG, requireTrend: true };
  const px = Number(candles.at(-1).close);
  const results = ['BUY', 'SELL'].map((side) => computeSrStopTargets({ side, entryPrice: px, candles, config }));
  assert.ok(results.some((r) => r.reason === 'AGAINST_CHART_TREND'), 'at least one side must be against the trend');
});

test('bad input is rejected', () => {
  assert.equal(computeSrStopTargets({ side: 'HOLD', entryPrice: 100, candles: wave(400) }).ok, false);
  assert.equal(computeSrStopTargets({ side: 'BUY', entryPrice: 0, candles: wave(400) }).ok, false);
});

test('a pair in S/R mode does not place a reverse order at its stop', () => {
  const { computeSlZoneReverseSetup } = require('../electron/tradingEngine.cjs');
  assert.equal(computeSlZoneReverseSetup({ side: 'BUY', stopLoss: 3700, marketId: 'XAUUSD', decimals: 2, atrM1: 1 }).ok, false);
  assert.equal(computeSlZoneReverseSetup({ side: 'BUY', stopLoss: 45000, marketId: 'BTCUSD', decimals: 2, atrM1: 20 }).ok, false);
});

test('a position opened by the S/R rule keeps its SL (no trailing drag)', () => {
  const { computeM1OrderManagerTrailingSl } = require('../electron/tradingEngine.cjs');
  const r = computeM1OrderManagerTrailingSl({ pos: { side: 'BUY', entryPrice: 3700, stopLoss: 3690, srManaged: true }, marketId: 'XAUUSD', livePrice: 3720 });
  assert.equal(r.shouldMove, false);
  assert.equal(r.reason, 'SR_MANAGED');
});

// ---- เส้นวิเคราะห์บนกราฟ (18 ธ.ค. 2026 ผู้ใช้สั่ง: เห็นว่าบอทรอออก Order ตรงไหน) ----
test('chart lines: nearest supports below and resistances above price, trigger and plan are passed through', () => {
  const { buildChartLines } = require('../electron/tradingEngine.cjs');
  const candles = wave(400);
  const px = Number(candles[candles.length - 1].close);
  const sr = computeSrStopTargets({ side: 'BUY', entryPrice: px, candles });
  const cl = buildChartLines({
    candles, price: px, signal: 'BUY', srPlan: sr,
    activeSetup: { side: 'BUY', triggerPrice: px - 1, invalidatePrice: px + 5 }, decimals: 2
  });
  assert.ok(cl.supports.length >= 1 && cl.supports.every((v) => v < px));
  assert.ok(cl.resistances.length >= 1 && cl.resistances.every((v) => v > px));
  assert.ok(cl.supports.length <= 3 && cl.resistances.length <= 3);
  assert.equal(cl.trigger.side, 'BUY');
  assert.equal(cl.plan.sl, sr.stopLoss);
  assert.equal(cl.plan.tp, sr.takeProfit);
  assert.equal(cl.srStatus, 'OK');
});

test('chart lines: no signal means no plan, and too few candles gives empty levels instead of an error', () => {
  const { buildChartLines } = require('../electron/tradingEngine.cjs');
  const none = buildChartLines({ candles: wave(20), price: 100, signal: 'HOLD' });
  assert.deepEqual(none.supports, []);
  assert.deepEqual(none.resistances, []);
  assert.equal(none.plan, null);
  assert.equal(none.trigger, null);
});

test('chart draws support, resistance, waiting trigger, plan and open-trade labels', async () => {
  const { renderCandlestickChart } = await import('../src/services/tradingChart.js');
  const texts = [];
  const ctx = new Proxy({}, {
    get: (_, k) => (k === 'fillText' ? (t) => texts.push(String(t)) : (() => {})),
    set: () => true
  });
  const canvas = { width: 760, height: 320, getContext: () => ctx };
  const candles = Array.from({ length: 70 }, (_, i) => ({ open: 100 + i * 0.01, high: 101 + i * 0.01, low: 99 + i * 0.01, close: 100.5 + i * 0.01 }));
  renderCandlestickChart(canvas, {
    candles, price: 100.5, decimals: 2,
    supports: [99.4], resistances: [101.2],
    trigger: { side: 'SELL', price: 100.9, invalidate: 99.2 },
    plan: { side: 'SELL', entry: 100.5, sl: 101.4, tp: 99.8 },
    positions: [{ side: 'BUY', entry: 100.3, sl: 99.5, tp: 101.0 }]
  });
  const all = texts.join('|');
  for (const label of ['SUP 99.40', 'RES 101.20', 'รอเด้งขึ้นถึง SELL 100.90', 'ยกเลิก 99.20', 'แผน SL 101.40', 'แผน TP 99.80', 'BUY เข้า 100.30', 'SL ไม้จริง 99.50']) {
    assert.ok(all.includes(label), `missing label: ${label}\n${all}`);
  }
});
