/**
 * Unit Tests รอบที่ 6 (v2.356.0) — Global Strategy Arena
 * ทดสอบคลัง 8 กลยุทธ์มาตรฐานโลก + Shadow Lab คู่ขนาน + Auto Brain คัดตัวอันดับ 1 มาเทรดจริง
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  GLOBAL_STRATEGY_META,
  GLOBAL_PLAN_IDS,
  evaluateGlobalStrategy,
  evaluateAllGlobalStrategies,
  buildSafeStops
} = require('../electron/globalStrategies.cjs');
const { selectAutoBrainStrategy, getIctSessionWindow } = require('../electron/autoBrainRouter.cjs');
const { stepShadowLab } = require('../electron/shadowLab.cjs');

function makeTrendCandles(n = 60, start = 3600, step = 0.6) {
  const out = [];
  const baseMs = Date.UTC(2026, 11, 28, 6, 0, 0);
  let price = start;
  for (let i = 0; i < n; i += 1) {
    const open = price;
    const close = open + step;
    out.push({
      openTime: new Date(baseMs + i * 60_000).toISOString(),
      open,
      high: Math.max(open, close) + 0.4,
      low: Math.min(open, close) - 0.4,
      close,
      volume: 100
    });
    price = close;
  }
  return out;
}

test('Round 6: GLOBAL_STRATEGY_META has 11 world-standard strategies (8 + 3 Round 12)', () => {
  assert.equal(GLOBAL_PLAN_IDS.length, 11);
  assert.equal(Object.keys(GLOBAL_STRATEGY_META).length, 11);
  assert.ok(GLOBAL_PLAN_IDS.includes('GLOBAL_EMA_PULLBACK'));
  assert.ok(GLOBAL_PLAN_IDS.includes('GLOBAL_DONCHIAN_BREAK'));
  assert.ok(GLOBAL_PLAN_IDS.includes('GLOBAL_RSI_REVERSAL'));
});

test('Round 6: buildSafeStops enforces per-market MAX_SL_DIST_BY_MARKET on XAUUSD', () => {
  const stops = buildSafeStops({ marketId: 'XAUUSD', side: 'BUY', price: 3600, atr: 6.0, slAtr: 1.5, tpAtr: 2.2, spread: 0.2 });
  assert.ok(stops.slDist <= 3.5, `Expected XAUUSD slDist <= 3.5, got ${stops.slDist}`);
  assert.ok(stops.sl >= 3596.5);
  assert.ok(stops.tp > 3600);
});

test('Round 6: Donchian breakout triggers BUY when price breaks 20-bar high', () => {
  const candles = makeTrendCandles(50, 3600, 0.5);
  const lastClose = candles[candles.length - 1].close;
  const sig = evaluateGlobalStrategy('GLOBAL_DONCHIAN_BREAK', {
    marketId: 'XAUUSD',
    candles,
    livePrice: lastClose + 2.0,
    spread: 0.2
  });
  assert.ok(sig, 'Expected GLOBAL_DONCHIAN_BREAK BUY signal');
  assert.equal(sig.side, 'BUY');
  assert.ok(sig.sl < lastClose + 2.0);
  assert.ok(sig.tp > lastClose + 2.0);
});

test('Round 6: Auto Brain scores all 13 strategies and promotes winning global strategy', () => {
  const nowMs = Date.UTC(2026, 11, 28, 6, 30, 0);
  const sessionWindow = getIctSessionWindow(nowMs);
  const candles = makeTrendCandles(60, 3600, 0.8);
  const brainBuckets = [
    {
      marketId: 'XAUUSD',
      planId: 'SHADOW:GLOBAL_DONCHIAN_BREAK',
      sessionWindow,
      trades: 10,
      wins: 8,
      losses: 2,
      winRate: 80,
      netPnlUsd: 25,
      consecutiveLosses: 0,
      quarantined: 0,
      updatedAt: nowMs
    }
  ];
  const decision = selectAutoBrainStrategy({
    marketId: 'XAUUSD',
    candles,
    brainBuckets,
    nowMs,
    allowM5: true
  });
  assert.equal(decision.candidates.length, 16, 'Expected 5 core + 11 global strategies');
  assert.equal(decision.activePlanId, 'GLOBAL_DONCHIAN_BREAK');
  assert.equal(decision.strategiesMap.globalDonchian, true);
  assert.equal(decision.hasProvenEdge, true);
});

test('Round 6: Shadow Lab opens global strategy shadow orders alongside core strategies', () => {
  const ledger = { brainBuckets: [] };
  const candles = makeTrendCandles(60, 3600, 0.8);
  const lastClose = candles[candles.length - 1].close;
  const nowMs = Date.UTC(2026, 11, 28, 6, 30, 0);
  const state = stepShadowLab(ledger, {
    marketId: 'XAUUSD',
    candles,
    livePrice: lastClose + 2.0,
    spread: 0.2,
    nowMs
  });
  const globalOpened = state.openOrders.filter((o) => o.planId.startsWith('GLOBAL_'));
  assert.ok(globalOpened.length >= 1, `Expected at least 1 GLOBAL_* shadow order, got ${globalOpened.length}`);
  assert.ok(evaluateAllGlobalStrategies({ marketId: 'XAUUSD', candles, livePrice: lastClose + 2.0, spread: 0.2 }).length >= 1);
});
