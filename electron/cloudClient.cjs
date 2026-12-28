// Service Layer: เชื่อมต่อ Telment Cloud Server (Login, 1-Key Gate, AI Proxy, Local AI Worker Pull, Role-Based Masking)
// บันทึก Session Token เข้ารหัสผ่าน Electron safeStorage ลงใน ~/.telmenty (2 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-4, RULE-17, RULE-19]
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');

function isPrivilegedRole(role) {
  const r = String(role || '').toUpperCase().trim();
  return r === 'ADMIN' || r === 'SUPERADMIN';
}

function normalizeServerUrl(url) {
  const clean = String(url || 'https://telment-platform.pages.dev').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(clean)) {
    throw new Error('Server URL ต้องขึ้นต้นด้วย http:// หรือ https://');
  }
  return clean;
}

// ต่ออายุ Token ล่วงหน้าเมื่อเหลืออายุจริงน้อยกว่า 4 ชม. (Token Server อายุ 8 ชม. → ต่อทุก ~4 ชม. มีโอกาส Retry เหลือเฟือ) (15 ธ.ค. 2026 ผู้ใช้สั่ง)
const TOKEN_REFRESH_AHEAD_MS = 4 * 3600_000;
// Route ฝั่ง Auth ที่ห้ามวนกลับมา Refresh อัตโนมัติเมื่อเจอ 401 (กัน Loop และกัน Login ผิดรหัสไปต่ออายุ Token เก่า)
const AUTH_ROUTES_NO_AUTO_REFRESH = new Set(['/api/agent/auth/login', '/api/agent/auth/refresh', '/api/agent/auth/exchange']);
// Code ที่ /refresh ตอบกลับแล้วถือว่า Session ตายจริง ต้อง Login ใหม่ (เพิ่ม ACCOUNT_EXPIRED 15 ธ.ค. 2026 ผู้ใช้สั่ง)
const HARD_REFRESH_REJECT_CODES = new Set(['INVALID_TOKEN', 'UNAUTHORIZED', 'SESSION_REVOKED', 'SESSION_REVOKED_OTHER_DEVICE', 'TELMENTY_ACCESS_DENIED', 'ACCOUNT_EXPIRED']);

function createCloudClient({ dataRoot, safeStorage, onSessionRevoked }) {
  const authFile = path.join(dataRoot, 'cloud-auth.enc.json');
  const deviceFile = path.join(dataRoot, 'device-id.json');
  let cachedDevice = null;
  let state = {
    serverUrl: 'https://telment-platform.pages.dev',
    token: '',
    expiresAt: 0,
    telmentyExpiresAt: 0,
    canMultiBroker: false,
    maxTradingAccounts: 1,
    user: null,
    hasSubmittedKey: false,
    ownKeys: [],
    poolKeys: [],
    localWorkerEnabled: false,
    lastProxyTelemetry: null,
    revokedReason: ''
  };

  async function getDeviceIdentity() {
    if (cachedDevice) return cachedDevice;
    try {
      const raw = await fs.readFile(deviceFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed?.deviceId) {
        cachedDevice = { deviceId: String(parsed.deviceId), deviceName: os.hostname() || 'Desktop' };
        return cachedDevice;
      }
    } catch {
      // สร้าง deviceId ประจำเครื่องครั้งแรก
    }
    const created = { deviceId: crypto.randomUUID(), deviceName: os.hostname() || 'Desktop' };
    await fs.mkdir(dataRoot, { recursive: true });
    await fs.writeFile(deviceFile, JSON.stringify(created, null, 2), 'utf8').catch(() => {});
    cachedDevice = created;
    return created;
  }

  function encryptToken(plain) {
    if (!plain) return '';
    if (safeStorage?.isEncryptionAvailable?.()) {
      return `safe:${safeStorage.encryptString(plain).toString('base64')}`;
    }
    return `b64:${Buffer.from(plain, 'utf8').toString('base64')}`;
  }

  function decryptToken(stored) {
    if (!stored) return '';
    if (stored.startsWith('safe:') && safeStorage?.isEncryptionAvailable?.()) {
      return safeStorage.decryptString(Buffer.from(stored.slice(5), 'base64'));
    }
    if (stored.startsWith('b64:')) {
      return Buffer.from(stored.slice(4), 'base64').toString('utf8');
    }
    return '';
  }

  async function save() {
    const payload = {
      serverUrl: state.serverUrl,
      tokenEnc: encryptToken(state.token),
      expiresAt: state.expiresAt,
      telmentyExpiresAt: Number(state.telmentyExpiresAt || 0),
      canMultiBroker: Boolean(state.canMultiBroker),
      maxTradingAccounts: Math.max(1, Number(state.maxTradingAccounts || 1)),
      user: state.user,
      hasSubmittedKey: state.hasSubmittedKey,
      ownKeys: state.ownKeys,
      poolKeys: state.poolKeys,
      localWorkerEnabled: state.localWorkerEnabled
    };
    await fs.mkdir(dataRoot, { recursive: true });
    await fs.writeFile(authFile, JSON.stringify(payload, null, 2), 'utf8');
  }

  async function load() {
    try {
      const raw = await fs.readFile(authFile, 'utf8');
      const parsed = JSON.parse(raw);
      const token = decryptToken(parsed.tokenEnc || '');
      // คง Token และ User ไว้เสมอแม้ expiresAt ผ่านไปแล้ว (เช่น หลัง Sleep/เปิดเครื่องใหม่) เพื่อให้ Heartbeat ต่ออายุอัตโนมัติได้ (9 ธ.ค. 2026) [RULE-17]
      const hasSession = Boolean(token && parsed.user?.id);
      state = {
        serverUrl: parsed.serverUrl || 'https://telment-platform.pages.dev',
        token: hasSession ? token : '',
        expiresAt: hasSession ? Number(parsed.expiresAt || 0) : 0,
        telmentyExpiresAt: hasSession ? Number(parsed.telmentyExpiresAt ?? parsed.user?.telmentyExpiresAt ?? 0) : 0,
        canMultiBroker: hasSession ? Boolean(parsed.canMultiBroker ?? parsed.user?.canMultiBroker ?? false) : false,
        maxTradingAccounts: hasSession ? Math.max(1, Number(parsed.maxTradingAccounts ?? parsed.user?.maxTradingAccounts ?? 1)) : 1,
        user: hasSession ? parsed.user : null,
        hasSubmittedKey: Boolean(hasSession && parsed.hasSubmittedKey),
        ownKeys: hasSession && Array.isArray(parsed.ownKeys) ? parsed.ownKeys : [],
        poolKeys: hasSession && Array.isArray(parsed.poolKeys) ? parsed.poolKeys : [],
        localWorkerEnabled: Boolean(parsed.localWorkerEnabled),
        lastProxyTelemetry: null,
        revokedReason: ''
      };
    } catch {
      // ยังไม่เคย Login
    }
    return getPublicState();
  }

  function getPublicState() {
    const hasToken = Boolean(state.token && state.user?.id);
    const role = String(state.user?.role || 'USER').toUpperCase();
    const privileged = isPrivilegedRole(role);
    const telmentyExpiresAt = privileged ? 0 : Number(state.telmentyExpiresAt ?? state.user?.telmentyExpiresAt ?? 0);
    const canMultiBroker = privileged ? true : Boolean(state.canMultiBroker ?? state.user?.canMultiBroker ?? false);
    const maxTradingAccounts = privileged
      ? Math.max(10, Number(state.maxTradingAccounts ?? state.user?.maxTradingAccounts ?? 10))
      : Math.max(1, Number(state.maxTradingAccounts ?? state.user?.maxTradingAccounts ?? 1));
    const accountExpired = Boolean(!privileged && telmentyExpiresAt > 0 && Date.now() >= telmentyExpiresAt);
    const loggedIn = Boolean(hasToken && state.expiresAt > Date.now() && !accountExpired);
    // สมาชิกที่ Login แล้วสามารถใช้งานระบบเทรดอัตโนมัติ (ผ่าน API Pool กลาง) ได้ทันทีโดยไม่ต้องใส่ API Key ส่วนตัว
    // ส่วน Telmenty Agentic AI Chat ยังคงต้องใส่ API Key ของตนเอง (หรือ Local Worker / สิทธิ์ Admin) (15 ธ.ค. 2026 max-nakorn)
    const tradingUnlocked = loggedIn;
    const chatUnlocked = loggedIn && (state.hasSubmittedKey || state.localWorkerEnabled || privileged);
    const unlocked = chatUnlocked;
    return {
      hasToken,
      loggedIn,
      unlocked,
      tradingUnlocked,
      chatUnlocked,
      telmentyExpiresAt,
      canMultiBroker,
      maxTradingAccounts,
      accountExpired,
      serverUrl: state.serverUrl,
      user: loggedIn ? state.user : null,
      role: loggedIn ? role : 'GUEST',
      isPrivileged: privileged,
      hasSubmittedKey: Boolean(state.hasSubmittedKey),
      ownKeys: Array.isArray(state.ownKeys) ? state.ownKeys : [],
      // เฉพาะ ADMIN / SUPERADMIN เท่านั้นที่เห็น API Key ทั้งหมดใน Pool ส่วนกลาง (2 ธ.ค. ผู้ใช้สั่ง)
      poolKeys: privileged && Array.isArray(state.poolKeys) ? state.poolKeys : [],
      localWorkerEnabled: Boolean(state.localWorkerEnabled),
      revokedReason: state.revokedReason || '',
      // เฉพาะ ADMIN / SUPERADMIN เท่านั้นที่เห็นว่า Proxy ใช้ Key/Provider/Model ใด
      lastProxyTelemetry: privileged ? state.lastProxyTelemetry : null
    };
  }

const AUTH_REQUEST_TIMEOUT_MS = 15_000;

  async function apiFetch(routePath, { method = 'GET', body = null, skipRevokeOn401 = false } = {}) {
    const url = `${normalizeServerUrl(state.serverUrl)}${routePath}`;
    const headers = { 'Content-Type': 'application/json' };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    // กำหนด Timeout 15 วินาทีป้องกันการค้างของ Request ที่อาจทำให้ Heartbeat และ Refresh Token หยุดทำงานถาวร (14 ธ.ค. 2026 max-nakorn)
    const resp = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(AUTH_REQUEST_TIMEOUT_MS)
        : undefined
    });
    const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));

    // ต่ออายุ Session อัตโนมัติ (Sliding Expiration) เมื่อ Server ยืนยันว่า Token ยังใช้งานได้ (9 ธ.ค. 2026)
    if (resp.ok && data?.ok && state.token) {
      const nextExp = Number(data.expiresAt || 0);
      if (routePath === '/api/agent/auth/me') {
        const refreshedExp = Math.max(nextExp, Date.now() + 12 * 3600_000);
        const prevTelExp = Number(state.telmentyExpiresAt || 0);
        const prevMulti = Boolean(state.canMultiBroker);
        const prevMaxAcc = Number(state.maxTradingAccounts || 1);
        const expChanged = refreshedExp > state.expiresAt || state.expiresAt <= Date.now();
        state.expiresAt = refreshedExp;
        state.revokedReason = '';
        if (typeof data.telmentyExpiresAt === 'number') state.telmentyExpiresAt = Number(data.telmentyExpiresAt || 0);
        else if (typeof data.user?.telmentyExpiresAt === 'number') state.telmentyExpiresAt = Number(data.user.telmentyExpiresAt || 0);
        if (typeof data.canMultiBroker === 'boolean') state.canMultiBroker = data.canMultiBroker;
        else if (typeof data.user?.canMultiBroker === 'boolean') state.canMultiBroker = data.user.canMultiBroker;
        if (typeof data.maxTradingAccounts === 'number') state.maxTradingAccounts = Math.max(1, Number(data.maxTradingAccounts || 1));
        else if (typeof data.user?.maxTradingAccounts === 'number') state.maxTradingAccounts = Math.max(1, Number(data.user.maxTradingAccounts || 1));
        if (typeof data.hasSubmittedKey === 'boolean') state.hasSubmittedKey = data.hasSubmittedKey;
        if (Array.isArray(data.ownKeys)) state.ownKeys = data.ownKeys;
        if (Array.isArray(data.poolKeys)) state.poolKeys = data.poolKeys;
        const metaChanged = prevTelExp !== state.telmentyExpiresAt || prevMulti !== state.canMultiBroker || prevMaxAcc !== state.maxTradingAccounts;
        if (expChanged || metaChanged) await save().catch(() => {});
      } else if (nextExp > state.expiresAt) {
        state.expiresAt = nextExp;
        await save().catch(() => {});
      }
    }

    if (resp.status === 401 && state.token && !skipRevokeOn401) {
      // ตรวจสอบรหัสปฏิเสธสิทธิ์จริงจาก Server เท่านั้น ห้ามเตะ Logout จาก 401/403 ที่ไม่มี JSON code (เช่น Cloudflare/Proxy error) (15 ธ.ค. 2026 ผู้ใช้สั่ง)
      const isHardAuthReject = (resObj) => {
        if (!resObj || resObj.ok) return false;
        const code = String(resObj.code || '').toUpperCase();
        return Boolean(code) && HARD_REFRESH_REJECT_CODES.has(code);
      };

      // ลองต่ออายุ Token ก่อนทุกครั้งเมื่อเจอ 401 จาก Token ครบ 8 ชม.
      if (!AUTH_ROUTES_NO_AUTO_REFRESH.has(routePath)) {
        const ref = await refreshToken().catch(() => ({ ok: false, hard: false, transient: true }));
        if (ref.ok) {
          return apiFetch(routePath, { method, body, skipRevokeOn401: true }).then((retry) => {
            if (retry && typeof retry === 'object') delete retry._httpStatus;
            return retry;
          });
        }
        if (ref.hard) {
          await revokeLocalSession(ref.error || data?.error);
          return data;
        }
        // กรณี Server ตอบ 429/5xx หรือเน็ตสะดุดชั่วคราว ห้ามล้าง Session และห้ามไหลไปเช็ค /me ที่จะคืน 401 ซ้ำ (14 ธ.ค. 2026 max-nakorn)
        if (!ref.notFound) {
          return { ok: false, transient: true, code: 'REFRESH_TRANSIENT', error: ref.error || 'ต่ออายุ Session ชั่วคราวไม่สำเร็จ รอรอบถัดไป' };
        }
        // เฉพาะกรณี Server เก่ายังไม่มี /refresh (404) จึงค่อยตรวจ /me แบบเดิม
      }

      let confirmedRevoked = false;
      try {
        if (routePath !== '/api/agent/auth/me') {
          const check = await apiFetch('/api/agent/auth/me', { skipRevokeOn401: true });
          confirmedRevoked = isHardAuthReject(check);
        } else {
          await new Promise((r) => setTimeout(r, 800));
          const recheck = await apiFetch('/api/agent/auth/me', { skipRevokeOn401: true });
          confirmedRevoked = isHardAuthReject(recheck);
        }
      } catch {
        confirmedRevoked = false; // หากเน็ตสะดุดชั่วคราว อย่าเพิ่งล้าง Token ทิ้ง
      }

      if (confirmedRevoked) {
        await revokeLocalSession(data?.error);
      }
    }
    if (skipRevokeOn401 && data && typeof data === 'object') {
      data._httpStatus = resp.status;
    }
    return data;
  }

  /** ล้าง Session ในเครื่อง (เหมือน Logout) เมื่อ Server ยืนยันแล้วว่า Session ใช้ไม่ได้จริง แล้วแจ้ง main.cjs ให้พัก Trading Loop */
  async function revokeLocalSession(reason) {
    if (!state.token) return;
    state.token = '';
    state.user = null;
    state.expiresAt = 0;
    state.revokedReason = reason || 'Session หมดอายุหรือถูกเชื่อมต่อจากเครื่องอื่นแล้ว';
    await save().catch(() => {});
    if (typeof onSessionRevoked === 'function') {
      onSessionRevoked(state.revokedReason, getPublicState());
    }
  }

  /** อ่านวันหมดอายุจริงที่ Server ฝังไว้ใน Token รูปแบบ <userId>.<expiresAtMs>.<sessionId>.<sig> (0 = อ่านไม่ได้) */
  function readTokenExpiry(token) {
    const parts = String(token || '').split('.');
    if (parts.length !== 4) return 0;
    const exp = Number(parts[1]);
    return Number.isFinite(exp) ? exp : 0;
  }

  /**
   * ต่ออายุ Bearer Token จริงผ่าน POST /api/agent/auth/refresh (ใช้ sessionId เดิม ไม่เตะเครื่องอื่น)
   * ปัญหาเดิม : Server ออก Token อายุ 8 ชม. ตายตัว ส่วน "Sliding" ฝั่ง Desktop แค่ยืดตัวเลขในเครื่อง
   *             ครบ 8 ชม. = 401 → ล้าง Token → หยุดเทรดจนกว่าจะ Login ใหม่ (ช่วงว่าง 3–10 ชม. ใน agent_trade_orders)
   * คืนค่า { ok } เมื่อได้ Token ใหม่, { hard: true } เมื่อ Server ปฏิเสธจริง (ถูกตัด/เครื่องอื่น/หมดเกิน 7 วัน)
   * (11 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-19]
   */
  let refreshInFlight = null;
  async function refreshToken() {
    if (!state.token) return { ok: false, hard: false };
    if (refreshInFlight) return refreshInFlight;
    const tokenAtStart = state.token;
    refreshInFlight = (async () => {
      // ลองต่ออายุสูงสุด 2 ครั้งกรณีเน็ตสะดุดหรือ Server ตอบ 5xx ชั่วคราว (14 ธ.ค. 2026 max-nakorn)
      let lastRes = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          lastRes = await apiFetch('/api/agent/auth/refresh', { method: 'POST', body: {}, skipRevokeOn401: true });
        } catch (err) {
          lastRes = { ok: false, _httpStatus: 0, error: err?.message || 'Network error' };
        }
        const st = Number(lastRes?._httpStatus || 0);
        if (lastRes?.ok && lastRes.token && readTokenExpiry(lastRes.token) > Date.now()) {
          // กันกรณีผู้ใช้ Logout/Login ใหม่ระหว่างรอ: เขียนทับเฉพาะเมื่อยังเป็น Token ชุดเดิม
          if (state.token !== tokenAtStart) return { ok: true };
          state.token = String(lastRes.token);
          // ใช้อายุจริงของ Token ใหม่เป็นหลัก ป้องกัน state.expiresAt คลาดเคลื่อนจากค่าเดิม (14 ธ.ค. 2026 max-nakorn)
          state.expiresAt = Math.max(Number(lastRes.expiresAt || 0), readTokenExpiry(lastRes.token));
          if (typeof lastRes.telmentyExpiresAt === 'number') state.telmentyExpiresAt = Number(lastRes.telmentyExpiresAt || 0);
          state.revokedReason = '';
          await save().catch(() => {});
          return { ok: true };
        }
        const code = String(lastRes?.code || '').toUpperCase();
        const hard = (st === 401 || st === 403) && HARD_REFRESH_REJECT_CODES.has(code);
        if (hard || st === 404) {
          return { ok: false, hard, notFound: st === 404, error: lastRes?.error || '' };
        }
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 800));
        }
      }
      return { ok: false, hard: false, transient: true, error: lastRes?.error || '' };
    })().catch((err) => ({ ok: false, hard: false, transient: true, error: err?.message || '' })).finally(() => {
      refreshInFlight = null;
    });
    return refreshInFlight;
  }

  async function login({ serverUrl, username, password }) {
    state.serverUrl = normalizeServerUrl(serverUrl || state.serverUrl);
    const dev = await getDeviceIdentity();
    const data = await apiFetch('/api/agent/auth/login', {
      method: 'POST',
      body: { username, password, deviceId: dev.deviceId, deviceName: dev.deviceName }
    });
    if (!data?.ok) return data;
    state.token = String(data.token || '');
    state.expiresAt = Number(data.expiresAt || 0);
    state.telmentyExpiresAt = Number(data.telmentyExpiresAt ?? data.user?.telmentyExpiresAt ?? 0);
    state.user = data.user || null;
    state.hasSubmittedKey = Boolean(data.hasSubmittedKey);
    state.ownKeys = Array.isArray(data.ownKeys) ? data.ownKeys : [];
    state.poolKeys = Array.isArray(data.poolKeys) ? data.poolKeys : [];
    state.lastProxyTelemetry = null;
    state.revokedReason = '';
    await save();
    return { ok: true, state: getPublicState() };
  }

  async function logout() {
    state.token = '';
    state.expiresAt = 0;
    state.user = null;
    state.hasSubmittedKey = false;
    state.ownKeys = [];
    state.poolKeys = [];
    state.lastProxyTelemetry = null;
    await save();
    return { ok: true, state: getPublicState() };
  }

  async function listKeys() {
    if (!state.token) return { ok: false, error: 'กรุณา Login ก่อน' };
    const data = await apiFetch('/api/agent/keys');
    if (data?.ok) {
      state.hasSubmittedKey = Boolean(data.hasSubmittedKey);
      state.ownKeys = Array.isArray(data.ownKeys) ? data.ownKeys : [];
      state.poolKeys = Array.isArray(data.poolKeys) ? data.poolKeys : [];
      await save().catch(() => {});
    }
    return { ...data, state: getPublicState() };
  }

  async function submitKey({ providerId, modelId, apiKey }) {
    if (!state.token) return { ok: false, error: 'กรุณา Login ก่อน' };
    const data = await apiFetch('/api/agent/keys', {
      method: 'POST',
      body: { providerId, modelId, apiKey }
    });
    if (data?.ok) {
      state.hasSubmittedKey = Boolean(data.hasSubmittedKey);
      state.ownKeys = Array.isArray(data.ownKeys) ? data.ownKeys : [];
      state.poolKeys = Array.isArray(data.poolKeys) ? data.poolKeys : [];
      await save().catch(() => {});
    }
    return { ...data, state: getPublicState() };
  }

  async function deleteKey(keyId) {
    if (!state.token) return { ok: false, error: 'กรุณา Login ก่อน' };
    const data = await apiFetch('/api/agent/keys', {
      method: 'DELETE',
      body: { keyId }
    });
    if (data?.ok) {
      state.hasSubmittedKey = Boolean(data.hasSubmittedKey);
      state.ownKeys = Array.isArray(data.ownKeys) ? data.ownKeys : [];
      state.poolKeys = Array.isArray(data.poolKeys) ? data.poolKeys : [];
      await save().catch(() => {});
    }
    return { ...data, state: getPublicState() };
  }

  async function setLocalWorkerEnabled(enabled) {
    state.localWorkerEnabled = Boolean(enabled);
    await save();
    return { ok: true, state: getPublicState() };
  }

  // แคชฝั่ง Client ระยะสั้น + รองรับ cacheKey/marketId/cacheTtlMs ส่งไปเช็ค Timestamp บน DB กลาง (15 ธ.ค. 2026 ผู้ใช้สั่ง)
  const localProxyCache = new Map();
  async function callAiProxy({ messages, systemPrompt = '', purpose = 'AGENT_CHAT', cacheKey = '', marketId = '', cacheTtlMs = 0 }) {
    if (!state.token) return { ok: false, error: 'ยังไม่ได้ Login เข้าสู่ Telment Cloud' };
    const isTrading = String(purpose || '').toUpperCase().startsWith('TRADING_');
    const effKey = isTrading ? (cacheKey || `${String(purpose).toUpperCase()}::${String(marketId || 'GLOBAL').toUpperCase()}`) : '';
    if (effKey) {
      const hit = localProxyCache.get(effKey);
      if (hit && hit.expiresAt > Date.now()) {
        return { ok: true, content: hit.content, cached: true, cachedAt: hit.cachedAt, expiresAt: hit.expiresAt, source: 'LOCAL_MEM_CACHE' };
      }
    }
    const data = await apiFetch('/api/agent/ai/proxy', {
      method: 'POST',
      body: {
        messages,
        systemPrompt,
        purpose,
        hasLocalWorker: state.localWorkerEnabled,
        cacheKey: effKey || undefined,
        marketId: marketId || undefined,
        cacheTtlMs: cacheTtlMs > 0 ? cacheTtlMs : undefined
      }
    });
    if (data?.ok && effKey && data.content) {
      const exp = Number(data.expiresAt || 0) > Date.now()
        ? Number(data.expiresAt)
        : Date.now() + Math.max(3000, Number(cacheTtlMs || 15_000));
      localProxyCache.set(effKey, {
        content: data.content,
        cachedAt: Number(data.cachedAt || Date.now()),
        expiresAt: exp
      });
    }
    if (data?.ok && isPrivilegedRole(state.user?.role) && data.telemetry) {
      state.lastProxyTelemetry = { ...data.telemetry, purpose, at: new Date().toISOString() };
    }
    return data;
  }

  async function pollAndRunLocalWorkerOnce(localAiRunner) {
    if (!state.token || !state.localWorkerEnabled || typeof localAiRunner !== 'function') return null;
    const pollRes = await apiFetch('/api/agent/local-worker/poll', { method: 'POST', body: {} }).catch(() => null);
    if (!pollRes?.ok || !pollRes?.job) return null;
    const job = pollRes.job;
    try {
      const output = await localAiRunner(job.payload);
      await apiFetch('/api/agent/local-worker/complete', {
        method: 'POST',
        body: { jobId: job.id, ok: true, result: { content: output } }
      }).catch(() => {});
      return { ok: true, jobId: job.id };
    } catch (err) {
      await apiFetch('/api/agent/local-worker/complete', {
        method: 'POST',
        body: { jobId: job.id, ok: false, result: { error: err?.message || String(err) } }
      }).catch(() => {});
      return { ok: false, jobId: job.id };
    }
  }

  async function loginViaWebBrowser({ serverUrl, openExternalFn, onStateChanged } = {}) {
    state.serverUrl = normalizeServerUrl(serverUrl || state.serverUrl);
    const nonce = crypto.randomBytes(16).toString('hex');

    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        try { srv.close(); } catch {}
        resolve(res);
      };

      const srv = http.createServer(async (req, res) => {
        try {
          const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
          if (reqUrl.pathname !== '/callback') {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
          const code = String(reqUrl.searchParams.get('code') || '').trim();
          const retState = String(reqUrl.searchParams.get('state') || '').trim();
          if (!code || retState !== nonce) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<h2>Invalid login state</h2>');
            finish({ ok: false, error: 'State ไม่ตรงกัน (CSRF Check Failed)' });
            return;
          }
          const dev = await getDeviceIdentity();
          const exRes = await apiFetch('/api/agent/auth/exchange', {
            method: 'POST',
            body: { code, state: retState, deviceId: dev.deviceId, deviceName: dev.deviceName }
          });
          if (!exRes?.ok) {
            res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<h2>Login failed</h2><p>${String(exRes?.error || '')}</p>`);
            finish({ ok: false, error: exRes?.error || 'Exchange code failed' });
            return;
          }
          state.token = String(exRes.token || '');
          state.expiresAt = Number(exRes.expiresAt || 0);
          state.telmentyExpiresAt = Number(exRes.telmentyExpiresAt ?? exRes.user?.telmentyExpiresAt ?? 0);
          state.user = exRes.user || null;
          state.hasSubmittedKey = Boolean(exRes.hasSubmittedKey);
          state.ownKeys = Array.isArray(exRes.ownKeys) ? exRes.ownKeys : [];
          state.poolKeys = Array.isArray(exRes.poolKeys) ? exRes.poolKeys : [];
          state.lastProxyTelemetry = null;
          await save();
          const pub = getPublicState();
          if (typeof onStateChanged === 'function') onStateChanged(pub);

          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><html><body style="font-family:sans-serif;background:#0f172a;color:#e2e8f0;display:grid;place-items:center;height:100vh;margin:0;"><div style="text-align:center;"><h2>✅ เข้าสู่ระบบ Telmenty Agent AI สำเร็จ</h2><p>คุณสามารถปิดหน้าต่างนี้และกลับไปใช้งานโปรแกรมได้เลย</p></div></body></html>');
          finish({ ok: true, state: pub });
        } catch (err) {
          res.writeHead(500);
          res.end('Internal Error');
          finish({ ok: false, error: err?.message || 'Web callback error' });
        }
      });

      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        const port = addr && typeof addr === 'object' ? addr.port : 0;
        if (!port) {
          finish({ ok: false, error: 'ไม่สามารถเปิด Local Callback Port ได้' });
          return;
        }
        const authUrl = `${state.serverUrl}/auth/desktop-callback?desktop_port=${port}&state=${encodeURIComponent(nonce)}`;
        if (typeof openExternalFn === 'function') {
          openExternalFn(authUrl);
        }
        timer = setTimeout(() => {
          finish({ ok: false, error: 'หมดเวลารอการ Login ผ่านเว็บ (Timeout 3 นาที)' });
        }, 180_000);
      });

      srv.on('error', (err) => {
        finish({ ok: false, error: err?.message || 'Loopback server error' });
      });
    });
  }

  let heartbeatInFlight = null;
  async function refreshSessionHeartbeat() {
    if (!state.token) return null;
    if (heartbeatInFlight) return heartbeatInFlight;
    heartbeatInFlight = (async () => {
      // ต่ออายุ Token จริงก่อนหมด (หรือหลังเครื่อง Sleep จนหมดไปแล้วแต่ยังไม่เกิน 7 วัน) แล้วค่อยเช็ค /me (15 ธ.ค. 2026 ผู้ใช้สั่ง)
      const realExp = readTokenExpiry(state.token);
      if (realExp && realExp - Date.now() < TOKEN_REFRESH_AHEAD_MS) {
        const ref = await refreshToken().catch(() => ({ ok: false, hard: false, transient: true }));
        if (ref.hard) {
          await revokeLocalSession(ref.error);
          return { ok: false, error: ref.error || 'Session ถูกยกเลิก' };
        }
        // ปัญหาเดิม: หาก refreshToken พลาดชั่วคราว (เน็ตหลุด/429/5xx) แล้วไหลลงไปยิง /me ด้วย Token เก่า จะโดน 401 แล้วเตะ Logout ทันที
        // กฎใหม่: ห้ามไหลลงไป /me เด็ดขาด คง Session + Trading Loop ไว้แล้วรอรอบ Heartbeat ถัดไป (15 ธ.ค. 2026 ผู้ใช้สั่ง)
        if (!ref.ok) {
          return { ok: false, transient: true, code: 'REFRESH_TRANSIENT', error: ref.error || 'ต่ออายุ Session ชั่วคราวไม่สำเร็จ รอรอบถัดไป' };
        }
      }
      return apiFetch('/api/agent/auth/me');
    })().finally(() => {
      heartbeatInFlight = null;
    });
    return heartbeatInFlight;
  }

  async function fetchBrain() {
    if (!state.token) return { ok: false, error: 'กรุณา Login ก่อน' };
    return apiFetch('/api/agent/brain');
  }

  async function recordBrainOutcome({ marketId, planId, sessionWindow = 'GLOBAL', pnlUsd = 0, closedMs = Date.now() }) {
    if (!state.token) return { ok: false, error: 'กรุณา Login ก่อน' };
    return apiFetch('/api/agent/brain', {
      method: 'POST',
      body: { action: 'record', marketId, planId, sessionWindow, pnlUsd, closedMs }
    });
  }

  async function seedBrain(buckets) {
    if (!state.token || !buckets || typeof buckets !== 'object') return { ok: false };
    return apiFetch('/api/agent/brain', {
      method: 'POST',
      body: { action: 'seed', buckets }
    });
  }

  /**
   * บันทึกประวัติทุก Order (แพ้/ชนะ) ลง Cloud D1 แยกตามคู่เงิน พร้อม Score และหลักการที่ใช้ (7 ธ.ค. 2026 ผู้ใช้สั่ง)
   */
  async function recordTradeOrder(order) {
    if (!state.token || !order || !order.marketId) return { ok: false };
    const dev = await getDeviceIdentity().catch(() => ({ deviceId: '' }));
    const serverId = String(order.serverId || dev.deviceId || 'hub-main').trim().slice(0, 64) || 'hub-main';
    return apiFetch('/api/agent/trades', {
      method: 'POST',
      body: { ...order, deviceId: dev.deviceId || '', serverId, appVersion: String(order.appVersion || '') }
    });
  }

  async function listTradeOrders({ marketId = '', limit = 200 } = {}) {
    if (!state.token) return { ok: false, orders: [], byMarket: {} };
    const q = new URLSearchParams();
    if (marketId) q.set('marketId', String(marketId).toUpperCase());
    q.set('limit', String(limit));
    return apiFetch(`/api/agent/trades?${q.toString()}`);
  }

  /**
   * หมวดจัดการ Order: ส่ง Snapshot ไม้ + P&L ขึ้นเว็บ และรับคำสั่งที่ค้างของ "เครื่องนี้ + บัญชีนี้" กลับมาในรอบเดียว
   * (ลดจำนวน Request ไม่ให้ชน Rate Limit) (11 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
   */
  async function syncOrderManager({ category = 'AUTO', snapshot = null, appVersion = '' } = {}) {
    if (!state.token) return { ok: false, commands: [] };
    const dev = await getDeviceIdentity().catch(() => ({ deviceId: '', deviceName: '' }));
    if (!dev.deviceId) return { ok: false, commands: [] };
    return apiFetch('/api/agent/order-manager/sync', {
      method: 'POST',
      body: { deviceId: dev.deviceId, deviceName: dev.deviceName || '', category, snapshot, appVersion }
    });
  }

  /** ส่งสรุป MT5 Deal History รายวันขึ้นตาราง D1 agent_mt5_daily_pnl สำหรับปฏิทิน P&L Calendar (21 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-25] */
  async function syncMt5DailyPnl({ targetUserId = '', mt5Login = '', mt5Server = '', currency = 'USD', days = [] } = {}) {
    if (!state.token || !mt5Login || !Array.isArray(days) || days.length === 0) return { ok: false };
    return apiFetch('/api/agent/mt5-daily-pnl', {
      method: 'POST',
      body: { targetUserId, mt5Login: String(mt5Login), mt5Server: String(mt5Server || ''), currency: String(currency || 'USD'), days }
    });
  }

  /**
   * ส่ง Error Log ของโปรแกรมขึ้น D1 ตาราง app_error_logs (22 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-25]
   * ต้อง Login แล้วเท่านั้น ถ้ายังไม่ Login จะไม่ส่ง (รายการถูกทิ้ง ไม่ค้างคิว)
   */
  async function reportClientLogs(entries = [], appVersion = '') {
    if (!state.token || !Array.isArray(entries) || entries.length === 0) return { ok: false };
    const dev = await getDeviceIdentity().catch(() => ({ deviceId: '', deviceName: '' }));
    return apiFetch('/api/agent/client-log', {
      method: 'POST',
      body: { deviceId: dev.deviceId || '', deviceName: dev.deviceName || '', appVersion: String(appVersion || ''), entries }
    });
  }

  /** รายงานผลคำสั่งจากเว็บกลับขึ้น Server (DONE / FAILED / EXPIRED) */
  async function completeOrderManagerCommand({ commandId, status, result = null, error = '' } = {}) {
    if (!state.token || !commandId) return { ok: false };
    const dev = await getDeviceIdentity().catch(() => ({ deviceId: '' }));
    return apiFetch('/api/agent/order-manager/complete', {
      method: 'POST',
      body: { deviceId: dev.deviceId || '', commandId: String(commandId), status: String(status || 'FAILED'), result, error: String(error || '').slice(0, 500) }
    });
  }

  /**
   * ตรวจสอบเวอร์ชันแพทช์ล่าสุดจาก Telment Cloud Server (/api/agent/release/latest) (9 ธ.ค. 2026 ผู้ใช้สั่ง)
   */
  /** Hub Trader: รายงานสถานะเครื่องนี้และรับงานของ User เว็บ (ตาราง agent_hub_*) (17 ธ.ค. 2026 ผู้ใช้สั่ง) */
  async function syncHubTrader(body) {
    if (!state.token) return { ok: false, error: 'ยังไม่ได้ Login' };
    return apiFetch('/api/agent/hub/sync', { method: 'POST', body });
  }

  /** ดึงข้อมูล AI Market Intelligence (Long/Short Ratio, Fear & Greed, Shock Risk) Cache 5 นาทีฝั่ง Server (28 ธ.ค. 2026) */
  async function fetchMarketIntel() {
    if (!state.token) return { ok: false };
    return apiFetch('/api/agent/market-intel');
  }

  /** Auto your trade: รายงานสถานะ Server EA และรับงาน (ส่ง fileId มา = ขอดาวน์โหลด EA) (19 ธ.ค. 2026 ผู้ใช้สั่ง) */
  async function syncEaTrader(body) {
    if (!state.token) return { ok: false, error: 'ยังไม่ได้ Login' };
    return apiFetch('/api/agent/ea/sync', { method: 'POST', body });
  }

  async function checkLatestRelease(currentVersion = '0.0.0') {
    const res = await apiFetch('/api/agent/release/latest', { skipRevokeOn401: true }).catch((e) => ({
      ok: false,
      error: e?.message || 'Update check failed'
    }));
    if (!res?.ok) return { ok: false, hasUpdate: false, error: res?.error || 'Check failed' };
    const rel = res.release || null;
    if (!rel?.version) return { ok: true, hasUpdate: false, release: null };
    const hasUpdate = compareSemver(rel.version, currentVersion) > 0;
    const forceUpdate = Boolean(rel.forceUpdate);
    return { ok: true, hasUpdate, forceUpdate, currentVersion, release: rel };
  }

  /**
   * ดาวน์โหลดไฟล์แพทช์ (.exe/.zip) ลง Temp ของ Windows พร้อมรายงาน % Progress (9 ธ.ค. 2026 ผู้ใช้สั่ง)
   */
  async function downloadReleaseToFile({ downloadUrl, fileName = 'Telmenty-Setup.exe', onProgress } = {}) {
    const rawUrl = String(downloadUrl || '').trim();
    if (!/^https?:\/\//i.test(rawUrl)) return { ok: false, error: 'URL ไม่ถูกต้อง' };
    const isSameOrigin = rawUrl.startsWith(normalizeServerUrl(state.serverUrl));
    if (!isSameOrigin) {
      return { ok: true, external: true, url: rawUrl };
    }
    const headers = {};
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    const resp = await fetch(rawUrl, { headers, redirect: 'follow' });
    if (!resp.ok || !resp.body) {
      return { ok: false, error: `ดาวน์โหลดไม่สำเร็จ (HTTP ${resp.status})` };
    }
    const total = Number(resp.headers.get('content-length') || 0);
    const safeName = path.basename(String(fileName || 'Telmenty-Setup.exe')).replace(/[^a-zA-Z0-9._ -]/g, '_');
    const outPath = path.join(os.tmpdir(), `telmenty-update-${Date.now()}-${safeName}`);
    const reader = resp.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        if (typeof onProgress === 'function' && total > 0) {
          onProgress(Math.min(99, Math.round((received / total) * 100)));
        }
      }
    }
    await fs.writeFile(outPath, Buffer.concat(chunks));
    if (typeof onProgress === 'function') onProgress(100);
    return { ok: true, external: false, filePath: outPath };
  }

  return {
    load,
    getDeviceIdentity,
    getPublicState,
    login,
    loginViaWebBrowser,
    refreshSessionHeartbeat,
    refreshToken,
    logout,
    listKeys,
    submitKey,
    deleteKey,
    fetchBrain,
    recordBrainOutcome,
    seedBrain,
    recordTradeOrder,
    listTradeOrders,
    /**
     * ดึงผลวิเคราะห์ AI ล่าสุดทุกคู่เงินจากตาราง agent_ai_analyses บน Cloudflare D1
     * เพื่อใช้แสดงผลทันทีและให้ปุ่ม Scan ทำหน้าที่ Reload จาก DB แทนการยิง AI ซ้ำ (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-25]
     */
    async fetchAiAnalyses() {
      if (!state.token) return { ok: false, error: 'กรุณา Login ก่อน', analyses: {} };
      return apiFetch('/api/agent/ai/analysis', { method: 'GET' });
    },
    /**
     * บันทึก/อัปเดตผลวิเคราะห์ AI ลงตาราง agent_ai_analyses บน Cloudflare D1 อัตโนมัติ (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-25]
     */
    async saveAiAnalyses(items) {
      if (!state.token) return { ok: false, error: 'กรุณา Login ก่อน' };
      const list = Array.isArray(items) ? items : (items ? [items] : []);
      if (list.length === 0) return { ok: true, savedCount: 0 };
      return apiFetch('/api/agent/ai/analysis', {
        method: 'POST',
        body: { items: list }
      });
    },
    syncOrderManager,
    syncMt5DailyPnl,
    reportClientLogs,
    syncHubTrader,
    fetchMarketIntel,
    syncEaTrader,
    completeOrderManagerCommand,
    checkLatestRelease,
    downloadReleaseToFile,
    setLocalWorkerEnabled,
    callAiProxy,
    pollAndRunLocalWorkerOnce
  };
}

function compareSemver(a = '0.0.0', b = '0.0.0') {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

module.exports = {
  createCloudClient,
  isPrivilegedRole,
  compareSemver
};
