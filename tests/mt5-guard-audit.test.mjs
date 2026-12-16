// v2.235.0 — บั๊กที่เจอตอนตรวจ v2.234 ตามคู่มือ Pre-Merge Audit (16 ธ.ค. 2026 ผู้ใช้สั่ง) ใช้โฟลเดอร์จำลอง ไม่แตะ MT5 จริง
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const G = require('../electron/mt5BrandGuard.cjs');
const P = require('../electron/mt5Profile.cjs');
const { BROKER_MT5_CATALOG: catalog } = require('../electron/mt5Bridge.cjs');
const mainSrc = fs.readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8');

test('A: a repair that dies after terminal.lic was copied stays blocked until it really finishes', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-235-'));
  const make = (dir, brand) => {
    fs.mkdirSync(path.join(dir, 'Config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'terminal64.exe'), `exe-${brand}`);
    fs.writeFileSync(path.join(dir, 'Config', 'terminal.lic'), `lic-${brand}`);
    return path.join(dir, 'terminal64.exe');
  };
  const xm = make(path.join(home, 'XM Global MT5'), 'xm');
  const fbs = make(path.join(home, 'FBS MetaTrader 5'), 'fbs');
  const own = make(path.dirname(P.getOwnTerminalPath(home, 'prof_x')), 'fbs');
  let clock = 1_000_000;
  const run = G.createBrandGuard({
    home, now: () => clock, sleep: async () => {}, stopDaemon: () => {},
    listPids: async () => [], kill: async () => {},
    resolveExpectedSource: async () => xm, listInstalled: () => [fbs, xm]
  });
  const orig = fs.promises.copyFile;
  fs.promises.copyFile = async (from, to) => {
    if (from === xm) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    return orig(from, to);
  };
  try {
    assert.equal((await run('prof_x')).ok, false);
    assert.equal(fs.readFileSync(path.join(path.dirname(own), 'Config', 'terminal.lic'), 'utf8'), 'lic-xm');
    clock += 5_000;
    assert.equal((await run('prof_x')).ok, false, 'inside the cooldown');
    clock += 60_000;
    assert.equal((await run('prof_x')).ok, false, 'after the cooldown, exe still the old one');
    fs.promises.copyFile = orig;
    clock += 60_000;
    assert.deepEqual(await run('prof_x'), { ok: true, healed: true });
    assert.equal(fs.readFileSync(own, 'utf8'), 'exe-xm');
    assert.deepEqual(await run('prof_x'), { ok: true });
  } finally {
    fs.promises.copyFile = orig;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('B: a server name that merely contains a broker word is not that broker', () => {
  const asked = [];
  const find = (key) => { asked.push(key); return `exe:${key}`; };
  for (const s of ['MaxMarkets-Live', 'TaxiFX-Demo', 'CapitalPointTrading-Live', 'SomeBroker-Real', '']) {
    assert.equal(P.findSourceForServer(s, catalog, find), '', s);
  }
  assert.deepEqual(asked, []);
  assert.equal(P.findSourceForServer('XMGlobal-MT5 10', catalog, find), 'exe:xm');
  assert.equal(P.findSourceForServer('Exness-MT5Real8', catalog, find), 'exe:exness');
  assert.equal(P.findSourceForServer('FBS-Real', catalog, find), 'exe:fbs');
  assert.equal(P.findSourceForServer('ICMarketsSC-MT5', catalog, find), 'exe:icmarkets');
});

test('B: the repair uses the strict matcher for Global pages', () => {
  assert.match(mainSrc, /findSourceForServer\(server, BROKER_MT5_CATALOG, findBrokerMt5TerminalPath\)/);
  assert.doesNotMatch(mainSrc, /return server \? findBrokerMt5TerminalPath\(server\)/);
});

test('C: a typed broker name resolves to the installed broker it names', () => {
  const resolve = (label) => P.resolveBrokerSource({
    profile: { brokerId: label.toLowerCase().replace(/[^a-z0-9]/g, ''), brokerLabel: label },
    catalog, findBroker: (key) => `exe:${key}`, listInstalled: () => [], findAny: () => 'exe:any'
  });
  assert.equal(resolve('XM Global'), 'exe:xm');
  assert.equal(resolve('XM Global MT5'), 'exe:xm');
  assert.equal(resolve('Exness MT5'), 'exe:exness');
  assert.equal(resolve('IC Markets'), 'exe:icmarkets');
  assert.equal(resolve('MaxMarkets'), '');
  assert.equal(resolve('Some Broker'), '');
});
