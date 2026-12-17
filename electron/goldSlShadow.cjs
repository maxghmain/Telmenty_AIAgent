'use strict';
/**
 * โหมดเงาของกฎ SL ทองแบบใหม่ (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 *
 * บอทเทรดเหมือนเดิมทุกอย่าง โมดูลนี้แค่จดว่า "ถ้าใช้กฎใหม่ ไม้นี้จะปิดที่ไหน ได้เท่าไหร่"
 * ห้ามเรียกคำสั่ง MT5 หรือแก้ field ที่ใช้ตัดสินใจเทรด (stopLoss, takeProfit ฯลฯ) จากไฟล์นี้
 *   กฎ 1 SPIKE : แท่ง M1 วิ่งทางเรา >= 1.5 เท่าของแท่งปกติ → SL ไปไว้ใต้/เหนือราคาปิดแท่งนั้น
 *   กฎ 2 SWING : BUY ย่อแล้วทะลุ High เดิม → SL ที่จุดย่อ, SELL เด้งแล้วหลุด Low เดิม → SL ที่จุดเด้ง
 */
const fs = require('fs');
const path = require('path');

const CFG = Object.freeze({
  marketId: 'XAUUSD',
  atrBars: 20,
  spikeBody: 1.5,
  spikeMinProfitAtr: 0.5,
  spikeGapAtr: 0.3,
  spikeMinLockPrice: 0.25,
  swingBufferAtr: 0.1,
  maxStartDelayMs: 90_000,
  maxFeedGapPrice: 5
});

function barTimeMs(c) {
  const v = c?.openMs ?? c?.openTime ?? c?.time;
  if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
  return Date.parse(v || '') || 0;
}

/** SL ใหม่ที่ดีที่สุดจากแท่งปิดแท่งที่ i (seen = แท่งปิดตั้งแต่หลังเข้าไม้ถึงแท่งนี้) คืน null ถ้าไม่เข้ากฎ */
function candidateSl({ d, entry, seen, atr }) {
  const bar = seen[seen.length - 1];
  const found = [];
  if ((bar.close - bar.open) * d >= CFG.spikeBody * atr && (bar.close - entry) * d > CFG.spikeMinProfitAtr * atr) {
    const x = bar.close - d * CFG.spikeGapAtr * atr;
    if ((x - entry) * d > CFG.spikeMinLockPrice) found.push({ sl: x, rule: 'SPIKE' });
  }
  if (seen.length >= 4) {
    const dip = seen.map((b) => (d > 0 ? b.low : -b.high));
    for (let k = seen.length - 2; k > 0; k -= 1) {
      if (dip[k] < dip[k - 1] && dip[k] <= dip[k + 1]) {
        const prior = Math.max(...seen.slice(0, k).map((b) => (d > 0 ? b.high : -b.low)));
        const x = d * dip[k] - d * CFG.swingBufferAtr * atr;
        if (bar.close * d > prior && (bar.close - x) * d > 0) found.push({ sl: x, rule: 'SWING' });
        break;
      }
    }
  }
  found.sort((a, b) => (b.sl - a.sl) * d);
  return found[0] || null;
}

/** เรียกทุกรอบสแกนของไม้ที่เปิดอยู่ เก็บสถานะไว้ใน pos.slShadow (ติดไปกับ ledger จึงรอดการรีสตาร์ท) */
function observe(pos, { candles = [], brokerCap = null, nowMs = Date.now() } = {}) {
  if (!pos || pos.marketId !== CFG.marketId || !pos.mt5Ticket) return;
  if (pos.side !== 'BUY' && pos.side !== 'SELL') return;
  const bid = Number(brokerCap?.bid);
  const ask = Number(brokerCap?.ask);
  const entry = Number(pos.entryPrice);
  if (!(bid > 0 && ask > 0 && entry > 0) || !Array.isArray(candles) || candles.length < 2) return;
  const forming = candles[candles.length - 1];
  const formingMs = barTimeMs(forming);
  // ราคาต้องมาจาก Feed เดียวกับกราฟ ไม่เช่นนั้นจะจดว่าโดน SL ทั้งที่แค่ราคาต่างแหล่ง
  if (!formingMs || Math.abs(Number(forming.close) - bid) > CFG.maxFeedGapPrice) return;

  if (!pos.slShadow) {
    const openedMs = Date.parse(pos.openedAt || '');
    // ไม้ที่เปิดมาก่อนแล้ว (เช่น เพิ่งอัปเดตโปรแกรม) ไม่เห็นช่วงต้น จึงไม่นับ
    pos.slShadow = (openedMs && nowMs - openedMs <= CFG.maxStartDelayMs)
      ? { entryBarMs: formingMs, doneBarMs: formingMs, sl: null, rule: null, exit: null }
      : { skip: true };
  }
  const s = pos.slShadow;
  if (s.skip || s.exit) return;

  const d = pos.side === 'BUY' ? 1 : -1;
  const closePx = d > 0 ? bid : ask;
  if (s.sl !== null && (closePx - s.sl) * d <= 0) {
    s.exit = { price: closePx, rule: s.rule, at: new Date(nowMs).toISOString() };
    return;
  }
  for (let i = 0; i < candles.length - 1; i += 1) {
    const t = barTimeMs(candles[i]);
    if (t <= s.doneBarMs || t >= formingMs || i < CFG.atrBars) continue;
    const prev = candles.slice(i - CFG.atrBars, i);
    const atr = prev.reduce((sum, b) => sum + (b.high - b.low), 0) / prev.length;
    const seen = candles.slice(0, i + 1).filter((b) => barTimeMs(b) > s.entryBarMs);
    s.doneBarMs = t;
    if (!(atr > 0) || seen.length === 0) continue;
    const c = candidateSl({ d, entry, seen, atr });
    if (c && (s.sl === null || (c.sl - s.sl) * d > 0)) {
      s.sl = Number(c.sl.toFixed(3));
      s.rule = c.rule;
    }
  }
}

/** เรียกตอนไม้ปิดจริง: เทียบผลจริงกับผลเงา สะสมลง ledger.goldSlShadow และต่อท้ายไฟล์ .jsonl ใน .telmenty [RULE-19] */
function finalize(ledger, closed, logPath) {
  const s = closed?.slShadow;
  if (!s) return null;
  delete closed.slShadow;
  if (s.skip || !ledger) return null;
  const actual = Number(closed.pnlUsd || 0);
  const d = closed.side === 'BUY' ? 1 : -1;
  const units = Number(closed.units || 0);
  // ผลเงา = ผลจริง + ส่วนต่างราคาปิด (ค่าคอมและ swap จึงเท่ากันทั้งสองฝั่ง)
  const shadow = s.exit
    ? Number((actual + (s.exit.price - Number(closed.exitPrice)) * d * units).toFixed(2))
    : actual;
  const add = (a, b) => Number((Number(a || 0) + b).toFixed(2));
  const prev = ledger.goldSlShadow || { since: new Date().toISOString() };
  ledger.goldSlShadow = {
    since: prev.since,
    trades: Number(prev.trades || 0) + 1,
    changed: Number(prev.changed || 0) + (s.exit ? 1 : 0),
    better: Number(prev.better || 0) + (shadow > actual ? 1 : 0),
    worse: Number(prev.worse || 0) + (shadow < actual ? 1 : 0),
    actualUsd: add(prev.actualUsd, actual),
    shadowUsd: add(prev.shadowUsd, shadow)
  };
  const row = {
    ticket: closed.mt5Ticket, side: closed.side, lot: closed.lot,
    openedAt: closed.openedAt, closedAt: closed.closedAt,
    entryPrice: closed.entryPrice, exitPrice: closed.exitPrice, closeReason: closed.closeReason,
    actualUsd: actual, shadowUsd: shadow,
    shadowRule: s.exit?.rule || null, shadowExitPrice: s.exit?.price ?? null, shadowExitAt: s.exit?.at || null
  };
  if (logPath) {
    fs.promises.mkdir(path.dirname(logPath), { recursive: true })
      .then(() => fs.promises.appendFile(logPath, JSON.stringify(row) + '\n', 'utf8'))
      .catch(() => { /* จดไม่ได้ต้องไม่กระทบการเทรด */ });
  }
  return row;
}

module.exports = { CFG, observe, finalize, candidateSl };
