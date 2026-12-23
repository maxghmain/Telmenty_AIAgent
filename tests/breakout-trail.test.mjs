import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { m1Bears, bearsAllows, bearsFlip, m5EngulfAgainst, isSideways, breakoutLevels, nextReverseLevel, isPeakExit, backstopStops, settleCycle, waitLevels } = require('../electron/breakoutTrail.cjs');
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
  await engine.setStrategyConfig({ breakout: true });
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

test('peak exit works as soon as profit passes the spread and gives back 50%', () => {
  assert.equal(isPeakExit(0, -1), false, 'never in profit');
  assert.equal(isPeakExit(10, 0, 12), false, 'peak still inside the spread');
  assert.equal(isPeakExit(100, 51), false);
  assert.equal(isPeakExit(100, 50), true);
});

test('a flat market is sideways and locks the stop, a trend is not', () => {
  const m5 = (closes) => closes.map((close) => ({ close }));
  assert.equal(isSideways(m5(Array.from({ length: 13 }, (_, i) => 100 + (i % 2)))), true);
  assert.equal(isSideways(m5(Array.from({ length: 13 }, (_, i) => 100 + i))), false);
  const base = { side: 'BUY', price: 110, reverseLevel: 95, atr: 5 };
  assert.equal(backstopStops(base).sl, 90);
  assert.equal(backstopStops({ ...base, lock: 105 }).sl, 105);
  assert.equal(backstopStops({ ...base, lock: 109, minDist: 4 }).sl, 106);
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

test('live cycle: opens on a break, holds while Bears agrees, flips on Bears only after an M5 engulf, closes on the pullback', async (t) => {
  const engine = await makeEngine(t);
  const run = (price, dir = 'down') => engine.runBreakoutCycle({ marketId: 'BTCUSD', spec: TRADING_MARKETS.BTCUSD, candles: m1WithBears(dir), livePrice: price });
  const mine = () => engine.ledger.openPositions.filter((p) => p.marketId === 'BTCUSD');
  await run(100050, 'up');
  assert.equal(mine().length, 0);
  // Bears ติดลบ: ทะลุขึ้นแล้วก็ไม่เปิด Buy
  await run(100120, 'down');
  assert.equal(mine().length, 0, 'Buy needs Bears above 0');
  await run(100120, 'up');
  assert.equal(mine()[0].side, 'BUY');
  assert.ok(mine()[0].stopLoss < 100000 && mine()[0].takeProfit > 100120);
  // ราคาหลุดจุดกลับฝั่งแต่ Bears ยัง > 0 และยังไม่มีแท่งกิน M5: ถือ Buy ไว้
  await run(99980, 'up');
  assert.deepEqual([mine()[0].side, engine.ledger.closedTrades.length], ['BUY', 0]);
  // Bears พลิกเป็นลบแต่ยังไม่มีแท่ง M5 กินสวนทาง: ห้ามตัด (23 ธ.ค. 2026)
  await run(100060, 'down');
  assert.deepEqual([mine()[0].side, engine.ledger.closedTrades.length], ['BUY', 0]);
  // มีแท่ง M5 กินสวนทางแล้ว: ปิด Buy แล้วเปิด Sell
  mine()[0].m5Against = true;
  await run(100060, 'down');
  assert.deepEqual([mine()[0].side, engine.ledger.closedTrades[0].closeReason], ['SELL', 'BREAKOUT_BEARS_FLIP']);
  await run(98980);
  await run(99600);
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
  assert.equal(engine.isBreakoutOn('BTCUSD'), true);
  assert.equal(engine.isBreakoutOn('XAUUSD'), true);
  assert.equal(engine.isBreakoutOn('EURUSD'), true);
  assert.equal(engine.isBreakoutOn('ABCUSD'), false);
  await engine.setStrategyConfig({ breakout: false });
  assert.equal(engine.isBreakoutOn('BTCUSD'), false);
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

test('Bears gate: Sell needs Bears below 0, Buy needs Bears above 0, no data means no gate', () => {
  assert.equal(bearsAllows('SELL', -0.1), true);
  assert.equal(bearsAllows('SELL', 0.1), false);
  assert.equal(bearsAllows('BUY', 0.1), true);
  assert.equal(bearsAllows('BUY', -0.1), false);
  assert.equal(bearsAllows('BUY', 0), false);
  assert.equal(bearsAllows('SELL', null), true);
  assert.equal(bearsFlip('SELL', 0.1), true);
  assert.equal(bearsFlip('SELL', -0.1), false);
  assert.equal(bearsFlip('BUY', -0.1), true);
  assert.equal(bearsFlip('BUY', null), false);
});

test('Bears Power M1 is the last closed low minus EMA13 of the closes', () => {
  const flat = Array.from({ length: 30 }, (_, i) => ({ openTime: i, open: 100, high: 101, low: 99, close: 100 }));
  assert.equal(m1Bears(flat.slice(0, 10)), null, 'not enough bars');
  assert.equal(Number(m1Bears(flat).toFixed(6)), -1);
  const up = flat.map((b, i) => ({ ...b, close: 100 + i, low: 100 + i - 1 }));
  assert.ok(m1Bears(up) > 0, 'a steady climb keeps the low above the EMA');
});

test('an M5 engulf against the position releases the Bears hold', () => {
  const m5 = (o, c, i) => ({ openTime: i * 300_000, open: o, close: c, high: Math.max(o, c) + 0.1, low: Math.min(o, c) - 0.1 });
  // ถือ Sell: แดงแล้วเขียวกินแดง = สวนทาง
  const greenEngulfsRed = [m5(101, 100, 0), m5(99.9, 101.2, 1)];
  assert.equal(m5EngulfAgainst('SELL', greenEngulfsRed, 0), true);
  assert.equal(m5EngulfAgainst('BUY', greenEngulfsRed, 0), false);
  // แท่งกินที่ปิดก่อนเปิดไม้ไม่นับ
  assert.equal(m5EngulfAgainst('SELL', greenEngulfsRed, 10 * 300_000), false);
  // ถือ Buy: เขียวแล้วแดงกินเขียว
  assert.equal(m5EngulfAgainst('BUY', [m5(100, 101, 0), m5(101.2, 99.8, 1)], 0), true);
});

test('backtest holds a Buy through the reverse level while Bears stays above 0, and never cuts on Bears before an M5 engulf', async (t) => {
  const engine = await makeEngine(t);
  // ขาขึ้นช้าๆ ให้ Bears > 0 แล้วย่อลงแรงจน Bears < 0
  const base = Date.UTC(2026, 11, 1);
  const candles = [];
  let px = 100000;
  for (let i = 0; i < 700; i += 1) {
    const open = px;
    px += i < 450 ? 25 : -45;
    candles.push({ openTime: new Date(base + i * 60_000).toISOString(), open, close: px, high: Math.max(open, px) + 5, low: Math.min(open, px) - 5 });
  }
  const report = await engine.runSevenDayBacktest({ days: 1, marketId: 'BTCUSD', backtestLot: 0.01, backtestBalance: 1000, candlesByMarket: { BTCUSD: candles } });
  assert.equal(report.ok, true);
  const trades = report.exportTrades.filter((x) => x.planUsed === 'M5_BREAKOUT_TRAIL');
  assert.ok(trades.length > 0);
  assert.ok(trades.some((x) => ['BREAKOUT_REVERSE', 'BREAKOUT_BEARS_FLIP', 'BREAKOUT_PEAK_RETRACE'].includes(x.closeReason)), 'closed by the reverse level, a Bears flip or the peak retrace');
  assert.ok(!trades.some((x) => x.side === 'SELL' && String(x.openedAt) < new Date(base + 450 * 60_000).toISOString()), 'no Sell while Bears is above 0');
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
  assert.match(think(), /เข้าได้ฝั่ง BUY/);
  await run(100120);
  await run(100400);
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
