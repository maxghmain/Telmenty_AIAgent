/**
 * เทสต์รอบที่ 5: เพดาน SL สูงสุดต่อคู่เงิน (XAUUSD <= $3.50 ที่ 0.01 lot), เพดาน TP 2.5 ATR และ Auto Break-Even (RULE-28)
 * จำลองเคสจริงจากหน้าจอ (BUY XAUUSD 3615.06 -> ขึ้น 3618.5 -> เทลง 3607.07)
 * (28 ธ.ค. 2026)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { MAX_SL_DIST_BY_MARKET, clampSlToMarketCap, autoBreakEvenFloor, backstopStops } = require('../electron/breakoutTrail.cjs');
const { microPlan } = require('../electron/microSr.cjs');

test('backstopStops + marketId: จำกัด SL ทองไม่เกิน 3.5 จุด (-$3.50 ที่ 0.01 lot) และ TP ไม่เกิน 2.5 ATR', () => {
  // เคสจริง: BUY XAUUSD 3615.06, reverseLevel 3611.3, M5 ATR 4.2 (เดิม SL = 3607.07 ห่าง 7.99 จุด, TP = 3636 ห่าง 20.9 จุด)
  const stops = backstopStops({
    side: 'BUY',
    price: 3615.06,
    reverseLevel: 3611.3,
    atr: 4.2,
    digits: 2,
    marketId: 'XAUUSD',
    capTp: true
  });
  assert.equal(stops.sl, 3611.56); // 3615.06 - 3.50 = 3611.56 (ไม่โดน -$7.99 อีก)
  assert.equal(stops.tp, 3625.56); // 3615.06 + 2.5 * 4.2 = 3625.56 (ไปถึงได้จริงกว่า 3636)
  assert.ok(3615.06 - stops.sl <= MAX_SL_DIST_BY_MARKET.XAUUSD + 1e-6);
});

test('microPlan + marketId: จำกัด SL ทองไม่เกิน 3.5 จุดเมื่อ M1 ATR สูง', () => {
  const levels = { atr: 2.7, supports: [3619.0], resistances: [3627.0] };
  const plan = microPlan(levels, { side: 'BUY', level: 3619.0, entry: 3619.0 }, 0.3, undefined, 'XAUUSD');
  assert.equal(Number((3619.0 - plan.sl).toFixed(2)), 3.5);
  assert.ok(plan.tp <= 3619.0 + 2.0 * 2.7 + 1e-6);
});

test('autoBreakEvenFloor: เมื่อราคาวิ่งบวกเกิน 0.5 ATR (เช่น ทอง +3.5 จุด) ล็อกหน้าทุน +0.05 ATR ทันที', () => {
  assert.equal(autoBreakEvenFloor(1.5, 4.2), null); // ยังไม่ถึง 0.5 * 4.2 = 2.1
  const be = autoBreakEvenFloor(3.5, 4.2); // ถึงแล้ว -> ล็อก +0.21 จุด
  assert.equal(Number(be.toFixed(2)), 0.21);
});

test('clampSlToMarketCap: ไม่คลาย SL ที่แคบกว่าเพดานอยู่แล้ว', () => {
  const tight = clampSlToMarketCap({ side: 'BUY', entryPrice: 3615, sl: 3613, marketId: 'XAUUSD', digits: 2 });
  assert.equal(tight, 3613);
});
