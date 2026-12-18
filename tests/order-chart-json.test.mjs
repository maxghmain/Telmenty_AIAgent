// ทดสอบภาพกราฟย่อของ Order (18 ธ.ค. 2026): ช่วงแท่งที่เก็บ, รวมแท่งตอนเข้าไม้, ขนาด, และส่งไปกับ Order ตอนปิดไม้
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-chartjson-'));
process.env.USERPROFILE = home;
process.env.HOME = home;
const require = createRequire(import.meta.url);
const { buildOrderChartJson, AutoTradingEngine } = require('../electron/tradingEngine.cjs');

const T0 = Date.UTC(2026, 11, 18, 3, 0, 0);
const m1 = (i) => ({ openTime: new Date(T0 + i * 60_000).toISOString(), open: 3700 + i * 0.1, high: 3701 + i * 0.1, low: 3699 + i * 0.1, close: 3700.5 + i * 0.1 });
const series = (from, to) => Array.from({ length: to - from + 1 }, (_, k) => m1(from + k));

test('keeps candles from 30 minutes before entry to 2 minutes after close', () => {
  const text = buildOrderChartJson({ candles: series(0, 200), openedMs: T0 + 100 * 60_000, closedMs: T0 + 110 * 60_000 });
  const c = JSON.parse(text);
  assert.equal(c.candles[0][0], Math.round((T0 + 70 * 60_000) / 1000));
  assert.equal(c.candles.at(-1)[0], Math.round((T0 + 112 * 60_000) / 1000));
  assert.equal(c.openedSec, Math.round((T0 + 100 * 60_000) / 1000));
  assert.equal(c.srSource, 'ATR');
});

test('candles saved at entry fill the gap when a long trade pushed them out of the live buffer', () => {
  const entryRows = series(70, 100).map((c) => [Math.round(Date.parse(c.openTime) / 1000), c.open, c.high, c.low, c.close]);
  const text = buildOrderChartJson({ candles: series(180, 300), entryRows, openedMs: T0 + 100 * 60_000, closedMs: T0 + 290 * 60_000 });
  const times = JSON.parse(text).candles.map((r) => r[0]);
  assert.ok(times.includes(Math.round((T0 + 90 * 60_000) / 1000)), 'entry-time candle should be present');
  assert.equal(new Set(times).size, times.length, 'no duplicate times');
  assert.deepEqual([...times].sort((a, b) => a - b), times);
});

test('lines seen at entry are stored; too few candles or bad times give an empty string', () => {
  const text = buildOrderChartJson({
    candles: series(0, 60), openedMs: T0 + 30 * 60_000, closedMs: T0 + 40 * 60_000, srManaged: true,
    srLines: { supports: [3699, 3698, 3697, 3696], resistances: [3710], trigger: { side: 'BUY', price: 3702, invalidate: 3690 } }
  });
  const c = JSON.parse(text);
  assert.deepEqual(c.lines.supports, [3699, 3698, 3697]);
  assert.equal(c.lines.trigger.price, 3702);
  assert.equal(c.srSource, 'SR');
  assert.equal(buildOrderChartJson({ candles: [m1(1)], openedMs: T0, closedMs: T0 + 1000 }), '');
  assert.equal(buildOrderChartJson({ candles: series(0, 60), openedMs: 0, closedMs: 5 }), '');
});

test('the chart stays under 15,000 characters', () => {
  const text = buildOrderChartJson({ candles: series(0, 400), openedMs: T0, closedMs: T0 + 399 * 60_000 });
  assert.ok(text.length <= 15_000);
});

test('closing a trade sends its chart to the cloud together with the order', async () => {
  const pushed = [];
  const eng = new AutoTradingEngine({
    dataDir: fs.mkdtempSync(path.join(home, 'data-')),
    getMt5Auth: async () => ({}),
    pushCloudTradeOrder: async (o) => { pushed.push(o); return { ok: true }; }
  });
  eng.ledger.executionMode = 'PAPER';
  // เวลาใช้ "ตอนนี้" เพราะ closePositionRecord ตั้ง closedAt = ตอนปิดจริง
  const base = Date.now() - 120 * 60_000;
  eng.runtimeCandles = { XAUUSD: Array.from({ length: 120 }, (_, i) => ({ ...m1(i), openTime: new Date(base + i * 60_000).toISOString() })) };
  const openedAt = new Date(base + 90 * 60_000).toISOString();
  eng.closePositionRecord({
    id: 'pos_XAUUSD_x', marketId: 'XAUUSD', side: 'BUY', lot: 0.01, units: 1, entryPrice: 3710, stopLoss: 3700, takeProfit: 3720,
    openedAt, srManaged: true, srLines: { supports: [3705], resistances: [3725], trigger: null }
  }, 3715, 'HARD_TP_HIT');
  assert.equal(pushed.length, 1);
  const chart = JSON.parse(pushed[0].chartJson);
  assert.equal(chart.srSource, 'SR');
  assert.deepEqual(chart.lines.supports, [3705]);
  assert.ok(chart.candles.length > 10);
});
