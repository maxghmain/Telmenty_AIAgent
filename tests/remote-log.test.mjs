// ทดสอบตัวส่ง Error Log ขึ้น D1 ฝั่งโปรแกรม (22 ธ.ค. 2026) รัน: node --test tests/remote-log.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createRemoteLogger, DEDUPE_MS } = require('../electron/remoteLog.cjs');

test('the same error repeated within 5 minutes is queued once', () => {
  let t = 1000;
  const log = createRemoteLogger({ send: async () => ({ ok: true }), now: () => t, setTimer: () => ({}) });
  assert.equal(log.enqueue('eaTrader:inspect', new Error('boom')), true);
  assert.equal(log.enqueue('eaTrader:inspect', new Error('boom')), false);
  t += DEDUPE_MS + 1;
  assert.equal(log.enqueue('eaTrader:inspect', new Error('boom')), true);
  assert.equal(log.size(), 2);
});

test('flush sends at most 20 entries, keeps the rest, and never carries meta', async () => {
  const sent = [];
  const log = createRemoteLogger({ send: async (b) => { sent.push(b); return { ok: true }; }, setTimer: () => ({}) });
  for (let i = 0; i < 25; i += 1) log.enqueue('s', `m${i}`, i % 2 ? 'WARN' : 'ERROR');
  assert.equal(await log.flush(), 20);
  assert.equal(log.size(), 5);
  assert.deepEqual(Object.keys(sent[0][0]).sort(), ['at', 'detail', 'level', 'message', 'scope']);
  assert.equal(sent[0][1].level, 'WARN');
});

test('a failed send drops the batch and does not throw or loop', async () => {
  const log = createRemoteLogger({ send: async () => { throw new Error('offline'); }, setTimer: () => ({}) });
  log.enqueue('s', 'x');
  assert.equal(await log.flush(), 0);
  assert.equal(log.size(), 0);
  assert.equal(await log.flush(), 0);
});

test('the queue is capped at 100 entries', () => {
  const log = createRemoteLogger({ send: async () => ({ ok: true }), setTimer: () => ({}) });
  for (let i = 0; i < 130; i += 1) log.enqueue('s', `unique ${i}`);
  assert.equal(log.size(), 100);
});

test('meta is sent without secrets, and trace entries keep their level', async () => {
  const { safeMeta } = require('../electron/remoteLog.cjs');
  assert.deepEqual(safeMeta({ marketId: 'BTCUSD', password: 'x', login: '123', apiKey: 'k', nested: { token: 't', side: 'BUY' } }), { marketId: 'BTCUSD', login: '123', nested: { side: 'BUY' } });
  const sent = [];
  const log = createRemoteLogger({ send: async (b) => { sent.push(...b); return { ok: true }; }, setTimer: () => ({}) });
  log.enqueue('trace:app:start', 'app:start', 'TRACE', { version: '2.311.0', credEnc: 'zzz' });
  await log.flush();
  assert.equal(sent[0].level, 'TRACE');
  assert.match(sent[0].detail, /version/);
  assert.ok(!sent[0].detail.includes('zzz'));
});
