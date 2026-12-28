/**
 * Unit Tests รอบที่ 12 (v2.369.0) — M15 Trend Pullback, ICT Sweep + FVG, Bounded Sideway Grid
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { evaluateGlobalStrategy, GLOBAL_PLAN_IDS } = require('../electron/globalStrategies.cjs');

function makeFlat(n = 40, base = 3600) {
  const out = [];
  const t0 = Date.UTC(2026, 11, 28, 6, 0, 0);
  for (let i = 0; i < n; i += 1) {
    const p = base + (i % 2 === 0 ? 0.4 : -0.4);
    out.push({ openTime: new Date(t0 + i * 60_000).toISOString(), open: p, high: p + 0.8, low: p - 0.8, close: p, volume: 100 });
  }
  return out;
}

test('Round 12: 3 new strategies registered in GLOBAL_PLAN_IDS', () => {
  assert.ok(GLOBAL_PLAN_IDS.includes('GLOBAL_M15_PULLBACK'));
  assert.ok(GLOBAL_PLAN_IDS.includes('GLOBAL_ICT_SWEEP_FVG'));
  assert.ok(GLOBAL_PLAN_IDS.includes('GLOBAL_BOUNDED_GRID'));
});

test('Round 12: ICT Sweep + FVG triggers BUY when wick sweeps 15-bar low and reclaims inside', () => {
  const candles = makeFlat(40, 3600);
  const lo15 = Math.min(...candles.slice(-16, -1).map((c) => c.low));
  candles[candles.length - 1] = {
    openTime: candles[candles.length - 1].openTime,
    open: lo15 - 0.1,
    high: lo15 + 1.0,
    low: lo15 - 1.5,
    close: lo15 + 0.8,
    volume: 150
  };
  const sig = evaluateGlobalStrategy('GLOBAL_ICT_SWEEP_FVG', { marketId: 'XAUUSD', candles, livePrice: lo15 + 0.8, spread: 0.2 });
  assert.ok(sig, 'Expected ICT Sweep BUY signal');
  assert.equal(sig.side, 'BUY');
  assert.ok(sig.slDist <= 3.5);
});

test('Round 12: Bounded Sideway Grid triggers BUY near lower 20-bar range in flat market', () => {
  const candles = makeFlat(40, 3600);
  const lo20 = Math.min(...candles.slice(-21, -1).map((c) => c.low));
  candles[candles.length - 1] = {
    openTime: candles[candles.length - 1].openTime,
    open: lo20 + 0.05,
    high: lo20 + 0.35,
    low: lo20,
    close: lo20 + 0.25,
    volume: 100
  };
  const sig = evaluateGlobalStrategy('GLOBAL_BOUNDED_GRID', { marketId: 'XAUUSD', candles, livePrice: lo20 + 0.25, spread: 0.2 });
  assert.ok(sig, 'Expected Bounded Sideway Grid BUY signal');
  assert.equal(sig.side, 'BUY');
  assert.ok(sig.slDist <= 3.5);
});
