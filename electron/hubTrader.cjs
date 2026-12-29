/**
 * ============================================================================
 * Hub Trader (electron/hubTrader.cjs) — v2.252.0
 * ============================================================================
 * บริบททางธุรกิจ:
 *   เครื่อง Admin ที่เปิดโหมดนี้ทำตัวเป็น "Server" แบบ Server เกม: User ที่ได้รับสิทธิ์เลือก Server บนเว็บ
 *   กรอกบัญชี MT5 (Demo หรือเงินจริงถ้า Admin เปิดสิทธิ์ให้) แล้วเครื่องนี้เปิด MT5 + Engine แยกให้คนละชุด และทำตามคำสั่งจากเว็บ
 *
 * กฎที่ห้ามหลุด:
 *   - Engine ของ User อยู่ใน Map ของ Service นี้เท่านั้น ไม่ปนกับหน้าเทรดของ Admin
 *   - profileId ขึ้นต้น hub_ เสมอ (mt5Bridge.py ใช้ล็อกให้แตะได้เฉพาะ MT5 ในโฟลเดอร์นั้น, บัญชีเงินจริงเฉพาะคนที่ได้รับสิทธิ์ และ Lot ไม่เกินที่ Admin ตั้ง)
 *   - ออกจาก Server ได้ต่อเมื่อยืนยันกับ MT5 แล้วว่าไม่มีไม้/Pending ค้าง
 *
 * ประวัติ: 17 ธ.ค. 2026 | Thanaphon Phetsuwan สั่งสร้าง [RULE-4, RULE-17, RULE-19]
 */
'use strict';

const nodeFs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const nodeCrypto = require('node:crypto');
const { createSignalCopier, relayPositions, remoteMasterSnapshot, RELAY_FRESH_MS } = require('./signalCopier.cjs');

// หน้าเว็บต้องสดขึ้น: อ่าน MT5 และส่งขึ้นเว็บทุก 2 วินาที (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
const SYNC_MS = 2000;
const SNAPSHOT_MS = 2000;
const MB = 1024 * 1024;
/** RAM ที่กันไว้ให้ Windows และ RAM ที่คิดต่อ User 1 คน — วัดบนเครื่อง Server จริง: MT5 ~51 MB + Python ~21 MB แล้วเผื่อกราฟ/ประวัติราคา (17 ธ.ค. 2026 ลดจาก 1536/350) */
const RESERVE_MB = 768;
const PER_SESSION_MB = 200;
/** พื้นที่ดิสก์ที่กันไว้ให้ Windows (2 GB) และพื้นที่ต่อ 1 MT5 Profile (~400 MB) คิดรวมกันทั้ง EA Telmenty และ Auto your trade (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17] */
const RESERVE_DISK_MB = 2048;
const PER_SESSION_DISK_MB = 400;
const CPU_FULL_PCT = 85;
/** Admin กำหนดจำนวนคนเองแล้ว ยอมให้ CPU สูงกว่าโหมดอัตโนมัติ แต่ยังไม่รับตอนเครื่องจะค้าง */
const CPU_FULL_MANUAL_PCT = 95;
/** magic ของ Order ที่บอทส่ง (ตรงกับ mt5Bridge.py) ใช้แยกไม้ที่วางรอของบอทออกจากของที่ User ตั้งเอง */
const BOT_MAGIC = 20261130;
const ALL_MARKETS = ['XAUUSD', 'BTCUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'AUDUSD', 'ETHUSD', 'SOLUSD'];

// สวิตช์กลยุทธ์ที่ Admin ตั้งบนเว็บ ใช้เหมือนกันทุก User ชื่อตรงกับ setStrategyConfig ของ Engine (19 ธ.ค. 2026 ผู้ใช้สั่ง)
const HUB_OPTIONS = ['chaseGuard', 'cloudGuard', 'srStop', 'peakRetrace', 'slReverse', 'breakout', 'wedgeWait', 'trendLine', 'trendMode', 'inverseMode', 'bearSell', 'confirmClose', 'slTrail', 'aiPlan', 'peakClose', 'reverseFlip', 'levelWait', 'closeGuard', 'fullBar', 'microSr', 'wickSweep', 'm1Engulf', 'autoBrain'];
// กฎเดิมของแท่ง 5 นาที บัญชีที่ยังไม่เคยตั้งค่าถือว่าเปิด
// autoBrain เปิดเป็นค่าเริ่มต้น Admin ปิดได้จากเว็บเพื่อใช้สวิตช์กลยุทธ์เอง (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ)
const HUB_DEFAULT_ON = new Set(['peakClose', 'reverseFlip', 'levelWait', 'closeGuard', 'autoBrain']);

function normalizeMaxLot(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0.01 ? Math.min(100, Math.round(n * 100) / 100) : 0.01;
}

/**
 * อ่านพื้นที่ดิสก์ว่าง (bytes) ของไดรฟ์ที่เก็บโฟลเดอร์ .telmenty
 * คืนค่า null หาก OS/Node ไม่รองรับ statfsSync เพื่อให้ fallback ไปใช้ RAM ได้ไม่พัง (21 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 */
function getDiskFreeBytes(targetPath) {
  if (typeof nodeFs.statfsSync !== 'function') return null;
  let cur = targetPath;
  for (let i = 0; i < 6 && cur; i += 1) {
    try {
      const st = nodeFs.statfsSync(cur);
      if (st && Number.isFinite(st.bavail) && Number.isFinite(st.bsize)) return st.bavail * st.bsize;
      return null;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return null;
}

/**
 * จำนวนคนที่ยังรับเพิ่มได้ และเหตุผลเมื่อรับไม่ได้ (RAM / DISK / CPU / LIMIT)
 * คำนวณจากทรัพยากรเครื่องจริง (RAM + Disk Space + CPU) รวมกันทั้ง EA Telmenty (Hub) และ Auto your trade (EA Server)
 * maxUsers = 0 คิดจากทรัพยากรของเครื่อง, > 0 ใช้จำนวนที่ Admin ตั้ง (อัปเดต 21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
 */
function computeCapacity({ freeBytes, diskFreeBytes = null, cpuPct, startingCount, maxUsers = 0, userCount = 0 }) {
  if (maxUsers > 0 && userCount >= maxUsers) return { left: 0, reason: 'LIMIT' };
  if (cpuPct >= (maxUsers > 0 ? CPU_FULL_MANUAL_PCT : CPU_FULL_PCT)) return { left: 0, reason: 'CPU' };
  const freeMb = freeBytes / MB - RESERVE_MB;
  const hasDisk = diskFreeBytes != null && Number.isFinite(diskFreeBytes);
  const diskFreeMb = hasDisk ? diskFreeBytes / MB - RESERVE_DISK_MB : Infinity;
  // คนที่กำลังเปิด MT5 อยู่ยังกิน RAM/Disk ไม่เต็ม จึงหักที่ไว้ให้ก่อน
  const ramLeft = Math.max(0, Math.floor(freeMb / PER_SESSION_MB) - startingCount);
  const diskLeft = hasDisk ? Math.max(0, Math.floor(diskFreeMb / PER_SESSION_DISK_MB) - startingCount) : Infinity;
  if (maxUsers > 0) {
    if (freeMb < PER_SESSION_MB) return { left: 0, reason: 'RAM' };
    if (hasDisk && diskFreeMb < PER_SESSION_DISK_MB) return { left: 0, reason: 'DISK' };
    return { left: Math.max(0, maxUsers - userCount), reason: '' };
  }
  const left = Math.min(ramLeft, diskLeft);
  if (left > 0) return { left, reason: '' };
  return { left: 0, reason: hasDisk && diskLeft <= ramLeft ? 'DISK' : 'RAM' };
}

/**
 * ข้อมูลหน้าเทรดบนเว็บ: กราฟ, สถานะรายคู่, ข่าว, กิจกรรมล่าสุด และสถิติ
 * ย่อให้เล็กพอสำหรับ snapshot (เว็บทิ้งก้อนที่เกิน 60,000 ตัวอักษร) (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 */
/** คู่ที่เปิดอยู่จริง = enabledMarkets หักคู่ที่ถูกบล็อก (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17] */
function shownMarkets(st = {}) {
  const blocked = new Set(Array.isArray(st.blockedMarkets) ? st.blockedMarkets : []);
  return (Array.isArray(st.enabledMarkets) ? st.enabledMarkets : []).filter((m) => !blocked.has(m));
}

function buildDashboard(st = {}) {
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const text = (v, max) => String(v || '').slice(0, max);
  const charts = {};
  // แท่ง M5/M15 ให้หน้าเว็บเลือกกรอบเวลา (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) จำกัดจำนวนแท่งกันข้อมูลใหญ่เกิน
  const charts5 = {};
  const charts15 = {};
  const toRows = (list, count) => (Array.isArray(list) ? list : []).slice(-count).map((c) => {
    const t = num(c.openTime ? (typeof c.openTime === 'number' ? c.openTime : Date.parse(c.openTime)) : (c.time ?? c.t));
    return [Math.round(t > 1e12 ? t / 1000 : t), num(c.open), num(c.high), num(c.low), num(c.close)];
  }).filter((r) => r[2] > 0 && r[3] > 0);
  const pairs = [];
  // คู่ที่ถูกปิด (บล็อก) ที่หน้าเว็บ ห้ามส่งไปโชว์เป็นแท็บ/การ์ดอีก (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง: ปิดแล้วยังขึ้น)
  for (const id of shownMarkets(st)) {
    const a = st.latestAnalyses?.[id] || {};
    const rows = toRows(a.recentCandles, 90);
    if (rows.length) charts[id] = rows;
    const m5 = toRows(a.chartFrames?.M5, 60);
    const m15 = toRows(a.chartFrames?.M15, 96);
    if (m5.length) charts5[id] = m5;
    if (m15.length) charts15[id] = m15;
    const reasons = Array.isArray(a.reasons) ? a.reasons.filter((r) => typeof r === 'string') : [];
    // เส้นแนวรับ/แนวต้าน/จุดรอยิง/แผน SL-TP ให้กราฟบนเว็บวาดทับ (18 ธ.ค. 2026 ผู้ใช้สั่ง)
    const cl = a.chartLines || {};
    const prices = (v) => (Array.isArray(v) ? v.map(num).filter((x) => x > 0).slice(0, 3) : []);
    pairs.push({
      id,
      lines: {
        supports: prices(cl.supports),
        resistances: prices(cl.resistances),
        // เส้นเทรนทรงลิ่ม [เวลา ms, ราคา] สองจุดต่อเส้น (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
        wedge: cl.wedge ? { type: text(cl.wedge.type, 8), upper: cl.wedge.upper, lower: cl.wedge.lower } : null,
        trigger: cl.trigger && num(cl.trigger.price) > 0 ? { side: text(cl.trigger.side, 4), price: num(cl.trigger.price), invalidate: num(cl.trigger.invalidate) } : null,
        plan: cl.plan && num(cl.plan.sl) > 0 ? { side: text(cl.plan.side, 4), entry: num(cl.plan.entry), sl: num(cl.plan.sl), tp: num(cl.plan.tp) } : null
      },
      price: num(a.price),
      signal: text(a.signal || 'HOLD', 12),
      zone: text(a.zoneStatus, 48),
      why: text(a.feedError || (a.marketNews?.locked ? a.marketNews.reason : '') || (a.botStatus ? `บอท: ${a.botStatus}` : '') || reasons.slice(-2).join(' · '), 240),
      // ความคิดของบอทเป็นข้อๆ แสดงใต้การ์ดคู่เงินบนเว็บ (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
      think: (Array.isArray(a.botThinking) ? a.botThinking : []).slice(0, 7).map((line) => text(line, 160))
    });
  }
  const cal = st.economicCalendar || {};
  const out = {
    charts,
    charts5,
    charts15,
    pairs,
    news: {
      locked: Boolean(cal.locked),
      reason: text(cal.reason, 200),
      events: (Array.isArray(cal.upcomingEvents) ? cal.upcomingEvents : []).slice(0, 8).map((ev) => ({
        title: text(ev.title, 120), country: text(ev.country, 8), impact: text(ev.impact, 8), timeMs: num(ev.timeMs)
      }))
    },
    activity: (Array.isArray(st.activityLog) ? st.activityLog : []).slice(0, 15).map((x) => ({
      at: text(x.at, 30), market: text(x.marketId, 12), message: text(x.message, 240)
    })),
    stats: { wins: num(st.wins), losses: num(st.losses), winRate: num(st.winRate), pnl: num(st.totalPnlUsd) },
    // ซิงค์สถานะ Auto Brain และผล Shadow Lab ขึ้น snapshot_json ให้หน้าเว็บและหน้า Admin แสดงตรงกับบอทจริง 100% (28 ธ.ค. 2026) [RULE-17, RULE-33]
    autoBrainEnabled: st.autoBrainEnabled !== false,
    autoBrainDecisions: Object.fromEntries(
      Object.entries(st.autoBrainDecisions || {}).slice(0, 12).map(([mId, dec]) => [
        mId,
        {
          marketId: text(dec?.marketId || mId, 16),
          activeKey: text(dec?.activeKey || 'HOLD', 24),
          activePlanId: text(dec?.activePlanId || 'HOLD', 40),
          activeLabel: text(dec?.activeLabel || '', 80),
          shadowLearning: Boolean(dec?.shadowLearning),
          reasonTh: text(dec?.reasonTh || '', 240),
          sessionWindow: text(dec?.sessionWindow || '', 32)
        }
      ])
    ),
    shadowSummary: st.shadowSummary ? {
      activeShadowOrders: num(st.shadowSummary.activeShadowOrders),
      totalSettled: num(st.shadowSummary.totalSettled),
      winRate: num(st.shadowSummary.winRate),
      netPnlUsd: num(st.shadowSummary.netPnlUsd),
      promotedChallengers: Array.isArray(st.shadowSummary.promotedChallengers) ? st.shadowSummary.promotedChallengers.slice(-6) : [],
      // ส่งประวัติไม้เงาที่ปิดล่าสุด (สูงสุด 15 ไม้พร้อมแท่งเทียนย่อ) ขึ้นหน้าเว็บเพื่อกดดูกราฟ Replay (28 ธ.ค. 2026 รอบที่ 11) [RULE-17, RULE-33]
      recentClosed: Array.isArray(st.shadowSummary.recentClosed) ? st.shadowSummary.recentClosed.slice(0, 15) : []
    } : null
  };
  // ข้อมูลใหญ่เกิน ทิ้งกรอบเวลาเสริมก่อน แล้วค่อยกราฟ M1 (เพดานฝั่งเว็บ MAX_SNAPSHOT_CHARS = 200,000)
  for (const key of ['charts15', 'charts5', 'charts']) {
    if (JSON.stringify(out).length <= 150_000) break;
    out[key] = {};
  }
  return out;
}

function normalizeMaxUsers(value) {
  return Math.max(0, Math.min(1000, Math.floor(Number(value) || 0)));
}

function profileIdForSession(sessionId) {
  if (!/^[a-f0-9]{32}$/.test(String(sessionId))) throw new Error('Invalid hub session id');
  return `hub_${String(sessionId).slice(0, 20)}`;
}

/** ถอดรหัสบัญชี MT5 ที่เบราว์เซอร์เข้ารหัสมา (RSA-OAEP ห่อกุญแจ AES-256-GCM, AAD = userId) */
function decryptCredential(privateKeyPem, credEnc, userId) {
  const box = JSON.parse(String(credEnc || '{}'));
  const aesKey = nodeCrypto.privateDecrypt(
    { key: privateKeyPem, padding: nodeCrypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(String(box.k || ''), 'base64')
  );
  const raw = Buffer.from(String(box.ct || ''), 'base64');
  if (raw.length < 17) throw new Error('Credential payload too short');
  const d = nodeCrypto.createDecipheriv('aes-256-gcm', aesKey, Buffer.from(String(box.iv || ''), 'base64'), { authTagLength: 16 });
  d.setAAD(Buffer.from(String(userId), 'utf8'));
  d.setAuthTag(raw.subarray(raw.length - 16));
  const obj = JSON.parse(Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]).toString('utf8'));
  const cred = { login: String(obj.login || '').trim(), password: String(obj.password || ''), server: String(obj.server || '').trim() };
  if (!/^\d{3,20}$/.test(cred.login) || !cred.password || cred.password.length > 256 || !cred.server || cred.server.length > 120) {
    throw new Error('ข้อมูลบัญชี MT5 ไม่ครบหรือไม่ถูกต้อง');
  }
  return cred;
}

function createCpuSampler(os) {
  let prev = null;
  return () => {
    let idle = 0;
    let total = 0;
    for (const c of os.cpus()) {
      idle += c.times.idle;
      total += c.times.user + c.times.nice + c.times.sys + c.times.irq + c.times.idle;
    }
    const last = prev;
    prev = { idle, total };
    if (!last || total <= last.total) return 0;
    return Math.round(100 * (1 - (idle - last.idle) / (total - last.total)));
  };
}

function createHubTrader({ adminLogins = async () => [],
  home,
  os,
  safeStorage,
  fetchSync,
  isAdmin,
  getDeviceId,
  appVersion,
  listBrokers,
  provisionMt5,
  createEngine,
  getMt5Auth,
  bridge,
  stopDaemon,
  killProfileMt5,
  logError = () => {},
  onChanged = () => {},
  getPeerLoad = () => ({ userCount: 0, startingCount: 0 }),
  pushCloudBrainOutcome = null,
  syncDailyPnl = null,
  getDailyPnl = null,
  now = Date.now,
  retryDelayMs = 3000
}) {
  const hubDir = path.join(home, '.telmenty', 'hub-trading');
  const stateFile = path.join(hubDir, 'hub.json');
  const keyFile = path.join(hubDir, 'key.json');
  // คิวไม้ปิดแล้วที่รอส่งขึ้นเว็บ เก็บลงดิสก์ ปิด/อัปเดตโปรแกรมหรือผู้เล่นออกจาก Server แล้วไม้ไม่หาย (ไม่มีรหัสบัญชีในไฟล์) (18 ธ.ค. 2026 ผู้ใช้สั่ง)
  const outboxFile = path.join(hubDir, 'trade-outbox.json');
  const OUTBOX_PER_SESSION = 40;
  const OUTBOX_MAX_AGE_MS = 14 * 24 * 3600_000;
  const profilesRoot = path.join(home, '.telmenty', 'trading', 'profiles');
  const sampleCpu = createCpuSampler(os);

  let loaded = false;
  let cfg = { enabled: false, serverName: '', maxUsers: 0, sessions: {}, cleanup: [] };
  let keys = null;
  /** sessionId -> { engine, snapshot, snapshotAt, report, busy, chain } */
  const runtime = new Map();
  const pendingResults = [];
  let timer = null;
  let ticking = null;
  let cleanupAt = 0;
  let lastSync = { at: 0, ok: false, error: '', capacityLeft: 0, fullReason: '' };
  let saveChain = Promise.resolve();
  /** sessionId -> [{ at, order }] */
  let outbox = {};

  /** เขียนแบบ Sync: ต้องลงดิสก์ก่อนโปรไฟล์ของผู้เล่นถูกลบ */
  function saveOutbox() {
    try {
      nodeFs.mkdirSync(hubDir, { recursive: true });
      nodeFs.writeFileSync(`${outboxFile}.tmp`, JSON.stringify(outbox), 'utf8');
      nodeFs.renameSync(`${outboxFile}.tmp`, outboxFile);
      return true;
    } catch (err) {
      logError('hubTrader:outbox', err);
      return false;
    }
  }

  /** ต้องตอบ { ok } เพราะ Engine ใช้ผลนี้ตัดสินว่าต้องเก็บเข้าคิวส่งซ้ำหรือไม่ (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ) */
  function queueTrade(sessionId, order) {
    if (!order || !order.id) return { ok: false };
    load();
    outbox[sessionId] = [...(outbox[sessionId] || []).filter((x) => x.order.id !== order.id), { at: now(), order }].slice(-OUTBOX_PER_SESSION);
    return { ok: saveOutbox() };
  }

  const queuedTrades = (sessionId) => (outbox[sessionId] || []).slice(0, 10).map((x) => x.order);

  /** ลบไม้ที่เว็บตอบรับแล้ว และไม้ค้างเกิน 14 วัน (Session ถูกลบบนเว็บ ส่งไม่ได้อีก) */
  function pruneOutbox(acked) {
    let changed = false;
    for (const [sid, list] of Object.entries(outbox)) {
      const left = list.filter((x) => !acked.has(String(x.order.id).slice(0, 128)) && now() - x.at < OUTBOX_MAX_AGE_MS);
      if (left.length === list.length) continue;
      changed = true;
      if (left.length) outbox[sid] = left;
      else delete outbox[sid];
    }
    if (changed) saveOutbox();
  }

  /**
   * ไม้ที่ปิดไปแล้วบน MT5 ขณะที่บอทไม่ได้วนรอบ (User กดปิด / ชน SL-TP ตอนบอทหยุด) ให้ engine บันทึกเข้าประวัติ
   * ก่อนโปรไฟล์ถูกลบ ไม่ทำตอนบอทยังวิ่งอยู่ เพราะรอบสแกนบันทึกเองแล้ว (18 ธ.ค. 2026 ผู้ใช้สั่ง)
   */
  // ---- บัญชี MT5 เดียวกับ Admin: บอท Hub ห้ามแตะ ไม่เช่นนั้นคำสั่งซ้อนกัน (20 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17] ----
  const SHARED_NOTE = 'บัญชี MT5 นี้โปรแกรมฝั่ง Admin ใช้เทรดอยู่ บอทบนเว็บหยุดเพื่อไม่ให้คำสั่งซ้อนกัน กรุณาใช้บัญชีอื่น';

  async function isAdminAccount(login) {
    const list = await adminLogins().catch((err) => { logError('hubTrader:adminLogins', err); return []; });
    return list.map(String).includes(String(login));
  }

  async function markSharedAccounts() {
    for (const [id, rec] of Object.entries(cfg.sessions)) {
      const shared = await isAdminAccount(rec.login);
      if (shared === (rec.sharedAccount === true)) continue;
      rec.sharedAccount = shared;
      if (shared) {
        // หยุดเฉยๆ ไม่ยกเลิกหรือปิดอะไร เพราะคำสั่งในบัญชีเป็นของบอท Admin
        Object.assign(rec, { following: false, draining: false, copyMode: false, copies: {} });
        runtime.get(id)?.engine?.stopLoop();
      }
      await save();
    }
  }

  async function recordClosedTrades(id) {
    if (cfg.sessions[id]?.sharedAccount) return;
    try {
      if (!cfg.sessions[id]?.ready) return;
      const eng = engineFor(id);
      await eng.ensureInitialized();
      if (eng.getState().isRunning || eng.scanning || typeof eng.recordClosedBrokerPositions !== 'function') return;
      const res = await liveSnapshot(id);
      if (!res?.ok) return;
      const auth = await getMt5Auth(profileIdForSession(id));
      await eng.recordClosedBrokerPositions((res.positions || []).map((p) => Number(p.ticket)), auth);
    } catch (err) {
      logError('hubTrader:recordClosed', err, { sessionId: id });
    }
  }

  function load() {
    if (loaded) return;
    loaded = true;
    try {
      const saved = JSON.parse(nodeFs.readFileSync(outboxFile, 'utf8'));
      for (const [sid, list] of Object.entries(saved || {})) {
        if (/^[a-f0-9]{32}$/.test(sid) && Array.isArray(list)) outbox[sid] = list.filter((x) => x?.order?.id && Number.isFinite(x.at));
      }
    } catch { /* ยังไม่มีไม้ค้างส่ง */ }
    try {
      const raw = JSON.parse(nodeFs.readFileSync(stateFile, 'utf8'));
      cfg = {
        enabled: raw.enabled === true,
        serverName: String(raw.serverName || ''),
        maxUsers: normalizeMaxUsers(raw.maxUsers),
        sessions: raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {},
        cleanup: Array.isArray(raw.cleanup) ? raw.cleanup.filter((x) => /^[a-f0-9]{32}$/.test(String(x))) : []
      };
    } catch { /* ยังไม่เคยเปิดโหมดนี้ */ }
  }

  function save() {
    saveChain = saveChain.then(async () => {
      await fsp.mkdir(hubDir, { recursive: true });
      await fsp.writeFile(`${stateFile}.tmp`, JSON.stringify(cfg, null, 2), 'utf8');
      await fsp.rename(`${stateFile}.tmp`, stateFile);
    }).catch((err) => logError('hubTrader:save', err));
    return saveChain;
  }

  function ensureKeys() {
    if (keys) return keys;
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows ไม่พร้อมเข้ารหัสข้อมูล (safeStorage) จึงเปิดโหมด Hub ไม่ได้');
    if (nodeFs.existsSync(keyFile)) {
      try {
        const raw = JSON.parse(nodeFs.readFileSync(keyFile, 'utf8'));
        keys = { publicKey: raw.publicKey, privateKey: safeStorage.decryptString(Buffer.from(raw.privateKeyEnc, 'base64')) };
        return keys;
      } catch (err) {
        // กุญแจเดิมถอดรหัสไม่ได้ (Windows เปลี่ยนกุญแจเข้ารหัส/ย้ายเครื่อง) เคยทำให้เปิดโหมด Hub ไม่ได้
        // เก็บไฟล์เดิมไว้แล้วสร้างคู่ใหม่ เว็บรับ publicKey ใหม่รอบ sync ถัดไป (24 ธ.ค. 2026 Thanaphon Phetsuwan แจ้ง) [RULE-17]
        logError('hubTrader:keyReset', err);
        nodeFs.copyFileSync(keyFile, `${keyFile}.broken-${now()}`);
      }
    }
    const pair = nodeCrypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'der' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
    keys = { publicKey: pair.publicKey.toString('base64'), privateKey: pair.privateKey };
    nodeFs.mkdirSync(hubDir, { recursive: true });
    nodeFs.writeFileSync(keyFile, JSON.stringify({
      publicKey: keys.publicKey,
      privateKeyEnc: safeStorage.encryptString(keys.privateKey).toString('base64')
    }), 'utf8');
    return keys;
  }

  function isEnabled() {
    load();
    return cfg.enabled;
  }

  function slot(id) {
    if (!runtime.has(id)) runtime.set(id, { engine: null, snapshot: {}, snapshotAt: 0, report: null, busy: false, chain: Promise.resolve() });
    return runtime.get(id);
  }

  /** งานของ User คนเดียวกันทำทีละอย่าง (ปิดไม้กับออกจาก Server ห้ามวิ่งซ้อนกัน) ต่างคนทำพร้อมกันได้ */
  function enqueue(id, job) {
    const s = slot(id);
    s.chain = s.chain.then(job).catch((err) => logError('hubTrader:job', err, { sessionId: id }));
    return s.chain;
  }

  /** เวลาใช้งานของ User หมดแล้ว (เว็บส่ง expiresAt มาให้ เครื่องจึงหยุดบอทได้เองแม้ติดต่อเว็บไม่ได้) */
  function isExpired(rec) {
    return Number(rec?.expiresAt) > 0 && now() >= Number(rec.expiresAt);
  }

  let hubOptions = null;
  let hubBlocked = null;
  // ต้นทางสัญญาณที่ Admin เลือกบนเว็บ (users.id, '' = อัตโนมัติ) และภาพไม้ที่รับจากเว็บเมื่อต้นทางอยู่เครื่องอื่น
  // ตาราง agent_hub_signal ฝั่งเว็บ (22 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-25]
  let signalSourceUserId = '';
  let remoteSignal = null;
  let lastMasterRead = null;

  // ---- สัญญาณกลาง: บัญชีผู้ใช้ทำตามบอทของ Admin (20 ธ.ค. 2026 ผู้ใช้สั่ง) ----
  const copier = createSignalCopier({
    readMaster,
    now,
    logError,
    bridge: {
      snapshot: (auth) => bridge.snapshot(auth),
      open: (market, side, lot, sl, tp, auth) => bridge.open(market, side, lot, sl, tp, auth),
      modify: (ticket, sl, tp, auth) => bridge.modify(ticket, sl, tp, auth),
      close: (ticket, auth) => bridge.close(ticket, auth),
      closedInfo: (ticket, auth) => bridge.closedInfo(ticket, auth)
    }
  });
  const copyOn = () => hubOptions?.copySignals === true;

  /** ต้นทางสัญญาณ = Session ของ User ที่ Admin เลือกใน agent_hub_signal (signalSourceUserId) หรือ Admin คนแรกที่พร้อม (29 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17][RULE-25] */
  function masterId() {
    // Admin เลือกต้นทางไว้ในตาราง agent_hub_signal: จับคู่จาก userId โดยตรงไม่ต้องรอ r.isAdmin ป้องกัน Admin บัญชีจริงโดนจับเข้า copyMode คัดลอกตัวเอง
    if (signalSourceUserId) {
      const picked = Object.entries(cfg.sessions).find(([, r]) => r.ready && String(r.userId || '') === String(signalSourceUserId));
      return picked?.[0] || '';
    }
    const admins = Object.entries(cfg.sessions).filter(([, r]) => r.isAdmin === true && r.ready);
    admins.sort(([, a], [, b]) => (b.username === 'admin') - (a.username === 'admin') || (a.createdAt || 0) - (b.createdAt || 0));
    return admins[0]?.[0] || '';
  }

  async function readMaster() {
    const id = masterId();
    if (!id) {
      // ต้นทางอยู่เครื่อง Server อื่น: ใช้ภาพไม้ที่เว็บส่งมาให้ ไม่ต้องมี Admin บนเครื่องนี้
      if (signalSourceUserId) return remoteMasterSnapshot(remoteSignal, now());
      return { ok: false, error: 'ยังไม่มีบัญชี Admin บน Server นี้' };
    }
    const snap = await bridge.snapshot(await getMt5Auth(profileIdForSession(id)));
    // เครื่องต้นทางเก็บภาพล่าสุดไว้ส่งขึ้นเว็บให้เครื่องอื่น อ่านไม่ผ่านห้ามส่ง (กันเครื่องตามเข้าใจว่าไม้ปิดหมด)
    lastMasterRead = snap?.ok && snap.login ? { at: now(), login: String(snap.login), positions: relayPositions(snap.positions) } : null;
    return snap;
  }

  /** ภาพไม้ต้นทางที่เครื่องนี้ต้องส่งขึ้นเว็บ (เฉพาะเครื่องที่รันบัญชีต้นทางที่ Admin เลือก และภาพยังสด) */
  function relayPayload() {
    if (!signalSourceUserId || !copyOn() || !masterId() || !lastMasterRead) return undefined;
    if (now() - lastMasterRead.at > RELAY_FRESH_MS) return undefined;
    return { login: lastMasterRead.login, positions: lastMasterRead.positions };
  }

  /** บอทบนโปรแกรมพักชั่วคราวขณะใช้สัญญาณจาก Admin บนเว็บ ก่อนได้ค่าจากเว็บใช้ค่าที่จำไว้ */
  function desktopPaused() {
    load();
    return Boolean(cfg.enabled) && (hubOptions ? copyOn() : cfg.webSignal === true);
  }

  /** Admin กำลังเปิดไม้: ส่งของผู้ใช้ทุกคนในจังหวะเดียวกัน คืนฟังก์ชันรับผลคำสั่งของ Admin */
  function masterIntent(order, profileId) {
    if (!isEnabled() || !copyOn()) return null;
    const source = masterId();
    if (!source || profileIdForSession(source) !== profileId) return null;
    const key = copier.begin(order);
    if (!key) return null;
    for (const id of Object.keys(cfg.sessions)) {
      const rec = cfg.sessions[id];
      if (!rec.ready || !rec.copyMode || rec.following !== true || isExpired(rec)) continue;
      enqueue(id, async () => {
        if (await copier.openIntent(rec, key, await copyContext(id))) await save();
      });
    }
    return (res) => copier.settle(key, res);
  }

  async function copyContext(id) {
    const rec = cfg.sessions[id];
    const st = engineFor(id).getState();
    return {
      auth: await getMt5Auth(profileIdForSession(id)),
      accountLogin: rec.login,
      following: rec.following === true && !isExpired(rec),
      lot: Math.min(normalizeMaxLot(rec.maxLot), Number(st.minLot) || 0.01),
      markets: (st.enabledMarkets || []).filter((m) => !(hubBlocked || []).includes(m)),
      record: (order) => queueTrade(id, order)
    };
  }

  async function copyStep(id) {
    const rec = cfg.sessions[id];
    // ยังไม่เคยได้ค่าจากเว็บ (เพิ่งเปิดโปรแกรม) ห้ามเดาว่าโหมดถูกปิด
    if (!rec?.ready || !hubOptions || rec.sharedAccount) return;
    const eng = engineFor(id);
    await eng.ensureInitialized();
    const auth = await getMt5Auth(profileIdForSession(id));
    // บัญชี Admin เป็นต้นทาง ให้บอทของตัวเองเทรดตามปกติ ไม่คัดลอกใคร
    if (!copyOn() || id === masterId()) {
      if (rec.draining) { rec.draining = false; await eng.setBlockedMarkets(hubBlocked || []); save(); }
      if (!rec.copyMode) return;
      // กลับไปให้บอทของแต่ละบัญชีคิดเอง Engine จะรับไม้ที่คัดลอกไว้ไปดูแลต่อ
      if (rec.following && !isExpired(rec)) eng.startLoop();
      Object.assign(rec, { copyMode: false, following: false, copies: {} });
      await save();
      return;
    }
    if (!rec.copyMode) {
      const running = Boolean(eng.getState().isRunning);
      const snap = running ? await bridge.snapshot(auth) : null;
      if (running && !snap?.ok) return;
      if (running && (snap.positions || []).some((p) => p.magic === BOT_MAGIC)) {
        if (!rec.draining) { rec.draining = true; await eng.setBlockedMarkets(ALL_MARKETS); await save(); }
        return;
      }
      await stopEngine(id);
      await cancelBotPending(id);
      Object.assign(rec, { copyMode: true, following: running, draining: false, since: now(), copies: {} });
      await eng.setBlockedMarkets(hubBlocked || []);
      await save();
    }
    const changed = await copier.sync(rec, await copyContext(id));
    if (changed) await save();
  }

  let observing = false;
  async function copyTick() {
    if (!isEnabled()) return;
    const ids = Object.keys(cfg.sessions).filter((id) => cfg.sessions[id].ready && (copyOn() || cfg.sessions[id].copyMode || cfg.sessions[id].draining));
    if (!ids.length) return;
    if (copyOn()) {
      if (observing) return;
      observing = true;
      try { await copier.observe(); } finally { observing = false; }
    }
    const jobs = [];
    for (const id of ids) {
      const s = slot(id);
      if (s.busy || s.copying) continue;
      s.copying = true;
      jobs.push(enqueue(id, () => copyStep(id)).finally(() => { s.copying = false; }));
    }
    await Promise.all(jobs);
  }

  function engineFor(id) {
    const s = slot(id);
    if (!s.engine) {
      s.engine = createEngine(profileIdForSession(id));
      // ไม้ที่ปิดแล้วของผู้เล่นคนนี้ เข้าคิวส่งขึ้นเว็บพร้อมภาพกราฟ (เว็บบันทึกใต้ user_id ของ Session ไม่ปนกับประวัติของเจ้าของ Server)
      // เก็บลงดิสก์ไม่เกิน 40 ไม้ต่อคน ส่งซ้ำได้ปลอดภัยเพราะเว็บข้าม id ที่มีแล้ว (18 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-25]
      s.engine.pushCloudTradeOrder = (order) => queueTrade(id, order);
      // เฉพาะบัญชี Admin ต้นทาง (masterId) เท่านั้นที่ส่งผลเรียนรู้สมอง (Live + SHADOW:*) ขึ้นตาราง agent_brain_buckets
      // ส่วนบัญชี User ทั่วไปข้ามไป ไม่ให้ปนสมองส่วนกลาง (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติแผนรอบที่ 3) [RULE-17, RULE-25]
      if (typeof pushCloudBrainOutcome === 'function') {
        s.engine.pushCloudBrainOutcome = (outcome) => {
          if (id !== masterId()) return Promise.resolve({ ok: true, skipped: true });
          return pushCloudBrainOutcome(outcome);
        };
      }
    }
    return s.engine;
  }

  async function liveSnapshot(id) {
    const auth = await getMt5Auth(profileIdForSession(id));
    return bridge.snapshot(auth);
  }

  async function refreshSnapshot(id) {
    const s = slot(id);
    const rec = cfg.sessions[id];
    const res = await liveSnapshot(id).catch((err) => ({ ok: false, error: err?.message }));
    if (s.engine) {
      s.engine.refreshEconomicCalendarIfNeeded?.();
      // บอทหยุดอยู่ก็ยังต้องมีกราฟ/ราคาให้ดู: อ่านอย่างเดียว ไม่เปิดไม้ และไม่เรียก AI
      // ไม่ await: MT5 ตอบช้าได้ 20 วินาที ซึ่งจะทำให้คำสั่งจากเว็บ (หมดอายุ 30 วินาที) ติดคิว ผลไปโผล่ใน snapshot รอบถัดไป
      if (!s.engine.getState().isRunning) s.engine.refreshLiveViewReadOnly?.({ aiDisplay: false })?.catch?.(() => {});
    }
    const st = s.engine ? s.engine.getState() : {};
    s.snapshotAt = now();
    // ซิงค์ MT5 Deal History รายวันของ User เว็บแต่ละคนขึ้นตาราง D1 agent_mt5_daily_pnl ทุก 5 นาที (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-25]
    if (res?.ok && rec?.userId && typeof getDailyPnl === 'function' && typeof syncDailyPnl === 'function' && (now() - Number(s.dailyPnlAt || 0) >= 300_000)) {
      s.dailyPnlAt = now();
      getMt5Auth(profileIdForSession(id))
        .then((auth) => getDailyPnl(auth))
        .then((dp) => (dp?.ok && dp.mt5Login && Array.isArray(dp.days) && dp.days.length > 0
          ? syncDailyPnl({ targetUserId: rec.userId, mt5Login: dp.mt5Login, mt5Server: dp.mt5Server, currency: dp.currency, days: dp.days })
          : null))
        .catch(() => {});
    }
    s.snapshot = {
      ...(res?.ok ? {} : s.snapshot),
      login: rec?.login || '',
      connected: Boolean(res?.ok),
      botRunning: rec?.copyMode ? rec.following === true : Boolean(st.isRunning),
      markets: shownMarkets(st),
      lotCap: normalizeMaxLot(rec?.maxLot),
      minLot: Number(st.minLot || 0.01),
      orderComment: String(st.orderComment || ''),
      maxLot: Number(st.maxLot || 0.01),
      note: rec?.sharedAccount ? SHARED_NOTE : !res?.ok ? String(res?.error || 'ติดต่อ MT5 ไม่ได้')
        : rec?.copyMode && !copier.status().ok ? 'รอสัญญาณกลาง: เครื่อง Server ยังอ่านบัญชี Admin ไม่ได้' : '',
      ...buildDashboard(st),
      ...(res?.ok ? {
        balance: res.balance,
        equity: res.equity,
        currency: res.currency,
        positions: (res.positions || []).slice(0, 200).map((p) => ({
          ticket: p.ticket, market: p.symbol, side: p.side, lot: p.volume, profit: p.profit, stopLoss: p.sl, takeProfit: p.tp, entry: p.priceOpen
        }))
      } : {})
    };
  }

  /**
   * ยกเลิกไม้ที่บอทวางรอไว้ (เช่น ไม้สวนตรงโซน SL) เมื่อบอทไม่ได้ทำงานแล้ว ไม่เช่นนั้นโบรกเกอร์จะเปิดไม้เองโดยไม่มีใครดูแล
   * ไม่แตะไม้ที่เปิดอยู่ และไม่แตะคำสั่งที่ User ตั้งเอง (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
   */
  async function cancelBotPending(id, snap = null) {
    if (cfg.sessions[id]?.sharedAccount) return;
    const auth = await getMt5Auth(profileIdForSession(id));
    const res = snap || await bridge.snapshot(auth);
    if (!res?.ok) throw new Error(res?.error || 'ติดต่อ MT5 ไม่ได้');
    let failed = 0;
    for (const o of (res.pendingOrders || []).filter((x) => x.magic === BOT_MAGIC)) {
      const out = await bridge.cancel(o.ticket, auth);
      if (!out?.ok) failed += 1;
    }
    if (failed) throw new Error(`ยกเลิกไม้ที่วางรอไม่สำเร็จ ${failed} รายการ`);
  }

  /** หยุดบอทและรอให้รอบสแกนที่ค้างอยู่จบก่อน ไม่ให้มันวางไม้ใหม่ตามหลังการยกเลิก */
  async function stopEngine(id) {
    const eng = engineFor(id);
    eng.pushActivity?.('HUB_BOT_STOP', 'SYSTEM', 'หยุดบอทตามคำสั่ง/เงื่อนไขของ Hub (ปิดทั้งหมด, ออกจาก Server, หมดอายุ หรือสั่งหยุด)');
    eng.stopLoop();
    for (let i = 0; eng.scanning && i < 50; i += 1) await new Promise((r) => setTimeout(r, 200));
  }

  /**
   * บอทของบัญชี Admin (ต้นทางสัญญาณ) ต้องรันตลอด ห้ามหยุดเด็ดขาด (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
   * เหตุการณ์จริง: 21 ธ.ค. 14:19 บอท Admin หยุดเงียบๆ หลังอัปเดตโปรแกรม ไม้ค้างกำไรลอย ~335 USD ไม่มีใครเลื่อน SL/ปิด และผู้ใช้ที่คัดลอกไม่ได้สัญญาณ
   * เกี่ยวข้องกับตาราง agent_hub_sessions (status, snapshot_json) และ agent_trade_orders (ไม้ที่บอทเปิด/ปิด)
   * Watchdog: บอทไม่วิ่ง หรือ Loop ตาย (ไม่มีรอบสแกนถัดไปค้างเกิน 90 วิ) ให้เริ่มใหม่เองและจดเหตุผลลงกิจกรรม
   */
  const WATCHDOG_DEAD_MS = 90_000;
  function guardMasterBot(id) {
    const s = slot(id);
    const rec = cfg.sessions[id];
    if (!rec?.ready || rec.sharedAccount || id !== masterId() || s.watchdogBusy) return;
    const eng = s.engine;
    if (!eng?.initialized) return;
    const dead = Boolean(eng.loopActive) && !eng.timer && !eng.scanning;
    s.deadSince = dead ? (s.deadSince || now()) : 0;
    const stopped = !eng.loopActive;
    if (!stopped && !(dead && now() - s.deadSince >= WATCHDOG_DEAD_MS)) return;
    s.watchdogBusy = true;
    enqueue(id, async () => {
      try {
        if (id !== masterId() || !cfg.sessions[id]?.ready) return;
        if (eng.isOrderManagerCategory?.()) await eng.setTradingCategory('AUTO');
        const reason = stopped ? 'บอท Admin หยุดวิ่ง' : 'Loop ของบอท Admin ค้างไม่มีรอบสแกนถัดไป';
        if (!stopped) eng.stopLoop({ preserveAutoEnabled: true });
        eng.startLoop();
        s.deadSince = 0;
        eng.pushActivity('HUB_MASTER_WATCHDOG', 'SYSTEM', `${reason}: Watchdog เริ่มบอท Admin ใหม่อัตโนมัติ`);
        logError('hubTrader:masterWatchdog', new Error(reason), { sessionId: id });
      } catch (err) {
        logError('hubTrader:masterWatchdog', err, { sessionId: id });
      } finally {
        s.watchdogBusy = false;
      }
    });
  }

  function report(id, status, error = '') {
    const s = slot(id);
    let msg = String(error || '');
    // เหตุผลที่ออกจาก Server ไม่ได้ต้องค้างให้ User อ่านทัน ไม่ให้รายงาน READY รอบถัดไปลบทิ้ง
    if (status === 'LEAVE_BLOCKED') s.notice = { text: msg, until: now() + 60_000 };
    else if (status === 'READY' && !msg && s.notice && now() < s.notice.until) msg = s.notice.text;
    s.report = { status, error: msg };
  }

  /**
   * เข้า Server ไม่สำเร็จ: คืนที่ว่างทันทีไม่ว่าจะลบโฟลเดอร์ได้ไหม และลบรหัส MT5 ก่อนเป็นอย่างแรก
   * โฟลเดอร์ที่ยังถูกล็อกเข้าคิว cleanup ให้ tick() ลองลบใหม่ (17 ธ.ค. 2026 แก้ที่ว่างค้าง 0)
   */
  async function discardFailedSession(id) {
    const dir = path.join(profilesRoot, profileIdForSession(id));
    await fsp.rm(path.join(dir, 'mt5-vault.json'), { force: true }).catch(() => {});
    await saveFailureLog(id).catch((err) => logError('hubTrader:failureLog', err, { sessionId: id }));
    try {
      await wipeProfile(id);
    } catch (err) {
      logError('hubTrader:wipe', err, { sessionId: id });
      delete cfg.sessions[id];
      if (!cfg.cleanup.includes(id)) cfg.cleanup.push(id);
      await save();
    }
  }

  /** เก็บท้าย Log ของ MT5 ตัวที่เปิดไม่ขึ้นไว้ดูสาเหตุ ก่อนโฟลเดอร์ถูกลบ → ~/.telmenty/hub-trading/failures/ */
  async function saveFailureLog(id) {
    const logDir = path.join(profilesRoot, profileIdForSession(id), 'mt5', 'logs');
    const names = (await fsp.readdir(logDir).catch(() => [])).filter((n) => /^\d{8}\.log$/.test(n)).sort();
    if (!names.length) return;
    const text = (await fsp.readFile(path.join(logDir, names.at(-1)))).toString('utf16le');
    const outDir = path.join(hubDir, 'failures');
    await fsp.mkdir(outDir, { recursive: true });
    await fsp.writeFile(path.join(outDir, `${new Date(now()).toISOString().replace(/[:.]/g, '-')}_${id.slice(0, 8)}.log`), text.split('\n').slice(-300).join('\n'), 'utf8');
  }

  async function retryCleanup() {
    for (const id of [...cfg.cleanup]) {
      try {
        const pid = profileIdForSession(id);
        stopDaemon(pid);
        await killProfileMt5(pid);
        await fsp.rm(path.join(profilesRoot, pid), { recursive: true, force: true });
        cfg.cleanup = cfg.cleanup.filter((x) => x !== id);
        await save();
      } catch { /* ยังถูกล็อกอยู่ รอบหน้าลองใหม่ */ }
    }
  }

  async function wipeProfile(id) {
    const pid = profileIdForSession(id);
    const s = runtime.get(id);
    s?.engine?.stopLoop();
    if (s) s.engine = null;
    stopDaemon(pid);
    await killProfileMt5(pid);
    await fsp.rm(path.join(profilesRoot, pid), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    delete cfg.sessions[id];
    await save();
  }

  async function startSession(remote) {
    const id = remote.id;
    let created = false;
    try {
      const cred = decryptCredential(ensureKeys().privateKey, remote.credEnc, remote.userId);
      const pid = profileIdForSession(id);
      if (await isAdminAccount(cred.login)) throw new Error(SHARED_NOTE);
      cfg.sessions[id] = {
        userId: remote.userId, username: remote.username, broker: remote.broker, login: cred.login, ready: false, createdAt: now(),
        isAdmin: remote.isAdmin === true,
        allowReal: remote.allowReal === true, maxLot: normalizeMaxLot(remote.maxLot), expiresAt: Math.max(0, Number(remote.expiresAt) || 0)
      };
      created = true;
      await save();
      const prov = await provisionMt5(pid, remote.broker);
      if (!prov.ok) throw new Error(prov.error || 'เตรียม MT5 ไม่สำเร็จ');
      const vaultFile = path.join(profilesRoot, pid, 'mt5-vault.json');
      await fsp.mkdir(path.dirname(vaultFile), { recursive: true });
      await fsp.writeFile(vaultFile, JSON.stringify({
        path: prov.path,
        login: cred.login,
        server: cred.server,
        autoLaunch: true,
        hubAllowReal: cfg.sessions[id].allowReal,
        hubMaxLot: cfg.sessions[id].maxLot,
        encryptedPassword: safeStorage.encryptString(cred.password).toString('base64')
      }), 'utf8');
      const eng = engineFor(id);
      // Engine ใหม่มีค่าเริ่มต้นเป็นเปิด Auto: User ที่เพิ่งเข้า Server ต้องกด "เริ่มบอท" เองก่อนจึงจะเทรด (17 ธ.ค. 2026 ผู้ใช้สั่ง)
      if (eng.ledger) eng.ledger.autoEnabled = false;
      await eng.ensureInitialized();
      eng.stopLoop();
      await eng.setStrategyConfig({ minLot: 0.01, maxLot: 0.01, lotSize: 0.01 });
      // ค่า Lot และคู่เงินที่ User คนนี้เคยบันทึกไว้บนเว็บ (agent_hub_access.pref_json) ไม่เกินเพดานที่ Admin ตั้ง (17 ธ.ค. 2026 ผู้ใช้สั่ง)
      const prefs = remote.prefs && typeof remote.prefs === 'object' ? remote.prefs : null;
      if (prefs) {
        const cap = cfg.sessions[id].maxLot;
        const minLot = Math.min(cap, normalizeMaxLot(prefs.minLot));
        await eng.setStrategyConfig({ minLot, maxLot: Math.min(cap, normalizeMaxLot(prefs.maxLot)), lotSize: minLot, ...(typeof prefs.orderComment === 'string' ? { orderComment: prefs.orderComment } : {}) });
        if (Array.isArray(prefs.markets) && prefs.markets.length) await eng.setEnabledMarkets(prefs.markets.map(String));
      }
      await applyOptions(eng, id);
      await eng.setExecutionMode('MT5_LOCAL');
      let health = eng.getState().mt5Status;
      // เปิดครั้งแรกบนเครื่อง Server อาจใช้หลายนาที (MT5 compile ไฟล์ตัวเอง) รอได้ถึง 6 นาที ส่วนรหัสผิดซ้ำ 3 ครั้งให้จบเลย
      const deadline = now() + 6 * 60_000;
      let authFails = 0;
      for (let i = 0; !health?.ok && i < 40 && now() < deadline && isEnabled(); i += 1) {
        const code = health?.code || '';
        if (/^HUB_(DEMO_ONLY|WRONG_ACCOUNT)$/.test(code)) break;
        authFails = code === 'HUB_AUTH_FAILED' ? authFails + 1 : 0;
        if (authFails >= 3) break;
        if (i > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
        health = await eng.refreshMt5Health();
      }
      if (!health?.ok) throw new Error(health?.error || 'เชื่อมต่อ MT5 ไม่สำเร็จ');
      if (!isEnabled()) return;
      cfg.sessions[id].ready = true;
      await save();
      // User กดปุ่ม "เชื่อมต่อและเริ่มเทรด" บนเว็บ: เชื่อมได้แล้วเริ่มบอทต่อให้เลย (17 ธ.ค. 2026 ผู้ใช้สั่ง)
      if (copyOn() && id !== masterId()) Object.assign(cfg.sessions[id], { copyMode: true, following: remote.autoStart === true, since: now(), copies: {} });
      else if (remote.autoStart === true && !isExpired(cfg.sessions[id])) eng.startLoop();
      await refreshSnapshot(id);
      report(id, 'READY');
    } catch (err) {
      logError('hubTrader:startSession', err, { sessionId: id });
      if (created) await discardFailedSession(id);
      report(id, 'FAILED', err?.message || String(err));
    } finally {
      slot(id).busy = false;
    }
  }

  /**
   * force = เวลาใช้งานหมด หรือ Admin เตะออก: หยุดบอทและถอด MT5 ออกทันที ไม่ปิดไม้ (SL/TP ยังอยู่กับโบรกเกอร์)
   * ไม่ force = User กดออกเอง ต้องปิดไม้ให้หมดก่อน (17 ธ.ค. 2026 ผู้ใช้สั่ง)
   */
  async function leaveSession(id, force = false) {
    const rec = cfg.sessions[id];
    try {
      if (!rec) return report(id, 'CLOSED');
      if (force) {
        if (rec.ready) {
          await stopEngine(id);
          await cancelBotPending(id).catch((err) => logError('hubTrader:cancelPending', err, { sessionId: id }));
          await recordClosedTrades(id);
        }
        await discardFailedSession(id);
        return report(id, 'CLOSED');
      }
      if (rec.ready) {
        await stopEngine(id);
        await cancelBotPending(id).catch(() => {});
        const res = await liveSnapshot(id);
        if (!res?.ok) return report(id, 'LEAVE_BLOCKED', `ยังออกไม่ได้ เพราะตรวจไม้ค้างกับ MT5 ไม่ได้: ${res?.error || ''}`);
        const open = (res.positions || []).length + (res.pendingOrders || []).length;
        if (open > 0) return report(id, 'LEAVE_BLOCKED', `ยังมีไม้/คำสั่งค้าง ${open} รายการ กรุณาปิดให้หมดก่อนออกจาก Server`);
        await recordClosedTrades(id);
      }
      await wipeProfile(id);
      report(id, 'CLOSED');
    } catch (err) {
      logError('hubTrader:leave', err, { sessionId: id });
      report(id, 'LEAVE_BLOCKED', err?.message || String(err));
    } finally {
      slot(id).busy = false;
    }
  }

  async function closeEverything(id) {
    if (cfg.sessions[id]?.sharedAccount) throw new Error(SHARED_NOTE);
    // รอรอบสแกนที่ค้างจบก่อน ไม่เช่นนั้นบอทอาจเปิดไม้ใหม่ตามหลังการปิดทุกไม้ (17 ธ.ค. 2026 แก้จากรีวิว)
    await stopEngine(id);
    const auth = await getMt5Auth(profileIdForSession(id));
    const before = await bridge.snapshot(auth);
    if (!before?.ok) throw new Error(before?.error || 'ติดต่อ MT5 ไม่ได้');
    for (const o of before.pendingOrders || []) await bridge.cancel(o.ticket, auth);
    for (const p of before.positions || []) await bridge.close(p.ticket, auth);
    const after = await bridge.snapshot(auth);
    if (!after?.ok) throw new Error('ส่งคำสั่งปิดแล้ว แต่ตรวจผลกับ MT5 ไม่ได้');
    const left = (after.positions || []).length + (after.pendingOrders || []).length;
    if (left > 0) throw new Error(`ปิดไม่ครบ ยังเหลือ ${left} รายการ`);
  }

  /** ปิดไม้เดียวตาม ticket ที่ User กดบนเว็บ ไม้ที่ปิดไปแล้ว (เช่น ชน SL ก่อน) ถือว่าสำเร็จ */
  async function closeOne(id, ticket) {
    if (cfg.sessions[id]?.sharedAccount) throw new Error(SHARED_NOTE);
    const auth = await getMt5Auth(profileIdForSession(id));
    const has = (snap) => (snap.positions || []).some((p) => Number(p.ticket) === ticket);
    const before = await bridge.snapshot(auth);
    if (!before?.ok) throw new Error(before?.error || 'ติดต่อ MT5 ไม่ได้');
    if (!has(before)) return;
    const res = await bridge.close(ticket, auth);
    if (!res?.ok) throw new Error(res?.error || 'ปิดไม้ไม่สำเร็จ');
  }

  async function runCommand(cmd) {
    const id = cmd.sessionId;
    if (!isEnabled() || !cfg.sessions[id]?.ready) throw new Error('Session ยังไม่พร้อมบน Server นี้');
    if (Number(cmd.expiresAt) <= now()) throw new Error('คำสั่งหมดอายุก่อนถึงคิว');
    if (cmd.type === 'START_BOT' && isExpired(cfg.sessions[id])) throw new Error('หมดอายุการใช้งาน กรุณาติดต่อแอดมิน');
    if (await isAdminAccount(cfg.sessions[id].login)) {
      await markSharedAccounts();
      throw new Error(SHARED_NOTE);
    }
    const eng = engineFor(id);
    await eng.ensureInitialized();
    const p = cmd.payload || {};
    switch (cmd.type) {
      case 'START_BOT': {
        const health = await eng.refreshMt5Health();
        if (!health?.ok) throw new Error(health?.error || 'ติดต่อ MT5 ไม่ได้');
        const rec = cfg.sessions[id];
        if (rec.copyMode) Object.assign(rec, { following: true, since: now() });
        else eng.startLoop();
        await save();
        return;
      }
      case 'STOP_BOT':
        // บอท Admin เป็นต้นทางสัญญาณของทุกคน ห้ามหยุด (21 ธ.ค. 2026 ผู้ใช้สั่ง)
        if (id === masterId()) throw new Error('บอท Admin เป็นต้นทางสัญญาณ ต้องรันตลอด ไม่สามารถหยุดได้');
        // ต้องลงดิสก์ทันที ไม่เช่นนั้นรีสตาร์ทแล้วบอทกลับมาคัดลอกไม้เอง (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ)
        cfg.sessions[id].following = false;
        await save();
        await stopEngine(id);
        try {
          await cancelBotPending(id);
        } catch (err) {
          throw new Error(`หยุดบอทแล้ว แต่${err?.message || err} กรุณาตรวจใน MT5`);
        }
        return;
      case 'SET_CONFIG': {
        const cap = normalizeMaxLot(cfg.sessions[id].maxLot);
        const minLot = Math.min(cap, Number(p.minLot));
        await eng.setEnabledMarkets(Array.isArray(p.markets) ? p.markets : []);
        await eng.setStrategyConfig({ minLot, maxLot: Math.min(cap, Number(p.maxLot)), lotSize: minLot, ...(typeof p.orderComment === 'string' ? { orderComment: p.orderComment } : {}) });
        return;
      }
      case 'SET_SL': {
        const auth = await getMt5Auth(profileIdForSession(id));
        const res = await bridge.setSl(Number(p.ticket), Number(p.price), auth);
        if (!res?.ok) throw new Error(res?.error || 'ตั้ง SL ไม่สำเร็จ');
        return;
      }
      case 'CLOSE_ONE':
        await closeOne(id, Number(p.ticket));
        return;
      case 'CLOSE_ALL':
        cfg.sessions[id].following = false;
        await save();
        await closeEverything(id);
        return;
      default:
        throw new Error(`Unknown command: ${cmd.type}`);
    }
  }

  /** Admin เปลี่ยนสิทธิ์บัญชีจริงหรือ Lot สูงสุด: เขียนลง vault ซึ่ง bridge อ่านทุกคำสั่ง */
  async function applyPolicy(id, allowReal, maxLot) {
    const rec = cfg.sessions[id];
    if (!rec) return;
    const vaultFile = path.join(profilesRoot, profileIdForSession(id), 'mt5-vault.json');
    const vault = JSON.parse(await fsp.readFile(vaultFile, 'utf8'));
    await fsp.writeFile(vaultFile, JSON.stringify({ ...vault, hubAllowReal: allowReal, hubMaxLot: maxLot }), 'utf8');
    const eng = engineFor(id);
    await eng.ensureInitialized();
    const st = eng.getState();
    if (st.minLot > maxLot || st.maxLot > maxLot) {
      const minLot = Math.min(maxLot, Number(st.minLot) || 0.01);
      await eng.setStrategyConfig({ minLot, maxLot: Math.min(maxLot, Number(st.maxLot) || 0.01), lotSize: minLot });
    }
    rec.allowReal = allowReal;
    rec.maxLot = maxLot;
    await save();
  }

  /** ปรับ Engine ของ User ให้ตรงกับค่ากลางของ Admin เฉพาะตัวที่ต่าง (19 ธ.ค. 2026 ผู้ใช้สั่ง) */
  async function applyOptions(eng, id) {
    if (!eng.initialized) return;
    const st = eng.getState();
    // ระหว่างรอไม้ของบอทเดิมปิดให้หมดก่อนเข้าโหมดสัญญาณกลาง: ห้ามเปิดไม้ใหม่ทุกคู่
    const blocked = cfg.sessions[id]?.draining ? ALL_MARKETS : hubBlocked;
    if (blocked && [...blocked].sort().join() !== [...(st.blockedMarkets || [])].sort().join()) await eng.setBlockedMarkets(blocked);
    if (!hubOptions) return;
    const changed = HUB_OPTIONS.filter((key) => typeof hubOptions[key] === 'boolean' && (st[`${key}Enabled`] ?? HUB_DEFAULT_ON.has(key)) !== hubOptions[key]);
    if (changed.length) await eng.setStrategyConfig(Object.fromEntries(changed.map((key) => [key, hubOptions[key]])));
  }

  function applyRemote(data) {
    if (data.options && typeof data.options === 'object') {
      hubOptions = data.options;
      if (typeof data.signalSource === 'string') signalSourceUserId = data.signalSource;
      remoteSignal = data.signal && data.signal.login && Array.isArray(data.signal.positions)
        ? { login: String(data.signal.login), positions: data.signal.positions, baseAt: now() - Math.max(0, Number(data.signal.ageMs) || 0) }
        : null;
      if (cfg.webSignal !== copyOn()) { cfg.webSignal = copyOn(); save(); }
    }
    for (const remote of data.sessions || []) {
      const rec = cfg.sessions[remote.id];
      if (rec && typeof remote.isAdmin === 'boolean' && rec.isAdmin !== remote.isAdmin) { rec.isAdmin = remote.isAdmin; save(); }
    }
    if (Array.isArray(data.blockedMarkets)) hubBlocked = data.blockedMarkets.map(String);
    for (const remote of data.sessions || []) {
      let id;
      try { profileIdForSession(remote.id); id = remote.id; } catch { continue; }
      const s = slot(id);
      if (s.busy || s.report) continue;
      const rec = cfg.sessions[id];
      const expiresAt = Math.max(0, Number(remote.expiresAt) || 0);
      if (rec && (rec.expiresAt || 0) !== expiresAt) {
        rec.expiresAt = expiresAt;
        save();
      }
      if (rec?.ready && remote.status === 'READY') {
        const allowReal = remote.allowReal === true;
        const maxLot = normalizeMaxLot(remote.maxLot);
        if (rec.allowReal !== allowReal || rec.maxLot !== maxLot) enqueue(id, () => applyPolicy(id, allowReal, maxLot));
      }
      if (remote.status === 'LEAVING') {
        s.busy = true;
        enqueue(id, () => leaveSession(id, remote.force === true));
      } else if ((remote.status === 'PENDING' || remote.status === 'STARTING') && !rec?.ready) {
        if (!remote.credEnc) { report(id, 'FAILED', 'ไม่มีข้อมูลบัญชีสำหรับเริ่ม Session'); continue; }
        s.busy = true;
        report(id, 'STARTING');
        enqueue(id, () => startSession(remote));
      } else if ((remote.status === 'PENDING' || remote.status === 'STARTING') && rec?.ready) {
        report(id, 'READY');
      } else if (remote.status === 'READY') {
        if (!rec?.ready) { report(id, 'FAILED', 'ข้อมูล Session บนเครื่อง Server หายไป กรุณาเข้าใหม่'); continue; }
        if (isExpired(rec)) continue;
        // โปรแกรมเพิ่งเปิดใหม่: สร้าง Engine กลับมา บอทจะทำต่อเองถ้า User เปิดค้างไว้
        const eng = engineFor(id);
        if (!eng.initialized) eng.ensureInitialized().catch((err) => logError('hubTrader:resume', err, { sessionId: id }));
        guardMasterBot(id);
        applyOptions(eng, id).catch((err) => logError('hubTrader:options', err, { sessionId: id }));
        if (now() - s.snapshotAt >= SNAPSHOT_MS) {
          s.busy = true;
          enqueue(id, async () => {
            try {
              await refreshSnapshot(id);
              // บอทถูกสั่งหยุดแต่ยังมีไม้ของบอทวางรอ (เช่น ยกเลิกรอบก่อนไม่สำเร็จ) เก็บให้หมด
              // ดู autoEnabled ไม่ใช่ isRunning: ตอนเพิ่งรีสตาร์ทหรือพักรอ Token บอทยังไม่วิ่ง แต่ไม้สวนของมันต้องอยู่ (17 ธ.ค. 2026 แก้จากรีวิว)
              if (eng.initialized && eng.ledger?.autoEnabled === false && s.snapshot.connected) {
                await cancelBotPending(id).catch((err) => logError('hubTrader:cancelPending', err, { sessionId: id }));
              }
              report(id, 'READY');
            } finally { s.busy = false; }
          });
        }
      }
    }
    for (const cmd of data.commands || []) {
      enqueue(cmd.sessionId, async () => {
        try {
          await runCommand(cmd);
          pendingResults.push({ id: cmd.id, ok: true });
        } catch (err) {
          pendingResults.push({ id: cmd.id, ok: false, error: err?.message || String(err) });
        }
        if (cfg.sessions[cmd.sessionId]?.ready) {
          await recordClosedTrades(cmd.sessionId);
          await refreshSnapshot(cmd.sessionId);
          report(cmd.sessionId, 'READY');
        }
        syncSoon();
      });
    }
  }

  async function tick() {
    if (ticking) return ticking;
    ticking = (async () => {
      load();
      await markSharedAccounts();
      const accepting = cfg.enabled && isAdmin();
      const peer = getPeerLoad() || { userCount: 0, startingCount: 0 };
      const startingCount = Object.values(cfg.sessions).filter((r) => !r.ready).length + Number(peer.startingCount || 0);
      const userCount = Object.keys(cfg.sessions).length + Number(peer.userCount || 0);
      const capacity = accepting
        ? computeCapacity({ freeBytes: os.freemem(), diskFreeBytes: getDiskFreeBytes(profilesRoot), cpuPct: sampleCpu(), startingCount, maxUsers: cfg.maxUsers, userCount })
        : { left: 0, reason: '' };
      const capacityLeft = capacity.left;
      if (cfg.cleanup.length && now() - cleanupAt >= 30_000) {
        cleanupAt = now();
        retryCleanup();
      }
      for (const [id, s] of runtime) {
        if (s.engine && isExpired(cfg.sessions[id]) && s.engine.getState().isRunning) {
          s.engine.stopLoop();
          enqueue(id, async () => {
            await stopEngine(id);
            await cancelBotPending(id);
          });
        }
      }
      const sending = [];
      for (const [id, s] of runtime) {
        if (s.report) sending.push({ id, rep: s.report });
      }
      // ไม้ค้างส่งของ Session ที่ไม่มีรายงานรอบนี้ (รวมคนที่ออกไปแล้ว): ส่งแบบไม่มีสถานะ เว็บบันทึกไม้อย่างเดียว ไม่แก้สถานะ Session
      const reporting = new Set(sending.map((x) => x.id));
      for (const id of Object.keys(outbox)) if (!reporting.has(id)) sending.push({ id, rep: { status: '', error: '' } });
      const results = pendingResults.slice();
      let res;
      try {
        res = await fetchSync({
          deviceId: await getDeviceId(),
          name: cfg.serverName || os.hostname(),
          publicKey: accepting ? ensureKeys().publicKey : '',
          accepting,
          capacityLeft,
          fullReason: capacity.reason,
          brokers: accepting ? listBrokers() : [],
          appVersion,
          sessions: sending.map(({ id, rep }) => ({ id, status: rep.status, error: rep.error, snapshot: runtime.get(id)?.snapshot || {}, trades: queuedTrades(id) })),
          results,
          signal: relayPayload()
        });
      } catch (err) {
        res = { ok: false, error: err?.message || String(err) };
      }
      lastSync = { at: now(), ok: Boolean(res?.ok), error: res?.ok ? '' : String(res?.error || 'sync failed'), capacityLeft, fullReason: capacity.reason };
      if (res?.ok) {
        // ล้างเฉพาะรายงานที่ส่งถึงแล้ว ของใหม่ที่เกิดระหว่างรอคำตอบต้องอยู่ส่งรอบหน้า
        for (const { id, rep } of sending) {
          const s = runtime.get(id);
          if (s && s.report === rep) {
            s.report = null;
            if (rep.status === 'CLOSED' || rep.status === 'FAILED') runtime.delete(id);
          }
        }
        pendingResults.splice(0, results.length);
        // ลบเฉพาะไม้ที่เว็บยืนยันว่าบันทึกแล้ว (tradeAck) ที่เหลือส่งใหม่รอบหน้า
        const acked = new Set(Array.isArray(res.tradeAck) ? res.tradeAck : []);
        pruneOutbox(acked);
        if (cfg.enabled && accepting) applyRemote(res);
      }
      onChanged();
    })().finally(() => { ticking = null; });
    return ticking;
  }

  function schedule(delayMs = SYNC_MS) {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!cfg.enabled) return;
    timer = setTimeout(async () => {
      await tick();
      schedule();
    }, delayMs);
    timer.unref?.();
  }

  /** ทำคำสั่งจากเว็บเสร็จแล้ว ส่งผลขึ้นไปเลยไม่รอครบ 3 วินาที ผู้ใช้ที่กดอยู่จะเห็นผลเร็วขึ้น */
  function syncSoon() {
    if (timer) schedule(300);
  }

  let copyTimer = null;
  function start() {
    load();
    schedule();
    // สัญญาณกลางต้องเร็วกว่ารอบ Sync: ตรวจทุก 1 วินาที
    if (!copyTimer) {
      copyTimer = setInterval(() => { copyTick().catch((err) => logError('hubTrader:copy', err)); }, 1000);
      copyTimer.unref?.();
    }
  }

  async function setMaxUsers(value) {
    load();
    if (!isAdmin()) return { ok: false, error: 'ตั้งจำนวนคนได้เฉพาะบัญชี Admin' };
    cfg.maxUsers = normalizeMaxUsers(value);
    await save();
    if (cfg.enabled) await tick();
    return { ok: true };
  }

  async function setEnabled(enabled, { serverName } = {}) {
    load();
    if (enabled && !isAdmin()) return { ok: false, error: 'โหมด Hub Trader ใช้ได้เฉพาะบัญชี Admin' };
    if (enabled) {
      try { ensureKeys(); } catch (err) { return { ok: false, error: err?.message || String(err) }; }
    }
    if (typeof serverName === 'string') cfg.serverName = serverName.trim().slice(0, 80);
    cfg.enabled = Boolean(enabled);
    await save();
    if (cfg.enabled) {
      await tick();
      schedule();
      if (!lastSync.ok) return { ok: true, warning: `เปิดโหมดแล้ว แต่ยังติดต่อเว็บไม่ได้: ${lastSync.error}` };
      return { ok: true };
    }
    if (timer) clearTimeout(timer);
    timer = null;
    for (const [id, s] of runtime) {
      // preserveAutoEnabled: เปิดโหมดอีกครั้งแล้วบอทของ User ที่เปิดค้างไว้จะทำต่อ
      const eng = s.engine;
      eng?.stopLoop({ preserveAutoEnabled: true });
      // ปิดโหมดแล้วไม่มีใครดูแลไม้ที่บอทวางรอไว้ จึงยกเลิกก่อน เปิดโหมดใหม่บอทจะวางให้เอง (17 ธ.ค. 2026 แก้จากรีวิว)
      if (cfg.sessions[id]?.ready) {
        await enqueue(id, async () => {
          for (let i = 0; eng?.scanning && i < 50; i += 1) await new Promise((r) => setTimeout(r, 200));
          await cancelBotPending(id);
        });
      }
      s.engine = null;
      stopDaemon(profileIdForSession(id));
    }
    if (ticking) await ticking;
    await tick();
    return { ok: true };
  }

  /** Admin ถอด User ออกจากเครื่องนี้เอง: หยุดบอทและลบ MT5 + รหัสของคนนั้น ไม่ปิดไม้ (SL/TP ยังอยู่กับโบรกเกอร์) */
  async function removeSession(id) {
    load();
    if (!cfg.sessions[id]) return { ok: false, error: 'ไม่พบ Session' };
    await enqueue(id, async () => {
      if (cfg.sessions[id]?.ready) {
        await stopEngine(id);
        await cancelBotPending(id).catch((err) => logError('hubTrader:cancelPending', err, { sessionId: id }));
        await recordClosedTrades(id);
      }
      await wipeProfile(id);
      report(id, 'FAILED', 'Admin ถอดบัญชีนี้ออกจาก Server');
    });
    return cfg.sessions[id] ? { ok: false, error: 'ลบไฟล์ของ Session นี้ไม่สำเร็จ ลองใหม่อีกครั้ง' } : { ok: true };
  }

  function getServerId() {
    const raw = String(cfg.serverId || (typeof getDeviceId === 'function' ? getDeviceId() : '') || os.hostname() || 'hub-main').trim();
    return raw.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 64) || 'hub-main';
  }

  function getState() {
    load();
    return {
      serverId: getServerId(),
      enabled: cfg.enabled,
      serverName: cfg.serverName || os.hostname(),
      maxUsers: cfg.maxUsers,
      isAdmin: isAdmin(),
      lastSync: { ...lastSync },
      sessions: Object.entries(cfg.sessions).map(([id, rec]) => {
        const snap = runtime.get(id)?.snapshot || {};
        return {
          id,
          username: rec.username || rec.userId,
          broker: rec.broker,
          login: rec.login,
          ready: Boolean(rec.ready),
          botRunning: Boolean(snap.botRunning),
          positions: Array.isArray(snap.positions) ? snap.positions.length : 0
        };
      })
    };
  }

  function getLoad() {
    load();
    return {
      userCount: Object.keys(cfg.sessions).length,
      startingCount: Object.values(cfg.sessions).filter((r) => !r.ready).length
    };
  }

  /** หยุด Timer ทั้งหมด (sync + copyTick) และหยุด Engine ตอนปิดโปรแกรม ป้องกัน Process ค้างใน Task Manager (28 ธ.ค. 2026 รอบที่ 3) [RULE-17] */
  function stop() {
    if (timer) clearTimeout(timer);
    timer = null;
    if (copyTimer) clearInterval(copyTimer);
    copyTimer = null;
    for (const s of runtime.values()) {
      try { s.engine?.stopLoop({ preserveAutoEnabled: true }); } catch { /* ignore */ }
    }
  }

  return { start, stop, tick, copyTick, masterIntent, desktopPaused, isEnabled, setEnabled, setMaxUsers, removeSession, getState, getLoad, _idle: () => Promise.all([...runtime.values()].map((s) => s.chain)) };
}

module.exports = { createHubTrader, buildDashboard, computeCapacity, createCpuSampler, getDiskFreeBytes, decryptCredential, profileIdForSession };
