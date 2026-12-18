// ทดสอบการบันทึกไม้ที่ MT5 ปิดไปแล้วขณะบอทไม่ได้วนรอบ (18 ธ.ค. 2026) — mt5Bridge ถูกแทนด้วยตัวจำลอง ไม่แตะ MT5 จริง
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-closed-'));
process.env.USERPROFILE = home;
process.env.HOME = home;
const require = createRequire(import.meta.url);
const bridge = require('../electron/mt5Bridge.cjs');
const deals = { 11: { ok: true, closePrice: 3720, netProfit: 9.5, dealReason: 'TP' }, 22: { ok: false } };
bridge.getMt5ClosedDealInfo = async (ticket) => deals[ticket] || { ok: false };
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');

const pos = (id, mt5Ticket) => ({ id, mt5Ticket, marketId: 'XAUUSD', side: 'BUY', lot: 0.01, units: 1, entryPrice: 3710, stopLoss: 3700, takeProfit: 3720, openedAt: new Date(Date.now() - 60_000).toISOString() });

test('only positions MT5 confirms as closed are recorded and sent', async () => {
  const sent = [];
  const eng = new AutoTradingEngine({ dataDir: fs.mkdtempSync(path.join(home, 'data-')), getMt5Auth: async () => ({}), pushCloudTradeOrder: async (o) => { sent.push(o); } });
  eng.ledger.openPositions = [pos('a', 11), pos('b', 22), pos('c', 33)];
  const n = await eng.recordClosedBrokerPositions([33], {});
  assert.equal(n, 1);
  assert.deepEqual(sent.map((o) => [o.id, o.closeReason, o.pnlUsd]), [['a', 'MT5_TP_HIT', 9.5]]);
  assert.deepEqual(eng.ledger.openPositions.map((p) => p.id), ['b', 'c']);
  assert.equal(await eng.recordClosedBrokerPositions([33], {}), 0);
});
