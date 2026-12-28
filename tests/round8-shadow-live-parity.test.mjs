/**
 * Unit Tests รอบที่ 8 (v2.362.0) — Shadow-to-Live 100% Parity
 * ทดสอบไส้แท่งเทียนชน SL, Real USD PnL ตามคู่เงิน, Auto Break-Even ใน Shadow Lab,
 * เกณฑ์ EDGE_MIN_TRADES=8 และ Quarantine เมื่อแพ้ติดกัน 2 ไม้
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { stepShadowLab } = require('../electron/shadowLab.cjs');
const { selectAutoBrainStrategy, getIctSessionWindow } = require('../electron/autoBrainRouter.cjs');

function makeFlatCandles(n = 40, price = 3600) {
  const out = [];
  const baseMs = Date.UTC(2026, 11, 28, 6, 0, 0);
  for (let i = 0; i < n; i += 1) {
    out.push({
      openTime: new Date(baseMs + i * 60_000).toISOString(),
      open: price,
      high: price + 1.0,
      low: price - 1.0,
      close: price,
      volume: 100
    });
  }
  return out;
}

test('Round 8: Shadow Lab catches intra-bar wick SL hit even when livePrice recovers', () => {
  const nowMs = Date.UTC(2026, 11, 28, 6, 30, 0);
  const candles = makeFlatCandles(40, 3600);
  // แท่งล่าสุดไส้ล่างลงไปแตะ 3595 (ชน SL ที่ 3597) แล้วเด้งกลับมาปิด 3601
  candles[candles.length - 1] = {
    openTime: new Date(nowMs).toISOString(),
    open: 3600,
    high: 3601.5,
    low: 3595.0,
    close: 3601.0,
    volume: 100
  };
  const ledger = {
    brainBuckets: [],
    shadowLab: {
      openOrders: [{
        id: 'test_wick_sl',
        marketId: 'XAUUSD',
        planId: 'GLOBAL_EMA_PULLBACK',
        sessionWindow: getIctSessionWindow(nowMs),
        side: 'BUY',
        entryPrice: 3600,
        sl: 3597,
        tp: 3606,
        peakMove: 0,
        atr: 2.0,
        spread: 0.2,
        openedAt: nowMs - 60_000
      }],
      totalSettled: 0,
      wins: 0,
      losses: 0,
      netPnlUsd: 0,
      promotedChallengers: [],
      byMarket: {},
      lastUpdatedAt: 0
    }
  };
  const state = stepShadowLab(ledger, { marketId: 'XAUUSD', candles, livePrice: 3601.0, spread: 0.2, nowMs });
  assert.equal(state.losses, 1, 'Expected wick SL hit to count as LOSS');
  assert.equal(state.wins, 0);
  assert.ok(state.netPnlUsd < 0 && state.netPnlUsd >= -3.5, `Expected realistic XAUUSD 0.01-lot loss (~-3.2), got ${state.netPnlUsd}`);
});

test('Round 8: Shadow Lab calculates realistic 0.01-lot USD PnL for AUDUSD (not inflated * 2.5)', () => {
  const nowMs = Date.UTC(2026, 11, 28, 6, 30, 0);
  const candles = makeFlatCandles(40, 0.6500);
  candles[candles.length - 1] = {
    openTime: new Date(nowMs).toISOString(),
    open: 0.6500,
    high: 0.6506,
    low: 0.6499,
    close: 0.6505,
    volume: 100
  };
  const ledger = {
    brainBuckets: [],
    shadowLab: {
      openOrders: [{
        id: 'test_aud_tp',
        marketId: 'AUDUSD',
        planId: 'GLOBAL_MACD_CROSS',
        sessionWindow: getIctSessionWindow(nowMs),
        side: 'BUY',
        entryPrice: 0.6500,
        sl: 0.6495,
        tp: 0.6505,
        peakMove: 0,
        atr: 0.0003,
        spread: 0.0001,
        openedAt: nowMs - 60_000
      }],
      totalSettled: 0,
      wins: 0,
      losses: 0,
      netPnlUsd: 0,
      promotedChallengers: [],
      byMarket: {},
      lastUpdatedAt: 0
    }
  };
  const state = stepShadowLab(ledger, { marketId: 'AUDUSD', candles, livePrice: 0.6505, spread: 0.0001, nowMs });
  assert.equal(state.wins, 1);
  // 0.0004 net points * 1000 = $0.40 (not $3.33 inflated!)
  assert.ok(state.netPnlUsd > 0 && state.netPnlUsd <= 0.6, `Expected realistic AUDUSD 0.01-lot profit (~$0.40), got $${state.netPnlUsd}`);
});

test('Round 8: Auto Brain requires >= 8 trades and quarantines after 2 consecutive losses', () => {
  const nowMs = Date.UTC(2026, 11, 28, 6, 30, 0);
  const sessionWindow = getIctSessionWindow(nowMs);
  const candles = makeFlatCandles(60, 3600);

  // 5 trades is no longer enough (must be >= 8)
  const res5 = selectAutoBrainStrategy({
    marketId: 'XAUUSD',
    candles,
    brainBuckets: [{
      marketId: 'XAUUSD',
      planId: 'SHADOW:GLOBAL_DONCHIAN_BREAK',
      sessionWindow,
      trades: 5,
      wins: 4,
      losses: 1,
      winRate: 80,
      netPnlUsd: 4.0,
      consecutiveLosses: 0,
      quarantined: 0,
      updatedAt: nowMs
    }],
    nowMs
  });
  assert.equal(res5.hasProvenEdge, false, '5 trades should not pass EDGE_MIN_TRADES=8');

  // 2 consecutive losses triggers quarantine
  const resQ = selectAutoBrainStrategy({
    marketId: 'XAUUSD',
    candles,
    brainBuckets: [{
      marketId: 'XAUUSD',
      planId: 'GLOBAL_DONCHIAN_BREAK',
      sessionWindow,
      trades: 10,
      wins: 8,
      losses: 2,
      winRate: 80,
      netPnlUsd: 8.0,
      consecutiveLosses: 2,
      quarantined: 0,
      updatedAt: nowMs
    }],
    nowMs
  });
  assert.equal(resQ.hasProvenEdge, false, '2 consecutive losses must quarantine the strategy');
});
