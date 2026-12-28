import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');

test('Round 14: syncCloudBrain replaces stale local buckets with D1 Single Source of Truth', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'telmenty-r14-'));
  let seedCalled = false;
  try {
    const engine = new AutoTradingEngine({
      dataDir: tmpDir,
      fetchCloudBrain: async () => ({
        ok: true,
        buckets: {
          'XAUUSD|M1_ENGULF_BOUNCE|15:00-19:00 ICT': {
            marketId: 'XAUUSD',
            planId: 'M1_ENGULF_BOUNCE',
            sessionWindow: '15:00-19:00 ICT',
            trades: 2,
            wins: 2,
            winRate: 100,
            netPnlUsd: 0.58,
            updatedAt: new Date().toISOString()
          }
        }
      }),
      seedCloudBrain: async () => {
        seedCalled = true;
      }
    });

    // จำลองไฟล์เครื่องเก่าที่มีถังผี 66 ไม้ และถังเก่าที่ถูกลบออกจาก D1 แล้ว
    engine.aiMemory = {
      bundledVersion: '2.362.0',
      buckets: {
        'XAUUSD|M1_ENGULF_BOUNCE|15:00-19:00 ICT': {
          marketId: 'XAUUSD',
          planId: 'M1_ENGULF_BOUNCE',
          sessionWindow: '15:00-19:00 ICT',
          trades: 66,
          wins: 52,
          winRate: 78.4,
          netPnlUsd: 476.34
        },
        'XAUUSD|PLAN_A_FRACTALS|15:00-19:00 ICT': {
          marketId: 'XAUUSD',
          planId: 'PLAN_A_FRACTALS',
          sessionWindow: '15:00-19:00 ICT',
          trades: 52,
          wins: 26,
          winRate: 50.6,
          netPnlUsd: 10.26
        }
      }
    };

    const res = await engine.syncCloudBrain();
    assert.equal(res.ok, true);
    assert.equal(res.replaced, true);
    assert.equal(res.total, 1);
    assert.equal(seedCalled, false);
    assert.equal(engine.aiMemory.buckets['XAUUSD|M1_ENGULF_BOUNCE|15:00-19:00 ICT'].trades, 2);
    assert.equal(engine.aiMemory.buckets['XAUUSD|PLAN_A_FRACTALS|15:00-19:00 ICT'], undefined);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('Round 14: syncCloudBrain clears local buckets when D1 is empty and never auto-seeds stale data back', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'telmenty-r14-empty-'));
  let seedCalled = false;
  try {
    const engine = new AutoTradingEngine({
      dataDir: tmpDir,
      fetchCloudBrain: async () => ({ ok: true, buckets: {} }),
      seedCloudBrain: async () => {
        seedCalled = true;
      }
    });
    engine.aiMemory = {
      buckets: {
        'XAUUSD|M1_ENGULF_BOUNCE|15:00-19:00 ICT': { trades: 66, netPnlUsd: 476.34 }
      }
    };
    const res = await engine.syncCloudBrain();
    assert.equal(res.ok, true);
    assert.equal(res.total, 0);
    assert.equal(seedCalled, false);
    assert.deepEqual(engine.aiMemory.buckets, {});
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('Round 14: syncCloudBrain keeps offline local cache when D1 fetch fails', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'telmenty-r14-offline-'));
  try {
    const engine = new AutoTradingEngine({
      dataDir: tmpDir,
      fetchCloudBrain: async () => ({ ok: false })
    });
    engine.aiMemory = {
      buckets: {
        'XAUUSD|M1_ENGULF_BOUNCE|15:00-19:00 ICT': { trades: 5, netPnlUsd: 3.2 }
      }
    };
    const res = await engine.syncCloudBrain();
    assert.equal(res.ok, false);
    assert.equal(engine.aiMemory.buckets['XAUUSD|M1_ENGULF_BOUNCE|15:00-19:00 ICT'].trades, 5);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});
