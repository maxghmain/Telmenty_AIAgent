/**
 * ============================================================================
 * ระบบ Chromium + AI Auto-Updater สำหรับ Free Model Hub (electron/hubHarvester.cjs)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   ใช้ Chromium แบบซ่อน (Sandboxed Hidden BrowserWindow) เข้าไปอ่านหน้าเว็บโมเดลฟรี
 *   เช่น OpenRouter Free Models แล้วใช้ API Key ที่มีอยู่ใน Pool ช่วยสกัดรายชื่อโมเดลใหม่ๆ
 *   บันทึกลง ~/.telmenty/hub/dynamic-models.json ทุกๆ 10 นาทีเมื่อผู้ใช้ออนไลน์
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-26 | Thanaphon Phetsuwan | สร้างโมดูล Chromium Harvester + 10-Minute Auto-Sync
 */

const { BrowserWindow, net } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

const ALLOWED_HARVEST_URLS = [
  'https://openrouter.ai/models?variant=free'
];

/**
 * ใช้ Chromium แบบซ่อน (Strict Sandbox) โหลดหน้าเว็บและดึงข้อความออกมาอย่างปลอดภัย
 * @param {string} targetUrl
 * @returns {Promise<string>}
 */
async function harvestWithHiddenChromium(targetUrl) {
  if (!ALLOWED_HARVEST_URLS.includes(targetUrl)) {
    throw new Error(`ไม่อนุญาตให้ Harvest URL นอก Allowlist: ${targetUrl}`);
  }
  const hiddenWin = new BrowserWindow({
    show: false,
    width: 1024,
    height: 768,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true
    }
  });

  try {
    await hiddenWin.loadURL(targetUrl);
    // รอให้หน้า SPA เรนเดอร์รายการโมเดลสักครู่
    await new Promise((r) => setTimeout(r, 2500));
    const text = await hiddenWin.webContents.executeJavaScript(
      'document.body ? document.body.innerText.slice(0, 9000) : ""'
    );
    return String(text || '');
  } finally {
    if (!hiddenWin.isDestroyed()) hiddenWin.destroy();
  }
}

/**
 * ดึงและอัปเดตรายชื่อโมเดลฟรีเข้า ~/.telmenty/hub/dynamic-models.json
 */
async function syncFreeModelsHub({ hubFile, PROVIDER_ENDPOINTS, readKeyVault, decryptSecret, callProviderApi }) {
  if (!net.isOnline()) {
    return { skipped: true, reason: 'offline' };
  }

  const discoveredOpenRouter = new Set(PROVIDER_ENDPOINTS.openrouter?.fallbackModels || []);

  // 1) ดึงจาก OpenRouter Public API
  try {
    const res = await fetch('https://openrouter.ai/api/v1/models');
    if (res.ok) {
      const data = await res.json();
      for (const m of data.data || []) {
        if (String(m.id || '').endsWith(':free')) {
          discoveredOpenRouter.add(m.id);
        }
      }
    }
  } catch {
    // ข้ามหากเครือข่ายช้า
  }

  // 2) ใช้ Chromium แบบซ่อนเข้าเว็บ OpenRouter Free Models แล้วใช้ AI Key ช่วยสกัดชื่อโมเดลเพิ่ม
  let aiParsedCount = 0;
  try {
    const pageText = await harvestWithHiddenChromium('https://openrouter.ai/models?variant=free');
    const regexMatches = pageText.match(/[a-z0-9-]+\/[a-z0-9._-]+:free/gi) || [];
    for (const id of regexMatches) discoveredOpenRouter.add(id);

    const entries = await readKeyVault();
    const activeKey = entries.find((e) => e.status === 'active');
    if (activeKey && pageText.length > 100) {
      try {
        const apiKey = decryptSecret(activeKey);
        const aiRes = await callProviderApi(
          activeKey,
          apiKey,
          [{ role: 'user', content: `Extract only OpenRouter free model IDs ending with :free as a JSON array of strings from this text:\n${pageText.slice(0, 3500)}` }],
          'Return ONLY a valid JSON array of strings, nothing else.'
        );
        const arrMatch = String(aiRes.text || '').match(/\[[\s\S]*\]/);
        if (arrMatch) {
          const parsed = JSON.parse(arrMatch[0]);
          if (Array.isArray(parsed)) {
            for (const id of parsed) {
              if (typeof id === 'string' && id.endsWith(':free')) {
                discoveredOpenRouter.add(id.trim());
                aiParsedCount++;
              }
            }
          }
        }
      } catch {
        // Fallback ใช้ผลจาก Regex + JSON API
      }
    }
  } catch {
    // ข้ามหากโหลด Chromium ไม่สำเร็จ
  }

  const updatedList = Array.from(discoveredOpenRouter);
  if (PROVIDER_ENDPOINTS.openrouter) {
    PROVIDER_ENDPOINTS.openrouter.fallbackModels = updatedList;
  }

  const snapshot = {
    updatedAt: new Date().toISOString(),
    aiParsedCount,
    openrouterFreeModels: updatedList
  };
  await fs.mkdir(path.dirname(hubFile), { recursive: true });
  await fs.writeFile(hubFile, JSON.stringify(snapshot, null, 2), 'utf8');
  return snapshot;
}

module.exports = {
  harvestWithHiddenChromium,
  syncFreeModelsHub
};
