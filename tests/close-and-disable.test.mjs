// ทดสอบ: ปุ่มปิด Order ในโปรแกรม และการปิดคู่เงินต้องหยุดเทรดคู่นั้นจริง (17 ธ.ค. 2026 ผู้ใช้สั่ง)
// ใช้ bridge ปลอมทั้งหมด ไม่แตะ MT5 ในเครื่อง
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const bridge = require('../electron/mt5Bridge.cjs');
let calls, closeResult, pending;
bridge.closeMt5Position = async (ticket) => { calls.closed.push(ticket); return closeResult; };
bridge.cancelMt5PendingOrder = async (ticket) => { calls.cancelled.push(ticket); return { ok: true }; };
bridge.getMt5Positions = async () => ({ ok: true, positions: [], pendingOrders: pending });
bridge.getMt5ClosedDealInfo = async () => ({ ok: true, closed: true, closePrice: 4010, netProfit: 7.5 });
bridge.sendMt5Order = async (o) => { calls.opened.push(o); return { ok: true, ticket: 999 }; };
bridge.sendMt5PendingOrder = async (o) => { calls.pendingSent.push(o); return { ok: true, ticket: 998 }; };
bridge.modifyMt5PendingOrder = async (t) => { calls.pendingMoved.push(t); return { ok: true }; };
bridge.modifyMt5Position = async () => ({ ok: true });
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');

const BOT = 20261130;
const stop = (ticket, symbol, orderType = 'SELL_STOP', magic = BOT) => ({ ticket, symbol, orderType, magic, priceOpen: 3990, sl: 4000, volume: 0.01 });
let eng;
beforeEach(() => {
  calls = { closed: [], cancelled: [], opened: [], pendingSent: [], pendingMoved: [] };
  closeResult = { ok: true };
  pending = [];
  eng = new AutoTradingEngine({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-close-')), getMt5Auth: async () => ({}) });
  eng.saveLedger = async () => {};
  eng.recordTradeExperience = () => {};
  eng.recordTradeOrderJournal = () => {};
  eng.recordSlippageCase = () => {};
  eng.ledger.executionMode = 'MT5_LOCAL';
  eng.ledger.enabledMarkets = ['XAUUSD', 'BTCUSD'];
  eng.ledger.openPositions = [{
    id: 'p1', marketId: 'XAUUSD', mt5Ticket: 42, executionMode: 'MT5_LOCAL', side: 'BUY',
    entryPrice: 4000, stopLoss: 3990, takeProfit: 0, lot: 0.01, units: 1, openedAt: new Date().toISOString(),
    slReversePending: { ticket: 77, pendingType: 'SELL_STOP' }
  }];
});

test('closing from the app removes the trade only after MT5 closed it, with the real P&L', async () => {
  const res = await eng.manualClosePosition('p1');
  assert.equal(res.ok, true);
  assert.deepEqual(calls.closed, [42]);
  assert.equal(res.closed.pnlUsd, 7.5);
  assert.equal(eng.ledger.openPositions.length, 0);
});

test('when MT5 refuses the close, the trade stays, nothing is recorded and the reason is returned', async () => {
  closeResult = { ok: false, code: 'CLOSE_REJECTED', error: 'Market closed' };
  const res = await eng.manualClosePosition('p1');
  assert.equal(res.ok, false);
  assert.match(res.error, /Market closed/);
  assert.equal(eng.ledger.openPositions.length, 1);
  assert.equal((eng.ledger.closedTrades || []).length, 0);
  assert.deepEqual(calls.cancelled, []);
});

test('a trade MT5 no longer has is cleared from the list', async () => {
  closeResult = { ok: false, code: 'POSITION_NOT_FOUND', error: 'not found' };
  assert.equal((await eng.manualClosePosition('p1')).ok, true);
  assert.equal(eng.ledger.openPositions.length, 0);
});

test('closing a trade cancels its reverse stop order, so it cannot open a new trade later', async () => {
  await eng.manualClosePosition('p1');
  assert.ok(calls.cancelled.includes(77));
});

test('closing waits for a running scan, and no new scan starts until it is done', async () => {
  eng.scanning = true;
  let closedDuringScan = null;
  setTimeout(() => { closedDuringScan = calls.closed.length; eng.scanning = false; }, 400);
  const p = eng.manualClosePosition('p1');
  assert.equal(eng.manualCloseBusy, 1);
  assert.equal((await p).ok, true);
  assert.equal(closedDuringScan, 0);
  assert.equal(eng.manualCloseBusy, 0);
});

test('a scan does nothing while a manual close is in progress', async () => {
  eng.loopActive = true;
  eng.ledger.autoEnabled = true;
  eng.isAuthorizedFn = () => true;
  eng.isOrderManagerCategory = () => false;
  eng.manualCloseBusy = 1;
  await eng.scanAndTradeOnce();
  assert.equal(eng.scanning, false);
});

test('turning a pair off cancels the bot stop orders of that pair only', async () => {
  pending = [stop(1, 'XAUUSDm'), stop(2, 'XAUUSD', 'BUY_STOP'), stop(3, 'BTCUSD'), stop(4, 'XAUUSD', 'SELL_STOP', 0), stop(5, 'XAUUSD', 'SELL_LIMIT')];
  await eng.setEnabledMarkets(['BTCUSD']);
  assert.deepEqual(calls.cancelled, [1, 2]);
});

test('turning a pair on cancels nothing', async () => {
  pending = [stop(3, 'BTCUSD')];
  await eng.setEnabledMarkets(['XAUUSD', 'BTCUSD', 'EURUSD']);
  assert.deepEqual(calls.cancelled, []);
});

test('a pair that is off gets no new or moved reverse stop order while its last trade is looked after', async () => {
  eng.loadOrderManagerSlSettings = async () => ({ trailDistance: 5, minLockProfit: 1, breakEvenPips: 10, pipSize: 0.1 });
  eng.getOrRefreshHtfCandles = () => ({});
  eng.refreshEconomicCalendarIfNeeded = () => {};
  eng.requestAiDisplay = () => {};
  eng.ledger.enabledMarkets = ['BTCUSD'];
  const candles = Array.from({ length: 80 }, (_, i) => ({ time: i, open: 4000, high: 4000.5, low: 3999.5, close: 4000, volume: 1 }));
  await eng.runM1EngulfBounceCycle({
    marketId: 'XAUUSD', spec: { decimals: 2, pipSize: 0.1 }, candles, livePrice: 4000,
    brokerCap: { bid: 4000, ask: 4000.2, spread: 0.2 }, mt5Auth: {},
    liveMt5Positions: [{ ticket: 42, profit: 0, sl: 3990 }], liveMt5PendingOrders: [],
    mt5PositionsSynced: true, isMarketEnabled: false
  });
  assert.deepEqual(calls.pendingSent, []);
  assert.deepEqual(calls.pendingMoved, []);
  assert.deepEqual(calls.opened, []);
  assert.equal(eng.ledger.openPositions[0].slReversePending, null);
});

test('python bridge: pending orders carry their type and magic, and closing tries other filling modes', (t) => {
  const py = bridge.resolvePythonExecutable();
  if (!py) return t.skip('no python');
  const script = `
import json, sys, types
sys.path.insert(0, sys.argv[1])
import mt5Bridge as b
o = types.SimpleNamespace(ticket=5, symbol='XAUUSD', type=5, volume_current=0.01, price_open=1.0, sl=0.0, tp=0.0, magic=20261130)
tried = []
def send(req):
    tried.append(req['type_filling'])
    ok = req['type_filling'] == 0
    return types.SimpleNamespace(retcode=10009 if ok else 10030, price=2.0, comment='' if ok else 'Unsupported filling mode')
mt5 = types.SimpleNamespace(
    ORDER_FILLING_FOK=0, ORDER_FILLING_IOC=1, ORDER_FILLING_RETURN=2,
    ORDER_TYPE_SELL=1, ORDER_TYPE_BUY=0, TRADE_ACTION_DEAL=1, ORDER_TIME_GTC=0, TRADE_RETCODE_DONE=10009,
    symbol_info=lambda s: types.SimpleNamespace(filling_mode=2), order_send=send)
pos = types.SimpleNamespace(symbol='XAUUSD', type=0, volume=0.01)
res = b._send_close_order(mt5, pos, 42, 2.0)
print(json.dumps([b._pending_order_row(o), tried, res.retcode]))
`;
  const out = execFileSync(py.cmd, [...py.prefixArgs, '-B', '-c', script, path.resolve('electron')], { encoding: 'utf8' });
  const [row, tried, retcode] = JSON.parse(out.trim());
  assert.equal(row.orderType, 'SELL_STOP');
  assert.equal(row.magic, BOT);
  assert.deepEqual(tried, [1, 2, 0]);
  assert.equal(retcode, 10009);
});
