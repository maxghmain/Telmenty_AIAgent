// ทดสอบ: สวิตช์ไม้สวนที่ SL ค่าเริ่มต้นปิด และปิดแล้วต้องยกเลิกคำสั่งรอของบอท (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
// ใช้ bridge ปลอมทั้งหมด ไม่แตะ MT5 ในเครื่อง
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bridge = require('../electron/mt5Bridge.cjs');
let cancelled = [];
let pending = [];
bridge.cancelMt5PendingOrder = async (ticket) => { cancelled.push(ticket); return { ok: true }; };
bridge.getMt5Positions = async () => ({ ok: true, positions: [], pendingOrders: pending });
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');

// engine ตั้ง timer ค้างไว้ ปิด process หลังจบเหมือนชุดเทสต์หลัก
after(() => {
  try { bridge.stopMt5Daemon('TEST_SUITE_END'); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 500);
});

const make = (dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-rev-'))) => {
  const eng = new AutoTradingEngine({ dataDir, getMt5Auth: async () => ({}) });
  eng.refreshMt5Health = async () => ({});
  return eng;
};
const stop = (ticket, symbol, orderType, magic = 20261130) => ({ ticket, symbol, orderType, magic });

test('reverse orders are off by default and the choice survives a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-rev-'));
  const eng = make(dir);
  await eng.init();
  assert.equal(eng.isSlReverseOn(), false);
  await eng.setStrategyConfig({ slReverse: true });
  assert.equal(eng.isSlReverseOn(), true);
  const again = make(dir);
  await again.init();
  assert.equal(again.isSlReverseOn(), true);
});

test('saving other settings does not change the switch', async () => {
  const eng = make();
  await eng.init();
  await eng.setStrategyConfig({ slReverse: true });
  await eng.setStrategyConfig({ minLot: 0.01 });
  assert.equal(eng.isSlReverseOn(), true);
});

test('turning it off cancels the bot stop orders but not the user\'s own', async () => {
  const eng = make();
  await eng.init();
  eng.ledger.executionMode = 'MT5_LOCAL';
  eng.ledger.openPositions = [{ id: 'p', marketId: 'XAUUSD', slReversePending: { ticket: 1 } }];
  cancelled = [];
  pending = [stop(1, 'XAUUSD', 'SELL_STOP'), stop(2, 'BTCUSD', 'BUY_STOP'), stop(3, 'XAUUSD', 'SELL_STOP', 0)];
  await eng.setStrategyConfig({ slReverse: false });
  assert.deepEqual(cancelled.sort(), [1, 2]);
  assert.equal(eng.ledger.openPositions[0].slReversePending, null);
});
