import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { isForexMarket, startMoveFor, breakoutLevels, nextReverseLevel, isPeakExit, isProfitLockExit, isEngulfProfitExit, backstopStops, settleCycle, waitLevels } = require('../electron/breakoutTrail.cjs');
const { AutoTradingEngine, TRADING_MARKETS } = require('../electron/tradingEngine.cjs');

/** แท่ง M1 นิ่งๆ กรอบ 100000-100100 จบที่เวลาปัจจุบัน */
function flatM1(count = 120, endMs = Date.now()) {
  const end = Math.floor(endMs / 60_000) * 60_000;
  return Array.from({ length: count }, (_, i) => ({
    openTime: new Date(end - (count - 1 - i) * 60_000).toISOString(),
    open: 100050, high: 100100, low: 100000, close: 100050
  }));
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

test('peak exit needs a 500 price move in profit and a 30% give-back', () => {
  assert.equal(isPeakExit(499, 0), false);
  assert.equal(isPeakExit(1000, 701), false);
  assert.equal(isPeakExit(1000, 700), true);
});

test('start move is min(500, 2.5 ATR) for BTC, 2.5 ATR for XAUUSD, and 1.5 ATR for Forex pairs', () => {
  assert.equal(startMoveFor('BTCUSD', 300), 500);
  assert.equal(startMoveFor('BTCUSD', 100), 250);
  assert.equal(Number(startMoveFor('XAUUSD', 1.0).toFixed(2)), 2.5);
  assert.equal(Number(startMoveFor('EURUSD', 0.0002).toFixed(5)), 0.0003);
  assert.equal(isPeakExit(0.00032, 0.0002, startMoveFor('EURUSD', 0.0002)), true);
  assert.equal(isPeakExit(0.00025, 0, startMoveFor('EURUSD', 0.0002)), false);
});

test('profit lock protects Forex (1.0/0.25 ATR) and BTCUSD (1.8/0.3 ATR) without tight-locking XAUUSD', () => {
  assert.equal(isForexMarket('EURUSD'), true);
  assert.equal(isForexMarket('BTCUSD'), false);
  assert.equal(isForexMarket('XAUUSD'), false);
  // EURUSD: ATR = 0.0010, peak = 0.0011 (>= 1.0 ATR), move retraced to 0.00025 (<= 0.25 ATR) -> lock exit
  assert.equal(isProfitLockExit('EURUSD', 0.0011, 0.00025, 0.0010), true);
  assert.equal(isProfitLockExit('EURUSD', 0.0011, 0.0005, 0.0010), false);
  assert.equal(isProfitLockExit('EURUSD', 0.0009, 0.0001, 0.0010), false);
  // BTCUSD: ATR = 100, peak = 190 (>= 1.8 ATR), move retraced to 30 (<= 0.3 ATR) -> lock exit
  assert.equal(isProfitLockExit('BTCUSD', 190, 30, 100), true);
  assert.equal(isProfitLockExit('BTCUSD', 190, 60, 100), false);
  assert.equal(isProfitLockExit('BTCUSD', 150, 10, 100), false);
  // XAUUSD remains without tight profit-lock
  assert.equal(isProfitLockExit('XAUUSD', 3.0, 0.1, 1.5), false);
});

test('M5 engulfing profit exit closes SELL on bullish engulfing and BUY on bearish engulfing only when in profit', () => {
  const bullEngulfBars = [
    { openTime: 0, open: 105, high: 106, low: 99, close: 100 }, // red
    { openTime: 300_000, open: 99, high: 108, low: 98, close: 107 }, // green engulfs red
    { openTime: 600_000, open: 107, high: 108, low: 106, close: 107 } // forming
  ];
  assert.equal(isEngulfProfitExit('SELL', 5, bullEngulfBars), true);
  assert.equal(isEngulfProfitExit('SELL', 0, bullEngulfBars), false);
  assert.equal(isEngulfProfitExit('SELL', -2, bullEngulfBars), false);
  assert.equal(isEngulfProfitExit('BUY', 5, bullEngulfBars), false);

  const bearEngulfBars = [
    { openTime: 0, open: 100, high: 106, low: 99, close: 105 }, // green
    { openTime: 300_000, open: 106, high: 107, low: 98, close: 99 }, // red engulfs green
    { openTime: 600_000, open: 99, high: 100, low: 98, close: 99 } // forming
  ];
  assert.equal(isEngulfProfitExit('BUY', 5, bearEngulfBars), true);
  assert.equal(isEngulfProfitExit('BUY', -1, bearEngulfBars), false);
  assert.equal(isEngulfProfitExit('SELL', 5, bearEngulfBars), false);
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

test('live cycle: opens on a break, reverses on the other side, closes on the pullback', async (t) => {
  const engine = await makeEngine(t);
  const run = (price) => engine.runBreakoutCycle({ marketId: 'BTCUSD', spec: TRADING_MARKETS.BTCUSD, candles: flatM1(), livePrice: price });
  const mine = () => engine.ledger.openPositions.filter((p) => p.marketId === 'BTCUSD');
  await run(100050);
  assert.equal(mine().length, 0);
  await run(100120);
  assert.equal(mine()[0].side, 'BUY');
  assert.ok(mine()[0].stopLoss < 100000 && mine()[0].takeProfit > 100120);
  await run(99980);
  assert.deepEqual([mine()[0].side, engine.ledger.closedTrades[0].closeReason], ['SELL', 'BREAKOUT_REVERSE']);
  await run(98980);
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
  const run = (price) => engine.runBreakoutCycle({ marketId: 'BTCUSD', spec: TRADING_MARKETS.BTCUSD, candles: flatM1(), livePrice: price });
  const mine = () => engine.ledger.openPositions.filter((p) => p.marketId === 'BTCUSD');
  const state = () => engine.ledger.breakoutState.BTCUSD;
  await run(100120);
  state().net = -100000;
  await run(101200);
  await run(100800);
  assert.equal(mine().length, 0, 'a winner closes even while the loss is larger');
  const won = engine.ledger.closedTrades[0].pnlUsd;
  assert.ok(won > 0);
  assert.deepEqual([state().net, state().wait], [Number((won - 100000).toFixed(2)), false]);
  delete state().BUY;
  await run(100800);
  state().net = -0.01;
  await run(102000);
  await run(101500);
  assert.equal(mine().length, 0);
  assert.deepEqual([state().net, state().wait], [0, true]);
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

test('pendingReverse persists after a loss if order retry is blocked by cooldown', async (t) => {
  const engine = await makeEngine(t);
  const run = (price) => engine.runBreakoutCycle({ marketId: 'BTCUSD', spec: TRADING_MARKETS.BTCUSD, candles: flatM1(), livePrice: price });
  const mine = () => engine.ledger.openPositions.filter((p) => p.marketId === 'BTCUSD');
  await run(100120);
  assert.equal(mine()[0].side, 'BUY');
  // จำลองว่าติด error cooldown ตอนปิด BREAKOUT_REVERSE
  engine.breakoutErrAt = { BTCUSD: Date.now() };
  await run(99980);
  assert.equal(mine().length, 0);
  assert.equal(engine.breakoutStateOf('BTCUSD').pendingReverse, 'SELL');
  // เมื่อพ้น cooldown แม้ว่าราคาจะกลับมากลางกรอบ (100050) ระบบต้องเปิด SELL ต่อให้ทันทีไม่เงียบ
  engine.breakoutErrAt = { BTCUSD: 0 };
  await run(100050);
  assert.equal(mine().length, 1);
  assert.equal(mine()[0].side, 'SELL');
  assert.equal(engine.breakoutStateOf('BTCUSD').pendingReverse, null);
});
