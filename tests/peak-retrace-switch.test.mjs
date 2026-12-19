// ทดสอบ: ปิดเมื่อย่อจากยอดของทอง/BTC ปิดเป็นค่าเริ่มต้น คู่อื่นยังใช้ (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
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

test('off for gold and BTC by default, other pairs unchanged, choice survives a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-peak-'));
  const eng = await make(dir);
  assert.equal(eng.isPeakRetraceOn('XAUUSD'), false);
  assert.equal(eng.isPeakRetraceOn('BTCUSD'), false);
  assert.equal(eng.isPeakRetraceOn('EURUSD'), true);
  await eng.setStrategyConfig({ peakRetrace: true });
  const again = await make(dir);
  assert.equal(again.isPeakRetraceOn('XAUUSD'), true);
  assert.equal(again.isPeakRetraceOn('BTCUSD'), true);
});
