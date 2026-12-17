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
const { createHubTrader, computeCapacityLeft, decryptCredential, profileIdForSession } = require('../electron/hubTrader.cjs');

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

function setup(t, { admin = true, health = { ok: true }, snapshot = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-test-'));
  const calls = { sync: [], closed: [], cancelled: [], sl: [], started: 0, stopped: 0, killed: [] };
  let response = { ok: true, sessions: [], commands: [] };
  const live = { ok: true, balance: 1000, equity: 1000, currency: 'USD', positions: [], pendingOrders: [], ...snapshot };
  const hub = createHubTrader({
    home,
    os: { freemem: () => 8 * GB, cpus: () => [], hostname: () => 'test-pc' },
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
      return { ok: true, path: p };
    },
    createEngine: () => {
      const st = { isRunning: false, enabledMarkets: [], minLot: 0.01, maxLot: 0.01, mt5Status: health };
      return {
        initialized: false,
        async ensureInitialized() { this.initialized = true; },
        getState: () => st,
        async setStrategyConfig({ minLot, maxLot }) { st.minLot = minLot; st.maxLot = maxLot; },
        async setEnabledMarkets(m) { st.enabledMarkets = m; },
        async setExecutionMode() {},
        async refreshMt5Health() { return health; },
        startLoop() { st.isRunning = true; calls.started += 1; },
        stopLoop() { st.isRunning = false; calls.stopped += 1; }
      };
    },
    getMt5Auth: async (pid) => ({ profileId: pid }),
    bridge: {
      snapshot: async () => JSON.parse(JSON.stringify(live)),
      close: async (ticket) => { calls.closed.push(ticket); live.positions = live.positions.filter((p) => p.ticket !== ticket); return { ok: true }; },
      cancel: async (ticket) => { calls.cancelled.push(ticket); live.pendingOrders = live.pendingOrders.filter((p) => p.ticket !== ticket); return { ok: true }; },
      setSl: async (ticket, price) => { calls.sl.push([ticket, price]); return { ok: true }; }
    },
    stopDaemon: () => {},
    killProfileMt5: async (pid) => { calls.killed.push(pid); }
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
  assert.equal(computeCapacityLeft({ freeBytes: 1 * GB, cpuPct: 10, startingCount: 0 }), 0);
  assert.equal(computeCapacityLeft({ freeBytes: 3.3 * GB, cpuPct: 10, startingCount: 0 }), 5);
  assert.ok(computeCapacityLeft({ freeBytes: 128 * GB, cpuPct: 10, startingCount: 0 }) > 300);
});

test('a busy CPU reports the server as full', () => {
  assert.equal(computeCapacityLeft({ freeBytes: 64 * GB, cpuPct: 90, startingCount: 0 }), 0);
});

test('sessions that are still starting hold their slot', () => {
  assert.equal(computeCapacityLeft({ freeBytes: 3.3 * GB, cpuPct: 10, startingCount: 2 }), 3);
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
