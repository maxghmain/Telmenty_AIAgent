import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { selectAutoBrainStrategy } = require('../electron/autoBrainRouter.cjs');

function flatCandles(base = 3600, n = 60) {
  const arr = [];
  const t0 = Date.parse('2026-12-28T12:30:00Z');
  for (let i = 0; i < n; i++) {
    const c = base + ((i % 2 === 0) ? 0.1 : -0.1);
    arr.push({
      openTime: new Date(t0 + i * 60_000).toISOString(),
      open: c,
      high: c + 0.3,
      low: c - 0.3,
      close: c
    });
  }
  return arr;
}

test('Round 16: Auto Brain enforces US News Blackout ±15m (19:30 ICT Monday)', () => {
  // 2026-12-28T12:30:00Z = 19:30 ICT (Monday) -> อยู่ในช่วง News Blackout 19:15-19:45 ICT
  const nowMs = Date.parse('2026-12-28T12:30:00Z');
  const candles = flatCandles(3600, 60);
  const buckets = [{
    marketId: 'XAUUSD',
    planId: 'SHADOW:M1_ENGULF_BOUNCE',
    sessionWindow: '19:00-23:00 ICT',
    trades: 12,
    wins: 10,
    winRate: 83.3,
    netPnlUsd: 6.0,
    consecutiveLosses: 0,
    quarantined: false
  }];
  const res = selectAutoBrainStrategy({ marketId: 'XAUUSD', candles, brainBuckets: buckets, nowMs });
  assert.equal(res.shockVeto, true);
  assert.equal(res.hasProvenEdge, false);
  assert.equal(res.activePlanId, 'HOLD');
});

test('Round 16: Auto Brain blocks M5_FULL_BAR during SIDEWAY regime', () => {
  // 2026-12-28T09:00:00Z = 16:00 ICT (นอกช่วง News Blackout)
  const nowMs = Date.parse('2026-12-28T09:00:00Z');
  const candles = flatCandles(3600, 60);
  const buckets = [{
    marketId: 'XAUUSD',
    planId: 'SHADOW:M5_FULL_BAR',
    sessionWindow: '15:00-19:00 ICT',
    trades: 20,
    wins: 15,
    winRate: 75,
    netPnlUsd: 8.0,
    consecutiveLosses: 0,
    quarantined: false
  }];
  const res = selectAutoBrainStrategy({ marketId: 'XAUUSD', candles, brainBuckets: buckets, nowMs });
  assert.equal(res.regime, 'SIDEWAY');
  assert.equal(res.hasProvenEdge, false);
  assert.notEqual(res.activePlanId, 'M5_FULL_BAR');
});
