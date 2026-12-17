// v2.236.0 — ปิดโปรแกรมต้องปิดเฉพาะ MT5 ที่ Telmenty เปิดเอง (17 ธ.ค. 2026 ผู้ใช้สั่ง)
// spawnSync ถูก mock ก่อนโหลดโมดูลเสมอ: ห้ามมี taskkill จริงหลุดออกไปจาก test นี้
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'telmenty-236-'));
os.homedir = () => home;
const cp = require('node:child_process');
const kills = [];
let processList = '';
let listFails = false;
cp.spawnSync = (file, args = []) => {
  if (file === 'taskkill') { kills.push(args.join(' ')); return { status: 0 }; }
  if (file === 'powershell.exe') return listFails ? { status: 1, stdout: '' } : { status: 0, stdout: processList };
  return { status: 1, stdout: '' };
};
const bridge = require('../electron/mt5Bridge.cjs');

const EXNESS = 'C:\\Program Files\\MetaTrader 5 EXNESS\\terminal64.exe';
const XM = 'C:\\Program Files\\XM Global MT5\\terminal64.exe';
const PAGE = path.join(home, '.telmenty', 'trading', 'profiles', 'prof_a', 'mt5');
const ownedDir = path.join(home, '.telmenty', 'trading', 'mt5-owned');
const T0 = 134000000000000000n;
const record = (pid, exe, created) => {
  fs.mkdirSync(ownedDir, { recursive: true });
  fs.writeFileSync(path.join(ownedDir, `${pid}.json`), JSON.stringify({ exe, created: String(created) }));
};
const quit = (rows) => {
  kills.length = 0;
  processList = rows.map((r) => r.join('|')).join('\r\n');
  bridge.stopMt5Daemon('APP_QUIT');
  return kills.filter((k) => !/mt5Bridge\.exe/.test(k));
};

test('quitting never kills MetaTrader by image name', () => {
  quit([]);
  assert.deepEqual(kills.filter((k) => /IM (terminal64|metatester64)/i.test(k)), []);
});

test('an MT5 the user opened themselves survives', () => {
  assert.deepEqual(quit([[101, EXNESS, T0], [102, XM, T0]]), []);
});

test('an MT5 that Telmenty launched is closed by PID, its neighbours are not', () => {
  record(201, EXNESS, T0);
  assert.deepEqual(quit([[201, EXNESS, T0 + 5n], [202, EXNESS, T0]]), ['/F /T /PID 201']);
  assert.deepEqual(fs.readdirSync(ownedDir), [], 'records are cleared after quit');
});

test('a reused PID is not mistaken for the MT5 Telmenty launched', () => {
  record(301, EXNESS, T0);
  assert.deepEqual(quit([[301, EXNESS, T0 + 600_000_000n]]), []);
  record(302, EXNESS, T0);
  assert.deepEqual(quit([[302, XM, T0]]), []);
});

test('MT5 programs running from a trading page folder are Telmenty-owned', () => {
  fs.mkdirSync(PAGE, { recursive: true });
  assert.deepEqual(
    quit([[401, path.join(PAGE, 'terminal64.exe'), T0], [402, path.join(PAGE, 'MetaEditor64.exe'), T0], [403, 'C:\\Program Files\\XM Global MT5\\MetaEditor64.exe', T0]]),
    ['/F /T /PID 401', '/F /T /PID 402']
  );
});

test('when the process list cannot be read, nothing is killed', () => {
  record(501, EXNESS, T0);
  listFails = true;
  assert.deepEqual(quit([[501, EXNESS, T0]]), []);
  listFails = false;
  assert.equal(fs.existsSync(path.join(ownedDir, '501.json')), true, 'record kept for the next quit');
});

test('the Python bridge records every terminal it launches', () => {
  const py = fs.readFileSync(new URL('../electron/mt5Bridge.py', import.meta.url), 'utf8');
  assert.match(py, /_record_owned_terminal\(int\(proc\.pid\), terminal_path\)/);
  assert.match(py, /_record_owned_terminal\(new_pid, mt5_path\)/);
});
