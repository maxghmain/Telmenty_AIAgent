import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { marketCloseGuard } = require('../electron/marketSession.cjs');
const at = (iso, market = 'XAUUSD') => marketCloseGuard(market, Date.parse(iso)).kind;

// ธ.ค. = เวลาฤดูหนาว: นิวยอร์ก = UTC-5 (2026-12-16 เป็นวันพุธ, 18 เป็นวันศุกร์)
test('gold is flattened before the daily break and resumes after reopen', () => {
  assert.equal(at('2026-12-16T21:44:00Z'), '');
  assert.equal(at('2026-12-16T21:45:00Z'), 'DAILY');
  assert.equal(at('2026-12-16T23:04:00Z'), 'DAILY');
  assert.equal(at('2026-12-16T23:05:00Z'), '');
});

test('everything but crypto is flat from Friday afternoon until Sunday reopen', () => {
  assert.equal(at('2026-12-18T21:29:00Z'), '');
  assert.equal(at('2026-12-18T21:30:00Z'), 'WEEKEND');
  assert.equal(at('2026-12-19T12:00:00Z', 'EURUSD'), 'WEEKEND');
  assert.equal(at('2026-12-20T22:30:00Z', 'EURUSD'), '');
  assert.equal(at('2026-12-20T22:30:00Z'), 'WEEKEND');
  assert.equal(at('2026-12-19T12:00:00Z', 'BTCUSD'), '');
});

test('summer time moves the window one hour earlier in UTC', () => {
  assert.equal(at('2026-07-15T20:45:00Z'), 'DAILY');
  assert.equal(at('2026-07-15T22:05:00Z'), '');
});

test('the live loop and the backtest both use the guard', () => {
  const src = fs.readFileSync(new URL('../electron/tradingEngine.cjs', import.meta.url), 'utf8');
  assert.match(src, /await this\.enforceMarketCloseGuard\(\{/);
  assert.match(src, /const guard = marketCloseGuard\(mId, ms\);/);
});

test('paper positions of the pair are closed, other pairs stay', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');
  const eng = new AutoTradingEngine({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'tm-guard-')) });
  await eng.ensureInitialized();
  eng.stopLoop(); // ไม่ให้ตัวจับเวลาสแกนค้าง
  eng.saveLedger = async () => {};
  eng.ledger.executionMode = 'PAPER';
  const pos = (marketId) => ({ id: marketId, marketId, side: 'BUY', entryPrice: 100, units: 1, lot: 0.01, executionMode: 'PAPER', openedAt: '2026-12-16T20:00:00Z' });
  eng.ledger.openPositions = [pos('XAUUSD'), pos('BTCUSD')];
  eng.marketClockFn = () => Date.parse('2026-12-16T21:50:00Z');
  assert.equal(await eng.enforceMarketCloseGuard({ marketId: 'XAUUSD', price: 101 }), true);
  assert.deepEqual(eng.ledger.openPositions.map((p) => p.marketId), ['BTCUSD']);
  assert.equal(await eng.enforceMarketCloseGuard({ marketId: 'BTCUSD', price: 101 }), false);
  eng.stopLoop();
});
