/**
 * สัญญาณกลางของโหมด Hub (20 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17]
 * บอทบนบัญชี Admin เป็นตัวตัดสิน บัญชีผู้ใช้เปิด/เลื่อน SL-TP/ปิดตามไม้ของบอท Admin ด้วย Lot ของตัวเอง
 * อ่านไม้ต้นทางจาก MT5 ของ Admin เฉพาะไม้ของบอท (magic) ไม้ที่ Admin กดเองไม่ถูกคัดลอก
 * กันพลาด: อ่านต้นทางไม่ได้ = ไม่ทำอะไร, คัดลอกเฉพาะไม้ที่เพิ่งเปิด, ไม้หนึ่งลองเปิดครั้งเดียว
 */
'use strict';

const MARKETS = ['XAUUSD', 'BTCUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'AUDUSD', 'ETHUSD', 'SOLUSD'];
const BOT_MAGIC = 20261130;
const FRESH_MS = 15_000;
const CHECK_MS = 5_000;
const RETRY_MS = 5_000;
const SKIPPED_MAX = 200;

function marketOf(symbol) {
  const s = String(symbol || '').toUpperCase();
  return MARKETS.find((m) => s.startsWith(m)) || (s.startsWith('GOLD') ? 'XAUUSD' : '');
}

/** ภาพจากเว็บเก่ากว่านี้ห้ามใช้ ไม่งั้นเครื่องตามอาจปิดไม้ผิดจากข้อมูลเก่า (เว็บหลุด/เครื่องต้นทางดับ) */
const REMOTE_STALE_MS = 30_000;
/** ภาพไม้ของต้นทางที่เครื่องต้นทางส่งขึ้นเว็บ ต้องสดไม่เกินนี้ ไม่งั้นไม่ส่ง (ขยายเป็น 15 วิ ให้ทนจังหวะกราฟกระชาก 28 ธ.ค. 2026) */
const RELAY_FRESH_MS = 15_000;

/** ตัดภาพไม้ต้นทางให้เหลือเฉพาะไม้ของบอทและฟิลด์ที่เครื่องตามต้องใช้ (ส่งขึ้นเว็บ) (22 ธ.ค. 2026 ผู้ใช้สั่ง) */
function relayPositions(positions) {
  return (positions || [])
    .filter((p) => Number(p.magic) === BOT_MAGIC && marketOf(p.symbol))
    .slice(0, 50)
    .map((p) => ({ ticket: Number(p.ticket), symbol: String(p.symbol), side: String(p.side).toUpperCase(), sl: Number(p.sl) || 0, tp: Number(p.tp) || 0, priceOpen: Number(p.priceOpen) || 0, magic: BOT_MAGIC }));
}

/** แปลงภาพที่รับจากเว็บเป็นรูปเดียวกับที่ readMaster คืน เก่าเกิน/ไม่มีเลขบัญชี = อ่านต้นทางไม่ได้ (ไม่ทำอะไร) */
function remoteMasterSnapshot(signal, nowMs = Date.now()) {
  if (!signal || !signal.login || !Array.isArray(signal.positions)) return { ok: false, error: 'ยังไม่มีสัญญาณจากเว็บ' };
  if (nowMs - Number(signal.baseAt || 0) > REMOTE_STALE_MS) return { ok: false, error: 'สัญญาณจากเว็บเก่าเกินไป' };
  return { ok: true, login: String(signal.login), positions: signal.positions };
}

function createSignalCopier({ readMaster, bridge, now = Date.now, logError = () => {} }) {
  /** ticket ต้นทาง -> เวลาที่เห็นครั้งแรก (0 = มีอยู่ก่อนเริ่มเฝ้า ไม่คัดลอก) */
  let seen = new Map();
  let login = '';
  let master = { ok: false, login: '', positions: new Map(), at: 0 };
  /** คำสั่งที่ Admin กำลังส่ง (ส่งให้ผู้ใช้พร้อมกัน) และ ticket ต้นทางที่ส่งไปแล้ว */
  const intents = new Map();
  const handled = new Set();
  let seq = 0;

  function begin({ symbol, side, sl, tp }) {
    const market = marketOf(symbol);
    if (!master.ok || !market) return null;
    const key = `intent:${now()}:${++seq}`;
    intents.set(key, { market, side: String(side).toUpperCase(), sl: Number(sl) || 0, tp: Number(tp) || 0, login: master.login, done: false, ticket: '', doneAt: 0 });
    return key;
  }

  function settle(key, res) {
    const intent = intents.get(key);
    if (!intent) return;
    Object.assign(intent, { done: true, doneAt: now(), ticket: res?.ok && res.ticket ? String(res.ticket) : '' });
    if (intent.ticket) handled.add(intent.ticket);
  }

  async function observe() {
    const at = now();
    for (const [k, i] of intents) if (i.done && at - i.doneAt > 60_000) intents.delete(k);
    const res = await readMaster().catch((err) => ({ ok: false, error: err?.message }));
    if (!res?.ok || !res.login) {
      master = { ok: false, login: '', positions: new Map(), at };
      return master;
    }
    const first = String(res.login) !== login;
    if (first) seen = new Map();
    login = String(res.login);
    const positions = new Map();
    for (const p of res.positions || []) {
      if (Number(p.magic) !== BOT_MAGIC || !marketOf(p.symbol)) continue;
      const key = String(p.ticket);
      positions.set(key, p);
      if (!seen.has(key)) seen.set(key, first ? 0 : now());
    }
    for (const key of seen.keys()) if (!positions.has(key)) seen.delete(key);
    master = { ok: true, login, positions, at };
    return master;
  }

  /** SL/TP ของไม้คัดลอก = ราคาเข้าของเราบวกระยะเดียวกับต้นทาง */
  const levels = (entry, src) => ({
    sl: Number(src.sl) > 0 ? Number((entry + (src.sl - src.priceOpen)).toFixed(5)) : 0,
    tp: Number(src.tp) > 0 ? Number((entry + (src.tp - src.priceOpen)).toFixed(5)) : 0
  });
  const offsets = (src) => `${Number(src.sl) > 0 ? (src.sl - src.priceOpen).toFixed(5) : 0}|${Number(src.tp) > 0 ? (src.tp - src.priceOpen).toFixed(5) : 0}`;

  async function moveStops(copy, src, auth) {
    const want = offsets(src);
    if (copy.offsets === want || now() - (copy.triedAt || 0) < RETRY_MS) return false;
    copy.triedAt = now();
    const { sl, tp } = levels(copy.entry, src);
    const res = await bridge.modify(copy.ticket, sl, tp, auth);
    if (!res?.ok) return false;
    Object.assign(copy, { offsets: want, sl, tp, triedAt: 0 });
    return true;
  }

  async function finish(rec, key, auth, record) {
    const copy = rec.copies[key];
    const info = await bridge.closedInfo(copy.ticket, auth).catch(() => null);
    record({
      id: `copy_${copy.ticket}`,
      marketId: copy.market,
      side: copy.side,
      executionMode: 'MT5_LOCAL',
      planUsed: 'CENTRAL_SIGNAL',
      strategyPrinciple: 'คัดลอกจากสัญญาณกลางของ Admin',
      entryPrice: copy.entry,
      exitPrice: Number(info?.closePrice || copy.lastPrice || 0),
      stopLoss: copy.sl,
      takeProfit: copy.tp,
      lot: copy.lot,
      pnlUsd: Number(info?.netProfit ?? copy.lastProfit ?? 0),
      closeReason: info?.dealReason ? `COPY_${info.dealReason}` : 'COPY_CLOSED',
      openedAt: new Date(copy.openedAt).toISOString(),
      closedAt: new Date(now()).toISOString(),
      durationSec: Math.round((now() - copy.openedAt) / 1000)
    });
    delete rec.copies[key];
  }

  async function open(rec, key, src, { auth, lot, accountLogin }, masterLogin = master.login) {
    if (String(accountLogin) === masterLogin) return; // บัญชีเดียวกับ Admin จะกลายเป็นไม้ซ้อน
    const market = marketOf(src.symbol);
    const side = String(src.side).toUpperCase();
    const res = await bridge.open(market, side, lot, Number(src.sl) || 0, Number(src.tp) || 0, auth);
    if (!res?.ok) throw new Error(`คัดลอก ${market} ${side} ไม่สำเร็จ: ${res?.error || 'ไม่ทราบสาเหตุ'}`);
    const snap = await bridge.snapshot(auth).catch(() => null);
    const mine = (snap?.positions || []).find((p) => Number(p.ticket) === Number(res.ticket));
    const copy = {
      ticket: Number(res.ticket), market, side, lot, entry: Number(mine?.priceOpen || res.price), sl: Number(res.sl) || 0, tp: Number(res.tp) || 0,
      offsets: '', openedAt: now(), masterLogin
    };
    rec.copies[key] = copy;
    if (src.priceOpen) await moveStops(copy, src, auth);
  }

  /** เปิดไม้ของผู้ใช้ทันทีที่ Admin เริ่มส่งคำสั่ง ยังไม่รู้ ticket ต้นทาง */
  async function openIntent(rec, key, { auth, accountLogin, following, lot, markets }) {
    const intent = intents.get(key);
    rec.copies = rec.copies || {};
    if (!intent || !following || !markets.includes(intent.market)) return false;
    await open(rec, key, { symbol: intent.market, side: intent.side, sl: intent.sl, tp: intent.tp }, { auth, lot, accountLogin }, intent.login)
      .catch((err) => logError('signalCopier:open', err));
    return Boolean(rec.copies[key]);
  }

  /** ผูกไม้ที่ส่งพร้อมกันเข้ากับ ticket ของ Admin ถ้าคำสั่ง Admin ไม่ผ่านให้ปิดไม้ผู้ใช้ทันที */
  async function link(rec, auth, record) {
    let changed = false;
    for (const key of Object.keys(rec.copies).filter((k) => k.startsWith('intent:'))) {
      const copy = rec.copies[key];
      const intent = intents.get(key);
      if (!intent) {
        // โปรแกรมปิดระหว่างรอผล: ปล่อยให้ SL/TP ที่โบรกเกอร์ดูแล
        delete rec.copies[key];
        logError('signalCopier:link', new Error(`ไม้ ${copy.ticket} ไม่ทราบไม้ต้นทาง`));
      } else if (!intent.done) {
        continue;
      } else if (intent.ticket) {
        rec.copies[intent.ticket] = Object.assign(copy, { after: intent.doneAt });
        delete rec.copies[key];
        rec.skipped = [...rec.skipped, intent.ticket].slice(-SKIPPED_MAX);
      } else {
        const res = await bridge.close(copy.ticket, auth);
        if (!res?.ok) { logError('signalCopier:close', new Error(res?.error || 'ปิดไม้ที่ต้นทางไม่ผ่านไม่สำเร็จ')); continue; }
        await finish(rec, key, auth, record);
      }
      changed = true;
    }
    return changed;
  }

  /**
   * ปรับบัญชีผู้ใช้หนึ่งคนให้ตรงกับต้นทาง rec = { copies, skipped, since } (ผู้เรียกเก็บลงดิสก์)
   * following = false หยุดเปิดไม้ใหม่ แต่ยังปิดและเลื่อน SL ตามไม้ที่คัดลอกไว้แล้ว
   */
  async function sync(rec, { auth, accountLogin, following, lot, markets, record }) {
    rec.copies = rec.copies || {};
    rec.skipped = rec.skipped || [];
    if (!master.ok) return false;
    let changed = await link(rec, auth, record);
    const keys = Object.keys(rec.copies).filter((k) => !k.startsWith('intent:'));
    if (keys.length) {
      const moved = keys.some((k) => !master.positions.has(k) || rec.copies[k].offsets !== offsets(master.positions.get(k)));
      if (moved || now() - (rec.checkedAt || 0) >= CHECK_MS) {
        const snap = await bridge.snapshot(auth).catch(() => null);
        if (snap?.ok) {
          rec.checkedAt = now();
          const mine = new Map((snap.positions || []).map((p) => [Number(p.ticket), p]));
          for (const key of keys) {
            const copy = rec.copies[key];
            const live = mine.get(copy.ticket);
            if (!live) { await finish(rec, key, auth, record); changed = true; continue; }
            Object.assign(copy, { lastProfit: live.profit, lastPrice: live.priceCurrent });
            if (copy.masterLogin !== master.login) continue; // Admin สลับบัญชี: ห้ามเดาว่าไม้ต้นทางปิดแล้ว
            const src = master.positions.get(key);
            if (!src && master.at <= (copy.after || 0)) continue; // ภาพบัญชี Admin ยังเก่ากว่าคำสั่ง
            if (src) {
              changed = (await moveStops(copy, src, auth)) || changed;
            } else {
              const res = await bridge.close(copy.ticket, auth);
              if (res?.ok) { await finish(rec, key, auth, record); changed = true; }
              else logError('signalCopier:close', new Error(res?.error || 'ปิดไม้ตามไม่สำเร็จ'));
            }
          }
        }
      }
    }
    if (!following) return changed;
    for (const [key, src] of master.positions) {
      const at = seen.get(key);
      if (!at || at < (rec.since || 0) || now() - at > FRESH_MS || rec.copies[key] || rec.skipped.includes(key)) continue;
      if (!markets.includes(marketOf(src.symbol))) continue;
      const side = String(src.side).toUpperCase();
      if (handled.has(key) || [...intents.values()].some((i) => !i.done && i.market === marketOf(src.symbol) && i.side === side)) continue;
      rec.skipped = [...rec.skipped, key].slice(-SKIPPED_MAX);
      changed = true;
      await open(rec, key, src, { auth, lot, accountLogin }).catch((err) => logError('signalCopier:open', err));
    }
    return changed;
  }

  return { observe, sync, begin, settle, openIntent, status: () => ({ ok: master.ok, login: master.login, open: master.positions.size }) };
}

module.exports = { createSignalCopier, marketOf, BOT_MAGIC, relayPositions, remoteMasterSnapshot, REMOTE_STALE_MS, RELAY_FRESH_MS };
