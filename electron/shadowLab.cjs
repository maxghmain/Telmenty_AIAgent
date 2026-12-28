/**
 * ============================================================================
 * ห้องทดลองเทรดเงาคู่ขนานทุกคู่เงิน + คิดสูตรท้าชิงอัตโนมัติ (electron/shadowLab.cjs)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   1) รันจำลองเทรดเงา (Virtual Shadow Orders) บนทุกคู่เงิน (XAUUSD, BTCUSD, EURUSD, GBPUSD, USDJPY, AUDUSD)
 *      และทุกกลยุทธ์คู่ขนานไปกับราคาจริง + Spread จริง โดยไม่ใช้เงินจริง
 *   2) ป้อนผลชนะ/แพ้ของไม้เงาเข้าสมอง (brainBuckets -> บันทึกใน .telmenty [RULE-19] และซิงค์ขึ้นตาราง agent_brain_buckets)
 *      เพื่อให้บอทเรียนรู้และเก่งขึ้นตลอด 24 ชม. แม้ในช่วงที่เงินจริงกำลังพัก (No-Edge Hold)
 *   3) ระบบ Challenger (คิดสูตรใหม่เรื่อยๆ): ทดสอบพารามิเตอร์ SL/TP/ATR ใหม่ๆ แบบเงา เมื่อชนะเกินเกณฑ์จะเลื่อนขั้น (Promote)
 *
 * (28 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-19, RULE-23, RULE-25, RULE-28]
 */
'use strict';

const { getIctSessionWindow, detectMarketRegime } = require('./autoBrainRouter.cjs');
const { microLevels, microSignal, microPlan, MICRO_PLAN_ID } = require('./microSr.cjs');

/** ชุดสูตรท้าชิง (Challenger Variants) ที่ปรับสัดส่วน SL/TP ตามสภาพตลาด */
const CHALLENGER_VARIANTS = [
  { id: 'CHALLENGER_RR_1_5', label: 'Challenger R:R 1.5', slAtr: 1.2, tpAtr: 1.8 },
  { id: 'CHALLENGER_RR_2_0', label: 'Challenger R:R 2.0', slAtr: 1.0, tpAtr: 2.0 },
  { id: 'CHALLENGER_TIGHT_SR', label: 'Challenger Tight SR', slAtr: 1.8, tpAtr: 2.2 }
];

function ensureShadowState(ledger) {
  if (!ledger.shadowLab || typeof ledger.shadowLab !== 'object') {
    ledger.shadowLab = {
      openOrders: [],
      totalSettled: 0,
      wins: 0,
      losses: 0,
      netPnlUsd: 0,
      promotedChallengers: [],
      lastUpdatedAt: 0
    };
  }
  if (!Array.isArray(ledger.shadowLab.openOrders)) ledger.shadowLab.openOrders = [];
  if (!Array.isArray(ledger.shadowLab.promotedChallengers)) ledger.shadowLab.promotedChallengers = [];
  return ledger.shadowLab;
}

/** อัปเดตผลไม้เงาเข้าสมอง brainBuckets (โครงสร้างเดียวกับตาราง agent_brain_buckets) */
function recordShadowToBrain(ledger, { marketId, planId, sessionWindow, pnlUsd }) {
  if (!Array.isArray(ledger.brainBuckets)) ledger.brainBuckets = [];
  const key = `${marketId}|${planId}|${sessionWindow}`;
  let bucket = ledger.brainBuckets.find(
    (b) =>
      String(b?.marketId || b?.market_id || '').toUpperCase() === marketId &&
      String(b?.planId || b?.plan_id || '').toUpperCase() === planId &&
      String(b?.sessionWindow || b?.session_window || '') === sessionWindow
  );
  if (!bucket) {
    bucket = {
      bucketKey: key,
      marketId,
      planId,
      sessionWindow,
      trades: 0,
      wins: 0,
      losses: 0,
      winRate: 50,
      netPnlUsd: 0,
      consecutiveLosses: 0,
      learnedBonus: 0,
      quarantined: 0,
      probation: 0,
      updatedAt: Date.now()
    };
    ledger.brainBuckets.push(bucket);
  }
  bucket.trades = Number(bucket.trades || 0) + 1;
  if (pnlUsd >= 0) {
    bucket.wins = Number(bucket.wins || 0) + 1;
    bucket.consecutiveLosses = 0;
  } else {
    bucket.losses = Number(bucket.losses || 0) + 1;
    bucket.consecutiveLosses = Number(bucket.consecutiveLosses || 0) + 1;
  }
  bucket.netPnlUsd = Number((Number(bucket.netPnlUsd || 0) + pnlUsd).toFixed(2));
  bucket.winRate = bucket.trades > 0 ? Number(((bucket.wins / bucket.trades) * 100).toFixed(1)) : 50;
  // คำนวณโบนัสจาก Expectancy (Net PnL) ร่วมกับ Win Rate
  bucket.learnedBonus = bucket.netPnlUsd > 0
    ? Number(Math.min(20, 4 + bucket.netPnlUsd / 12).toFixed(2))
    : Number(Math.max(-15, -4 - Math.abs(bucket.netPnlUsd) / 10).toFixed(2));
  bucket.quarantined = bucket.consecutiveLosses >= 3 ? 1 : 0;
  bucket.updatedAt = Date.now();
  return bucket;
}

/**
 * 1 รอบการทำงานของ Shadow Lab สำหรับ 1 คู่เงิน:
 *   - ปิดไม้เงาที่ชน SL/TP แล้วบันทึกเข้าสมอง
 *   - เปิดไม้เงาใหม่สำหรับกลยุทธ์หลักและสูตรท้าชิง (Challenger) เมื่อมีสัญญาณ
 */
function stepShadowLab(ledger, { marketId, candles = [], livePrice = 0, spread = 0, nowMs = Date.now() } = {}) {
  const mId = String(marketId || '').toUpperCase();
  const price = Number(livePrice || candles[candles.length - 1]?.close || 0);
  if (!mId || !(price > 0) || candles.length < 30) return ensureShadowState(ledger);

  const state = ensureShadowState(ledger);
  const sessionWindow = getIctSessionWindow(nowMs);
  const regime = detectMarketRegime(candles);
  const atr = Number(regime.atr || 0);
  if (!(atr > 0)) return state;

  // 1) ตรวจปิดไม้เงาที่เปิดอยู่ของคู่นี้
  const stillOpen = [];
  for (const ord of state.openOrders) {
    if (ord.marketId !== mId) {
      stillOpen.push(ord);
      continue;
    }
    const dir = ord.side === 'BUY' ? 1 : -1;
    const hitTp = dir > 0 ? price >= ord.tp : price <= ord.tp;
    const hitSl = dir > 0 ? price <= ord.sl : price >= ord.sl;
    const expired = nowMs - ord.openedAt > 30 * 60 * 1000; // หมดเวลา 30 นาทีปิดตามราคาตลาด

    if (hitTp || hitSl || expired) {
      const exitPrice = hitTp ? ord.tp : (hitSl ? ord.sl : price);
      const rawPoints = (exitPrice - ord.entryPrice) * dir - Number(ord.spread || 0);
      // แปลงเป็น USD จำลองที่ 0.01 lot แบบ normalize ตาม ATR เพื่อวัด Expectancy อย่างยุติธรรม
      const pnlUsd = Number(((rawPoints / Math.max(ord.atr, 1e-6)) * 2.5).toFixed(2));
      state.totalSettled += 1;
      if (pnlUsd >= 0) state.wins += 1;
      else state.losses += 1;
      state.netPnlUsd = Number((state.netPnlUsd + pnlUsd).toFixed(2));
      const updatedBucket = recordShadowToBrain(ledger, {
        marketId: mId,
        planId: ord.planId,
        sessionWindow: ord.sessionWindow || sessionWindow,
        pnlUsd
      });
      // เลื่อนขั้นสูตรท้าชิง (Challenger Promotion) เมื่อทำผลงานชนะครบเกณฑ์
      if (
        ord.planId.startsWith('CHALLENGER_') &&
        updatedBucket.trades >= 5 &&
        updatedBucket.winRate >= 60 &&
        updatedBucket.netPnlUsd > 0 &&
        !state.promotedChallengers.includes(`${mId}:${ord.planId}`)
      ) {
        state.promotedChallengers.push(`${mId}:${ord.planId}`);
      }
    } else {
      stillOpen.push(ord);
    }
  }
  state.openOrders = stillOpen;

  // 2) เปิดไม้เงาใหม่ (จำกัด 1 ไม้เงาต่อคู่เงินต่อกลยุทธ์)
  const hasOpen = (planId) => state.openOrders.some((o) => o.marketId === mId && o.planId === planId);
  const openShadow = (planId, side, sl, tp) => {
    if (hasOpen(planId) || state.openOrders.length >= 36) return;
    state.openOrders.push({
      id: `${mId}_${planId}_${nowMs}`,
      marketId: mId,
      planId,
      sessionWindow,
      side,
      entryPrice: price,
      sl,
      tp,
      atr,
      spread: Number(spread || 0),
      openedAt: nowMs
    });
  };

  // 2a) เงาของ M1_MICRO_SR
  const levels = microLevels(candles);
  const hit = levels ? microSignal(levels, price, price) : null;
  if (hit) {
    const plan = microPlan(levels, hit, spread);
    openShadow(MICRO_PLAN_ID, hit.side, plan.sl, plan.tp);
  }

  // 2b) เงาของ M1_ENGULF_BOUNCE และ M1_FULL_BAR ตามทิศแท่งล่าสุด
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  if (last && prev) {
    const lastBody = Number(last.close) - Number(last.open);
    const prevBody = Number(prev.close) - Number(prev.open);
    if (Math.abs(lastBody) > Math.abs(prevBody) * 1.1 && Math.abs(lastBody) > atr * 0.4) {
      const side = lastBody > 0 ? 'BUY' : 'SELL';
      const dir = side === 'BUY' ? 1 : -1;
      openShadow('M1_ENGULF_BOUNCE', side, price - dir * 1.5 * atr, price + dir * 2.0 * atr);
      openShadow('M1_FULL_BAR', side, price - dir * 1.2 * atr, price + dir * 1.8 * atr);

      // 2c) เปิดเงาสูตรท้าชิง (Challenger) 1 ตัวแบบหมุนเวียนเพื่อค้นหา R:R ที่ดีที่สุดของตลาดช่วงนี้
      const variant = CHALLENGER_VARIANTS[state.totalSettled % CHALLENGER_VARIANTS.length];
      openShadow(variant.id, side, price - dir * variant.slAtr * atr, price + dir * variant.tpAtr * atr);
    }
  }

  state.lastUpdatedAt = nowMs;
  return state;
}

function getShadowSummary(ledger) {
  const s = ensureShadowState(ledger);
  return {
    activeShadowOrders: s.openOrders.length,
    totalSettled: s.totalSettled,
    wins: s.wins,
    losses: s.losses,
    winRate: s.totalSettled > 0 ? Number(((s.wins / s.totalSettled) * 100).toFixed(1)) : 0,
    netPnlUsd: s.netPnlUsd,
    promotedChallengers: s.promotedChallengers.slice(-10),
    lastUpdatedAt: s.lastUpdatedAt
  };
}

module.exports = {
  CHALLENGER_VARIANTS,
  ensureShadowState,
  stepShadowLab,
  getShadowSummary
};
