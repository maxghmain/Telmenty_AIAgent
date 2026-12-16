// v2.232.0 (16 ธ.ค. 2026 ผู้ใช้สั่ง): ไม้ที่ MT5 ปิดเอง (SL/TP) ต้องถูกบันทึกผล — รัน scanAndTradeOnce จริงโดย Mock MT5 Bridge ทั้งหมด
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bridge = require('../electron/mt5Bridge.cjs');

for (const name of [
  'sendMt5Order', 'sendMt5PendingOrder', 'cancelMt5PendingOrder', 'modifyMt5PendingOrder',
  'closeMt5Position', 'modifyMt5Position', 'launchMt5Minimized', 'checkMt5Status'
]) bridge[name] = async () => ({ ok: true });

const candles = Array.from({ length: 120 }, (_, i) => ({
  openTime: 1_800_000_000_000 + i * 60_000, open: 2000, high: 2001, low: 1999, close: 2000.5, volume: 1
}));
let livePositions = [];
let dealInfo = null;
const snapshot = async () => ({
  ok: true, balance: 1000, equity: 1000, currency: 'USD', isCent: false, tradeAllowed: true,
  positions: livePositions, pendingOrders: [],
  markets: { XAUUSD: { candles, livePrice: 2000.5 } }
});
bridge.getMt5MarketSnapshot = snapshot;
bridge.getMt5Positions = async () => ({ ok: true, positions: livePositions, pendingOrders: [] });
bridge.getMt5Candles = async () => ({ ok: true, candles });
bridge.getMt5Ticks = async () => ({ ok: false });
bridge.getMt5HistoryPositions = async () => ({ ok: false });
bridge.getMt5ClosedDealInfo = async () => dealInfo;
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');

const held = () => ({
  id: 'p1', marketId: 'XAUUSD', side: 'BUY', lot: 0.01, units: 1, entryPrice: 2000, stopLoss: 1990,
  mt5Ticket: 555, executionMode: 'MT5_LOCAL', planUsed: 'M1_ENGULF_BOUNCE', openedAt: new Date().toISOString()
});

function makeEngine(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-2320-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pushed = [];
  const eng = new AutoTradingEngine({
    dataDir: dir,
    isAuthorizedFn: () => true,
    getMt5Auth: async () => ({ login: '123', password: 'x' }),
    pushCloudTradeOrder: async (order) => { pushed.push(order); return { ok: true }; }
  });
  eng.initialized = true;
  eng.saveLedger = async () => {};
  eng.saveRecoveryLedgerFile = () => {};
  eng.refreshEconomicCalendarIfNeeded = () => {};
  eng.newsCache = new Proxy({}, { get: () => ({ at: Date.now(), headlines: [] }) });
  eng.scheduleNextScan = () => {};
  eng.reconcileMt5HistoryToCloud = async () => ({});
  eng.ledger.executionMode = 'MT5_LOCAL';
  eng.ledger.enabledMarkets = ['XAUUSD'];
  eng.ledger.openPositions = [held()];
  livePositions = [];
  eng.startLoop();
  t.after(() => eng.stopLoop());
  const scan = async () => { eng.scanning = false; await eng.scanAndTradeOnce(); };
  return { eng, pushed, scan };
}

test('stopped out on MT5: the loss is recorded once, with the real P&L', async (t) => {
  const { eng, pushed, scan } = makeEngine(t);
  dealInfo = { ok: true, closed: true, closePrice: 1990, netProfit: -10.4, dealReason: 'SL' };
  await scan();
  assert.equal(eng.ledger.closedTrades.length, 1);
  assert.equal(eng.ledger.closedTrades[0].closeReason, 'MT5_SL_HIT');
  assert.equal(eng.ledger.closedTrades[0].pnlUsd, -10.4);
  assert.equal(eng.ledger.losses, 1);
  assert.equal(eng.sessionRealizedPnlUsd, -10.4, 'the daily loss lock must see this loss');
  assert.equal(pushed.length, 1);
  assert.equal(eng.ledger.openPositions.length, 0);
  await scan();
  assert.equal(eng.ledger.closedTrades.length, 1);
  assert.equal(pushed.length, 1);
});

test('take profit on MT5 is recorded too', async (t) => {
  const { eng, scan } = makeEngine(t);
  dealInfo = { ok: true, closed: true, closePrice: 2006, netProfit: 6, dealReason: 'TP' };
  await scan();
  assert.equal(eng.ledger.closedTrades[0]?.closeReason, 'MT5_TP_HIT');
});

test('missing from the positions list but no closing deal yet: keep it, record nothing', async (t) => {
  const { eng, pushed, scan } = makeEngine(t);
  dealInfo = { ok: true, closed: false, closePrice: 2000, netProfit: 0, dealReason: 'EXPERT' };
  await scan();
  assert.equal(eng.ledger.closedTrades.length, 0);
  assert.equal(pushed.length, 0);
  assert.equal(eng.ledger.openPositions[0]?.mt5Ticket, 555);

  dealInfo = { ok: true, closed: true, closePrice: 1990, netProfit: -10, dealReason: 'SL' };
  await scan();
  assert.equal(eng.ledger.closedTrades[0]?.pnlUsd, -10);
});

test('deal history unavailable for over two minutes: record an estimate instead of losing the trade', async (t) => {
  const { eng, scan } = makeEngine(t);
  dealInfo = { ok: false, code: 'DEAL_NOT_FOUND' };
  await scan();
  assert.equal(eng.ledger.closedTrades.length, 0);
  eng.ledger.openPositions[0].mt5MissingSince = Date.now() - 121_000;
  await scan();
  assert.equal(eng.ledger.closedTrades[0]?.closeReason, 'MT5_CLOSED_SYNC');
});

test('the bridge tells a closing deal apart from the opening deal', () => {
  const py = fs.readFileSync(new URL('../electron/mt5Bridge.py', import.meta.url), 'utf8');
  const block = py.slice(py.indexOf('action == "closed_deal_info"'), py.indexOf('action == "history_positions"'));
  assert.match(block, /is_closed = out_deal is not None/);
  assert.match(block, /"closed": is_closed/);
});
