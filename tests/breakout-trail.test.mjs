import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { breakoutLevels, nextReverseLevel, isPeakExit, backstopStops } = require('../electron/breakoutTrail.cjs');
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

test('peak exit needs only a profit peak and a 30% give-back', () => {
  assert.equal(isPeakExit(0, -50), false);
  assert.equal(isPeakExit(10, 7), true);
  assert.equal(isPeakExit(1000, 701), false);
  assert.equal(isPeakExit(1000, 700), true);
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

test('the switch only covers BTC and is off by default', async (t) => {
  const engine = await makeEngine(t);
  assert.equal(engine.isBreakoutOn('BTCUSD'), true);
  assert.equal(engine.isBreakoutOn('XAUUSD'), false);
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
