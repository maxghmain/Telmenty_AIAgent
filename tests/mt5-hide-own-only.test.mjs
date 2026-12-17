// v2.237.0 — ซ่อนเฉพาะหน้าต่าง MT5 ที่ Telmenty เปิดเอง (17 ธ.ค. 2026 ผู้ใช้สั่ง) ตัว test จริงเป็น Python: mt5_hide_own_only_check.py
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { resolvePythonExecutable } = createRequire(import.meta.url)('../electron/mt5Bridge.cjs');
const py = process.platform === 'win32' ? resolvePythonExecutable() : null;

test('only MT5 windows opened by Telmenty are hidden', { skip: !py && 'needs Windows + Python' }, () => {
  const file = fileURLToPath(new URL('./mt5_hide_own_only_check.py', import.meta.url));
  const res = spawnSync(py.cmd, [...py.prefixArgs, file], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(res.status, 0, res.stderr);
});
