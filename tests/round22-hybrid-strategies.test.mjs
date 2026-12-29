// Round 22 Unit Tests: Hybrid Confluence Strategies (HYBRID_BB_SWEEP_RR2 & HYBRID_SR_SWEEP_FVG) (29 ธ.ค. 2026)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { GLOBAL_PLAN_IDS, evaluateGlobalStrategy } = require('../electron/globalStrategies.cjs');

function makeFlatCandles(n = 30, base = 3600) {
  const out = [];
  const t0 = Date.UTC(2026, 11, 29, 2, 0, 0);
  for (let i = 0; i < n; i++) {
    const drift = (i % 2 === 0 ? 0.3 : -0.3);
    out.push({
      openTime: new Date(t0 + i * 60_000).toISOString(),
      open: base + drift,
      high: base + 0.6,
      low: base - 0.6,
      close: base - drift,
      volume: 100
    });
  }
  return out;
}

test('Round 22.1: HYBRID_BB_SWEEP_RR2 & HYBRID_SR_SWEEP_FVG are registered in GLOBAL_PLAN_IDS', () => {
  assert.ok(GLOBAL_PLAN_IDS.includes('HYBRID_BB_SWEEP_RR2'));
  assert.ok(GLOBAL_PLAN_IDS.includes('HYBRID_SR_SWEEP_FVG'));
});

test('Round 22.2: HYBRID_BB_SWEEP_RR2 triggers BUY on BB lower sweep with wick >= 45% and blocks high spread', () => {
  const candles = makeFlatCandles(60, 3600);
  // แท่งล่าสุดกวาดไส้ลงทะลุ BB ล่างแล้วดึงกลับขึ้นมาปิดเหนือ BB ล่าง (wick >= 45%)
  candles[candles.length - 1] = {
    openTime: new Date(Date.UTC(2026, 11, 29, 2, 30, 0)).toISOString(),
    open: 3599.8,
    high: 3600.2,
    low: 3597.5,
    close: 3600.1,
    volume: 150
  };
  const sig = evaluateGlobalStrategy('HYBRID_BB_SWEEP_RR2', { marketId: 'XAUUSD', candles, livePrice: 3600.1, spread: 0.15 });
  assert.ok(sig && sig.side === 'BUY', 'ต้องเกิดสัญญาณ BUY เมื่อกวาด BB ล่างพร้อมไส้ >= 45%');
  // ทดสอบ Spread-to-SL Guard: ถ้า spread สูงเกิน 25% ของ SL ต้องถูกบล็อก
  const blocked = evaluateGlobalStrategy('HYBRID_BB_SWEEP_RR2', { marketId: 'XAUUSD', candles, livePrice: 3600.1, spread: 1.5 });
  assert.equal(blocked, null, 'Spread-to-SL Guard ต้องบล็อกเมื่อ spread > 25% ของ SL');
});

test('Round 22.3: HYBRID_SR_SWEEP_FVG triggers BUY on 12-bar support sweep with strong body', () => {
  const candles = makeFlatCandles(60, 3600);
  candles[candles.length - 1] = {
    openTime: new Date(Date.UTC(2026, 11, 29, 2, 30, 0)).toISOString(),
    open: 3599.4,
    high: 3600.4,
    low: 3598.4,
    close: 3600.2,
    volume: 150
  };
  const sig = evaluateGlobalStrategy('HYBRID_SR_SWEEP_FVG', { marketId: 'XAUUSD', candles, livePrice: 3600.2, spread: 0.15 });
  assert.ok(sig && sig.side === 'BUY', 'ต้องเกิดสัญญาณ BUY เมื่อกวาดแนวรับ 12 แท่งแล้วปิดกลับพร้อมแรงส่ง');
});
