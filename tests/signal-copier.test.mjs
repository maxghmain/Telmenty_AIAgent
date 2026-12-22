// สัญญาณกลาง: เปิด เลื่อน SL ปิดตาม และกรณีที่ห้ามทำ (20 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28] ใช้ MT5 จำลอง
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createSignalCopier } = require('../electron/signalCopier.cjs');

function world() {
  const w = { clock: 1000, master: { ok: true, login: '1', positions: [] }, mine: [], orders: [], records: [] };
  w.copier = createSignalCopier({
    now: () => w.clock,
    readMaster: async () => w.master,
    bridge: {
      snapshot: async () => ({ ok: true, positions: w.mine }),
      open: async (market, side, lot, sl, tp) => {
        w.orders.push({ market, side, lot });
        w.mine.push({ ticket: 500 + w.orders.length, symbol: market, priceOpen: 101, priceCurrent: 101, profit: 0, sl, tp });
        return { ok: true, ticket: 500 + w.orders.length, price: 101, sl, tp };
      },
      modify: async (ticket, sl, tp) => { Object.assign(w.mine.find((p) => p.ticket === ticket), { sl, tp }); return { ok: true }; },
      close: async (ticket) => { w.mine = w.mine.filter((p) => p.ticket !== ticket); return { ok: true }; },
      closedInfo: async () => ({ ok: true, closePrice: 103, netProfit: 2 })
    }
  });
  w.rec = {};
  w.step = async (patch = {}) => {
    await w.copier.observe();
    await w.copier.sync(w.rec, { auth: {}, accountLogin: '2', following: true, lot: 0.02, markets: ['XAUUSD'], record: (o) => w.records.push(o), ...patch });
    w.clock += 6000;
  };
  return w;
}
const pos = (ticket, extra = {}) => ({ ticket, symbol: 'XAUUSDm', side: 'BUY', priceOpen: 100, sl: 95, tp: 110, magic: 20261130, ...extra });

test('a new bot trade is copied once with the same distances, followed and closed', async () => {
  const w = world();
  await w.step();
  w.master.positions = [pos(7)];
  await w.step();
  assert.deepEqual(w.orders, [{ market: 'XAUUSD', side: 'BUY', lot: 0.02 }]);
  assert.deepEqual([w.mine[0].sl, w.mine[0].tp], [96, 111]);
  w.master.positions = [pos(7, { sl: 100 })];
  await w.step();
  assert.equal(w.mine[0].sl, 101);
  w.master.positions = [];
  await w.step({ following: false });
  assert.equal(w.mine.length, 0);
  assert.equal(w.records[0].pnlUsd, 2);
  assert.equal(w.orders.length, 1);
});

test('old trades, manual trades, blocked pairs and the admin account itself are not copied', async () => {
  const w = world();
  w.master.positions = [pos(1)];
  await w.step();
  await w.step();
  w.master.positions = [pos(1), pos(2, { magic: 0 }), pos(3, { symbol: 'BTCUSD' })];
  await w.step();
  w.master.positions = [pos(1), pos(4)];
  await w.step({ accountLogin: '1' });
  w.master.positions = [pos(1), pos(5)];
  await w.step({ following: false });
  assert.equal(w.orders.length, 0);
});

test('a failed read of the admin account never closes copies', async () => {
  const w = world();
  await w.step();
  w.master.positions = [pos(7)];
  await w.step();
  w.master = { ok: false };
  await w.step();
  w.master = { ok: true, login: '9', positions: [] };
  await w.step();
  assert.equal(w.mine.length, 1);
});

test('an order sent together with the admin is linked to the admin ticket and followed', async () => {
  const w = world();
  await w.step();
  const key = w.copier.begin({ symbol: 'XAUUSD', side: 'BUY', sl: 95, tp: 110 });
  await w.copier.openIntent(w.rec, key, { auth: {}, accountLogin: '2', following: true, lot: 0.02, markets: ['XAUUSD'] });
  assert.equal(w.orders.length, 1);
  w.master.positions = [pos(7)];
  await w.step(); // admin result not back yet: no second order
  w.copier.settle(key, { ok: true, ticket: 7 });
  await w.step();
  assert.equal(w.orders.length, 1);
  assert.deepEqual([w.mine[0].sl, w.mine[0].tp], [96, 111]);
  w.master.positions = [];
  await w.step();
  assert.equal(w.mine.length, 0);
});

test('when the admin order fails the orders sent with it are closed', async () => {
  const w = world();
  await w.step();
  const key = w.copier.begin({ symbol: 'XAUUSD', side: 'BUY', sl: 95, tp: 110 });
  await w.copier.openIntent(w.rec, key, { auth: {}, accountLogin: '2', following: true, lot: 0.02, markets: ['XAUUSD'] });
  w.copier.settle(key, { ok: false });
  await w.step();
  assert.equal(w.mine.length, 0);
  assert.equal(w.records.length, 1);
});

// v2.300.0: ภาพสัญญาณที่ส่งผ่านเว็บ (22 ธ.ค. 2026 ผู้ใช้สั่ง)
test('relayed snapshots: stale or empty ones are rejected, fresh ones are accepted', () => {
  const { remoteMasterSnapshot, relayPositions } = require('../electron/signalCopier.cjs');
  const p = { ticket: 1, symbol: 'XAUUSDm', side: 'buy', priceOpen: 10, sl: 9, tp: 12, magic: 20261130 };
  assert.equal(remoteMasterSnapshot(null, 1000).ok, false);
  assert.equal(remoteMasterSnapshot({ login: '', positions: [], baseAt: 1000 }, 1000).ok, false);
  assert.equal(remoteMasterSnapshot({ login: '7', positions: [], baseAt: 1000 }, 1000 + 31_000).ok, false);
  assert.deepEqual(remoteMasterSnapshot({ login: '7', positions: [p], baseAt: 1000 }, 1000 + 29_000), { ok: true, login: '7', positions: [p] });
  assert.deepEqual(relayPositions([p, { ...p, ticket: 2, magic: 5 }, { ...p, ticket: 3, symbol: 'FOO' }]).map((x) => [x.ticket, x.side]), [[1, 'BUY']]);
});
