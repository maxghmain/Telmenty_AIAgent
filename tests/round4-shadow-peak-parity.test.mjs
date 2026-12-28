/**
 * เทสต์รอบที่ 4: TP ที่ไปถึงได้จริง (microPlan cap), Shadow Lab Peak-Retrace/SL-Trail parity กับเทรดจริงและ Backtest (RULE-28)
 * (28 ธ.ค. 2026)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { microPlan } = require('../electron/microSr.cjs');
const { stepShadowLab } = require('../electron/shadowLab.cjs');

test('microPlan: จำกัดเพดาน TP ไม่ให้ไกลเกิน maxTargetAtr (2.0 ATR) แต่ยังคงแนวฝั่งตรงข้ามที่ใกล้กว่าไว้', () => {
  // แนวต้านไกลมาก (10 ATR) → ถูกจำกัดที่ 2.0 ATR (100 + 4 = 104)
  const farLevels = { atr: 2, supports: [100], resistances: [120] };
  const farPlan = microPlan(farLevels, { side: 'BUY', level: 100, entry: 100 }, 0.2, undefined, 'BTCUSD');
  assert.equal(farPlan.tp, 104);
  assert.equal(farPlan.sl, 96);

  // แนวต้านอยู่ใกล้ (1.2 ATR = 102.4 -> เผื่อ 0.1 ATR = 102.2) → ใช้แนวต้านจริง
  const nearLevels = { atr: 2, supports: [100], resistances: [102.4] };
  const nearPlan = microPlan(nearLevels, { side: 'BUY', level: 100, entry: 100 }, 0.2, undefined, 'BTCUSD');
  assert.equal(Number(nearPlan.tp.toFixed(2)), 102.2);
});

test('shadowLab: ปิดไม้เงาด้วย Peak-Profit Retrace เมื่อกำไรวิ่งเกินเกณฑ์แล้วย่อ 30% (ตรงกับเทรดจริงและ Backtest)', () => {
  const baseMs = Date.UTC(2026, 11, 28, 5, 0, 0);
  const candles = Array.from({ length: 40 }, (_, i) => ({
    openTime: baseMs - (40 - i) * 60_000,
    open: 2600,
    high: 2602,
    low: 2598,
    close: 2600
  }));
  const ledger = {
    shadowLab: {
      openOrders: [
        { id: 'pk1', marketId: 'XAUUSD', planId: 'M1_MICRO_SR', sessionWindow: '11:00-15:00 ICT', side: 'BUY', entryPrice: 2600, sl: 2590, tp: 2620, peakMove: 0, atr: 2, spread: 0, openedAt: baseMs - 60_000 }
      ],
      totalSettled: 0, wins: 0, losses: 0, netPnlUsd: 0, promotedChallengers: [], byMarket: {}, lastUpdatedAt: 0
    },
    brainBuckets: []
  };

  // วิ่งขึ้นไป +4 (เกิน startMove 1 ATR = 2) → ยังไม่ปิดเพราะยังไม่ย่อ
  stepShadowLab(ledger, { marketId: 'XAUUSD', candles, livePrice: 2604, spread: 0, nowMs: baseMs, peakRetraceEnabled: true });
  assert.equal(ledger.shadowLab.openOrders.some((o) => o.id === 'pk1'), true);

  // ย่อลงมาที่ 2602.5 (move = 2.5 <= 0.7 * 4 = 2.8) → ปิดเก็บกำไรทันที
  stepShadowLab(ledger, { marketId: 'XAUUSD', candles, livePrice: 2602.5, spread: 0, nowMs: baseMs + 5000, peakRetraceEnabled: true });
  assert.equal(ledger.shadowLab.openOrders.some((o) => o.id === 'pk1'), false);
  assert.equal(ledger.shadowLab.wins, 1);
  assert.ok(ledger.shadowLab.netPnlUsd > 0);
});
