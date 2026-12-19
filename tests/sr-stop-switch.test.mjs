// ทดสอบ: SL ทองตามแนวรับต้านปิดเป็นค่าเริ่มต้น และจำค่าที่ผู้ใช้เลือก (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bridge = require('../electron/mt5Bridge.cjs');
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');
after(() => {
  try { bridge.stopMt5Daemon('TEST_SUITE_END'); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 500);
});

const make = async (dataDir) => {
  const eng = new AutoTradingEngine({ dataDir, getMt5Auth: async () => ({}) });
  eng.refreshMt5Health = async () => ({});
  await eng.init();
  return eng;
};

test('off by default, gold only when on, and the choice survives a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-sr-'));
  const eng = await make(dir);
  assert.equal(eng.isSrStopOn('XAUUSD'), false);
  await eng.setStrategyConfig({ srStop: true });
  assert.equal(eng.isSrStopOn('XAUUSD'), true);
  assert.equal(eng.isSrStopOn('BTCUSD'), false);
  assert.equal((await make(dir)).isSrStopOn('XAUUSD'), true);
});
