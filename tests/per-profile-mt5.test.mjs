// v2.223.0 — MT5 แยกต่อหน้าเทรด (16 ธ.ค. 2026 ผู้ใช้สั่ง) ใช้โฟลเดอร์ชั่วคราว ไม่แตะ MT5 หรือบัญชีจริง
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const P = require('../electron/mt5Profile.cjs');
const { OrderManagerService } = require('../electron/orderManager.cjs');
const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');
const mainSrc = fs.readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8');

function sandbox() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-223-'));
  const install = (name, body) => {
    const dir = path.join(home, 'ProgramFiles', name);
    fs.mkdirSync(path.join(dir, 'Config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'terminal64.exe'), body);
    fs.writeFileSync(path.join(dir, 'Config', 'servers.dat'), `${body}-servers`);
    fs.writeFileSync(path.join(dir, 'Config', 'accounts.dat'), 'saved-login');
    return path.join(dir, 'terminal64.exe');
  };
  return { home, install, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) };
}

test('each trading page gets its own terminal, without the source account file', async () => {
  const s = sandbox();
  try {
    const src = s.install('MT5 A', 'exe-a');
    const a = await P.provisionProfileMt5({ home: s.home, profileId: 'prof_a', sourceExe: src });
    const b = await P.provisionProfileMt5({ home: s.home, profileId: 'prof_b', sourceExe: src });
    assert.ok(a.ok && b.ok);
    assert.notEqual(a.path, b.path);
    assert.equal(a.path, P.getOwnTerminalPath(s.home, 'prof_a'));
    assert.ok(fs.existsSync(path.join(path.dirname(a.path), 'Config', 'servers.dat')));
    assert.ok(!fs.existsSync(path.join(path.dirname(a.path), 'Config', 'accounts.dat')));
  } finally { s.cleanup(); }
});

test('an existing page terminal is not replaced by the install button', async () => {
  const s = sandbox();
  try {
    await P.provisionProfileMt5({ home: s.home, profileId: 'prof_a', sourceExe: s.install('MT5 A', 'exe-a') });
    const again = await P.provisionProfileMt5({ home: s.home, profileId: 'prof_a', sourceExe: s.install('MT5 B', 'exe-b') });
    assert.equal(again.copied, false);
    assert.equal(fs.readFileSync(again.path, 'utf8'), 'exe-a');
  } finally { s.cleanup(); }
});

test('choosing a broker terminal copies it into the page folder and keeps the page path', async () => {
  const s = sandbox();
  try {
    await P.provisionProfileMt5({ home: s.home, profileId: 'prof_a', sourceExe: s.install('MT5 A', 'exe-a') });
    const xm = s.install('XM MT5', 'exe-xm');
    const res = await P.resolvePathForSave({ home: s.home, profileId: 'prof_a', requestedPath: xm });
    assert.ok(res.ok);
    assert.equal(res.path, P.getOwnTerminalPath(s.home, 'prof_a'));
    assert.equal(fs.readFileSync(res.path, 'utf8'), 'exe-xm');
    assert.equal(fs.readFileSync(xm, 'utf8'), 'exe-xm');
  } finally { s.cleanup(); }
});

test('no page can save the terminal that belongs to another page', async () => {
  const s = sandbox();
  try {
    const a = await P.provisionProfileMt5({ home: s.home, profileId: 'prof_a', sourceExe: s.install('MT5 A', 'exe-a') });
    assert.equal((await P.resolvePathForSave({ home: s.home, profileId: 'default', requestedPath: a.path })).ok, false);
    assert.equal((await P.resolvePathForSave({ home: s.home, profileId: 'prof_b', requestedPath: a.path })).ok, false);
    assert.equal((await P.resolvePathForSave({ home: s.home, profileId: 'default', requestedPath: a.path.toUpperCase() })).ok, false);
  } finally { s.cleanup(); }
});

test('only terminal64.exe can be imported; a missing source reports NO_SOURCE', async () => {
  const s = sandbox();
  try {
    assert.equal((await P.resolvePathForSave({ home: s.home, profileId: 'prof_a', requestedPath: path.join(s.home, 'evil.exe') })).ok, false);
    assert.equal((await P.provisionProfileMt5({ home: s.home, profileId: 'prof_a' })).code, 'NO_SOURCE');
  } finally { s.cleanup(); }
});

test('source terminal is matched to the page broker when one is installed', () => {
  const ex = 'C:\\Program Files\\MetaTrader 5 EXNESS\\terminal64.exe';
  const xm = 'C:\\Program Files\\XM Global MT5\\terminal64.exe';
  assert.equal(P.pickSourceTerminal('XM', [ex, xm], ex), xm);
  assert.equal(P.pickSourceTerminal('Exness', [xm, ex], xm), ex);
  assert.equal(P.pickSourceTerminal('Pepperstone', [ex, xm], ex), ex);
});

test('vault writes keep the previous file as .bak', async () => {
  const s = sandbox();
  try {
    const file = path.join(s.home, 'v', 'mt5-vault.json');
    await P.writeVaultFile(file, { login: '111' });
    await P.writeVaultFile(file, { path: 'x' });
    assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8')), { login: '111' });
  } finally { s.cleanup(); }
});

test('install handler writes only the vault of the page that pressed the button', () => {
  const start = mainSrc.indexOf("ipcMain.handle('trading:autoSetupMt5'");
  const body = mainSrc.slice(start, mainSrc.indexOf('\nipcMain.handle(', start + 10));
  assert.match(body, /const pid = activeTradingProfileId;/);
  assert.match(body, /readMt5VaultRaw\(pid\)/);
  assert.match(body, /ensureTradingEngine\(pid\)/);
  assert.doesNotMatch(body, /MT5_VAULT_FILE/);
  assert.doesNotMatch(mainSrc, /writeMt5VaultRaw/);
});

test('web commands are pinned to the main account and startup resumes configured pages', () => {
  assert.match(mainSrc, /const om = ensureOrderManager\('default'\);/);
  assert.match(mainSrc, /getMt5Auth: \(\) => getDecryptedMt5Auth\(pid\),\s*getEngine: \(\) => ensureTradingEngine\(pid\)/);
  assert.match(mainSrc, /resumeConfiguredProfileEngines\(profStore\)/);
});

test('an SL preview made on one page cannot be applied from another page', async () => {
  const s = sandbox();
  try {
    const make = (name) => new OrderManagerService({ dataDir: path.join(s.home, name), getEngine: () => ({}) });
    const a = make('a');
    const b = make('b');
    a.previews.set('pv-1', { market: 'XAUUSD', expiresAt: Date.now() + 60_000 });
    assert.equal((await b.applySlFromPreview('pv-1')).code, 'PREVIEW_EXPIRED');
  } finally { s.cleanup(); }
});

test('a page without a login still reports whether MT5 is installed', async () => {
  const s = sandbox();
  try {
    const exe = s.install('MT5 A', 'exe-a');
    const eng = new AutoTradingEngine({
      dataDir: path.join(s.home, 'data'),
      getMt5Auth: async () => ({ profileId: 'prof_a', path: exe, login: '' })
    });
    const st = await eng.refreshMt5Health();
    assert.equal(st.connected, false);
    assert.equal(st.mt5Installed, true);
    assert.equal(st.mt5Path, exe);
    assert.equal(typeof st.pythonPkgInstalled, 'boolean');
  } finally { s.cleanup(); }
});

test('recovery ledger backup is written inside the page data folder', () => {
  const s = sandbox();
  try {
    const dir = path.join(s.home, 'page-a');
    const eng = new AutoTradingEngine({ dataDir: dir });
    eng.saveRecoveryLedgerFile();
    assert.ok(fs.existsSync(path.join(dir, 'recovery-ledger.json')));
  } finally { s.cleanup(); }
});

// v2.273.0: รายชื่อ Server ที่ Admin ค้นเพิ่มใน MT5 ต้นฉบับต้องตามไปที่ MT5 ของลูกค้า (19 ธ.ค. 2026 ผู้ใช้แจ้ง)
test('a new profile gets the server list the source terminal learned in AppData', async () => {
  const fsx = await import('node:fs');
  const osx = await import('node:os');
  const px = await import('node:path');
  const { createRequire } = await import('node:module');
  const P = createRequire(import.meta.url)('../electron/mt5Profile.cjs');
  const root = fsx.mkdtempSync(px.join(osx.tmpdir(), 'tm-srv-'));
  const src = px.join(root, 'Interstellar MT5');
  const appData = px.join(root, 'appdata');
  const data = px.join(appData, 'MetaQuotes', 'Terminal', 'ABC');
  fsx.mkdirSync(px.join(src, 'Config'), { recursive: true });
  fsx.mkdirSync(px.join(data, 'config'), { recursive: true });
  fsx.writeFileSync(px.join(src, 'terminal64.exe'), 'exe');
  fsx.writeFileSync(px.join(src, 'Config', 'servers.dat'), 'generic');
  fsx.writeFileSync(px.join(data, 'origin.txt'), '\ufeff' + src, 'utf16le');
  fsx.writeFileSync(px.join(data, 'config', 'servers.dat'), 'with-interstellar');
  fsx.writeFileSync(px.join(data, 'config', 'accounts.dat'), 'secret');
  const res = await P.provisionProfileMt5({ home: px.join(root, 'home'), profileId: 'hub_test', sourceExe: px.join(src, 'terminal64.exe'), appData });
  assert.equal(res.ok, true);
  const config = px.join(px.dirname(res.path), 'Config');
  assert.equal(fsx.readFileSync(px.join(config, 'servers.dat'), 'utf8'), 'with-interstellar');
  assert.equal(fsx.existsSync(px.join(config, 'accounts.dat')), false);
  fsx.rmSync(root, { recursive: true, force: true });
});
