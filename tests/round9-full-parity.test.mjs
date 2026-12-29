/**
 * Unit Tests รอบที่ 9 (v2.365.0) — Full Parity (Shadow + Backtest + Risk Cap + Web Quarantine)
 * ทดสอบ:
 *   1) Shadow Lab ใช้ Auto-BE เฉพาะ M5_BREAKOUT_TRAIL และ GLOBAL_* (ไม่ใช้กับ M1_ENGULF_BOUNCE)
 *   2) Shadow Lab บล็อก M1_ENGULF_BOUNCE สวนเทรนด์ใหญ่ (TREND_DOWN ห้าม BUY)
 *   3) sendBotOrder บล็อกไม้ที่ความเสี่ยง SL เกิน 15% ของ Balance (ขั้นต่ำ $1.50)
 *   4) brainSyncService.server.ts ฝั่ง Web ใช้กฎ Quarantine แพ้ติดกัน 2 ไม้ตรงกับ Desktop App (RULE-33)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { stepShadowLab } = require('../electron/shadowLab.cjs');
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');
const { getIctSessionWindow } = require('../electron/autoBrainRouter.cjs');

function makeDownTrendCandles(n = 60, start = 3650, step = -0.8) {
  const out = [];
  const baseMs = Date.UTC(2026, 11, 28, 6, 0, 0);
  let price = start;
  for (let i = 0; i < n; i += 1) {
    const open = price;
    const close = open + step;
    out.push({
      openTime: new Date(baseMs + i * 60_000).toISOString(),
      open,
      high: Math.max(open, close) + 0.3,
      low: Math.min(open, close) - 0.3,
      close,
      volume: 100
    });
    price = close;
  }
  return out;
}

test('Round 9: Shadow Lab blocks M1_ENGULF_BOUNCE BUY during TREND_DOWN (matches live HTF filter)', () => {
  const nowMs = Date.UTC(2026, 11, 28, 6, 30, 0);
  const candles = makeDownTrendCandles(60, 3650, -0.8);
  const prev = candles[candles.length - 2];
  // แท่งล่าสุดเป็นแท่งเขียวใหญ่กินแท่งก่อนหน้า แต่เทรนด์ใหญ่เป็น TREND_DOWN -> ต้องไม่เปิด BUY M1_ENGULF_BOUNCE
  candles[candles.length - 1] = {
    openTime: new Date(nowMs).toISOString(),
    open: prev.close,
    high: prev.close + 2.5,
    low: prev.close - 0.1,
    close: prev.close + 2.2,
    volume: 100
  };
  const ledger = { brainBuckets: [] };
  const state = stepShadowLab(ledger, { marketId: 'XAUUSD', candles, livePrice: prev.close + 2.2, spread: 0.2, nowMs });
  const engulfBuy = state.openOrders.find((o) => o.planId === 'M1_ENGULF_BOUNCE' && o.side === 'BUY');
  assert.equal(engulfBuy, undefined, 'M1_ENGULF_BOUNCE BUY must be blocked in TREND_DOWN');
});

test('Round 9/20: sendBotOrder rejects trade whose SL risk exceeds 60% of account balance', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-r9-'));
  try {
    const eng = new AutoTradingEngine({ dataDir: tmpDir });
    eng.ledger = {
      mt5Status: { balance: 5, currency: 'USD' },
      latestAnalyses: { XAUUSD: { currentPrice: 3600 } },
      activityLog: []
    };
    // balance $5 -> 60% = $3.00, SL risk $3.50 > $3.00 -> ต้องถูกบล็อก RISK_CAP_EXCEEDED
    const res = await eng.sendBotOrder({ symbol: 'XAUUSD', side: 'BUY', lot: 0.01, sl: 3596.5, tp: 3606 });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'RISK_CAP_EXCEEDED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Round 9: telment web brainSyncService.server.ts uses 2-loss quarantine matching desktop app (RULE-33)', () => {
  const webPath = path.resolve(process.cwd(), '..', 'telment', 'app', 'services', 'brainSyncService.server.ts');
  const src = fs.readFileSync(webPath, 'utf8');
  assert.ok(src.includes('consecutiveLosses >= 2'), 'Web brainSyncService must quarantine on consecutiveLosses >= 2');
});
