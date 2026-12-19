// คู่เงินที่ Admin ปิดต้องไม่ถูกเปิดไม้ใหม่ และไม่ลบค่าที่ผู้ใช้เลือก (19 ธ.ค. 2026 ผู้ใช้สั่ง)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');

test('blocked pairs drop out of trading and come back when allowed', async () => {
  const engine = new AutoTradingEngine({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'blk-')) });
  engine.ledger = { enabledMarkets: ['XAUUSD', 'BTCUSD'], executionMode: 'PAPER' };
  engine.saveLedger = async () => {};
  engine.getState = () => ({});
  engine.pushActivity = () => {};
  await engine.setBlockedMarkets(['XAUUSD', 'BAD']);
  assert.deepEqual(engine.tradableMarkets(), ['BTCUSD']);
  assert.deepEqual(engine.ledger.enabledMarkets, ['XAUUSD', 'BTCUSD']);
  await engine.setBlockedMarkets([]);
  assert.deepEqual(engine.tradableMarkets(), ['XAUUSD', 'BTCUSD']);
});
