// v2.231.0 — หน้าเทรดต้องได้ MT5 ของโบรกเกอร์ตัวเองเท่านั้น (16 ธ.ค. 2026 ผู้ใช้สั่ง) ไม่ดาวน์โหลดหรือรันตัวติดตั้งจริง
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const P = require('../electron/mt5Profile.cjs');
const { BROKER_MT5_CATALOG: catalog } = require('../electron/mt5Bridge.cjs');
const mainSrc = fs.readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8');

const EX = 'C:\\Program Files\\MetaTrader 5 EXNESS\\terminal64.exe';
const XM = 'C:\\Program Files\\XM Global MT5\\terminal64.exe';
const installed = [EX, XM];
const findBroker = (key) => installed.find((exe) => catalog[key].folderKeywords.some((kw) => path.win32.basename(path.win32.dirname(exe)).toLowerCase().includes(kw))) || '';
const source = (profile, list = installed) => P.resolveBrokerSource({
  profile, catalog, findBroker, listInstalled: () => list, findAny: () => list[0] || ''
});

test('CXM does not match the Exness folder', () => {
  assert.equal(findBroker('cxm'), '');
  assert.equal(source({ brokerId: 'cxm', brokerLabel: catalog.cxm.label }), '');
});

test('a broker that is not installed gets nothing instead of another broker terminal', () => {
  for (const id of ['fbs', 'pepperstone', 'icmarkets', 'vantage', 'mhmarkets']) {
    assert.equal(source({ brokerId: id, brokerLabel: catalog[id].label }), '', id);
  }
  assert.equal(source({ brokerId: 'somebroker', brokerLabel: 'Some Broker' }), '');
});

test('installed brokers still resolve to their own terminal', () => {
  assert.equal(source({ brokerId: 'exness' }), EX);
  assert.equal(source({ brokerId: 'xm' }), XM);
});

test('pages created before v2.231 are matched by their catalog label', () => {
  assert.equal(source({ brokerLabel: 'XM Global (Official MT5)' }), XM);
  assert.equal(source({ brokerLabel: 'FBS (Official MT5)' }), '');
});

test('only a Global MT5 page may use any installed terminal', () => {
  assert.equal(source({ brokerId: 'global' }), EX);
  assert.equal(source({ brokerLabel: 'Global MT5' }), EX);
});

test('a deleted page gets no source at all, not the Global default', () => {
  assert.equal(source(null), '');
});

test('an "(Installed)" choice needs the exact folder name', () => {
  assert.equal(source({ brokerId: 'xm global mt5', brokerLabel: 'XM Global MT5 (Installed)' }), XM);
  assert.equal(source({ brokerId: 'xm glob', brokerLabel: 'XM Glob (Installed)' }), '');
});

test('after a slow Install the next call copies the right terminal in', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-231-'));
  const installs = [];
  let brokerExe = '';
  const profile = { id: 'prof_x', brokerId: 'fbs', brokerLabel: catalog.fbs.label };
  const ctx = {
    os: { homedir: () => home }, fsSync: fs, mt5Profile: { ...P, listInstalledTerminals: () => [] },
    BROKER_MT5_CATALOG: catalog,
    findBrokerMt5TerminalPath: () => brokerExe,
    findMt5TerminalPath: () => { throw new Error('a broker page must not look for any terminal'); },
    downloadAndInstallBrokerMt5: async (key) => { installs.push(key); return { ok: false }; },
    readTradingProfilesStore: async () => ({ profiles: [profile] }),
    normalizeProfileId: (x) => x,
    logAppError: (scope, err) => { throw err; }
  };
  try {
    vm.createContext(ctx);
    vm.runInContext(mainSrc.slice(mainSrc.indexOf('async function readProfileRecord'), mainSrc.indexOf('/** หน้าเทรดเสริมที่ได้ MT5 ของโบรกเกอร์อื่น')), ctx);
    const own = await ctx.ensureIsolatedProfileMt5Path('prof_x', 'fbs');
    assert.deepEqual(installs, ['fbs']);
    assert.ok(!fs.existsSync(own), 'timed out install must leave the page without a terminal');
    assert.match((await ctx.provisionMt5ForProfile('prof_x')).error, /ยังไม่พบ MT5 ของ FBS/);

    const dir = path.join(home, 'FBS MetaTrader 5');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'terminal64.exe'), 'exe-fbs');
    brokerExe = path.join(dir, 'terminal64.exe');
    await ctx.ensureIsolatedProfileMt5Path('prof_x');
    assert.equal(fs.readFileSync(own, 'utf8'), 'exe-fbs');
    assert.deepEqual(installs, ['fbs'], 'background calls never start an installer');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// v2.272.0: ตัวติดตั้งกลางต้องลงโฟลเดอร์ชื่อโบรก ไม่งั้นโปรแกรมหาไม่เจอ (19 ธ.ค. 2026 ผู้ใช้สั่ง)
test('every broker on the shared installer gets a folder that its own lookup finds', () => {
  const { brokerInstallArgs } = require('../electron/mt5Bridge.cjs');
  const shared = catalog.global.installerUrl;
  for (const entry of Object.values(catalog)) {
    const args = brokerInstallArgs(entry);
    assert.equal(args[0], '/auto', entry.id);
    if (entry.id === 'global' || entry.installerUrl !== shared) { assert.equal(args.length, 1, entry.id); continue; }
    const folder = path.win32.basename(args[1].slice('/path:"'.length, -1)).toLowerCase();
    assert.ok(entry.folderKeywords.some((kw) => folder.includes(kw)), `${entry.id}: ${folder}`);
    assert.notEqual(folder, 'metatrader 5');
  }
  assert.match(brokerInstallArgs(catalog.interstellar)[1], /Interstellar MT5"$/);
});
