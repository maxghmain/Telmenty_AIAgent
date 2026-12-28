import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { startMoveFor, isSideways, breakoutLevels, nextReverseLevel, isPeakExit, backstopStops, settleCycle, waitLevels } = require('../electron/breakoutTrail.cjs');
// ครอบ getMt5Candles ก่อนโหลดเครื่องเทรด เพื่อจำลองการดึงแท่ง M15 จาก MT5 ในเทสต์ (22 ธ.ค. 2026)
const bridge = require('../electron/mt5Bridge.cjs');
const realGetCandles = bridge.getMt5Candles;
let fakeCandles = null;
bridge.getMt5Candles = (...args) => (fakeCandles ? fakeCandles(...args) : realGetCandles(...args));
const { AutoTradingEngine, TRADING_MARKETS } = require('../electron/tradingEngine.cjs');

/** แท่ง M1 นิ่งๆ กรอบ 100000-100100 จบที่เวลาปัจจุบัน */
function flatM1(count = 120, endMs = Date.now()) {
  const end = Math.floor(endMs / 60_000) * 60_000;
  return Array.from({ length: count }, (_, i) => ({
    openTime: new Date(end - (count - 1 - i) * 60_000).toISOString(),
    open: 100050, high: 100100, low: 100000, close: 100050
  }));
}

/** แท่ง M1 นิ่ง แต่คุม Bears M1: 'up' = Low แท่งที่ปิดล่าสุดสูงกว่า EMA13 (Bears > 0) / 'down' = ต่ำกว่า (Bears < 0) (22 ธ.ค. 2026) */
function m1WithBears(dir, count = 120) {
  const candles = flatM1(count);
  if (dir === 'up') candles[candles.length - 2].low = 100060;
  return candles;
}

async function makeEngine(t, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'breakout-'));
  const engine = new AutoTradingEngine({ dataDir, ...options });
  t.after(() => { engine.stopLoop(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await engine.ensureInitialized();
  engine.ledger.executionMode = 'PAPER';
  await engine.setStrategyConfig({ autoBrain: false, breakout: true });
  return engine;
}

test('levels sit just outside the previous closed bar, and the reverse level only tightens', () => {
  const bars = Array.from({ length: 16 }, (_, i) => ({ openTime: i * 300_000, high: 110, low: 100 }));
  const levels = breakoutLevels(bars);
  assert.equal(levels.buyAbove, 111);
  assert.equal(levels.sellBelow, 99);
  assert.equal(nextReverseLevel('BUY', 105, levels), 105);
  assert.equal(nextReverseLevel('SELL', 105, levels), 105);
  assert.equal(nextReverseLevel('SELL', 120, levels), 111);
});

test('peak exit needs the start move and a 30% give-back', () => {
  assert.equal(isPeakExit(499, 0), false);
  assert.equal(isPeakExit(1000, 701), false);
  assert.equal(isPeakExit(1000, 700), true);
  assert.equal(startMoveFor('BTCUSD', 147), 500);
  assert.equal(Number(startMoveFor('EURUSD', 0.0002).toFixed(5)), 0.0002);
});

test('a flat market is sideways, a trend is not', () => {
  const m5 = (closes) => closes.map((close) => ({ close }));
  assert.equal(isSideways(m5(Array.from({ length: 13 }, (_, i) => 100 + (i % 2)))), true);
  assert.equal(isSideways(m5(Array.from({ length: 13 }, (_, i) => 100 + i))), false);
});

test('broker minimum distance keeps stops away from price', () => {
  const s = backstopStops({ side: 'BUY', price: 1.1, reverseLevel: 1.0999, atr: 0.0001, digits: 5, minDist: 0.0005 });
  assert.ok(1.1 - s.sl >= 0.0005 - 1e-9 && s.tp - 1.1 >= 0.0005 - 1e-9);
});

test('backstop stops sit beyond the reverse level and never loosen', () => {
  const first = backstopStops({ side: 'BUY', price: 1000, reverseLevel: 990, atr: 10 });
  assert.deepEqual([first.sl, first.tp], [980, 1050]);
  const lower = backstopStops({ side: 'BUY', price: 995, reverseLevel: 985, atr: 10, sl: first.sl, tp: first.tp });
  assert.equal(lower.changed, false);
  const near = backstopStops({ side: 'BUY', price: 1040, reverseLevel: 1020, atr: 10, sl: first.sl, tp: first.tp });
  assert.deepEqual([near.sl, near.tp], [1010, 1090]);
});

test('live cycle: opens on a break, flips on the reverse level, closes on the pullback', async (t) => {
  const engine = await makeEngine(t);
  const run = (price) => engine.runBreakoutCycle({ marketId: 'BTCUSD', spec: TRADING_MARKETS.BTCUSD, candles: m1WithBears('down'), livePrice: price });
  const mine = () => engine.ledger.openPositions.filter((p) => p.marketId === 'BTCUSD');
  await run(100050);
  assert.equal(mine().length, 0);
  // กฎ 5 นาทีล้วน: ทะลุขึ้นก็เปิด Buy ไม่ดู Bears (23 ธ.ค. 2026)
  await run(100120);
  assert.equal(mine()[0].side, 'BUY');
  assert.ok(mine()[0].stopLoss < 100000 && mine()[0].takeProfit > 100120);
  await run(99880);
  assert.deepEqual([mine()[0].side, engine.ledger.closedTrades[0].closeReason], ['SELL', 'BREAKOUT_REVERSE']);
  await run(98780);
  await run(99400);
  assert.equal(mine().length, 0);
  assert.equal(engine.ledger.closedTrades[0].closeReason, 'BREAKOUT_PEAK_RETRACE');
});

test('losses carry over until a cycle ends in profit', () => {
  const state = settleCycle(settleCycle({}, -3), 2);
  assert.deepEqual(state, { net: -1, wait: false });
  assert.deepEqual(settleCycle(state, 1), { net: 0, wait: false });
  assert.deepEqual(settleCycle(state, 0.5), { net: 0, wait: true });
});

test('wait levels are the nearest pivot below and above the last close', () => {
  const bars = Array.from({ length: 60 }, (_, i) => ({ openTime: i * 900_000, high: 1010 + i / 1000, low: 990 + i / 1000, close: 1000 }));
  bars[20].low = 900;
  bars[30].high = 1100;
  const sr = waitLevels(bars);
  assert.ok(sr.support <= 990 && sr.resistance >= 1010);
  assert.equal(waitLevels(bars.slice(0, 30)), null);
});

test('live cycle: recovers the loss step by step, then waits for support', async (t) => {
  const engine = await makeEngine(t);
  engine.loadBreakoutM15 = async () => Array.from({ length: 60 }, (_, i) => ({
    openTime: i * 900_000, high: i === 30 ? 103000 : 100100 + i / 1000, low: i === 20 ? 97000 : 100000 + i / 1000, close: 100050
  }));
  // Bears > 0 ตลอด: Buy ได้ และถือ Buy ไว้ ปิดด้วยกำไรย่อจากยอดเท่านั้น
  const run = (price) => engine.runBreakoutCycle({ marketId: 'BTCUSD', spec: TRADING_MARKETS.BTCUSD, candles: m1WithBears('up'), livePrice: price });
  const mine = () => engine.ledger.openPositions.filter((p) => p.marketId === 'BTCUSD');
  const state = () => engine.ledger.breakoutState.BTCUSD;
  await run(100120);
  state().net = -100000;
  await run(101200);
  await run(100600);
  assert.equal(mine().length, 0, 'a winner closes even while the loss is larger');
  const won = engine.ledger.closedTrades[0].pnlUsd;
  assert.ok(won > 0);
  assert.deepEqual([state().net, state().wait], [Number((won - 100000).toFixed(2)), false]);
  delete state().BUY;
  // ปิดเก็บกำไรแล้วหยุดดูก่อน: เบรกเดิมยังไม่เปิดไม้ ต้องขึ้นแท่งใหม่ ราคากลับเข้ากรอบ แล้วเบรกอีกรอบ (23 ธ.ค. 2026)
  await run(100800);
  assert.equal(mine().length, 0, 'no new order right after a pullback close');
  state().hold.barTime -= 300_000;
  const range = engine.ledger.latestAnalyses.BTCUSD.chartLines;
  await run((range.supports[0] + range.resistances[0]) / 2);
  await run(100800);
  state().net = -0.01;
  await run(102000);
  await run(101300);
  assert.equal(mine().length, 0);
  assert.deepEqual([state().net, state().wait], [0, true]);
  state().hold.barTime -= 300_000;
  await run(100800);
  assert.equal(mine().length, 0, 'a break alone no longer opens');
  await run(engine.ledger.latestAnalyses.BTCUSD.chartLines.supports[0]);
  assert.equal(mine()[0].side, 'BUY');
  assert.equal(state().wait, false);
});

test('the switch covers every pair and is off by default', async (t) => {
  const engine = await makeEngine(t);
  assert.equal(engine.strategiesOn('BTCUSD').breakout, true);
  assert.equal(engine.strategiesOn('EURUSD').breakout, true);
  assert.equal(engine.strategiesOn('ABCUSD').breakout, false);
  await engine.setStrategyConfig({ breakout: false });
  assert.equal(engine.strategiesOn('BTCUSD').breakout, false);
});

test('strategies are separate buttons: they mix, and none means hold', async (t) => {
  const engine = await makeEngine(t);
  await engine.setStrategyConfig({ breakout: false });
  assert.equal(Object.values(engine.strategiesOn('BTCUSD')).some(Boolean), false);
  await engine.setStrategyConfig({ wickSweep: true });
  assert.deepEqual([engine.strategiesOn('BTCUSD').wickSweep, engine.strategiesOn('BTCUSD').breakout], [true, false]);
  await engine.setStrategyConfig({ m1Engulf: true, breakout: true });
  assert.deepEqual(Object.entries(engine.strategiesOn('BTCUSD')).filter(([, on]) => on).map(([k]) => k).sort(), ['breakout', 'm1Engulf', 'wickSweep']);
});

test('a paused desktop bot reads the market but never trades', async (t) => {
  let traded = false;
  const engine = await makeEngine(t, { isTradingPausedFn: () => true });
  engine.refreshLiveViewReadOnly = async () => 'read-only';
  engine.runBreakoutCycle = async () => { traded = true; };
  engine.loopActive = true;
  engine.ledger.autoEnabled = true;
  assert.equal(await engine.scanAndTradeOnce(), 'read-only');
  assert.equal(traded, false);
  engine.loopActive = false;
});

test('backtest replays the same rule', async (t) => {
  const engine = await makeEngine(t);
  const candles = flatM1(600);
  for (let i = 300; i < 340; i += 1) {
    const up = 100100 + (i - 300) * 60;
    Object.assign(candles[i], { open: up - 30, high: up + 30, low: up - 40, close: up });
  }
  const report = await engine.runSevenDayBacktest({ days: 1, marketId: 'BTCUSD', backtestLot: 0.01, backtestBalance: 1000, candlesByMarket: { BTCUSD: candles } });
  assert.equal(report.ok, true);
  const trades = report.exportTrades.filter((x) => x.planUsed === 'M5_BREAKOUT_TRAIL');
  assert.ok(trades.length > 0, 'expected breakout trades');
});

test('backtest closes only on the reverse level or the pullback', async (t) => {
  const engine = await makeEngine(t);
  const base = Date.UTC(2026, 11, 1);
  const candles = [];
  let px = 100000;
  for (let i = 0; i < 700; i += 1) {
    const open = px;
    px += i < 450 ? 25 : -45;
    candles.push({ openTime: new Date(base + i * 60_000).toISOString(), open, close: px, high: Math.max(open, px) + 5, low: Math.min(open, px) - 5 });
  }
  const report = await engine.runSevenDayBacktest({ days: 1, marketId: 'BTCUSD', backtestLot: 0.01, backtestBalance: 1000, candlesByMarket: { BTCUSD: candles } });
  const trades = report.exportTrades.filter((x) => x.planUsed === 'M5_BREAKOUT_TRAIL');
  assert.ok(trades.length > 0);
  assert.ok(!trades.some((x) => x.closeReason === 'BREAKOUT_BEARS_FLIP'));
});

/** แท่ง M15 จำลองจาก MT5 ต่อเนื่องกัน n แท่ง */
function m15Rows(n) {
  const end = Math.floor(Date.now() / 900_000) * 900_000;
  return Array.from({ length: n }, (_, i) => ({ openTime: new Date(end - (n - 1 - i) * 900_000).toISOString(), open: 100, high: 110, low: 90, close: 100, volume: 1 }));
}

test('M15 history is pulled from MT5 again with more bars, then the last good set is kept when MT5 fails', async (t) => {
  const engine = await makeEngine(t);
  engine.ledger.executionMode = 'MT5_LOCAL';
  const errors = [];
  engine.logError = (src, err) => errors.push(`${src}: ${err.message}`);
  t.after(() => { fakeCandles = null; });
  const asked = [];
  // รอบแรก MT5 ให้มาไม่พอ (30 แท่ง) รอบสองที่ขอ 300 แท่งได้ครบ
  fakeCandles = async (_s, _tf, count) => { asked.push(count); return { ok: true, candles: m15Rows(count >= 300 ? 120 : 30) }; };
  const first = await engine.loadBreakoutM15('BTCUSD', [], {});
  assert.deepEqual(asked, [120, 300]);
  assert.ok(first.length >= 40);
  assert.equal(errors.length, 0);
  // ต่อมา MT5 ล้มเหลว: ได้ชุดเดิมกลับไป และมีบันทึกสาเหตุ
  engine.breakoutM15.BTCUSD.at -= 60_000;
  fakeCandles = async () => ({ ok: false, code: 'NO_RATES', error: 'ไม่มีข้อมูลแท่งเทียน' });
  const second = await engine.loadBreakoutM15('BTCUSD', [], {});
  assert.equal(second.length, first.length);
  assert.match(errors[0], /breakoutM15.*BTCUSD.*NO_RATES/);
});

// 22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง: รีเซ็ต Win rate ต้องล้างแค่ชนะ/แพ้ ไม่ล้างกฎ (เดิมสร้างบัญชีใหม่ทั้งก้อน ทำให้โหมดรอแนวและยอดกู้ขาดทุนหาย)
test('reset win rate clears wins and losses only, never the rule state', async (t) => {
  const engine = await makeEngine(t);
  engine.ledger.wins = 7;
  engine.ledger.losses = 3;
  engine.ledger.breakoutState = { BTCUSD: { wait: true, net: -42.5 } };
  engine.ledger.openPositions = [{ id: 'p1', marketId: 'XAUUSD' }];
  engine.ledger.enabledMarkets = ['BTCUSD', 'XAUUSD'];
  engine.ledger.balanceUsd = 12345;
  await engine.resetWinRate();
  assert.deepEqual([engine.ledger.wins, engine.ledger.losses], [0, 0]);
  assert.deepEqual(engine.ledger.breakoutState.BTCUSD, { wait: true, net: -42.5 });
  assert.equal(engine.ledger.openPositions.length, 1);
  assert.deepEqual(engine.ledger.enabledMarkets, ['BTCUSD', 'XAUUSD']);
  assert.equal(engine.ledger.balanceUsd, 12345);
});

// ทรงลิ่ม: เจอแล้วรอหลุดเส้นก่อนเข้าไม้ (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
const createRequireWedge = (await import('node:module')).createRequire(import.meta.url);
const { wedgeLines, wedgeAllows } = createRequireWedge('../electron/breakoutTrail.cjs');

/** แท่ง M5 แกว่งระหว่างเส้นบน-ล่างที่ชันไม่เท่ากัน dir = 1 ลิ่มขาขึ้น, -1 ลิ่มขาลง */
const wedgeBars = (dir) => Array.from({ length: 48 }, (_, i) => {
  const upper = 120 + 0.2 * i;
  const lower = 100 + 0.5 * i;
  const wave = (i % 8 < 4 ? i % 8 : 8 - (i % 8)) / 4;
  const mid = lower + (upper - lower) * (0.1 + 0.8 * wave);
  const high = wave === 1 ? upper : mid + 0.5;
  const low = wave === 0 ? lower : mid - 0.5;
  const flip = (v) => (dir === 1 ? v : 300 - v);
  return { openTime: i * 300_000, high: Math.max(flip(high), flip(low)), low: Math.min(flip(high), flip(low)), close: flip(mid) };
});

test('ลิ่มขาขึ้น: ห้าม Buy และ Sell ได้ต่อเมื่อหลุดเส้นล่าง', () => {
  const w = wedgeLines(wedgeBars(1));
  assert.equal(w.type, 'RISING');
  assert.equal(wedgeAllows('BUY', w.upper + 10, w), false);
  assert.equal(wedgeAllows('SELL', w.lower + 0.1, w), false);
  assert.equal(wedgeAllows('SELL', w.lower - 0.1, w), true);
});

test('ลิ่มขาลง: ห้าม Sell และ Buy ได้ต่อเมื่อทะลุเส้นบน', () => {
  const w = wedgeLines(wedgeBars(-1));
  assert.equal(w.type, 'FALLING');
  assert.equal(wedgeAllows('SELL', w.lower - 10, w), false);
  assert.equal(wedgeAllows('BUY', w.upper - 0.1, w), false);
  assert.equal(wedgeAllows('BUY', w.upper + 0.1, w), true);
});

test('ไม่ใช่ลิ่มหรือแท่งไม่ครบ: ไม่กั้นไม้', () => {
  assert.equal(wedgeLines(wedgeBars(1).slice(0, 20)), null);
  assert.equal(wedgeAllows('BUY', 1, null), true);
});

test('แนวใกล้สุดแคบเกินไป: ขยับออกไปแนวถัดไป ไม่ปล่อยให้เส้นหาย (22 ธ.ค. 2026)', () => {
  const { waitLevels } = createRequireWedge('../electron/breakoutTrail.cjs');
  // แกว่งกว้างช่วงแรก แล้วบีบแคบรอบ 100
  const bars = Array.from({ length: 80 }, (_, i) => {
    const amp = i < 40 ? 10 : 0.6;
    const mid = 100 + amp * Math.sin((i * Math.PI) / 4);
    return { openTime: i * 900_000, high: mid + 0.5, low: mid - 0.5, close: mid };
  });
  const levels = waitLevels(bars);
  assert.ok(levels, 'ต้องมีแนว');
  const atr = bars.slice(-15, -1).reduce((sum, b) => sum + b.high - b.low, 0) / 14;
  assert.ok(levels.resistance - levels.support > 1.2 * atr);
});

test('falling peaks touched: no buy, sell stays allowed; chart copy agrees with the bot', async () => {
  const { trendState, trendAllows } = require('../electron/breakoutTrail.cjs');
  const { trendLines } = await import('../src/services/trendLines.js');
  // ยอดต่ำลง 2 ยอด แล้วเด้งกลับมาแตะเส้น
  const highs = [100, 101, 110, 101, 100, 99, 100, 106, 100, 99, 98, 99, 100, 101.9];
  const bars = highs.map((h, i) => ({ openTime: new Date(Date.UTC(2026, 11, 22, 3, i)).toISOString(), open: h - 1, high: h, low: h - 2 - (i % 5 === 4 ? 2 : 0), close: i === highs.length - 1 ? 100 : h - 1 }));
  const bot = trendState(bars);
  assert.equal(bot.sellOnly, true);
  assert.equal(trendAllows('BUY', bot), false);
  assert.equal(trendAllows('SELL', bot), true);
  assert.equal(trendAllows('BUY', null), true);
  const chart = trendLines(bars);
  assert.deepEqual([chart.upper, chart.lower, chart.sellOnly, chart.waitLower], [bot.upper, bot.lower, bot.sellOnly, bot.waitLower]);
});

// ปิดตอนย่อ 30% แล้วหยุดดูก่อน (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
test('หลังปิดเก็บกำไร: ไม่เข้าในแท่งเดิม และไม่เข้าจนกว่าราคาออกจากเงื่อนไขแล้วกลับมาเข้าใหม่', async () => {
  const { startPeakHold, peakHoldAllows } = (await import('node:module')).createRequire(import.meta.url)('../electron/breakoutTrail.cjs');
  const state = {};
  assert.equal(peakHoldAllows(state, 'BUY', 100), true);
  startPeakHold(state, 100);
  assert.equal(peakHoldAllows(state, null, 100), false);
  assert.equal(peakHoldAllows(state, 'BUY', 400), false);
  assert.equal(peakHoldAllows(state, null, 400), true);
  assert.equal(peakHoldAllows(state, 'BUY', 400), true);
});

test('หน้าเทรดบอกว่าบอทกำลังทำอะไร: รอเบรก แล้วถือไม้พร้อมเหตุที่เข้า (23 ธ.ค. 2026)', async (t) => {
  const engine = await makeEngine(t);
  const run = (price) => engine.runBreakoutCycle({ marketId: 'BTCUSD', spec: TRADING_MARKETS.BTCUSD, candles: m1WithBears('up'), livePrice: price });
  const status = () => engine.ledger.latestAnalyses.BTCUSD.botStatus;
  await run(100050);
  assert.match(status(), /รอราคาเบรก/);
  await run(100120);
  assert.match(status(), /เพิ่งเปิด BUY/);
  await run(100125);
  assert.match(status(), /ถือ BUY \(เข้าเพราะราคาทะลุแท่ง 5 นาที\)/);
});

test('กฎเส้นแนวโน้มใช้ทุกคู่เงินของกฎ 5 นาที (23 ธ.ค. 2026)', async () => {
  const { TREND_CONFIG, BREAKOUT_CONFIG } = (await import('node:module')).createRequire(import.meta.url)('../electron/breakoutTrail.cjs');
  assert.deepEqual(TREND_CONFIG.markets, BREAKOUT_CONFIG.markets);
  assert.ok(TREND_CONFIG.markets.includes('EURUSD'));
});

test('โหมดเทรนด์: บอกฝั่งเทรนด์เอง และคืนว่างเมื่อตลาดแคบ (23 ธ.ค. 2026)', async () => {
  const { trendDirection } = (await import('node:module')).createRequire(import.meta.url)('../electron/breakoutTrail.cjs');
  const m5 = (fn) => Array.from({ length: 13 }, (_, i) => ({ close: fn(i) }));
  assert.equal(trendDirection(m5((i) => 100 + i)), 'BUY');
  assert.equal(trendDirection(m5((i) => 100 - i)), 'SELL');
  assert.equal(trendDirection(m5((i) => 100 + (i % 2))), null);
  assert.equal(trendDirection([{ close: 1 }]), null);
});

test('โหมดเทรนด์ปิดอยู่เป็นค่าเริ่มต้น และเปิดได้จากการตั้งค่า', async (t) => {
  const engine = await makeEngine(t);
  assert.notEqual(engine.ledger.trendModeEnabled, true);
  await engine.setStrategyConfig({ trendMode: true });
  assert.equal(engine.ledger.trendModeEnabled, true);
});

test('หน้าเทรดบอกความคิดของบอทเป็นข้อๆ ทั้งตอนรอและตอนถือไม้ (23 ธ.ค. 2026)', async (t) => {
  const engine = await makeEngine(t);
  const run = (price) => engine.runBreakoutCycle({ marketId: 'BTCUSD', spec: TRADING_MARKETS.BTCUSD, candles: m1WithBears('up'), livePrice: price });
  const think = () => engine.ledger.latestAnalyses.BTCUSD.botThinking.join(' | ');
  await run(100050);
  assert.match(think(), /ตลาด: .*โหมดเทรนด์ปิด/);
  assert.match(think(), /รอ: Buy เมื่อทะลุ/);
  assert.doesNotMatch(think(), /Bears/);
  await run(100120);
  await run(100700);
  assert.match(think(), /เก็บกำไร: สูงสุด/);
  assert.match(think(), /ฝั่งผิดทาง: ปิดเมื่อราคาถึง/);
});

test('โหมดตรงข้าม: สัญญาณ Buy เปิด Sell และปิดแล้วไม่กลับฝั่งต่อ (23 ธ.ค. 2026)', async (t) => {
  const engine = await makeEngine(t);
  await engine.setStrategyConfig({ inverseMode: true });
  const run = (price) => engine.runBreakoutCycle({ marketId: 'BTCUSD', spec: TRADING_MARKETS.BTCUSD, candles: m1WithBears('up'), livePrice: price });
  const mine = () => engine.ledger.openPositions.filter((p) => p.marketId === 'BTCUSD');
  await run(100050);
  await run(100120);
  assert.equal(mine()[0].side, 'SELL');
  assert.equal(mine()[0].inverted, true);
  assert.ok(mine()[0].reverseLevel > 100120, 'reverse level sits away from the entry');
  assert.ok(mine()[0].stopLoss > 100120 && mine()[0].takeProfit < 100120);
  // ราคานิ่งหรือแกว่งเล็กน้อยหลังเปิด ต้องไม่โดนปิดทันที
  const opened = mine()[0].id;
  await run(100120);
  await run(100160);
  assert.equal(mine()[0]?.id, opened, 'stays open right after the entry');
  await run(101500);
  assert.equal(mine().length, 0, 'closed at the reverse level without opening the other side');
});

test('bears filter has its own limit for gold and BTC only', async () => {
  const { createRequire } = await import('node:module');
  const { bearSellAllows } = createRequire(import.meta.url)('../electron/breakoutTrail.cjs');
  const assert = (await import('node:assert/strict')).default;
  assert.equal(bearSellAllows('BUY', -1.4, 'XAUUSD'), false);
  assert.equal(bearSellAllows('BUY', -1.3, 'XAUUSD'), true);
  assert.equal(bearSellAllows('BUY', -50, 'BTCUSD'), false);
  assert.equal(bearSellAllows('BUY', -49, 'BTCUSD'), true);
  assert.equal(bearSellAllows('BUY', -99, 'EURUSD'), true);
  assert.equal(bearSellAllows('BUY', null, 'XAUUSD'), true);
  assert.equal(bearSellAllows('SELL', -500, 'BTCUSD'), true);
});

test('wait for the M1 close: follow a real break, fade a wick', async () => {
  const { createRequire } = await import('node:module');
  const { confirmEntry } = createRequire(import.meta.url)('../electron/breakoutTrail.cjs');
  const assert = (await import('node:assert/strict')).default;
  const levels = { buyAbove: 100, sellBelow: 90 };
  assert.deepEqual(confirmEntry({ high: 102, low: 95, close: 101 }, 101, levels), { signal: 'BUY', fade: false });
  assert.deepEqual(confirmEntry({ high: 102, low: 95, close: 99 }, 99, levels), { signal: 'BUY', fade: true });
  assert.deepEqual(confirmEntry({ high: 95, low: 88, close: 89 }, 89, levels), { signal: 'SELL', fade: false });
  assert.deepEqual(confirmEntry({ high: 95, low: 88, close: 92 }, 92, levels), { signal: 'SELL', fade: true });
  assert.equal(confirmEntry({ high: 101, low: 89, close: 95 }, 95, levels), null);
  assert.equal(confirmEntry({ high: 102, low: 95, close: 101 }, 99, levels), null);
});

test('trailing stop starts at two ranges, locks break-even and follows the peak', async () => {
  const { createRequire } = await import('node:module');
  const { trailFloor } = createRequire(import.meta.url)('../electron/breakoutTrail.cjs');
  const assert = (await import('node:assert/strict')).default;
  assert.equal(trailFloor(19, 10), null);
  assert.equal(trailFloor(20, 10), 0.5);
  assert.equal(trailFloor(35, 10), 15);
});

test('AI plan: rejects bad prices, waits for the entry and opens with its stop and target', async (t) => {
  const { createRequire } = await import('node:module');
  const { parseAiPlan, aiPlanHit } = createRequire(import.meta.url)('../electron/aiPlan.cjs');
  const reply = JSON.stringify({ buyAt: 99950, buySl: 99800, buyTp: 100250, sellAt: 100300, sellSl: 100200, sellTp: 100000, confidence: 80 });
  const plan = parseAiPlan(reply, 100050, 100);
  assert.deepEqual(plan.sides.map((s) => [s.side, s.when]), [['BUY', 'below']]);
  assert.equal(aiPlanHit(plan, 100000), null);
  assert.equal(aiPlanHit(plan, 99940).side, 'BUY');
  assert.equal(parseAiPlan(reply.replace('80', '40'), 100050, 100), null);
  assert.equal(parseAiPlan('not json', 100050, 100), null);
  const engine = await makeEngine(t, { askAiPlan: async () => ({ ok: true, text: reply }) });
  await engine.setStrategyConfig({ aiPlan: true });
  const run = (price) => engine.runAiPlanCycle({ marketId: 'BTCUSD', spec: TRADING_MARKETS.BTCUSD, candles: flatM1(120), livePrice: price });
  const mine = () => engine.ledger.openPositions.filter((p) => p.marketId === 'BTCUSD');
  await run(100050);
  await new Promise((resolve) => setImmediate(resolve));
  await run(100000);
  assert.equal(mine().length, 0);
  await run(99940);
  assert.deepEqual([mine()[0].side, mine()[0].stopLoss, mine()[0].takeProfit], ['BUY', 99800, 100250]);
  await run(100260);
  assert.equal(engine.ledger.closedTrades[0].closeReason, 'AI_PLAN_TP');
  assert.equal(mine().length, 0);
});

test('core rule switches: off keeps the trade open and skips the level wait', async (t) => {
  const engine = await makeEngine(t);
  const run = (price) => engine.runBreakoutCycle({ marketId: 'BTCUSD', spec: TRADING_MARKETS.BTCUSD, candles: m1WithBears('down'), livePrice: price });
  const mine = () => engine.ledger.openPositions.filter((p) => p.marketId === 'BTCUSD');
  await engine.setStrategyConfig({ reverseFlip: false, peakClose: false, levelWait: false });
  await run(100120);
  const sl = mine()[0].stopLoss;
  await run(99960);
  assert.equal(mine()[0].side, 'BUY');
  await run(101500);
  await run(100700);
  assert.equal(mine().length, 1);
  await run(sl - 50);
  assert.equal(engine.ledger.closedTrades[0].closeReason, 'BREAKOUT_BACKSTOP');
  assert.equal(engine.breakoutStateOf('BTCUSD').wait, false);
});

test('full candle mode: rules, entry after two seconds, exit on colour flip', async (t) => {
  const { createRequire } = await import('node:module');
  const { fullBarSide, fullBarExit, fullBarExitHit } = createRequire(import.meta.url)('../electron/fullBar.cjs');
  assert.equal(fullBarSide({ open: 100, high: 110, low: 99, close: 109 }, 10), 'BUY');
  assert.equal(fullBarSide({ open: 109, high: 110, low: 99, close: 100 }, 10), 'SELL');
  assert.equal(fullBarSide({ open: 100, high: 110, low: 99, close: 104 }, 10), null);
  const later = fullBarExit('SELL', { open: 100 }, [{ open: 110, close: 100 }, { open: 100, close: 101 }], false);
  assert.equal(later.level, 103);
  assert.deepEqual([fullBarExitHit('SELL', 102, later), fullBarExitHit('SELL', 103, later)], [false, true]);
  let clock = 0;
  const engine = await makeEngine(t);
  engine.marketClockFn = () => clock;
  const bucket = Math.floor(Date.now() / 300_000) * 300_000;
  const bar = (at, open, high, low, close) => ({ openTime: new Date(at).toISOString(), open, high, low, close });
  const candles = (current) => [...Array.from({ length: 17 }, (_, i) => bar(current - (18 - i) * 300_000, 100050, 100100, 100000, 100050)),
    bar(current - 300_000, 100010, 100150, 100000, 100140), bar(current, 100140, 100145, 100135, 100140)];
  const run = (current, price) => engine.runFullBarCycle({ marketId: 'BTCUSD', spec: TRADING_MARKETS.BTCUSD, candles: candles(current), livePrice: price });
  const mine = () => engine.ledger.openPositions.filter((p) => p.marketId === 'BTCUSD');
  clock = 1e12 + 1000;
  await run(bucket - 300_000, 100100);
  clock = 1e12 + 2000;
  await run(bucket, 100150);
  assert.equal(mine().length, 0);
  clock = 1e12 + 4100;
  await run(bucket, 100150);
  assert.equal(mine()[0].side, 'BUY');
  await run(bucket, 100130);
  assert.equal(mine().length, 0);
  assert.equal(engine.ledger.closedTrades[0].closeReason, 'FULLBAR_COLOR_FLIP');
});

test('backtest replays the full candle mode', async (t) => {
  const engine = await makeEngine(t);
  await engine.setStrategyConfig({ fullBar: true });
  const base = Date.UTC(2026, 11, 1);
  const candles = Array.from({ length: 600 }, (_, i) => {
    // ทุกแท่ง M5 เป็นขาขึ้นเต็มแท่ง
    const open = 100000 + i * 20;
    return { openTime: new Date(base + i * 60_000).toISOString(), open, close: open + 20, high: open + 20, low: open };
  });
  const report = await engine.runSevenDayBacktest({ days: 1, marketId: 'BTCUSD', backtestLot: 0.01, backtestBalance: 1000, candlesByMarket: { BTCUSD: candles } });
  assert.ok(report.exportTrades.some((x) => x.planUsed === 'M5_FULL_BAR'), 'expected full candle trades');
});

test('micro levels: finds M1 pivots, buys support and targets resistance', async () => {
  const { createRequire } = await import('node:module');
  const { microLevels, microSignal, microPlan } = createRequire(import.meta.url)('../electron/microSr.cjs');
  const bars = Array.from({ length: 60 }, () => ({ high: 105, low: 100, close: 102 }));
  bars[20].low = 90;
  bars[35].high = 120;
  const levels = microLevels(bars);
  assert.deepEqual([levels.supports, levels.resistances], [[90], [120]]);
  const hit = microSignal(levels, 100, 90);
  assert.deepEqual([hit.side, hit.level, hit.entry], ['BUY', 90, 90.5]);
  assert.equal(microSignal(levels, 100, 100), null);
  assert.deepEqual(microPlan(levels, hit), { sl: 75, tp: 119.5 });
  bars[50].close = 85;
  assert.deepEqual(microLevels(bars).supports, []);
});

test('wick sweep: opens and closes only on the two-candle pattern', async (t) => {
  const engine = await makeEngine(t);
  const at = Math.floor(Date.now() / 60_000) * 60_000;
  const bar = (ago, open, high, low, close) => ({ openTime: new Date(at - ago * 60_000).toISOString(), open, high, low, close });
  const flat = (from) => Array.from({ length: 30 }, (_, i) => bar(from + 30 - i, 100050, 100100, 100000, 100050));
  const run = (candles, price) => engine.runWickSweepCycle({ marketId: 'BTCUSD', spec: TRADING_MARKETS.BTCUSD, candles, livePrice: price });
  const mine = () => engine.ledger.openPositions.filter((p) => p.marketId === 'BTCUSD');
  const green = bar(2, 100050, 100150, 100040, 100140);
  await run([...flat(2), green, bar(1, 100140, 100200, 100100, 100110)], 100110);
  assert.equal(mine()[0].side, 'SELL');
  // ราคาลงไปไกลก็ยังถือ จนกว่าจะเจอรูป Buy
  const later = [...flat(2), green, bar(1, 100140, 100200, 100060, 100070), bar(0, 100070, 100080, 100000, 100010)];
  await run(later, 100010);
  assert.equal(mine()[0].side, 'SELL');
  const buy = [...flat(2), bar(1, 100070, 100080, 100000, 100010), bar(0, 100010, 100040, 99980, 100030)];
  await run(buy, 100030);
  assert.deepEqual([mine().length, mine()[0].side], [1, 'BUY']);
  assert.equal(engine.ledger.closedTrades[0].closeReason, 'SWEEP_OPPOSITE');
});
