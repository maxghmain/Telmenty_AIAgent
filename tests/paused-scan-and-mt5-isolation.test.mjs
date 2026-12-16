/**
 * Behavior test v2.222.0 (16 ธ.ค. 2026 ผู้ใช้สั่ง): PAUSED อ่านอย่างเดียว, Scan ไม่ซ้อน, Timeout ไม่รวมเวลารอคิว, แยก MT5 ตามโปรไฟล์
 * รันโค้ดจริงโดย Mock MT5 Bridge ทั้งหมด — ไม่แตะ terminal64.exe หรือบัญชีจริง
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bridge = require('../electron/mt5Bridge.cjs');

const calls = [];
const MUTATING = [
  'sendMt5Order', 'sendMt5PendingOrder', 'cancelMt5PendingOrder', 'modifyMt5PendingOrder',
  'closeMt5Position', 'modifyMt5Position', 'launchMt5Minimized', 'checkMt5Status'
];
for (const name of MUTATING) {
  bridge[name] = async (...args) => { calls.push({ name, args }); return { ok: true }; };
}
let snapshotImpl = async () => ({ ok: false });
bridge.getMt5MarketSnapshot = async (...args) => {
  calls.push({ name: 'getMt5MarketSnapshot', args });
  return snapshotImpl(...args);
};
bridge.getMt5Candles = async (...args) => {
  calls.push({ name: 'getMt5Candles', args });
  return { ok: true, candles: [] };
};
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');

const auth = { profileId: 'prof_test', login: '123', password: 'x', path: 'C:\\fake\\terminal64.exe' };
const candles = Array.from({ length: 120 }, (_, i) => ({
  openTime: 1_800_000_000_000 + i * 60_000, open: 2000, high: 2001, low: 1999, close: 2000.5, volume: 1
}));
const okSnapshot = async () => ({
  ok: true, balance: 1000, equity: 1010, currency: 'USD', isCent: false, positions: [], pendingOrders: [],
  markets: { XAUUSD: { candles, livePrice: 2000.5 } }
});

function makeEngine(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-2222-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const eng = new AutoTradingEngine({ dataDir: dir, isAuthorizedFn: () => true, getMt5Auth: async () => auth });
  eng.initialized = true;
  eng.saveLedger = async () => {};
  eng.ledger.executionMode = 'MT5_LOCAL';
  eng.ledger.enabledMarkets = ['XAUUSD'];
  eng.ledger.autoEnabled = false;
  eng.refreshEconomicCalendarIfNeeded = () => {};
  eng.newsCache = new Proxy({}, { get: () => ({ at: Date.now(), headlines: [] }) });
  calls.length = 0;
  snapshotImpl = okSnapshot;
  return eng;
}

test('PAUSED: Scan อัปเดตกราฟ/ยอดเงิน แต่ไม่มีคำสั่งเทรดและไม่แก้ไม้ใน ledger', async (t) => {
  const eng = makeEngine(t);
  const held = { id: 'p1', marketId: 'XAUUSD', side: 'BUY', lot: 0.01, entryPrice: 1990, stopLoss: 1980, mt5Ticket: 555, executionMode: 'MT5_LOCAL' };
  eng.ledger.openPositions = [structuredClone(held)];
  const st = await eng.scanAndTradeOnce();

  assert.deepEqual(calls.filter((c) => MUTATING.includes(c.name)), []);
  const snap = calls.find((c) => c.name === 'getMt5MarketSnapshot');
  assert.equal(snap.args[3].allowLaunch, false);
  assert.equal(snap.args[3].readOnly, true);
  assert.equal(st.latestAnalyses.XAUUSD.recentCandles.length, 120);
  assert.equal(st.balanceUsd, 1000);
  assert.equal(st.openPositions.length, 0, 'UI แสดงตามจริง: ไม้ปิดบน MT5 แล้ว');
  assert.deepEqual(eng.ledger.openPositions, [held], 'ledger ต้องคงไว้ให้บันทึกผลปิดตอนกด Start');
  assert.equal(eng.ledger.autoEnabled, false);
});

test('PAUSED: ไม้ใหม่บน MT5 ขึ้น UI โดยไม่ถูก adopt ลง ledger', async (t) => {
  const eng = makeEngine(t);
  snapshotImpl = async () => ({
    ...(await okSnapshot()),
    positions: [{ ticket: 777, symbol: 'XAUUSDm', side: 'BUY', type: 'BUY', volume: 0.01, priceOpen: 2000, sl: 1990, tp: 0, profit: 3 }]
  });
  const st = await eng.scanAndTradeOnce();
  assert.ok(st.openPositions.some((p) => Number(p.mt5Ticket) === 777));
  assert.deepEqual(eng.ledger.openPositions, []);
});

test('กดหยุดระหว่างที่ Scan กำลังรอ MT5: รอบนั้นต้องไม่เข้าสู่ขั้นตอนเทรด', async (t) => {
  const eng = makeEngine(t);
  let cycles = 0;
  eng.runM1EngulfBounceCycle = async () => { cycles += 1; };
  eng.scheduleNextScan = () => {};
  eng.startLoop();
  snapshotImpl = async () => { eng.stopLoop(); return okSnapshot(); };
  await eng.scanAndTradeOnce();
  assert.equal(cycles, 0);
});

test('RUNNING: ยังเข้าสู่ขั้นตอนเทรดตามปกติ', async (t) => {
  const eng = makeEngine(t);
  let cycles = 0;
  eng.runM1EngulfBounceCycle = async () => { cycles += 1; };
  eng.scheduleNextScan = () => {};
  eng.startLoop();
  await eng.scanAndTradeOnce();
  eng.stopLoop();
  assert.equal(cycles, 1);
});

test('Scan รอบก่อนค้าง 60 วิ: ห้ามเริ่มรอบใหม่ซ้อน', async (t) => {
  const eng = makeEngine(t);
  eng.scheduleNextScan = () => {};
  eng.startLoop();
  eng.scanning = true;
  eng.scanningStartedAt = Date.now() - 60_000;
  await eng.scanAndTradeOnce();
  eng.stopLoop();
  assert.equal(calls.filter((c) => c.name === 'getMt5MarketSnapshot').length, 0);
});

test('HTF: เรียก getMt5Candles(symbol, timeframe, count, auth) ของโปรไฟล์ตัวเอง', (t) => {
  const eng = makeEngine(t);
  eng.getOrRefreshHtfCandles('XAUUSD', candles, true, auth);
  assert.deepEqual(
    calls.filter((c) => c.name === 'getMt5Candles').map((c) => c.args),
    [['XAUUSD', 'H4', 6, auth], ['XAUUSD', 'H1', 8, auth], ['XAUUSD', 'D1', 4, auth]]
  );
});

test('ปิดไม้กำไร: ยกเลิก Stop Order สวนทางด้วย Auth ของโปรไฟล์ตัวเอง', async (t) => {
  const eng = makeEngine(t);
  eng.saveRecoveryLedgerFile = () => {};
  const pos = { id: 'p2', marketId: 'XAUUSD', side: 'BUY', lot: 0.01, entryPrice: 1990, stopLoss: 1995, units: 1, executionMode: 'MT5_LOCAL', slReversePending: { ticket: 999 }, openedAt: new Date().toISOString() };
  eng.ledger.openPositions = [pos];
  eng.closePositionRecord(pos, 2000, 'TEST', { exactPnlUsd: 5 });
  await new Promise((r) => setTimeout(r, 30));
  const cancel = calls.find((c) => c.name === 'cancelMt5PendingOrder');
  assert.deepEqual(cancel?.args, [999, auth]);
});

test('Daemon: เวลารอคิวไม่ถูกนับเป็น timeout ของคำสั่ง', async () => {
  const cp = require('node:child_process');
  const realSpawn = cp.spawn;
  let kills = 0;
  cp.spawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.unref = () => {};
    child.kill = () => { kills += 1; };
    child.stdin = {
      write: (line) => {
        const { delay } = JSON.parse(line);
        setTimeout(() => child.stdout.emit('data', Buffer.from('{"ok":true}\n')), delay);
      }
    };
    return child;
  };
  const modPath = require.resolve('../electron/mt5Bridge.cjs');
  delete require.cache[modPath];
  try {
    const fresh = require(modPath);
    const key = { profileId: 'timeout_test' };
    assert.equal((await fresh.runMt5BridgeCommand({ ...key, delay: 10 }, 2000)).ok, true);
    const [a, b] = await Promise.all([
      fresh.runMt5BridgeCommand({ ...key, delay: 700 }, 2000),
      fresh.runMt5BridgeCommand({ ...key, delay: 700 }, 1100)
    ]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true, 'รอคิว 700ms + ทำ 700ms ต้องไม่โดนตัดที่ 1100ms');
    assert.equal(kills, 0);
  } finally {
    cp.spawn = realSpawn;
  }
});

test('Python: เปิด / kill / กด Algo เฉพาะ terminal64.exe ของโปรไฟล์ตัวเอง', (t) => {
  if (process.platform !== 'win32') return t.skip('Windows only');
  const script = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'mt5_profile_isolation_check.py');
  const res = spawnSync('py', ['-3.12', decodeURIComponent(script)], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  if (res.error?.code === 'ENOENT') return t.skip('ไม่มี Python 3.12');
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
});
