// v2.234.0 — หน้า XM ที่ได้ไฟล์ MT5 ของ FBS ต้องซ่อมตัวเองได้แม้ MT5 เปิดค้างอยู่ (16 ธ.ค. 2026 ผู้ใช้สั่ง) ใช้โฟลเดอร์จำลอง ไม่แตะ MT5 จริง
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const G = require('../electron/mt5BrandGuard.cjs');
const P = require('../electron/mt5Profile.cjs');
const { runMt5BridgeCommand, sendMt5Order } = require('../electron/mt5Bridge.cjs');

function setup(ownLic = 'lic-fbs') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-234-'));
  const make = (dir, lic) => {
    fs.mkdirSync(path.join(dir, 'Config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'terminal64.exe'), 'same-exe');
    fs.writeFileSync(path.join(dir, 'Config', 'terminal.lic'), lic);
    return path.join(dir, 'terminal64.exe');
  };
  const xm = make(path.join(home, 'XM Global MT5'), 'lic-xm');
  const fbs = make(path.join(home, 'FBS MetaTrader 5'), 'lic-fbs');
  const own = make(path.dirname(P.getOwnTerminalPath(home, 'prof_x')), ownLic);
  fs.writeFileSync(path.join(path.dirname(own), 'Config', 'accounts.dat'), 'saved-login');
  const calls = { stop: 0, killed: [], asked: [] };
  const guard = (over = {}) => G.createBrandGuard({
    home,
    resolveExpectedSource: async () => xm,
    listInstalled: () => [fbs, xm],
    stopDaemon: () => { calls.stop += 1; },
    listPids: async (exe) => { calls.asked.push(exe); return [4242]; },
    kill: async (pid) => { calls.killed.push(pid); },
    sleep: async () => {},
    ...over
  });
  const lic = () => fs.readFileSync(path.join(path.dirname(own), 'Config', 'terminal.lic'), 'utf8');
  return { home, xm, fbs, own, calls, guard, lic, clean: () => fs.rmSync(home, { recursive: true, force: true }) };
}

test('a page holding FBS files is closed and switched to XM, saved login untouched', async () => {
  const t = setup();
  try {
    assert.deepEqual(await t.guard()('prof_x'), { ok: true, healed: true });
    assert.equal(t.lic(), 'lic-xm');
    assert.deepEqual(t.calls.killed, [4242]);
    assert.deepEqual(t.calls.asked, [t.own]);
    assert.equal(fs.readFileSync(path.join(path.dirname(t.own), 'Config', 'accounts.dat'), 'utf8'), 'saved-login');
    assert.equal(fs.readFileSync(path.join(path.dirname(t.fbs), 'Config', 'terminal.lic'), 'utf8'), 'lic-fbs');
  } finally { t.clean(); }
});

test('a correct page is never closed', async () => {
  const t = setup('lic-xm');
  try {
    assert.deepEqual(await t.guard()('prof_x'), { ok: true });
    assert.equal(t.calls.stop, 0);
    assert.deepEqual(t.calls.killed, []);
  } finally { t.clean(); }
});

test('a license that matches no installed broker is left alone', async () => {
  const t = setup('lic-after-live-update');
  try {
    assert.deepEqual(await t.guard()('prof_x'), { ok: true });
    assert.equal(t.lic(), 'lic-after-live-update');
    assert.deepEqual(t.calls.killed, []);
  } finally { t.clean(); }
});

test('nothing happens when the right broker is unknown', async () => {
  const t = setup();
  try {
    assert.deepEqual(await t.guard({ resolveExpectedSource: async () => '' })('prof_x'), { ok: true });
    assert.equal(t.lic(), 'lic-fbs');
  } finally { t.clean(); }
});

test('a failed switch is reported and not retried for 30 seconds', async () => {
  const t = setup();
  const logged = [];
  let clock = 1_000_000;
  const orig = fs.promises.copyFile;
  fs.promises.copyFile = async () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); };
  try {
    const run = t.guard({ now: () => clock, logError: (e) => logged.push(e.message) });
    const first = await run('prof_x');
    assert.equal(first.ok, false);
    assert.match(first.error, /XM Global MT5 ไม่สำเร็จ/);
    assert.equal(logged.length, 1);
    const kills = t.calls.killed.length;
    clock += 5_000;
    assert.equal((await run('prof_x')).ok, false);
    assert.equal(t.calls.killed.length, kills);
  } finally {
    fs.promises.copyFile = orig;
    t.clean();
  }
});

test('simultaneous callers share one repair', async () => {
  const t = setup();
  try {
    const run = t.guard();
    await Promise.all([run('prof_x'), run('prof_x'), run('prof_x')]);
    assert.deepEqual(t.calls.killed, [4242]);
  } finally { t.clean(); }
});

test('no MT5 command is sent while the page still has another broker terminal', async () => {
  const auth = { profileId: 'prof_x', path: 'C:\\nowhere\\terminal64.exe', brokerError: 'wrong broker' };
  assert.deepEqual(await sendMt5Order({ symbol: 'XAUUSD', side: 'BUY', ...auth }), { ok: false, code: 'MT5_WRONG_BROKER', error: 'wrong broker' });
  assert.equal((await runMt5BridgeCommand({ action: 'ping', ...auth })).code, 'MT5_WRONG_BROKER');
});
