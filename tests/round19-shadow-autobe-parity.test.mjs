// Round 19 Unit Tests: SHADOW_AUTO_BE Parity (29 ธ.ค. 2026)
// ทดสอบ 2 บั๊กใน shadowLab.cjs:
// 1. ห้ามนับไส้แท่งเทียนที่เปิดก่อน ord.openedAt เป็น peakMove (กัน SHADOW_AUTO_BE ปิดเร็วใน 12 วินาที)
// 2. เมื่อ SHADOW_AUTO_BE ทำงาน ต้องปิดที่ราคา SL กันทุน (>= $0.00) เหมือน MT5 จริง ห้ามติดลบ -$1.02
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ensureShadowState, stepShadowLab } = require('../electron/shadowLab.cjs');

function makeCandles(count, basePrice, lastHigh, lastLow, lastOpenIso) {
  const arr = [];
  const baseMs = Date.parse(lastOpenIso) - (count - 1) * 60_000;
  for (let i = 0; i < count; i++) {
    const isLast = i === count - 1;
    arr.push({
      openTime: new Date(baseMs + i * 60_000).toISOString(),
      open: basePrice,
      high: isLast ? lastHigh : basePrice + 0.5,
      low: isLast ? lastLow : basePrice - 0.5,
      close: basePrice,
    });
  }
  return arr;
}

test('Round 19.1: Pre-entry candle wick must NOT trigger SHADOW_AUTO_BE prematurely', () => {
  const ledger = {};
  const state = ensureShadowState(ledger);
  const candleOpenMs = Date.parse('2026-12-29T01:50:00.000Z');
  // ไม้เปิดกลางแท่ง (+20s หลังเปิดแท่ง) และตรวจตอน +32s (ผ่านไปแค่ 12s)
  state.openOrders.push({
    id: 'test-pre-wick',
    marketId: 'XAUUSD',
    planId: 'M1_MICRO_SR',
    side: 'BUY',
    entryPrice: 3600.0,
    sl: 3598.0,
    tp: 3604.0,
    atr: 1.0,
    spread: 0.15,
    peakMove: 0,
    openedAt: candleOpenMs + 20_000,
    sessionWindow: '07:00-11:00 ICT',
  });
  // แท่งเดียวกันเคยมีไส้สูง 3602.50 ก่อนเปิดไม้ แต่ราคาปัจจุบันอยู่ที่ 3599.90
  const candles = makeCandles(35, 3600.0, 3602.5, 3599.5, '2026-12-29T01:50:00.000Z');
  const settled = [];
  stepShadowLab(ledger, {
    marketId: 'XAUUSD',
    candles,
    livePrice: 3599.9,
    spread: 0.15,
    nowMs: candleOpenMs + 32_000,
    onSettled: (r) => settled.push(r),
  });
  const closed = settled.find((r) => r.planId === 'M1_MICRO_SR');
  assert.equal(closed, undefined, 'ไม้เงาไม่ควรถูกปิดด้วยไส้แท่งเทียนก่อนเปิดไม้');
  const still = state.openOrders.find((o) => o.id === 'test-pre-wick');
  assert.ok(still, 'ไม้เงาต้องยังเปิดอยู่');
  assert.ok(still.peakMove < 0.5, `peakMove ต้องไม่รับไส้เก่ามาคิด (got ${still.peakMove})`);
});

test('Round 19.2: SHADOW_AUTO_BE must exit at BE stop level (>= $0.00), never -$1.02', () => {
  const ledger = {};
  const state = ensureShadowState(ledger);
  const openedAt = Date.parse('2026-12-29T01:50:00.000Z');
  // ไม้วิ่งบวกไปแล้ว +1.50 จุด (>= 60% ของ SL 2.00) -> เกณฑ์ Auto-BE ทำงานแล้ว
  state.openOrders.push({
    id: 'test-be-exit',
    marketId: 'XAUUSD',
    planId: 'GLOBAL_BB_REVERT',
    side: 'BUY',
    entryPrice: 3600.0,
    sl: 3598.0,
    tp: 3604.0,
    atr: 1.0,
    spread: 0.15,
    peakMove: 1.5,
    openedAt,
    sessionWindow: '07:00-11:00 ICT',
  });
  // แท่งถัดมาราคาย้อนลงแรงมาที่ 3598.98 (-$1.02) แต่ยังไม่ชน SL เดิม (3598.0)
  const candles = makeCandles(35, 3599.0, 3600.5, 3598.98, '2026-12-29T01:51:00.000Z');
  const settled = [];
  stepShadowLab(ledger, {
    marketId: 'XAUUSD',
    candles,
    livePrice: 3598.98,
    spread: 0.15,
    nowMs: openedAt + 72_000,
    onSettled: (r) => settled.push(r),
  });
  const closed = state.recentClosed.find((r) => r.id === 'test-be-exit');
  assert.ok(closed, 'ไม้เงาต้องปิดด้วย SHADOW_AUTO_BE');
  assert.equal(closed.closeReason, 'SHADOW_AUTO_BE');
  assert.ok(closed.pnlUsd >= 0, `SHADOW_AUTO_BE ต้องไม่ติดลบ (got ${closed.pnlUsd})`);
});
