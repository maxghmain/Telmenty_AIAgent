/**
 * Unit Tests รอบที่ 10 (v2.366.0) — Deduplicate Close Recording + Direct Price Risk Cap
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');

test('Round 10: closePositionRecord deduplicates by pos.id and mt5Ticket (no double PnL/order)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-r10-'));
  try {
    const eng = new AutoTradingEngine({ dataDir: tmpDir });
    eng.ledger = {
      balanceUsd: 10,
      peakBalanceUsd: 10,
      totalPnlUsd: 0,
      wins: 0,
      losses: 0,
      maxDrawdownPct: 0,
      closedTrades: [],
      openPositions: [],
      activityLog: []
    };
    const pos = {
      id: 'pos_EURUSD_1',
      marketId: 'EURUSD',
      mt5Ticket: 998877,
      side: 'SELL',
      planUsed: 'M1_ENGULF_BOUNCE',
      lot: 0.01,
      entryPrice: 1.0700,
      units: 1000
    };
    eng.closePositionRecord(pos, 1.0699, 'PROFIT_PROTECT_GUARD_CLOSE', { exactPnlUsd: 0.1 });
    eng.closePositionRecord(pos, 1.0699, 'MT5_CLOSED_SYNC', { exactPnlUsd: 0.1 });
    assert.equal(eng.ledger.wins, 1, 'Must count win only once');
    assert.equal(eng.ledger.totalPnlUsd, 0.1, 'Must not double-add PnL');
    assert.equal(eng.ledger.closedTrades.length, 1, 'Must record only 1 closed trade');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Round 10: sendBotOrder enforces 15% risk cap using direct params.price even when latestAnalyses is empty', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-r10b-'));
  try {
    const eng = new AutoTradingEngine({ dataDir: tmpDir });
    eng.ledger = {
      mt5Status: { balance: 10, currency: 'USD' },
      latestAnalyses: {},
      activityLog: []
    };
    const res = await eng.sendBotOrder({ symbol: 'XAUUSD', side: 'BUY', lot: 0.01, price: 3600, sl: 3596.5, tp: 3606 });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'RISK_CAP_EXCEEDED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
