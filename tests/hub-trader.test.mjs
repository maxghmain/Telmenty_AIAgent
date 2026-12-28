// ทดสอบ Hub Trader ฝั่งโปรแกรม: ความจุเครื่อง, ถอดรหัสบัญชี, เข้า/ออก Server, คำสั่ง, ตัวล็อก Demo ใน bridge (17 ธ.ค. 2026 ผู้ใช้สั่ง)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';

const require = createRequire(import.meta.url);
const { createHubTrader, computeCapacity, decryptCredential, profileIdForSession } = require('../electron/hubTrader.cjs');

const GB = 1024 ** 3;
const SID = 'a'.repeat(32);
const PID = profileIdForSession(SID);
const CRED = { login: '123456', password: 'demo-pass', server: 'XM-Demo' };

/** เข้ารหัสแบบเดียวกับที่เบราว์เซอร์ทำ (WebCrypto) */
async function browserEncrypt(spkiB64, userId, cred) {
  const s = webcrypto.subtle;
  const rsa = await s.importKey('spki', Buffer.from(spkiB64, 'base64'), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const raw = webcrypto.getRandomValues(new Uint8Array(32));
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const aes = await s.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const ct = await s.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(userId) }, aes, new TextEncoder().encode(JSON.stringify(cred)));
  const k = await s.encrypt({ name: 'RSA-OAEP' }, rsa, raw);
  const b64 = (b) => Buffer.from(b).toString('base64');
  return JSON.stringify({ k: b64(k), iv: b64(iv), ct: b64(ct) });
}

const ADMIN_SID = 'b'.repeat(32);

function setup(t, { admin = true, health = { ok: true }, snapshot = {}, killFails = false, freeBytes = 8 * GB, onProvision = () => {}, master = { ok: false }, adminLogins = [] } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-test-'));
  const calls = { sync: [], closed: [], cancelled: [], sl: [], started: 0, stopped: 0, killed: [], engines: [] };
  let response = { ok: true, sessions: [], commands: [] };
  const live = { ok: true, balance: 1000, equity: 1000, currency: 'USD', positions: [], pendingOrders: [], ...snapshot };
  const hub = createHubTrader({
    retryDelayMs: 0,
    home,
    os: { freemem: () => freeBytes, cpus: () => [], hostname: () => 'test-pc' },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`enc:${Buffer.from(s).toString('base64')}`),
      decryptString: (b) => Buffer.from(b.toString().slice(4), 'base64').toString()
    },
    fetchSync: async (body) => {
      calls.sync.push(JSON.parse(JSON.stringify(body)));
      const out = response;
      response = { ...response, commands: [] };
      return out;
    },
    isAdmin: () => admin,
    getDeviceId: async () => 'device-test',
    appVersion: 'test',
    listBrokers: () => ['XM'],
    provisionMt5: async (pid) => {
      const p = path.join(home, '.telmenty', 'trading', 'profiles', pid, 'mt5', 'terminal64.exe');
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, 'stub');
      onProvision(path.dirname(p));
      return { ok: true, path: p };
    },
    adminLogins: async () => adminLogins,
    createEngine: () => {
      const st = { isRunning: false, enabledMarkets: [], minLot: 0.01, maxLot: 0.01, mt5Status: health };
      const eng = {
        initialized: false,
        ledger: { autoEnabled: true },
        async ensureInitialized() { this.initialized = true; },
        getState: () => st,
        async setStrategyConfig({ minLot, maxLot }) { st.minLot = minLot; st.maxLot = maxLot; },
        async setEnabledMarkets(m) { st.enabledMarkets = m; },
        async setBlockedMarkets(m) { st.blockedMarkets = m; },
        async setExecutionMode() {},
        async refreshMt5Health() { return health; },
        loopActive: false,
        isOrderManagerCategory: () => false,
        pushActivity(type, market, message) { (calls.activity = calls.activity || []).push({ type, message }); },
        startLoop() { if (this.loopActive) return; this.loopActive = true; st.isRunning = true; this.ledger.autoEnabled = true; calls.started += 1; },
        stopLoop({ preserveAutoEnabled = false } = {}) { this.loopActive = false; st.isRunning = false; if (!preserveAutoEnabled) this.ledger.autoEnabled = false; calls.stopped += 1; }
      };
      calls.engines.push(eng);
      return eng;
    },
    getMt5Auth: async (pid) => ({ profileId: pid }),
    bridge: {
      snapshot: async (auth) => JSON.parse(JSON.stringify(auth?.profileId === profileIdForSession(ADMIN_SID) ? master : live)),
      close: async (ticket) => { calls.closed.push(ticket); live.positions = live.positions.filter((p) => p.ticket !== ticket); return { ok: true }; },
      cancel: async (ticket) => { calls.cancelled.push(ticket); live.pendingOrders = live.pendingOrders.filter((p) => p.ticket !== ticket); return { ok: true }; },
      setSl: async (ticket, price) => { calls.sl.push([ticket, price]); return { ok: true }; },
      open: async (market, side, lot, sl, tp) => { live.positions.push({ ticket: 900, symbol: market, priceOpen: 100, sl, tp, profit: 0, magic: 20261130 }); return { ok: true, ticket: 900, price: 100, sl, tp }; },
      modify: async () => ({ ok: true }),
      closedInfo: async () => ({ ok: true, closePrice: 101, netProfit: 1 })
    },
    stopDaemon: () => {},
    killProfileMt5: async (pid) => {
      calls.killed.push(pid);
      if (killFails) throw new Error('EBUSY terminal64.exe');
    }
  });
  t.after(async () => {
    await hub.setEnabled(false).catch(() => {});
    fs.rmSync(home, { recursive: true, force: true });
  });
  const step = async (patch) => {
    if (patch) response = { ok: true, sessions: [], commands: [], ...patch };
    await hub.tick();
    await hub._idle();
  };
  const remote = async (status) => ({
    id: SID, userId: 'alice', username: 'alice', broker: 'XM', status,
    credEnc: await browserEncrypt(calls.sync[0].publicKey, 'alice', CRED)
  });
  const joinReady = async () => {
    await hub.setEnabled(true);
    await step({ sessions: [await remote('PENDING')] });
    await step({ sessions: [{ ...(await remote('READY')), credEnc: '' }] });
  };
  return { home, hub, calls, live, step, remote, joinReady };
}

const profileDir = (home) => path.join(home, '.telmenty', 'trading', 'profiles', PID);
const reports = (calls) => calls.sync.flatMap((b) => b.sessions.map((s) => s.status));

test('capacity grows with free RAM and has no fixed user cap', () => {
  assert.deepEqual(computeCapacity({ freeBytes: 0.5 * GB, cpuPct: 10, startingCount: 0 }), { left: 0, reason: 'RAM' });
  assert.deepEqual(computeCapacity({ freeBytes: 2.8 * GB, cpuPct: 10, startingCount: 0 }), { left: 10, reason: '' });
  assert.ok(computeCapacity({ freeBytes: 128 * GB, cpuPct: 10, startingCount: 0 }).left > 600);
});

test('a busy CPU reports the server as full, with the reason', () => {
  assert.deepEqual(computeCapacity({ freeBytes: 64 * GB, cpuPct: 90, startingCount: 0 }), { left: 0, reason: 'CPU' });
});

test('sessions that are still starting hold their slot', () => {
  assert.equal(computeCapacity({ freeBytes: 2.8 * GB, cpuPct: 10, startingCount: 2 }).left, 8);
});

test('an admin-set user count is used until the machine is nearly out of RAM or CPU', () => {
  const base = { freeBytes: 2 * GB, cpuPct: 90, startingCount: 0, maxUsers: 10 };
  assert.deepEqual(computeCapacity({ ...base, userCount: 3 }), { left: 7, reason: '' });
  assert.deepEqual(computeCapacity({ ...base, userCount: 10 }), { left: 0, reason: 'LIMIT' });
  assert.deepEqual(computeCapacity({ ...base, userCount: 3, cpuPct: 97 }), { left: 0, reason: 'CPU' });
  assert.deepEqual(computeCapacity({ ...base, userCount: 3, freeBytes: 0.8 * GB }), { left: 0, reason: 'RAM' });
});

test('session ids cannot escape the profiles folder', () => {
  assert.throws(() => profileIdForSession('../../default'));
  assert.match(PID, /^hub_[a-f0-9]{20}$/);
});

test('credentials encrypted in the browser decrypt on the server, only for that user', async () => {
  const { generateKeyPairSync } = require('node:crypto');
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const box = await browserEncrypt(pair.publicKey.toString('base64'), 'alice', CRED);
  assert.deepEqual(decryptCredential(pair.privateKey, box, 'alice'), CRED);
  assert.throws(() => decryptCredential(pair.privateKey, box, 'bob'));
});

test('hub mode is off by default and only an admin can turn it on', async (t) => {
  const { hub } = setup(t, { admin: false });
  assert.equal(hub.isEnabled(), false);
  assert.equal((await hub.setEnabled(true)).ok, false);
  assert.equal(hub.isEnabled(), false);
});

test('a join provisions the user profile and reports READY without a plain password on disk', async (t) => {
  const s = setup(t);
  await s.joinReady();
  assert.ok(reports(s.calls).includes('READY'));
  const vault = fs.readFileSync(path.join(profileDir(s.home), 'mt5-vault.json'), 'utf8');
  assert.ok(!vault.includes(CRED.password));
  assert.equal(s.hub.getState().sessions[0].ready, true);
});

test('a live (non-demo) account is rejected and leaves nothing behind', async (t) => {
  const s = setup(t, { health: { ok: false, code: 'HUB_DEMO_ONLY', error: 'demo only' } });
  await s.hub.setEnabled(true);
  await s.step({ sessions: [await s.remote('PENDING')] });
  await s.step({});
  const failed = s.calls.sync.flatMap((b) => b.sessions).find((x) => x.status === 'FAILED');
  assert.equal(failed.error, 'demo only');
  assert.equal(fs.existsSync(profileDir(s.home)), false);
});

test('a failed join frees its slot even when the MT5 folder cannot be deleted yet', async (t) => {
  const s = setup(t, { health: { ok: false, error: 'No IPC connection' }, killFails: true, freeBytes: (768 + 250) * 1024 * 1024 });
  await s.hub.setEnabled(true);
  assert.equal(s.calls.sync[0].capacityLeft, 1);
  await s.step({ sessions: [await s.remote('PENDING')] });
  await s.step({ sessions: [] });
  await s.step({});
  assert.equal(s.calls.sync.at(-1).capacityLeft, 1);
  assert.equal(s.hub.getState().sessions.length, 0);
  assert.equal(fs.existsSync(path.join(profileDir(s.home), 'mt5-vault.json')), false);
  const saved = JSON.parse(fs.readFileSync(path.join(s.home, '.telmenty', 'hub-trading', 'hub.json'), 'utf8'));
  assert.deepEqual(saved.cleanup, [SID]);
});

test('the MT5 log of a failed join is kept for diagnosis', async (t) => {
  const s = setup(t, {
    health: { ok: false, error: 'No IPC connection' },
    onProvision: (dir) => {
      fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'logs', '20261217.log'), Buffer.from('full recompilation has been started', 'utf16le'));
    }
  });
  await s.hub.setEnabled(true);
  await s.step({ sessions: [await s.remote('PENDING')] });
  const dir = path.join(s.home, '.telmenty', 'hub-trading', 'failures');
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 1);
  assert.match(fs.readFileSync(path.join(dir, files[0]), 'utf8'), /full recompilation/);
  assert.equal(fs.existsSync(profileDir(s.home)), false);
});

test('start, configure and stop the bot from web commands', async (t) => {
  const s = setup(t);
  await s.joinReady();
  const cmd = (id, type, payload = {}) => ({ id, sessionId: SID, type, payload, expiresAt: Date.now() + 30_000 });
  await s.step({ commands: [cmd('c1', 'SET_CONFIG', { markets: ['XAUUSD'], minLot: 0.02, maxLot: 0.05 }), cmd('c2', 'START_BOT')] });
  assert.equal(s.calls.started, 1);
  await s.step({ commands: [cmd('c3', 'STOP_BOT')] });
  await s.step({});
  const results = s.calls.sync.flatMap((b) => b.results);
  assert.deepEqual(results.map((r) => [r.id, r.ok]), [['c1', true], ['c2', true], ['c3', true]]);
});

test('an expired command is not executed', async (t) => {
  const s = setup(t);
  await s.joinReady();
  await s.step({ commands: [{ id: 'old', sessionId: SID, type: 'START_BOT', payload: {}, expiresAt: Date.now() - 1 }] });
  assert.equal(s.calls.started, 0);
});

test('close all cancels pending orders and closes every position', async (t) => {
  const s = setup(t);
  await s.joinReady();
  s.live.positions = [{ ticket: 11 }, { ticket: 12 }];
  s.live.pendingOrders = [{ ticket: 21 }];
  await s.step({ commands: [{ id: 'c', sessionId: SID, type: 'CLOSE_ALL', payload: {}, expiresAt: Date.now() + 30_000 }] });
  assert.deepEqual(s.calls.closed, [11, 12]);
  assert.deepEqual(s.calls.cancelled, [21]);
});

test('leaving is refused while a trade is open, then allowed once it is closed', async (t) => {
  const s = setup(t);
  await s.joinReady();
  await s.step({});
  s.live.positions = [{ ticket: 11 }];
  await s.step({ sessions: [{ ...(await s.remote('LEAVING')), credEnc: '' }] });
  await s.step({ sessions: [] });
  assert.ok(reports(s.calls).includes('LEAVE_BLOCKED'));
  assert.equal(fs.existsSync(profileDir(s.home)), true);
  // รอบ READY ถัดมายังต้องแนบเหตุผลเดิมไป
  await s.step({ commands: [{ id: 'n', sessionId: SID, type: 'STOP_BOT', payload: {}, expiresAt: Date.now() + 30_000 }] });
  await s.step({});
  const lastReady = s.calls.sync.flatMap((b) => b.sessions).filter((x) => x.status === 'READY').at(-1);
  assert.match(lastReady.error, /ยังมีไม้/);
  s.live.positions = [];
  await s.step({ sessions: [{ ...(await s.remote('LEAVING')), credEnc: '' }] });
  await s.step({ sessions: [] });
  assert.ok(reports(s.calls).includes('CLOSED'));
  assert.equal(fs.existsSync(profileDir(s.home)), false);
});

test('leaving is refused when MT5 cannot be asked about open trades', async (t) => {
  const s = setup(t);
  await s.joinReady();
  await s.step({});
  s.live.ok = false;
  s.live.error = 'no ipc';
  await s.step({ sessions: [{ ...(await s.remote('LEAVING')), credEnc: '' }] });
  await s.step({ sessions: [] });
  assert.ok(reports(s.calls).includes('LEAVE_BLOCKED'));
  assert.equal(fs.existsSync(profileDir(s.home)), true);
});

test('turning hub mode off tells the web the server stopped accepting', async (t) => {
  const s = setup(t);
  await s.hub.setEnabled(true);
  await s.hub.setEnabled(false);
  const last = s.calls.sync.at(-1);
  assert.equal(last.accepting, false);
  assert.equal(last.capacityLeft, 0);
});

// ตัวล็อกชั้นสุดท้ายใน mt5Bridge.py: รันฟังก์ชันจริงด้วย Python โดยใช้ mt5 ปลอม ไม่แตะ MT5 ในเครื่อง
test('bridge guard: only the hub profile terminal, only the user login, only demo', (t) => {
  const { resolvePythonExecutable } = require('../electron/mt5Bridge.cjs');
  const py = resolvePythonExecutable();
  if (!py) return t.skip('no python');
  const script = `
import json, os, sys, tempfile, types
sys.path.insert(0, sys.argv[1])
import mt5Bridge as b
root = tempfile.mkdtemp()
def make(*parts):
    p = os.path.join(root, *parts)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    open(p, 'w').close()
    return p
hub = make('.telmenty', 'trading', 'profiles', 'hub_abc', 'mt5', 'terminal64.exe')
admin = make('.telmenty', 'trading', 'profiles', 'prof_abc', 'mt5', 'terminal64.exe')
def fake(path, login, mode):
    return types.SimpleNamespace(
        terminal_info=lambda: types.SimpleNamespace(path=os.path.dirname(path)),
        account_info=lambda: types.SimpleNamespace(login=login, trade_mode=mode))
code = lambda e: e['code'] if e else 'OK'
pay = {'path': hub, 'login': '123'}
print(json.dumps([
    code(b._hub_path_error(hub)), code(b._hub_path_error(admin)), code(b._hub_path_error('')),
    code(b._hub_path_error('C:/Program Files/MetaTrader 5/terminal64.exe')),
    code(b._hub_account_error(fake(hub, 123, 0), pay)),
    code(b._hub_account_error(fake(hub, 123, 2), pay)),
    code(b._hub_account_error(fake(hub, 999, 0), pay)),
    code(b._hub_account_error(fake(admin, 123, 0), pay)),
]))
`;
  const out = execFileSync(py.cmd, [...py.prefixArgs, '-B', '-c', script, path.resolve('electron')], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out.trim()), [
    'OK', 'HUB_PATH_BLOCKED', 'HUB_PATH_BLOCKED', 'HUB_PATH_BLOCKED',
    'OK', 'HUB_DEMO_ONLY', 'HUB_WRONG_ACCOUNT', 'HUB_PATH_BLOCKED'
  ]);
});

test('a brain pattern that keeps losing is rested for 7 days, profitable or young ones are not', () => {
  const { isChronicLosingBucket } = require('../electron/tradingEngine.cjs');
  const now = Date.parse('2026-12-17T12:00:00Z');
  const bad = { trades: 42, winRate: 17.4, netPnlUsd: -91.81, updatedAt: '2026-12-17T08:00:00Z' };
  assert.equal(isChronicLosingBucket(bad, now), true);
  assert.equal(isChronicLosingBucket({ ...bad, updatedAt: now - 1000 }, now), true);
  assert.equal(isChronicLosingBucket({ ...bad, updatedAt: '2026-12-09T08:00:00Z' }, now), false);
  assert.equal(isChronicLosingBucket({ ...bad, trades: 19 }, now), false);
  assert.equal(isChronicLosingBucket({ ...bad, winRate: 41.7 }, now), false);
  assert.equal(isChronicLosingBucket({ ...bad, netPnlUsd: 5 }, now), false);
  assert.equal(isChronicLosingBucket(null, now), false);
});

test('a real engine prepared for a new web user does not start trading by itself', async (t) => {
  const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-autostart-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const make = () => {
    const eng = new AutoTradingEngine({ dataDir: dir, isAuthorizedFn: () => true });
    eng.refreshMt5Health = async () => ({ ok: false });
    eng.syncCloudBrain = async () => {};
    eng.scheduleNextScan = () => {};
    return eng;
  };
  const eng = make();
  let started = 0;
  const realStart = eng.startLoop.bind(eng);
  eng.startLoop = (...a) => { started += 1; realStart(...a); };
  eng.ledger.autoEnabled = false;
  await eng.ensureInitialized();
  assert.equal(started, 0);
  assert.equal(eng.getState().isRunning, false);

  // กด "เริ่มบอท" แล้ว Server รีสตาร์ท บอทต้องทำต่อ
  eng.startLoop();
  await eng.saveLedger();
  const again = make();
  await again.ensureInitialized();
  assert.equal(again.getState().isRunning, true);
  again.stopLoop();
  eng.stopLoop();
  await new Promise((r) => setTimeout(r, 200));
});

test('web users scan no faster than every 3 seconds; the desktop engine is unchanged', () => {
  const { AutoTradingEngine } = require('../electron/tradingEngine.cjs');
  const web = new AutoTradingEngine({ dataDir: os.tmpdir(), minScanIntervalMs: 3000 });
  const desk = new AutoTradingEngine({ dataDir: os.tmpdir() });
  web.ledger.executionMode = desk.ledger.executionMode = 'MT5_LOCAL';
  assert.equal(web.resolveEffectiveScanIntervalMs(), 3000);
  assert.equal(desk.resolveEffectiveScanIntervalMs(), 1000);
});

test('the web dashboard data has candles, pair status, news and activity', () => {
  const { buildDashboard } = require('../electron/hubTrader.cjs');
  const candles = Array.from({ length: 120 }, (_, i) => ({ openTime: new Date((1797480000 + i * 60) * 1000).toISOString(), open: 10, high: 12, low: 9, close: 11 }));
  const d = buildDashboard({
    enabledMarkets: ['XAUUSD', 'BTCUSD'],
    latestAnalyses: {
      XAUUSD: { price: 11, signal: 'HOLD', zoneStatus: 'M1_SCAN_WAIT', reasons: ['รอแท่งกลืน'], recentCandles: candles },
      BTCUSD: { price: 5, marketNews: { locked: true, reason: 'งดออกไม้ช่วงข่าวแดง' } }
    },
    economicCalendar: { locked: true, reason: 'ข่าว', upcomingEvents: [{ title: 'CPI', country: 'USD', impact: 'High', timeMs: 1 }] },
    activityLog: [{ at: '2026-12-17T04:00:00Z', marketId: 'XAUUSD', message: 'สแกน' }],
    wins: 3, losses: 1, winRate: 75, totalPnlUsd: 12.5
  });
  assert.equal(d.charts.XAUUSD.length, 90);
  assert.deepEqual(d.charts.XAUUSD[89], [1797480000 + 119 * 60, 10, 12, 9, 11]);
  assert.equal(d.charts.BTCUSD, undefined);
  assert.equal(d.pairs[0].why, 'รอแท่งกลืน');
  assert.equal(d.pairs[1].why, 'งดออกไม้ช่วงข่าวแดง');
  assert.equal(d.news.events[0].title, 'CPI');
  assert.equal(d.activity[0].message, 'สแกน');
  assert.deepEqual(d.stats, { wins: 3, losses: 1, winRate: 75, pnl: 12.5 });
  assert.ok(JSON.stringify(d).length < 60_000);
});

test('a user who just joined has a stopped bot until they press start', async (t) => {
  const s = setup(t);
  await s.joinReady();
  assert.equal(s.calls.started, 0);
  assert.ok(s.calls.stopped >= 1);
});

test('a forced leave removes the user without closing their open trades', async (t) => {
  const s = setup(t, { snapshot: { positions: [{ ticket: 7, symbol: 'XAUUSDm', side: 'BUY', volume: 0.01, profit: -3, sl: 1, tp: 2 }] } });
  await s.joinReady();
  await s.step({ sessions: [{ ...(await s.remote('LEAVING')), credEnc: '', force: true }] });
  await s.step({});
  assert.ok(reports(s.calls).includes('CLOSED'));
  assert.ok(!reports(s.calls).includes('LEAVE_BLOCKED'));
  assert.deepEqual(s.calls.closed, []);
  assert.equal(s.live.positions.length, 1);
  assert.equal(fs.existsSync(profileDir(s.home)), false);
  assert.equal(s.hub.getState().sessions.length, 0);
});

test('a forced leave frees the user even when the MT5 folder is locked, and deletes the password', async (t) => {
  const s = setup(t, { killFails: true });
  await s.joinReady();
  await s.step({ sessions: [{ ...(await s.remote('LEAVING')), credEnc: '', force: true }] });
  await s.step({});
  assert.ok(reports(s.calls).includes('CLOSED'));
  assert.equal(s.hub.getState().sessions.length, 0);
  assert.equal(fs.existsSync(path.join(profileDir(s.home), 'mt5-vault.json')), false);
});

test('the bot stops when the user time runs out, even before the web says so', async (t) => {
  const s = setup(t);
  await s.joinReady();
  const cmd = (id) => ({ id, sessionId: SID, type: 'START_BOT', payload: {}, expiresAt: Date.now() + 30_000 });
  await s.step({ sessions: [{ ...(await s.remote('READY')), credEnc: '', expiresAt: Date.now() + 400 }], commands: [cmd('c1')] });
  assert.equal(s.calls.started, 1);
  await new Promise((r) => setTimeout(r, 500));
  const before = s.calls.stopped;
  await s.step({ sessions: [] });
  assert.ok(s.calls.stopped > before);
  await s.step({ sessions: [], commands: [cmd('c2')] });
  await s.step({ sessions: [] });
  assert.equal(s.calls.started, 1);
  const res = s.calls.sync.flatMap((b) => b.results).find((r) => r.id === 'c2');
  assert.equal(res.ok, false);
});

// v2.250.0 บัญชีเงินจริงรายคน, Lot สูงสุด และการยกเลิกไม้ที่วางรอ (17 ธ.ค. 2026 ผู้ใช้สั่ง)
const vaultOf = (home) => JSON.parse(fs.readFileSync(path.join(profileDir(home), 'mt5-vault.json'), 'utf8'));
const command = (id, type, payload = {}) => ({ id, sessionId: SID, type, payload, expiresAt: Date.now() + 30_000 });
const pending = () => [{ ticket: 21, magic: 20261130 }, { ticket: 22, magic: 0 }];

test('a new user has no real-account permission and a 0.01 lot cap', async (t) => {
  const s = setup(t);
  await s.joinReady();
  assert.equal(vaultOf(s.home).hubAllowReal, false);
  assert.equal(vaultOf(s.home).hubMaxLot, 0.01);
  await s.step({ commands: [command('c', 'SET_CONFIG', { markets: ['XAUUSD'], minLot: 0.5, maxLot: 5 })] });
  await s.step({});
  const snap = s.calls.sync.at(-1).sessions.find((x) => x.id === SID).snapshot;
  assert.equal(snap.minLot, 0.01);
  assert.equal(snap.maxLot, 0.01);
  assert.equal(snap.lotCap, 0.01);
});

test('admin changes to real-account permission and lot cap reach the vault', async (t) => {
  const s = setup(t);
  await s.joinReady();
  await s.step({ sessions: [{ ...(await s.remote('READY')), credEnc: '', allowReal: true, maxLot: 0.2 }] });
  assert.equal(vaultOf(s.home).hubAllowReal, true);
  assert.equal(vaultOf(s.home).hubMaxLot, 0.2);
  assert.ok(vaultOf(s.home).encryptedPassword);
});

test('connect-and-start starts the bot as soon as MT5 is ready', async (t) => {
  const s = setup(t);
  await s.hub.setEnabled(true);
  await s.step({ sessions: [{ ...(await s.remote('PENDING')), autoStart: true }] });
  assert.equal(s.calls.started, 1);
});

test('connect-and-start does not start the bot for a user whose time is up', async (t) => {
  const s = setup(t);
  await s.hub.setEnabled(true);
  await s.step({ sessions: [{ ...(await s.remote('PENDING')), autoStart: true, expiresAt: Date.now() - 1 }] });
  assert.equal(s.calls.started, 0);
});

test('stopping the bot cancels its pending orders only, and keeps open trades', async (t) => {
  const s = setup(t);
  await s.joinReady();
  s.live.positions = [{ ticket: 11 }];
  s.live.pendingOrders = pending();
  await s.step({ commands: [command('c', 'STOP_BOT')] });
  assert.deepEqual(s.calls.cancelled, [21]);
  assert.deepEqual(s.calls.closed, []);
});

test('a kicked or expired user has the bot pending orders cancelled before removal', async (t) => {
  const s = setup(t);
  await s.joinReady();
  s.live.pendingOrders = pending();
  await s.step({ sessions: [{ ...(await s.remote('LEAVING')), credEnc: '', force: true }] });
  assert.deepEqual(s.calls.cancelled, [21]);
  assert.equal(fs.existsSync(profileDir(s.home)), false);
});

test('removing a user from the desktop cancels the bot pending orders', async (t) => {
  const s = setup(t);
  await s.joinReady();
  s.live.pendingOrders = pending();
  assert.equal((await s.hub.removeSession(SID)).ok, true);
  assert.deepEqual(s.calls.cancelled, [21]);
});

test('bridge guard: real accounts need the per-user permission, and lots are capped', (t) => {
  const { resolvePythonExecutable } = require('../electron/mt5Bridge.cjs');
  const py = resolvePythonExecutable();
  if (!py) return t.skip('no python');
  const script = `
import json, os, sys, tempfile, types
sys.path.insert(0, sys.argv[1])
import mt5Bridge as b
p = os.path.join(tempfile.mkdtemp(), 'terminal64.exe')
def fake(mode):
    return types.SimpleNamespace(
        terminal_info=lambda: types.SimpleNamespace(path=os.path.dirname(p)),
        account_info=lambda: types.SimpleNamespace(login=123, trade_mode=mode))
code = lambda e: e['code'] if e else 'OK'
acc = lambda mode, **kw: code(b._hub_account_error(fake(mode), {'path': p, 'login': '123', **kw}))
def cap(payload, vol_min=0.01):
    c, e = b._hub_lot_cap(payload, vol_min, 0.01)
    return e['code'] if e else c
print(json.dumps([
    acc(2), acc(2, hubAllowReal='false'), acc(2, hubAllowReal=True), acc(1, hubAllowReal=True), acc(0),
    cap({}), cap({'hubMaxLot': 0.1}), cap({'hubMaxLot': 0.01}, 0.1),
]))
`;
  const out = execFileSync(py.cmd, [...py.prefixArgs, '-B', '-c', script, path.resolve('electron')], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out.trim()), ['HUB_DEMO_ONLY', 'HUB_DEMO_ONLY', 'OK', 'HUB_DEMO_ONLY', 'OK', 0.01, 0.1, 'HUB_LOT_CAP']);
});

// v2.250.1 รีวิวซ้ำ: จังหวะรีสตาร์ท, ปิดทุกไม้ระหว่างสแกน, ปิดโหมด Hub (17 ธ.ค. 2026 ผู้ใช้สั่งทบทวนตามกฎ)
const nextSnapshotRound = async (s, t) => {
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  await s.step({});
  await new Promise((r) => setTimeout(r, 5100));
  await s.step({ sessions: [{ ...(await s.remote('READY')), credEnc: '' }] });
};

test('a bot that is about to resume, or paused for a moment, keeps its pending orders', async (t) => {
  const s = setup(t);
  await s.joinReady();
  const eng = s.calls.engines.at(-1);
  eng.startLoop();
  eng.stopLoop({ preserveAutoEnabled: true });
  s.live.pendingOrders = pending();
  await nextSnapshotRound(s, t);
  assert.deepEqual(s.calls.cancelled, []);
});

test('a bot the user stopped has any leftover pending order cleaned up later', async (t) => {
  const s = setup(t);
  await s.joinReady();
  s.live.pendingOrders = pending();
  await nextSnapshotRound(s, t);
  assert.deepEqual(s.calls.cancelled, [21]);
});

test('close all waits for a scan that is still running, so the trade it opens is closed too', async (t) => {
  const s = setup(t);
  await s.joinReady();
  const eng = s.calls.engines.at(-1);
  eng.startLoop();
  eng.scanning = true;
  setTimeout(() => { s.live.positions.push({ ticket: 99 }); eng.scanning = false; }, 500);
  await s.step({ commands: [command('c', 'CLOSE_ALL')] });
  assert.deepEqual(s.calls.closed, [99]);
});

test('turning hub mode off cancels the bot pending orders of its users', async (t) => {
  const s = setup(t);
  await s.joinReady();
  s.calls.engines.at(-1).startLoop();
  s.live.pendingOrders = pending();
  await s.hub.setEnabled(false);
  assert.deepEqual(s.calls.cancelled, [21]);
});

test('bridge guard: without the real-account permission, closing and cancelling still work', (t) => {
  const { resolvePythonExecutable } = require('../electron/mt5Bridge.cjs');
  const py = resolvePythonExecutable();
  if (!py) return t.skip('no python');
  const script = `
import json, os, sys, tempfile, types
sys.path.insert(0, sys.argv[1])
import mt5Bridge as b
p = os.path.join(tempfile.mkdtemp(), 'terminal64.exe')
fake = types.SimpleNamespace(
    terminal_info=lambda: types.SimpleNamespace(path=os.path.dirname(p)),
    account_info=lambda: types.SimpleNamespace(login=123, trade_mode=2))
def run(action, login='123'):
    e = b._hub_account_error(fake, {'path': p, 'login': login, 'action': action})
    return e['code'] if e else 'OK'
print(json.dumps([run(a) for a in ['cancel_pending_order', 'close_position', 'order_manager_snapshot', 'order_send', 'send_pending_order', 'modify_pending_order', 'ping']] + [run('close_position', '999')]))
`;
  const out = execFileSync(py.cmd, [...py.prefixArgs, '-B', '-c', script, path.resolve('electron')], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out.trim()), ['OK', 'OK', 'OK', 'HUB_DEMO_ONLY', 'HUB_DEMO_ONLY', 'HUB_DEMO_ONLY', 'HUB_DEMO_ONLY', 'HUB_WRONG_ACCOUNT']);
});

test('closing one trade from the web closes only that ticket', async (t) => {
  const pos = (ticket) => ({ ticket, symbol: 'XAUUSD', side: 'BUY', volume: 0.01, profit: 1 });
  const s = setup(t, { snapshot: { positions: [pos(7), pos(8)] } });
  await s.joinReady();
  await s.step({ commands: [{ id: 'c1', sessionId: SID, type: 'CLOSE_ONE', payload: { ticket: 7 }, expiresAt: Date.now() + 30_000 }] });
  await s.step({});
  assert.deepEqual(s.calls.closed, [7]);
  assert.deepEqual(s.live.positions.map((p) => p.ticket), [8]);
  assert.ok(s.calls.sync.some((b) => b.results.some((r) => r.id === 'c1' && r.ok)));
});

test('closing a trade that is already gone succeeds without sending anything to MT5', async (t) => {
  const s = setup(t);
  await s.joinReady();
  await s.step({ commands: [{ id: 'c2', sessionId: SID, type: 'CLOSE_ONE', payload: { ticket: 99 }, expiresAt: Date.now() + 30_000 }] });
  await s.step({});
  assert.deepEqual(s.calls.closed, []);
  assert.ok(s.calls.sync.some((b) => b.results.some((r) => r.id === 'c2' && r.ok)));
});

test('the lot and pairs a user saved on the web are applied when they join again, within the admin cap', async (t) => {
  const s = setup(t);
  await s.hub.setEnabled(true);
  await s.step({ sessions: [{ ...(await s.remote('PENDING')), maxLot: 0.1, prefs: { markets: ['XAUUSD'], minLot: 0.05, maxLot: 0.5 } }] });
  const st = s.calls.engines[0].getState();
  assert.equal(st.minLot, 0.05);
  assert.equal(st.maxLot, 0.1);
  assert.deepEqual(st.enabledMarkets, ['XAUUSD']);
});

test('a closed trade of a joined player is sent to the web with its chart and removed once acknowledged', async (t) => {
  const { calls, step, joinReady } = setup(t);
  await joinReady();
  const eng = calls.engines[0];
  assert.equal(typeof eng.pushCloudTradeOrder, 'function');
  eng.pushCloudTradeOrder({ id: 'pos_XAUUSD_1', marketId: 'XAUUSD', side: 'BUY', chartJson: '{"candles":[]}' });
  await step({ sessions: [{ ...(await (async () => ({ id: SID, userId: 'alice', username: 'alice', broker: 'XM', status: 'READY', credEnc: '' }))()) }] });
  const sent = calls.sync.at(-1).sessions.find((s) => s.id === SID);
  assert.deepEqual(sent.trades.map((o) => o.id), ['pos_XAUUSD_1']);
  // เว็บยังไม่ตอบรับ → ส่งซ้ำรอบหน้า
  await step({ sessions: [{ id: SID, userId: 'alice', username: 'alice', broker: 'XM', status: 'READY', credEnc: '' }] });
  assert.deepEqual(calls.sync.at(-1).sessions.find((s) => s.id === SID).trades.map((o) => o.id), ['pos_XAUUSD_1']);
  // เว็บตอบรับแล้ว → ไม่ส่งอีก
  await step({ sessions: [{ id: SID, userId: 'alice', username: 'alice', broker: 'XM', status: 'READY', credEnc: '' }], tradeAck: ['pos_XAUUSD_1'] });
  await step({ sessions: [{ id: SID, userId: 'alice', username: 'alice', broker: 'XM', status: 'READY', credEnc: '' }] });
  const after = calls.sync.at(-1).sessions.find((s) => s.id === SID);
  assert.ok(!after || after.trades.length === 0, 'an acknowledged trade must not be sent again');
});

test('the web dashboard carries the support, resistance, trigger and plan lines of each pair', () => {
  const { buildDashboard } = require('../electron/hubTrader.cjs');
  const out = buildDashboard({
    enabledMarkets: ['XAUUSD'],
    latestAnalyses: { XAUUSD: { price: 3700, signal: 'HOLD', zoneStatus: 'M1_WAIT', chartLines: {
      supports: [3690.5, 3688], resistances: [3712], trigger: { side: 'SELL', price: 3703, invalidate: 3690 }, plan: { side: 'SELL', entry: 3700, sl: 3715, tp: 3688 }
    } } }
  });
  assert.deepEqual(out.pairs[0].lines.supports, [3690.5, 3688]);
  assert.equal(out.pairs[0].lines.trigger.price, 3703);
  assert.equal(out.pairs[0].lines.plan.tp, 3688);
});

test('a pair the admin has closed on the web is not shown as a tab, card or chart', () => {
  const { buildDashboard } = require('../electron/hubTrader.cjs');
  const row = (p) => ({ price: p, signal: 'HOLD', recentCandles: [{ openTime: '2026-12-22T00:00:00Z', open: p, high: p + 1, low: p - 1, close: p }] });
  const out = buildDashboard({ enabledMarkets: ['BTCUSD', 'SOLUSD', 'XAUUSD'], blockedMarkets: ['SOLUSD'], latestAnalyses: { BTCUSD: row(44000), SOLUSD: row(59), XAUUSD: row(3600) } });
  assert.deepEqual(out.pairs.map((p) => p.id), ['BTCUSD', 'XAUUSD']);
  assert.deepEqual(Object.keys(out.charts), ['BTCUSD', 'XAUUSD']);
});

test('trades closed while the bot is stopped are sent even though the player leaves, and survive a restart', async (t) => {
  const { home, calls, step, joinReady } = setup(t);
  await joinReady();
  const eng = calls.engines[0];
  eng.recordClosedBrokerPositions = async () => { eng.pushCloudTradeOrder({ id: 'left_1', marketId: 'XAUUSD', side: 'BUY' }); return 1; };
  await step({ sessions: [{ id: SID, userId: 'alice', username: 'alice', broker: 'XM', status: 'LEAVING', credEnc: '' }] });
  await step({ sessions: [] });
  const report = calls.sync.flatMap((b) => b.sessions).filter((s) => s.id === SID && s.trades.length);
  assert.ok(report.length >= 1, 'the closed trade must reach the web');
  assert.equal(report.at(-1).trades[0].id, 'left_1');
  const file = path.join(home, '.telmenty', 'hub-trading', 'trade-outbox.json');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[SID][0].order.id, 'left_1');
  await step({ sessions: [], tradeAck: ['left_1'] });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {});
});

test('central signal: users copy the admin web account, which keeps running its own bot', async (t) => {
  const master = { ok: true, login: 'admin-login', positions: [] };
  const { hub, step, remote, joinReady, calls } = setup(t, { master });
  await joinReady();
  const alice = async () => ({ ...(await remote('READY')), credEnc: '' });
  const adminRemote = async (status) => ({
    id: ADMIN_SID, userId: 'admin', username: 'admin', broker: 'XM', status, isAdmin: true,
    credEnc: status === 'PENDING' ? await browserEncrypt(calls.sync[0].publicKey, 'admin', { ...CRED, login: '999999' }) : ''
  });
  const options = { copySignals: true };
  await step({ sessions: [await alice(), await adminRemote('PENDING')], options, blockedMarkets: [] });
  const both = async () => [await alice(), await adminRemote('READY')];
  await step({ sessions: await both(), options });
  calls.engines[0].getState().enabledMarkets = ['XAUUSD'];
  await hub.copyTick();
  const start = (id, sessionId) => ({ id, sessionId, type: 'START_BOT', payload: {}, expiresAt: Date.now() + 60_000 });
  await step({ sessions: await both(), commands: [start('c1', SID), start('c2', ADMIN_SID)], options });
  assert.equal(calls.started, 1, 'only the admin engine trades by itself');
  assert.equal(hub.desktopPaused(), true);
  await hub.copyTick();
  await new Promise((r) => setTimeout(r, 5));
  master.positions = [{ ticket: 7, symbol: 'XAUUSDm', side: 'BUY', priceOpen: 100, sl: 95, tp: 110, magic: 20261130 }];
  await hub.copyTick();
  master.positions = [];
  await hub.copyTick();
  assert.deepEqual(calls.closed, [900]);
  await step({ sessions: await both(), options: { copySignals: false } });
  assert.equal(hub.desktopPaused(), false);
});

test('the hub never touches an MT5 account the admin program is using', async (t) => {
  const adminLogins = [];
  const { step, remote, joinReady, calls } = setup(t, { adminLogins, snapshot: { pendingOrders: [{ ticket: 5, magic: 20261130 }] } });
  await joinReady();
  const ready = async () => ({ ...(await remote('READY')), credEnc: '' });
  calls.engines[0].startLoop();
  adminLogins.push(CRED.login);
  await step({ sessions: [await ready()], commands: [{ id: 'c1', sessionId: SID, type: 'CLOSE_ALL', payload: {}, expiresAt: Date.now() + 60_000 }] });
  assert.equal(calls.engines[0].getState().isRunning, false);
  assert.deepEqual([calls.closed, calls.cancelled], [[], []]);
  await step({ sessions: [await ready()] });
  const report = calls.sync.at(-1).sessions[0];
  assert.match(JSON.stringify(report), /คำสั่งซ้อนกัน/);
});

// v2.293.0: บอท Admin ต้องรันตลอด ห้ามหยุด (21 ธ.ค. 2026 ผู้ใช้สั่ง)
test('the admin bot restarts itself when it stops and cannot be stopped from the web', async (t) => {
  const master = { ok: true, login: 'admin-login', positions: [] };
  const { hub, step, calls } = setup(t, { master });
  const adminRemote = async (status) => ({
    id: ADMIN_SID, userId: 'admin', username: 'admin', broker: 'XM', status, isAdmin: true,
    credEnc: status === 'PENDING' ? await browserEncrypt(calls.sync[0].publicKey, 'admin', { ...CRED, login: '999999' }) : ''
  });
  const options = { copySignals: true };
  await hub.setEnabled(true);
  await step({ sessions: [await adminRemote('PENDING')], options, blockedMarkets: [] });
  await step({ sessions: [await adminRemote('READY')], options });
  const eng = calls.engines[0];
  await step({ sessions: [await adminRemote('READY')], options });
  assert.equal(eng.loopActive, true, 'watchdog starts the admin bot on its own');
  const stop = { id: 's1', sessionId: ADMIN_SID, type: 'STOP_BOT', payload: {}, expiresAt: Date.now() + 60_000 };
  await step({ sessions: [await adminRemote('READY')], commands: [stop], options });
  assert.equal(eng.loopActive, true, 'a STOP_BOT command is refused for the admin bot');
  await step({ sessions: [await adminRemote('READY')], options });
  assert.match(JSON.stringify(calls.sync.flatMap((b) => b.results).find((r) => r.id === 's1')), /ต้องรันตลอด/);
  eng.stopLoop();
  await step({ sessions: [await adminRemote('READY')], options });
  assert.equal(eng.loopActive, true, 'bot is restarted after it stops by itself');
  assert.ok((calls.activity || []).some((a) => a.type === 'HUB_MASTER_WATCHDOG'));
});

// v2.300.0: ต้นทางสัญญาณข้ามเครื่อง Server — Admin เลือกต้นทางบนเว็บ เครื่องอื่นตามผ่านเว็บ (22 ธ.ค. 2026 ผู้ใช้สั่ง)
const SRC_POS = { ticket: 7, symbol: 'XAUUSDm', side: 'BUY', priceOpen: 100, sl: 95, tp: 110, magic: 20261130 };

test('a server without the admin follows the signal the web relays from another server', async (t) => {
  const { hub, step, remote, joinReady, calls, live } = setup(t);
  await joinReady();
  const alice = async () => ({ ...(await remote('READY')), credEnc: '' });
  const relay = (positions, ageMs = 0) => ({ options: { copySignals: true }, blockedMarkets: [], signalSource: 'admin-on-server-2', signal: { login: '777', positions, ageMs } });
  await step({ sessions: [await alice()], ...relay([]) });
  calls.engines[0].getState().enabledMarkets = ['XAUUSD'];
  const start = { id: 'c1', sessionId: SID, type: 'START_BOT', payload: {}, expiresAt: Date.now() + 60_000 };
  await step({ sessions: [await alice()], commands: [start], ...relay([], 0) });
  await hub.copyTick();
  await new Promise((r) => setTimeout(r, 5));
  await step({ sessions: [await alice()], ...relay([SRC_POS]) });
  await hub.copyTick();
  assert.equal(live.positions.length, 1, 'the new source trade is copied here');
  await step({ sessions: [await alice()], ...relay([]) });
  await hub.copyTick();
  assert.deepEqual(calls.closed, [900], 'the copy closes when the source closes');
});

test('a stale relayed signal is ignored: nothing opens and nothing closes', async (t) => {
  const { hub, step, remote, joinReady, calls, live } = setup(t);
  await joinReady();
  const alice = async () => ({ ...(await remote('READY')), credEnc: '' });
  const relay = (positions, ageMs) => ({ options: { copySignals: true }, blockedMarkets: [], signalSource: 'admin-on-server-2', signal: { login: '777', positions, ageMs } });
  await step({ sessions: [await alice()], ...relay([], 0) });
  calls.engines[0].getState().enabledMarkets = ['XAUUSD'];
  const start = { id: 'c1', sessionId: SID, type: 'START_BOT', payload: {}, expiresAt: Date.now() + 60_000 };
  await step({ sessions: [await alice()], commands: [start], ...relay([], 0) });
  await hub.copyTick();
  await new Promise((r) => setTimeout(r, 5));
  await step({ sessions: [await alice()], ...relay([SRC_POS], 0) });
  await hub.copyTick();
  assert.equal(live.positions.length, 1);
  await step({ sessions: [await alice()], ...relay([], 60_000) });
  await hub.copyTick();
  assert.deepEqual(calls.closed, [], 'old data must never close a copy');
});

test('the server running the chosen admin uploads the source positions (bot trades only)', async (t) => {
  const master = { ok: true, login: 'admin-login', positions: [SRC_POS, { ...SRC_POS, ticket: 8, magic: 1 }] };
  const { hub, step, calls } = setup(t, { master });
  const adminRemote = async (status) => ({
    id: ADMIN_SID, userId: 'admin', username: 'admin', broker: 'XM', status, isAdmin: true,
    credEnc: status === 'PENDING' ? await browserEncrypt(calls.sync[0].publicKey, 'admin', { ...CRED, login: '999999' }) : ''
  });
  const options = { copySignals: true };
  await hub.setEnabled(true);
  await step({ sessions: [await adminRemote('PENDING')], options, blockedMarkets: [], signalSource: 'admin' });
  await step({ sessions: [await adminRemote('READY')], options, signalSource: 'admin' });
  await hub.copyTick();
  await step({ sessions: [await adminRemote('READY')], options, signalSource: 'admin' });
  const sent = calls.sync.at(-1).signal;
  assert.equal(sent.login, 'admin-login');
  assert.deepEqual(sent.positions.map((p) => p.ticket), [7], 'manual trades are not relayed');
  await step({ sessions: [await adminRemote('READY')], options, signalSource: '' });
  await step({ sessions: [await adminRemote('READY')], options, signalSource: '' });
  assert.equal(calls.sync.at(-1).signal, undefined, 'automatic mode relays nothing');
});

test('an unreadable server key is replaced so Hub mode can turn on again', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-key-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, '.telmenty', 'hub-trading');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'key.json'), 'not-readable');
  const hub = createHubTrader({
    home,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (v) => Buffer.from(v), decryptString: (b) => b.toString() },
    fetchSync: async () => ({ ok: true, sessions: [], commands: [] }),
    isAdmin: () => true,
    getDeviceId: async () => 'device-test',
    listBrokers: () => [],
    os: { freemem: () => 8e9, cpus: () => [], hostname: () => 'test-pc' }
  });
  const res = await hub.setEnabled(true);
  assert.equal(res.ok, true);
  await hub.setEnabled(false);
  assert.equal(typeof JSON.parse(fs.readFileSync(path.join(dir, 'key.json'), 'utf8')).privateKeyEnc, 'string');
  assert.equal(fs.readdirSync(dir).some((f) => f.startsWith('key.json.broken-')), true);
});

// v2.352.0: คำสั่งหยุดต้องอยู่รอดหลังรีสตาร์ท, คิวไม้ตอบรับ, ปิด Auto Brain จากเว็บ (28 ธ.ค. 2026)
for (const type of ['STOP_BOT', 'CLOSE_ALL']) {
  test(`${type} in copy mode is saved to disk at once`, async (t) => {
    const s = setup(t, { master: { ok: true, login: 'admin-login', positions: [] } });
    const admin = async (status) => ({ id: ADMIN_SID, userId: 'admin', username: 'admin', broker: 'XM', status, isAdmin: true,
      credEnc: status === 'PENDING' ? await browserEncrypt(s.calls.sync[0].publicKey, 'admin', { ...CRED, login: '999999' }) : '' });
    const both = async () => [{ ...(await s.remote('READY')), credEnc: '' }, await admin('READY')];
    const options = { copySignals: true };
    await s.hub.setEnabled(true);
    await s.step({ sessions: [await s.remote('PENDING'), await admin('PENDING')], options });
    await s.step({ sessions: await both(), options });
    const following = () => JSON.parse(fs.readFileSync(path.join(s.home, '.telmenty', 'hub-trading', 'hub.json'), 'utf8')).sessions[SID].following;
    await s.step({ sessions: await both(), commands: [command('c1', 'START_BOT')], options });
    await s.hub.copyTick();
    assert.equal(following(), true);
    await s.step({ sessions: await both(), commands: [command('c2', type)], options });
    assert.equal(following(), false);
  });
}

test('a queued hub trade is reported as accepted to the engine', async (t) => {
  const s = setup(t);
  await s.joinReady();
  assert.deepEqual(s.calls.engines[0].pushCloudTradeOrder({ id: 'x1', marketId: 'XAUUSD', side: 'BUY' }), { ok: true });
});

test('the admin can turn Auto Brain off for hub engines', async (t) => {
  const s = setup(t);
  await s.joinReady();
  const sent = [];
  s.calls.engines[0].setStrategyConfig = async (patch) => { sent.push(patch); };
  const ready = { ...(await s.remote('READY')), credEnc: '' };
  await s.step({ sessions: [ready], options: { autoBrain: false } });
  assert.ok(sent.some((patch) => patch.autoBrain === false));
});
