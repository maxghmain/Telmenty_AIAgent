// ทดสอบ: Backtest ที่ไม่มี MT5 ต้องใช้ spread ใกล้ของจริง (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bridge = require('../electron/mt5Bridge.cjs');
const { AutoTradingEngine, BACKTEST_SPREAD } = require('../electron/tradingEngine.cjs');

// engine ตั้ง timer ค้างไว้ ปิด process หลังจบเหมือนชุดเทสต์หลัก
after(() => {
  try { bridge.stopMt5Daemon('TEST_SUITE_END'); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 500);
});

for (const [marketId, price] of [['BTCUSD', 100000], ['XAUUSD', 4000]]) {
  test(`${marketId} backtest ticks carry the measured spread`, async () => {
    const engine = new AutoTradingEngine({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-spr-')) });
    engine.refreshMt5Health = async () => ({});
    await engine.init();
    const candles = Array.from({ length: 120 }, (_, i) => ({ openTime: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(), open: price, high: price * 1.001, low: price * 0.999, close: price }));
    const bt = await engine.runSevenDayBacktest({ days: 7, marketId, candlesByMarket: { [marketId]: candles } });
    // แท่งสำหรับ Replay เก็บ tick เป็น [bid, ask]
    const spreads = bt.candlesByMarket[marketId].flatMap((c) => c.ticks.map(([bid, ask]) => ask - bid));
    assert.ok(spreads.length > 0);
    assert.ok(spreads.every((s) => Math.abs(s - BACKTEST_SPREAD[marketId]) < 0.011));
  });
}
