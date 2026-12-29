/**
 * ============================================================================
 * Electron Main Process (electron/main.cjs)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   ศูนย์กลางควบคุม Lifecycle, Security Headers (CSP), Native File Dialogs,
 *   การจัดการ Preset JSON, ตู้เก็บ API Key เข้ารหัส (safeStorage),
 *   และตัวกลาง (AI Gateway + Sandboxed Workspace Tools) สำหรับรัน AI Agent แบบ Antigravity/Claude
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-26 | Thanaphon Phetsuwan | พัฒนาโครงสร้าง Electron Clean MVVM + Multi-Provider Key Rotation Gateway
 */

const { app, BrowserWindow, Menu, ipcMain, dialog, clipboard, safeStorage, shell, session, powerMonitor } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const crypto = require('node:crypto');
const { exec, execFile, spawn } = require('node:child_process');
const { runPythonScript } = require('./pythonRunner.cjs');
const { AutoTradingEngine, fetchYahooCandles, formatBacktestToCsv, formatBacktestToHtml } = require('./tradingEngine.cjs');
const { buildAiPlanPrompt } = require('./aiPlan.cjs');
const { BROKER_MT5_CATALOG, findBrokerMt5TerminalPath, downloadAndInstallBrokerMt5, listAvailableMt5Brokers, findMt5TerminalPath, installMt5Package, ensureMt5PythonReady, checkMt5Prerequisites, downloadAndInstallExnessMt5, stopMt5Daemon, setMt5BridgeLogger } = require('./mt5Bridge.cjs');
const mt5BridgeApi = require('./mt5Bridge.cjs');
const { createHubTrader } = require('./hubTrader.cjs');
const { createEaTrader } = require('./eaTrader.cjs');
const { listTerminalPids } = require('./mt5BrandGuard.cjs');
const { createCloudClient } = require('./cloudClient.cjs');
const { createRemoteLogger } = require('./remoteLog.cjs');
const { OrderManagerService } = require('./orderManager.cjs');
const { createBrandGuard } = require('./mt5BrandGuard.cjs');
const mt5Profile = require('./mt5Profile.cjs');
const {
  appendBrainTranscript,
  externalizeStepOutput,
  createFileSnapshot,
  restoreFileSnapshot,
  appendSecurityAuditLog
} = require('./brainManager.cjs');
const agentMemory = require('./agentMemory.cjs');
const { buildStarterFiles, findRequiredFramework } = require('./webStarter.cjs');
const {
  MAX_FILE_SIZE_BYTES,
  BLOCKED_SEGMENTS,
  toSafeArray,
  resolveSafeWorkspacePath,
  generateSafeFileName,
  isKeyPoolEligible,
  reconcileExpiredCooldowns,
  isLongRunningCommand,
  appendErrorLog,
  appendTraceLog,
  validateProcessKillCommand,
  TRUSTED_DATA_PROVIDERS,
  resolveEffectiveTrustTier,
  applyFlexiblePatch,
  STRICT_CSP_HEADER
} = require('./security.cjs');
const {
  readModelScoresSync,
  recordModelTurnOutcome,
  recordTaskTelemetry,
  getModelScore,
  recordTaskHistory,
  readTaskStatsSync
} = require('./telemetry.cjs');
const { syncFreeModelsHub } = require('./hubHarvester.cjs');
const { translateThaiToEnglish } = require('./translator.cjs');

const APP_ROOT = path.resolve(__dirname, '..');
const SEED_PRESETS_DIR = path.join(APP_ROOT, 'data', 'presets');
// เก็บสมอง (Brain), Presets, Sessions และ Encrypted Key Vault ไว้ใน C:\Users\<user>\.telmenty
// เพื่อให้จำค่า Workspace/Session ข้ามการรีเฟรชและอัปเดตตัวติดตั้ง .exe ได้ตลอด
const DATA_ROOT = path.join(os.homedir(), '.telmenty');
const BRAIN_DIR = path.join(DATA_ROOT, 'brain');
const BRAIN_STATE_FILE = path.join(BRAIN_DIR, 'state.json');
const HUB_DIR = path.join(DATA_ROOT, 'hub');
const HUB_DYNAMIC_FILE = path.join(HUB_DIR, 'dynamic-models.json');
const GENERATED_DIR = path.join(DATA_ROOT, 'generated');
const PRESETS_DIR = path.join(DATA_ROOT, 'presets');
const SESSIONS_DIR = path.join(DATA_ROOT, 'sessions');
const VAULT_DIR = path.join(DATA_ROOT, 'vault');
const VAULT_FILE = path.join(VAULT_DIR, 'keys.enc.json');
const LOGS_DIR = path.join(DATA_ROOT, 'logs');
const TELEMETRY_DIR = path.join(DATA_ROOT, 'telemetry');

// สร้างโฟลเดอร์ ~/.telmenty ทันทีที่โปรแกรมเริ่มทำงาน (Sync) ป้องกัน Error หาโฟลเดอร์ไม่เจอ
for (const dir of [DATA_ROOT, BRAIN_DIR, HUB_DIR, GENERATED_DIR, PRESETS_DIR, SESSIONS_DIR, VAULT_DIR, LOGS_DIR, TELEMETRY_DIR]) {
  fsSync.mkdirSync(dir, { recursive: true });
}

const cloudClient = createCloudClient({
  dataRoot: DATA_ROOT,
  safeStorage,
  onSessionRevoked: (reason, pub) => {
    logAppWarn('cloud:sessionRevoked', reason || 'Session revoked');
    syncEngineWithCloudAuth();
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) {
        w.webContents.send('cloud:stateChanged', pub);
      }
    }
  }
});

function emitCloudTelemetry(purpose, rawTelemetry = null) {
  const pub = cloudClient.getPublicState();
  const payload = pub.isPrivileged && rawTelemetry
    ? {
        masked: false,
        purpose,
        providerId: rawTelemetry.providerId,
        modelId: rawTelemetry.modelId,
        keyMask: rawTelemetry.keyMask,
        ownerUsername: rawTelemetry.ownerUsername || 'pool',
        at: new Date().toISOString()
      }
    : {
        masked: true,
        purpose,
        label: 'AI Pool: Connected',
        at: new Date().toISOString()
      };
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) {
      w.webContents.send('cloud:telemetry', payload);
    }
  }
}

// สำเนา Error Log ขึ้น D1 (app_error_logs) ทุก 60 วินาที ไว้ Debug จากเว็บ (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
const remoteLogger = createRemoteLogger({
  send: (entries) => cloudClient.reportClientLogs(entries, app.getVersion())
});
remoteLogger.start();

function logAppError(source, errOrMsg, meta = {}, level = 'ERROR') {
  try {
    const file = appendErrorLog(LOGS_DIR, source, errOrMsg, meta, level);
    remoteLogger.enqueue(source, errOrMsg, level, meta);
    return file;
  } catch {
    return '';
  }
}

function logAppWarn(source, msg, meta = {}) {
  return logAppError(source, msg, meta, 'WARN');
}

// ดัก Crash และ Unhandled Error ทุกระดับลง ~/.telmenty/logs/ เพื่อไม่ให้โปรแกรมหลุดเงียบๆ (27 พ.ย. ผู้ใช้สั่ง)
function logTrace(event, detail = {}) {
  try {
    appendTraceLog(LOGS_DIR, event, detail);
    // Trace (วงจรชีวิตโปรแกรม) ส่งขึ้น D1 ด้วย (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
    remoteLogger.enqueue(`trace:${event}`, event, 'TRACE', detail && typeof detail === 'object' ? detail : { detail: String(detail ?? '') });
  } catch {
    // ข้ามหากเขียน Trace ไม่สำเร็จ
  }
}

process.on('uncaughtException', (err) => {
  logAppError('main:uncaughtException', err);
  logTrace('main:uncaughtException', { message: err?.message || String(err) });
});
process.on('unhandledRejection', (reason) => {
  logAppError('main:unhandledRejection', reason);
  logTrace('main:unhandledRejection', { reason: reason?.message || String(reason) });
});
process.on('SIGINT', () => {
  logTrace('process:SIGINT', { pid: process.pid });
});
process.on('SIGTERM', () => {
  logTrace('process:SIGTERM', { pid: process.pid });
});
process.on('exit', (code) => {
  logTrace('process:exit', { code, pid: process.pid });
});
app.on('render-process-gone', (_event, _webContents, details) => {
  logAppError('main:render-process-gone', details?.reason || 'crashed', details || {});
  logTrace('main:render-process-gone', details || {});
});
app.on('child-process-gone', (_event, details) => {
  logAppError('main:child-process-gone', details?.reason || 'gone', details || {});
  logTrace('main:child-process-gone', details || {});
});

/** รายชื่อ URL ของ Hub ที่อนุญาตให้เปิดผ่านเบราว์เซอร์ภายนอกเท่านั้น (Allowlist ป้องกัน Open Redirect) */
const ALLOWED_EXTERNAL_HOSTS = new Set([
  'telment-platform.pages.dev',
  'aistudio.google.com',
  'console.groq.com',
  'cloud.cerebras.ai',
  'openrouter.ai',
  'console.mistral.ai',
  'huggingface.co',
  'github.com',
  'dashboard.cohere.com',
  'build.nvidia.com',
  'cloud.sambanova.ai',
  'api.together.xyz',
  'dash.cloudflare.com',
  'opencode.ai',
  'app.kilo.ai',
  'kob-ai.dev',
  'token.llm7.io',
  'www.ovhcloud.com',
  'open.bigmodel.cn',
  'chutes.ai',
  'glhf.chat',
  'ollama.com',
  'modelscope.cn',
  'platform.agnes-ai.com',
  'app.gonkabroker.com',
  'cloud.siliconflow.cn'
]);

/** ค่าตั้งต้นการเชื่อมต่อของแต่ละ Free Provider (OpenAI-Compatible หรือ Gemini REST) */
const PROVIDER_ENDPOINTS = {
  gemini: {
    type: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/models',
    modelsUrl: 'https://generativelanguage.googleapis.com/v1beta/models',
    defaultModel: 'gemini-3.8-flash',
    // บรรจุโมเดล Gemini Free Tier ที่ใช้งาน Text/Agent ได้จริง (อัปเดต 30 พ.ย. ตัดรุ่น 2.5/26b ที่ API คืน 404 ออก)
    // 1 Model = 1 Pool Slot พร้อมสลับอัตโนมัติเมื่อ RPM/TPM/RPD เต็ม
    fallbackModels: [
      'gemini-3.8-flash',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite-preview',
      'gemini-3.6-flash',
      'gemini-4-hydrogen',
      'gemini-3-flash-preview',
      'gemma-4-31b-it'
    ]
  },
  groq: {
    type: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
    modelsUrl: 'https://api.groq.com/openai/v1/models',
    defaultModel: 'openai/gpt-oss-20b',
    // บรรจุโมเดล Groq Cloud ทั้ง 8 ตัว (เรียงโมเดลสนทนาหลักไว้ก่อน ตามด้วยโมเดลเสริม)
    // 1 Model = 1 Pool Slot หากโมเดลใดติด Limit จะสลับไปโมเดลถัดไปในคีย์เดียวกันทันที
    fallbackModels: [
      'openai/gpt-oss-20b',
      'openai/gpt-oss-120b',
      'qwen/qwen3.8-27b',
      'openai/gpt-oss-safeguard-20b',
      'meta-llama/llama-prompt-guard-2-86m',
      'meta-llama/llama-prompt-guard-2-22m',
      'whisper-large-v3',
      'whisper-large-v3-turbo'
    ]
  },
  cerebras: {
    type: 'openai',
    baseUrl: 'https://api.cerebras.ai/v1/chat/completions',
    defaultModel: 'llama-3.3-70b'
  },
  // Kob AI API (OpenAI-compatible Free Model Gateway 8 ธ.ค. 2026 ผู้ใช้สั่ง)
  kobai: {
    type: 'openai',
    baseUrl: 'https://kob-ai.dev/v1/chat/completions',
    modelsUrl: 'https://kob-ai.dev/v1/models',
    defaultModel: 'deepseek-v4.1-flash',
    fallbackModels: [
      'deepseek-v4.1-flash',
      'deepseek-v4.1-flash:1017',
      'google/gemini-3.8-flash',
      'anthropic/claude-haiku-5.5',
      'anthropic/claude-sonnet-5.5',
      'openai/gpt-6.2-astra-pro',
      'qwen/qwen4-max',
      'x-ai/grok-4.7',
      'glm-5.4',
      'mistral-large-4',
      'gemma4:31b'
    ]
  },
  openrouter: {
    type: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    modelsUrl: 'https://openrouter.ai/api/v1/models',
    defaultModel: 'google/gemma-4-31b-it:free',
    // บรรจุโมเดล OpenRouter (:free) จาก https://openrouter.ai/models?variant=free ทั้ง 11 ตัว
    fallbackModels: [
      'google/gemma-4-31b-it:free',
      'google/gemma-4-26b-a4b-it:free',
      'nvidia/nemotron-3.5-super-vl:free',
      'nvidia/nemotron-3.5-lightning:free',
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
      'inclusionai/ling-3.2-flash:free',
      'baidu/ernie-5.5-flash-preview:free',
      'liquid/lfm-3-1.7b:free',
      'particle-ai/particle-1:free',
      'recursive/flint-v1.0:free'
    ]
  },
  mistral: {
    type: 'openai',
    baseUrl: 'https://api.mistral.ai/v1/chat/completions',
    defaultModel: 'mistral-small-latest'
  },
  github: {
    type: 'openai',
    baseUrl: 'https://models.inference.ai.azure.com/chat/completions',
    defaultModel: 'gpt-4o-mini'
  },
  cohere: {
    type: 'cohere',
    baseUrl: 'https://api.cohere.com/v2/chat',
    modelsUrl: 'https://api.cohere.com/v1/models?endpoint=chat',
    defaultModel: 'command-a-03-2025',
    fallbackModels: [
      'command-a-plus-05-2026',
      'command-a-reasoning-08-2025',
      'command-a-vision-07-2025',
      'command-a-translate-08-2025',
      'command-r-plus-08-2024',
      'command-r-08-2024',
      'command-r7b-12-2024',
      'command-r7b-arabic-02-2025',
      'c4ai-aya-expanse-32b',
      'c4ai-aya-vision-32b',
      'north-mini-code-1.0',
      'north-small-translate-1.0',
      'tiny-aya-global',
      'tiny-aya-earth',
      'tiny-aya-fire',
      'tiny-aya-water'
    ]
  },
  huggingface: {
    type: 'openai',
    baseUrl: 'https://router.huggingface.co/v1/chat/completions',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct'
  },
  nvidia: {
    type: 'openai',
    baseUrl: 'https://integrate.api.nvidia.com/v1/chat/completions',
    modelsUrl: 'https://integrate.api.nvidia.com/v1/models',
    defaultModel: 'z-ai/glm-5.3-flash',
    fallbackModels: [
      'meta/llama-3.3-70b-instruct',
      'meta/llama-3.1-8b-instruct',
      'poolside/laguna-xs-2.1',
      'moonshotai/kimi-k2.6',
      'qwen/qwen2.5-coder-32b-instruct',
      'deepseek-ai/deepseek-r1',
      'nvidia/llama-3.1-nemotron-70b-instruct'
    ]
  },
  // 12 ค่าย Free API ไม่ต้องผูกบัตร ซิงค์ Model IDs จริงจาก awesome-freellm-apis-main (28 พ.ย. ผู้ใช้สั่ง)
  opencode: {
    type: 'openai',
    baseUrl: 'https://opencode.ai/zen/v1/chat/completions',
    modelsUrl: 'https://opencode.ai/zen/v1/models',
    defaultModel: 'space-bunny-free',
    fallbackModels: ['space-bunny-free']
  },
  kilocode: {
    type: 'openai',
    baseUrl: 'https://api.kilo.ai/api/gateway/chat/completions',
    modelsUrl: 'https://api.kilo.ai/api/gateway/models',
    defaultModel: 'dots-studio-dots-3-note-preview-free',
    fallbackModels: ['recursive/flint-v1.0:free', 'xingchen-agi/xing4.0-29b-a4b:free']
  },
  llm7: {
    type: 'openai',
    baseUrl: 'https://api.llm7.io/v1/chat/completions',
    modelsUrl: 'https://api.llm7.io/v1/models',
    defaultModel: 'glm-5.3-flash',
    fallbackModels: ['deepseek-v4-pro', 'DeepSeek-V4-Flash-0731', 'gpt-4o-mini']
  },
  ovhcloud: {
    type: 'openai',
    baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions',
    modelsUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models',
    defaultModel: 'qwen3.8-27b',
    fallbackModels: ['qwen3.6-27b', 'qwen3.5-9b'],
    allowAnonymous: true
  },
  zhipu: {
    type: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    defaultModel: 'glm-4.7',
    fallbackModels: ['glm-4.6', 'glm-4.5-air']
  },
  chutes: {
    type: 'openai',
    baseUrl: 'https://api.chutes.ai/v1/chat/completions',
    modelsUrl: 'https://api.chutes.ai/v1/models',
    defaultModel: 'deepseek-ai/DeepSeek-R1',
    fallbackModels: ['meta-llama/Meta-Llama-3.1-70B-Instruct']
  },
  glhf: {
    type: 'openai',
    baseUrl: 'https://glhf.chat/api/openai/v1/chat/completions',
    modelsUrl: 'https://glhf.chat/api/openai/v1/models',
    defaultModel: 'meta-llama/Meta-Llama-3.1-70B-Instruct',
    fallbackModels: ['mistralai/Mixtral-8x7B-Instruct-v0.1']
  },
  ollamacloud: {
    type: 'openai',
    baseUrl: 'https://ollama.com/v1/chat/completions',
    modelsUrl: 'https://ollama.com/v1/models',
    defaultModel: 'deepseek-v4-pro:0813',
    fallbackModels: ['minimax-m3']
  },
  modelscope: {
    type: 'openai',
    baseUrl: 'https://api-inference.modelscope.cn/v1/chat/completions',
    modelsUrl: 'https://api-inference.modelscope.cn/v1/models',
    defaultModel: 'deepseek-ai/DeepSeek-V4.1-Flash',
    fallbackModels: ['nex-agi/Nex-N2.5-mini', 'nex-agi/Nex-N2.5-Pro']
  },
  agnes: {
    type: 'openai',
    baseUrl: 'https://apihub.agnes-ai.com/v1/chat/completions',
    modelsUrl: 'https://apihub.agnes-ai.com/v1/models',
    defaultModel: 'agnes-3.0-flash',
    fallbackModels: ['agnes-2.5-flash']
  },
  gonka: {
    type: 'openai',
    baseUrl: 'https://proxy.gonkabroker.com/v1/chat/completions',
    modelsUrl: 'https://proxy.gonkabroker.com/v1/models',
    defaultModel: 'zai-org-glm-5-3-flash',
    fallbackModels: ['deepseek-ai-deepseek-v4-flash-0731', 'minimaxai-minimax-m2-7']
  },
  siliconflow: {
    type: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1/chat/completions',
    modelsUrl: 'https://api.siliconflow.cn/v1/models',
    defaultModel: 'tencent-hunyuan-mt-7b',
    fallbackModels: ['xingchenagi-xing4-0-29b']
  },
  sambanova: {
    type: 'openai',
    baseUrl: 'https://api.sambanova.ai/v1/chat/completions',
    defaultModel: 'Meta-Llama-3.3-70B-Instruct'
  },
  together: {
    type: 'openai',
    baseUrl: 'https://api.together.xyz/v1/chat/completions',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo-Free'
  }
};

/** สร้างโฟลเดอร์ ~/.telmenty อัตโนมัติหากยังไม่มี พร้อมย้าย/คัดลอกข้อมูลเดิมเข้าสมองกลาง */
async function ensureDataDirs() {
  await fs.mkdir(BRAIN_DIR, { recursive: true });
  await fs.mkdir(PRESETS_DIR, { recursive: true });
  await fs.mkdir(SESSIONS_DIR, { recursive: true });
  await fs.mkdir(VAULT_DIR, { recursive: true });

  // ย้ายคีย์เดิมจากโฟลเดอร์โปรเจกต์/userData เข้า ~/.telmenty ถ้ายังไม่มี
  try {
    await fs.access(VAULT_FILE);
  } catch {
    const legacyVaults = [
      path.join(APP_ROOT, 'data', 'vault', 'keys.enc.json'),
      path.join(app.getPath('userData'), 'data', 'vault', 'keys.enc.json')
    ];
    for (const src of legacyVaults) {
      try {
        await fs.copyFile(src, VAULT_FILE);
        break;
      } catch {
        // ข้ามถ้าไม่มีไฟล์เก่า
      }
    }
  }

  try {
    const existing = await fs.readdir(PRESETS_DIR);
    if (existing.length === 0) {
      const seeds = await fs.readdir(SEED_PRESETS_DIR);
      for (const file of seeds) {
        if (file.endsWith('.json')) {
          await fs.copyFile(path.join(SEED_PRESETS_DIR, file), path.join(PRESETS_DIR, file));
        }
      }
    }
  } catch {
    // ข้ามถ้าไม่มี seed presets
  }
}

/** ตรวจสอบความถูกต้องของชื่อไฟล์ Preset ป้องกัน Path Traversal */
function sanitizePresetFileName(name) {
  const base = path.basename(String(name || '').trim()).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!base) return generateSafeFileName('.json');
  return base.endsWith('.json') ? base : `${base}.json`;
}

/** Normalize โครงสร้าง Preset ให้ปลอดภัยก่อนบันทึกหรือส่งกลับ Renderer */
function normalizePresetData(raw = {}) {
  return {
    id: raw.id || crypto.randomUUID(),
    name: String(raw.name || 'Untitled Agent Preset').trim(),
    role: String(raw.role || '').trim(),
    objective: String(raw.objective || '').trim(),
    context: String(raw.context || '').trim(),
    workspaceRoot: String(raw.workspaceRoot || '').trim(),
    referencePaths: toSafeArray(raw.referencePaths),
    rules: toSafeArray(raw.rules),
    attentionAnchor: String(raw.attentionAnchor || '').trim(),
    updatedAt: new Date().toISOString()
  };
}

// ============================================================================
// ระบบจัดการ Key Vault เข้ารหัส (safeStorage)
// ============================================================================
async function readKeyVault() {
  await ensureDataDirs();
  try {
    const raw = await fs.readFile(VAULT_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [];
    let migrated = false;
    for (const item of list) {
      // อัปเกรดโมเดลเก่าของ Cohere (command-r-plus) และโมเดลที่ไม่ใช่ Chat ของ NVIDIA (fastino/gliner2-pii) อัตโนมัติ (28 พ.ย. ผู้ใช้สั่ง)
      if (item && item.provider === 'cohere' && item.model === 'command-r-plus') {
        item.model = 'command-a-03-2025';
        item.status = 'active';
        item.cooldownUntil = null;
        item.lastError = '';
        migrated = true;
      }
      if (item && item.provider === 'nvidia' && /gliner|pii|rerank|embed/i.test(String(item.model || ''))) {
        item.model = 'meta/llama-3.3-70b-instruct';
        item.status = 'active';
        item.cooldownUntil = null;
        item.lastError = '';
        migrated = true;
      }
      if (item && /bge-m3|bge-large|bge-base/i.test(String(item.model || ''))) {
        item.model = PROVIDER_ENDPOINTS[item.provider]?.defaultModel || 'zai-org/GLM-5.3-Flash';
        item.status = 'active';
        item.cooldownUntil = null;
        item.lastError = '';
        migrated = true;
      }
      if (item && item.provider === 'opencode' && item.model === 'mistral-large-4') {
        item.model = 'space-bunny-free';
        item.status = 'active';
        item.cooldownUntil = null;
        item.lastError = '';
        migrated = true;
      }
    }
    if (migrated) {
      await fs.writeFile(VAULT_FILE, JSON.stringify(list, null, 2), 'utf8').catch(() => {});
    }
    return list;
  } catch {
    return [];
  }
}

async function writeKeyVault(entries) {
  await ensureDataDirs();
  await fs.writeFile(VAULT_FILE, JSON.stringify(entries, null, 2), 'utf8');
}

function encryptSecret(plainText) {
  if (safeStorage.isEncryptionAvailable()) {
    return {
      encrypted: true,
      cipher: safeStorage.encryptString(plainText).toString('base64')
    };
  }
  // Fallback กรณี OS ไม่รองรับ DPAPI/Keychain (เข้ารหัส Base64 พร้อมติด Flag แจ้งเตือน)
  return {
    encrypted: false,
    cipher: Buffer.from(plainText, 'utf8').toString('base64')
  };
}

function decryptSecret(record) {
  const buf = Buffer.from(record.cipher, 'base64');
  if (record.encrypted && safeStorage.isEncryptionAvailable()) {
    return safeStorage.decryptString(buf);
  }
  return buf.toString('utf8');
}

function maskKey(plain) {
  if (!plain || plain.length < 8) return '****';
  return `${plain.slice(0, 4)}••••${plain.slice(-4)}`;
}

// ============================================================================
// สร้างหน้าต่างหลักพร้อม Security Hardening (RULE-5, RULE-9, Section 5.1)
// ============================================================================
let mainWindowRef = null;
let mainWindow = null;
let allowAppQuit = false;
const appTimers = [];

function cleanupAllWindowsAndTimers() {
  for (const t of appTimers) {
    try { clearInterval(t); } catch { /* ignore */ }
  }
  appTimers.length = 0;
  // หยุด Loop ส่ง Snapshot/รับคำสั่งเว็บของหมวดจัดการ Order (11 ธ.ค. 2026)
  try { if (omSyncTimer) clearTimeout(omSyncTimer); omSyncTimer = null; } catch { /* ignore */ }
  try {
    for (const eng of tradingEngines.values()) {
      if (eng && typeof eng.stopLoop === 'function') {
        eng.stopLoop();
      }
    }
  } catch { /* ignore */ }
  try { stopMt5Daemon('APP_QUIT'); } catch { /* ignore */ }
  for (const id of backgroundServices.keys()) {
    stopBackgroundService(id);
  }
  backgroundServices.clear();
  // ปิด HubTrader & EaTrader timers/processes ให้เรียบร้อยตอนออกจากระบบ ป้องกัน Process ค้างจนต้องรีสตาร์ทเครื่อง (แก้ชื่อตัวแปรให้ตรง 28 ธ.ค. 2026 รอบที่ 3) [RULE-17]
  try { hubTraderService?.stop?.(); } catch { /* ignore */ }
  try { eaTraderService?.stop?.(); } catch { /* ignore */ }
  if (webTesterLogs) {
    webTesterLogs.consoleErrors.length = 0;
    webTesterLogs.networkErrors.length = 0;
  }
  if (webTesterWin && !webTesterWin.isDestroyed()) {
    webTesterWin.destroy();
    webTesterWin = null;
  }
  if (chartVisionWin && !chartVisionWin.isDestroyed()) {
    chartVisionWin.destroy();
    chartVisionWin = null;
  }
}

function createMainWindow() {
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    width: 1420,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    frame: false,
    autoHideMenuBar: true,
    icon: path.join(APP_ROOT, 'public', 'img', 'logo-nobg.png'),
    backgroundColor: '#0b1020',
    title: 'Telmenty Agent AI',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: !app.isPackaged
    }
  });
  mainWindowRef = win;
  mainWindow = win;

  // ดักคำสั่งปิดหน้าต่างหลักเพื่อให้แสดง Popup ยืนยันและปิด Process ใน Task Manager 100% (9 ธ.ค. 2026 ผู้ใช้สั่ง)
  win.on('close', (event) => {
    if (allowAppQuit) return;
    event.preventDefault();
    if (hubModeBlocksExit()) return;
    let openCount = 0;
    let pendingCount = 0;
    for (const eng of tradingEngines.values()) {
      const st = eng ? eng.getState() : { openPositions: [], pendingOrders: [] };
      openCount += Array.isArray(st.openPositions) ? st.openPositions.length : 0;
      pendingCount += Array.isArray(st.pendingOrders) ? st.pendingOrders.length : 0;
    }
    if (!win.isDestroyed()) {
      win.webContents.send('app:confirmExitRequest', { openCount, pendingCount });
    }
  });

  // Anti-Reverse Engineering (2 ธ.ค. 2026 ผู้ใช้สั่ง): ปิด DevTools/ViewSource/ContextMenu ใน Production Build
  if (app.isPackaged) {
    win.webContents.on('before-input-event', (event, input) => {
      const key = String(input.key || '').toLowerCase();
      const ctrlOrMeta = input.control || input.meta;
      if (
        key === 'f12' ||
        (ctrlOrMeta && input.shift && (key === 'i' || key === 'j' || key === 'c')) ||
        (ctrlOrMeta && key === 'u')
      ) {
        event.preventDefault();
      }
    });
    win.webContents.on('context-menu', (event) => {
      event.preventDefault();
    });
    win.webContents.on('devtools-opened', () => {
      win.webContents.closeDevTools();
    });
  }

  // ป้องกันการเปิดหน้าต่างใหม่หรือ Redirect ออกนอกแอปโดยพลการ
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.loadFile(path.join(APP_ROOT, 'src', 'index.html'));
  return win;
}

// ป้องกันเปิดโปรแกรมซ้อนหลายตัว (Single Instance Lock) เพื่อให้ IPC Handler เป็นเวอร์ชันล่าสุดเสมอ
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const wins = BrowserWindow.getAllWindows();
    if (wins.length > 0) {
      if (wins[0].isMinimized()) wins[0].restore();
      wins[0].focus();
    }
  });
}

app.whenReady().then(async () => {
  await ensureDataDirs();

  // ติดตั้ง Security Headers (CSP, X-Frame-Options, X-Content-Type-Options) ตาม RULE-5
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [STRICT_CSP_HEADER],
        'X-Frame-Options': ['DENY'],
        'X-Content-Type-Options': ['nosniff'],
        'Referrer-Policy': ['no-referrer']
      }
    });
  });

  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  logTrace('app:window-all-closed', { platform: process.platform });
  if (process.platform !== 'darwin') app.quit();
});

// ============================================================================
// IPC Handlers: 0) Frameless Window Controls (Hide / Maximize / Exit)
// ============================================================================
ipcMain.handle('window:minimize', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  win?.minimize();
});

ipcMain.handle('window:maximizeToggle', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return false;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return win.isMaximized();
});

ipcMain.handle('window:close', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  win?.close();
});

ipcMain.handle('app:confirmExit', async (_event, { closeAllTrades = false } = {}) => {
  if (hubModeBlocksExit()) return { ok: false, code: 'HUB_MODE_ON' };
  try {
    const eng = ensureTradingEngine();
    eng.stopLoop();
    if (closeAllTrades) {
      await eng.ensureInitialized().catch(() => {});
      await eng.closeAllPositionsAndPending({ reason: 'USER_EXIT_CLOSE_ALL' }).catch(() => {});
    }
  } catch { /* ignore */ }
  allowAppQuit = true;
  cleanupAllWindowsAndTimers();
  if (mainWindowRef && !mainWindowRef.isDestroyed()) {
    mainWindowRef.destroy();
    mainWindowRef = null;
    mainWindow = null;
  }
  app.quit();
  setTimeout(() => app.exit(0), 150).unref();
  return { ok: true };
});

// ============================================================================
// IPC Handlers: 1) Native Windows File & Directory Dialogs
// ============================================================================
ipcMain.handle('dialog:selectFile', async (event, options = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, {
    title: options.title || 'เลือกไฟล์ (Select File)',
    properties: ['openFile'],
    filters: options.filters || [{ name: 'All Files', extensions: ['*'] }]
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('dialog:selectDirectory', async (event, options = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, {
    title: options.title || 'เลือกโฟลเดอร์ Workspace (Select Directory)',
    properties: ['openDirectory']
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('dialog:selectMultiplePaths', async (event, options = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, {
    title: options.title || 'เลือกหลายไฟล์หรือโฟลเดอร์ (Select Multiple Paths)',
    properties: ['openFile', 'multiSelections']
  });
  return res.canceled ? [] : res.filePaths;
});

// ============================================================================
// IPC Handlers: 2) Preset Lifecycle (Local JSON)
// ============================================================================
ipcMain.handle('presets:list', async () => {
  await ensureDataDirs();
  const files = await fs.readdir(PRESETS_DIR);
  const items = [];
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const content = await fs.readFile(path.join(PRESETS_DIR, file), 'utf8');
      const data = normalizePresetData(JSON.parse(content));
      items.push({ fileName: file, ...data });
    } catch {
      // ข้ามไฟล์ที่เสียหายโดยไม่ทำให้ระบบล่ม
    }
  }
  return items.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
});

ipcMain.handle('presets:load', async (_event, fileName) => {
  const safeName = sanitizePresetFileName(fileName);
  const fullPath = path.join(PRESETS_DIR, safeName);
  const content = await fs.readFile(fullPath, 'utf8');
  return { fileName: safeName, ...normalizePresetData(JSON.parse(content)) };
});

ipcMain.handle('presets:save', async (_event, payload = {}) => {
  await ensureDataDirs();
  const safeName = sanitizePresetFileName(payload.fileName || payload.preset?.name);
  const normalized = normalizePresetData(payload.preset || {});
  const fullPath = path.join(PRESETS_DIR, safeName);
  await fs.writeFile(fullPath, JSON.stringify(normalized, null, 2), 'utf8');
  return { fileName: safeName, preset: normalized };
});

ipcMain.handle('presets:delete', async (_event, fileName) => {
  const safeName = sanitizePresetFileName(fileName);
  await fs.unlink(path.join(PRESETS_DIR, safeName));
  return { ok: true };
});

ipcMain.handle('presets:import', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, {
    title: 'นำเข้า Preset JSON',
    properties: ['openFile'],
    filters: [{ name: 'JSON Files', extensions: ['json'] }]
  });
  if (res.canceled || !res.filePaths[0]) return null;
  const stat = await fs.stat(res.filePaths[0]);
  if (stat.size > MAX_FILE_SIZE_BYTES) {
    throw new Error('ไฟล์ Preset มีขนาดเกิน 5 MB');
  }
  const raw = JSON.parse(await fs.readFile(res.filePaths[0], 'utf8'));
  const normalized = normalizePresetData(raw);
  const newFileName = generateSafeFileName('.json');
  await fs.writeFile(path.join(PRESETS_DIR, newFileName), JSON.stringify(normalized, null, 2), 'utf8');
  return { fileName: newFileName, preset: normalized };
});

ipcMain.handle('presets:export', async (event, payload = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const normalized = normalizePresetData(payload.preset || {});
  const res = await dialog.showSaveDialog(win, {
    title: 'ส่งออก Preset JSON',
    defaultPath: sanitizePresetFileName(normalized.name),
    filters: [{ name: 'JSON Files', extensions: ['json'] }]
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  await fs.writeFile(res.filePath, JSON.stringify(normalized, null, 2), 'utf8');
  return { canceled: false, filePath: res.filePath };
});

// ============================================================================
// IPC Handlers: 3) Clipboard & Markdown Export
// ============================================================================
ipcMain.handle('clipboard:writeText', async (_event, text) => {
  clipboard.writeText(String(text || ''));
  return { ok: true };
});

ipcMain.handle('markdown:export', async (event, payload = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showSaveDialog(win, {
    title: 'บันทึก Master Prompt เป็นไฟล์ Markdown',
    defaultPath: payload.defaultName || 'master-prompt.md',
    filters: [{ name: 'Markdown', extensions: ['md'] }]
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  await fs.writeFile(res.filePath, String(payload.content || ''), 'utf8');
  return { canceled: false, filePath: res.filePath };
});

// ============================================================================
// IPC Handlers: 4) Encrypted Free API Key Vault & Hub
// ============================================================================
ipcMain.handle('vault:listKeys', async () => {
  // ป้องกันการดึง Key จาก Vault เข้า Renderer Memory สำหรับ User ทั่วไป (ให้เห็นเฉพาะ Admin/SuperAdmin) (2 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (!cloudClient.getPublicState().isPrivileged) {
    return [];
  }
  const entries = await readKeyVault();
  const now = Date.now();
  // รีเซ็ตคีย์และโมเดลที่หมดเวลาพักอัตโนมัติทันทีที่เปิดดูหรือรีเฟรช (27 พ.ย. ผู้ใช้สั่ง)
  if (reconcileExpiredCooldowns(entries, now)) {
    await writeKeyVault(entries);
  }
  return entries.map((e) => ({
    id: e.id,
    provider: e.provider,
    label: e.label,
    model: e.model,
    maskedKey: e.maskedKey,
    enabled: e.enabled !== false,
    status: e.enabled === false ? 'disabled' : (e.cooldownUntil && e.cooldownUntil > now ? 'cooldown' : (e.status || 'active')),
    cooldownUntil: e.cooldownUntil || null,
    poolSize: (PROVIDER_ENDPOINTS[e.provider]?.fallbackModels || [e.model]).length,
    usageCount: e.usageCount || 0,
    lastError: e.lastError || ''
  }));
});

/**
 * ทดสอบการเชื่อมต่อ API Key จริงกับ Provider เพื่อยืนยันว่าใช้งานได้ (28 พ.ย. ผู้ใช้สั่ง)
 */
async function testProviderApiKey({ provider, apiKey, model }) {
  const spec = PROVIDER_ENDPOINTS[provider];
  if (!spec) return { usable: false, status: 'invalid', error: `ไม่รองรับ Provider: ${provider}` };
  const modelsToProbe = Array.from(new Set([
    model || spec.defaultModel,
    spec.defaultModel,
    ...(spec.fallbackModels || []).slice(0, 1)
  ].filter(Boolean)));

  let lastErr = null;
  let liveFetched = false;
  for (let i = 0; i < modelsToProbe.length && i < 6; i++) {
    const m = modelsToProbe[i];
    const started = Date.now();
    const guard = createTimeoutSignal(undefined, 12_000);
    try {
      await callProviderApi({ provider, model: m }, apiKey, [{ role: 'user', content: 'hi' }], '', m, guard.signal);
      return { usable: true, status: 'active', testedModel: m, latencyMs: Date.now() - started };
    } catch (err) {
      const timedOut = guard.didTimeout();
      const rawMsg = timedOut ? `API_TIMEOUT: ${m} ไม่ตอบสนองภายใน 12 วินาที` : String(err?.message || 'Key probe failed');
      lastErr = new Error(rawMsg);
      const st = timedOut ? 504 : (err?.status || 500);
      lastErr.status = st;
      logAppWarn('api:keyProbeWarn', rawMsg, { provider, model: m, status: st });
      if (st === 401 || st === 403) {
        logAppError('api:keyTestInvalid', lastErr, { provider, model: m, status: st });
        return { usable: false, status: 'invalid', error: rawMsg || 'API Key ไม่ถูกต้องหรือหมดอายุ' };
      }
      // หากเซิร์ฟเวอร์ตอบ 429 แสดงว่า API Key ผ่านการยืนยันตัวตนแล้ว แค่ติด Rate Limit ชั่วคราว (28 พ.ย. ผู้ใช้สั่ง)
      if (st === 429 || /rate limit|quota|rpm|tpm/i.test(rawMsg)) {
        return { usable: true, status: 'cooldown', testedModel: m, latencyMs: Date.now() - started, error: rawMsg.slice(0, 200) };
      }
      if (!shouldRotateModel(lastErr)) break;
      if (!liveFetched) {
        liveFetched = true;
        const discovered = await discoverAllLiveModels(spec, apiKey).catch(() => []);
        for (const dm of discovered.slice(0, 3)) {
          if (!modelsToProbe.includes(dm)) modelsToProbe.push(dm);
        }
      }
    } finally {
      guard.cleanup();
    }
  }
  const msg = String(lastErr?.message || 'ไม่สามารถเชื่อมต่อได้');
  const isRate = /429|rate limit|quota/i.test(msg) || lastErr?.status === 429;
  const finalStatus = isRate ? 'cooldown' : 'invalid';
  logAppError('api:keyTestFailed', msg, { provider, status: finalStatus, modelsTried: modelsToProbe });
  return {
    usable: false,
    status: finalStatus,
    error: msg.slice(0, 240)
  };
}

ipcMain.handle('vault:addKey', async (_event, entry = {}) => {
  const provider = String(entry.provider || '').trim().toLowerCase();
  const apiKey = String(entry.apiKey || '').trim();
  if (!PROVIDER_ENDPOINTS[provider]) {
    throw new Error(`ไม่รองรับ Provider: ${provider}`);
  }
  if (!apiKey || apiKey.length < 8) {
    throw new Error('รูปแบบ API Key ไม่ถูกต้อง');
  }
  const model = String(entry.model || PROVIDER_ENDPOINTS[provider].defaultModel).trim();
  const probe = await testProviderApiKey({ provider, apiKey, model });
  const entries = await readKeyVault();
  const enc = encryptSecret(apiKey);
  const newRecord = {
    id: crypto.randomUUID(),
    provider,
    label: String(entry.label || `${provider.toUpperCase()} Key #${entries.length + 1}`).trim(),
    model: probe.testedModel || model,
    maskedKey: maskKey(apiKey),
    encrypted: enc.encrypted,
    cipher: enc.cipher,
    enabled: entry.enabled !== false,
    status: entry.enabled === false ? 'disabled' : probe.status,
    cooldownUntil: probe.status === 'cooldown' ? Date.now() + 60_000 : null,
    usageCount: 0,
    lastError: probe.usable ? '' : (probe.error || ''),
    verifiedAt: probe.usable ? new Date().toISOString() : '',
    createdAt: new Date().toISOString()
  };
  if (!cloudClient.getPublicState().loggedIn) {
    throw new Error('กรุณา Login เข้าสู่ Telmenty Cloud ก่อนบันทึก API Key (ระบบจัดเก็บบน Cloud DB เท่านั้น)');
  }
  const syncRes = await cloudClient.submitKey({
    providerId: provider,
    modelId: newRecord.model,
    apiKey
  });
  if (!syncRes?.ok) {
    throw new Error(syncRes?.error || 'ไม่สามารถบันทึก API Key ลง Cloud DB ได้');
  }
  if (syncRes?.key?.id) {
    newRecord.cloudKeyId = syncRes.key.id;
  }
  emitCloudState();
  // ไม่บันทึก API Key ลงไฟล์บนเครื่องแล้ว เก็บเฉพาะบน Cloud DB (4 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
  return {
    id: newRecord.cloudKeyId || newRecord.id,
    cloudKeyId: newRecord.cloudKeyId || null,
    maskedKey: newRecord.maskedKey,
    usable: probe.usable,
    status: newRecord.status,
    testedModel: newRecord.model,
    error: newRecord.lastError
  };
});

ipcMain.handle('vault:removeKey', async (_event, keyId) => {
  const entries = await readKeyVault();
  const target = entries.find((e) => e.id === keyId);
  if (target?.cloudKeyId && cloudClient.getPublicState().unlocked) {
    await cloudClient.deleteKey(target.cloudKeyId).catch(() => {});
  }
  const filtered = entries.filter((e) => e.id !== keyId);
  await writeKeyVault(filtered);
  return { ok: true };
});

ipcMain.handle('vault:updateKey', async (_event, entry = {}) => {
  const entries = await readKeyVault();
  const target = entries.find((e) => e.id === entry.id);
  if (!target) throw new Error('ไม่พบ API Key ที่ต้องการแก้ไข');

  const provider = String(entry.provider || target.provider).trim().toLowerCase();
  if (!PROVIDER_ENDPOINTS[provider]) {
    throw new Error(`ไม่รองรับ Provider: ${provider}`);
  }

  target.provider = provider;
  target.label = String(entry.label || target.label).trim();
  target.model = String(entry.model || PROVIDER_ENDPOINTS[provider].defaultModel).trim();

  const newSecret = String(entry.apiKey || '').trim();
  if (newSecret) {
    if (newSecret.length < 8) throw new Error('รูปแบบ API Key ไม่ถูกต้อง');
    const enc = encryptSecret(newSecret);
    target.encrypted = enc.encrypted;
    target.cipher = enc.cipher;
    target.maskedKey = maskKey(newSecret);
  }

  const secretToTest = newSecret || decryptSecret(target);
  const probe = await testProviderApiKey({ provider, apiKey: secretToTest, model: target.model });
  if (probe.testedModel) target.model = probe.testedModel;
  target.status = probe.status;
  target.cooldownUntil = probe.status === 'cooldown' ? Date.now() + 60_000 : null;
  target.lastError = probe.usable ? '' : (probe.error || '');
  target.verifiedAt = probe.usable ? new Date().toISOString() : '';
  await writeKeyVault(entries);
  return {
    id: target.id,
    maskedKey: target.maskedKey,
    usable: probe.usable,
    status: target.status,
    error: target.lastError
  };
});

ipcMain.handle('vault:testKey', async (_event, keyId) => {
  const entries = await readKeyVault();
  const target = entries.find((e) => e.id === keyId);
  if (!target) throw new Error('ไม่พบ API Key');
  const secret = decryptSecret(target);
  const probe = await testProviderApiKey({ provider: target.provider, apiKey: secret, model: target.model });
  if (probe.testedModel) target.model = probe.testedModel;
  target.status = probe.status;
  target.cooldownUntil = probe.status === 'cooldown' ? Date.now() + 60_000 : null;
  target.lastError = probe.usable ? '' : (probe.error || '');
  target.verifiedAt = probe.usable ? new Date().toISOString() : '';
  await writeKeyVault(entries);
  return {
    id: target.id,
    provider: target.provider,
    usable: probe.usable,
    status: target.status,
    testedModel: target.model,
    latencyMs: probe.latencyMs || 0,
    error: target.lastError
  };
});

ipcMain.handle('vault:revealKey', async (_event, keyId) => {
  if (!cloudClient.getPublicState().isPrivileged) {
    throw new Error('Forbidden: เฉพาะ Admin / SuperAdmin เท่านั้น');
  }
  const entries = await readKeyVault();
  const target = entries.find((e) => e.id === keyId);
  if (!target) throw new Error('ไม่พบ API Key');
  return { apiKey: decryptSecret(target) };
});

ipcMain.handle('vault:updateKeyStatus', async (_event, payload = {}) => {
  const entries = await readKeyVault();
  const target = entries.find((e) => e.id === payload.id);
  if (target) {
    if (typeof payload.enabled === 'boolean') target.enabled = payload.enabled;
    target.status = payload.status || target.status;
    target.cooldownUntil = payload.cooldownUntil ?? null;
    target.lastError = payload.lastError ?? '';
    await writeKeyVault(entries);
  }
  return { ok: true };
});

ipcMain.handle('vault:setKeyEnabled', async (_event, { id, enabled } = {}) => {
  const entries = await readKeyVault();
  const target = entries.find((e) => e.id === id);
  if (!target) throw new Error('ไม่พบ API Key');
  target.enabled = Boolean(enabled);
  if (target.enabled && target.status === 'disabled') {
    target.status = 'active';
  }
  await writeKeyVault(entries);
  return { ok: true, id: target.id, enabled: target.enabled, status: target.enabled ? (target.status || 'active') : 'disabled' };
});

ipcMain.handle('system:openExternal', async (_event, rawUrl) => {
  const parsed = new URL(String(rawUrl));
  if (parsed.protocol !== 'https:' || !ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname)) {
    throw new Error('URL ไม่อยู่ในรายการผู้ให้บริการที่อนุญาต (Allowlist)');
  }
  await shell.openExternal(parsed.toString());
  return { ok: true };
});

// ============================================================================
// IPC Handlers: 5) Antigravity-Style Sandboxed Workspace File Tools
// ============================================================================
async function walkDirectory(rootDir, currentDir, depth, maxDepth, results) {
  if (depth > maxDepth || results.length >= 250) return;
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (results.length >= 250) break;
    if (BLOCKED_SEGMENTS.has(entry.name.toLowerCase())) continue;
    const full = path.join(currentDir, entry.name);
    const rel = path.relative(rootDir, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      results.push({ path: rel, type: 'dir' });
      await walkDirectory(rootDir, full, depth + 1, maxDepth, results);
    } else {
      results.push({ path: rel, type: 'file' });
    }
  }
}

ipcMain.handle('agent:listFiles', async (_event, { workspaceRoot, subPath = '.', maxDepth = 3 } = {}) => {
  const safeDir = resolveSafeWorkspacePath(workspaceRoot, subPath);
  const results = [];
  await walkDirectory(path.resolve(workspaceRoot), safeDir, 0, Math.min(Number(maxDepth) || 3, 5), results);
  return results;
});

/**
 * คำนวณ Diff รายบรรทัดแบบ LCS (Longest Common Subsequence) เพื่อความแม่นยำระดับ Git/IDE
 * พร้อมสร้าง Context Lines รอบจุดเปลี่ยนแปลงสำหรับแสดงในหน้าต่าง Diff ฝั่งขวา (30 พ.ย. ปรับปรุง)
 * @param {string} oldText
 * @param {string} newText
 */
function computeLineDiff(oldText, newText) {
  const oldLines = oldText ? oldText.split(/\r?\n/) : [];
  const newLines = String(newText ?? '').split(/\r?\n/);
  const MAX_INSPECTOR_DIFF_LINES = 500;
  const rawOps = [];
  let addedCount = 0;
  let removedCount = 0;

  // ใช้ LCS DP เมื่อไฟล์ขนาดเหมาะสม (<= 1000 บรรทัดต่อฝั่ง) เพื่อไม่ให้กิน RAM/CPU เกินจำเป็น
  if (oldLines.length <= 1000 && newLines.length <= 1000 && oldLines.length * newLines.length <= 450000) {
    const m = oldLines.length;
    const n = newLines.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      const row = dp[i];
      const nextRow = dp[i + 1];
      for (let j = n - 1; j >= 0; j--) {
        row[j] = oldLines[i] === newLines[j] ? 1 + nextRow[j + 1] : (nextRow[j] >= row[j + 1] ? nextRow[j] : row[j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldLines[i] === newLines[j]) {
        rawOps.push({ type: 'ctx', oldLine: i + 1, newLine: j + 1, line: j + 1, text: newLines[j] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        removedCount++;
        rawOps.push({ type: 'del', oldLine: i + 1, newLine: null, line: i + 1, text: oldLines[i] });
        i++;
      } else {
        addedCount++;
        rawOps.push({ type: 'add', oldLine: null, newLine: j + 1, line: j + 1, text: newLines[j] });
        j++;
      }
    }
    while (i < m) {
      removedCount++;
      rawOps.push({ type: 'del', oldLine: i + 1, newLine: null, line: i + 1, text: oldLines[i] });
      i++;
    }
    while (j < n) {
      addedCount++;
      rawOps.push({ type: 'add', oldLine: null, newLine: j + 1, line: j + 1, text: newLines[j] });
      j++;
    }
  } else {
    // Fallback O(N) สำหรับไฟล์ขนาดใหญ่มาก
    const maxLen = Math.max(oldLines.length, newLines.length);
    for (let idx = 0; idx < maxLen; idx++) {
      const o = oldLines[idx];
      const n = newLines[idx];
      if (o === n) {
        rawOps.push({ type: 'ctx', oldLine: idx + 1, newLine: idx + 1, line: idx + 1, text: n });
      } else {
        if (o !== undefined) {
          removedCount++;
          rawOps.push({ type: 'del', oldLine: idx + 1, newLine: null, line: idx + 1, text: o });
        }
        if (n !== undefined) {
          addedCount++;
          rawOps.push({ type: 'add', oldLine: null, newLine: idx + 1, line: idx + 1, text: n });
        }
      }
    }
  }

  // คัดเฉพาะ Hunk ที่มีจุดเปลี่ยนพร้อม Context 2 บรรทัดรอบข้าง (สำหรับไฟล์ใหม่แสดงบรรทัดเพิ่มทั้งหมดตามโควตา)
  const isAllNew = oldLines.length === 0;
  const diffLines = [];
  if (isAllNew) {
    for (const op of rawOps) {
      if (diffLines.length >= MAX_INSPECTOR_DIFF_LINES) break;
      diffLines.push(op);
    }
  } else {
    const keepMask = new Uint8Array(rawOps.length);
    for (let k = 0; k < rawOps.length; k++) {
      if (rawOps[k].type !== 'ctx') {
        const from = Math.max(0, k - 2);
        const to = Math.min(rawOps.length - 1, k + 2);
        for (let c = from; c <= to; c++) keepMask[c] = 1;
      }
    }
    for (let k = 0; k < rawOps.length && diffLines.length < MAX_INSPECTOR_DIFF_LINES; k++) {
      if (keepMask[k]) diffLines.push(rawOps[k]);
    }
  }

  const changedOnly = rawOps.filter((d) => d.type !== 'ctx').slice(0, 40);
  const diffPreview = changedOnly
    .map((d) => `${d.type === 'add' ? '+' : '-'} L${d.line}: ${d.text}`)
    .join('\n');
  return { addedCount, removedCount, diffLines, diffPreview };
}

ipcMain.handle('agent:readFile', async (_event, { workspaceRoot, filePath, startLine, endLine } = {}) => {
  const safePath = resolveSafeWorkspacePath(workspaceRoot, filePath);
  const stat = await fs.stat(safePath);
  if (stat.size > MAX_FILE_SIZE_BYTES) {
    throw new Error('ไฟล์มีขนาดใหญ่เกิน 5 MB ไม่สามารถอ่านเข้า Context ได้');
  }
  const fullContent = await fs.readFile(safePath, 'utf8');
  const allLines = fullContent.split(/\r?\n/);
  const totalLines = allLines.length;

  const hasRange = Number.isFinite(Number(startLine)) || Number.isFinite(Number(endLine));
  if (!hasRange) {
    return { path: filePath, size: stat.size, totalLines, startLine: 1, endLine: totalLines, content: fullContent };
  }

  const s = Math.max(1, Number(startLine) || 1);
  const e = Math.min(totalLines, Math.max(s, Number(endLine) || Math.min(totalLines, s + 200)));
  const sliced = allLines.slice(s - 1, e).join('\n');
  return { path: filePath, size: stat.size, totalLines, startLine: s, endLine: e, content: sliced };
});

ipcMain.handle('agent:writeFile', async (_event, { workspaceRoot, filePath, content, sessionId = 'default' } = {}) => {
  const safePath = resolveSafeWorkspacePath(workspaceRoot, filePath);
  const text = String(content ?? '');
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_SIZE_BYTES) {
    throw new Error('เนื้อหาที่จะเขียนมีขนาดเกิน 5 MB');
  }

  let oldText = '';
  let isNewFile = false;
  try {
    oldText = await fs.readFile(safePath, 'utf8');
  } catch {
    isNewFile = true;
  }

  const snap = createFileSnapshot(DATA_ROOT, sessionId, filePath, oldText, isNewFile);
  const diff = computeLineDiff(oldText, text);
  await fs.mkdir(path.dirname(safePath), { recursive: true });
  await fs.writeFile(safePath, text, 'utf8');

  return { ok: true, path: filePath, isNewFile, snapshotId: snap.snapshotId, ...diff };
});

// สร้างโครงเว็บตั้งต้น เขียนเฉพาะเมื่อยังไม่มีไฟล์ใดชนกัน กันทับงานของผู้ใช้ (28 ธ.ค. 2026) [RULE-21]
ipcMain.handle('agent:scaffoldWeb', async (_event, { workspaceRoot, kind, name, lang } = {}) => {
  const files = buildStarterFiles({ kind, name, lang }).map((f) => ({ ...f, safePath: resolveSafeWorkspacePath(workspaceRoot, f.path) }));
  const existing = files.filter((f) => fsSync.existsSync(f.safePath)).map((f) => f.path);
  if (existing.length) {
    return { ok: false, error: `มีโปรเจกต์อยู่แล้ว (${existing.join(', ')}) ให้แก้ของเดิมด้วย edit_file / write_file` };
  }
  const root = path.dirname(resolveSafeWorkspacePath(workspaceRoot, 'package.json'));
  const specs = (await fs.readdir(root)).filter((n) => /\.md$/i.test(n)).slice(0, 10);
  const framework = findRequiredFramework(await Promise.all(specs.map((n) => fs.readFile(path.join(root, n), 'utf8').catch(() => ''))));
  if (framework) {
    return { ok: false, error: `เอกสารใน Workspace ระบุ ${framework} จึงไม่ใช้โครงตั้งต้น ให้สร้างโปรเจกต์ตามสเปกด้วย write_file` };
  }
  for (const f of files) {
    await fs.mkdir(path.dirname(f.safePath), { recursive: true });
    await fs.writeFile(f.safePath, f.content, { encoding: 'utf8', flag: 'wx' });
  }
  return { ok: true, files: files.map((f) => f.path), next: 'แก้เนื้อหาใน index.html ให้ตรงโจทย์ แล้วรัน npm install และ npm run build' };
});

// แก้ไขไฟล์แบบ Patch เฉพาะจุด (Target -> Replacement) ลดความเสี่ยงโค้ดไฟล์ใหญ่หายกลางคัน (27 พ.ย. v1.9.0)
ipcMain.handle('agent:editFile', async (_event, { workspaceRoot, filePath, target, replacement, sessionId = 'default' } = {}) => {
  const safePath = resolveSafeWorkspacePath(workspaceRoot, filePath);
  const targetStr = String(target ?? '');
  const replaceStr = String(replacement ?? '');
  if (!targetStr) {
    throw new Error('กรุณาระบุ target ข้อความเดิมที่ต้องการแก้ไข');
  }

  const oldText = await fs.readFile(safePath, 'utf8');
  const patched = applyFlexiblePatch(oldText, targetStr, replaceStr);
  if (!patched.ok) {
    const snippet = oldText
      .split(/\r?\n/)
      .slice(0, 60)
      .map((line, i) => `${i + 1}: ${line}`)
      .join('\n');
    return {
      ok: false,
      path: filePath,
      error: patched.reason === 'AMBIGUOUS'
        ? `พบข้อความ target มากกว่า 1 จุดในไฟล์ ${filePath} กรุณาระบุบริบทบรรทัดเพิ่ม`
        : `ไม่พบข้อความ target ในไฟล์ ${filePath} — ดูเนื้อหาล่าสุดด้านล่างแล้วส่ง edit_file ใหม่ (หรือใช้ write_file)`,
      fileHeadSnippet: snippet
    };
  }
  const newText = patched.newText;
  if (Buffer.byteLength(newText, 'utf8') > MAX_FILE_SIZE_BYTES) {
    throw new Error('ไฟล์หลังแก้ไขมีขนาดเกิน 5 MB');
  }

  const snap = createFileSnapshot(DATA_ROOT, sessionId, filePath, oldText, false);
  const diff = computeLineDiff(oldText, newText);
  await fs.writeFile(safePath, newText, 'utf8');
  return { ok: true, path: filePath, isNewFile: false, snapshotId: snap.snapshotId, ...diff };
});

// กู้คืนไฟล์จาก Pre-Edit Snapshot กลับสภาพเดิม (30 พ.ย. ผู้ใช้สั่ง)
ipcMain.handle('agent:rollbackFile', async (_event, { workspaceRoot, sessionId = 'default', snapshotId } = {}) => {
  const res = restoreFileSnapshot(DATA_ROOT, sessionId, snapshotId, workspaceRoot, resolveSafeWorkspacePath);
  appendSecurityAuditLog(DATA_ROOT, {
    event: 'ROLLBACK_FILE',
    sessionId,
    snapshotId,
    filePath: res.filePath,
    action: res.action
  });
  return res;
});

ipcMain.handle('security:auditLog', async (_event, entry = {}) => {
  appendSecurityAuditLog(DATA_ROOT, entry);
  return { ok: true };
});

ipcMain.handle('agent:searchText', async (_event, { workspaceRoot, query } = {}) => {
  const q = String(query || '').trim();
  if (!q) return [];
  const root = resolveSafeWorkspacePath(workspaceRoot, '.');
  const files = [];
  await walkDirectory(root, root, 0, 4, files);
  const matches = [];
  for (const item of files) {
    if (item.type !== 'file' || matches.length >= 40) continue;
    try {
      const full = resolveSafeWorkspacePath(workspaceRoot, item.path);
      const stat = await fs.stat(full);
      if (stat.size > 512 * 1024) continue;
      const lines = (await fs.readFile(full, 'utf8')).split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (matches.length < 40 && line.toLowerCase().includes(q.toLowerCase())) {
          matches.push({ file: item.path, line: idx + 1, text: line.trim().slice(0, 180) });
        }
      });
    } catch {
      // ข้ามไฟล์ไบนารีหรือไฟล์ที่อ่านไม่ได้
    }
  }
  return matches;
});

// จัดการ Background Services ระยะยาว เช่น npm run dev / vite / watcher (27 พ.ย. ผู้ใช้สั่ง)
const backgroundServices = new Map();

function serializeServices() {
  return Array.from(backgroundServices.values()).map((s) => ({
    id: s.id,
    command: s.command,
    cwd: s.cwd,
    pid: s.pid,
    status: s.status,
    startedAt: s.startedAt,
    exitCode: s.exitCode,
    logs: s.logs.slice(-30)
  }));
}

function appendServiceLog(svc, chunk) {
  const lines = String(chunk || '').split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  for (const line of lines) {
    svc.logs.push(line);
  }
  if (svc.logs.length > 100) {
    svc.logs.splice(0, svc.logs.length - 100);
  }
}

function stopBackgroundService(serviceId) {
  const svc = backgroundServices.get(serviceId);
  if (!svc) return false;
  if (svc.status === 'running' && svc.pid) {
    if (process.platform === 'win32') {
      exec(`taskkill /PID ${svc.pid} /T /F`, () => {});
    } else {
      try {
        svc.child.kill('SIGTERM');
      } catch {
        // ข้ามหากปิดไปแล้ว
      }
    }
    svc.status = 'stopped';
  }
  return true;
}

app.on('before-quit', (event) => {
  logTrace('app:before-quit', { activeServices: backgroundServices.size });
  // Process ตัวที่สอง (ไม่ได้ Single Instance Lock) ต้องปิดตัวเองได้เสมอ
  if (gotTheLock && hubModeBlocksExit()) {
    event.preventDefault();
    return;
  }
  allowAppQuit = true;
  cleanupAllWindowsAndTimers();
});

app.on('will-quit', () => {
  logTrace('app:will-quit', { pid: process.pid });
  try { stopMt5Daemon('APP_QUIT'); } catch { /* ignore */ }
  if (process.platform === 'win32') {
    // หน่วง 400ms ให้ taskkill /PID /T /F ปิด child process tree ให้เสร็จก่อนบังคับออก (26 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง — Round 5) [RULE-17]
    setTimeout(() => app.exit(0), 400).unref();
  }
});

// ช่องทาง Force Exit สำหรับกรณีฉุกเฉิน (หยุด Hub/EA Server + Child Processes ทั้งหมดแล้วออกทันที ไม่ค้าง) (26 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง — Round 5) [RULE-17]
ipcMain.handle('app:forceQuit', async () => {
  logTrace('app:forceQuit', { pid: process.pid });
  allowAppQuit = true;
  try { await hubTrader?.setEnabled?.(false); } catch { /* ignore */ }
  try { await eaTrader?.setEnabled?.(false); } catch { /* ignore */ }
  cleanupAllWindowsAndTimers();
  setTimeout(() => app.exit(0), 250).unref();
  return { ok: true };
});

// ============================================================================
// Automated Tester & Worker: Sandboxed Web Browser + Video Editor (ffmpeg)
// ============================================================================
let webTesterWin = null;
let webTesterLogs = { consoleErrors: [], networkErrors: [] };

function ensureWebTesterWindow() {
  if (webTesterWin && !webTesterWin.isDestroyed()) return webTesterWin;
  webTesterWin = new BrowserWindow({
    width: 1200,
    height: 760,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });
  webTesterWin.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 2) {
      webTesterLogs.consoleErrors.push({
        level: level === 2 ? 'warn' : 'error',
        message: String(message || '').slice(0, 300),
        source: `${sourceId || ''}:${line || 0}`
      });
      if (webTesterLogs.consoleErrors.length > 40) webTesterLogs.consoleErrors.shift();
    }
  });
  webTesterWin.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL) => {
    webTesterLogs.networkErrors.push({
      url: validatedURL,
      status: errorCode,
      message: errorDescription
    });
  });
  webTesterWin.webContents.on('render-process-gone', (_e, details) => {
    logAppError('webTester:render-process-gone', details?.reason || 'crashed', details || {});
    logTrace('webTester:render-process-gone', details || {});
  });
  webTesterWin.webContents.session.webRequest.onCompleted((details) => {
    if (details.statusCode >= 400) {
      webTesterLogs.networkErrors.push({
        url: details.url,
        status: details.statusCode,
        message: `HTTP ${details.statusCode}`
      });
      if (webTesterLogs.networkErrors.length > 40) webTesterLogs.networkErrors.shift();
    }
  });
  return webTesterWin;
}

async function captureWebSnapshot(win) {
  const dom = await win.webContents.executeJavaScript(`(() => {
    const text = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 2200);
    const items = Array.from(document.querySelectorAll('a, button, input, select, textarea'))
      .slice(0, 25)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        id: el.id || '',
        text: (el.innerText || el.value || el.placeholder || el.getAttribute('aria-label') || '').trim().slice(0, 60),
        href: el.getAttribute('href') || ''
      }));

    // สกัด Design Blueprint สำหรับให้ AI ถอดแบบโครงสร้างและโทนสี (v2.16.0)
    const bodyStyle = document.body ? getComputedStyle(document.body) : null;
    const headerEl = document.querySelector('header, nav');
    const headerStyle = headerEl ? getComputedStyle(headerEl) : null;
    const primaryBtn = document.querySelector('button, [role="button"], .btn, a[class*="btn"], a[class*="primary"]');
    const btnStyle = primaryBtn ? getComputedStyle(primaryBtn) : null;
    const headerLinks = Array.from(document.querySelectorAll('header a, nav a'))
      .map((a) => (a.innerText || a.getAttribute('aria-label') || '').trim())
      .filter(Boolean)
      .slice(0, 10);
    const sectionHeadings = Array.from(document.querySelectorAll('h1, h2, h3'))
      .map((h) => (h.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 12);

    const designBlueprint = {
      palette: {
        bodyBg: bodyStyle?.backgroundColor || '',
        bodyColor: bodyStyle?.color || '',
        headerBg: headerStyle?.backgroundColor || '',
        primaryAccent: btnStyle?.backgroundColor || ''
      },
      fontFamily: (bodyStyle?.fontFamily || '').slice(0, 100),
      headerLinks,
      sectionHeadings,
      layoutSignals: {
        hasSearchInput: Boolean(document.querySelector('input[type="search"], input[placeholder*="search" i], input[placeholder*="ค้นหา" i]')),
        hasNav: Boolean(headerEl),
        hasFooter: Boolean(document.querySelector('footer')),
        formCount: document.querySelectorAll('form').length,
        imageCount: document.querySelectorAll('img, svg').length,
        // นับกฎ CSS ที่ถูกโหลดจริง (ไฟล์ข้ามโดเมนอ่านไม่ได้ ถือว่ามี) เพื่อจับหน้าไม่มีสไตล์
        cssRuleCount: Array.from(document.styleSheets).reduce(function count(sum, item) {
          try { return item.cssRules ? Array.from(item.cssRules).reduce(count, sum + (item.selectorText ? 1 : 0)) : sum + 1; }
          catch { return sum + 100; }
        }, document.querySelectorAll('[style]').length)
      }
    };

    return { title: document.title || '', url: location.href, text, interactive: items, designBlueprint };
  })()`).catch(() => ({ title: '', url: win.webContents.getURL(), text: '', interactive: [], designBlueprint: null }));

  const img = await win.webContents.capturePage();
  const screenshotDataUrl = img.toDataURL();
  const consoleErrors = [...webTesterLogs.consoleErrors];
  const networkErrors = [...webTesterLogs.networkErrors];
  const domLength = String(dom.text || '').trim().length;
  const interactiveCount = Array.isArray(dom.interactive) ? dom.interactive.length : 0;
  const hasRuntimeErrors = consoleErrors.length > 0 || networkErrors.length > 0;
  const uiLooksEmpty = domLength < 120 && interactiveCount < 4;
  const cssRuleCount = dom.designBlueprint?.layoutSignals?.cssRuleCount;
  const cssMissing = typeof cssRuleCount === 'number' && cssRuleCount < 5 && domLength > 0;

  return {
    ok: true,
    url: dom.url || win.webContents.getURL(),
    title: dom.title,
    domText: dom.text,
    interactive: dom.interactive,
    designBlueprint: dom.designBlueprint,
    uiHealth: {
      domLength,
      interactiveCount,
      hasRuntimeErrors,
      uiLooksEmpty,
      cssRuleCount,
      cssMissing
    },
    consoleErrors,
    networkErrors,
    screenshotDataUrl
  };
}

ipcMain.handle('agent:webVisit', async (_event, { url } = {}) => {
  const targetUrl = String(url || '').trim();
  if (!/^https?:\/\//i.test(targetUrl)) {
    return { ok: false, url: targetUrl, error: 'URL ต้องขึ้นต้นด้วย http:// หรือ https:// เท่านั้น' };
  }
  webTesterLogs = { consoleErrors: [], networkErrors: [] };
  const win = ensureWebTesterWindow();

  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await win.loadURL(targetUrl);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (attempt === 0 && /ERR_CONNECTION_REFUSED/i.test(String(err?.message || ''))) {
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      break;
    }
  }

  if (lastErr) {
    const activeServices = serializeServices().filter((s) => s.status === 'running');
    return {
      ok: false,
      url: targetUrl,
      error: `ไม่สามารถเชื่อมต่อ ${targetUrl} (${lastErr.message}) — กรุณาตรวจสอบว่า Dev Server เปิดอยู่และใช้พอร์ตที่ถูกต้อง`,
      runningServices: activeServices
    };
  }

  await new Promise((r) => setTimeout(r, 900));
  return await captureWebSnapshot(win);
});

ipcMain.handle('agent:webAction', async (_event, { action = 'click', selector = '', value = '' } = {}) => {
  if (!webTesterWin || webTesterWin.isDestroyed()) {
    throw new Error('ยังไม่ได้เปิดหน้าเว็บ กรุณาเรียก web_visit ก่อน');
  }
  const safeSel = JSON.stringify(String(selector || ''));
  const safeVal = JSON.stringify(String(value ?? ''));
  const act = String(action || 'click');

  const actionRes = await webTesterWin.webContents.executeJavaScript(`(() => {
    const sel = ${safeSel};
    const val = ${safeVal};
    const act = ${JSON.stringify(act)};
    if (act === 'scroll') {
      window.scrollBy(0, Number(val) || 450);
      return { acted: 'scroll' };
    }
    const el = document.querySelector(sel);
    if (!el) return { error: 'ไม่พบ element: ' + sel };
    if (act === 'fill') {
      el.focus();
      el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { acted: 'fill', selector: sel };
    }
    el.click();
    return { acted: 'click', selector: sel };
  })()`);

  if (actionRes?.error) {
    throw new Error(actionRes.error);
  }
  await new Promise((r) => setTimeout(r, 850));
  return await captureWebSnapshot(webTesterWin);
});

ipcMain.handle('agent:videoProcess', async (_event, { workspaceRoot, operation = 'probe', inputFile = '', outputFile = '', startTime = '00:00:00', duration = '10', scale = '1280:-2' } = {}) => {
  const safeIn = resolveSafeWorkspacePath(workspaceRoot, inputFile);
  const safeOut = outputFile ? resolveSafeWorkspacePath(workspaceRoot, outputFile) : '';
  const hasFfmpeg = await new Promise((resolve) => {
    execFile('ffmpeg', ['-version'], (err) => resolve(!err));
  });
  if (!hasFfmpeg) {
    return { ok: false, error: 'ไม่พบโปรแกรม ffmpeg ในระบบ กรุณาติดตั้ง ffmpeg และเพิ่มลงใน PATH ก่อนใช้งานตัดต่อวิดีโอ' };
  }

  let ffArgs = [];
  if (operation === 'trim') {
    if (!safeOut) throw new Error('กรุณาระบุ outputFile');
    ffArgs = ['-y', '-ss', String(startTime), '-i', safeIn, '-t', String(duration), '-c', 'copy', safeOut];
  } else if (operation === 'extract_audio') {
    if (!safeOut) throw new Error('กรุณาระบุ outputFile');
    ffArgs = ['-y', '-i', safeIn, '-vn', '-acodec', 'libmp3lame', safeOut];
  } else if (operation === 'resize') {
    if (!safeOut) throw new Error('กรุณาระบุ outputFile');
    ffArgs = ['-y', '-i', safeIn, '-vf', `scale=${String(scale)}`, safeOut];
  } else if (operation === 'convert') {
    if (!safeOut) throw new Error('กรุณาระบุ outputFile');
    ffArgs = ['-y', '-i', safeIn, safeOut];
  } else {
    ffArgs = ['-i', safeIn];
  }

  return await new Promise((resolve) => {
    execFile('ffmpeg', ffArgs, { timeout: 60000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        ok: !err || operation === 'probe',
        operation,
        inputFile,
        outputFile,
        stdout: String(stdout || '').slice(0, 3000),
        stderr: String(stderr || '').slice(-3000)
      });
    });
  });
});

function stripHtmlTags(html = '') {
  return String(html || '')
    .replace(/<pre><code>([\s\S]*?)<\/code><\/pre>/gi, '\n```\n$1\n```\n')
    .replace(/<code>(.*?)<\/code>/gi, '`$1`')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

// ค้นหาความรู้จาก Stack Overflow API และ Web Search เวลา AI ไม่มั่นใจหรือเจอ Error (27 พ.ย. ผู้ใช้สั่ง)
ipcMain.handle('agent:webSearch', async (_event, { query = '', source = 'stackoverflow' } = {}) => {
  const q = String(query || '').trim();
  if (!q) throw new Error('กรุณาระบุคำค้นหา (query)');

  const results = [];
  if (source === 'stackoverflow' || source === 'auto') {
    try {
      const soUrl = `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(q)}&site=stackoverflow&pagesize=4&filter=withbody`;
      const soRes = await fetch(soUrl, { headers: { 'Accept-Encoding': 'gzip' } });
      if (soRes.ok) {
        const soData = await soRes.json();
        const items = Array.isArray(soData.items) ? soData.items : [];
        const topIds = items.slice(0, 2).map((it) => it.question_id).filter(Boolean);
        const answersMap = new Map();

        if (topIds.length > 0) {
          const ansUrl = `https://api.stackexchange.com/2.3/questions/${topIds.join(';')}/answers?order=desc&sort=votes&site=stackoverflow&pagesize=4&filter=withbody`;
          const ansRes = await fetch(ansUrl, { headers: { 'Accept-Encoding': 'gzip' } });
          if (ansRes.ok) {
            const ansData = await ansRes.json();
            for (const ans of (ansData.items || [])) {
              if (!answersMap.has(ans.question_id)) {
                answersMap.set(ans.question_id, stripHtmlTags(ans.body).slice(0, 900));
              }
            }
          }
        }

        for (const it of items) {
          results.push({
            source: 'stackoverflow',
            title: stripHtmlTags(it.title),
            link: it.link,
            score: it.score,
            isAnswered: Boolean(it.is_answered),
            topAnswer: answersMap.get(it.question_id) || stripHtmlTags(it.body).slice(0, 500)
          });
        }
      }
    } catch {
      // fallback ไปค้นหาผ่าน Web Search ด้านล่าง
    }
  }

  if (source === 'web' || results.length === 0) {
    try {
      const ddgUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1`;
      const ddgRes = await fetch(ddgUrl);
      if (ddgRes.ok) {
        const ddg = await ddgRes.json();
        if (ddg.AbstractText) {
          results.push({
            source: 'web',
            title: ddg.Heading || q,
            link: ddg.AbstractURL || '',
            snippet: String(ddg.AbstractText).slice(0, 800)
          });
        }
        for (const topic of (ddg.RelatedTopics || []).slice(0, 4)) {
          if (topic?.Text && topic?.FirstURL) {
            results.push({
              source: 'web',
              title: topic.Text.slice(0, 120),
              link: topic.FirstURL,
              snippet: topic.Text.slice(0, 400)
            });
          }
        }
      }
    } catch {
      // ข้ามหากเชื่อมต่อไม่ได้
    }
  }

  // Fallback ไปค้นหาเว็บจริงผ่าน DuckDuckGo HTML Lite เมื่อ Instant Answer ไม่มีผลลัพธ์ (v2.24.0)
  if (results.length === 0) {
    try {
      const ddgHtmlRes = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TelmentyAgent/2.24' },
        signal: AbortSignal.timeout(6000)
      });
      if (ddgHtmlRes.ok) {
        const html = await ddgHtmlRes.text();
        const links = [...html.matchAll(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
        for (const m of links.slice(0, 4)) {
          results.push({
            source: 'web',
            title: stripHtmlTags(m[2]).slice(0, 140),
            link: m[1],
            snippet: stripHtmlTags(m[2]).slice(0, 200)
          });
        }
      }
    } catch {
      // ข้ามหากเชื่อมต่อไม่ได้
    }
  }

  return { ok: true, query: q, source, count: results.length, results };
});

const TRUSTED_TECH_DOMAINS = new Set([
  'stackoverflow.com', 'developer.mozilla.org', 'github.com', 'nodejs.org',
  'electronjs.org', 'react.dev', 'nextjs.org', 'typescriptlang.org',
  'orm.drizzle.team', 'python.org', 'learn.microsoft.com', 'vite.dev'
]);

function extractReadableWebText(html = '') {
  const withoutChrome = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ');
  return stripHtmlTags(withoutChrome);
}

// อ่านเนื้อหาเต็ม + ตัวอย่างโค้ดจากหน้าเว็บที่น่าเชื่อถือ (Trusted Web Reader / Safe Scraping)
ipcMain.handle('agent:webRead', async (_event, { url } = {}) => {
  const targetUrl = String(url || '').trim();
  if (!/^https?:\/\//i.test(targetUrl)) {
    return { ok: false, url: targetUrl, error: 'URL ต้องขึ้นต้นด้วย http:// หรือ https:// เท่านั้น' };
  }
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { ok: false, url: targetUrl, error: 'รูปแบบ URL ไม่ถูกต้อง' };
  }
  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  const isTrusted = TRUSTED_TECH_DOMAINS.has(host) || Array.from(TRUSTED_TECH_DOMAINS).some((d) => host.endsWith(`.${d}`));

  try {
    const res = await fetch(targetUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TelmentyAgent/2.4' },
      signal: AbortSignal.timeout(10000)
    });
    const html = await res.text();
    if (res.status === 403 || res.status === 429 || /cf-turnstile|verify you are human|g-recaptcha|hcaptcha/i.test(html)) {
      return {
        ok: false,
        blocked: true,
        url: targetUrl,
        error: `หน้าเว็บ ${host} มีการป้องกัน Anti-Bot/CAPTCHA หรือ HTTP ${res.status} — กรุณาข้ามไปอ่านลิงก์อื่นแทน`
      };
    }
    if (!res.ok) {
      return { ok: false, url: targetUrl, error: `HTTP ${res.status} จาก ${host}` };
    }
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? stripHtmlTags(titleMatch[1]).slice(0, 180) : host;
    const content = extractReadableWebText(html).slice(0, 5500);
    return { ok: true, url: targetUrl, host, isTrusted, title, content };
  } catch (err) {
    return { ok: false, url: targetUrl, error: `ไม่สามารถอ่านหน้าเว็บได้: ${err.message}` };
  }
});

// รันสคริปต์ Python สำหรับงาน Bulk-Ops ภายใต้ Workspace Root (v2.18.0)
ipcMain.handle('agent:pythonExec', async (_event, { workspaceRoot, script, purpose = '', timeoutMs = 30000 } = {}) => {
  logTrace('python:start', { purpose: String(purpose || '').slice(0, 120), workspaceRoot });
  const result = await runPythonScript({ workspaceRoot, script, purpose, timeoutMs });
  if (!result.ok) {
    logAppWarn('python:failed', result.error || result.stderr || `exitCode=${result.exitCode}`, { purpose, workspaceRoot });
  } else {
    logTrace('python:done', { purpose: result.purpose, exitCode: result.exitCode, stdoutLen: String(result.stdout || '').length });
  }
  return result;
});

// รันคำสั่งใน Workspace Root (รองรับทั้งคำสั่งสั้น 15s และ Background Service ระยะยาว)
ipcMain.handle('agent:runCommand', async (_event, { workspaceRoot, command, background = false } = {}) => {
  const safeRoot = resolveSafeWorkspacePath(workspaceRoot, '.');
  const cmd = String(command || '').trim();
  if (!cmd) throw new Error('คำสั่งว่างเปล่า');
  // บล็อกคำสั่งทำลายล้างระดับระบบ และข้อห้าม taskkill แบบเหมารวม (ต้องระบุ /PID เท่านั้น)
  if (/(format\s+[a-z]:|del\s+\/s\s+\/q\s+c:\\|rm\s+-rf\s+\/|shutdown\b)/i.test(cmd)) {
    throw new Error('คำสั่งถูกบล็อกด้วยเหตุผลด้านความปลอดภัย');
  }
  const killCheck = validateProcessKillCommand(cmd, [process.pid, process.ppid]);
  if (!killCheck.allowed) {
    logTrace('security:blockedKill', { command: cmd, reason: killCheck.reason });
    logAppError('security:blockedKill', killCheck.reason, { command: cmd, cwd: safeRoot });
    throw new Error(killCheck.reason);
  }

  const isBg = isLongRunningCommand(cmd, background);
  logTrace('command:start', { command: cmd, cwd: safeRoot, background: isBg });

  if (isBg) {
    // กันเปิดซ้ำหาก Service คำสั่งเดียวกันใน Workspace นี้กำลังทำงานอยู่แล้ว (27 พ.ย. ผู้ใช้สั่ง)
    const existing = Array.from(backgroundServices.values()).find(
      (s) => s.status === 'running' && s.command === cmd && s.cwd === safeRoot
    );
    if (existing) {
      return {
        ok: true,
        alreadyRunning: true,
        background: true,
        serviceId: existing.id,
        pid: existing.pid,
        status: existing.status,
        command: existing.command,
        exitCode: 0,
        stdout: `[ALREADY_RUNNING] Service "${cmd}" กำลังทำงานอยู่แล้ว (PID: ${existing.pid})\n${existing.logs.slice(-10).join('\n')}`,
        stderr: ''
      };
    }

    const id = `svc_${crypto.randomUUID().slice(0, 8)}`;
    const child = spawn(cmd, { cwd: safeRoot, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const svc = {
      id,
      command: cmd,
      cwd: safeRoot,
      pid: child.pid || null,
      status: 'running',
      startedAt: new Date().toISOString(),
      exitCode: null,
      logs: [],
      child
    };
    backgroundServices.set(id, svc);
    logTrace('service:started', { serviceId: id, pid: svc.pid, command: cmd, cwd: safeRoot });

    child.stdout?.on('data', (d) => appendServiceLog(svc, d));
    child.stderr?.on('data', (d) => appendServiceLog(svc, d));
    child.on('error', (err) => {
      logAppError('service:spawnError', err, { command: cmd, cwd: safeRoot, serviceId: id });
      logTrace('service:spawnError', { serviceId: id, command: cmd, error: err.message });
      appendServiceLog(svc, `[SPAWN ERROR] ${err.message}`);
      svc.status = 'stopped';
      svc.exitCode = 1;
    });
    child.on('close', (code, sig) => {
      svc.status = 'stopped';
      svc.exitCode = typeof code === 'number' ? code : 0;
      const errorHead = svc.logs.filter((l) => /Error:|Cannot find|MODULE_NOT_FOUND|EADDRINUSE|SyntaxError|TypeError/i.test(l)).slice(0, 6);
      const tailLogs = svc.logs.slice(-12);
      logTrace('service:exit', {
        serviceId: id,
        pid: svc.pid,
        command: cmd,
        exitCode: svc.exitCode,
        signal: sig || null,
        errorHead,
        tailLogs
      });
      if (svc.exitCode !== 0) {
        logAppError('service:exitError', `Background service exited with code ${svc.exitCode}`, {
          command: cmd,
          cwd: safeRoot,
          serviceId: id,
          signal: sig || null,
          errorHead,
          tailLogs
        });
      }
    });

    // รอ Startup ~2.5 วินาที เพื่อเก็บ Log เริ่มต้น (เช่น Local URL) ส่งกลับให้ Agent ทันที (รองรับ error event ด้วย)
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2500);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      child.once('close', done);
      child.once('error', done);
    });

    return {
      ok: svc.status === 'running' || svc.exitCode === 0,
      background: true,
      serviceId: svc.id,
      pid: svc.pid,
      status: svc.status,
      command: svc.command,
      exitCode: svc.exitCode ?? 0,
      stdout: svc.logs.join('\n').slice(0, 8000) || `Started background service: ${cmd} (PID: ${svc.pid})`,
      stderr: ''
    };
  }

  const cmdTimeout = /\b(install|ci)\b/i.test(cmd)
    ? 300000
    : (/\b(build|tsc|npx)\b/i.test(cmd) ? 180000 : 45000);
  return await new Promise((resolve) => {
    exec(cmd, { cwd: safeRoot, timeout: cmdTimeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const timedOut = Boolean(err && (err.killed || err.signal === 'SIGTERM'));
      const exitCode = err
        ? (typeof err.code === 'number' ? err.code : (timedOut ? 124 : 1))
        : 0;
      const errText = String(stderr || '');
      const timeoutNote = timedOut ? `\n[COMMAND_TIMEOUT]: คำสั่งถูกตัดจบเนื่องจากเกินเวลา ${Math.round(cmdTimeout / 1000)} วินาที` : '';
      if (exitCode !== 0) {
        logTrace('command:failed', { command: cmd, exitCode, timedOut, stderrTail: errText.slice(-300) });
      }
      resolve({
        ok: exitCode === 0,
        timedOut,
        exitCode,
        stdout: String(stdout || '').slice(0, 8000),
        stderr: `${errText}${timeoutNote}`.slice(0, 4000)
      });
    });
  });
});

ipcMain.handle('agent:listServices', async () => serializeServices());

ipcMain.handle('agent:stopService', async (_event, serviceId) => {
  stopBackgroundService(serviceId);
  return serializeServices();
});

ipcMain.handle('agent:clearStoppedServices', async () => {
  for (const [id, svc] of backgroundServices.entries()) {
    if (svc.status !== 'running') backgroundServices.delete(id);
  }
  return serializeServices();
});

ipcMain.handle('logs:writeError', async (_event, { source = 'renderer', message = '', stack = '', meta = {} } = {}) => {
  const errObj = stack ? Object.assign(new Error(String(message || 'Renderer error')), { stack: String(stack) }) : String(message || 'Renderer error');
  const logFile = logAppError(String(source || 'renderer'), errObj, meta);
  return { ok: Boolean(logFile), logFile };
});

ipcMain.handle('logs:getRecent', async () => {
  try {
    const files = (await fs.readdir(LOGS_DIR)).filter((f) => f.endsWith('_error.log')).sort().reverse();
    if (files.length === 0) return { logFile: '', content: '' };
    const latest = path.join(LOGS_DIR, files[0]);
    const content = await fs.readFile(latest, 'utf8');
    return { logFile: latest, content: content.slice(-8000) };
  } catch {
    return { logFile: '', content: '' };
  }
});

// ============================================================================
// IPC Handlers: 5.5) Agent Session Persistence (data/sessions/*.json)
// ============================================================================
ipcMain.handle('sessions:list', async () => {
  await ensureDataDirs();
  const files = await fs.readdir(SESSIONS_DIR);
  const list = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    try {
      const data = JSON.parse(await fs.readFile(path.join(SESSIONS_DIR, f), 'utf8'));
      list.push({
        id: data.id,
        title: data.title || 'New Agent Session',
        workspaceRoot: data.workspaceRoot || '',
        pinned: Boolean(data.pinned),
        updatedAt: data.updatedAt || ''
      });
    } catch {
      // ข้ามไฟล์ที่เสียหาย
    }
  }
  return list.sort((a, b) => {
    const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    return (b.updatedAt || '').localeCompare(a.updatedAt || '');
  });
});

ipcMain.handle('sessions:load', async (_event, sessionId) => {
  const safeId = path.basename(String(sessionId || '')).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) throw new Error('Invalid session id');
  const raw = await fs.readFile(path.join(SESSIONS_DIR, `${safeId}.json`), 'utf8');
  return JSON.parse(raw);
});

ipcMain.handle('sessions:save', async (_event, sessionData = {}) => {
  await ensureDataDirs();
  const safeId = path.basename(String(sessionData.id || crypto.randomUUID())).replace(/[^a-zA-Z0-9_-]/g, '');
  const payload = { ...sessionData, id: safeId, updatedAt: new Date().toISOString() };
  // ใช้ Compact JSON เพื่อลดขนาดไฟล์ ~40% และลดอาการหน่วง I/O เมื่อแชทยาวขึ้น (v2.19.0)
  await fs.writeFile(path.join(SESSIONS_DIR, `${safeId}.json`), JSON.stringify(payload), 'utf8');
  return payload;
});

ipcMain.handle('sessions:delete', async (_event, sessionId) => {
  const safeId = path.basename(String(sessionId || '')).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return { ok: false };
  await fs.unlink(path.join(SESSIONS_DIR, `${safeId}.json`)).catch(() => {});
  return { ok: true };
});

// ความจำถาวรของ Agent และค้นเซสชันเก่า (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ) [RULE-19]
ipcMain.handle('memory:getBlock', async (_event, payload = {}) => agentMemory.buildMemoryBlock(DATA_ROOT, payload));
ipcMain.handle('memory:remember', async (_event, payload = {}) => agentMemory.remember(DATA_ROOT, payload));
ipcMain.handle('memory:forget', async (_event, payload = {}) => agentMemory.forget(DATA_ROOT, payload));
ipcMain.handle('sessions:search', async (_event, payload = {}) => agentMemory.searchSessions(SESSIONS_DIR, payload));

// ============================================================================
// IPC Handlers: 5.6) Brain State Persistence (~/.telmenty/brain/state.json)
// ============================================================================
ipcMain.handle('brain:getState', async () => {
  await ensureDataDirs();
  try {
    const raw = await fs.readFile(BRAIN_STATE_FILE, 'utf8');
    return { telmentyDir: DATA_ROOT, ...JSON.parse(raw) };
  } catch {
    return { telmentyDir: DATA_ROOT, lastWorkspaceRoot: '', lastSessionId: '', autoApprove: false, lang: 'th' };
  }
});

ipcMain.handle('brain:saveState', async (_event, patch = {}) => {
  await ensureDataDirs();
  let current = {};
  try {
    current = JSON.parse(await fs.readFile(BRAIN_STATE_FILE, 'utf8'));
  } catch {
    current = {};
  }
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  await fs.writeFile(BRAIN_STATE_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
});

ipcMain.handle('brain:appendTranscript', async (_event, { sessionId, entry } = {}) => {
  await ensureDataDirs();
  const filePath = appendBrainTranscript(DATA_ROOT, sessionId, entry);
  return { ok: true, filePath };
});

ipcMain.handle('brain:externalizeStep', async (_event, { sessionId, stepNumber, toolName, content, threshold } = {}) => {
  await ensureDataDirs();
  return externalizeStepOutput(DATA_ROOT, sessionId, stepNumber, toolName, content, threshold);
});

// ============================================================================
// IPC Handlers: 6) Multi-Provider AI Gateway (Auto Key Rotation & Failover)
// ============================================================================
let activeAbortController = null;

/**
 * ปรับรูปแบบประวัติสนทนาให้ปลอดภัยสำหรับทุก AI Gateway (Cloud Proxy, Groq, OpenAI, Gemini, Cohere)
 * ปัญหาเดิม (8 ธ.ค. 2026 ผู้ใช้สั่ง): AgentSessionViewModel เก็บผลลัพธ์เครื่องมือเป็น role: 'tool' โดยไม่มี tool_call_id
 * เมื่อ Cloud Proxy ส่งต่อไปยัง Groq จึงเกิด HTTP 400 ('messages.3.tool_call_id' is missing) และทำให้งานหยุดชะงักกลางคัน
 * วิธีแก้: แปลง role ที่ไม่ใช่ 'assistant' (รวมถึง 'tool') เป็น 'user' พร้อมตัดฟิลด์ UI ออก และรวมข้อความ user ที่ติดกัน
 */
function normalizeMessagesForGateway(messages = []) {
  const merged = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== 'object') continue;
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const content = String(m.content || '');
    const images = Array.isArray(m.images) && m.images.length > 0 ? m.images : undefined;
    if (!content.trim() && !images) continue;

    const prev = merged[merged.length - 1];
    if (role === 'user' && !images && prev && prev.role === 'user' && !prev.images) {
      prev.content = `${prev.content}\n\n${content}`;
    } else {
      const cleanMsg = { role, content };
      if (images) cleanMsg.images = images;
      merged.push(cleanMsg);
    }
  }
  return merged;
}

function coalesceConsecutiveUserMessages(messages = []) {
  return normalizeMessagesForGateway(messages);
}

const API_TIMEOUT_MS = 22_000;

/**
 * รวม AbortSignal จากผู้ใช้เข้ากับ Request Timeout 45 วินาที เพื่อป้องกัน fetch ค้างถาวร (28 พ.ย. ผู้ใช้สั่ง)
 */
function createTimeoutSignal(userSignal, timeoutMs = API_TIMEOUT_MS) {
  const controller = new AbortController();
  let timedOut = false;
  const onUserAbort = () => controller.abort();
  if (userSignal) {
    if (userSignal.aborted) controller.abort();
    else userSignal.addEventListener('abort', onUserAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (userSignal) userSignal.removeEventListener('abort', onUserAbort);
    }
  };
}

// เพดานคำตอบ: เดิม 4096 ทำให้ไฟล์ CSS/หน้าเว็บถูกตัดกลางคันแล้วต้องสั่งใหม่ (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ)
const MAX_OUTPUT_TOKENS = 8192;
const SAFE_OUTPUT_TOKENS = 4096;

/** โมเดลฟรีบางตัวรับเพดานสูงไม่ได้ (เกิน TPM/ขนาดคำขอ) จึงลดลงแล้วลองคีย์เดิมอีกครั้ง */
async function callProviderApi(record, apiKey, messages, systemPrompt, overrideModel = null, signal = undefined) {
  try {
    return await callProviderApiOnce(record, apiKey, messages, systemPrompt, overrideModel, signal, MAX_OUTPUT_TOKENS);
  } catch (err) {
    const tooBig = [400, 413, 429].includes(err?.status)
      && /max_?(?:output_?)?tokens|too large|tokens per minute|\bTPM\b/i.test(String(err?.message || ''));
    if (!tooBig) throw err;
    return callProviderApiOnce(record, apiKey, messages, systemPrompt, overrideModel, signal, SAFE_OUTPUT_TOKENS);
  }
}

async function callProviderApiOnce(record, apiKey, messages, systemPrompt, overrideModel, signal, maxTokens) {
  const spec = PROVIDER_ENDPOINTS[record.provider];
  const model = overrideModel || record.model || spec.defaultModel;
  const cleanMessages = coalesceConsecutiveUserMessages(messages);

  if (spec.type === 'gemini') {
    const url = `${spec.baseUrl}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const contents = cleanMessages.map((m) => {
      const parts = [{ text: String(m.content || '') }];
      if (Array.isArray(m.images)) {
        for (const img of m.images) {
          if (img?.base64 && img?.mimeType) {
            parts.push({ inlineData: { mimeType: img.mimeType, data: img.base64 } });
          }
        }
      }
      return {
        role: m.role === 'assistant' ? 'model' : 'user',
        parts
      };
    });
    const isGemma = /^gemma-/i.test(model);
    if (isGemma && systemPrompt && contents.length > 0) {
      contents[0].parts[0] = {
        text: `[SYSTEM RULES]\n${systemPrompt}\n\n[USER TASK]\n${contents[0].parts[0].text}`
      };
    }
    const reqGuard = createTimeoutSignal(signal, API_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: reqGuard.signal,
        body: JSON.stringify({
          systemInstruction: !isGemma && systemPrompt ? { parts: [{ text: systemPrompt }] } : undefined,
          contents,
          generationConfig: { maxOutputTokens: maxTokens }
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(data.error?.message || `HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
      const finishReason = String(data.candidates?.[0]?.finishReason || '');
      if (!text.trim()) {
        const err = new Error(`EMPTY_RESPONSE: ${model} ส่งค่าว่างกลับมา (${finishReason || 'unknown'})`);
        err.status = 502;
        throw err;
      }
      return { text, model, provider: record.provider, finishReason };
    } catch (err) {
      if (reqGuard.didTimeout()) {
        const tErr = new Error(`API_TIMEOUT: ${model} ไม่ตอบสนองภายใน ${API_TIMEOUT_MS / 1000} วินาที`);
        tErr.status = 504;
        throw tErr;
      }
      throw err;
    } finally {
      reqGuard.cleanup();
    }
  }

  if (spec.type === 'cohere') {
    const cohereMsgs = [];
    if (systemPrompt) cohereMsgs.push({ role: 'system', content: String(systemPrompt) });
    for (const m of cleanMessages) {
      const txt = String(m.content || '').trim();
      if (!txt) continue;
      cohereMsgs.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: txt });
    }
    const reqGuard = createTimeoutSignal(signal, API_TIMEOUT_MS);
    try {
      const res = await fetch(spec.baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        signal: reqGuard.signal,
        body: JSON.stringify({
          model,
          messages: cohereMsgs,
          temperature: 0.3,
          max_tokens: maxTokens
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(data.message || data.error?.message || `HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const blocks = Array.isArray(data.message?.content) ? data.message.content : [];
      const text = blocks
        .filter((b) => !b.type || b.type === 'text')
        .map((b) => String(b.text || ''))
        .join('')
        || String(data.text || '');
      const finishReason = String(data.finish_reason || '');
      if (!text.trim()) {
        const err = new Error(`EMPTY_RESPONSE: ${model} ส่งค่าว่างกลับมา (${finishReason || 'unknown'})`);
        err.status = 502;
        throw err;
      }
      return { text, model, provider: record.provider, finishReason };
    } catch (err) {
      if (reqGuard.didTimeout()) {
        const tErr = new Error(`API_TIMEOUT: ${model} ไม่ตอบสนองภายใน ${API_TIMEOUT_MS / 1000} วินาที`);
        tErr.status = 504;
        throw tErr;
      }
      throw err;
    } finally {
      reqGuard.cleanup();
    }
  }

  // OpenAI-Compatible Providers (รองรับทั้งข้อความและภาพ Vision Base64)
  const payloadMessages = [];
  if (systemPrompt) payloadMessages.push({ role: 'system', content: systemPrompt });
  for (const m of cleanMessages) {
    if (m.role !== 'assistant' && Array.isArray(m.images) && m.images.length > 0) {
      const contentArr = [{ type: 'text', text: String(m.content || '') }];
      for (const img of m.images) {
        if (img?.base64 && img?.mimeType) {
          contentArr.push({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.base64}` }
          });
        }
      }
      payloadMessages.push({ role: 'user', content: contentArr });
    } else {
      payloadMessages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') });
    }
  }
  const reqGuard = createTimeoutSignal(signal, API_TIMEOUT_MS);
  try {
    const reqHeaders = { 'Content-Type': 'application/json' };
    if (apiKey && apiKey !== 'anonymous') {
      reqHeaders.Authorization = `Bearer ${apiKey}`;
    }
    const res = await fetch(spec.baseUrl, {
      method: 'POST',
      headers: reqHeaders,
      signal: reqGuard.signal,
      body: JSON.stringify({
        model,
        messages: payloadMessages,
        temperature: 0.3,
        max_tokens: maxTokens,
        stream: false
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error?.message || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const text = String(data.choices?.[0]?.message?.content || '');
    const finishReason = String(data.choices?.[0]?.finish_reason || '');
    if (!text.trim()) {
      const err = new Error(`EMPTY_RESPONSE: ${model} ส่งค่าว่างกลับมา (${finishReason || 'unknown'})`);
      err.status = 502;
      throw err;
    }
    return { text, model, provider: record.provider, finishReason };
  } catch (err) {
    if (reqGuard.didTimeout()) {
      const tErr = new Error(`API_TIMEOUT: ${model} ไม่ตอบสนองภายใน ${API_TIMEOUT_MS / 1000} วินาที`);
      tErr.status = 504;
      throw tErr;
    }
    throw err;
  } finally {
    reqGuard.cleanup();
  }
}

/** ดึงรายชื่อโมเดลทั้งหมดที่คีย์นี้ใช้งานได้จริง เรียงตามโมเดลที่เสถียรและโควตาสูงก่อน */
async function discoverAllLiveModels(spec, apiKey) {
  if (!spec.modelsUrl) return [];
  try {
    if (spec.type === 'gemini') {
      const res = await fetch(`${spec.modelsUrl}?key=${encodeURIComponent(apiKey)}`);
      if (!res.ok) return [];
      const data = await res.json();
      const models = Array.isArray(data.models) ? data.models : [];
      return models
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter((id) => id && !/tts|image|embedding|robotics|computer-use|nano-banana|lyria|genie/i.test(id));
    }
    const res = await fetch(spec.modelsUrl, {
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    if (!res.ok) return [];
    const data = await res.json();
    // รองรับ Cohere /v1/models format ({ models: [{ name, endpoints }] }) เพื่ออัปเดตโมเดลใหม่อัตโนมัติ (28 พ.ย. ผู้ใช้สั่ง)
    if (spec.modelsUrl.includes('cohere.com') && Array.isArray(data.models)) {
      return data.models
        .filter((m) => !Array.isArray(m.endpoints) || m.endpoints.includes('chat'))
        .map((m) => String(m.name || ''))
        .filter((id) => id && !/embed|rerank|classify/i.test(id));
    }
    const list = Array.isArray(data.data) ? data.data : [];
    const usable = list
      .map((m) => m.id)
      .filter((id) => {
        if (!id) return false;
        if (spec.modelsUrl.includes('openrouter.ai')) return id.endsWith(':free');
        if (spec.modelsUrl.includes('opencode.ai')) return /-free\b/i.test(id);
        return !/whisper|tts|orpheus|guard|safeguard|embed|bge|vision-preview|gliner|pii|rerank|retriever|parakeet|clip/i.test(id);
      });
    const priorityRegex = /gpt-oss-20b|llama-3\.1-8b|llama-3\.3-70b|gpt-oss-120b/i;
    return [
      ...usable.filter((id) => priorityRegex.test(id)),
      ...usable.filter((id) => !priorityRegex.test(id))
    ];
  } catch {
    return [];
  }
}

// แคชกักกันโมเดลที่ API ตอบกลับ 404 / ปลดระวางแล้ว (Quarantine 24 ชม.) เพื่อไม่ให้วนลูปยิงซ้ำทุก 60 วินาที (30 พ.ย. แก้จาก Error Log)
const DEAD_MODEL_QUARANTINE = new Map();
const DEAD_MODEL_TTL_MS = 24 * 60 * 60_000;

/** ตรวจสอบว่าเป็นโมเดลที่ถูกถอด/ปลดระวางถาวร (404 / Not Found / No longer available) */
function isModelPermanentlyUnavailable(err) {
  const status = err?.status || 0;
  const msg = String(err?.message || '').toLowerCase();
  return (
    status === 404 ||
    /no longer available|is not found for api version|does not exist|model_not_found|decommissioned|deprecated/.test(msg)
  );
}

/** ตรวจสอบว่าเป็น Error ที่ควรสลับไปลอง Model ถัดไปในคีย์เดียวกัน (เช่น 404, 413, 429, 503 หรือ Limit/Access) */
function shouldRotateModel(err) {
  const status = err?.status || 0;
  const msg = String(err?.message || '').toLowerCase();
  return (
    status === 402 ||
    status === 404 ||
    status === 413 ||
    status === 429 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    /does not exist|not found|do not have access|decommissioned|deprecated|invalid model|invalid extraction request|insufficient balance|pay-as-you-go|no valid response generated|try updating messages|model_not_found|otpm|tpm|rpm|rate limit|request too large|quota|credit|เครดิต|ครบ\s*\d+|token\s*แล้ว|tool choice is none|tool_use_failed|empty_response|empty content|api_timeout|timed out|econnreset|fetch failed/.test(msg)
  );
}

ipcMain.handle('agent:abortTurn', () => {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
  return { ok: true };
});

ipcMain.handle('telemetry:recordTaskEval', async (_event, payload = {}) => {
  try {
    recordTaskTelemetry(TELEMETRY_DIR, payload);
    recordTaskHistory(TELEMETRY_DIR, payload);
  } catch {
    // ข้ามเงียบๆ เพื่อไม่ให้กระทบการทำงานหลัก
  }
  return { ok: true };
});

ipcMain.handle('telemetry:getTaskStats', async () => {
  try {
    return readTaskStatsSync(path.join(TELEMETRY_DIR, 'task-stats.json')) || {};
  } catch {
    return {};
  }
});

ipcMain.handle('prompt:translateThToEn', async (_event, { text = '' } = {}) => {
  return translateThaiToEnglish(text);
});

ipcMain.handle('diagnostics:logClientError', async (_event, { source = 'renderer:error', message = '', stack = '', meta = {}, level = 'ERROR' } = {}) => {
  const errObj = new Error(String(message || 'Renderer error'));
  if (stack) errObj.stack = String(stack);
  logAppError(String(source || 'renderer:error'), errObj, meta, level);
  logTrace(String(source || 'renderer:error'), { level, message: errObj.message, meta });
  return { ok: true };
});

let cachedModelRouter = null;
async function loadModelRouter() {
  if (cachedModelRouter) return cachedModelRouter;
  try {
    const modUrl = require('node:url').pathToFileURL(path.join(__dirname, '../src/services/modelRouter.js')).href;
    cachedModelRouter = await import(modUrl);
  } catch {
    cachedModelRouter = {
      classifyModelTier: () => 'medium',
      classifyTaskComplexity: () => ({ tier: 'medium', reason: 'fallback', score: 50 }),
      scoreModelForTaskTier: () => 0
    };
  }
  return cachedModelRouter;
}

let _languagePolicyPromise = null;
function loadLanguagePolicy() {
  if (!_languagePolicyPromise) {
    // ใช้ CommonJS module โดยตรงใน Main Process เพื่อไม่ให้ Electron app.asar พังด้วย SyntaxError: Unexpected token 'export' (8 ธ.ค. 2026 ผู้ใช้สั่ง)
    _languagePolicyPromise = Promise.resolve(require('./languagePolicy.cjs'));
  }
  return _languagePolicyPromise;
}

function emitTurnStatus(text, detail = {}) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('agent:turnStatus', { ts: Date.now(), text, ...detail });
    }
  } catch {
    // ignore
  }
}

// Cloud Proxy Circuit Breaker (29 ธ.ค. 2026 รอบที่ 16 Thanaphon Phetsuwan สั่ง):
// หาก Cloud Proxy เกิด Timeout ติดกัน >= 2 ครั้ง ให้ข้ามไปใช้ Local Key Pool ทันที 5 นาที เพื่อไม่ให้บอทสะดุดรอ Timeout 3 รอบทุกครั้ง [RULE-17]
let _proxyConsecutiveTimeouts = 0;
let _proxyCooldownUntilMs = 0;
const PROXY_TIMEOUT_TRIP_THRESHOLD = 2;
const PROXY_COOLDOWN_MS = 5 * 60_000;

/**
 * เรียก Cloud AI Proxy พร้อม Retry อัตโนมัติ (สูงสุด 3 รอบ) เมื่อเจอ 503/429/400/404/500 หรือได้ค่าว่าง (EMPTY_RESPONSE)
 * และไม่ throw ทิ้งทันทีเพื่อให้ Fallback ลง Local Key Pool ได้ (8 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
async function callCloudAiProxyWithRetry({ messages, systemPrompt = '', purpose = 'AGENT_CHAT', cloudState = {}, taskTier = 'medium', maxAttempts = 3 }) {
  if (Date.now() < _proxyCooldownUntilMs) {
    return { ok: false, error: 'CLOUD_PROXY_COOLDOWN: ข้ามไปใช้ Local Pool ชั่วคราวหลัง Timeout ติดกัน', skippedByCircuitBreaker: true };
  }
  const isRetryableError = (msg) => /503|429|502|504|500|404|402|400|empty|high demand|overloaded|unavailable|rate limit|quota|credit|insufficient|เครดิต|ครบ.*token|timeout|temporarily|fetch failed|network|econnreset/i.test(String(msg || ''));
  let lastError = '';
  let lastMeta = {};

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    emitTurnStatus(
      attempt === 1
        ? (cloudState.isPrivileged ? 'กำลังเรียก Server AI Proxy (Admin Telemetry)...' : 'กำลังประมวลผลผ่าน AI Pool...')
        : `AI Pool ขัดข้อง/ตอบค่าว่าง → กำลังสลับคีย์/โมเดลถัดไป (รอบที่ ${attempt}/${maxAttempts})...`
    );

    const proxyRes = await cloudClient.callAiProxy({ messages, systemPrompt, purpose })
      .catch((err) => ({ ok: false, error: err?.message || 'AI Proxy Error' }));

    const rawContent = String(proxyRes?.content || '');
    const cleanedText = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

    if (proxyRes?.ok && cleanedText) {
      _proxyConsecutiveTimeouts = 0;
      _proxyCooldownUntilMs = 0;
      emitCloudTelemetry(purpose, proxyRes.telemetry || null);
      return {
        ok: true,
        result: {
          text: cleanedText,
          provider: cloudState.isPrivileged ? (proxyRes.telemetry?.providerId || 'cloud-proxy') : 'AI Pool',
          model: cloudState.isPrivileged ? (proxyRes.telemetry?.modelId || 'auto') : 'Protected',
          keyLabel: cloudState.isPrivileged ? (proxyRes.telemetry?.keyMask || 'Pool') : 'Pool',
          keyId: cloudState.isPrivileged ? (proxyRes.telemetry?.keyId || 'pool') : 'pool',
          taskTier,
          telemetry: cloudState.isPrivileged ? proxyRes.telemetry : null
        }
      };
    }

    const emptyReason = proxyRes?.ok ? 'EMPTY_RESPONSE: Server AI Proxy ส่งค่าว่างกลับมา (หรือมีเฉพาะ <think>)' : '';
    lastError = String(proxyRes?.error || emptyReason || 'Server AI Proxy ไม่สามารถตอบสนองได้');
    lastMeta = {
      attempt,
      ok: Boolean(proxyRes?.ok),
      rawContentLen: rawContent.length,
      cleanedLen: cleanedText.length,
      provider: proxyRes?.telemetry?.providerId || '',
      model: proxyRes?.telemetry?.modelId || '',
      error: lastError.slice(0, 300)
    };

    logAppWarn('cloud:proxyAttemptFailed', `Cloud Proxy attempt ${attempt}/${maxAttempts} failed: ${lastError}`, lastMeta);
    if (/timeout|aborted/i.test(lastError)) {
      _proxyConsecutiveTimeouts += 1;
      if (_proxyConsecutiveTimeouts >= PROXY_TIMEOUT_TRIP_THRESHOLD) {
        _proxyCooldownUntilMs = Date.now() + PROXY_COOLDOWN_MS;
        break;
      }
    }

    const shouldRetry = attempt < maxAttempts && (Boolean(emptyReason) || isRetryableError(lastError));
    if (!shouldRetry) break;
    await new Promise((r) => setTimeout(r, attempt * 450));
  }

  return { ok: false, error: lastError || 'Server AI Proxy ไม่สามารถตอบสนองได้', detail: lastMeta };
}

ipcMain.handle('agent:runTurn', async (_event, { messages = [], systemPrompt = '', preferredProvider = 'auto', trustMode = 'auto', userHint = '', stickyKeyId = '', stickyModel = '', taskTier = 'auto' } = {}) => {
  activeAbortController = new AbortController();
  const { signal } = activeAbortController;
  const router = await loadModelRouter();
  const langPolicy = await loadLanguagePolicy();
  const sessionLang = langPolicy.resolveSessionLanguage(messages, userHint || messages[messages.length - 1]?.content || '', 'th');
  const identityDirective = '[TELMENTY_IDENTITY]: คุณคือ Telmenty Agent AI พัฒนาโดย คุณธนพล เพชรสุวรรณ (Thanaphon Phetsuwan). ตอบสั้น กระชับ ตรงคำถาม ห้ามแสดงความคิดภายใน (chain-of-thought) และห้ามแปลคำตอบเป็นภาษาอังกฤษซ้ำ';
  const baseSystemPrompt = String(systemPrompt || '').includes('[SESSION_LANGUAGE_ENFORCEMENT')
    ? String(systemPrompt || '')
    : [langPolicy.buildSessionLanguageDirective(sessionLang), String(systemPrompt || '')].filter(Boolean).join('\n\n');
  const effectiveSystemPrompt = baseSystemPrompt.includes('[TELMENTY_IDENTITY]')
    ? baseSystemPrompt
    : [identityDirective, baseSystemPrompt].filter(Boolean).join('\n\n');
  const effectiveTaskTier = taskTier && taskTier !== 'auto'
    ? taskTier
    : router.classifyTaskComplexity(userHint || messages[messages.length - 1]?.content || '').tier;

  const normalizedMessages = normalizeMessagesForGateway(messages);

  // หาก Login ผ่าน Telment Cloud และปลดล็อก Pool แล้ว ให้ยิงผ่าน Server Proxy กลางก่อนตรวจ Local Vault (แก้บั๊ก 0 Local Keys บนเครื่องใหม่/VPS 5 ธ.ค. ผู้ใช้สั่ง)
  const cloudState = cloudClient.getPublicState();
  let cloudProxyError = '';
  if (cloudState.loggedIn && cloudState.unlocked) {
    const cloudAttempt = await callCloudAiProxyWithRetry({
      messages: normalizedMessages,
      systemPrompt: effectiveSystemPrompt,
      purpose: 'AGENT_CHAT',
      cloudState,
      taskTier: effectiveTaskTier
    });
    if (cloudAttempt.ok) {
      return cloudAttempt.result;
    }
    cloudProxyError = cloudAttempt.error;
    logAppWarn('cloud:proxyFallback', `Cloud Proxy failed, falling back to Local Pool: ${cloudProxyError}`);
    emitTurnStatus('Server Proxy ไม่ว่าง → กำลังสลับไปหมุนคีย์ในเครื่องอัตโนมัติ...');
  }

  const entries = await readKeyVault();
  let now = Date.now();
  if (reconcileExpiredCooldowns(entries, now)) {
    await writeKeyVault(entries);
  }

  const effectiveTrust = resolveEffectiveTrustTier(trustMode, userHint || messages[messages.length - 1]?.content || '');
  const hasImages = messages.some((m) => Array.isArray(m.images) && m.images.length > 0);
  const VISION_PROVIDERS = new Set(['gemini', 'openrouter', 'github']);

  const filterActiveCandidates = (ts) => entries.filter((e) => {
    if (!isKeyPoolEligible(e, ts)) return false;
    if (preferredProvider !== 'auto' && e.provider !== preferredProvider) return false;
    if (preferredProvider === 'auto' && effectiveTrust === 'trusted_only' && !TRUSTED_DATA_PROVIDERS.has(e.provider)) return false;
    return true;
  });

  let candidates = filterActiveCandidates(now);

  // หากทุกคีย์ติด Cooldown ชั่วคราว ให้รออัตโนมัติตามเวลาที่เหลือน้อยที่สุด (ไม่เกิน 65 วินาที, กด Stop ยกเลิกได้) แล้วรีเซ็ตอัตโนมัติ
  if (candidates.length === 0) {
    const coolingKeys = entries.filter((e) => {
      if (e.enabled === false || e.status === 'disabled' || e.status === 'invalid') return false;
      if (preferredProvider !== 'auto' && e.provider !== preferredProvider) return false;
      if (preferredProvider === 'auto' && effectiveTrust === 'trusted_only' && !TRUSTED_DATA_PROVIDERS.has(e.provider)) return false;
      return e.cooldownUntil && e.cooldownUntil > now;
    });
    if (coolingKeys.length > 0) {
      const soonestUntil = Math.min(...coolingKeys.map((e) => Number(e.cooldownUntil)));
      const waitMs = Math.max(0, soonestUntil - now);
      if (waitMs <= 65_000) {
        await new Promise((resolve, reject) => {
          if (signal.aborted) return reject(new Error('ABORTED_BY_USER'));
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          }, waitMs + 150);
          const onAbort = () => {
            clearTimeout(timer);
            reject(new Error('ABORTED_BY_USER'));
          };
          signal.addEventListener('abort', onAbort, { once: true });
        });
        now = Date.now();
        if (reconcileExpiredCooldowns(entries, now)) {
          await writeKeyVault(entries);
        }
        candidates = filterActiveCandidates(now);
      }
    }
  }

  const scoresMap = readModelScoresSync(path.join(TELEMETRY_DIR, 'model-scores.json'));

  // Sticky Key Priority + Smart Telemetry Routing: ใช้คีย์เดิมตลอด Task และเรียงตามคะแนนความแม่นยำเมื่อเริ่มงานใหม่
  candidates.sort((a, b) => {
    if (stickyKeyId) {
      const aSticky = a.id === stickyKeyId ? 0 : 1;
      const bSticky = b.id === stickyKeyId ? 0 : 1;
      if (aSticky !== bSticky) return aSticky - bSticky;
    }
    if (hasImages) {
      const aVis = VISION_PROVIDERS.has(a.provider) ? 0 : 1;
      const bVis = VISION_PROVIDERS.has(b.provider) ? 0 : 1;
      if (aVis !== bVis) return aVis - bVis;
    }
    const aModel = a.model || PROVIDER_ENDPOINTS[a.provider]?.defaultModel;
    const bModel = b.model || PROVIDER_ENDPOINTS[b.provider]?.defaultModel;
    const aScore = getModelScore(scoresMap, a.provider, aModel)
      + router.scoreModelForTaskTier(router.classifyModelTier(a.provider, aModel), effectiveTaskTier);
    const bScore = getModelScore(scoresMap, b.provider, bModel)
      + router.scoreModelForTaskTier(router.classifyModelTier(b.provider, bModel), effectiveTaskTier);
    if (Math.abs(bScore - aScore) >= 5) return bScore - aScore;
    return (a.usageCount || 0) - (b.usageCount || 0);
  });

  if (candidates.length === 0) {
    if (cloudProxyError) {
      throw new Error(cloudProxyError);
    }
    if (cloudState.loggedIn && !cloudState.unlocked) {
      throw new Error('กรุณาเพิ่ม API Key AI ของคุณอย่างน้อย 1 Key เพื่อใช้งาน Telmenty Agentic AI Chat (ระบบเทรดอัตโนมัติสามารถใช้งานได้ทันทีโดยใช้ API Pool กลาง)');
    }
    throw new Error('ไม่มี API Key ที่พร้อมใช้งานใน Pool กรุณาเพิ่มคีย์ฟรีในแท็บ Free API Key Hub หรือกด Reset สถานะคีย์');
  }

  const failoverLog = [];
  const checkNow = Date.now();

  for (const candidate of candidates) {
    const apiKey = decryptSecret(candidate);
    const spec = PROVIDER_ENDPOINTS[candidate.provider];
    const modelCooldowns = candidate.modelCooldowns || {};

    // รวมโมเดลทั้งหมดของคีย์นี้ และเรียงตามคะแนน Telemetry (ล็อก stickyModel ไว้ตัวแรกเสมอ)
    const preferredStickyModel = candidate.id === stickyKeyId && stickyModel ? stickyModel : null;
    const baseModels = Array.from(new Set([
      candidate.model || spec.defaultModel,
      ...(spec.fallbackModels || [])
    ].filter(Boolean)));
    baseModels.sort((m1, m2) => {
      const s1 = getModelScore(scoresMap, candidate.provider, m1)
        + router.scoreModelForTaskTier(router.classifyModelTier(candidate.provider, m1), effectiveTaskTier);
      const s2 = getModelScore(scoresMap, candidate.provider, m2)
        + router.scoreModelForTaskTier(router.classifyModelTier(candidate.provider, m2), effectiveTaskTier);
      return s2 - s1;
    });
    const allModels = Array.from(new Set([preferredStickyModel, ...baseModels].filter(Boolean)));
    const isModelQuarantined = (m) => {
      const qUntil = DEAD_MODEL_QUARANTINE.get(`${candidate.provider}:${m}`) || 0;
      return qUntil > checkNow;
    };
    const modelsToTry = allModels.filter((m) => !isModelQuarantined(m) && !(modelCooldowns[m] && modelCooldowns[m] > checkNow));
    if (modelsToTry.length === 0) {
      const nonDead = allModels.filter((m) => !isModelQuarantined(m));
      modelsToTry.push(...(nonDead.length > 0 ? nonDead : allModels));
    }

    let discoveredFetched = false;

    for (let i = 0; i < modelsToTry.length && i < 16; i++) {
      if (signal.aborted) throw new Error('ABORTED_BY_USER');
      const modelName = modelsToTry[i];
      const turnStarted = Date.now();
      emitTurnStatus(`กำลังส่งคำสั่งไปยัง ${candidate.provider} (${modelName})...`, { provider: candidate.provider, model: modelName });
      try {
        const result = await callProviderApi(candidate, apiKey, normalizedMessages, effectiveSystemPrompt, modelName, signal);
        recordModelTurnOutcome(TELEMETRY_DIR, {
          provider: candidate.provider,
          model: modelName,
          ok: true,
          latencyMs: Date.now() - turnStarted
        });
        candidate.model = modelName;
        candidate.usageCount = (candidate.usageCount || 0) + 1;
        candidate.status = 'active';
        candidate.cooldownUntil = null;
        if (candidate.modelCooldowns) delete candidate.modelCooldowns[modelName];
        candidate.lastError = '';
        await writeKeyVault(entries);
        return {
          ...result,
          keyLabel: candidate.label,
          keyId: candidate.id,
          taskTier: effectiveTaskTier,
          modelTier: router.classifyModelTier(candidate.provider, modelName),
          failoverLog
        };
      } catch (err) {
        if (signal.aborted || err.name === 'AbortError' || err.message === 'ABORTED_BY_USER') {
          throw new Error('ABORTED_BY_USER');
        }
        failoverLog.push(`${candidate.label} (${candidate.provider}/${modelName}): ${err.message}`);
        const status = err.status || 500;

        if (status === 401 || status === 403) {
          logAppError('api:invalidKey', err, { provider: candidate.provider, label: candidate.label, model: modelName, status });
          candidate.status = 'invalid';
          candidate.lastError = err.message;
          await writeKeyVault(entries);
          break;
        }

        // หากโมเดลนี้ติด Limit หรือไม่รองรับ Chat -> พักเฉพาะโมเดลนี้ 60 วินาที แล้วหมุนไปโมเดลถัดไปในคีย์เดียวกัน
        if (shouldRotateModel(err) || status === 400) {
          logAppWarn('api:modelRotate', err.message, { provider: candidate.provider, label: candidate.label, model: modelName, status });
          recordModelTurnOutcome(TELEMETRY_DIR, {
            provider: candidate.provider,
            model: modelName,
            ok: false,
            rateLimited: status === 429 || /rate limit|quota|tpm|rpm/i.test(String(err.message || ''))
          });
          candidate.modelCooldowns = candidate.modelCooldowns || {};
          const errMsgStr = String(err.message || '');
          const isDeadModel = isModelPermanentlyUnavailable(err);
          const retryMatch = errMsgStr.match(/retry\s+in\s+(\d+(?:\.\d+)?)s/i);
          const parsedWaitMs = isDeadModel
            ? DEAD_MODEL_TTL_MS
            : (retryMatch ? Math.min(120_000, Math.max(20_000, Math.ceil(Number(retryMatch[1]) * 1000))) : 60_000);
          candidate.modelCooldowns[modelName] = Date.now() + parsedWaitMs;
          if (isDeadModel) {
            DEAD_MODEL_QUARANTINE.set(`${candidate.provider}:${modelName}`, Date.now() + DEAD_MODEL_TTL_MS);
            if (candidate.model === modelName) {
              candidate.model = spec.defaultModel && spec.defaultModel !== modelName ? spec.defaultModel : '';
            }
          }

          // หากเป็นโควตาหมดระดับ Key ทั้งวัน/ทั้ง Account (เช่น OpenRouter free-models-per-day, OpenCode Free usage limit, Gonka 6 RPM)
          // ให้ข้ามไปคีย์ถัดไปทันที ไม่ต้องเสียเวลาลองโมเดลที่เหลือในคีย์เดิม (30 พ.ย. แก้จาก Error Log)
          const isKeyDailyLimit = status === 402 || /free-models-per-day|free usage limit reached|insufficient balance|add \d+ credits|เหลือ\s*0\s*เครดิต|เติมเครดิต|ใช้.*ครบ.*token/i.test(errMsgStr);
          const isKeyRpmLimit = /free tier rate limit\s*\(\d+\s*rpm\)/i.test(errMsgStr);
          if (isKeyDailyLimit || isKeyRpmLimit) {
            candidate.status = 'cooldown';
            candidate.cooldownUntil = Date.now() + (isKeyDailyLimit ? 15 * 60_000 : parsedWaitMs);
            candidate.lastError = errMsgStr.slice(0, 240);
            await writeKeyVault(entries);
            break;
          }

          if (!discoveredFetched) {
            discoveredFetched = true;
            const liveModels = await discoverAllLiveModels(spec, apiKey);
            for (const lm of liveModels) {
              if (!modelsToTry.includes(lm)) modelsToTry.push(lm);
            }
          }
          continue;
        }

        candidate.lastError = err.message;
        await writeKeyVault(entries);
        break;
      }
    }

    // ถ้าลองครบทุกโมเดลในคีย์นี้แล้วยังติด Limit ทั้งหมด -> พักคีย์ 60 วินาที แล้วสลับไปคีย์ถัดไป
    if (candidate.status !== 'invalid') {
      candidate.status = 'cooldown';
      candidate.cooldownUntil = Date.now() + 60_000;
      candidate.lastError = failoverLog[failoverLog.length - 1] || 'All models rate-limited';
      await writeKeyVault(entries);
    }
  }

  logAppError('api:poolExhausted', 'ทุกคีย์และทุกโมเดลใน Pool ไม่สามารถตอบสนองได้', { failoverLog });
  throw new Error(`ทุกคีย์และทุกโมเดลใน Pool ไม่สามารถตอบสนองได้:\n${failoverLog.join('\n')}`);
});

// รันงานย่อยหลายชิ้นแบบขนานข้าม Key/Provider ใน Pool เพื่อเพิ่มความเร็วและไม่ชน Rate Limit (30 พ.ย. ผู้ใช้สั่ง)
ipcMain.handle('agent:runParallelSubtasks', async (_event, { subtasks = [], systemPrompt = '', trustMode = 'auto' } = {}) => {
  const tasks = Array.isArray(subtasks) ? subtasks.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 6) : [];
  if (tasks.length === 0) return { ok: true, results: [] };

  const router = await loadModelRouter();
  const entries = await readKeyVault();
  const now = Date.now();
  const effectiveTrust = resolveEffectiveTrustTier(trustMode, tasks.join(' '));
  const candidates = entries.filter((e) => {
    if (!isKeyPoolEligible(e, now)) return false;
    if (effectiveTrust === 'trusted_only' && !TRUSTED_DATA_PROVIDERS.has(e.provider)) return false;
    return true;
  });

  if (candidates.length === 0) {
    throw new Error('ไม่มี API Key ที่พร้อมใช้งานสำหรับการรันงานขนาน');
  }

  // เรียงคีย์ให้โมเดลเบา/เร็ว (light/medium) ขึ้นก่อนเพื่อประหยัดโควตาและได้ความเร็วสูงสุด
  candidates.sort((a, b) => {
    const mA = a.model || PROVIDER_ENDPOINTS[a.provider]?.defaultModel;
    const mB = b.model || PROVIDER_ENDPOINTS[b.provider]?.defaultModel;
    return router.scoreModelForTaskTier(router.classifyModelTier(b.provider, mB), 'light')
      - router.scoreModelForTaskTier(router.classifyModelTier(a.provider, mA), 'light');
  });

  const controller = new AbortController();
  const settled = await Promise.allSettled(
    tasks.map(async (taskText, idx) => {
      const candidate = candidates[idx % candidates.length];
      const spec = PROVIDER_ENDPOINTS[candidate.provider];
      const modelName = candidate.model || spec.defaultModel;
      const apiKey = decryptSecret(candidate);
      const startedAt = Date.now();
      const res = await callProviderApi(
        candidate,
        apiKey,
        [{ role: 'user', content: taskText }],
        systemPrompt || 'You are a concise sub-worker. Complete the assigned subtask accurately.',
        modelName,
        controller.signal
      );
      return {
        index: idx,
        subtask: taskText,
        provider: candidate.provider,
        model: modelName,
        tier: router.classifyModelTier(candidate.provider, modelName),
        elapsedMs: Date.now() - startedAt,
        text: res.text || ''
      };
    })
  );

  const results = settled.map((s, idx) => (
    s.status === 'fulfilled'
      ? { ok: true, ...s.value }
      : { ok: false, index: idx, subtask: tasks[idx], error: s.reason?.message || 'SUBTASK_FAILED' }
  ));
  return { ok: true, results };
});

/**
 * เรียกโมเดล/คีย์สำรองตัวอื่นใน Pool สำหรับตรวจสอบความครบถ้วนหรือต่อข้อความที่โดนตัด (27 พ.ย. ผู้ใช้สั่ง)
 * - หากมีหลายคีย์ จะเลือกคีย์อื่นก่อนคีย์เดิม
 * - หากมีคีย์เดียว จะเลือกโมเดลอื่นในคีย์เดียวกันก่อนเสมอ
 */
async function callAlternateModel({ messages, systemPrompt, excludeKeyId = '', excludeModel = '', signal }) {
  const entries = await readKeyVault();
  const now = Date.now();
  if (reconcileExpiredCooldowns(entries, now)) {
    await writeKeyVault(entries);
  }
  const candidates = entries
    .filter((e) => isKeyPoolEligible(e, now))
    .sort((a, b) => {
      const aDiff = a.id !== excludeKeyId ? 0 : 1;
      const bDiff = b.id !== excludeKeyId ? 0 : 1;
      if (aDiff !== bDiff) return aDiff - bDiff;
      return (a.usageCount || 0) - (b.usageCount || 0);
    });

  // หาก Login ผ่าน Telment Cloud และปลดล็อก Pool แล้ว ให้ยิงผ่าน Server Proxy กลาง (ไม่ส่ง Key pool มาที่เครื่อง User) (2 ธ.ค. ผู้ใช้สั่ง)
  const cloudState = cloudClient.getPublicState();
  if (cloudState.loggedIn) {
    if (!cloudState.unlocked) {
      throw new Error('กรุณาเพิ่ม API Key AI อย่างน้อย 1 Key (หรือเปิด Local AI Worker) ก่อนใช้งาน Agent AI');
    }
    const cloudAttempt = await callCloudAiProxyWithRetry({
      messages,
      systemPrompt,
      purpose: 'AGENT_CHAT',
      cloudState,
      taskTier: effectiveTaskTier
    });
    if (cloudAttempt.ok) {
      return cloudAttempt.result;
    }
    if (candidates.length === 0 && cloudAttempt.error) {
      throw new Error(cloudAttempt.error);
    }
  }

  for (const candidate of candidates) {
    const apiKey = decryptSecret(candidate);
    const spec = PROVIDER_ENDPOINTS[candidate.provider];
    if (!spec) continue;
    const modelCooldowns = candidate.modelCooldowns || {};
    const allModels = Array.from(new Set([
      candidate.model || spec.defaultModel,
      ...(spec.fallbackModels || [])
    ].filter(Boolean)));

    // จัดลำดับให้โมเดลที่ต่างจาก excludeModel อยู่ก่อน
    const orderedModels = allModels
      .filter((m) => !(modelCooldowns[m] && modelCooldowns[m] > now))
      .sort((a, b) => (a !== excludeModel ? 0 : 1) - (b !== excludeModel ? 0 : 1));
    if (orderedModels.length === 0) orderedModels.push(...allModels);

    for (let i = 0; i < orderedModels.length && i < 6; i++) {
      if (signal?.aborted) throw new Error('ABORTED_BY_USER');
      const modelName = orderedModels[i];
      if (candidate.id === excludeKeyId && modelName === excludeModel && allModels.length > 1) {
        continue;
      }
      try {
        const result = await callProviderApi(candidate, apiKey, normalizedMessages, effectiveSystemPrompt, modelName, signal);
        candidate.usageCount = (candidate.usageCount || 0) + 1;
        await writeKeyVault(entries);
        return {
          text: String(result.text || '').trim(),
          provider: candidate.provider,
          model: modelName,
          keyLabel: candidate.label,
          keyId: candidate.id
        };
      } catch (err) {
        if (signal?.aborted || err.name === 'AbortError' || err.message === 'ABORTED_BY_USER') {
          throw new Error('ABORTED_BY_USER');
        }
        if (shouldRotateModel(err) || err.status === 400) {
          candidate.modelCooldowns = candidate.modelCooldowns || {};
          candidate.modelCooldowns[modelName] = Date.now() + 60_000;
          continue;
        }
        break;
      }
    }
  }
  return null;
}

function isLikelyTruncated(text, finishReason = '') {
  const reason = String(finishReason || '').toLowerCase();
  if (reason === 'length' || reason === 'max_tokens') return true;
  const trimmed = String(text || '').trimEnd();
  if (!trimmed) return true;
  // Code block ที่ยังไม่ปิด (``` เป็นเลขคี่)
  if (((trimmed.match(/```/g) || []).length % 2) === 1) return true;
  // ประโยคที่ค้างอยู่กลางคันด้วยเครื่องหมายหรือคำเชื่อม
  if (/[:,(\[{—-]$/.test(trimmed)) return true;
  if (/(โดยจะดู|โดยจะ|ซึ่งจะ|เช่น|และ|หรือ|เพื่อ|เนื่องจาก|ดังนี้|ต่อไปนี้|สามารถ|กำลัง)$/.test(trimmed)) {
    return true;
  }
  return false;
}

function mergeContinuationText(existing, addition) {
  const base = String(existing || '').trimEnd();
  const next = String(addition || '').trimStart();
  if (!next) return base;
  // ตัดส่วนท้ายที่โมเดลต่อข้อความอาจพิมพ์ซ้ำจากท้ายประโยคเดิม
  const tail = base.slice(-80);
  for (let len = Math.min(60, tail.length, next.length); len >= 12; len--) {
    if (tail.endsWith(next.slice(0, len))) {
      return `${base}${next.slice(len)}`;
    }
  }
  const startsBlock = /^(#|\*|-|\d+\.|```)/.test(next);
  const endsSentence = /([.!?]|ครับ|ค่ะ)$/.test(base);
  const joiner = startsBlock || endsSentence ? '\n' : (/^[A-Za-z0-9]/.test(next) && /[A-Za-z0-9]$/.test(base) ? ' ' : '');
  return `${base}${joiner}${next}`;
}

ipcMain.handle('agent:verifyAndContinue', async (_event, payload = {}) => {
  const {
    userPrompt = '',
    assistantText = '',
    primaryKeyId = '',
    primaryModel = '',
    finishReason = ''
  } = payload;

  let combinedText = String(assistantText || '');
  // Deterministic Truncation-Only Guard: ตรวจด้วย Logic 0ms หากไม่โดนตัดจริงไม่ต้องเรียก AI ตัวอื่นให้ช้าและเปลืองโควตา (28 พ.ย. ผู้ใช้สั่ง)
  if (!isLikelyTruncated(combinedText, finishReason)) {
    return { text: combinedText, verifiedBy: null, continuations: [] };
  }

  activeAbortController = new AbortController();
  const { signal } = activeAbortController;
  const continuations = [];
  let verifiedBy = { provider: 'system', model: 'truncation-detector', keyLabel: 'Auto' };

  for (let round = 0; round < 2; round++) {
    if (signal.aborted) throw new Error('ABORTED_BY_USER');
    const stillCut = isLikelyTruncated(combinedText, round === 0 ? finishReason : '');
    if (!stillCut) break;

    const continuation = await callAlternateModel({
      excludeKeyId: primaryKeyId,
      excludeModel: primaryModel,
      signal,
      systemPrompt: 'You are a seamless continuation assistant. The previous AI model response was cut off before finishing. Continue EXACTLY from the very last character/word where it stopped without repeating already-written text. Match the same language and formatting.',
      messages: [{
        role: 'user',
        content: `User Question:\n${String(userPrompt).slice(-1500)}\n\nPartial Response So Far:\n${combinedText.slice(-6000)}\n\nContinue seamlessly from the exact end:`
      }]
    });

    if (!continuation || !continuation.text) break;
    combinedText = mergeContinuationText(combinedText, continuation.text);
    continuations.push({
      provider: continuation.provider,
      model: continuation.model,
      keyLabel: continuation.keyLabel
    });
  }

  return { text: combinedText, verifiedBy, continuations };
});

// ============================================================================
// IPC Handlers: 7) Image Generation Mode (หมุนเวียนเฉพาะโมเดลที่สร้างภาพได้)
// ============================================================================
const IMAGE_MODEL_POOLS = {
  gemini: ['gemini-2.5-flash-image', 'gemini-3.1-flash-image-preview', 'gemini-3-pro-image-preview'],
  huggingface: ['black-forest-labs/FLUX.1-schnell', 'stabilityai/stable-diffusion-xl-base-1.0'],
  together: ['black-forest-labs/FLUX.1-schnell-Free']
};

async function callImageProvider(provider, apiKey, model, promptText) {
  if (provider === 'gemini') {
    const url = `${PROVIDER_ENDPOINTS.gemini.baseUrl}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: promptText }] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'] }
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error?.message || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const parts = data.candidates?.[0]?.content?.parts || [];
    const imgPart = parts.find((p) => p.inlineData?.data);
    if (!imgPart) throw new Error('โมเดลไม่ได้ส่งข้อมูลรูปภาพกลับมา');
    const mime = imgPart.inlineData.mimeType || 'image/png';
    return { buffer: Buffer.from(imgPart.inlineData.data, 'base64'), mime };
  }

  if (provider === 'huggingface') {
    const res = await fetch(`https://router.huggingface.co/hf-inference/models/${model}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs: promptText })
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      const err = new Error(errText);
      err.status = res.status;
      throw err;
    }
    const arrBuf = await res.arrayBuffer();
    return { buffer: Buffer.from(arrBuf), mime: res.headers.get('content-type') || 'image/png' };
  }

  if (provider === 'together') {
    const res = await fetch('https://api.together.xyz/v1/images/generations', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt: promptText, n: 1, response_format: 'b64_json' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error?.message || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const b64 = data.data?.[0]?.b64_json;
    if (!b64) throw new Error('Together AI ไม่ได้ส่งข้อมูล b64_json กลับมา');
    return { buffer: Buffer.from(b64, 'base64'), mime: 'image/png' };
  }

  throw new Error(`Provider ${provider} ไม่รองรับการสร้างภาพ`);
}

ipcMain.handle('agent:generateImage', async (_event, { prompt, preferredProvider = 'auto' } = {}) => {
  const entries = await readKeyVault();
  const now = Date.now();
  const candidates = entries.filter((e) => {
    if (!isKeyPoolEligible(e, now)) return false;
    if (!IMAGE_MODEL_POOLS[e.provider]) return false;
    if (preferredProvider !== 'auto' && e.provider !== preferredProvider) return false;
    return true;
  });

  if (candidates.length === 0) {
    throw new Error('ไม่มี API Key ที่รองรับการสร้างภาพ (รองรับ Gemini, Hugging Face, Together AI)');
  }

  const errors = [];
  // หาก Login ผ่าน Telment Cloud และปลดล็อก Pool แล้ว ให้ยิงผ่าน Server Proxy กลาง (ไม่ส่ง Key pool มาที่เครื่อง User) (2 ธ.ค. ผู้ใช้สั่ง)
  const cloudState = cloudClient.getPublicState();
  if (cloudState.loggedIn) {
    if (!cloudState.unlocked) {
      throw new Error('กรุณาเพิ่ม API Key AI อย่างน้อย 1 Key (หรือเปิด Local AI Worker) ก่อนใช้งาน Agent AI');
    }
    const cloudAttempt = await callCloudAiProxyWithRetry({
      messages,
      systemPrompt,
      purpose: 'AGENT_CHAT',
      cloudState,
      taskTier: effectiveTaskTier
    });
    if (cloudAttempt.ok) {
      return cloudAttempt.result;
    }
    if (candidates.length === 0 && cloudAttempt.error) {
      throw new Error(cloudAttempt.error);
    }
  }

  for (const candidate of candidates) {
    const apiKey = decryptSecret(candidate);
    for (const model of IMAGE_MODEL_POOLS[candidate.provider]) {
      try {
        const { buffer, mime } = await callImageProvider(candidate.provider, apiKey, model, String(prompt || ''));
        const ext = mime.includes('jpeg') ? '.jpg' : '.png';
        const outName = generateSafeFileName(ext);
        const outPath = path.join(GENERATED_DIR, outName);
        await fs.mkdir(GENERATED_DIR, { recursive: true });
        await fs.writeFile(outPath, buffer);
        return {
          filePath: outPath,
          dataUrl: `data:${mime};base64,${buffer.toString('base64')}`,
          provider: candidate.provider,
          model,
          keyLabel: candidate.label
        };
      } catch (err) {
        errors.push(`${candidate.label} (${candidate.provider}/${model}): ${err.message}`);
      }
    }
  }
  throw new Error(`ไม่สามารถสร้างภาพได้:\n${errors.join('\n')}`);
});

// ============================================================================
// IPC Handlers: 8) Chromium + AI Hub Auto-Updater (ทุก 10 นาทีเมื่อออนไลน์)
// ============================================================================
ipcMain.handle('hub:getDynamicModels', async () => {
  try {
    const raw = await fs.readFile(HUB_DYNAMIC_FILE, 'utf8');
    return JSON.parse(raw);
  } catch {
    return { updatedAt: null, openrouterFreeModels: PROVIDER_ENDPOINTS.openrouter.fallbackModels };
  }
});

ipcMain.handle('hub:syncNow', async () => {
  return await syncFreeModelsHub({
    hubFile: HUB_DYNAMIC_FILE,
    PROVIDER_ENDPOINTS,
    readKeyVault,
    decryptSecret,
    callProviderApi
  });
});

// เปิดหน้าต่าง Chromium ภายใน Telmenty เพื่อขอ API Key (จำ Session/Cookie และตรวจจับ Key จาก Clipboard อัตโนมัติ) (28 พ.ย. ผู้ใช้สั่ง)
ipcMain.handle('hub:openKeyPortal', async (_event, { url = '', provider = '' } = {}) => {
  const targetUrl = String(url || '').trim();
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw new Error('URL ไม่ถูกต้อง');
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname)) {
    throw new Error(`ไม่อนุญาตให้เปิดโดเมน: ${parsed.hostname}`);
  }

  const portalWin = new BrowserWindow({
    width: 1080,
    height: 760,
    title: `Telmenty Key Portal — ${provider || parsed.hostname}`,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      partition: 'persist:telmenty-hub'
    }
  });

  const initialClip = clipboard.readText().trim();
  let lastClip = initialClip;
  let detectedKey = '';
  const keyPattern = /^(?:gsk_[A-Za-z0-9_-]{20,}|sk-or-v1-[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{25,}|nvapi-[A-Za-z0-9_-]{20,}|csk-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|[A-Za-z0-9_-]{32,128})$/;

  const pollTimer = setInterval(() => {
    if (portalWin.isDestroyed()) return;
    const cur = clipboard.readText().trim();
    if (cur && cur !== lastClip) {
      lastClip = cur;
      if (keyPattern.test(cur)) {
        detectedKey = cur;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('hub:keyDetected', { provider, key: cur });
        }
      }
    }
  }, 800);

  portalWin.on('closed', () => clearInterval(pollTimer));
  await portalWin.loadURL(targetUrl);
  return { ok: true, hostname: parsed.hostname, detectedKey };
});

// บันทึกภาพหรือวิดีโอที่สร้างขึ้นไปยัง Path ที่ผู้ใช้เลือก (Native Save Dialog หรือ Workspace Path)
ipcMain.handle('media:saveToPath', async (_event, { dataUrl = '', defaultFileName = 'telmenty-media.png', targetPath = '', workspaceRoot = '', srtContent = '' } = {}) => {
  const match = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!match) throw new Error('ข้อมูลไฟล์ Media ไม่ถูกต้อง');
  const buf = Buffer.from(match[2], 'base64');

  let finalPath = '';
  if (targetPath && workspaceRoot) {
    finalPath = resolveSafeWorkspacePath(workspaceRoot, targetPath);
  } else {
    const ext = path.extname(defaultFileName).replace('.', '') || 'bin';
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'เลือกตำแหน่งบันทึกไฟล์ Media',
      defaultPath: defaultFileName,
      filters: [{ name: `${ext.toUpperCase()} File`, extensions: [ext] }, { name: 'All Files', extensions: ['*'] }]
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    finalPath = filePath;
  }

  await fs.mkdir(path.dirname(finalPath), { recursive: true });
  await fs.writeFile(finalPath, buf);
  if (srtContent && /\.(?:webm|mp4|mov|mkv)$/i.test(finalPath)) {
    const srtPath = finalPath.replace(/\.[^.]+$/, '.srt');
    await fs.writeFile(srtPath, String(srtContent), 'utf8');
  }
  return { ok: true, savedPath: finalPath };
});

// ดึงข้อมูลราคาตลาดสาธารณะแบบ Read-Only (รองรับ XAUUSD / USDJPY ผ่าน Yahoo Finance และ Crypto ผ่าน Binance) สำหรับหมวด AI Trading Analyst (30 พ.ย. ผู้ใช้สั่ง)
ipcMain.handle('trading:fetchPublicQuote', async (_event, { symbol = 'XAUUSD', interval = '15m', limit = 40 } = {}) => {
  const cleanSymbol = String(symbol || 'XAUUSD').toUpperCase().replace(/[^A-Z0-9=]/g, '');
  if (!/^[A-Z0-9=]{2,15}$/.test(cleanSymbol)) {
    throw new Error('รูปแบบ Symbol ไม่ถูกต้อง (ตัวอย่าง: XAUUSD, USDJPY)');
  }
  const yahooMap = {
    XAUUSD: 'GC=F',
    GOLD: 'GC=F',
    'GC=F': 'GC=F',
    USDJPY: 'JPY=X',
    JPYUSD: 'JPY=X',
    'JPY=X': 'JPY=X',
    AUDUSD: 'AUDUSD=X',
    'AUDUSD=X': 'AUDUSD=X',
    ETHUSD: 'ETH-USD',
    SOLUSD: 'SOL-USD'
  };
  if (yahooMap[cleanSymbol]) {
    const yahooSym = yahooMap[cleanSymbol];
    const allowedIntervals = new Set(['1m', '5m', '15m', '30m', '1h', '1d']);
    const yInterval = allowedIntervals.has(String(interval)) ? String(interval) : '15m';
    const { livePrice, candles } = await fetchYahooCandles(yahooSym, yInterval, '5d');
    const slice = candles.slice(-(Math.min(120, Math.max(10, Number(limit) || 40))));
    const prevClose = slice[0]?.open || livePrice;
    const changePct = prevClose > 0 ? Number((((livePrice - prevClose) / prevClose) * 100).toFixed(2)) : 0;
    return {
      ok: true,
      readOnly: true,
      source: 'Yahoo Finance Public Data',
      symbol: cleanSymbol,
      interval: yInterval,
      lastPrice: livePrice,
      priceChangePercent24h: changePct,
      candles: slice
    };
  }
  const allowedIntervals = new Set(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']);
  const cleanInterval = allowedIntervals.has(String(interval)) ? String(interval) : '1h';
  const cleanLimit = Math.min(120, Math.max(10, Number(limit) || 40));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const [tickerRes, klinesRes] = await Promise.all([
      fetch(`https://api.binance.com/api/v3/ticker/24hr?symbol=${encodeURIComponent(cleanSymbol)}`, { signal: controller.signal }),
      fetch(`https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(cleanSymbol)}&interval=${encodeURIComponent(cleanInterval)}&limit=${cleanLimit}`, { signal: controller.signal })
    ]);
    if (!tickerRes.ok) {
      throw new Error(`Market API error (${tickerRes.status}) สำหรับ ${cleanSymbol}`);
    }
    const ticker = await tickerRes.json();
    const rawKlines = klinesRes.ok ? await klinesRes.json() : [];
    const candles = Array.isArray(rawKlines)
      ? rawKlines.map((k) => ({
          openTime: new Date(k[0]).toISOString(),
          open: Number(k[1]),
          high: Number(k[2]),
          low: Number(k[3]),
          close: Number(k[4]),
          volume: Number(k[5])
        }))
      : [];
    return {
      ok: true,
      readOnly: true,
      source: 'Binance Public Market Data',
      symbol: cleanSymbol,
      interval: cleanInterval,
      lastPrice: Number(ticker.lastPrice),
      priceChangePercent24h: Number(ticker.priceChangePercent),
      high24h: Number(ticker.highPrice),
      low24h: Number(ticker.lowPrice),
      volume24h: Number(ticker.volume),
      candles
    };
  } finally {
    clearTimeout(timer);
  }
});

// Concurrent Multi-Broker / Multi-Account Engine Pool (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-19]
const tradingEngines = new Map();
let activeTradingProfileId = 'default';
let tradingEngine = null;
const MT5_VAULT_FILE = path.join(os.homedir(), '.telmenty', 'trading', 'mt5-vault.json');

function normalizeProfileId(profileId) {
  const raw = String(profileId || 'default').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  return raw || 'default';
}

function getProfileDataDir(profileId = activeTradingProfileId) {
  const pid = normalizeProfileId(profileId);
  if (pid === 'default') return path.join(os.homedir(), '.telmenty');
  return path.join(os.homedir(), '.telmenty', 'trading', 'profiles', pid);
}

function getMt5VaultFile(profileId = activeTradingProfileId) {
  const pid = normalizeProfileId(profileId);
  if (pid === 'default') return MT5_VAULT_FILE;
  return path.join(os.homedir(), '.telmenty', 'trading', 'profiles', pid, 'mt5-vault.json');
}

async function readMt5VaultRaw(profileId = activeTradingProfileId) {
  try {
    const raw = await fs.readFile(getMt5VaultFile(profileId), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * เลือก MT5 ต้นฉบับสำหรับติดตั้งลงโฟลเดอร์ของหน้าเทรด — ต้องเป็นของโบรกเกอร์ของหน้านั้น (16 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
async function readProfileRecord(profileId) {
  const store = await readTradingProfilesStore().catch(() => ({ profiles: [] }));
  return (store.profiles || []).find((p) => normalizeProfileId(p?.id) === profileId) || null;
}

async function resolveMt5SourceForProfile(profileId) {
  return mt5Profile.resolveBrokerSource({
    profile: await readProfileRecord(profileId),
    catalog: BROKER_MT5_CATALOG,
    findBroker: findBrokerMt5TerminalPath,
    listInstalled: mt5Profile.listInstalledTerminals,
    findAny: findMt5TerminalPath
  });
}

/**
 * ติดตั้ง MT5 ประจำหน้าเทรดใต้ ~/.telmenty/trading/profiles/<profileId>/mt5/ (RULE-19) (16 ธ.ค. 2026 ผู้ใช้สั่ง)
 * รวมคำขอที่เข้ามาพร้อมกันของหน้าเดียวกันเป็นงานเดียว เพื่อไม่ให้ copy ไฟล์ชนกัน
 */
const mt5ProvisionInFlight = new Map();
function provisionMt5ForProfile(pid) {
  if (!mt5ProvisionInFlight.has(pid)) {
    const job = (async () => {
      const res = await mt5Profile.provisionProfileMt5({
        home: os.homedir(),
        profileId: pid,
        sourceExe: await resolveMt5SourceForProfile(pid)
      });
      if (res.code !== 'NO_SOURCE') return res;
      const label = (await readProfileRecord(pid))?.brokerLabel || 'โบรกเกอร์นี้';
      return { ...res, error: `ยังไม่พบ MT5 ของ ${label} ในเครื่อง — ติดตั้งให้เสร็จก่อน หรือกดปุ่มโฟลเดอร์เลือก terminal64.exe ของโบรกเกอร์` };
    })().finally(() => mt5ProvisionInFlight.delete(pid));
    mt5ProvisionInFlight.set(pid, job);
  }
  return mt5ProvisionInFlight.get(pid);
}

/**
 * คืน Path MT5 ของหน้าเทรด ถ้ายังไม่มีไฟล์จะลองติดตั้งจาก MT5 ของโบรกเกอร์นั้นทุกครั้งที่ถูกเรียก
 * (ผู้ใช้กด Install ช้ากว่าที่แอปรอ ก็ยังได้ MT5 ถูกตัวในรอบถัดไป) — ส่ง brokerId มาเมื่อต้องการให้เปิดตัวติดตั้งด้วย
 */
async function ensureIsolatedProfileMt5Path(profileId, brokerId = '') {
  const pid = normalizeProfileId(profileId);
  if (pid === 'default') return findMt5TerminalPath();
  const own = mt5Profile.getOwnTerminalPath(os.homedir(), pid);
  if (fsSync.existsSync(own)) return own;
  const key = String(brokerId || '').trim().toLowerCase();
  if (key !== 'global' && BROKER_MT5_CATALOG[key] && !findBrokerMt5TerminalPath(key)) {
    await downloadAndInstallBrokerMt5(key).catch(() => null);
  }
  const res = await provisionMt5ForProfile(pid);
  // NO_SOURCE เกิดได้ทุก Heartbeat ระหว่างรอผู้ใช้ติดตั้ง จึงไม่เขียนลง Error Log
  if (!res.ok && res.code !== 'NO_SOURCE') logAppError('trading:provisionMt5', new Error(res.error), { profileId: pid, code: res.code });
  return own;
}

/** หน้าเทรดเสริมที่ได้ MT5 ของโบรกเกอร์อื่น: ซ่อมก่อนคืน Path ให้ Engine (16 ธ.ค. 2026 ผู้ใช้สั่ง) */
const ensureProfileMt5Brand = createBrandGuard({
  home: os.homedir(),
  resolveExpectedSource: async (pid, server) => {
    const profile = await readProfileRecord(pid);
    if (!profile) return ''; // หน้าถูกลบแล้ว ไม่แตะไฟล์
    if (mt5Profile.brokerKeyOf(profile, BROKER_MT5_CATALOG) !== 'global') return resolveMt5SourceForProfile(pid);
    // หน้า Global MT5 ไม่ได้ระบุโบรกเกอร์ไว้ ใช้ Server ของบัญชีเป็นตัวบอก
    return mt5Profile.findSourceForServer(server, BROKER_MT5_CATALOG, findBrokerMt5TerminalPath);
  },
  stopDaemon: (pid) => stopMt5Daemon('MT5_RECONFIG', { profileId: pid }),
  logError: (err, meta) => logAppError('trading:mt5Brand', err, meta)
});

async function getDecryptedMt5Auth(profileId = activeTradingProfileId) {
  const pid = normalizeProfileId(profileId);
  const vault = await readMt5VaultRaw(pid);
  let password = '';
  let passwordDecryptFailed = false;
  if (vault.encryptedPassword) {
    if (safeStorage.isEncryptionAvailable()) {
      try {
        password = safeStorage.decryptString(Buffer.from(vault.encryptedPassword, 'base64'));
      } catch {
        // กรณีย้ายโฟลเดอร์ .telmenty ข้ามเครื่อง Windows DPAPI จะถอดรหัสไม่ได้ ต้องให้ผู้ใช้กรอกรหัส MT5 ใหม่ (3 ธ.ค. แก้ Bug ข้ามเครื่อง)
        password = '';
        passwordDecryptFailed = true;
      }
    } else {
      passwordDecryptFailed = true;
    }
  } else if (vault.plainPassword) {
    password = vault.plainPassword;
  }
  const resolvedPath = pid === 'default'
    ? (vault.path || findMt5TerminalPath())
    : await ensureIsolatedProfileMt5Path(pid); // หน้าเสริมใช้ MT5 ในโฟลเดอร์ตัวเองเสมอ ไม่เชื่อ Path อื่นใน vault
  const brand = pid === 'default' ? { ok: true } : await ensureProfileMt5Brand(pid, vault.server || '');
  return {
    profileId: pid,
    path: resolvedPath,
    ...(brand.ok ? {} : { brokerError: brand.error }),
    login: vault.login || '',
    password,
    passwordDecryptFailed,
    server: vault.server || '',
    autoLaunch: vault.autoLaunch !== false,
    // สิทธิ์บัญชีเงินจริงและ Lot สูงสุดของ User Hub: mt5Bridge.py ตรวจทุกคำสั่ง (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
    ...(pid.startsWith('hub_') ? { hubAllowReal: vault.hubAllowReal === true, hubMaxLot: Number(vault.hubMaxLot) || 0.01 } : {})
  };
}

async function askTradingAiAnalyst(analysis, accountInfo = {}) {
  // ส่งเฉพาะข้อมูลตลาดให้ AI ห้ามใส่ Balance หรือจำนวนไม้ เพราะคำตอบถูกแชร์ให้ผู้ใช้คนอื่นผ่าน Cache กลาง (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-5, RULE-17]
  const cloudState = cloudClient.getPublicState();
  const entries = await readKeyVault().catch(() => []);
  const now = Date.now();
  const candidates = entries.filter((e) => isKeyPoolEligible(e, now));
  let record = null;
  let apiKey = '';
  if (!cloudState.loggedIn) {
    if (candidates.length === 0) return { ok: false, error: 'NO_ACTIVE_AI_KEY' };
    record = candidates[0];
    apiKey = decryptSecret(record);
    if (!apiKey) return { ok: false, error: 'KEY_DECRYPT_FAILED' };
  }

  const sc = analysis.sessionContext || {};
  const prompt = [
    `สมมติคุณเป็นเทรดเดอร์มืออาชีพที่นั่งเฝ้าหน้าจอ ${analysis.name} (${analysis.marketId}) อยู่ตอนนี้ ลองถามตัวเองและวิเคราะห์แบบคนเทรดจริงๆ:`,
    `1. ตอนนี้ราคาอยู่ที่ ${analysis.price} (อยู่โซน ${analysis.zoneStatus} | แนวรับ ${analysis.supportLevel} / แนวต้าน ${analysis.resistanceLevel}) — ราคานี้คุ้มเสี่ยงไหม?`,
    `2. ตอนนี้เป็นโซนเวลาตลาดไหน: ${sc.sessionName || '-'} (${sc.marketRegion || '-'}, เวลาไทย ${sc.ictHour || '-'}) — ${sc.sessionTrait || ''}`,
    `3. เมื่อวานช่วงเวลาเดียวกันนี้ตลาดวิ่งยังไง: ${sc.yesterdaySummary || '-'} — วันนี้มีโอกาสซ้ำรอยหรือกลับทางหลอกกิน Stop?`,
    `4. ข่าววันนี้มีอะไรบ้าง: ${(analysis.headlines || []).join(' | ') || 'ยังไม่มีข่าวใหญ่'} — ข่าวนี้ทำให้คนส่วนใหญ่ในตลาดกำลังกลัว (Panic) หรือโลภ (FOMO)?`,
    `5. Technical ตอนนี้: RSI14=${analysis.rsi14}, ATR=${analysis.atr14}, Regime=${analysis.regime}, QuantSignal=${analysis.signal} | จิตวิทยาเบื้องต้น: ${sc.psychologyNote || '-'}`,
    `6. ผลจำลองกราฟ M5 วันนี้ตั้งแต่เปิดตลาด (${accountInfo?.todaySim?.todayBars || 0} แท่ง): ${JSON.stringify(accountInfo?.todaySim?.plans || {})} | Quant แนะนำ: ${accountInfo?.todaySim?.recommendedPlan || 'PLAN_A_FRACTALS'}`,
    `7. ระยะขั้นต่ำ Broker (minStopDist): ${Number(analysis?.brokerCap?.minStopDist || 0)} — ต้องกำหนด stopLoss และ takeProfit ให้ห่างจากราคาปัจจุบัน (${analysis.price}) เกินระยะนี้และอยู่ถูกฝั่งเสมอ`,
    '',
    'ช่วยวิเคราะห์กราฟและระบุทิศทาง (BUY/SELL/HOLD), ความมั่นใจ (0-100), พร้อมราคา stopLoss และ takeProfit ที่เหมาะสมที่สุด และตอบ JSON:',
    '{"selectedPlan":"SCALP_SUPERTREND_ADX|PLAN_C_RANGE_REVERSAL|PLAN_A_FRACTALS|SCALP_SESSION_SWEEP|SCALP_BB_SQUEEZE_BOUNCE|STAND_BY","aiSignal":"BUY|SELL|HOLD","aiConfidence":0,"stopLoss":0,"takeProfit":0,"allowAdditionalOrder":true,"newsImpact":"สรุปอารมณ์ข่าววันนี้แบบคนเทรด","sessionSummary":"เทียบโซนเวลานี้กับเมื่อวานแบบคนเล่าให้เพื่อนฟัง","psychologyNote":"ตอนนี้รายย่อยกับเจ้ามือกำลังคิดอะไรอยู่","reasonTh":"เหตุผลตัดสินใจสั้นๆ 1 ประโยค"}'
  ].join('\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14_000);
  const analystSystemPrompt = 'คุณเป็นเทรดเดอร์ Full-Time สาย Scalping ที่คิดเป็นเหตุเป็นผล อ่านจิตวิทยาตลาดเก่ง พูดจาเป็นธรรมชาติเหมือนคนคุยกับเพื่อน และตอบกลับเป็น JSON เท่านั้น';
  try {
    let rawText = '';
    let modelUsedLabel = '';
    if (cloudState.loggedIn) {
      const proxyRes = await cloudClient.callAiProxy({
        messages: [{ role: 'user', content: prompt }],
        systemPrompt: analystSystemPrompt,
        purpose: 'TRADING_ANALYST',
        marketId: String(analysis.marketId || ''),
        cacheKey: `TRADING_ANALYST::${String(analysis.marketId || '')}`,
        cacheTtlMs: 15_000
      }).catch(() => null);
      if (proxyRes?.ok) {
        rawText = String(proxyRes.content || '');
        emitCloudTelemetry('TRADING_ANALYST', proxyRes.telemetry || null);
        modelUsedLabel = cloudState.isPrivileged && proxyRes.telemetry
          ? `${proxyRes.telemetry.providerId}:${proxyRes.telemetry.modelId} (${proxyRes.telemetry.keyMask})`
          : 'AI Pool (Protected)';
      }
    }
    // Fallback ไปยัง Local Key Vault หลาย Key ตามลำดับหาก Cloud Proxy ไม่ตอบสนองหรือไม่ได้ Login เพื่อความต่อเนื่องของ AI Agent (3 ธ.ค. อัปเกรด Logic)
    if (!rawText && candidates.length > 0) {
      for (const cand of candidates.slice(0, 3)) {
        const candKey = decryptSecret(cand);
        if (!candKey) continue;
        try {
          const raw = await callProviderApi(
            cand,
            candKey,
            [{ role: 'user', content: prompt }],
            analystSystemPrompt,
            null,
            controller.signal
          );
          const candidateText = String(raw?.text || raw || '').trim();
          if (candidateText) {
            rawText = candidateText;
            modelUsedLabel = `${cand.provider}:${cand.model || 'auto'}`;
            break;
          }
        } catch {
          // ลอง Key ถัดไปทันที
        }
      }
    }
    if (!rawText) return { ok: false, error: 'AI_ANALYST_UNAVAILABLE' };
    const text = rawText.trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return { ok: false, error: 'AI_INVALID_JSON' };
    const parsed = JSON.parse(match[0]);
    const validPlans = [
      'SCALP_SUPERTREND_ADX',
      'PLAN_C_RANGE_REVERSAL',
      'PLAN_A_FRACTALS',
      'SCALP_SESSION_SWEEP',
      'SCALP_BB_SQUEEZE_BOUNCE',
      'STAND_BY'
    ];
    const selectedPlan = validPlans.includes(String(parsed.selectedPlan || '').toUpperCase())
      ? String(parsed.selectedPlan).toUpperCase()
      : (accountInfo?.todaySim?.recommendedPlan || 'PLAN_A_FRACTALS');
    return {
      ok: true,
      modelUsed: modelUsedLabel,
      selectedPlan,
      aiSignal: ['BUY', 'SELL', 'HOLD'].includes(String(parsed.aiSignal).toUpperCase()) ? String(parsed.aiSignal).toUpperCase() : 'HOLD',
      aiConfidence: Number(parsed.aiConfidence || 50),
      stopLoss: Number(parsed.stopLoss || 0),
      takeProfit: Number(parsed.takeProfit || 0),
      allowAdditionalOrder: parsed.allowAdditionalOrder !== false,
      newsImpact: String(parsed.newsImpact || ''),
      sessionSummary: String(parsed.sessionSummary || ''),
      psychologyNote: String(parsed.psychologyNote || ''),
      reasonTh: String(parsed.reasonTh || '')
    };
  } finally {
    clearTimeout(timer);
  }
}

async function askAiTrailingSl({ pos, analysis }) {
  // ให้ AI ช่วยวิเคราะห์จุดย้าย SL กันทุน/ล็อกกำไรเมื่อออเดอร์มีกำไรระยะหนึ่งแต่ยังไม่ถึง TP (1 ธ.ค. ผู้ใช้สั่ง)
  const cloudState = cloudClient.getPublicState();
  const entries = await readKeyVault().catch(() => []);
  const now = Date.now();
  const candidates = entries.filter((e) => isKeyPoolEligible(e, now));
  let record = null;
  let apiKey = '';
  if (!cloudState.loggedIn) {
    if (candidates.length === 0) return { ok: false };
    record = candidates[0];
    apiKey = decryptSecret(record);
    if (!apiKey) return { ok: false };
  }

  const pipSize = analysis.marketId === 'XAUUSD' ? 0.1 : (analysis.marketId === 'USDJPY' ? 0.01 : (analysis.marketId === 'BTCUSD' ? 1.0 : (analysis.marketId === 'ETHUSD' ? 0.1 : (analysis.marketId === 'SOLUSD' ? 0.001 : 0.0001))));
  const spreadVal = Number(analysis.brokerCap?.spread || 0);
  const prompt = [
    `คู่เงิน ${analysis.marketId} (pipSize=${pipSize}, ATR14=${analysis.atr14}, Spread=${spreadVal})`,
    `ออเดอร์ (${pos.side}) เข้าที่ ${pos.entryPrice} | SL ปัจจุบัน ${pos.stopLoss} | ราคาตลาด ${analysis.price}`,
    `แนวรับ: ${analysis.supportLevel} | แนวต้าน: ${analysis.resistanceLevel} | จิตวิทยา: ${analysis.sessionContext?.psychologyNote || '-'}`,
    `คำนวณ Trailing Stop SL เฉพาะคู่เงิน ${analysis.marketId} เพื่อไต่ล็อกกำไรไปเรื่อยๆ โดยไม่โดนไส้เทียนสั้นเกี่ยว และระบุ trailGap (ระยะห่างจากราคาปัจจุบันที่เหมาะกับคู่นี้):`,
    '{"suggestedSl":0,"trailGap":0,"reasonTh":"เหตุผลสั้นๆ 1 ประโยค"}'
  ].join('\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    let rawText = '';
    if (cloudState.loggedIn) {
      const proxyRes = await cloudClient.callAiProxy({
        messages: [{ role: 'user', content: prompt }],
        systemPrompt: 'คุณเป็นเทรดเดอร์ที่เชี่ยวชาญการคำนวณ Trailing Stop SL เฉพาะคู่เงินแต่ละตัว (Gold, JPY, EUR, GBP, BTC) ตอบเป็น JSON เท่านั้น',
        purpose: 'TRADING_SL'
      });
      if (!proxyRes?.ok) return { ok: false };
      rawText = String(proxyRes.content || '');
      emitCloudTelemetry('TRADING_SL', proxyRes.telemetry || null);
    } else {
      const raw = await callProviderApi(
        record,
        apiKey,
        [{ role: 'user', content: prompt }],
        'คุณเป็นเทรดเดอร์ที่เชี่ยวชาญการคำนวณ Trailing Stop SL เฉพาะคู่เงินแต่ละตัว (Gold, JPY, EUR, GBP, BTC) ตอบเป็น JSON เท่านั้น',
        null,
        controller.signal
      );
      rawText = String(raw?.text || raw || '');
    }
    const text = rawText.trim();
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return { ok: false };
    const parsed = JSON.parse(match[0]);
    return {
      ok: true,
      suggestedSl: Number(parsed.suggestedSl || 0),
      trailGap: Number(parsed.trailGap || 0),
      reasonTh: String(parsed.reasonTh || '')
    };
  } finally {
    clearTimeout(timer);
  }
}

let chartVisionWin = null;

function ensureChartVisionWindow() {
  if (chartVisionWin && !chartVisionWin.isDestroyed()) return chartVisionWin;
  chartVisionWin = new BrowserWindow({
    width: 1120,
    height: 680,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });
  return chartVisionWin;
}

/**
 * แปลงข้อมูลแท่งเทียนเป็น SVG Data URL สำรองในเครื่อง กรณี VPS ออฟไลน์หรือ TradingView โหลดไม่ทัน (5 ธ.ค. 2026)
 */
function buildLocalChartSvgDataUrl(marketId, candles = []) {
  const slice = (Array.isArray(candles) ? candles : []).slice(-45);
  if (slice.length < 5) return null;
  const highs = slice.map((c) => Number(c.high || c.close || 0));
  const lows = slice.map((c) => Number(c.low || c.close || 0));
  const maxP = Math.max(...highs);
  const minP = Math.min(...lows);
  const span = Math.max(1e-8, maxP - minP);
  const w = 800;
  const h = 420;
  const pad = 28;
  const step = (w - pad * 2) / slice.length;
  const yOf = (p) => Number((h - pad - ((p - minP) / span) * (h - pad * 2)).toFixed(1));
  const bars = slice.map((c, idx) => {
    const x = Number((pad + idx * step + step * 0.5).toFixed(1));
    const yH = yOf(Number(c.high));
    const yL = yOf(Number(c.low));
    const yO = yOf(Number(c.open));
    const yC = yOf(Number(c.close));
    const bull = Number(c.close) >= Number(c.open);
    const color = bull ? '#22c55e' : '#ef4444';
    const top = Math.min(yO, yC);
    const bodyH = Math.max(2, Math.abs(yC - yO));
    return `<line x1="${x}" y1="${yH}" x2="${x}" y2="${yL}" stroke="${color}" stroke-width="1.5"/><rect x="${(x - step * 0.3).toFixed(1)}" y="${top}" width="${Math.max(3, step * 0.6).toFixed(1)}" height="${bodyH}" fill="${color}"/>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#0b1220"/><text x="20" y="22" fill="#e2e8f0" font-family="sans-serif" font-size="14">${marketId} M5 (${slice.length} bars)</text>${bars}</svg>`;
  return {
    mimeType: 'image/svg+xml',
    base64: Buffer.from(svg, 'utf8').toString('base64'),
    source: 'LOCAL_CANVAS_FALLBACK'
  };
}

/**
 * ใช้ Hidden Chromium (Sandboxed BrowserWindow) เปิดหน้า TradingView และจับภาพกราฟจริง (5 ธ.ค. 2026)
 */
async function captureTradingChartWithChromium(marketId, candles = []) {
  const tvSymbols = {
    XAUUSD: 'OANDA:XAUUSD',
    USDJPY: 'OANDA:USDJPY',
    EURUSD: 'OANDA:EURUSD',
    GBPUSD: 'OANDA:GBPUSD',
    BTCUSD: 'BITSTAMP:BTCUSD',
    ETHUSD: 'BITSTAMP:ETHUSD',
    SOLUSD: 'COINBASE:SOLUSD',
    AUDUSD: 'OANDA:AUDUSD'
  };
  const tvSym = tvSymbols[String(marketId || '').toUpperCase()] || 'OANDA:XAUUSD';
  const targetUrl = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(tvSym)}&interval=5`;
  try {
    const win = ensureChartVisionWindow();
    await Promise.race([
      win.loadURL(targetUrl),
      new Promise((_, reject) => setTimeout(() => reject(new Error('TV_LOAD_TIMEOUT')), 7500))
    ]);
    await new Promise((r) => setTimeout(r, 1400));
    const img = await win.webContents.capturePage();
    const jpegBuf = img.toJPEG(78);
    if (jpegBuf && jpegBuf.length > 4096) {
      return {
        mimeType: 'image/jpeg',
        base64: jpegBuf.toString('base64'),
        source: 'CHROMIUM_TRADINGVIEW'
      };
    }
  } catch {
    // Fallback to local chart snapshot if TradingView blocked or timed out on VPS
  }
  return buildLocalChartSvgDataUrl(marketId, candles);
}

/**
 * ส่งภาพกราฟที่จับได้จาก Chromium ให้ Vision AI วิเคราะห์โครงสร้างตลาดและจุดหลอก (5 ธ.ค. 2026)
 */
async function askAiChartVision({ marketId, analysis, candles = [] }) {
  const shot = await captureTradingChartWithChromium(marketId, candles);
  if (!shot?.base64) return { ok: false, error: 'CHART_CAPTURE_FAILED' };

  const cloudState = cloudClient.getPublicState();
  const entries = await readKeyVault().catch(() => []);
  const now = Date.now();
  const visionCandidates = entries.filter((e) => isKeyPoolEligible(e, now) && VISION_PROVIDERS.has(String(e.provider || '').toLowerCase()));
  if (!cloudState.loggedIn && visionCandidates.length === 0) {
    return { ok: false, error: 'NO_VISION_PROVIDER' };
  }

  const prompt = [
    `วิเคราะห์ภาพกราฟ ${marketId} (M5) ปัจจุบัน ราคา=${analysis?.price || '-'}, ATR14=${analysis?.atr14 || '-'}, RSI14=${analysis?.rsi14 || '-'}, แนวรับ=${analysis?.supportLevel || '-'}, แนวต้าน=${analysis?.resistanceLevel || '-'}`,
    `ระยะขั้นต่ำ Broker (minStopDist): ${Number(analysis?.brokerCap?.minStopDist || 0)}`,
    'มองภาพกราฟแบบเทรดเดอร์มืออาชีพ ดู Structure, Liquidity Sweep, ไส้เทียนกลับตัว พร้อมกำหนดราคา stopLoss และ takeProfit ตามโครงสร้างกราฟ และตอบ JSON เท่านั้น:',
    '{"visionBias":"BUY|SELL|NEUTRAL","confidence":0,"stopLoss":0,"takeProfit":0,"pattern":"ชื่อทรงกราฟสั้นๆ","liquiditySweep":false,"reasonTh":"คำอธิบายภาพกราฟสั้นๆ 1 ประโยค"}'
  ].join('\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14_000);
  try {
    let rawText = '';
    const messages = [{
      role: 'user',
      content: prompt,
      images: shot.mimeType === 'image/jpeg' ? [{ mimeType: shot.mimeType, base64: shot.base64 }] : []
    }];
    if (cloudState.loggedIn) {
      const proxyRes = await cloudClient.callAiProxy({
        messages,
        systemPrompt: 'คุณคือ AI Chart Vision Trader ที่อ่านกราฟแท่งเทียนเหมือนสายตามนุษย์ ตอบเป็น JSON เท่านั้น',
        purpose: 'TRADING_VISION',
        marketId,
        cacheKey: `TRADING_VISION::${marketId}`,
        cacheTtlMs: 20_000
      });
      if (proxyRes?.ok) rawText = String(proxyRes.content || '');
    }
    if (!rawText && visionCandidates.length > 0) {
      for (const cand of visionCandidates) {
        const candKey = decryptSecret(cand);
        if (!candKey) continue;
        try {
          const raw = await callProviderApi(
            cand,
            candKey,
            messages,
            'คุณคือ AI Chart Vision Trader ที่อ่านกราฟแท่งเทียนเหมือนสายตามนุษย์ ตอบเป็น JSON เท่านั้น',
            null,
            controller.signal
          );
          const candidateText = String(raw?.text || raw || '').trim();
          if (candidateText) {
            rawText = candidateText;
            break;
          }
        } catch {
          // try next vision key
        }
      }
    }
    if (!rawText) return { ok: false, error: 'VISION_AI_UNAVAILABLE', source: shot.source };
    const match = rawText.trim().match(/\{[\s\S]*\}/);
    if (!match) return { ok: false, error: 'VISION_INVALID_JSON', source: shot.source };
    const parsed = JSON.parse(match[0]);
    const bias = ['BUY', 'SELL', 'NEUTRAL'].includes(String(parsed.visionBias || '').toUpperCase())
      ? String(parsed.visionBias).toUpperCase()
      : 'NEUTRAL';
    return {
      ok: true,
      visionBias: bias,
      confidence: Math.max(0, Math.min(100, Number(parsed.confidence || 50))),
      stopLoss: Number(parsed.stopLoss || 0),
      takeProfit: Number(parsed.takeProfit || 0),
      pattern: String(parsed.pattern || 'Price Action'),
      liquiditySweep: Boolean(parsed.liquiditySweep),
      reasonTh: String(parsed.reasonTh || ''),
      source: shot.source,
      capturedAt: new Date().toISOString()
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * ถามแผนราคา Buy/Sell จาก AI (สวิตช์ AI Vision สั่งเข้าไม้) แนบภาพกราฟที่วาดจากแท่งของโบรกเกอร์เอง
 * ไม่ใช้ภาพจาก TradingView เพราะราคาคนละแหล่งกับที่ส่งคำสั่ง (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
 */
async function askAiPlan({ marketId, price, atr, bars = [] }) {
  const cloudState = cloudClient.getPublicState();
  const entries = await readKeyVault().catch(() => []);
  const keys = entries.filter((e) => isKeyPoolEligible(e, Date.now()) && VISION_PROVIDERS.has(String(e.provider || '').toLowerCase()));
  if (!cloudState.loggedIn && keys.length === 0) return { ok: false, error: 'ไม่มี AI ให้เรียก (ต้องล็อกอิน Cloud หรือใส่ API Key)' };
  const images = [];
  const svg = buildLocalChartSvgDataUrl(marketId, bars);
  if (svg) {
    try {
      const win = ensureChartVisionWindow();
      await win.loadURL(`data:${svg.mimeType};base64,${svg.base64}`);
      const jpeg = (await win.webContents.capturePage()).toJPEG(78);
      if (jpeg && jpeg.length > 4096) images.push({ mimeType: 'image/jpeg', base64: jpeg.toString('base64') });
    } catch (err) {
      logAppError('trading:aiPlanChart', err, { marketId });
    }
  }
  const messages = [{ role: 'user', content: buildAiPlanPrompt({ marketId, price, atr, bars }), images }];
  const system = 'คุณคือ AI Chart Vision Trader ตอบเป็น JSON เท่านั้น';
  if (cloudState.loggedIn) {
    const res = await cloudClient.callAiProxy({ messages, systemPrompt: system, purpose: 'TRADING_VISION', marketId, cacheKey: `TRADING_PLAN::${marketId}`, cacheTtlMs: 20_000 });
    if (res?.ok && res.content) return { ok: true, text: String(res.content) };
  }
  for (const cand of keys) {
    const key = decryptSecret(cand);
    if (!key) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const raw = await callProviderApi(cand, key, messages, system, null, controller.signal);
      const text = String(raw?.text || raw || '').trim();
      if (text) return { ok: true, text };
    } catch {
      // ลองคีย์ถัดไป
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, error: 'AI ไม่ตอบ' };
}

function ensureTradingEngine(profileId = activeTradingProfileId) {
  const pid = normalizeProfileId(profileId);
  let eng = tradingEngines.get(pid);
  if (!eng) {
    setMt5BridgeLogger((code, msg, meta) => {
      logAppError('trading:mt5Daemon', new Error(msg), { code, ...meta });
    });
    eng = new AutoTradingEngine({
      dataDir: getProfileDataDir(pid),
      getMt5Auth: () => getDecryptedMt5Auth(pid),
      // ใช้สัญญาณจาก Admin บนเว็บอยู่: บอทในโปรแกรมพักชั่วคราว (20 ธ.ค. 2026 ผู้ใช้สั่ง)
      isTradingPausedFn: () => ensureHubTrader().desktopPaused(),
      askAiAnalyst: askTradingAiAnalyst,
      askAiTrailingSl,
      askAiChartVision,
      askAiPlan,
      isAuthorizedFn: () => cloudClient.getPublicState().tradingUnlocked,
      onAuthPaused: async () => {
        if (!cloudClient.getPublicState().hasToken) return;
        const res = await cloudClient.refreshSessionHeartbeat().catch(() => null);
        if (res?.ok) syncEngineWithCloudAuth();
      },
      fetchCloudBrain: () => cloudClient.fetchBrain(),
      fetchMarketIntel: () => cloudClient.fetchMarketIntel(),
      pushCloudBrainOutcome: (outcome) => cloudClient.recordBrainOutcome(outcome),
      getCloudOwnerId: () => String(cloudClient.getPublicState().user?.id || ''),
      pushCloudTradeOrder: (order) => cloudClient.recordTradeOrder({ ...order, appVersion: app.getVersion() }),
      fetchCloudTradeOrders: (opts) => cloudClient.listTradeOrders(opts),
      seedCloudBrain: (buckets) => cloudClient.seedBrain(buckets),
      onStateUpdate: (st) => {
        try {
          if (pid === activeTradingProfileId && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('trading:stateUpdated', { ...st, profileId: pid });
          }
        } catch {
          // ignore
        }
      },
      logError: logAppError
    });
    tradingEngines.set(pid, eng);
  }
  if (pid === activeTradingProfileId) {
    tradingEngine = eng;
  }
  return eng;
}

// ============================================================================
// Hub Trader (v2.243.0, 17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-4, RULE-17, RULE-19]
// เครื่อง Admin เป็น Server ให้ User เทรดผ่านเว็บ — Business Logic อยู่ใน electron/hubTrader.cjs
// ============================================================================
let hubTraderService = null;
function ensureHubTrader() {
  if (hubTraderService) return hubTraderService;
  hubTraderService = createHubTrader({
    home: os.homedir(),
    os,
    safeStorage,
    appVersion: app.getVersion(),
    getPeerLoad: () => (eaTraderService ? eaTraderService.getLoad() : { userCount: 0, startingCount: 0 }),
    fetchSync: (body) => cloudClient.syncHubTrader(body),
    // ส่งผลเรียนรู้สมอง (Live + SHADOW:*) จากบัญชี Admin ต้นทางบน Hub ขึ้นตาราง agent_brain_buckets (28 ธ.ค. 2026 รอบที่ 3) [RULE-17, RULE-25]
    pushCloudBrainOutcome: (outcome) => cloudClient.recordBrainOutcome(outcome),
    syncDailyPnl: (payload) => cloudClient.syncMt5DailyPnl(payload),
    getDailyPnl: (auth) => mt5Bridge.getMt5DailyPnl(90, auth),
    isAdmin: () => {
      const st = cloudClient.getPublicState();
      return Boolean(st.loggedIn && st.isPrivileged);
    },
    getDeviceId: async () => (await cloudClient.getDeviceIdentity()).deviceId,
    listBrokers: () => Object.values(BROKER_MT5_CATALOG)
      .filter((b) => b.id !== 'global' && findBrokerMt5TerminalPath(b.id))
      .map((b) => b.label),
    provisionMt5: (pid, brokerLabel) => {
      // ต้องเป็น MT5 ของโบรกเกอร์ที่ User เลือกจากรายการเท่านั้น ไม่เดาและไม่ดาวน์โหลดให้
      const entry = Object.values(BROKER_MT5_CATALOG).find((b) => b.id !== 'global' && b.label === brokerLabel);
      return mt5Profile.provisionProfileMt5({
        home: os.homedir(),
        profileId: pid,
        sourceExe: entry ? findBrokerMt5TerminalPath(entry.id) : ''
      });
    },
    createEngine: (pid) => new AutoTradingEngine({
      dataDir: getProfileDataDir(pid),
      onOrderIntent: (order) => hubTraderService.masterIntent(order, pid),
      minScanIntervalMs: 3000,
      getMt5Auth: () => getDecryptedMt5Auth(pid),
      askAiAnalyst: askTradingAiAnalyst,
      askAiTrailingSl,
      askAiChartVision,
      askAiPlan,
      isAuthorizedFn: () => hubTraderService.isEnabled() && cloudClient.getPublicState().tradingUnlocked,
      // อ่าน Brain ส่วนกลางได้ แต่ไม่ส่งผลเทรดของ User ขึ้นไปปนกับประวัติของ Admin
      fetchCloudBrain: () => cloudClient.fetchBrain(),
      fetchMarketIntel: () => cloudClient.fetchMarketIntel(),
      logError: logAppError
    }),
    getMt5Auth: (pid) => getDecryptedMt5Auth(pid),
    // เลขบัญชี MT5 ที่โปรแกรมฝั่ง Admin ใช้อยู่ บอท Hub ต้องไม่แตะ (20 ธ.ค. 2026 ผู้ใช้สั่ง)
    adminLogins: async () => {
      // บอทในโปรแกรมพักอยู่ บัญชี Admin บนเว็บใช้ MT5 เลขเดียวกันได้
      if (hubTraderService?.desktopPaused()) return [];
      const logins = [];
      for (const [pid, eng] of tradingEngines) {
        const auth = await getDecryptedMt5Auth(pid);
        let login = auth.login;
        // ไม่ได้บันทึกเลขบัญชีไว้ (ใช้ MT5 ที่ล็อกอินค้าง): อ่านจาก MT5 เฉพาะตอนบอททำงาน
        if (!login && eng.getState().isRunning) login = (await mt5BridgeApi.getMt5OrderManagerSnapshot(auth))?.login;
        if (login) logins.push(String(login));
      }
      return logins;
    },
    bridge: {
      snapshot: (auth) => mt5BridgeApi.getMt5OrderManagerSnapshot(auth),
      // ดึงประวัติไม้ที่ปิดแล้วจาก MT5 ส่งขึ้นตาราง agent_ea_trade_history (29 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17][RULE-25]
      historyPositions: (fromTs, toTs, auth) => mt5BridgeApi.getMt5HistoryPositions(fromTs, toTs, auth),
      close: (ticket, auth) => mt5BridgeApi.closeMt5Position(ticket, auth),
      cancel: (ticket, auth) => mt5BridgeApi.cancelMt5PendingOrder(ticket, auth),
      setSl: (ticket, price, auth) => mt5BridgeApi.modifyMt5PositionStrict(ticket, price, auth),
      open: (symbol, side, lot, sl, tp, auth) => mt5BridgeApi.sendMt5Order({ symbol, side, lot, sl, tp, ...auth }),
      modify: (ticket, sl, tp, auth) => mt5BridgeApi.modifyMt5Position(ticket, sl, tp, auth),
      closedInfo: (ticket, auth) => mt5BridgeApi.getMt5ClosedDealInfo(ticket, auth)
    },
    stopDaemon: (pid) => stopMt5Daemon('PROFILE_DELETED', { profileId: pid }),
    killProfileMt5: async (pid) => {
      const pids = await listTerminalPids(mt5Profile.getOwnTerminalPath(os.homedir(), pid));
      for (const p of pids) {
        try { process.kill(p); } catch { /* ปิดไปแล้ว */ }
      }
      if (pids.length) await new Promise((r) => setTimeout(r, 800));
    },
    logError: logAppError,
    onChanged: () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('hubTrader:changed');
    }
  });
  return hubTraderService;
}

// Auto your trade: Server รัน EA ของ User แยกจาก Hub Trader (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-4, RULE-17]
let eaTraderService = null;
function ensureEaTrader() {
  if (eaTraderService) return eaTraderService;
  const installed = () => Object.values(BROKER_MT5_CATALOG).filter((b) => b.id !== 'global' && findBrokerMt5TerminalPath(b.id));
  eaTraderService = createEaTrader({
    home: os.homedir(),
    os,
    safeStorage,
    appVersion: app.getVersion(),
    getPeerLoad: () => (hubTraderService ? hubTraderService.getLoad() : { userCount: 0, startingCount: 0 }),
    fetchSync: (body) => cloudClient.syncEaTrader(body),
    fetchFile: async (fileId) => cloudClient.syncEaTrader({ fileId, deviceId: (await cloudClient.getDeviceIdentity()).deviceId }),
    isAdmin: () => {
      const st = cloudClient.getPublicState();
      return Boolean(st.loggedIn && st.isPrivileged);
    },
    getDeviceId: async () => (await cloudClient.getDeviceIdentity()).deviceId,
    listBrokers: () => installed().map((b) => b.label),
    sourceExeForBroker: (label) => {
      const entry = installed().find((b) => b.label === label);
      return entry ? findBrokerMt5TerminalPath(entry.id) : '';
    },
    // ตัวอ่าน Input ต้องใช้ MT5 ที่มีข้อมูลคู่เงินตั้งต้น (โฟลเดอร์ Bases)
    anySourceExe: () => {
      const all = mt5Profile.listInstalledTerminals();
      return all.find((exe) => fsSync.existsSync(path.join(path.dirname(exe), 'Bases'))) || all[0] || '';
    },
    bridge: {
      snapshot: (auth) => mt5BridgeApi.getMt5OrderManagerSnapshot(auth),
      // ดึงประวัติไม้ที่ปิดแล้วจาก MT5 ส่งขึ้นตาราง agent_ea_trade_history (29 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17][RULE-25]
      historyPositions: (fromTs, toTs, auth) => mt5BridgeApi.getMt5HistoryPositions(fromTs, toTs, auth),
      close: (ticket, auth) => mt5BridgeApi.closeMt5Position(ticket, auth),
      cancel: (ticket, auth) => mt5BridgeApi.cancelMt5PendingOrder(ticket, auth),
      candles: (symbol, tf, count, auth) => mt5BridgeApi.getMt5Candles(symbol, tf, count, auth)
    },
    stopDaemon: (pid) => stopMt5Daemon('PROFILE_DELETED', { profileId: pid }),
    listPids: (exe) => listTerminalPids(exe),
    logError: logAppError,
    onChanged: () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('eaTrader:changed');
    }
  });
  return eaTraderService;
}
ipcMain.handle('eaTrader:getState', () => ensureEaTrader().getState());
ipcMain.handle('eaTrader:setEnabled', async (_event, { enabled, serverName } = {}) => {
  const res = await ensureEaTrader().setEnabled(enabled === true, { serverName: typeof serverName === 'string' ? serverName : undefined });
  return { ...res, state: ensureEaTrader().getState() };
});

/** เปิดโหมด Hub อยู่ = ห้ามปิดโปรแกรม เพราะ User บนเว็บยังใช้เครื่องนี้เทรดอยู่ (17 ธ.ค. 2026 ผู้ใช้สั่ง) */
function hubModeBlocksExit() {
  if (!ensureHubTrader().isEnabled() && !ensureEaTrader().isEnabled()) return false;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.webContents.send('hubTrader:exitBlocked');
  }
  return true;
}

ipcMain.handle('hubTrader:getState', () => ensureHubTrader().getState());
ipcMain.handle('hubTrader:setEnabled', async (_event, { enabled, serverName } = {}) => {
  const res = await ensureHubTrader().setEnabled(enabled === true, { serverName: typeof serverName === 'string' ? serverName : undefined });
  return { ...res, state: ensureHubTrader().getState() };
});
ipcMain.handle('hubTrader:setMaxUsers', async (_event, { maxUsers } = {}) => {
  const res = await ensureHubTrader().setMaxUsers(Number(maxUsers));
  return { ...res, state: ensureHubTrader().getState() };
});
// MT5 ของโบรกเกอร์ที่เครื่อง Server ต้องมีก่อน User ถึงจะเลือกโบรกนั้นได้ (ติดตั้งครั้งเดียวต่อโบรกเกอร์) (17 ธ.ค. 2026 ผู้ใช้สั่ง)
ipcMain.handle('hubTrader:listBrokers', () => Object.values(BROKER_MT5_CATALOG)
  .filter((b) => b.id !== 'global')
  .map((b) => ({ id: b.id, label: b.label, installed: Boolean(findBrokerMt5TerminalPath(b.id)) })));
ipcMain.handle('hubTrader:installBroker', async (_event, { brokerId } = {}) => {
  const st = cloudClient.getPublicState();
  if (!st.loggedIn || !st.isPrivileged) return { ok: false, error: 'ติดตั้งได้เฉพาะบัญชี Admin' };
  const id = String(brokerId || '');
  const entry = Object.values(BROKER_MT5_CATALOG).find((b) => b.id !== 'global' && b.id === id);
  if (!entry) return { ok: false, error: 'ไม่รู้จักโบรกเกอร์นี้' };
  const res = await downloadAndInstallBrokerMt5(entry.id);
  return { ok: Boolean(res.ok), error: res.error || '' };
});
ipcMain.handle('hubTrader:removeSession', async (_event, { sessionId } = {}) => {
  const res = await ensureHubTrader().removeSession(String(sessionId || ''));
  return { ...res, state: ensureHubTrader().getState() };
});

// ============================================================================
// หมวดจัดการ Order (v2.172.0, 11 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-4, RULE-17, RULE-19]
// Business Logic ทั้งหมดอยู่ใน Service (electron/orderManager.cjs) — IPC ทำหน้าที่ Normalize Input แล้วส่งต่อเท่านั้น
// ============================================================================
// หนึ่ง Service ต่อหนึ่งหน้าเทรด: Preview, คำสั่งแก้ SL และปิดไม้ ผูกกับบัญชีของหน้านั้นเท่านั้น (16 ธ.ค. 2026 ผู้ใช้สั่ง)
const orderManagerServices = new Map();
function ensureOrderManager(profileId = activeTradingProfileId) {
  const pid = normalizeProfileId(profileId);
  if (!orderManagerServices.has(pid)) {
    orderManagerServices.set(pid, new OrderManagerService({
      dataDir: getProfileDataDir(pid),
      getMt5Auth: () => getDecryptedMt5Auth(pid),
      getEngine: () => ensureTradingEngine(pid),
      logError: logAppError,
      onChanged: (info) => {
        // แจ้งหน้าจอให้รีเฟรชทันทีเมื่อเว็บสั่งเปลี่ยนหมวด/SL/ปิดไม้ และเร่งส่ง Snapshot ขึ้นเว็บรอบถัดไป
        scheduleOrderManagerSync(300);
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.isDestroyed()) w.webContents.send('orderManager:changed', info || {});
        }
      }
    }));
  }
  return orderManagerServices.get(pid);
}

/** แปลง Input จาก Renderer ให้เป็นชนิดที่ถูกต้องเสมอ (กัน TypeError / ค่าแปลกปลอม) [Security 5.1] */
function normalizeOmMarket(v, allowAll = false) {
  const s = String(v ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 12);
  if (allowAll && s === 'ALL') return 'ALL';
  return /^[A-Z]{6}$/.test(s) ? s : '';
}

ipcMain.handle('orderManager:getView', async () => ensureOrderManager().getView());
ipcMain.handle('orderManager:setCategory', async (_event, payload = {}) => {
  return ensureOrderManager().setCategory(String(payload?.category || ''), 'DESKTOP');
});
ipcMain.handle('orderManager:saveSettings', async (_event, payload = {}) => {
  const market = normalizeOmMarket(payload?.market);
  if (!market) return { ok: false, error: 'คู่เงินไม่ถูกต้อง' };
  const s = payload?.settings && typeof payload.settings === 'object' ? payload.settings : {};
  return ensureOrderManager().saveSettings(market, {
    trailDistance: Number(s.trailDistance),
    minLockProfit: Number(s.minLockProfit),
    breakEvenPips: Number(s.breakEvenPips),
    pipSize: Number(s.pipSize),
    keepBetterSl: s.keepBetterSl !== false
  });
});
ipcMain.handle('orderManager:previewSl', async (_event, payload = {}) => {
  const market = normalizeOmMarket(payload?.market);
  if (!market) return { ok: false, error: 'กรุณาเลือกคู่เงิน' };
  return ensureOrderManager().previewSl({
    market,
    mode: String(payload?.mode || 'PRICE_LINE_RULE').toUpperCase() === 'FIXED_PRICE' ? 'FIXED_PRICE' : 'PRICE_LINE_RULE',
    fixedSl: Number(payload?.fixedSl || 0)
  });
});
ipcMain.handle('orderManager:applySl', async (_event, payload = {}) => {
  return ensureOrderManager().applySlFromPreview(String(payload?.previewId || '').slice(0, 64), 'DESKTOP');
});
ipcMain.handle('orderManager:previewCloseAll', async (_event, payload = {}) => {
  const market = normalizeOmMarket(payload?.market, true) || 'ALL';
  return ensureOrderManager().previewCloseAll({ market, includePending: payload?.includePending !== false });
});
ipcMain.handle('orderManager:closeAll', async (_event, payload = {}) => {
  const market = normalizeOmMarket(payload?.market, true) || 'ALL';
  return ensureOrderManager().closeAll({
    market,
    includePending: payload?.includePending !== false,
    confirmText: String(payload?.confirmText || '').slice(0, 12),
    source: 'DESKTOP'
  });
});

/**
 * Loop ส่ง Snapshot ขึ้นเว็บ + รับคำสั่งจากเว็บ (11 ธ.ค. 2026 ผู้ใช้สั่ง: P&L Realtime และสั่งงานผ่านเว็บ)
 * - ทุก 3 วินาทีเมื่ออยู่หมวด ORDER_MANAGER หรือมีคนเปิดหน้าเว็บดูอยู่ (Server ตอบ fastMode)
 * - ทุก 15 วินาทีในกรณีอื่น เพื่อลดภาระ MT5 Bridge ของบอท
 * - ทำเฉพาะตอน Login Telment แล้ว (Online เฉพาะบัญชีที่ Login ในเครื่องนี้เท่านั้น)
 */
let omSyncTimer = null;
let omSyncInFlight = false;
let omFastMode = false;
function scheduleOrderManagerSync(delayMs = null) {
  if (omSyncTimer) clearTimeout(omSyncTimer);
  omSyncTimer = setTimeout(runOrderManagerSyncOnce, Number.isFinite(delayMs) ? delayMs : 3000);
  omSyncTimer.unref?.();
}
async function runOrderManagerSyncOnce() {
  omSyncTimer = null;
  let nextDelay = 15_000;
  if (!omSyncInFlight) {
    omSyncInFlight = true;
    try {
      const pub = cloudClient.getPublicState();
      if (pub.loggedIn) {
        // Snapshot และคำสั่งจากเว็บเป็นของบัญชีหลักเสมอ ไม่ขึ้นกับว่าหน้าจอเปิดหน้าเทรดไหนอยู่
        const om = ensureOrderManager('default');
        const category = await om.getCategory();
        const snap = await om.snapshot().catch(() => null);
        // ส่งค่าตั้งสูตร SL ของเครื่องไปด้วย เพื่อให้หน้าเว็บแสดงตัวอย่าง SL ใหม่ด้วยค่าเดียวกับที่แอปจะใช้จริง
        const slSettings = await om.getSettings().catch(() => ({}));
        const res = await cloudClient.syncOrderManager({
          category,
          appVersion: app.getVersion(),
          snapshot: snap?.ok
            ? { ok: true, at: snap.at, balance: snap.balance, equity: snap.equity, floatingPnl: snap.floatingPnl, currency: snap.currency, login: snap.login, server: snap.server, positions: snap.positions, pendingOrders: snap.pendingOrders, symbols: snap.symbols, byMarket: snap.byMarket, slSettings }
            : { ok: false, at: new Date().toISOString(), error: snap?.error || 'MT5 offline', code: snap?.code || '' }
        }).catch(() => null);
        // ซิงค์ MT5 Deal History รายวันขึ้น D1 (ตาราง agent_mt5_daily_pnl) ทุก 5 นาที สำหรับปฏิทิน P&L Calendar — ใช้โปรไฟล์ default ให้ตรงกับ om/snap (28 ธ.ค. 2026 รอบที่ 3) [RULE-17, RULE-25]
        if (snap?.ok && Date.now() - Number(global.__lastMt5DailyPnlSyncAt || 0) >= 300_000) {
          global.__lastMt5DailyPnlSyncAt = Date.now();
          const mt5BridgeMod = require('./mt5Bridge.cjs');
          getDecryptedMt5Auth('default')
            .then((auth) => mt5BridgeMod.getMt5DailyPnl(90, auth || {}))
            .then((dp) => (dp?.ok && dp.mt5Login && Array.isArray(dp.days) && dp.days.length > 0
              ? cloudClient.syncMt5DailyPnl({ mt5Login: dp.mt5Login, mt5Server: dp.mt5Server, currency: dp.currency, days: dp.days })
              : null))
            .catch((err) => logAppError('mt5DailyPnl:sync', err));
        }
        omFastMode = Boolean(res?.fastMode);
        const commands = Array.isArray(res?.commands) ? res.commands.slice(0, 5) : [];
        for (const cmd of commands) {
          const out = await om.executeRemoteCommand(cmd).catch((err) => ({ ok: false, status: 'FAILED', error: err?.message || 'error' }));
          await cloudClient.completeOrderManagerCommand({
            commandId: cmd.id,
            status: out.status || (out.ok ? 'DONE' : 'FAILED'),
            result: out.result || null,
            error: out.error || ''
          }).catch(() => {});
        }
        if (category === 'ORDER_MANAGER' || omFastMode || commands.length > 0) nextDelay = 3000;
      }
    } catch (err) {
      logAppError('orderManager:sync', err);
    } finally {
      omSyncInFlight = false;
    }
  }
  scheduleOrderManagerSync(nextDelay);
}

ipcMain.handle('trading:getMt5Config', async () => {
  const auth = await getDecryptedMt5Auth(activeTradingProfileId);
  return {
    profileId: activeTradingProfileId,
    path: auth.path,
    login: auth.login,
    server: auth.server,
    autoLaunch: auth.autoLaunch,
    hasPassword: Boolean(auth.password),
    passwordDecryptFailed: Boolean(auth.passwordDecryptFailed)
  };
});

ipcMain.handle('trading:saveMt5Config', async (_event, { path: mt5Path = '', login = '', password = '', server = '', autoLaunch = true } = {}) => {
  const pid = activeTradingProfileId;
  const vaultFile = getMt5VaultFile(pid);
  const existing = await readMt5VaultRaw(pid);
  const cleanServer = String(server || '').trim();
  // Path ของแต่ละหน้าห้ามชนกัน: หน้าเสริมได้ Path ในโฟลเดอร์ตัวเอง (เลือกไฟล์โบรกเกอร์ = copy เข้ามา) (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  const resolved = await mt5Profile.resolvePathForSave({
    home: os.homedir(),
    profileId: pid,
    requestedPath: pid === 'default' ? (mt5Path || existing.path || findMt5TerminalPath()) : mt5Path,
    fallbackSource: pid === 'default' ? '' : await resolveMt5SourceForProfile(pid)
  });
  if (!resolved.ok) return { ok: false, connected: false, error: resolved.error };
  const next = {
    path: resolved.path,
    login: String(login || '').trim(),
    server: cleanServer,
    autoLaunch: Boolean(autoLaunch)
  };
  if (password) {
    if (safeStorage.isEncryptionAvailable()) {
      next.encryptedPassword = safeStorage.encryptString(String(password)).toString('base64');
    } else {
      next.plainPassword = String(password);
    }
  } else if (existing.encryptedPassword) {
    next.encryptedPassword = existing.encryptedPassword;
  } else if (existing.plainPassword) {
    next.plainPassword = existing.plainPassword;
  }
  await mt5Profile.writeVaultFile(vaultFile, next);
  // รีเซ็ตเฉพาะ MT5 Python Daemon ของโปรไฟล์นี้เมื่อผู้ใช้กด Save & Connect เพื่อไม่กระทบโปรไฟล์อื่นที่กำลังเทรดอยู่ (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  try { stopMt5Daemon('MT5_RECONFIG', { profileId: pid }); } catch { /* ignore */ }
  return await ensureTradingEngine(pid).refreshMt5Health();
});

ipcMain.handle('trading:browseMt5Path', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  const opts = {
    title: 'เลือกไฟล์โปรแกรม MetaTrader 5 (terminal64.exe)',
    properties: ['openFile'],
    filters: [{ name: 'MetaTrader 5 Terminal', extensions: ['exe'] }]
  };
  const { canceled, filePaths } = win && !win.isDestroyed()
    ? await dialog.showOpenDialog(win, opts)
    : await dialog.showOpenDialog(opts);
  if (canceled || !filePaths?.[0]) return { ok: false, canceled: true };
  return { ok: true, path: filePaths[0] };
});

ipcMain.handle('trading:installMt5Pkg', async () => {
  const tradingDir = path.join(os.homedir(), '.telmenty', 'trading');
  const res = await installMt5Package(tradingDir);
  const health = res.ok ? await ensureTradingEngine().refreshMt5Health() : null;
  return { ...res, health };
});

ipcMain.handle('trading:setAccountCurrency', async (_event, { currency } = {}) => {
  return await ensureTradingEngine().setAccountCurrency(currency);
});

ipcMain.handle('trading:setStrategyConfig', async (_event, payload = {}) => {
  return await ensureTradingEngine().setStrategyConfig(payload);
});
ipcMain.handle('trading:setEnabledMarkets', async (_event, payload = {}) => {
  const markets = Array.isArray(payload) ? payload : (Array.isArray(payload?.enabledMarkets) ? payload.enabledMarkets : []);
  return await ensureTradingEngine().setEnabledMarkets(markets);
});
ipcMain.handle('trading:scanChartVision', async (_event, { marketId = 'XAUUSD' } = {}) => {
  const eng = ensureTradingEngine();
  const cleanId = String(marketId || 'XAUUSD').toUpperCase();
  const st = eng.getState();
  const analysis = st.latestAnalyses?.[cleanId] || null;
  const candles = eng.runtimeCandles?.[cleanId] || analysis?.recentCandles || [];
  const vRes = await askAiChartVision({ marketId: cleanId, analysis, candles });
  if (vRes?.ok) {
    eng.visionCache[cleanId] = { at: Date.now(), data: vRes };
    if (eng.ledger?.latestAnalyses?.[cleanId]) {
      eng.ledger.latestAnalyses[cleanId].visionAnalysis = vRes;
    }
    // บันทึกผลวิเคราะห์ AI ลงตาราง agent_ai_analyses บน Cloudflare D1 อัตโนมัติ (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-25]
    if (cloudClient?.saveAiAnalyses) {
      cloudClient.saveAiAnalyses([{
        marketId: cleanId,
        signal: analysis?.signal || vRes?.signal || 'HOLD',
        score: Number(analysis?.score ?? 50),
        confidence: Number(analysis?.confidence ?? vRes?.confidence ?? 50),
        reasoning: String(analysis?.reasoning || analysis?.summary || ''),
        visionSummary: String(vRes?.summary || vRes?.reasoning || ''),
        indicators: {
          price: analysis?.price ?? null,
          rsi: analysis?.rsi ?? null,
          support: analysis?.support ?? null,
          resistance: analysis?.resistance ?? null
        }
      }]).catch(() => {});
    }
    eng.onStateUpdate(eng.getState());
  }
  return vRes;
});

ipcMain.handle('trading:runBacktest7d', async (event, payload = {}) => {
  const engine = ensureTradingEngine();
  const days = Math.max(7, Math.min(365, Math.round(Number(payload?.days || 7))));
  // รองรับกำหนด Lot, ทุนตั้งต้น และ Leverage เฉพาะ Backtest โดยไม่แตะการเทรดจริง (15 ธ.ค. 2026 ผู้ใช้สั่ง)
  const rawBtLot = Number(payload?.backtestLot || 0);
  const backtestLot = Number.isFinite(rawBtLot) && rawBtLot > 0 ? Math.max(0.01, Math.min(100, rawBtLot)) : null;
  const rawBtBal = Number(payload?.backtestBalance || 0);
  const backtestBalance = Number.isFinite(rawBtBal) && rawBtBal > 0 ? Math.max(10, Math.min(10_000_000, rawBtBal)) : null;
  const rawBtLev = Number(payload?.backtestLeverage || 0);
  const backtestLeverage = Number.isFinite(rawBtLev) && rawBtLev > 0 ? Math.max(1, Math.min(5000, Math.round(rawBtLev))) : null;
  // ส่งความคืบหน้าให้หน้าจอ Backtest ระหว่างรัน (17 ธ.ค. 2026 ผู้ใช้สั่ง)
  const onProgress = (p) => {
    if (!event.sender.isDestroyed()) event.sender.send('trading:backtestProgress', p);
  };
  const report = await engine.runSevenDayBacktest({ ...payload, days, backtestLot, backtestBalance, backtestLeverage, onProgress });
  if (!report?.ok) return report;
  let aiReview = '';
  try {
    const entries = await readKeyVault().catch(() => []);
    const now = Date.now();
    const candidates = entries.filter((e) => isKeyPoolEligible(e, now));
    if (candidates.length > 0) {
      const record = candidates[0];
      const apiKey = decryptSecret(record);
      if (apiKey) {
        const prompt = [
          `สรุปผล Backtest ${report.days} วัน (${report.timeframe} • Adaptive AI Scalping, BT Lot ${report.backtestLot || report.minLot})`,
          `จำนวนไม้: ${report.totalTrades} | Winrate: ${report.winRate}% (${report.wins}W/${report.losses}L)`,
          `Net P&L: ${report.netPnlUsd} | Profit Factor: ${report.profitFactor} | Max Drawdown: ${report.maxDrawdownPct}%`,
          `แผนที่ใช้: ${JSON.stringify(report.planUsage || {})}`,
          `รายคู่เงิน: ${JSON.stringify(report.perMarketStats)}`,
          'ช่วยวิเคราะห์จุดแข็ง-จุดอ่อน และแนะนำกลยุทธ์ Scalping / Lot ที่เหมาะสมกับช่วงเวลานี้ 3 ข้อสั้นๆ เป็นภาษาไทย'
        ].join('\n');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10_000);
        try {
          const raw = await callProviderApi(
            record,
            apiKey,
            [{ role: 'user', content: prompt }],
            'คุณเป็น Quant Trading Analyst ช่วยสรุปผล Backtest และคำนวณกลยุทธ์ Scalping อย่างกระชับและเป็นกลาง',
            null,
            controller.signal
          );
          aiReview = String(raw?.text || raw || '').trim();
        } finally {
          clearTimeout(timer);
        }
      }
    }
  } catch {
    aiReview = '';
  }
  return { ...report, aiReview };
});

ipcMain.handle('trading:exportBacktestReport', async (_event, payload = {}) => {
  const engine = ensureTradingEngine();
  const report = payload?.report || engine.ledger?.lastBacktest7d;
  if (!report || !report.ok) {
    return { ok: false, error: 'ยังไม่มีผล Backtest สำหรับ Export (กรุณากดทดสอบย้อนหลังก่อน)' };
  }
  const reqFmt = String(payload?.format || 'csv').toLowerCase();
  const format = reqFmt === 'json' ? 'json' : (reqFmt === 'html' ? 'html' : 'csv');
  const defaultName = `Telmenty_Backtest_${report.days || 7}D_${new Date().toISOString().slice(0, 10)}.${format}`;
  const content = format === 'json'
    ? JSON.stringify(report, null, 2)
    : (format === 'html' ? formatBacktestToHtml(report) : formatBacktestToCsv(report));

  // โหมดเปิดดู Report ทันที (เขียนลง ~/.telmenty/reports และเปิดใน Browser อัตโนมัติ) (15 ธ.ค. 2026 max-nakorn)
  if (format === 'html' && payload?.openNow) {
    const repDir = path.join(os.homedir(), '.telmenty', 'reports');
    await fs.mkdir(repDir, { recursive: true });
    const filePath = path.join(repDir, defaultName);
    await fs.writeFile(filePath, content, 'utf8');
    await shell.openPath(filePath);
    return { ok: true, filePath, format, opened: true };
  }

  const saveRes = await dialog.showSaveDialog({
    title: 'Export Backtest Result',
    defaultPath: path.join(app.getPath('documents'), defaultName),
    filters: format === 'json'
      ? [{ name: 'JSON File', extensions: ['json'] }]
      : (format === 'html'
        ? [{ name: 'HTML Strategy Tester Report', extensions: ['html'] }]
        : [{ name: 'CSV (Excel)', extensions: ['csv'] }])
  });
  if (saveRes.canceled || !saveRes.filePath) return { ok: false, canceled: true };
  await fs.writeFile(saveRes.filePath, content, 'utf8');
  if (format === 'html' && payload?.openAfterSave) {
    await shell.openPath(saveRes.filePath);
  }
  return { ok: true, filePath: saveRes.filePath, format };
});

// Multi-Account / Multi-Broker Profile Manager (เก็บใน ~/.telmenty/trading-profiles.json ตาม RULE-19) (16 ธ.ค. 2026 ผู้ใช้สั่ง)
const TRADING_PROFILES_FILE = path.join(os.homedir(), '.telmenty', 'trading-profiles.json');
async function readTradingProfilesStore() {
  const defaultStore = {
    activeProfileId: 'default',
    profiles: [{ id: 'default', name: 'บัญชีหลัก (Default)', brokerLabel: 'Global MT5', createdAt: Date.now() }]
  };
  try {
    const raw = await fs.readFile(TRADING_PROFILES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.profiles) && parsed.profiles.length > 0) {
      return {
        activeProfileId: String(parsed.activeProfileId || parsed.profiles[0].id),
        profiles: parsed.profiles
      };
    }
  } catch { /* ignore */ }
  return defaultStore;
}
async function writeTradingProfilesStore(store) {
  await fs.mkdir(path.dirname(TRADING_PROFILES_FILE), { recursive: true });
  await fs.writeFile(TRADING_PROFILES_FILE, JSON.stringify(store, null, 2), 'utf8');
}

function buildProfileRuntimeSummary(profile) {
  const eng = tradingEngines.get(normalizeProfileId(profile?.id));
  if (!eng) {
    return {
      ...profile,
      isRunning: false,
      totalProfitUsd: 0
    };
  }
  const st = typeof eng.getState === 'function' ? eng.getState() : null;
  const isRunning = Boolean(eng.loopActive || eng.ledger?.autoEnabled);
  const realized = Number(st?.summary?.realizedPnl ?? eng.ledger?.realizedPnl ?? 0);
  const floating = Number(st?.summary?.floatingPnl ?? 0);
  const mt5Profit = Number(st?.mt5Account?.profit ?? 0);
  const totalProfitUsd = st?.mode === 'MT5_LIVE' && st?.mt5Account
    ? Number((realized + mt5Profit).toFixed(2))
    : Number((realized + floating).toFixed(2));
  return {
    ...profile,
    isRunning,
    totalProfitUsd: Number.isFinite(totalProfitUsd) ? totalProfitUsd : 0
  };
}

ipcMain.handle('trading:listBrokers', async () => {
  return { ok: true, brokers: listAvailableMt5Brokers() };
});

ipcMain.handle('trading:getProfiles', async () => {
  const pub = cloudClient.getPublicState();
  const store = await readTradingProfilesStore();
  return {
    ok: true,
    activeProfileId: activeTradingProfileId || store.activeProfileId || 'default',
    profiles: store.profiles.map((p) => buildProfileRuntimeSummary(p)),
    canMultiBroker: Boolean(pub.canMultiBroker),
    maxTradingAccounts: Math.max(1, Number(pub.maxTradingAccounts || 1))
  };
});

ipcMain.handle('trading:addProfile', async (_event, { name = '', brokerLabel = '', brokerId = 'global' } = {}) => {
  const pub = cloudClient.getPublicState();
  const canMulti = Boolean(pub.canMultiBroker);
  const maxAcc = Math.max(1, Number(pub.maxTradingAccounts || 1));
  if (!canMulti) {
    return {
      ok: false,
      code: 'VIP_REQUIRED',
      error: 'ฟังก์ชันนี้เป็นสิทธิ์การใช้งานสำหรับ VIP หรือผู้ที่ได้รับอนุญาตเท่านั้น กรุณาติดต่อ Admin'
    };
  }
  const store = await readTradingProfilesStore();
  if (store.profiles.length >= maxAcc) {
    return {
      ok: false,
      code: 'QUOTA_EXCEEDED',
      error: `คุณเปิดหน้าเทรดครบโควต้าสูงสุดแล้ว (${store.profiles.length}/${maxAcc} หน้า) กรุณาติดต่อ Admin เพื่อเพิ่มสิทธิ์`
    };
  }
  const id = `prof_${crypto.randomUUID().slice(0, 8)}`;
  const profile = {
    id,
    name: String(name || `บัญชีเทรด #${store.profiles.length + 1}`).trim().slice(0, 60),
    brokerLabel: String(brokerLabel || 'Global MT5').trim().slice(0, 60),
    brokerId: String(brokerId || 'global').trim().toLowerCase().slice(0, 60),
    createdAt: Date.now()
  };
  store.profiles.push(profile);
  store.activeProfileId = id;
  activeTradingProfileId = id;
  await writeTradingProfilesStore(store);
  // สร้าง Engine แยกสำหรับโปรไฟล์ใหม่โดยไม่หยุดโปรไฟล์เดิมที่กำลังเทรดอยู่เบื้องหลัง (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  // สร้างโฟลเดอร์ MT5 แยกอัตโนมัติตาม Broker ที่เลือก (ดาวน์โหลด+ติดตั้งให้อัตโนมัติถ้ายังไม่มีในเครื่อง) (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  const cleanBrokerId = String(brokerId || 'global').trim().toLowerCase();
  const isolatedMt5Path = await ensureIsolatedProfileMt5Path(id, cleanBrokerId);
  await mt5Profile.writeVaultFile(getMt5VaultFile(id), {
    path: isolatedMt5Path,
    login: '',
    server: '',
    autoLaunch: true
  }).catch((err) => logAppError('trading:addProfileVault', err));
  const newEng = ensureTradingEngine(id);
  await newEng.ensureInitialized().catch((err) => logAppError('trading:addProfileInit', err));
  if (activeTradingProfileId === id && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('trading:stateUpdated', { ...newEng.getState(), profileId: id });
  }
  return {
    ok: true,
    warning: fsSync.existsSync(isolatedMt5Path)
      ? ''
      : `เพิ่มหน้าเทรดแล้ว แต่ยังไม่พบ MT5 ของ ${profile.brokerLabel} — ติดตั้งให้เสร็จ หรือกดปุ่มโฟลเดอร์เลือก terminal64.exe ของโบรกเกอร์`,
    profile: buildProfileRuntimeSummary(profile),
    activeProfileId: activeTradingProfileId,
    profiles: store.profiles.map((p) => buildProfileRuntimeSummary(p)),
    canMultiBroker: canMulti,
    maxTradingAccounts: maxAcc
  };
});

ipcMain.handle('trading:switchProfile', async (_event, { profileId = 'default' } = {}) => {
  const store = await readTradingProfilesStore();
  const target = store.profiles.find((p) => p.id === profileId);
  if (!target) return { ok: false, error: 'ไม่พบโปรไฟล์ที่เลือก' };
  store.activeProfileId = target.id;
  activeTradingProfileId = target.id;
  await writeTradingProfilesStore(store);
  // สลับเฉพาะหน้าจอที่ดูอยู่ โดยปล่อยให้ Engine ของโปรไฟล์อื่นรันเทรดขนานอยู่เบื้องหลังต่อไป (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  const eng = ensureTradingEngine(target.id);
  await eng.ensureInitialized().catch((err) => logAppError('trading:switchProfileInit', err));
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('trading:stateUpdated', { ...eng.getState(), profileId: target.id });
  }
  return {
    ok: true,
    activeProfileId: activeTradingProfileId,
    profiles: store.profiles.map((p) => buildProfileRuntimeSummary(p))
  };
});

ipcMain.handle('trading:deleteProfile', async (_event, { profileId = '' } = {}) => {
  if (!profileId || profileId === 'default') return { ok: false, error: 'ไม่สามารถลบบัญชีหลักได้' };
  const store = await readTradingProfilesStore();
  store.profiles = store.profiles.filter((p) => p.id !== profileId);
  const pid = normalizeProfileId(profileId);
  const doomed = tradingEngines.get(pid);
  if (doomed) {
    try { doomed.stopLoop({ preserveAutoEnabled: false }); } catch { /* ignore */ }
    tradingEngines.delete(pid);
  }
  try { stopMt5Daemon('PROFILE_DELETED', { profileId: pid }); } catch { /* ignore */ }
  if (store.activeProfileId === profileId || activeTradingProfileId === pid) {
    store.activeProfileId = store.profiles[0]?.id || 'default';
    activeTradingProfileId = store.activeProfileId;
  }
  await writeTradingProfilesStore(store);
  const activeEng = ensureTradingEngine(activeTradingProfileId);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('trading:stateUpdated', { ...activeEng.getState(), profileId: activeTradingProfileId });
  }
  return {
    ok: true,
    activeProfileId: activeTradingProfileId,
    profiles: store.profiles.map((p) => buildProfileRuntimeSummary(p))
  };
});

ipcMain.handle('trading:checkMt5Prerequisites', async (_event, { forceRefresh = false } = {}) => {
  return await checkMt5Prerequisites({ forceRefresh: Boolean(forceRefresh) });
});

ipcMain.handle('trading:autoSetupMt5', async () => {
  // จับ profileId ไว้ตั้งแต่เริ่ม: การติดตั้งใช้เวลานาน ผู้ใช้อาจสลับหน้าระหว่างรอ (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  const pid = activeTradingProfileId;
  const tradingDir = path.join(os.homedir(), '.telmenty', 'trading');
  const sendProgress = (progress) => {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('trading:mt5SetupProgress', progress);
      }
    } catch { /* ignore */ }
  };
  const setupRes = await downloadAndInstallExnessMt5(tradingDir, sendProgress);
  let finalPath = setupRes.path || '';
  if (setupRes.path) {
    const existing = await readMt5VaultRaw(pid);
    if (pid === 'default') {
      // Path ที่ผู้ใช้ตั้งไว้แล้วและยังมีไฟล์อยู่ ห้ามเปลี่ยน
      if (existing.path && fsSync.existsSync(existing.path)) finalPath = existing.path;
      else await mt5Profile.writeVaultFile(getMt5VaultFile(pid), { ...existing, path: finalPath });
    } else {
      // ปุ่มติดตั้ง = ลองใหม่ได้: เปิดตัวติดตั้งของโบรกเกอร์หน้านี้ถ้ายังไม่มีในเครื่อง
      await ensureIsolatedProfileMt5Path(pid, mt5Profile.brokerKeyOf(await readProfileRecord(pid), BROKER_MT5_CATALOG));
      const own = await provisionMt5ForProfile(pid);
      if (!own.ok) return { ...setupRes, ok: false, mt5AppOk: false, path: own.path, error: own.error };
      finalPath = own.path;
      if (existing.path !== finalPath) await mt5Profile.writeVaultFile(getMt5VaultFile(pid), { ...existing, path: finalPath });
    }
  }
  const health = await ensureTradingEngine(pid).refreshMt5Health().catch(() => null);
  return { ...setupRes, path: finalPath, health };
});

ipcMain.handle('trading:getState', async () => {
  const eng = ensureTradingEngine();
  await eng.ensureInitialized();
  const st = eng.getState();
  // บอทหยุดอยู่: Heartbeat หน้าเทรดเป็นตัวกระตุ้นดึงกราฟ/ไม้สดแบบอ่านอย่างเดียว ผลส่งกลับทาง trading:stateUpdated (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (!st.isRunning) eng.refreshLiveViewReadOnly().catch(() => {});
  return st;
});
ipcMain.handle('trading:getTradeJournal', async (_event, { marketId = '', limit = 200 } = {}) => {
  const eng = ensureTradingEngine();
  await eng.ensureInitialized();
  return eng.getTradeJournalByMarket({ marketId, limit });
});
ipcMain.handle('trading:toggleEngine', async (_event, { enabled } = {}) => {
  const eng = ensureTradingEngine();
  await eng.ensureInitialized();
  if (enabled) eng.startLoop();
  else eng.stopLoop();
  return eng.getState();
});
/**
 * ตรวจจับภาษาอัตโนมัติจาก Network Region (IP Geolocation) + Fallback เป็น OS Locale
 * รองรับ 3 ภาษาหลัก: ไทย (th), อังกฤษ (en), ญี่ปุ่น (ja) (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-8, RULE-17, RULE-30]
 */
ipcMain.handle('app:detectLocale', async () => {
  const mapCountryToLang = (cc) => {
    const code = String(cc || '').trim().toUpperCase();
    if (code === 'TH') return 'th';
    if (code === 'JP') return 'ja';
    return 'en';
  };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch('https://ipwho.is/?fields=success,country_code', { signal: controller.signal });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.success && data?.country_code) {
        return {
          ok: true,
          lang: mapCountryToLang(data.country_code),
          countryCode: String(data.country_code).toUpperCase(),
          source: 'network'
        };
      }
    }
  } catch {
    // Fallback ไปใช้ OS Locale เมื่อออฟไลน์หรือ timeout
  }
  const osLocale = String(app.getLocale?.() || Intl.DateTimeFormat().resolvedOptions().locale || 'en').toLowerCase();
  const lang = osLocale.startsWith('th') ? 'th' : (osLocale.startsWith('ja') ? 'ja' : 'en');
  return { ok: true, lang, countryCode: osLocale.toUpperCase(), source: 'os' };
});

/**
 * ปุ่ม Scan ทำหน้าที่ Reload ผลวิเคราะห์ AI ล่าสุดจากตาราง agent_ai_analyses บน Cloudflare D1
 * แทนการยิง AI สแกนใหม่ซ้ำๆ ช่วยประหยัด Quota และแสดงข้อมูลตรงกันทุกเครื่อง (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-25]
 */
ipcMain.handle('trading:scanNow', async () => {
  const eng = ensureTradingEngine();
  await eng.ensureInitialized();
  try {
    if (cloudClient?.fetchAiAnalyses) {
      const dbRes = await cloudClient.fetchAiAnalyses();
      if (dbRes?.ok && dbRes.analyses && typeof dbRes.analyses === 'object') {
        if (!eng.ledger.latestAnalyses) eng.ledger.latestAnalyses = {};
        for (const [mktId, row] of Object.entries(dbRes.analyses)) {
          const prev = eng.ledger.latestAnalyses[mktId] || {};
          eng.ledger.latestAnalyses[mktId] = {
            ...prev,
            marketId: mktId,
            signal: row.signal || prev.signal || 'HOLD',
            score: Number.isFinite(Number(row.score)) ? Number(row.score) : (prev.score ?? 50),
            confidence: Number.isFinite(Number(row.confidence)) ? Number(row.confidence) : (prev.confidence ?? 50),
            reasoning: row.reasoning || prev.reasoning || '',
            visionAnalysis: row.visionSummary
              ? { ...(prev.visionAnalysis || {}), ok: true, summary: row.visionSummary, updatedAt: row.updatedAt }
              : prev.visionAnalysis,
            dbSyncedAt: Number(row.updatedAt || Date.now()),
            dbSourceUser: row.sourceUser || ''
          };
        }
      }
    }
  } catch {
    // หากออฟไลน์ให้คืนสถานะล่าสุดในเครื่องโดยไม่พัง
  }
  // ดึงแท่งเทียนและไม้สดจาก MT5 เสมอ ไม่ว่าจะโหลดผล AI จาก DB ได้หรือไม่ — ตอน PAUSED เอนจินจะทำแบบอ่านอย่างเดียว (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (typeof eng.scanAndTradeOnce === 'function') {
    await eng.scanAndTradeOnce().catch(() => {});
  }
  eng.onStateUpdate(eng.getState());
  return eng.getState();
});
ipcMain.handle('trading:closePosition', async (_event, { positionId } = {}) => {
  const eng = ensureTradingEngine();
  await eng.ensureInitialized();
  return eng.manualClosePosition(positionId);
});
// รีเซ็ตเฉพาะ Win rate ไม่ล้างกฎ/สถานะบอท (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
ipcMain.handle('trading:resetWinRate', async () => {
  const eng = ensureTradingEngine();
  await eng.ensureInitialized();
  return eng.resetWinRate();
});
ipcMain.handle('trading:resetLedger', async () => {
  const eng = ensureTradingEngine();
  await eng.ensureInitialized();
  return eng.resetLedger();
});
ipcMain.handle('trading:setExecutionMode', async (_event, { mode } = {}) => {
  const eng = ensureTradingEngine();
  await eng.ensureInitialized();
  return eng.setExecutionMode(mode);
});
ipcMain.handle('trading:checkMt5', async () => {
  const eng = ensureTradingEngine();
  let health = await eng.refreshMt5Health();
  if (!health?.ok && (health?.code === 'PYTHON_MISSING' || health?.code === 'MT5_PKG_MISSING')) {
    const tradingDir = path.join(os.homedir(), '.telmenty', 'trading');
    const prep = await ensureMt5PythonReady(tradingDir).catch(() => ({ ok: false }));
    if (prep?.ok) {
      health = await eng.refreshMt5Health();
    }
  }
  return health;
});

// Telment Cloud Auth, Trading Pool & Agentic Chat Key Gate IPC Handlers (15 ธ.ค. 2026 max-nakorn)
/**
 * เปิดโปรแกรมใหม่แล้วให้หน้าเทรดเสริมที่ล็อกอินครบและเปิด Auto ค้างไว้กลับมาดูแลไม้ของตัวเอง (16 ธ.ค. 2026 ผู้ใช้สั่ง)
 * หน้าที่ยังไม่กรอกบัญชีหรือปิด Auto อยู่จะไม่ถูกปลุก เพื่อไม่ให้ MT5 เด้งเอง
 */
async function resumeConfiguredProfileEngines(store) {
  for (const p of store?.profiles || []) {
    const pid = normalizeProfileId(p?.id);
    if (pid === 'default') continue;
    const vault = await readMt5VaultRaw(pid);
    if (!String(vault.login || '').trim() || !(vault.encryptedPassword || vault.plainPassword)) continue;
    let autoEnabled = false;
    try {
      const raw = await fs.readFile(path.join(getProfileDataDir(pid), 'trading', 'ledger.json'), 'utf8');
      autoEnabled = Boolean(JSON.parse(raw)?.autoEnabled);
    } catch { continue; }
    if (!autoEnabled) continue;
    await ensureTradingEngine(pid).ensureInitialized().catch((err) => logAppError(`trading:init:${pid}`, err));
  }
  syncEngineWithCloudAuth();
}

function syncEngineWithCloudAuth() {
  const pub = cloudClient.getPublicState();
  for (const eng of tradingEngines.values()) {
    if (!eng) continue;
    // อนุญาตให้ระบบเทรดอัตโนมัติทำงานทันทีที่ Login (ใช้ API Pool กลางได้แม้ยังไม่ใส่ API Key ส่วนตัว)
    if (pub.tradingUnlocked) {
      if (eng.ledger?.autoEnabled && !eng.loopActive) {
        eng.startLoop();
      }
    } else if (eng.loopActive) {
      // หยุด Loop ชั่วคราวโดยคงสถานะ autoEnabled เดิมไว้ เพื่อให้กลับมาเทรดอัตโนมัติทันทีที่ต่ออายุ Session สำเร็จ (9 ธ.ค. 2026)
      eng.stopLoop({ preserveAutoEnabled: true });
    }
  }
}

let syncingLocalVault = false;
async function syncLocalVaultToCloud() {
  if (syncingLocalVault || !cloudClient.getPublicState().unlocked) return { ok: false, synced: 0 };
  syncingLocalVault = true;
  try {
    const entries = await readKeyVault();
    if (!Array.isArray(entries) || entries.length === 0) return { ok: true, synced: 0 };
    const listRes = await cloudClient.listKeys().catch(() => null);
    const existingOwn = Array.isArray(listRes?.ownKeys) ? listRes.ownKeys : [];
    let changed = false;
    let synced = 0;
    for (const rec of entries) {
      if (rec.cloudKeyId || rec.enabled === false) continue;
      const alreadyOnCloud = existingOwn.find(
        (ck) => String(ck.providerId || '').toLowerCase() === String(rec.provider || '').toLowerCase()
          && String(ck.maskedKey || '') === String(rec.maskedKey || '')
      );
      if (alreadyOnCloud) {
        rec.cloudKeyId = alreadyOnCloud.id;
        changed = true;
        continue;
      }
      const plain = decryptSecret(rec);
      if (!plain || plain.length < 8) continue;
      const subRes = await cloudClient.submitKey({
        providerId: rec.provider,
        modelId: rec.model,
        apiKey: plain
      }).catch(() => null);
      if (subRes?.ok && subRes?.key?.id) {
        rec.cloudKeyId = subRes.key.id;
        changed = true;
        synced += 1;
      }
    }
    // ย้ายคีย์เดิมที่เหลืออยู่ขึ้น Cloud DB แล้วล้างไฟล์บนเครื่องออกทั้งหมด (4 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (changed || entries.length > 0) await writeKeyVault([]);
    return { ok: true, synced };
  } finally {
    syncingLocalVault = false;
  }
}

ipcMain.handle('cloud:getState', async () => cloudClient.getPublicState());
ipcMain.handle('cloud:login', async (_event, payload = {}) => {
  const res = await cloudClient.login(payload);
  syncEngineWithCloudAuth();
  if (res?.ok) {
    syncLocalVaultToCloud().catch(() => {});
    ensureTradingEngine().syncCloudBrain().catch(() => {});
  }
  return res;
});
ipcMain.handle('cloud:loginWeb', async (_event, payload = {}) => {
  return cloudClient.loginViaWebBrowser({
    serverUrl: payload?.serverUrl,
    openExternalFn: (url) => shell.openExternal(url),
    onStateChanged: (pub) => {
      syncEngineWithCloudAuth();
      if (pub?.unlocked) syncLocalVaultToCloud().catch(() => {});
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) {
          w.webContents.send('cloud:stateChanged', pub);
          if (w.isMinimized()) w.restore();
          w.focus();
        }
      }
    }
  });
});
ipcMain.handle('cloud:logout', async () => {
  const res = await cloudClient.logout();
  syncEngineWithCloudAuth();
  return res;
});
// ปิดออเดอร์ที่เปิดอยู่ทั้งหมด + หยุดเทรด + เตะผู้ใช้ออกทันทีเมื่อครบกำหนดเวลาใช้งาน (15 ธ.ค. 2026 ผู้ใช้สั่ง)
let expiryLogoutInFlight = false;
async function enforceAccountExpiryLogout(reasonMsg = 'เวลาใช้งานของคุณหมดอายุแล้ว ระบบได้ปิดออเดอร์ที่เปิดอยู่ทั้งหมดและออกจากระบบแล้ว กรุณาเติมยอดการใช้งาน') {
  if (expiryLogoutInFlight) return { ok: true, alreadyHandled: true };
  expiryLogoutInFlight = true;
  try {
    for (const eng of tradingEngines.values()) {
      if (!eng) continue;
      eng.stopLoop({ preserveAutoEnabled: false });
      await eng.closeAllPositionsAndPending({ reason: 'ACCOUNT_EXPIRED_CLOSE_ALL' }).catch((err) => {
        logAppError('trading:expiryCloseAll', err);
      });
    }
    await cloudClient.logout().catch(() => {});
    syncEngineWithCloudAuth();
    const nextPub = { ...cloudClient.getPublicState(), revokedReason: reasonMsg, accountExpired: true };
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) {
        w.webContents.send('cloud:stateChanged', nextPub);
        w.webContents.send('cloud:accountExpired', { message: reasonMsg });
      }
    }
    return { ok: true, message: reasonMsg };
  } finally {
    expiryLogoutInFlight = false;
  }
}
ipcMain.handle('cloud:triggerAccountExpiredLogout', async (_event, { message } = {}) => {
  return enforceAccountExpiryLogout(message || undefined);
});
ipcMain.handle('cloud:listKeys', async () => cloudClient.listKeys());
ipcMain.handle('cloud:submitKey', async (_event, payload = {}) => {
  const res = await cloudClient.submitKey(payload);
  syncEngineWithCloudAuth();
  return res;
});
ipcMain.handle('cloud:deleteKey', async (_event, { keyId } = {}) => {
  const res = await cloudClient.deleteKey(keyId);
  syncEngineWithCloudAuth();
  return res;
});
ipcMain.handle('cloud:setLocalWorker', async (_event, { enabled } = {}) => {
  const res = await cloudClient.setLocalWorkerEnabled(enabled);
  syncEngineWithCloudAuth();
  return res;
});
ipcMain.handle('app:checkUpdate', async () => cloudClient.checkLatestRelease(app.getVersion()));
ipcMain.handle('app:prepareForUpdate', async () => {
  // บันทึก Snapshot ของ Order ค้าง + Recovery Ledger ทุกโปรไฟล์ลง ~/.telmenty ก่อนปิดอัปเดต (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-19]
  ensureTradingEngine(activeTradingProfileId);
  let lastRes = { ok: true };
  for (const eng of tradingEngines.values()) {
    if (eng && typeof eng.prepareForUpdateSnapshot === 'function') {
      lastRes = await eng.prepareForUpdateSnapshot().catch(() => lastRes);
    }
  }
  return lastRes;
});
// ไฟล์จำสถานะ Server (EA Telment / EA For You) ที่เปิดอยู่ก่อนกดอัปเดต เพื่อปิดชั่วคราวแล้วเปิดกลับอัตโนมัติหลังอัปเดต (21 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-19]
const UPDATE_SERVER_RESUME_FILE = path.join(os.homedir(), '.telmenty', 'update-server-resume.json');

/** ปิด Hub Trader ชั่วคราวก่อนติดตั้งอัปเดต แต่ปล่อย EA ของลูกค้า (auto-your-trade) รันต่อใน MT5 โดยหยุดแค่ Timer Sync (29 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-19] */
async function suspendServersForUpdate() {
  const hub = ensureHubTrader();
  const ea = ensureEaTrader();
  const hubState = hub.getState();
  const hubWasOn = Boolean(hub.isEnabled());
  const eaWasOn = Boolean(ea.isEnabled());
  if (!hubWasOn && !eaWasOn) return { hubWasOn: false, eaWasOn: false, eaPausedSync: false };

  // สำหรับ auto-your-trade (eaTrader): ห้ามปิด MT5 ของลูกค้าตอนอัปเดต ให้หยุดแค่ Timer Sync เพื่อไม่ให้ EA ลูกค้าสะดุด
  // เมื่อโปรแกรมเปิดใหม่หลังอัปเดต ensureEaTrader().start() จะอ่าน state.json เดิมแล้วกลับมา Sync ต่อทันที
  if (eaWasOn) {
    try { ea.stop(); } catch (err) { logAppError('update:pauseEaSync', err); }
  }

  const payload = {
    hubTrader: hubWasOn,
    hubServerName: hubState?.serverName || '',
    eaTrader: false,
    eaPausedSync: eaWasOn,
    savedAt: Date.now()
  };

  if (hubWasOn) {
    await fs.mkdir(path.dirname(UPDATE_SERVER_RESUME_FILE), { recursive: true });
    await fs.writeFile(UPDATE_SERVER_RESUME_FILE, JSON.stringify(payload, null, 2), 'utf8');
    await hub.setEnabled(false).catch((err) => logAppError('update:suspendHubTrader', err));
  }
  return payload;
}

/** เปิด Server (Hub Trader / EA For You) กลับขึ้นมาอัตโนมัติหลังโปรแกรมอัปเดตและเปิดใหม่ (21 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-19] */
async function resumeServersAfterUpdate() {
  let raw = '';
  try {
    raw = await fs.readFile(UPDATE_SERVER_RESUME_FILE, 'utf8');
  } catch {
    return;
  }
  // ลบไฟล์ทันทีเพื่อไม่ให้สั่งเปิดซ้ำในการเปิดโปรแกรมรอบถัดไป
  await fs.unlink(UPDATE_SERVER_RESUME_FILE).catch(() => {});
  let saved = null;
  try {
    saved = JSON.parse(raw);
  } catch {
    return;
  }
  if (!saved || typeof saved !== 'object') return;

  if (saved.hubTrader) {
    await ensureHubTrader()
      .setEnabled(true, { serverName: saved.hubServerName || undefined })
      .catch((err) => logAppError('update:resumeHubTrader', err));
  }
  if (saved.eaTrader) {
    await ensureEaTrader()
      .setEnabled(true, { serverName: saved.eaServerName || undefined })
      .catch((err) => logAppError('update:resumeEaTrader', err));
  }
}

ipcMain.handle('app:installUpdate', async (_event, { downloadUrl = '', fileName = '' } = {}) => {
  // ป้องกัน Order ค้างหลุดการควบคุม: บันทึกสถานะการเทรดและตั้งค่า Auto-Resume ทุกโปรไฟล์ลง ~/.telmenty ก่อนเริ่มติดตั้ง (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  try {
    ensureTradingEngine(activeTradingProfileId);
    for (const eng of tradingEngines.values()) {
      if (eng && typeof eng.prepareForUpdateSnapshot === 'function') {
        await eng.prepareForUpdateSnapshot();
      }
    }
  } catch { /* ignore */ }
  const res = await cloudClient.downloadReleaseToFile({
    downloadUrl,
    fileName,
    onProgress: (pct) => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send('app:updateProgress', { pct });
      }
    }
  });
  if (!res?.ok) return res;
  if (res.external && res.url) {
    await shell.openExternal(res.url);
    return { ok: true, external: true };
  }
  if (res.filePath) {
    const sendStage = (stage) => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send('app:updateProgress', { pct: 100, stage });
      }
    };
    sendStage('ดาวน์โหลดเสร็จแล้ว กำลังหยุด EA Server...');
    // ปิด Server ที่เปิดอยู่ (EA Telment / EA For You) อัตโนมัติก่อนเปิดไฟล์ติดตั้ง พร้อม Timeout 8 วินาทีกันค้างหน้า 100% (29 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
    const suspended = await Promise.race([
      suspendServersForUpdate().catch((err) => {
        logAppError('update:suspendServers', err);
        return { hubTrader: false, eaTrader: false };
      }),
      new Promise((resolve) => setTimeout(() => resolve({ hubTrader: false, eaTrader: false, timedOut: true }), 8000))
    ]);
    sendStage('กำลังเปิดไฟล์ติดตั้ง...');
    const openErr = await shell.openPath(res.filePath);
    if (openErr) {
      // เปิดไฟล์ติดตั้งไม่สำเร็จ → เปิด Server และ Timer Sync กลับคืนให้ทำงานต่อทันที
      if (suspended?.hubTrader || suspended?.eaTrader) {
        await resumeServersAfterUpdate().catch(() => {});
      }
      if (suspended?.eaPausedSync) {
        try { ensureEaTrader().start(); } catch { /* ignore */ }
      }
      return { ok: false, error: openErr };
    }
    allowAppQuit = true;
    setTimeout(() => app.quit(), 1200);
    return { ok: true, external: false, filePath: res.filePath };
  }
  return { ok: false, error: 'ไม่พบไฟล์ติดตั้ง' };
});

// โหลดรายการโมเดลที่ Sync ไว้ล่าสุดและตั้งเวลาอัปเดตอัตโนมัติทุก 10 นาทีเมื่อออนไลน์
app.whenReady().then(async () => {
  // โหลดรายการโปรไฟล์ทั้งหมดและเริ่ม Engine แยกต่อโปรไฟล์เพื่อให้เทรดพร้อมกันได้ทันที (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-19]
  const profStore = await readTradingProfilesStore().catch(() => ({ activeProfileId: 'default', profiles: [{ id: 'default' }] }));
  activeTradingProfileId = normalizeProfileId(profStore.activeProfileId || 'default');
  // เริ่มต้นเฉพาะโปรไฟล์หลัก (default) ตอนเปิดโปรแกรม เพื่อไม่ให้โปรไฟล์เสริมที่ยังไม่ตั้งค่าแอบเปิด MT5 รัวๆ เบื้องหลัง (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  ensureTradingEngine('default').ensureInitialized().catch((err) => logAppError('trading:init:default', err));
  await cloudClient.load().catch(() => {});
  resumeConfiguredProfileEngines(profStore).catch((err) => logAppError('trading:init:profiles', err));
  // เตรียม Python 3.12.8 + แพ็กเกจ MetaTrader5 อัตโนมัติเบื้องหลังสำหรับผู้ใช้ที่ไม่มี Python (14 ธ.ค. 2026 ผู้ใช้สั่ง)
  ensureMt5PythonReady(path.join(os.homedir(), '.telmenty', 'trading')).then((r) => {
    if (r?.ok && !r.alreadyReady && tradingEngine) {
      tradingEngine.refreshMt5Health().catch(() => {});
    }
  }).catch(() => {});

  // ต่ออายุ Session ทันทีตอนเปิดโปรแกรมหากมี Token ค้างอยู่ (กันหลุดหลัง Sleep/ข้ามวัน) (9 ธ.ค. 2026)
  if (cloudClient.getPublicState().hasToken) {
    await cloudClient.refreshSessionHeartbeat().catch(() => {});
  }
  if (cloudClient.getPublicState().unlocked) {
    syncLocalVaultToCloud().catch(() => {});
  }

  // ต่ออายุ Session ทันทีเมื่อเครื่องตื่นจาก Sleep/Hibernate กันหลุด Logout ระหว่างเทรดยาวๆ (15 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (powerMonitor && typeof powerMonitor.on === 'function') {
    powerMonitor.on('resume', () => {
      if (cloudClient?.getPublicState?.().hasToken) {
        cloudClient.refreshSessionHeartbeat().then((hb) => {
          if (hb?.ok) syncEngineWithCloudAuth();
        }).catch(() => {});
      }
    });
  }

  // Heartbeat ทุก 20s ซิงค์ระยะเวลาการใช้งาน (telmentyExpiresAt) และสิทธิ์ VIP Multi-Broker จาก DB แบบเรียลไทม์ (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  const hbTimer = setInterval(async () => {
    const prevPub = cloudClient.getPublicState();
    if (!prevPub.hasToken) return;
    const hb = await cloudClient.refreshSessionHeartbeat().catch(() => null);
    if (hb?.ok) {
      const nextPub = cloudClient.getPublicState();
      const metaChanged = prevPub.telmentyExpiresAt !== nextPub.telmentyExpiresAt
        || prevPub.canMultiBroker !== nextPub.canMultiBroker
        || prevPub.maxTradingAccounts !== nextPub.maxTradingAccounts
        || prevPub.tradingUnlocked !== nextPub.tradingUnlocked;
      if (nextPub.tradingUnlocked && (!prevPub.tradingUnlocked || (tradingEngine?.ledger?.autoEnabled && !tradingEngine?.loopActive))) {
        syncEngineWithCloudAuth();
      }
      if (metaChanged) {
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.isDestroyed()) w.webContents.send('cloud:stateChanged', nextPub);
        }
      }
    }
  }, 20_000);
  hbTimer.unref?.();
  appTimers.push(hbTimer);

  // เฝ้าตรวจเวลาหมดอายุการใช้งานทุก 1 วินาที (ทำงานแม้พับหน้าต่าง) — ครบเวลาปิดออเดอร์ทั้งหมดและเตะออกทันที (15 ธ.ค. 2026 ผู้ใช้สั่ง)
  const expiryWatchdog = setInterval(() => {
    const pub = cloudClient.getPublicState();
    if (!pub.hasToken || pub.isPrivileged) return;
    if (pub.telmentyExpiresAt > 0 && Date.now() >= pub.telmentyExpiresAt) {
      enforceAccountExpiryLogout().catch(() => {});
    }
  }, 1_000);
  expiryWatchdog.unref?.();
  appTimers.push(expiryWatchdog);

  const workerTimer = setInterval(() => {
    const st = cloudClient.getPublicState();
    if (!st.loggedIn || !st.localWorkerEnabled) return;
    cloudClient.pollAndRunLocalWorkerOnce(async (jobPayload) => {
      const entries = await readKeyVault().catch(() => []);
      const localRec = entries.find((e) => ['ollama', 'lmstudio', 'localai'].includes(String(e.provider || '').toLowerCase()));
      if (!localRec) throw new Error('No local AI provider configured');
      const key = decryptSecret(localRec);
      const res = await callProviderApi(localRec, key, jobPayload?.messages || [], jobPayload?.systemPrompt || '');
      return res?.text || '';
    }).catch(() => {});
  }, 8_000);
  workerTimer.unref?.();
  appTimers.push(workerTimer);

  // เริ่ม Loop หมวดจัดการ Order (ส่ง P&L ขึ้นเว็บ + รับคำสั่งจากเว็บ) หลังโหลด Ledger/Session เสร็จ (11 ธ.ค. 2026)
  scheduleOrderManagerSync(5000);
  // เปิดโหมด Hub ค้างไว้ก่อนปิดเครื่อง/รีสตาร์ท → กลับมาเป็น Server ต่อเอง
  ensureHubTrader().start();
  ensureEaTrader().start();
  // หากเพิ่งปิด Server อัตโนมัติเพื่ออัปเดตโปรแกรม → เปิด EA Telment / EA For You กลับอัตโนมัติ (21 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-19]
  resumeServersAfterUpdate().catch((err) => logAppError('update:resumeServers', err));
  try {
    const raw = await fs.readFile(HUB_DYNAMIC_FILE, 'utf8');
    const saved = JSON.parse(raw);
    if (Array.isArray(saved.openrouterFreeModels) && saved.openrouterFreeModels.length > 0) {
      PROVIDER_ENDPOINTS.openrouter.fallbackModels = saved.openrouterFreeModels;
    }
  } catch {
    // ยังไม่มีไฟล์ cache
  }

  const hubTimer = setInterval(() => {
    syncFreeModelsHub({
      hubFile: HUB_DYNAMIC_FILE,
      PROVIDER_ENDPOINTS,
      readKeyVault,
      decryptSecret,
      callProviderApi
    }).catch(() => {});
  }, 10 * 60 * 1000);
  hubTimer.unref?.();
  appTimers.push(hubTimer);

  // Memory Watchdog: ตรวจการใช้ RAM ทุก 60 วินาที หาก RSS > 1.2GB หรือ Heap > 650MB ให้เคลียร์ log buffers และบันทึกเตือน (26 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง — Round 5) [RULE-17, RULE-19]
  const memWatchdog = setInterval(() => {
    try {
      const mem = process.memoryUsage();
      const rssMb = Math.round(mem.rss / (1024 * 1024));
      const heapMb = Math.round(mem.heapUsed / (1024 * 1024));
      if (rssMb > 1200 || heapMb > 650) {
        if (webTesterLogs) {
          webTesterLogs.consoleErrors.splice(0, Math.max(0, webTesterLogs.consoleErrors.length - 20));
          webTesterLogs.networkErrors.splice(0, Math.max(0, webTesterLogs.networkErrors.length - 20));
        }
        for (const svc of backgroundServices.values()) {
          if (Array.isArray(svc.logs) && svc.logs.length > 50) {
            svc.logs.splice(0, svc.logs.length - 50);
          }
        }
        if (typeof global.gc === 'function') global.gc();
        logTrace('memory:watchdog', { rssMb, heapMb, action: 'trimmed_buffers' });
        logAppError('memory:watchdog', `High memory usage detected (RSS=${rssMb}MB, Heap=${heapMb}MB) — buffers trimmed`);
      }
    } catch { /* ignore */ }
  }, 60 * 1000);
  memWatchdog.unref?.();
  appTimers.push(memWatchdog);
});
