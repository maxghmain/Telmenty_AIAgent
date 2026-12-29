import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { selectAutoBrainStrategy } = require('../electron/autoBrainRouter.cjs');
const { ensureShadowState, stepShadowLab } = require('../electron/shadowLab.cjs');

function flatCandles(base = 100, n = 60) {
  const arr = [];
  const t0 = Date.parse('2026-12-28T09:00:00Z');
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

test('Round 15: Auto Brain rejects high-WR strategy with tiny avgPnL (< $0.15/trade)', () => {
  const nowMs = Date.parse('2026-12-28T09:00:00Z'); // 16:00 ICT -> 15:00-19:00 ICT
  const candles = flatCandles(3600, 60);
  // 10 ไม้ WR 80% แต่กำไรรวมแค่ +$0.80 (เฉลี่ย +$0.08/ไม้ < $0.15) -> ต้องไม่ผ่าน hasProvenEdge
  const buckets = [{
    marketId: 'XAUUSD',
    planId: 'SHADOW:M1_ENGULF_BOUNCE',
    sessionWindow: '15:00-19:00 ICT',
    trades: 10,
    wins: 8,
    winRate: 80,
    netPnlUsd: 0.80,
    consecutiveLosses: 0,
    quarantined: false
  }];
  const res = selectAutoBrainStrategy({ marketId: 'XAUUSD', candles, brainBuckets: buckets, nowMs });
  assert.equal(res.hasProvenEdge, false);
});

test('Round 15: Auto Brain promotes strategy with >= 8 trades, WR >= 58%, and avgPnL >= $0.15/trade', () => {
  const nowMs = Date.parse('2026-12-28T09:00:00Z');
  const candles = flatCandles(3600, 60);
  // 10 ไม้ WR 70% กำไรรวม +$3.50 (เฉลี่ย +$0.35/ไม้ >= $0.15) -> ผ่าน hasProvenEdge
  const buckets = [{
    marketId: 'XAUUSD',
    planId: 'SHADOW:M1_ENGULF_BOUNCE',
    sessionWindow: '15:00-19:00 ICT',
    trades: 10,
    wins: 7,
    winRate: 70,
    netPnlUsd: 3.50,
    consecutiveLosses: 0,
    quarantined: false
  }];
  const res = selectAutoBrainStrategy({ marketId: 'XAUUSD', candles, brainBuckets: buckets, nowMs });
  assert.equal(res.hasProvenEdge, true);
  assert.equal(res.activePlanId, 'M1_ENGULF_BOUNCE');
});

test('Round 15: Shadow Lab Universal Auto-BE activates for M1_MICRO_SR at >= 60% SL distance', () => {
  const ledger = {};
  const state = ensureShadowState(ledger);
  const nowMs = Date.parse('2026-12-28T09:00:00Z');
  state.openOrders.push({
    id: 'sh-be-test',
    marketId: 'BTCUSD',
    planId: 'M1_MICRO_SR',
    side: 'BUY',
    entryPrice: 48000,
    sl: 47800, // slDist = 200 -> 60% = 120
    tp: 48400,
    atr: 50,
    spread: 5,
    peakMove: 130, // >= 120 (60% SL) -> Universal Auto-BE active!
    openedAt: nowMs - 60_000
  });
  const candles = flatCandles(48004, 65);
  stepShadowLab(ledger, {
    marketId: 'BTCUSD',
    candles,
    livePrice: 48004, // ถอยกลับมาที่ +4 (ต่ำกว่า beFloor = max(6, 2.5) = 6) -> ปิด SHADOW_AUTO_BE
    spread: 5,
    nowMs
  });
  const beClose = (state.recentClosed || []).find((c) => c.id === 'sh-be-test');
  assert.ok(beClose, 'Expected sh-be-test to close');
  assert.equal(beClose.closeReason, 'SHADOW_AUTO_BE');
});
