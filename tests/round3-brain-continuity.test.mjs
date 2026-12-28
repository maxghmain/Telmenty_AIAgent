/**
 * เทสต์รอบที่ 3: คิวส่งซ้ำผลเรียนรู้สมอง (pendingBrainQueue), Shadow Lab parity (quarantinedUntil + nowMs),
 * และเมธอด stop() ของ HubTrader / EaTrader (28 ธ.ค. 2026) [RULE-19, RULE-25, RULE-28]
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { enqueueBrainOutcome, flushBrainOutcomes, brainQueuePath } = require('../electron/pendingBrainQueue.cjs');
const { stepShadowLab } = require('../electron/shadowLab.cjs');
const { createHubTrader } = require('../electron/hubTrader.cjs');
const { createEaTrader } = require('../electron/eaTrader.cjs');

test('pendingBrainQueue: เก็บคิวเมื่อส่งไม่ผ่านและส่งซ้ำตามเจ้าของบัญชีเมื่อเน็ตกลับมา', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'telmenty-brain-q-'));
  try {
    await enqueueBrainOutcome(dir, { marketId: 'XAUUSD', planId: 'SHADOW:M1_MICRO_SR', sessionWindow: '11:00-15:00 ICT', pnlUsd: 2.5 }, 'userA');
    await enqueueBrainOutcome(dir, { marketId: 'BTCUSD', planId: 'M1_ENGULF_BOUNCE', sessionWindow: '11:00-15:00 ICT', pnlUsd: -1.1 }, 'userB');

    // รอบแรก Server ปฏิเสธ → คิวต้องอยู่ครบ
    const failRes = await flushBrainOutcomes(dir, async () => ({ ok: false }), 'userA');
    assert.equal(failRes.sent, 0);
    assert.equal(failRes.left, 2);

    // รอบสอง Server รับได้ → ส่งเฉพาะของ userA และไม่แตะของ userB
    const pushed = [];
    const okRes = await flushBrainOutcomes(dir, async (item) => { pushed.push(item); return { ok: true }; }, 'userA');
    assert.equal(okRes.sent, 1);
    assert.equal(okRes.left, 1);
    assert.equal(pushed[0].marketId, 'XAUUSD');

    const raw = JSON.parse(await fs.readFile(brainQueuePath(dir), 'utf8'));
    assert.equal(raw.length, 1);
    assert.equal(raw[0].owner, 'userB');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('shadowLab: ใช้ nowMs และตั้ง quarantinedUntil + bucketKey รูปแบบ __ ตรงกับ D1 (RULE-28)', () => {
  const baseMs = Date.UTC(2026, 11, 28, 4, 0, 0);
  const candles = Array.from({ length: 40 }, (_, i) => ({
    openTime: baseMs - (40 - i) * 60_000,
    open: 2600,
    high: 2602,
    low: 2598,
    close: 2600
  }));
  const ledger = {
    shadowLab: {
      openOrders: [
        { id: 's1', marketId: 'XAUUSD', planId: 'M1_MICRO_SR', sessionWindow: '11:00-15:00 ICT', side: 'BUY', entryPrice: 2600, sl: 2599, tp: 2605, atr: 2, spread: 0, openedAt: baseMs - 60_000 },
        { id: 's2', marketId: 'XAUUSD', planId: 'M1_MICRO_SR', sessionWindow: '11:00-15:00 ICT', side: 'BUY', entryPrice: 2600, sl: 2599, tp: 2605, atr: 2, spread: 0, openedAt: baseMs - 60_000 },
        { id: 's3', marketId: 'XAUUSD', planId: 'M1_MICRO_SR', sessionWindow: '11:00-15:00 ICT', side: 'BUY', entryPrice: 2600, sl: 2599, tp: 2605, atr: 2, spread: 0, openedAt: baseMs - 60_000 }
      ],
      totalSettled: 0, wins: 0, losses: 0, netPnlUsd: 0, promotedChallengers: [], byMarket: {}, lastUpdatedAt: 0
    },
    brainBuckets: []
  };

  stepShadowLab(ledger, { marketId: 'XAUUSD', candles, livePrice: 2598, spread: 0, nowMs: baseMs });
  const b = ledger.brainBuckets.find((x) => x.planId === 'SHADOW:M1_MICRO_SR');
  assert.ok(b, 'ต้องบันทึกถัง SHADOW:M1_MICRO_SR');
  assert.equal(b.bucketKey, 'XAUUSD__SHADOW:M1_MICRO_SR__11:00-15:00 ICT');
  assert.equal(b.quarantined, 1);
  assert.equal(b.quarantinedUntil, baseMs + 60 * 60_000);
  assert.equal(b.updatedAt, baseMs);
});

test('hubTrader และ eaTrader มีเมธอด stop() ที่เคลียร์ Timer ได้ไม่ค้าง', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'telmenty-stop-'));
  try {
    const hub = createHubTrader({
      home,
      os: { freemem: () => 4e9, cpus: () => [{ times: { idle: 1, user: 0, nice: 0, sys: 0, irq: 0 } }], hostname: () => 'test' },
      safeStorage: { isEncryptionAvailable: () => false },
      fetchSync: async () => ({ ok: false }),
      isAdmin: () => false,
      getDeviceId: async () => 'dev_test',
      appVersion: '2.353.0',
      listBrokers: () => [],
      provisionMt5: async () => ({ ok: false }),
      createEngine: () => ({ stopLoop() {} }),
      getMt5Auth: async () => ({}),
      bridge: {},
      stopDaemon: () => {},
      killProfileMt5: async () => {}
    });
    assert.equal(typeof hub.stop, 'function');
    hub.start();
    hub.stop();

    const ea = createEaTrader({
      home,
      os: { hostname: () => 'test' },
      safeStorage: { isEncryptionAvailable: () => false },
      fetchSync: async () => ({ ok: false }),
      fetchFile: async () => ({ ok: false }),
      isAdmin: () => false,
      getDeviceId: async () => 'dev_test',
      appVersion: '2.353.0',
      listBrokers: () => [],
      sourceExeForBroker: () => '',
      anySourceExe: () => '',
      bridge: {},
      stopDaemon: () => {},
      listPids: async () => []
    });
    assert.equal(typeof ea.stop, 'function');
    ea.start();
    ea.stop();
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});
