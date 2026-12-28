/**
 * ============================================================================
 * Preload Bridge (electron/preload.cjs)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   สะพานเชื่อมความปลอดภัย (Strict Context Isolation) ระหว่าง Renderer กับ Main Process
 *   เปิดเผยเฉพาะฟังก์ชันที่จำเป็นผ่าน window.promptStudioAPI โดยห้ามเปิด nodeIntegration เด็ดขาด
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-26 | Thanaphon Phetsuwan | สร้าง ContextBridge API สำหรับ Dialogs, Presets, Key Vault และ Agent Workspace Tools
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('promptStudioAPI', {
  // 0. Frameless Window Controls (Hide / Maximize / Exit)
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:maximizeToggle'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  confirmAppExit: (payload) => ipcRenderer.invoke('app:confirmExit', payload),
  onConfirmExitRequest: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('app:confirmExitRequest', handler);
    return () => ipcRenderer.removeListener('app:confirmExitRequest', handler);
  },

  // 1. Native Windows File & Directory Dialogs
  selectFile: (options) => ipcRenderer.invoke('dialog:selectFile', options),
  selectDirectory: (options) => ipcRenderer.invoke('dialog:selectDirectory', options),
  selectMultiplePaths: (options) => ipcRenderer.invoke('dialog:selectMultiplePaths', options),

  // 2. Preset Lifecycle (Local JSON Store: data/presets/*.json)
  listPresets: () => ipcRenderer.invoke('presets:list'),
  loadPreset: (fileName) => ipcRenderer.invoke('presets:load', fileName),
  savePreset: (payload) => ipcRenderer.invoke('presets:save', payload),
  deletePreset: (fileName) => ipcRenderer.invoke('presets:delete', fileName),
  importPreset: () => ipcRenderer.invoke('presets:import'),
  exportPreset: (payload) => ipcRenderer.invoke('presets:export', payload),

  // 3. Clipboard & Markdown Exporter
  copyToClipboard: (text) => ipcRenderer.invoke('clipboard:writeText', text),
  exportMarkdown: (payload) => ipcRenderer.invoke('markdown:export', payload),

  // 4. Encrypted Free API Key Vault (Main Process safeStorage)
  listApiKeys: () => ipcRenderer.invoke('vault:listKeys'),
  addApiKey: (entry) => ipcRenderer.invoke('vault:addKey', entry),
  updateApiKey: (entry) => ipcRenderer.invoke('vault:updateKey', entry),
  testApiKey: (keyId) => ipcRenderer.invoke('vault:testKey', keyId),
  revealApiKey: (keyId) => ipcRenderer.invoke('vault:revealKey', keyId),
  removeApiKey: (keyId) => ipcRenderer.invoke('vault:removeKey', keyId),
  updateKeyStatus: (payload) => ipcRenderer.invoke('vault:updateKeyStatus', payload),
  setApiKeyEnabled: (payload) => ipcRenderer.invoke('vault:setKeyEnabled', payload),
  openExternalSignup: (url) => ipcRenderer.invoke('system:openExternal', url),

  // 5. Telmenty Workspace File & Command Tools (Sandboxed in Main Process)
  listWorkspaceFiles: (payload) => ipcRenderer.invoke('agent:listFiles', payload),
  readWorkspaceFile: (payload) => ipcRenderer.invoke('agent:readFile', payload),
  writeWorkspaceFile: (payload) => ipcRenderer.invoke('agent:writeFile', payload),
  editWorkspaceFile: (payload) => ipcRenderer.invoke('agent:editFile', payload),
  rollbackWorkspaceFile: (payload) => ipcRenderer.invoke('agent:rollbackFile', payload),
  logSecurityAudit: (payload) => ipcRenderer.invoke('security:auditLog', payload),
  searchWorkspaceText: (payload) => ipcRenderer.invoke('agent:searchText', payload),
  runWorkspaceCommand: (payload) => ipcRenderer.invoke('agent:runCommand', payload),
  runPythonTask: (payload) => ipcRenderer.invoke('agent:pythonExec', payload),
  listBackgroundServices: () => ipcRenderer.invoke('agent:listServices'),
  stopBackgroundService: (serviceId) => ipcRenderer.invoke('agent:stopService', serviceId),
  clearStoppedServices: () => ipcRenderer.invoke('agent:clearStoppedServices'),
  writeErrorLog: (payload) => ipcRenderer.invoke('logs:writeError', payload),
  getRecentErrorLogs: () => ipcRenderer.invoke('logs:getRecent'),
  webVisit: (payload) => ipcRenderer.invoke('agent:webVisit', payload),
  webAction: (payload) => ipcRenderer.invoke('agent:webAction', payload),
  webSearch: (payload) => ipcRenderer.invoke('agent:webSearch', payload),
  webRead: (payload) => ipcRenderer.invoke('agent:webRead', payload),
  videoProcess: (payload) => ipcRenderer.invoke('agent:videoProcess', payload),
  fetchMarketQuote: (payload) => ipcRenderer.invoke('trading:fetchPublicQuote', payload),
  getTradingState: () => ipcRenderer.invoke('trading:getState'),
  getTradingJournal: (payload) => ipcRenderer.invoke('trading:getTradeJournal', payload),
  toggleTradingEngine: (payload) => ipcRenderer.invoke('trading:toggleEngine', payload),
  scanTradingNow: () => ipcRenderer.invoke('trading:scanNow'),
  closeTradingPosition: (payload) => ipcRenderer.invoke('trading:closePosition', payload),
  resetTradingLedger: () => ipcRenderer.invoke('trading:resetLedger'),
  resetTradingWinRate: () => ipcRenderer.invoke('trading:resetWinRate'),
  setTradingExecutionMode: (payload) => ipcRenderer.invoke('trading:setExecutionMode', payload),
  checkMt5Status: () => ipcRenderer.invoke('trading:checkMt5'),
  getMt5Config: () => ipcRenderer.invoke('trading:getMt5Config'),
  saveMt5Config: (payload) => ipcRenderer.invoke('trading:saveMt5Config', payload),
  browseMt5Path: () => ipcRenderer.invoke('trading:browseMt5Path'),
  installMt5Pkg: () => ipcRenderer.invoke('trading:installMt5Pkg'),
  setTradingCurrency: (payload) => ipcRenderer.invoke('trading:setAccountCurrency', payload),
  setTradingStrategyConfig: (payload) => ipcRenderer.invoke('trading:setStrategyConfig', payload),
  setTradingEnabledMarkets: (payload) => ipcRenderer.invoke('trading:setEnabledMarkets', payload),
  scanTradingChartVision: (payload) => ipcRenderer.invoke('trading:scanChartVision', payload),
  runTradingBacktest7d: (payload) => ipcRenderer.invoke('trading:runBacktest7d', payload),
  onTradingBacktestProgress: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('trading:backtestProgress', handler);
    return () => ipcRenderer.removeListener('trading:backtestProgress', handler);
  },
  exportTradingBacktest: (payload) => ipcRenderer.invoke('trading:exportBacktestReport', payload),
  autoSetupMt5: () => ipcRenderer.invoke('trading:autoSetupMt5'),
  listTradingBrokers: () => ipcRenderer.invoke('trading:listBrokers'),
  getTradingProfiles: () => ipcRenderer.invoke('trading:getProfiles'),
  addTradingProfile: (payload) => ipcRenderer.invoke('trading:addProfile', payload || {}),
  switchTradingProfile: (payload) => ipcRenderer.invoke('trading:switchProfile', payload || {}),
  deleteTradingProfile: (payload) => ipcRenderer.invoke('trading:deleteProfile', payload || {}),
  checkMt5Prerequisites: (payload) => ipcRenderer.invoke('trading:checkMt5Prerequisites', payload || {}),
  onMt5SetupProgress: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('trading:mt5SetupProgress', handler);
    return () => ipcRenderer.removeListener('trading:mt5SetupProgress', handler);
  },
  onTradingStateUpdated: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('trading:stateUpdated', handler);
    return () => ipcRenderer.removeListener('trading:stateUpdated', handler);
  },

  // 5b. หมวดจัดการ Order (เปลี่ยน SL ทุกไม้ / ปิดทุกไม้ / สลับหมวด Auto ↔ Order) (11 ธ.ค. 2026 ผู้ใช้สั่ง) [Security 5.1]
  getOrderManagerView: () => ipcRenderer.invoke('orderManager:getView'),
  setTradingCategory: (payload) => ipcRenderer.invoke('orderManager:setCategory', payload),
  saveOrderManagerSettings: (payload) => ipcRenderer.invoke('orderManager:saveSettings', payload),
  previewOrderManagerSl: (payload) => ipcRenderer.invoke('orderManager:previewSl', payload),
  applyOrderManagerSl: (payload) => ipcRenderer.invoke('orderManager:applySl', payload),
  previewOrderManagerCloseAll: (payload) => ipcRenderer.invoke('orderManager:previewCloseAll', payload),
  closeAllOrderManager: (payload) => ipcRenderer.invoke('orderManager:closeAll', payload),
  onOrderManagerChanged: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('orderManager:changed', handler);
    return () => ipcRenderer.removeListener('orderManager:changed', handler);
  },

  // 6. Agent Session Persistence & Brain State (~/.telmenty)
  listSessions: () => ipcRenderer.invoke('sessions:list'),
  loadSession: (sessionId) => ipcRenderer.invoke('sessions:load', sessionId),
  saveSession: (session) => ipcRenderer.invoke('sessions:save', session),
  deleteSession: (sessionId) => ipcRenderer.invoke('sessions:delete', sessionId),
  scaffoldWeb: (payload) => ipcRenderer.invoke('agent:scaffoldWeb', payload),
  searchSessions: (payload) => ipcRenderer.invoke('sessions:search', payload),
  getMemoryBlock: (payload) => ipcRenderer.invoke('memory:getBlock', payload),
  rememberMemory: (payload) => ipcRenderer.invoke('memory:remember', payload),
  forgetMemory: (payload) => ipcRenderer.invoke('memory:forget', payload),
  getBrainState: () => ipcRenderer.invoke('brain:getState'),
  saveBrainState: (patch) => ipcRenderer.invoke('brain:saveState', patch),
  detectAppLocale: () => ipcRenderer.invoke('app:detectLocale'),
  appendBrainTranscript: (payload) => ipcRenderer.invoke('brain:appendTranscript', payload),
  externalizeBrainStep: (payload) => ipcRenderer.invoke('brain:externalizeStep', payload),

  // 7. Multi-Provider AI Gateway with Auto Key Rotation, Abort, Image Gen & Chromium Hub Sync
  runAgentTurn: (payload) => ipcRenderer.invoke('agent:runTurn', payload),
  runParallelSubtasks: (payload) => ipcRenderer.invoke('agent:runParallelSubtasks', payload),
  recordTaskEval: (payload) => ipcRenderer.invoke('telemetry:recordTaskEval', payload),
  getTaskStats: () => ipcRenderer.invoke('telemetry:getTaskStats'),
  translateThToEn: (payload) => ipcRenderer.invoke('prompt:translateThToEn', payload),
  logClientError: (payload) => ipcRenderer.invoke('diagnostics:logClientError', payload),
  verifyAndContinueResponse: (payload) => ipcRenderer.invoke('agent:verifyAndContinue', payload),
  abortAgentTurn: () => ipcRenderer.invoke('agent:abortTurn'),
  generateImage: (payload) => ipcRenderer.invoke('agent:generateImage', payload),
  saveMediaToPath: (payload) => ipcRenderer.invoke('media:saveToPath', payload),
  getDynamicHubModels: () => ipcRenderer.invoke('hub:getDynamicModels'),
  syncHubNow: () => ipcRenderer.invoke('hub:syncNow'),
  openKeyPortal: (payload) => ipcRenderer.invoke('hub:openKeyPortal', payload),
  onHubKeyDetected: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('hub:keyDetected', handler);
    return () => ipcRenderer.removeListener('hub:keyDetected', handler);
  },
  onAgentTurnStatus: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('agent:turnStatus', handler);
    return () => ipcRenderer.removeListener('agent:turnStatus', handler);
  },
  // Hub Trader (v2.243.0): โหมด Server ให้ User เทรดผ่านเว็บ
  eaTraderGetState: () => ipcRenderer.invoke('eaTrader:getState'),
  eaTraderSetEnabled: (payload) => ipcRenderer.invoke('eaTrader:setEnabled', payload),
  onEaTraderChanged: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = () => cb();
    ipcRenderer.on('eaTrader:changed', handler);
    return () => ipcRenderer.removeListener('eaTrader:changed', handler);
  },
  hubTraderGetState: () => ipcRenderer.invoke('hubTrader:getState'),
  hubTraderSetEnabled: (payload) => ipcRenderer.invoke('hubTrader:setEnabled', payload),
  hubTraderSetMaxUsers: (maxUsers) => ipcRenderer.invoke('hubTrader:setMaxUsers', { maxUsers }),
  hubTraderListBrokers: () => ipcRenderer.invoke('hubTrader:listBrokers'),
  hubTraderInstallBroker: (brokerId) => ipcRenderer.invoke('hubTrader:installBroker', { brokerId }),
  hubTraderRemoveSession: (sessionId) => ipcRenderer.invoke('hubTrader:removeSession', { sessionId }),
  onHubTraderChanged: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = () => cb();
    ipcRenderer.on('hubTrader:changed', handler);
    return () => ipcRenderer.removeListener('hubTrader:changed', handler);
  },
  onHubTraderExitBlocked: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = () => cb();
    ipcRenderer.on('hubTrader:exitBlocked', handler);
    return () => ipcRenderer.removeListener('hubTrader:exitBlocked', handler);
  },
  cloudGetState: () => ipcRenderer.invoke('cloud:getState'),
  cloudLogin: (payload) => ipcRenderer.invoke('cloud:login', payload),
  cloudLoginWeb: (payload) => ipcRenderer.invoke('cloud:loginWeb', payload),
  cloudLogout: () => ipcRenderer.invoke('cloud:logout'),
  triggerAccountExpiredLogout: (payload) => ipcRenderer.invoke('cloud:triggerAccountExpiredLogout', payload),
  onCloudAccountExpired: (cb) => {
    const handler = (_e, data) => cb?.(data);
    ipcRenderer.on('cloud:accountExpired', handler);
    return () => ipcRenderer.removeListener('cloud:accountExpired', handler);
  },
  cloudListKeys: () => ipcRenderer.invoke('cloud:listKeys'),
  cloudSubmitKey: (payload) => ipcRenderer.invoke('cloud:submitKey', payload),
  cloudDeleteKey: (keyId) => ipcRenderer.invoke('cloud:deleteKey', { keyId }),
  cloudSetLocalWorker: (enabled) => ipcRenderer.invoke('cloud:setLocalWorker', { enabled }),
  checkAppUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  installAppUpdate: (payload) => ipcRenderer.invoke('app:installUpdate', payload),
  onAppUpdateProgress: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('app:updateProgress', handler);
    return () => ipcRenderer.removeListener('app:updateProgress', handler);
  },
  onCloudStateChanged: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('cloud:stateChanged', handler);
    return () => ipcRenderer.removeListener('cloud:stateChanged', handler);
  },
  onCloudTelemetry: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('cloud:telemetry', handler);
    return () => ipcRenderer.removeListener('cloud:telemetry', handler);
  }
});
