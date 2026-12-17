import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const shadow = createRequire(import.meta.url)('../electron/goldSlShadow.cjs');

const T0 = Date.parse('2026-12-17T00:00:00Z');
const bar = (i, open, high, low, close) => ({ openTime: T0 + i * 60_000, open, high, low, close });
const flat = () => Array.from({ length: 30 }, (_, i) => bar(i, 3680, 3680.5, 3679.5, 3680));
const cap = (bid) => ({ bid, ask: bid + 0.2 });
const mk = (side = 'BUY') => ({ marketId: 'XAUUSD', mt5Ticket: 1, side, entryPrice: 3680, units: 5, lot: 0.05, stopLoss: 3676.8, openedAt: new Date(T0 + 29 * 60_000).toISOString() });
const now = T0 + 29 * 60_000 + 5_000;
function play(pos, extra, bid) {
  const candles = [...flat(), ...extra];
  const last = candles[candles.length - 1];
  shadow.observe(pos, { candles: [...candles.slice(0, -1), { ...last, close: bid }], brokerCap: cap(bid), nowMs: now });
}

test('BUY spike sets a shadow SL in profit and records the exit on pullback', () => {
  const p = mk();
  play(p, [], 3680);
  const up = [bar(30, 3680, 3683.2, 3679.9, 3683), bar(31, 3683, 3683.1, 3682.9, 3683)];
  play(p, up, 3683);
  assert.equal(p.slShadow.rule, 'SPIKE');
  assert.ok(p.slShadow.sl > 3682 && p.slShadow.sl < 3683);
  play(p, up, 3682);
  assert.equal(p.slShadow.exit.price, 3682);
  assert.equal(p.stopLoss, 3676.8);
});

test('SELL mirror of the spike', () => {
  const p = mk('SELL');
  play(p, [], 3680);
  play(p, [bar(30, 3680, 3680.1, 3676.8, 3677), bar(31, 3677, 3677.1, 3676.9, 3677)], 3677);
  assert.ok(p.slShadow.sl > 3677 && p.slShadow.sl < 3678);
});

test('BUY swing: stop goes under the pullback low only after price breaks the prior high', () => {
  const seen = [bar(1, 3680, 3681, 3679.8, 3680.8), bar(2, 3680.8, 3680.9, 3679.2, 3679.6), bar(3, 3679.6, 3680.4, 3679.5, 3680.2)];
  const before = [...seen, bar(4, 3680.2, 3680.9, 3680, 3680.7)];
  assert.equal(shadow.candidateSl({ d: 1, entry: 3680, seen: before, atr: 1 }), null);
  const after = [...seen, bar(4, 3680.2, 3681.5, 3680, 3681.3)];
  const c = shadow.candidateSl({ d: 1, entry: 3680, seen: after, atr: 1 });
  assert.equal(c.rule, 'SWING');
  assert.ok(Math.abs(c.sl - 3679.1) < 1e-6);
});

test('SELL swing: stop goes above the bounce high', () => {
  const seen = [bar(1, 3680, 3680.2, 3679, 3679.2), bar(2, 3679.2, 3680.8, 3679.1, 3680.4), bar(3, 3680.4, 3680.5, 3679.6, 3679.8), bar(4, 3679.8, 3680, 3678.5, 3678.7)];
  const c = shadow.candidateSl({ d: -1, entry: 3680, seen, atr: 1 });
  assert.equal(c.rule, 'SWING');
  assert.ok(Math.abs(c.sl - 3680.9) < 1e-6);
});

test('the shadow SL never loosens', () => {
  const p = mk();
  play(p, [], 3680);
  p.slShadow.sl = 3690; p.slShadow.rule = 'SPIKE';
  play(p, [bar(30, 3692, 3696, 3691.9, 3695), bar(31, 3695, 3695.1, 3694.9, 3695)], 3695);
  const high = p.slShadow.sl;
  assert.ok(high >= 3690);
  play(p, [bar(30, 3692, 3696, 3691.9, 3695), bar(31, 3695, 3699, 3694.9, 3695.2), bar(32, 3695.2, 3695.3, 3695, 3695.1)], 3695.1);
  assert.ok(p.slShadow.sl >= high);
});

test('ignores other markets, paper trades, adopted trades and a mismatched feed', () => {
  for (const patch of [{ marketId: 'BTCUSD' }, { mt5Ticket: null }]) {
    const p = { ...mk(), ...patch };
    play(p, [], 3680);
    assert.equal(p.slShadow, undefined);
  }
  const old = { ...mk(), openedAt: new Date(T0 - 3600_000).toISOString() };
  play(old, [], 3680);
  assert.deepEqual(old.slShadow, { skip: true });
  const p = mk();
  shadow.observe(p, { candles: flat(), brokerCap: cap(3700), nowMs: now });
  assert.equal(p.slShadow, undefined);
  shadow.observe(p, { candles: flat(), brokerCap: null, nowMs: now });
  assert.equal(p.slShadow, undefined);
});

test('finalize compares against the real close and strips the shadow state', () => {
  const ledger = {};
  const closed = { ...mk(), exitPrice: 3676.8, pnlUsd: -16.3, slShadow: { sl: 3682, exit: { price: 3682, rule: 'SPIKE', at: 'x' } } };
  const row = shadow.finalize(ledger, closed, null);
  assert.equal(row.shadowUsd, 9.7);
  assert.equal(closed.slShadow, undefined);
  assert.deepEqual([ledger.goldSlShadow.trades, ledger.goldSlShadow.changed, ledger.goldSlShadow.better, ledger.goldSlShadow.worse], [1, 1, 1, 0]);
  shadow.finalize(ledger, { ...mk(), pnlUsd: 4, slShadow: { sl: null, exit: null } }, null);
  assert.equal(ledger.goldSlShadow.actualUsd, -12.3);
  assert.equal(ledger.goldSlShadow.shadowUsd, 13.7);
  assert.equal(shadow.finalize(ledger, { pnlUsd: 1, slShadow: { skip: true } }, null), null);
  assert.equal(ledger.goldSlShadow.trades, 2);
});

test('engine: closePositionRecord counts the shadow result and keeps slShadow out of history', async () => {
  const nodeFs = createRequire(import.meta.url)('fs');
  const dir = nodeFs.mkdtempSync(createRequire(import.meta.url)('path').join(createRequire(import.meta.url)('os').tmpdir(), 'gold-shadow-test-'));
  const { AutoTradingEngine } = createRequire(import.meta.url)('../electron/tradingEngine.cjs');
  const written = [];
  const eng = Object.create(AutoTradingEngine.prototype);
  Object.assign(eng, {
    ledgerPath: dir + '/ledger.json',
    ledger: { balanceUsd: 100, totalPnlUsd: 0, wins: 0, losses: 0, peakBalanceUsd: 100, maxDrawdownPct: 0, closedTrades: [], activePlans: {} },
    recordTradeExperience() {},
    recordTradeOrderJournal(c) { written.push(c); },
    recordSlippageCase() {},
    pushActivity() {}
  });
  try {
    eng.closePositionRecord({ ...mk(), slShadow: { sl: null, exit: null } }, 3681, 'TEST', { exactPnlUsd: 5 });
    const log = dir + '/gold-sl-shadow.jsonl';
    for (let k = 0; k < 100 && !nodeFs.existsSync(log); k += 1) await new Promise((r) => setTimeout(r, 10));
    assert.ok(nodeFs.existsSync(log));
  } finally {
    nodeFs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(eng.ledger.goldSlShadow.trades, 1);
  assert.equal('slShadow' in eng.ledger.closedTrades[0], false);
  assert.equal('slShadow' in written[0], false);
});
