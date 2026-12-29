// ทดสอบ Auto your trade ฝั่งโปรแกรม: อ่าน Input, กันแทรกค่าตั้ง และลำดับการเปิด EA (19 ธ.ค. 2026) [RULE-28]
// ใช้ MT5 และ Bridge จำลอง ไม่เปิดโปรแกรมจริง
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createEaTrader, parseTemplateInputs, buildStartIni, pickInspectReason } = require('../electron/eaTrader.cjs');

// 22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง: ไม่เปิดให้ EA ใช้ DLL ต้องบอกผู้ใช้ตรงๆ ไม่ใช่ขึ้น Log ที่ไม่เกี่ยวข้อง
test('inspect reason names the DLL and ignores the MCP bind noise', () => {
  const noise = '745\tMCP\tbind error on 127.0.0.1:22346 [Only one usage of each socket address (10048)]';
  const dll = pickInspectReason(['cannot load \'C:\\x\\foo.dll\' [DLL loading is not allowed]', noise]);
  assert.equal(dll.usesDll, true);
  assert.match(dll.clue, /DLL loading is not allowed/);
  const other = pickInspectReason(['expert ea initialization failed', noise]);
  assert.equal(other.usesDll, false);
  assert.match(other.clue, /initialization failed/);
  assert.deepEqual(pickInspectReason([noise, '']), { usesDll: false, clue: '' });
});

test('inputs are read from a chart template', () => {
  const tpl = '<chart>\r\n<expert>\r\nname=ea\r\n<inputs>\r\nLots=0.10\r\nPeriod=12\r\nUseTP=true\r\nNote=a=b\r\n=== Group ===\r\n</inputs>\r\n</expert>';
  assert.deepEqual(parseTemplateInputs(tpl).map((x) => `${x.name}:${x.type}:${x.value}`), ['Lots:float:0.10', 'Period:int:12', 'UseTP:bool:true', 'Note:text:a=b']);
  assert.equal(parseTemplateInputs('<chart></chart>'), null);
});

test('start config always blocks DLLs and rejects injected lines', () => {
  const ini = buildStartIni({ expert: 'telmenty\\ea', symbol: 'XAUUSDm', timeframe: 'M5' });
  assert.match(ini, /AllowDllImport=0/);
  assert.match(ini, /AllowLiveTrading=0/);
  assert.throws(() => buildStartIni({ cred: { login: '1', password: 'x\r\nAllowDllImport=1', server: 's' } }));
  assert.throws(() => buildStartIni({ expert: 'e', symbol: 'A\r\nB', timeframe: 'M5' }));
});

async function scenario({ tradeMode = 0, allowReal = false, history = null } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-ea-'));
  const source = path.join(home, 'src', 'terminal64.exe');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, 'x');
  const ea = Buffer.from('EX5\x02data');
  const launches = [];
  let running = false;
  const pair = {};
  const trader = createEaTrader({
    home, os, appVersion: 't', isAdmin: () => true, getDeviceId: async () => 'device-one',
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() },
    listBrokers: () => ['XM'], sourceExeForBroker: () => source, anySourceExe: () => source,
    fetchFile: async () => ({ ok: true, base64: ea.toString('base64') }),
    fetchSync: async (body) => { pair.publicKey = body.publicKey; (pair.sessions ||= []).push(...(body.sessions || [])); return { ok: true, sessions: pair.job ? [pair.job] : [], inspect: [] }; },
    stopDaemon: async () => {}, listPids: async () => (running ? [999_999] : []), wait: async () => { running = false; },
    spawn: (exe, args) => {
      const ini = fs.readFileSync(args[1].slice('/config:"'.length, -1), 'utf16le');
      launches.push(ini);
      if (ini.includes('Expert=')) {
        fs.mkdirSync(path.join(path.dirname(exe), 'logs'), { recursive: true });
        fs.writeFileSync(path.join(path.dirname(exe), 'logs', 'a.log'), 'expert ea (XAUUSD,M5) loaded successfully');
      }
      return {};
    },
    bridge: {
      snapshot: async () => ({ ok: true, login: 555, tradeMode, balance: 1, equity: 1, positions: [], pendingOrders: [] }),
      close: async () => {}, cancel: async () => {}, candles: async () => ({ candles: [] }),
      ...(history ? { historyPositions: async () => history() } : {})
    }
  });
  await trader.setEnabled(true, {});
  await new Promise((r) => setTimeout(r, 20));
  const aesKey = crypto.randomBytes(32), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  c.setAAD(Buffer.from('alice'));
  const ct = Buffer.concat([c.update(JSON.stringify({ login: '555', password: 'p', server: 'Demo' })), c.final(), c.getAuthTag()]);
  const k = crypto.publicEncrypt({ key: crypto.createPublicKey({ key: Buffer.from(pair.publicKey, 'base64'), format: 'der', type: 'spki' }), padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, aesKey);
  pair.job = {
    id: 'a'.repeat(32), userId: 'alice', fileId: 'f'.repeat(32), sha256: crypto.createHash('sha256').update(ea).digest('hex'), broker: 'XM', desired: 'RUN', revision: 1, allowReal,
    credEnc: JSON.stringify({ k: k.toString('base64'), iv: iv.toString('base64'), ct: ct.toString('base64') }),
    config: { symbol: 'XAUUSD', timeframe: 'M5', values: { Lots: '0.02' } }
  };
  await trader.tick();
  await trader.idle();
  if (history) { await trader.tick(); await trader.idle(); }
  const state = trader.getState();
  await trader.setEnabled(false);
  return { launches, state, home, reported: () => pair.sessions };
}

test('account is checked before the EA is loaded, then it runs', async () => {
  const { launches, state, home } = await scenario();
  assert.equal(state.sessions[0].status, 'RUNNING', state.sessions[0].error);
  assert.equal(launches.length, 2);
  assert.doesNotMatch(launches[0], /Expert=/);
  assert.match(launches[1], /Expert=telmenty\\ea/);
  assert.equal(fs.existsSync(path.join(home, '.telmenty', 'trading', 'profiles', `ea_${'a'.repeat(20)}`)), false);
});

test('a real account without permission never gets the EA', async () => {
  const { launches, state } = await scenario({ tradeMode: 2 });
  assert.equal(state.sessions[0].status, 'FAILED');
  assert.equal(launches.length, 1);
});

// 29 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ: นับเฉพาะไม้ที่ EA เปิดหลังเริ่มรัน และแปลงเวลา Server เป็น UTC
test('only trades the EA opened after it started are reported, in UTC', async () => {
  const offset = 7200;
  const now = Math.floor(Date.now() / 1000);
  const deal = (ticket, openReason, openedUtc) => ({ ticket, symbol: 'XAUUSD', side: 'BUY', volume: 0.01, openTime: openedUtc + offset, closeTime: openedUtc + offset + 60, netProfit: 1, openReason, magic: 7 });
  const { reported } = await scenario({ history: () => ({ positions: [deal(1, 3, now - 86000), deal(2, 0, now + 1), deal(3, 3, now + 1)], serverOffsetSec: offset }) });
  const sent = reported().flatMap((s) => s.snapshot?.history || []);
  assert.deepEqual(sent.map((h) => h.ticket), ['3']);
  assert.equal(sent[0].openedAt, (now + 1) * 1000);
  assert.equal(sent[0].verified, true);
});
