/**
 * ============================================================================
 * Service Layer: หมวด "จัดการ Order" (Order Manager) ของหน้าเทรด
 * (electron/orderManager.cjs) — v2.172.0
 * ============================================================================
 * บริบทธุรกิจ:
 *   ผู้ใช้ต้องการหน้าแยกสำหรับดูแลไม้ที่เปิดอยู่เอง โดยไม่ให้บอท Auto ไปยุ่ง
 *   1) เลือกคู่เงิน → เห็น SL เดิมของทุกไม้ (ถ้า SL ไม่เท่ากันให้แยกกลุ่มแสดง)
 *   2) เปลี่ยน SL ทุกไม้ของคู่นั้นตาม "การตั้งค่า" (สูตรอิงเส้นราคา หรือราคาตายตัว)
 *   3) ปิดทุกไม้ (คู่ที่เลือก หรือทุกคู่) พร้อมยกเลิก Pending
 *   4) สั่งงานทั้งหมดนี้จากเว็บ Telment ได้แบบ Realtime (ผ่านคิวคำสั่งใน D1)
 *
 * สูตร SL "อิงเส้นราคา" (11 ธ.ค. 2026 ผู้ใช้สั่ง — ค่าทุกตัวแก้ได้ในหน้าตั้งค่า):
 *   เส้นราคา = ราคาปิดไม้ได้จริงตอนนี้ (BUY ใช้ Bid / SELL ใช้ Ask)
 *   ก) ไม้ยังขาดทุน (ราคายังไม่พ้นราคาเปิด)      → SL ห่างเส้นราคา trailDistance (ค่าเริ่มต้นทอง $2)
 *   ข) ไม้กำไร และ SL ที่ห่างเส้นราคา $2 ล็อกกำไรได้ ≥ minLockProfit ($1) → ใช้ SL นั้น
 *   ค) ไม้กำไร แต่ล็อกได้ < $1                    → ตั้งกันทุน = ราคาเปิด ± breakEvenPips (10 pip)
 *      ถ้าราคาใกล้เกินจนตั้งกันทุนไม่ได้ (ติดระยะ Broker) → ถอยไปใช้ SL ห่างเส้นราคา $2 แทน
 *   ง) keepBetterSl = true (ค่าเริ่มต้น): ถ้า SL เดิมดีกว่าค่าใหม่ ให้คง SL เดิม ไม่ถอย SL ให้เสี่ยงขึ้น
 *
 * ความปลอดภัย (เงินจริง):
 *   - เปลี่ยน SL/ปิดไม้ได้เฉพาะตอนอยู่หมวด ORDER_MANAGER (บอท Auto หยุดแล้ว) เพื่อกันบอทเปิดไม้ใหม่/แก้ SL ทับ
 *   - Preview มีอายุ 60 วินาที ต้องกดยืนยันใน Modal ก่อนส่งจริง และคำนวณใหม่จากราคาล่าสุดตอนส่ง
 *   - ส่ง SL แบบ strict: Broker ไม่รับ = ปฏิเสธพร้อมเหตุผล (ไม่แอบเลื่อน SL เอง)
 *   - ทำทีละคำสั่ง (Mutex) และบันทึก Audit ทุกครั้งลง ~/.telmenty/order-manager/audit.jsonl [RULE-19]
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-12-11 | Thanaphon Phetsuwan (ผู้สั่ง) | สร้างเวอร์ชันแรก v2.172.0
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  getMt5OrderManagerSnapshot,
  modifyMt5PositionStrict,
  closeMt5Position,
  cancelMt5PendingOrder
} = require('./mt5Bridge.cjs');

const CATEGORY_AUTO = 'AUTO';
const CATEGORY_ORDER_MANAGER = 'ORDER_MANAGER';
const SL_MODE_RULE = 'PRICE_LINE_RULE';
const SL_MODE_FIXED = 'FIXED_PRICE';
const PREVIEW_TTL_MS = 60_000;

/**
 * ค่าตั้งต้นสูตร SL รายคู่เงิน (หน่วย = ระยะราคา) — ทองตามที่ผู้ใช้กำหนด ($2 / $1 / 10 pip, 1 pip ทอง = 0.10)
 * คู่อื่นยังไม่ได้กำหนดจากผู้ใช้ จึงตั้งค่าเทียบสัดส่วนไว้ก่อนและให้ผู้ใช้ปรับเองในหน้าตั้งค่า
 */
const DEFAULT_SL_SETTINGS = Object.freeze({
  XAUUSD: { trailDistance: 2, minLockProfit: 1, breakEvenPips: 10, pipSize: 0.1 },
  BTCUSD: { trailDistance: 200, minLockProfit: 100, breakEvenPips: 10, pipSize: 1 },
  // คริปโทใหม่: ย่อจากสัดส่วนของ BTC ตามระดับราคา (19 ธ.ค. 2026)
  ETHUSD: { trailDistance: 6, minLockProfit: 3, breakEvenPips: 3, pipSize: 0.1 },
  SOLUSD: { trailDistance: 0.26, minLockProfit: 0.13, breakEvenPips: 13, pipSize: 0.001 },
  // ปรับจูนคู่ Forex (v2.205.0): ขยาย SL พ้น Noise M1 + Spread จริง และตั้ง Lock/BE ให้ไม่โดนไส้กวาดก่อนถึง TP (15 ธ.ค. 2026 ผู้ใช้สั่ง [RULE-28])
  USDJPY: { trailDistance: 0.22, minLockProfit: 0.10, breakEvenPips: 6, pipSize: 0.01 },
  EURUSD: { trailDistance: 0.0018, minLockProfit: 0.0008, breakEvenPips: 6, pipSize: 0.0001 },
  GBPUSD: { trailDistance: 0.0016, minLockProfit: 0.0007, breakEvenPips: 5, pipSize: 0.0001 },
  AUDUSD: { trailDistance: 0.0013, minLockProfit: 0.0006, breakEvenPips: 5, pipSize: 0.0001 }
});

/** แปลงชื่อ Symbol ของทุก Broker (XAUUSDm, XAUUSDc, EURUSD.r, #XAUUSD.a, GOLD, BTCUSDT, BITCOIN) กลับเป็นชื่อคู่เงินกลาง */
function baseSymbolOf(symbol) {
  const up = String(symbol || '').toUpperCase().trim().replace(/^[#._]+/, '').replace(/\//g, '');
  if (/^GOLD/.test(up)) return 'XAUUSD';
  if (/^(BITCOIN|BTCUSDT)/.test(up)) return 'BTCUSD';
  const m = up.match(/^([A-Z]{6})/);
  return m ? m[1] : up;
}

/** แปลงค่าตัวเลขแบบปลอดภัย: ค่าเพี้ยน/ติดลบ/ศูนย์ → ใช้ค่า fallback (กัน TypeError และ SL เพี้ยน) */
function toPositiveNumber(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function roundTo(value, digits) {
  const d = Math.max(0, Math.min(10, Math.round(Number(digits) || 0)));
  return Number(Number(value).toFixed(d));
}

/**
 * คำนวณขนาด 1 Pip อัตโนมัติตามหลักทศนิยม (digits) และ point จริงของแต่ละ Broker (Global Multi-Broker)
 * - Forex 5 ตำแหน่ง (point=0.00001) -> 1 pip = 0.0001 (10 * point) | 4 ตำแหน่ง (point=0.0001) -> 1 pip = 0.0001
 * - JPY 3 ตำแหน่ง (point=0.001) -> 1 pip = 0.01 (10 * point) | 2 ตำแหน่ง (point=0.01) -> 1 pip = 0.01
 * - ทอง XAUUSD -> 0.10 (ไม่ว่าโบรกจะ 2 หรือ 3 ตำแหน่ง) | BTCUSD -> 1.0 (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 */
function resolveBrokerPipSize(market = 'XAUUSD', brokerCap = null) {
  const m = baseSymbolOf(market);
  const base = DEFAULT_SL_SETTINGS[m] || DEFAULT_SL_SETTINGS.XAUUSD;
  const digits = Number(brokerCap?.digits);
  const point = Number(brokerCap?.point);
  if (!(point > 0) || !Number.isFinite(digits)) return base.pipSize;
  if (m === 'XAUUSD') return Math.max(0.1, point * (digits >= 3 ? 100 : 10));
  if (m === 'BTCUSD') return Math.max(1.0, point);
  if (m === 'ETHUSD' || m === 'SOLUSD') return Math.max(base.pipSize, point);
  if (m.endsWith('JPY')) return digits >= 3 ? roundTo(point * 10, digits) : roundTo(point, digits);
  return digits >= 5 ? roundTo(point * 10, digits) : roundTo(point, digits);
}

/**
 * ปัดราคา SL/TP/Pending ให้ลงล็อก trade_tick_size จริงของ Broker (แก้ INVALID_PRICE บนโบรกที่ tick_size = 0.05 / 0.25 / 0.50) (16 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function alignPriceToTickSize(price, tickSize = 0, digits = 2) {
  const px = Number(price);
  if (!Number.isFinite(px) || !(px > 0)) return 0;
  const d = Math.max(0, Math.min(10, Math.round(Number(digits) || 2)));
  const ts = Number(tickSize);
  if (Number.isFinite(ts) && ts > 0) {
    const snapped = Math.round(px / ts) * ts;
    return Number(snapped.toFixed(d));
  }
  return Number(px.toFixed(d));
}

/**
 * ปัด Lot ให้ตรง volumeMin / volumeMax / volumeStep จริงของ Broker (รองรับ Standard / Raw / Cent / Micro ทุกโบรก) (16 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function alignLotToBrokerStep(lot, brokerCap = null) {
  const raw = Number(lot);
  const vMin = Math.max(0.001, Number(brokerCap?.volumeMin || 0.01));
  const vMax = Math.max(vMin, Number(brokerCap?.volumeMax || 100));
  const vStep = Math.max(0.001, Number(brokerCap?.volumeStep || 0.01));
  if (!Number.isFinite(raw) || raw <= 0) return vMin;
  const clamped = Math.min(vMax, Math.max(vMin, raw));
  const steps = Math.floor((clamped - vMin) / vStep + 1e-9);
  const aligned = vMin + steps * vStep;
  const stepDecimals = (String(vStep).split('.')[1] || '').length;
  return Number(Math.min(vMax, Math.max(vMin, aligned)).toFixed(Math.min(4, Math.max(2, stepDecimals))));
}

/** ดึงค่าตั้ง SL ของคู่เงิน (รวมค่า Default + ค่าที่ผู้ใช้บันทึก) */
function normalizeSlSettings(raw = {}, market = 'XAUUSD') {
  const base = DEFAULT_SL_SETTINGS[market] || DEFAULT_SL_SETTINGS.XAUUSD;
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    trailDistance: toPositiveNumber(src.trailDistance, base.trailDistance),
    minLockProfit: toPositiveNumber(src.minLockProfit, base.minLockProfit),
    breakEvenPips: toPositiveNumber(src.breakEvenPips, base.breakEvenPips),
    pipSize: toPositiveNumber(src.pipSize, base.pipSize),
    keepBetterSl: src.keepBetterSl !== false
  };
}

/**
 * คำนวณ SL ใหม่ของไม้เดียวตามสูตร "อิงเส้นราคา" (ดูหัวไฟล์)
 * คืนค่า { newSl, reason } หรือ { error } เมื่อคำนวณไม่ได้
 */
function computeRuleSl(pos, meta, settings) {
  const isBuy = pos.side === 'BUY';
  const ref = Number(isBuy ? meta.bid : meta.ask);
  const open = Number(pos.priceOpen);
  const minStop = Math.max(0, Number(meta.minStopDist || 0));
  const spread = Math.max(0, Number(meta.ask || 0) - Number(meta.bid || 0));
  if (!(ref > 0) || !(open > 0)) return { error: 'ไม่มีราคาตลาดล่าสุด (NO_TICK)' };

  const dir = isBuy ? 1 : -1;
  const profitDist = (ref - open) * dir; // ระยะกำไร (+) / ขาดทุน (-) ของไม้
  const candidate = ref - dir * settings.trailDistance; // SL ห่างเส้นราคาตาม trailDistance

  if (profitDist <= 0) {
    return { newSl: candidate, reason: 'LOSS_TRAIL' };
  }

  // ขั้น Tight Trailing Lock (v2.207.0): เมื่อกำไร >= 125% ของ trailDistance ให้ไล่ตามกระชับขึ้นที่ 0.65x trailDistance หรืออย่างน้อยล็อก 50% ของกำไร (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (profitDist >= settings.trailDistance * 1.25) {
    const tightLockDist = Math.max(profitDist * 0.50, profitDist - settings.trailDistance * 0.65);
    const tightSl = open + dir * tightLockDist;
    const tightValid = isBuy ? tightSl <= ref - minStop : tightSl >= ref + minStop;
    if (tightValid) return { newSl: tightSl, reason: 'LOCK_PROFIT' };
  }

  const lockDist = (candidate - open) * dir; // กำไรที่ล็อกได้ถ้าใช้ candidate
  if (lockDist >= settings.minLockProfit) {
    return { newSl: candidate, reason: 'LOCK_PROFIT' };
  }

  // ขั้น Progressive Step-Lock (v2.207.0): รองรับทั้ง 6 คู่เงิน — เมื่อกำไร >= 50% ของ trailDistance ให้รีบขยับ SL ล็อก 50% ของกำไรปัจจุบันทันที ไม่ต้องรอถึง 150% (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (profitDist >= settings.trailDistance * 0.50) {
    const progLockDist = Math.max(profitDist * 0.50, settings.pipSize, spread * 1.2);
    const progSl = open + dir * progLockDist;
    const progValid = isBuy ? progSl <= ref - minStop : progSl >= ref + minStop;
    if (progValid) return { newSl: progSl, reason: 'PROGRESSIVE_LOCK' };
  }

  const breakEven = open + dir * settings.breakEvenPips * settings.pipSize;
  // กันทุนได้เมื่อ SL ยังอยู่ฝั่งปลอดภัยของราคาตามระยะขั้นต่ำ Broker
  const beValid = isBuy ? breakEven <= ref - minStop : breakEven >= ref + minStop;
  if (beValid) return { newSl: breakEven, reason: 'BREAK_EVEN' };

  // ขั้น Early Break-Even (กันทุนไว v2.198.0 / v2.207.0): หากกำไรพ้น 25% ของ trailDistance ให้รีบเลื่อน SL มากันทุนเหนือราคาเปิด + เผื่อ Spread 1.2x ทันที (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  const earlyBeTrigger = Math.max(settings.trailDistance * 0.25, minStop + settings.pipSize);
  if (profitDist >= earlyBeTrigger) {
    const earlyBeSl = open + dir * Math.max(settings.pipSize, spread * 1.2, settings.trailDistance * 0.05);
    const earlyBeValid = isBuy ? earlyBeSl <= ref - minStop : earlyBeSl >= ref + minStop;
    if (earlyBeValid) return { newSl: earlyBeSl, reason: 'EARLY_BREAK_EVEN' };
  }
  return { newSl: candidate, reason: 'BREAK_EVEN_TOO_CLOSE_FALLBACK' };
}

/** ตรวจว่า SL อยู่ฝั่งที่ถูกและห่างราคาตามระยะขั้นต่ำ Broker (BUY: SL < Bid, SELL: SL > Ask) */
function validateSlSide(pos, meta, sl) {
  const isBuy = pos.side === 'BUY';
  const ref = Number(isBuy ? meta.bid : meta.ask);
  const minStop = Math.max(0, Number(meta.minStopDist || 0));
  if (!(sl > 0)) return 'SL ต้องมากกว่า 0';
  if (isBuy && sl > ref - minStop) return `BUY: SL ต้องต่ำกว่า ${roundTo(ref - minStop, meta.digits)} (Bid − ระยะ Broker)`;
  if (!isBuy && sl < ref + minStop) return `SELL: SL ต้องสูงกว่า ${roundTo(ref + minStop, meta.digits)} (Ask + ระยะ Broker)`;
  return '';
}

/** ค่า SL ใหม่ "ดีกว่า" SL เดิมไหม (BUY: สูงกว่า = เสี่ยงน้อยกว่า, SELL: ต่ำกว่า) */
function isSlImprovement(side, oldSl, newSl) {
  if (!(oldSl > 0)) return true;
  return side === 'BUY' ? newSl > oldSl : newSl < oldSl;
}

/**
 * ประมาณกำไร/ขาดทุนถ้าโดน SL (อิงอัตรา $ ต่อระยะราคา จาก profit ปัจจุบันของไม้นั้น)
 * ใช้แสดงใน Modal ยืนยันเท่านั้น (ค่าจริงขึ้นกับ Slippage/Swap)
 */
function estimatePnlAtSl(pos, meta, sl) {
  const isBuy = pos.side === 'BUY';
  const ref = Number(isBuy ? meta.bid : meta.ask);
  const open = Number(pos.priceOpen);
  const move = (ref - open) * (isBuy ? 1 : -1);
  if (!(sl > 0) || Math.abs(move) < 1e-9) return null;
  const perPrice = Number(pos.profit) / move;
  if (!Number.isFinite(perPrice)) return null;
  return Number((perPrice * (sl - open) * (isBuy ? 1 : -1)).toFixed(2));
}

/** จัดกลุ่ม SL เดิมของไม้ (แยก BUY/SELL และค่า SL) ใช้แสดง "SL เก่า" แบบแยกกลุ่มเมื่อไม่เท่ากัน */
function groupOldSl(positions = [], symbols = {}) {
  const groups = new Map();
  for (const p of positions) {
    const digits = symbols[p.symbol]?.digits ?? 5;
    const sl = Number(p.sl) > 0 ? roundTo(p.sl, digits) : 0;
    const key = `${p.side}|${sl}`;
    if (!groups.has(key)) groups.set(key, { side: p.side, sl, count: 0, volume: 0, tickets: [] });
    const g = groups.get(key);
    g.count += 1;
    g.volume = Number((g.volume + Number(p.volume || 0)).toFixed(2));
    g.tickets.push(p.ticket);
  }
  return [...groups.values()].sort((a, b) => (a.side === b.side ? a.sl - b.sl : a.side.localeCompare(b.side)));
}

/** สรุปภาพรวมพอร์ตรายคู่เงิน (จำนวนไม้, Lot, P&L Realtime) */
function summarizeByMarket(positions = [], pendingOrders = []) {
  const out = {};
  for (const p of positions) {
    const m = baseSymbolOf(p.symbol);
    if (!out[m]) out[m] = { market: m, count: 0, buyCount: 0, sellCount: 0, volume: 0, profit: 0, pendingCount: 0 };
    const s = out[m];
    s.count += 1;
    if (p.side === 'BUY') s.buyCount += 1; else s.sellCount += 1;
    s.volume = Number((s.volume + Number(p.volume || 0)).toFixed(2));
    s.profit = Number((s.profit + Number(p.profit || 0) + Number(p.swap || 0)).toFixed(2));
  }
  for (const o of pendingOrders) {
    const m = baseSymbolOf(o.symbol);
    if (!out[m]) out[m] = { market: m, count: 0, buyCount: 0, sellCount: 0, volume: 0, profit: 0, pendingCount: 0 };
    out[m].pendingCount += 1;
  }
  return out;
}

/**
 * สร้างแผนเปลี่ยน SL ของทุกไม้ในคู่เงินที่เลือก (Pure Function — ทดสอบได้โดยไม่ต้องต่อ MT5)
 * @returns {{ market, mode, items: Array, oldSlGroups: Array, summary: Object }}
 */
function buildSlPlan({ snapshot, market, mode = SL_MODE_RULE, settings = {}, fixedSl = 0 }) {
  const mkt = baseSymbolOf(market);
  const symbols = snapshot?.symbols || {};
  const positions = (Array.isArray(snapshot?.positions) ? snapshot.positions : []).filter((p) => baseSymbolOf(p.symbol) === mkt);
  const cfg = normalizeSlSettings(settings, mkt);
  const items = [];
  for (const p of positions) {
    const meta = symbols[p.symbol] || {};
    const digits = Number.isFinite(Number(meta.digits)) ? Number(meta.digits) : 5;
    const oldSl = Number(p.sl) > 0 ? roundTo(p.sl, digits) : 0;
    const base = {
      ticket: p.ticket,
      symbol: p.symbol,
      side: p.side,
      volume: p.volume,
      priceOpen: p.priceOpen,
      refPrice: p.side === 'BUY' ? meta.bid : meta.ask,
      profit: p.profit,
      oldSl
    };
    let calc;
    if (mode === SL_MODE_FIXED) {
      const f = Number(fixedSl);
      calc = Number.isFinite(f) && f > 0 ? { newSl: f, reason: 'FIXED_PRICE' } : { error: 'กรุณาระบุราคา SL' };
    } else {
      calc = computeRuleSl(p, meta, cfg);
    }
    if (calc.error) {
      items.push({ ...base, newSl: oldSl, reason: 'ERROR', action: 'SKIP', error: calc.error });
      continue;
    }
    const newSl = roundTo(calc.newSl, digits);
    const sideErr = validateSlSide(p, meta, newSl);
    if (sideErr) {
      items.push({ ...base, newSl, reason: calc.reason, action: 'SKIP', error: sideErr });
      continue;
    }
    if (oldSl === newSl) {
      items.push({ ...base, newSl, reason: calc.reason, action: 'KEEP', error: '', note: 'SL เท่าเดิม' });
      continue;
    }
    if (mode === SL_MODE_RULE && cfg.keepBetterSl && !isSlImprovement(p.side, oldSl, newSl)) {
      items.push({ ...base, newSl: oldSl, proposedSl: newSl, reason: calc.reason, action: 'KEEP', error: '', note: 'SL เดิมดีกว่า คงไว้' });
      continue;
    }
    items.push({
      ...base,
      newSl,
      reason: calc.reason,
      action: 'MODIFY',
      error: '',
      estPnlAtNewSl: estimatePnlAtSl(p, meta, newSl),
      estPnlAtOldSl: oldSl > 0 ? estimatePnlAtSl(p, meta, oldSl) : null
    });
  }
  const modifyCount = items.filter((i) => i.action === 'MODIFY').length;
  return {
    market: mkt,
    mode,
    settings: cfg,
    fixedSl: mode === SL_MODE_FIXED ? Number(fixedSl) || 0 : 0,
    items,
    oldSlGroups: groupOldSl(positions, symbols),
    summary: {
      total: items.length,
      modifyCount,
      keepCount: items.filter((i) => i.action === 'KEEP').length,
      skipCount: items.filter((i) => i.action === 'SKIP').length
    }
  };
}

/** สร้างรายการที่จะปิด (Pure Function): market = 'ALL' หมายถึงทุกคู่เงิน */
function buildClosePlan({ snapshot, market = 'ALL', includePending = true }) {
  const mkt = String(market || 'ALL').toUpperCase() === 'ALL' ? 'ALL' : baseSymbolOf(market);
  const match = (sym) => mkt === 'ALL' || baseSymbolOf(sym) === mkt;
  const positions = (Array.isArray(snapshot?.positions) ? snapshot.positions : []).filter((p) => match(p.symbol));
  const pending = includePending
    ? (Array.isArray(snapshot?.pendingOrders) ? snapshot.pendingOrders : []).filter((o) => match(o.symbol))
    : [];
  const profit = positions.reduce((s, p) => s + Number(p.profit || 0) + Number(p.swap || 0), 0);
  return { market: mkt, includePending: Boolean(includePending), positions, pending, estProfit: Number(profit.toFixed(2)) };
}

class OrderManagerService {
  /**
   * @param {{ dataDir: string, getMt5Auth: Function, getEngine: Function, logError?: Function, onChanged?: Function }} deps
   */
  constructor({ dataDir, getMt5Auth, getEngine, logError, onChanged }) {
    this.baseDir = path.join(dataDir, 'order-manager');
    this.settingsPath = path.join(this.baseDir, 'settings.json');
    this.auditPath = path.join(this.baseDir, 'audit.jsonl');
    this.getMt5Auth = typeof getMt5Auth === 'function' ? getMt5Auth : async () => ({});
    this.getEngine = getEngine;
    this.logError = typeof logError === 'function' ? logError : () => {};
    this.onChanged = typeof onChanged === 'function' ? onChanged : () => {};
    this.previews = new Map();
    this.busy = false;
    this.lastSnapshot = null;
    this.settingsCache = null;
  }

  // ---------- หมวด (Category) ----------
  async getCategory() {
    const eng = this.getEngine();
    await eng.ensureInitialized();
    return eng.ledger?.tradingCategory === CATEGORY_ORDER_MANAGER ? CATEGORY_ORDER_MANAGER : CATEGORY_AUTO;
  }

  async setCategory(category, source = 'DESKTOP') {
    const eng = this.getEngine();
    await eng.ensureInitialized();
    const next = String(category || '').toUpperCase() === CATEGORY_ORDER_MANAGER ? CATEGORY_ORDER_MANAGER : CATEGORY_AUTO;
    const prev = await this.getCategory();
    const state = await eng.setTradingCategory(next);
    if (prev !== next) {
      await this.audit({ type: 'SET_CATEGORY', source, from: prev, to: next });
    }
    this.onChanged({ category: next });
    return { ok: true, category: next, state };
  }

  // ---------- ค่าตั้ง SL รายคู่ ----------
  async getSettings() {
    if (this.settingsCache) return this.settingsCache;
    let saved = {};
    try {
      saved = JSON.parse((await fs.readFile(this.settingsPath, 'utf8')).replace(/^﻿/, ''));
    } catch {
      saved = {};
    }
    const out = {};
    for (const m of Object.keys(DEFAULT_SL_SETTINGS)) {
      out[m] = normalizeSlSettings(saved?.[m], m);
    }
    this.settingsCache = out;
    return out;
  }

  async saveSettings(market, raw) {
    const mkt = baseSymbolOf(market);
    if (!DEFAULT_SL_SETTINGS[mkt]) return { ok: false, error: `ไม่รองรับคู่เงิน ${mkt}` };
    const all = await this.getSettings();
    all[mkt] = normalizeSlSettings(raw, mkt);
    await fs.mkdir(this.baseDir, { recursive: true });
    await fs.writeFile(this.settingsPath, JSON.stringify(all, null, 2), 'utf8');
    this.settingsCache = all;
    await this.audit({ type: 'SAVE_SETTINGS', market: mkt, settings: all[mkt] });
    return { ok: true, settings: all };
  }

  // ---------- ข้อมูลไม้จาก MT5 ----------
  async snapshot() {
    const eng = this.getEngine();
    await eng.ensureInitialized();
    if (eng.ledger?.executionMode !== 'MT5_LOCAL') {
      return { ok: false, code: 'NOT_MT5_LOCAL', error: 'หมวดจัดการ Order ใช้ได้เฉพาะโหมด Exness MT5 (Local)', positions: [], pendingOrders: [], symbols: {} };
    }
    const auth = await this.getMt5Auth().catch(() => ({}));
    const res = await getMt5OrderManagerSnapshot(auth || {}).catch((err) => ({ ok: false, error: err?.message || 'MT5 snapshot failed' }));
    if (!res?.ok) {
      return { ok: false, code: res?.code || 'MT5_OFFLINE', error: res?.error || 'เชื่อมต่อ MT5 ไม่ได้', positions: [], pendingOrders: [], symbols: {} };
    }
    const snap = {
      ok: true,
      at: new Date().toISOString(),
      login: res.login,
      server: res.server,
      balance: Number(res.balance || 0),
      equity: Number(res.equity || 0),
      currency: res.currency || 'USD',
      positions: Array.isArray(res.positions) ? res.positions : [],
      pendingOrders: Array.isArray(res.pendingOrders) ? res.pendingOrders : [],
      symbols: res.symbols && typeof res.symbols === 'object' ? res.symbols : {}
    };
    snap.floatingPnl = Number((snap.equity - snap.balance).toFixed(2));
    snap.byMarket = summarizeByMarket(snap.positions, snap.pendingOrders);
    this.lastSnapshot = snap;
    return snap;
  }

  /** ข้อมูลเต็มสำหรับหน้าจอ: snapshot + หมวด + ค่าตั้ง */
  async getView() {
    const [category, settings, snap] = await Promise.all([this.getCategory(), this.getSettings(), this.snapshot()]);
    return { ok: true, category, settings, snapshot: snap };
  }

  // ---------- เปลี่ยน SL ----------
  async previewSl({ market, mode = SL_MODE_RULE, settings = null, fixedSl = 0 } = {}) {
    const mkt = baseSymbolOf(market);
    const snap = await this.snapshot();
    if (!snap.ok) return { ok: false, error: snap.error, code: snap.code };
    const saved = await this.getSettings();
    const plan = buildSlPlan({ snapshot: snap, market: mkt, mode, settings: settings || saved[mkt], fixedSl });
    const previewId = crypto.randomUUID();
    this.previews.set(previewId, { market: mkt, mode, settings: plan.settings, fixedSl: plan.fixedSl, expiresAt: Date.now() + PREVIEW_TTL_MS });
    for (const [id, p] of this.previews) if (p.expiresAt < Date.now()) this.previews.delete(id);
    return { ok: true, previewId, expiresInMs: PREVIEW_TTL_MS, plan };
  }

  async applySlFromPreview(previewId, source = 'DESKTOP') {
    const pv = this.previews.get(String(previewId || ''));
    if (!pv || pv.expiresAt < Date.now()) {
      this.previews.delete(String(previewId || ''));
      return { ok: false, code: 'PREVIEW_EXPIRED', error: 'ตัวอย่างหมดอายุ (เกิน 60 วินาที) กรุณากดดูตัวอย่างใหม่' };
    }
    this.previews.delete(String(previewId));
    return this.applySl({ market: pv.market, mode: pv.mode, settings: pv.settings, fixedSl: pv.fixedSl, source });
  }

  /** ส่งคำสั่งแก้ SL จริง (คำนวณใหม่จากราคาล่าสุดเสมอ) — ใช้ทั้งจาก Desktop (ผ่าน Preview) และจากเว็บ */
  async applySl({ market, mode = SL_MODE_RULE, settings = null, fixedSl = 0, source = 'DESKTOP' } = {}) {
    const gate = await this.ensureOrderManagerGate();
    if (!gate.ok) return gate;
    this.busy = true;
    try {
      const mkt = baseSymbolOf(market);
      const snap = await this.snapshot();
      if (!snap.ok) return { ok: false, error: snap.error, code: snap.code };
      const saved = await this.getSettings();
      const plan = buildSlPlan({ snapshot: snap, market: mkt, mode, settings: settings || saved[mkt], fixedSl });
      const auth = await this.getMt5Auth().catch(() => ({}));
      const results = [];
      for (const it of plan.items) {
        if (it.action !== 'MODIFY') {
          results.push({ ticket: it.ticket, ok: it.action === 'KEEP', status: it.action, oldSl: it.oldSl, newSl: it.newSl, error: it.error || it.note || '' });
          continue;
        }
        const r = await modifyMt5PositionStrict(it.ticket, it.newSl, auth || {}).catch((e) => ({ ok: false, error: e?.message || 'Bridge error' }));
        results.push({ ticket: it.ticket, ok: Boolean(r?.ok), status: r?.ok ? 'MODIFIED' : 'FAILED', oldSl: it.oldSl, newSl: r?.ok ? r.sl : it.newSl, error: r?.ok ? '' : (r?.error || 'MT5 ปฏิเสธ') });
      }
      const summary = {
        modified: results.filter((r) => r.status === 'MODIFIED').length,
        failed: results.filter((r) => r.status === 'FAILED').length,
        kept: results.filter((r) => r.status === 'KEEP').length,
        skipped: results.filter((r) => r.status === 'SKIP').length
      };
      await this.audit({ type: 'APPLY_SL', source, market: mkt, mode, settings: plan.settings, fixedSl: plan.fixedSl, summary, results });
      this.onChanged({ type: 'APPLY_SL' });
      return { ok: summary.failed === 0, market: mkt, summary, results };
    } finally {
      this.busy = false;
    }
  }

  // ---------- ปิดทุกไม้ ----------
  async previewCloseAll({ market = 'ALL', includePending = true } = {}) {
    const snap = await this.snapshot();
    if (!snap.ok) return { ok: false, error: snap.error, code: snap.code };
    const plan = buildClosePlan({ snapshot: snap, market, includePending });
    return {
      ok: true,
      plan: {
        market: plan.market,
        includePending: plan.includePending,
        positionCount: plan.positions.length,
        pendingCount: plan.pending.length,
        estProfit: plan.estProfit,
        tickets: plan.positions.map((p) => p.ticket)
      }
    };
  }

  /**
   * ปิดทุกไม้ของคู่ที่เลือก (หรือทุกคู่) + ยกเลิก Pending — ลองซ้ำ 1 ครั้งถ้า MT5 ปฏิเสธ แล้วตรวจกับ MT5 อีกรอบว่าปิดจริง
   * confirmText ต้องตรงกับชื่อคู่เงิน (หรือ ALL) เพื่อกันกดพลาด
   */
  async closeAll({ market = 'ALL', includePending = true, confirmText = '', source = 'DESKTOP' } = {}) {
    const mkt = String(market || 'ALL').toUpperCase() === 'ALL' ? 'ALL' : baseSymbolOf(market);
    if (String(confirmText || '').trim().toUpperCase() !== mkt) {
      return { ok: false, code: 'CONFIRM_MISMATCH', error: `กรุณาพิมพ์ ${mkt} เพื่อยืนยันการปิดไม้` };
    }
    const gate = await this.ensureOrderManagerGate();
    if (!gate.ok) return gate;
    this.busy = true;
    try {
      const snap = await this.snapshot();
      if (!snap.ok) return { ok: false, error: snap.error, code: snap.code };
      const plan = buildClosePlan({ snapshot: snap, market: mkt, includePending });
      const auth = await this.getMt5Auth().catch(() => ({}));
      const results = [];
      for (const p of plan.positions) {
        let r = await closeMt5Position(p.ticket, auth || {}).catch((e) => ({ ok: false, error: e?.message }));
        if (!r?.ok && r?.code !== 'POSITION_NOT_FOUND') {
          r = await closeMt5Position(p.ticket, auth || {}).catch((e) => ({ ok: false, error: e?.message }));
        }
        const alreadyGone = r?.code === 'POSITION_NOT_FOUND';
        results.push({ kind: 'POSITION', ticket: p.ticket, symbol: p.symbol, ok: Boolean(r?.ok) || alreadyGone, status: r?.ok ? 'CLOSED' : (alreadyGone ? 'ALREADY_CLOSED' : 'FAILED'), closePrice: r?.closePrice ?? null, profitBefore: p.profit, error: r?.ok || alreadyGone ? '' : (r?.error || 'MT5 ปฏิเสธ') });
      }
      for (const o of plan.pending) {
        const r = await cancelMt5PendingOrder(o.ticket, auth || {}).catch((e) => ({ ok: false, error: e?.message }));
        results.push({ kind: 'PENDING', ticket: o.ticket, symbol: o.symbol, ok: Boolean(r?.ok), status: r?.ok ? 'CANCELED' : 'FAILED', error: r?.ok ? '' : (r?.error || 'MT5 ปฏิเสธ') });
      }
      // ตรวจซ้ำกับ MT5 ว่าไม่มีไม้ค้าง (กันกรณี Bridge ตอบ ok แต่ไม้ยังอยู่)
      const after = await this.snapshot();
      const remaining = after.ok ? buildClosePlan({ snapshot: after, market: mkt, includePending }).positions.map((p) => p.ticket) : [];
      const summary = {
        closed: results.filter((r) => r.status === 'CLOSED' || r.status === 'ALREADY_CLOSED').length,
        canceled: results.filter((r) => r.status === 'CANCELED').length,
        failed: results.filter((r) => r.status === 'FAILED').length,
        remaining: remaining.length,
        estProfit: plan.estProfit
      };
      await this.audit({ type: 'CLOSE_ALL', source, market: mkt, includePending: Boolean(includePending), summary, results, remaining });
      this.onChanged({ type: 'CLOSE_ALL' });
      return { ok: summary.failed === 0 && remaining.length === 0, market: mkt, summary, results, remaining };
    } finally {
      this.busy = false;
    }
  }

  /** ด่านความปลอดภัยก่อนแตะเงินจริง: ต้องอยู่หมวด ORDER_MANAGER และไม่มีคำสั่งอื่นกำลังทำงาน */
  async ensureOrderManagerGate() {
    if (this.busy) return { ok: false, code: 'BUSY', error: 'กำลังทำคำสั่งก่อนหน้า กรุณารอสักครู่' };
    const cat = await this.getCategory();
    if (cat !== CATEGORY_ORDER_MANAGER) {
      return { ok: false, code: 'NOT_ORDER_MANAGER', error: 'ต้องสลับเป็นหมวดจัดการ Order ก่อน (บอท Auto จะหยุด)' };
    }
    return { ok: true };
  }

  /** บันทึก Audit Log ทุกคำสั่งลง ~/.telmenty/order-manager/audit.jsonl (Append เท่านั้น) [RULE-19] */
  async audit(entry) {
    try {
      await fs.mkdir(this.baseDir, { recursive: true });
      await fs.appendFile(this.auditPath, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, 'utf8');
    } catch (err) {
      this.logError('orderManager:audit', err);
    }
  }

  // ---------- คำสั่งจากเว็บ (Remote Command Queue) ----------
  /**
   * ทำคำสั่งที่ดึงมาจากเว็บ: SET_CATEGORY / APPLY_SL / CLOSE_ALL
   * ข้อมูลทุกฟิลด์ผ่านการ Normalize ก่อนใช้ (กัน TypeError / ค่าแปลกปลอมจากเครือข่าย)
   */
  async executeRemoteCommand(cmd = {}) {
    const type = String(cmd?.type || '').toUpperCase();
    const payload = cmd?.payload && typeof cmd.payload === 'object' ? cmd.payload : {};
    const expiresAt = Number(cmd?.expiresAt || 0);
    if (expiresAt > 0 && expiresAt < Date.now()) {
      return { ok: false, status: 'EXPIRED', error: 'คำสั่งหมดอายุก่อนถึงเครื่อง' };
    }
    if (type === 'SET_CATEGORY') {
      const r = await this.setCategory(payload.category, 'WEB');
      return { ok: true, status: 'DONE', result: { category: r.category } };
    }
    if (type === 'APPLY_SL') {
      const mode = String(payload.mode || SL_MODE_RULE).toUpperCase() === SL_MODE_FIXED ? SL_MODE_FIXED : SL_MODE_RULE;
      const r = await this.applySl({ market: String(payload.market || ''), mode, settings: payload.settings || null, fixedSl: Number(payload.fixedSl || 0), source: 'WEB' });
      return { ok: Boolean(r.ok), status: r.ok ? 'DONE' : 'FAILED', result: r, error: r.error || '' };
    }
    if (type === 'CLOSE_ALL') {
      const r = await this.closeAll({ market: String(payload.market || 'ALL'), includePending: payload.includePending !== false, confirmText: String(payload.confirmText || ''), source: 'WEB' });
      return { ok: Boolean(r.ok), status: r.ok ? 'DONE' : 'FAILED', result: r, error: r.error || '' };
    }
    return { ok: false, status: 'FAILED', error: `ไม่รู้จักคำสั่ง ${type}` };
  }
}

module.exports = {
  OrderManagerService,
  CATEGORY_AUTO,
  CATEGORY_ORDER_MANAGER,
  SL_MODE_RULE,
  SL_MODE_FIXED,
  DEFAULT_SL_SETTINGS,
  baseSymbolOf,
  normalizeSlSettings,
  resolveBrokerPipSize,
  alignPriceToTickSize,
  alignLotToBrokerStep,
  computeRuleSl,
  validateSlSide,
  isSlImprovement,
  groupOldSl,
  summarizeByMarket,
  buildSlPlan,
  buildClosePlan
};
