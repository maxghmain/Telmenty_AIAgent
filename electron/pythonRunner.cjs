/**
 * ============================================================================
 * ตัวรันสคริปต์ Python สำหรับงาน Bulk-Ops (electron/pythonRunner.cjs)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   ช่วยให้ AI Agent จัดการงานปริมาณมาก (แก้โค้ดหลายร้อย/พันบรรทัดข้ามหลายไฟล์,
 *   สร้าง Seed Data, แปลง JSON/CSV/SQL, วิเคราะห์โครงสร้างโปรเจกต์) ได้ใน 1 รอบ
 *   แทนการเรียก read_file/edit_file ทีละไฟล์ซึ่งช้าและเปลือง Token
 *
 * ความปลอดภัย:
 *   - ทำงานภายใต้ Workspace Path Jail (cwd = safeRoot)
 *   - บังคับ UTF-8 (PYTHONIOENCODING=utf-8, PYTHONUTF8=1) รองรับภาษาไทยบน Windows
 *   - บล็อกคำสั่งทำลายล้างระบบและ taskkill แบบเหมารวม
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-28 | Thanaphon Phetsuwan | สร้าง Python Bulk-Ops Runner (v2.18.0)
 */

const { spawn } = require('node:child_process');
const { resolveSafeWorkspacePath, validateProcessKillCommand } = require('./security.cjs');

const MAX_OUTPUT_CHARS = 16000;
const DEFAULT_TIMEOUT_MS = 30000;

/**
 * ตรวจสอบความปลอดภัยของโค้ด Python ก่อนรัน
 * @param {string} script
 */
function validatePythonScript(script) {
  const code = String(script || '').trim();
  if (!code) {
    return { allowed: false, reason: 'สคริปต์ Python ว่างเปล่า' };
  }
  if (code.length > 120000) {
    return { allowed: false, reason: 'สคริปต์ Python มีขนาดใหญ่เกิน 120 KB' };
  }

  const dangerousPatterns = [
    { re: /shutil\.rmtree\s*\(\s*['"]\s*(?:\/|[A-Za-z]:\\{1,2})\s*['"]\s*\)/i, reason: 'ห้ามลบโฟลเดอร์ระดับ Root ของระบบ' },
    { re: /\b(?:format\s+[a-z]:|rm\s+-rf\s+\/|shutdown\s+\/[sr])/i, reason: 'พบคำสั่งทำลายล้างระดับระบบในสคริปต์ Python' },
    { re: /taskkill\s+\/IM\b|Stop-Process\s+-Name\b/i, reason: 'ห้ามเรียก taskkill /IM หรือ Stop-Process -Name แบบเหมารวม' }
  ];
  for (const item of dangerousPatterns) {
    if (item.re.test(code)) {
      return { allowed: false, reason: item.reason };
    }
  }

  // ตรวจซ้ำหากมีการเรียก taskkill ผ่าน subprocess
  const killMatches = code.match(/taskkill[^\r\n'"]+/gi) || [];
  for (const km of killMatches) {
    const check = validateProcessKillCommand(km, [process.pid, process.ppid]);
    if (!check.allowed) {
      return { allowed: false, reason: check.reason };
    }
  }

  return { allowed: true, reason: '' };
}

/**
 * รันสคริปต์ Python ผ่าน stdin ภายใต้ Workspace Root (ไม่ทิ้งไฟล์ขยะในโปรเจกต์)
 */
async function runPythonScript({ workspaceRoot, script, purpose = '', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const safeRoot = resolveSafeWorkspacePath(workspaceRoot, '.');
  const check = validatePythonScript(script);
  if (!check.allowed) {
    return { ok: false, error: check.reason, purpose };
  }

  const safeTimeout = Math.min(Math.max(Number(timeoutMs) || DEFAULT_TIMEOUT_MS, 2000), 60000);

  const execWithBinary = (bin, baseArgs) => new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const child = spawn(bin, [...baseArgs, '-'], {
      cwd: safeRoot,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1'
      }
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, safeTimeout);

    child.stdout.on('data', (chunk) => {
      if (stdout.length < MAX_OUTPUT_CHARS) {
        stdout += chunk.toString('utf8');
      }
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_OUTPUT_CHARS) {
        stderr += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      resolve({ ok: false, spawnError: err.code || err.message, error: err.message });
    });

    child.on('close', (exitCode) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      resolve({
        ok: !timedOut && exitCode === 0,
        purpose: String(purpose || '').slice(0, 140),
        exitCode: timedOut ? 124 : (exitCode ?? 1),
        timedOut,
        stdout: stdout.slice(0, MAX_OUTPUT_CHARS),
        stderr: stderr.slice(0, MAX_OUTPUT_CHARS)
      });
    });

    child.stdin.write(String(script || ''), 'utf8');
    child.stdin.end();
  });

  // ลองเรียก python ก่อน หากไม่พบให้ fallback ไป py -3
  let res = await execWithBinary('python', []);
  if (res.spawnError === 'ENOENT') {
    res = await execWithBinary('py', ['-3']);
  }
  if (res.spawnError === 'ENOENT') {
    return {
      ok: false,
      purpose,
      error: 'ไม่พบ Python (python / py -3) ใน PATH ของเครื่อง — กรุณาติดตั้ง Python 3 หรือใช้เครื่องมือ Node/JS แทน'
    };
  }
  return res;
}

module.exports = {
  validatePythonScript,
  runPythonScript
};
