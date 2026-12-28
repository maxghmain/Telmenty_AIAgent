/**
 * Unit Tests รอบที่ 13 (v2.370.0) — ปลดล็อก GLOBAL_BOUNDED_GRID สูงสุด 3 ไม้/คู่เงิน (ห่าง 0.8 ATR)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { stepShadowLab } = require('../electron/shadowLab.cjs');

function makeFlat(n = 40, base = 3600) {
  const out = [];
  const t0 = Date.UTC(2026, 11, 28, 6, 0, 0);
  for (let i = 0; i < n; i += 1) {
    const p = base + (i % 2 === 0 ? 0.4 : -0.4);
    out.push({ openTime: new Date(t0 + i * 60_000).toISOString(), open: p, high: p + 0.8, low: p - 0.8, close: p, volume: 100 });
  }
  return out;
}

test('Round 13: GLOBAL_BOUNDED_GRID allows up to 3 stacked shadow orders spaced >= 0.8 ATR', () => {
  const nowMs = Date.UTC(2026, 11, 28, 6, 40, 0);
  const candles = makeFlat(40, 3600);
  const lo20 = Math.min(...candles.slice(-21, -1).map((c) => c.low));
  candles[candles.length - 1] = {
    openTime: new Date(nowMs).toISOString(),
    open: lo20 + 0.05,
    high: lo20 + 0.35,
    low: lo20,
    close: lo20 + 0.25,
    volume: 100
  };
  const ledger = {
    brainBuckets: [],
    shadowLab: {
      openOrders: [{
        id: 'grid_1',
        marketId: 'XAUUSD',
        planId: 'GLOBAL_BOUNDED_GRID',
        sessionWindow: '11:00-15:00 ICT',
        side: 'BUY',
        entryPrice: lo20 + 2.5,
        sl: lo20 - 1.0,
        tp: lo20 + 4.5,
        peakMove: 0,
        atr: 1.5,
        spread: 0.2,
        openedAt: nowMs - 120_000
      }],
      recentClosed: [],
      totalSettled: 0,
      wins: 0,
      losses: 0,
      netPnlUsd: 0,
      promotedChallengers: [],
      byMarket: {},
      lastUpdatedAt: 0
    }
  };
  const state = stepShadowLab(ledger, { marketId: 'XAUUSD', candles, livePrice: lo20 + 0.25, spread: 0.2, nowMs });
  const gridOrders = state.openOrders.filter((o) => o.marketId === 'XAUUSD' && o.planId === 'GLOBAL_BOUNDED_GRID');
  assert.equal(gridOrders.length, 2, `Expected 2 stacked GLOBAL_BOUNDED_GRID orders, got ${gridOrders.length}`);
});
