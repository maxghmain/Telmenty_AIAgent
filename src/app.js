/**
 * ============================================================================
 * Renderer View Controller — Antigravity-Style 3-Pane Agent IDE (src/app.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   เชื่อม UI 3-Pane Agentic IDE เข้ากับ AgentSessionViewModel (RULE-4)
 *   - รองรับ Multi-Workspace (เพิ่ม/สลับ/ลบโปรเจกต์ได้หลายโฟลเดอร์ เก็บใน ~/.telmenty)
 *   - เมนู Settings & Free API Key Hub อยู่ซ้ายล่าง เปิดเป็น Popup Modal
 *   - รองรับ Ctrl+V วางภาพ, โหมดสร้างภาพ, Auto-Approve Dropdown และปุ่ม Stop
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-26 | Thanaphon Phetsuwan | สร้าง View Binding + 3-Pane Antigravity IDE + Ctrl+V Vision
 *   - 2026-11-27 | Thanaphon Phetsuwan | เพิ่ม Multi-Workspace, Bottom-Left Settings Popup, Noto Sans +10%
 *   - 2026-11-27 | Thanaphon Phetsuwan | อัปเกรด 2D Flat Vector Icons และ Chat Agent Visual Effects
 */

import { I18N } from './services/i18n.js';
import { FREE_PROVIDER_HUB } from './services/providerHub.js';
import { createIcon2D } from './services/icons2d.js';
import { formatToolActivity, formatDetailedActivityEvent } from './services/activityFormatter.js';
import { TRADING_PRESETS, sanitizeMarketSymbol } from './services/tradingAnalyst.js';
import { renderCandlestickChart } from './services/tradingChart.js';
import { trendLines } from './services/trendLines.js';
import {
  sliceVisibleChatMessages,
  capDiffLines,
  shouldAutoOpenToolCard,
  DEFAULT_CHAT_WINDOW_SIZE
} from './services/chatWindow.js';
import { renderFlowchartSvg } from './services/flowchartRenderer.js';
import { renderLocalWebmVideo } from './services/videoStudio.js';

let chatWindowLimit = DEFAULT_CHAT_WINDOW_SIZE;
let liveActivityEvents = [];
const expandedTraceKeys = new Set();
let activeRightTab = 'diff';
let selectedDiffFilePath = '';
let diffViewMode = 'diff';
let renderChatRaf = null;
function scheduleRenderChat() {
  if (renderChatRaf) return;
  renderChatRaf = requestAnimationFrame(() => {
    renderChatRaf = null;
    renderChat();
  });
}

// ป้องกัน XSS และ ReferenceError เวลาแสดงผลข้อความจาก Trading Engine / MT5 (1 ธ.ค. ผู้ใช้แจ้ง)
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ดัก Error จากฝั่ง Renderer ส่งไปบันทึกใน ~/.telmenty/logs/ ทันทีเพื่อไม่ให้หลุดเงียบๆ (28 พ.ย. ผู้ใช้สั่ง)
if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    window.promptStudioAPI?.logClientError?.({
      source: 'renderer:error',
      message: event?.message || 'Uncaught window error',
      stack: event?.error?.stack || `${event?.filename || ''}:${event?.lineno || 0}`
    })?.catch?.(() => {});
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason;
    window.promptStudioAPI?.logClientError?.({
      level: 'ERROR',
      source: 'renderer:unhandledrejection',
      message: reason?.message || String(reason || 'Unhandled promise rejection'),
      stack: reason?.stack || ''
    })?.catch?.(() => {});
  });
  const origConsoleError = console.error.bind(console);
  const origConsoleWarn = console.warn.bind(console);
  console.error = (...args) => {
    origConsoleError(...args);
    const msg = args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack || ''}` : String(a ?? ''))).join(' ');
    window.promptStudioAPI?.logClientError?.({ level: 'ERROR', source: 'renderer:console.error', message: msg.slice(0, 1200) })?.catch?.(() => {});
  };
  console.warn = (...args) => {
    origConsoleWarn(...args);
    const msg = args.map((a) => String(a ?? '')).join(' ');
    window.promptStudioAPI?.logClientError?.({ level: 'WARN', source: 'renderer:console.warn', message: msg.slice(0, 1200) })?.catch?.(() => {});
  };
}
import { AgentSessionViewModel } from './viewmodels/AgentSessionViewModel.js';
import { initOrderManagerView } from './views/orderManagerView.js';
import './views/hubTraderView.js';
import './views/eaTraderView.js';
import { createBacktestPlayerController } from './views/backtestPlayerView.js';

const api = window.promptStudioAPI;

// ส่ง Uncaught Error จากหน้า UI ไปบันทึกลง ~/.telmenty/logs/ อัตโนมัติ (27 พ.ย. ผู้ใช้สั่ง)
window.addEventListener('error', (ev) => {
  api?.writeErrorLog?.({
    source: 'renderer:error',
    message: ev?.message || 'Window error',
    stack: ev?.error?.stack || `${ev?.filename || ''}:${ev?.lineno || 0}`
  }).catch(() => {});
});
window.addEventListener('unhandledrejection', (ev) => {
  const reason = ev?.reason;
  api?.writeErrorLog?.({
    source: 'renderer:unhandledrejection',
    message: reason?.message || String(reason || 'Unhandled rejection'),
    stack: reason?.stack || ''
  }).catch(() => {});
});
const vmApi = {
  ...api,
  createLocalVideo: async (spec = {}) => {
    const vid = await renderLocalWebmVideo(spec);
    if (vid.ok && spec.outputPath && api?.saveMediaToPath) {
      const saved = await api.saveMediaToPath({
        dataUrl: vid.dataUrl,
        defaultFileName: `${String(spec.title || 'telmenty-video').replace(/[^a-zA-Z0-9_-]/g, '_')}.webm`,
        targetPath: spec.outputPath,
        workspaceRoot: spec.workspaceRoot || currentWorkspaceRoot,
        srtContent: vid.srt
      });
      if (saved?.savedPath) vid.outputPath = saved.savedPath;
    }
    return vid;
  }
};
const sessionVM = new AgentSessionViewModel(vmApi);
let currentLang = 'en';
let workspaces = [];
let currentWorkspaceRoot = '';
let selectedInspectorFile = '';
let liveAgentStatus = '';
let liveGatewayTrace = [];
let liveDropdownOpen = false;
let liveElapsedTimer = null;
let editingKeyId = null;
let pendingPastedImages = [];
let explorerVisible = false;
let activeMenuSession = null;
let pendingConfirmCallback = null;
let activeTypewriterRaf = null;
let keyVaultAutoRefreshTimer = null;
let servicePollTimer = null;
let turnStartedAt = 0;

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const text = String(msg || '');
  const el = $('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 2600);
  if (/⚠️|✖|❌|ผิดพลาด|error|warn|ไม่ผ่าน|ไม่สำเร็จ|ใช้งานไม่ได้|เกิน 5 MB/i.test(text)) {
    const lvl = /ผิดพลาด|error|✖|❌/i.test(text) ? 'ERROR' : 'WARN';
    window.promptStudioAPI?.logClientError?.({
      level: lvl,
      source: 'renderer:toast',
      message: text
    })?.catch?.(() => {});
  }
}

function applyLanguage(lang) {
  const safeLang = (lang === 'th' || lang === 'ja' || lang === 'en') ? lang : 'en';
  currentLang = safeLang;
  document.documentElement.lang = safeLang;
  const t = I18N[safeLang] || I18N.en;
  const pick3 = (thText, enText, jaText) => (safeLang === 'th' ? thText : (safeLang === 'ja' ? jaText : enText));

  $('txt-app-title').textContent = t.appTitle;
  $('lbl-settings-title').textContent = pick3('ตั้งค่า (Settings)', 'Settings', '設定 (Settings)');
  $('lbl-nav-hub').textContent = pick3('ศูนย์รวม Key ฟรี', 'Free API Key Hub', '無料APIキーハブ');
  $('lbl-nav-vault').textContent = pick3('คลัง API Key Pool', 'API Key Pool', 'APIキープール');
  $('lbl-nav-language').textContent = pick3('ภาษา (Language)', 'Language', '言語 (Language)');
  $('lbl-hub-title').textContent = pick3('ศูนย์รวมสมัคร Free API Key (11 ค่ายฟรี)', t.hubTitle, t.hubTitle);
  $('lbl-hub-desc').textContent = t.hubDesc;
  $('lbl-vault-title').textContent = t.vaultTitle;
  $('lbl-lang-title').textContent = pick3('ภาษาที่แสดงผล (Language)', 'Display Language', '表示言語 (Language)');
  $('lbl-lang-desc').textContent = pick3(
    'เลือกภาษาหลักสำหรับหน้าจอโปรแกรม Telmenty Agent AI (รองรับตรวจจับจาก Network อัตโนมัติ)',
    'Select the display language for Telmenty Agent AI (supports Network auto-detection).',
    'Telmenty Agent AIの表示言語を選択します（ネットワーク自動検出対応）。'
  );

  // RULE-20: อัปเดตคำอธิบาย Tooltip (data-tip) แทนการเขียนทับไอคอน SVG
  $('btn-open-add-key').dataset.tip = t.btnAddKey;
  $('btn-compact-session').dataset.tip = pick3('ย่อบริบทสนทนา (Compact)', 'Compact Session', 'セッション圧縮 (Compact)');
  $('btn-stop-chat').dataset.tip = pick3('หยุดการทำงานของ Agent (Stop)', 'Stop Agent', 'エージェント停止 (Stop)');
  $('btn-send-chat').dataset.tip = t.btnSend;
  $('btn-open-settings').dataset.tip = pick3('ตั้งค่า & ศูนย์รวม Free API Key Hub', 'Settings & Free API Key Hub', '設定 & 無料APIキーハブ');
  $('btn-ide-open-folder').dataset.tip = pick3('เพิ่มโปรเจกต์ใหม่ (+ Add Project)', 'Add Workspace Project', 'プロジェクトを追加');
  $('btn-toggle-explorer').dataset.tip = pick3('แสดง / ซ่อน Explorer', 'Show / Hide Explorer', 'エクスプローラー表示/非表示');
  $('btn-ide-refresh-files').dataset.tip = pick3('รีเฟรชรายการไฟล์', 'Refresh Explorer', 'ファイル一覧を更新');
  $('btn-clear-session').dataset.tip = pick3('เริ่ม Session ใหม่', 'New Session', '新しいセッション');
  if ($('btn-trading-scan')) {
    $('btn-trading-scan').dataset.tip = t.btnScanReloadDb || pick3('โหลดผลวิเคราะห์ AI ล่าสุดจาก DB', 'Reload latest AI Analysis from DB', 'DBから最新のAI分析を再読み込み');
  }
  $('lbl-modal-add-key').textContent = t.modalAddKeyTitle;
  $('btn-add-key-cancel').dataset.tip = t.modalCancel;
  $('btn-add-key-confirm').dataset.tip = t.modalConfirm;
  $('lbl-rename-session-title').textContent = pick3('เปลี่ยนชื่อ Session', 'Rename Session', 'セッション名を変更');
  $('lbl-rename-session-input').textContent = pick3('ชื่อ Session ใหม่', 'New Session Name', '新しいセッション名');
  $('menu-session-rename').textContent = pick3('✏️ เปลี่ยนชื่อ', '✏️ Rename', '✏️ 名前を変更');
  $('menu-session-delete').textContent = pick3('🗑️ ลบ Session', '🗑️ Delete', '🗑️ 削除');

  // อัปเดตข้อความหน้าโปรแกรมหลัก, Auth Gate, Toolbar และ Multi-Broker Modal ครบ 3 ภาษา (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  if ($('btn-app-update')) {
    $('btn-app-update').dataset.tip = pick3('ตรวจสอบอัปเดตแพทช์ (Check Update)', 'Check for Updates', 'アップデートを確認');
  }
  if ($('lbl-auth-title')) {
    $('lbl-auth-title').textContent = pick3('Telmenty Agent AI — เข้าสู่ระบบ', 'Telmenty Agent AI — Authentication Gate', 'Telmenty Agent AI — ログイン認証');
  }
  if ($('lbl-auth-subtitle')) {
    $('lbl-auth-subtitle').textContent = pick3(
      'กรุณาเข้าสู่ระบบเพื่อเริ่มใช้งานเทรดอัตโนมัติ (ใช้ Pool กลางได้ทันทีโดยไม่ต้องใส่ API Key)',
      'Sign in to start automated trading (shared AI Pool ready without adding your own API Key).',
      'サインインして自動売買を開始してください（APIキー不要で共有AIプールを利用可能）。'
    );
  }
  if ($('btn-gate-login-web')) {
    $('btn-gate-login-web').textContent = pick3('🌐 Login ผ่านเว็บ (Telment)', '🌐 Sign in via Web (Telment)', '🌐 Webでログイン (Telment)');
  }
  if ($('btn-gate-login')) {
    $('btn-gate-login').textContent = pick3('เข้าสู่ระบบ', 'Sign In', 'ログイン');
  }
  if ($('btn-toolbar-multi-broker')) {
    $('btn-toolbar-multi-broker').dataset.tip = pick3(
      'VIP Multi-Broker / จัดการหลายบัญชีเทรดใน 1 โปรแกรม',
      'VIP Multi-Broker / Manage Multiple Trading Accounts',
      'VIP マルチブローカー / 複数口座管理'
    );
  }
  if ($('lbl-mb-title')) {
    $('lbl-mb-title').textContent = pick3(
      'จัดการหลายบัญชี / หลาย Broker (VIP)',
      'VIP Multi-Broker & Multi-Account Manager',
      'VIP マルチブローカー・複数口座管理'
    );
  }
  if ($('lbl-mb-locked-title')) {
    $('lbl-mb-locked-title').textContent = pick3('🔒 สิทธิ์การใช้งานสำหรับ VIP เท่านั้น', '🔒 VIP Access Required', '🔒 VIP会員限定機能');
  }
  if ($('lbl-mb-locked-desc')) {
    $('lbl-mb-locked-desc').textContent = pick3(
      'ฟังก์ชันเทรดหลายบัญชี / หลาย Broker ใน 1 โปรแกรม เป็นสิทธิ์การใช้งานสำหรับ VIP หรือผู้ที่ได้รับอนุญาตเท่านั้น กรุณาติดต่อ Admin เพื่อเปิดสิทธิ์',
      'Multi-Broker / Multi-Account trading is available for VIP or authorized users only. Please contact Admin to enable access.',
      'マルチブローカー・複数口座トレードはVIPまたは許可されたユーザー限定です。管理者にお問い合わせください。'
    );
  }
  if ($('lbl-mb-quota-label')) {
    $('lbl-mb-quota-label').textContent = pick3('โควต้าหน้าเทรดที่ได้รับอนุญาต:', 'Authorized Trading Accounts Quota:', '許可された取引口座枠:');
  }
  if ($('btn-multi-broker-add')) {
    $('btn-multi-broker-add').textContent = pick3('+ เพิ่มหน้าเทรด', '+ Add Account', '+ 口座を追加');
  }
  if ($('btn-multi-broker-close')) {
    $('btn-multi-broker-close').dataset.tip = pick3('ปิดหน้าต่าง', 'Close', '閉じる');
  }
  if ($('input-multi-broker-name')) {
    $('input-multi-broker-name').placeholder = pick3(
      'ชื่อบัญชี (เช่น บัญชี #2, XM Gold)',
      'Account Name (e.g. Account #2, XM Gold)',
      '口座名（例: 口座 #2, XM Gold）'
    );
  }
  if ($('input-multi-broker-label')) {
    $('input-multi-broker-label').placeholder = pick3(
      'Broker (เช่น XM, ICMarkets)',
      'Broker (e.g. XM, ICMarkets)',
      'ブローカー（例: XM, ICMarkets）'
    );
  }
  if ($('input-chat')) {
    $('input-chat').placeholder = pick3(
      'วางภาพด้วย Ctrl+V หรือพิมพ์คำสั่งได้เลย... Enter เพื่อส่ง / Shift+Enter ขึ้นบรรทัดใหม่',
      'Paste image with Ctrl+V or type a message... Enter to send / Shift+Enter for new line',
      'Ctrl+Vで画像を貼り付け、またはメッセージを入力... Enterで送信 / Shift+Enterで改行'
    );
  }

  $('btn-lang-th')?.classList.toggle('active', safeLang === 'th');
  $('btn-lang-en')?.classList.toggle('active', safeLang === 'en');
  $('btn-lang-ja')?.classList.toggle('active', safeLang === 'ja');
  for (const [id, code] of [['btn-topbar-lang-th', 'th'], ['btn-topbar-lang-en', 'en'], ['btn-topbar-lang-ja', 'ja']]) {
    const btn = $(id);
    if (!btn) continue;
    const isAct = safeLang === code;
    btn.classList.toggle('active', isAct);
    btn.style.background = isAct ? 'rgba(56, 189, 248, 0.28)' : '';
    btn.style.color = isAct ? '#7dd3fc' : '';
    btn.style.borderColor = isAct ? 'rgba(56, 189, 248, 0.55)' : '';
  }
  renderProviderHub();
  if ($('modal-multi-broker-manager') && !$('modal-multi-broker-manager').classList.contains('hidden')) {
    window.__refreshMultiBrokerModal?.();
  }
}

function renderWorkspaceList() {
  const list = $('ide-workspace-list');
  list.innerHTML = '';

  // โหมด Default (ไม่ผูกกับโปรเจกต์)
  const defLi = document.createElement('li');
  defLi.className = `ws-item ${!currentWorkspaceRoot ? 'active' : ''}`;
  defLi.textContent = currentLang === 'th' ? '💬 Default (ไม่ต้องเลือกโปรเจกต์)' : '💬 Default (No Project)';
  defLi.onclick = async () => {
    currentWorkspaceRoot = '';
    $('badge-active-ws').textContent = currentLang === 'th' ? 'Default' : 'Default';
    await api.saveBrainState?.({ lastWorkspaceRoot: '', workspaces }).catch(() => {});
    renderWorkspaceList();
    await refreshWorkspaceTree();
    await renderSessionList();
  };
  list.appendChild(defLi);

  $('badge-active-ws').textContent = currentWorkspaceRoot
    ? `📂 ${currentWorkspaceRoot.split(/[/\\]/).filter(Boolean).pop()}`
    : 'Default';

  workspaces.forEach((wsPath) => {
    const li = document.createElement('li');
    li.className = `ws-item ${wsPath === currentWorkspaceRoot ? 'active' : ''}`;
    li.title = wsPath;

    const folderName = wsPath.split(/[/\\]/).filter(Boolean).pop() || wsPath;
    const span = document.createElement('span');
    span.className = 'truncate';
    span.textContent = `📂 ${folderName}`;
    li.onclick = async () => {
      currentWorkspaceRoot = wsPath;
      await api.saveBrainState?.({ lastWorkspaceRoot: wsPath, workspaces }).catch(() => {});
      renderWorkspaceList();
      await refreshWorkspaceTree();
      await renderSessionList();
    };

    const del = document.createElement('button');
    del.className = 'btn btn-xs btn-danger';
    del.textContent = '×';
    del.onclick = async (e) => {
      e.stopPropagation();
      workspaces = workspaces.filter((w) => w !== wsPath);
      if (currentWorkspaceRoot === wsPath) {
        currentWorkspaceRoot = '';
      }
      await api.saveBrainState?.({ lastWorkspaceRoot: currentWorkspaceRoot, workspaces }).catch(() => {});
      renderWorkspaceList();
      await refreshWorkspaceTree();
      await renderSessionList();
    };

    li.append(span, del);
    list.appendChild(li);
  });
}

async function refreshWorkspaceTree() {
  const root = currentWorkspaceRoot;
  const treeEl = $('ide-file-tree');
  treeEl.innerHTML = '';

  if (!root) return;

  try {
    const items = await api.listWorkspaceFiles({ workspaceRoot: root, subPath: '.', maxDepth: 3 });
    items.slice(0, 120).forEach((item) => {
      const li = document.createElement('li');
      li.className = 'tree-item';
      const label = document.createElement('span');
      label.className = 'truncate';
      label.textContent = `${item.type === 'dir' ? '📁' : '📄'} ${item.path}`;
      li.appendChild(label);

      if (item.type === 'file') {
        li.onclick = async () => {
          try {
            const res = await api.readWorkspaceFile({ workspaceRoot: root, filePath: item.path });
            selectedInspectorFile = item.path;
            $('inspector-file-title').textContent = item.path;
            $('inspector-file-content').textContent = res.content;
            $('btn-insert-file-ref').disabled = false;
            $('modal-file-viewer').classList.remove('hidden');
          } catch (err) {
            showToast(err.message);
          }
        };
      }
      treeEl.appendChild(li);
    });
  } catch (err) {
    showToast(err.message);
  }
}

async function renderSessionList() {
  if (!api.listSessions) return;
  const allSessions = await api.listSessions();
  // กรอง Session ตามโปรเจกต์ที่เลือก (หากไม่ได้เลือกโปรเจกต์ ให้แสดงเฉพาะ Default Sessions)
  const sessions = allSessions.filter((s) =>
    currentWorkspaceRoot ? s.workspaceRoot === currentWorkspaceRoot : !s.workspaceRoot
  );
  const list = $('ide-session-list');
  list.innerHTML = '';
  sessions.forEach((s) => {
    const li = document.createElement('li');
    li.className = `session-item ${s.id === sessionVM.sessionId ? 'active' : ''} ${s.pinned ? 'pinned' : ''}`;
    const span = document.createElement('span');
    span.className = 'truncate';
    span.textContent = `${s.pinned ? '📌 ' : ''}${s.title || s.id}`;
    li.onclick = async () => {
      const full = await api.loadSession(s.id);
      sessionVM.loadFromData(full);
      if (full.workspaceRoot) {
        if (!workspaces.includes(full.workspaceRoot)) workspaces.push(full.workspaceRoot);
        currentWorkspaceRoot = full.workspaceRoot;
        renderWorkspaceList();
        await refreshWorkspaceTree();
      }
      await api.saveBrainState?.({ lastSessionId: s.id, lastWorkspaceRoot: currentWorkspaceRoot, workspaces }).catch(() => {});
      renderChat();
      renderSteps(sessionVM.steps);
      await renderSessionList();
    };

    const moreBtn = document.createElement('button');
    moreBtn.className = 'session-more-btn';
    moreBtn.dataset.tip = currentLang === 'th' ? 'ตัวเลือก Session' : 'Session Actions';
    moreBtn.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><circle cx="8" cy="3.2" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="8" cy="12.8" r="1.3"/></svg>';
    moreBtn.onclick = (e) => {
      e.stopPropagation();
      openSessionContextMenu(s, moreBtn);
    };
    li.append(span, moreBtn);
    list.appendChild(li);
  });
}

function hideSessionContextMenu() {
  $('session-context-menu').classList.add('hidden');
  activeMenuSession = null;
}

function openSessionContextMenu(sessionMeta, anchorEl) {
  activeMenuSession = sessionMeta;
  const menu = $('session-context-menu');
  $('menu-session-pin').textContent = sessionMeta.pinned
    ? (currentLang === 'th' ? '📌 เลิกปักหมุด' : '📌 Unpin')
    : (currentLang === 'th' ? '📌 ปักหมุด' : '📌 Pin');
  menu.classList.remove('hidden');

  const rect = anchorEl.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const left = Math.min(rect.right - menuRect.width, window.innerWidth - menuRect.width - 8);
  const top = Math.min(rect.bottom + 4, window.innerHeight - menuRect.height - 8);
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;
}

function openConfirmModal({ title, desc, danger = false, onConfirm }) {
  $('lbl-confirm-title').textContent = title;
  $('lbl-confirm-desc').textContent = desc;
  $('btn-confirm-accept').className = `icon-btn ${danger ? 'btn-danger' : 'btn-primary'}`;
  pendingConfirmCallback = onConfirm;
  $('modal-confirm-action').classList.remove('hidden');
}

function initFloatingTooltips() {
  const tipEl = $('floating-tooltip');
  let activeTipTarget = null;

  const hideTip = () => {
    activeTipTarget = null;
    tipEl.classList.add('hidden');
  };

  document.addEventListener('mouseover', (e) => {
    const target = e.target.closest?.('[data-tip]');
    if (!target || !target.dataset.tip) {
      hideTip();
      return;
    }
    activeTipTarget = target;
    tipEl.textContent = target.dataset.tip;
    tipEl.classList.remove('hidden');

    const rect = target.getBoundingClientRect();
    const tipRect = tipEl.getBoundingClientRect();
    let top = rect.top - tipRect.height - 8;
    if (top < 8) {
      top = rect.bottom + 8;
    }
    let left = rect.left + (rect.width - tipRect.width) / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));

    tipEl.style.top = `${top}px`;
    tipEl.style.left = `${left}px`;
  });

  document.addEventListener('mouseout', (e) => {
    if (!activeTipTarget) return;
    const related = e.relatedTarget?.closest?.('[data-tip]');
    if (related !== activeTipTarget) {
      hideTip();
    }
  });

  document.addEventListener('mousedown', hideTip);
  document.addEventListener('scroll', () => {
    if (activeTipTarget) hideTip();
  }, { capture: true, passive: true });
}

function formatElapsed(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

/**
 * สร้างแถวสถานะแบบกดเปิด/พับดูรายละเอียดได้ทุก Action (Antigravity-Style Expandable Trace)
 * รองรับ Thinking, Read File, Run Command, Search, List Files และ Edit/Write File (30 พ.ย. ผู้ใช้สั่ง)
 */
function createExpandableTraceRow(key, info = {}, rawArgs = null, ok = true) {
  const details = document.createElement('details');
  details.className = 'trace-accordion';
  if (expandedTraceKeys.has(key)) details.open = true;
  details.addEventListener('toggle', () => {
    if (details.open) expandedTraceKeys.add(key);
    else expandedTraceKeys.delete(key);
  });

  const summary = document.createElement('summary');
  summary.className = 'trace-item trace-clickable';
  summary.title = info.tooltip || `${info.verb || ''} ${info.target || ''}`.trim();

  const iconEl = createIcon2D(info.iconName || 'tool', 12, 'icon-2d');
  const verb = document.createElement('span');
  verb.className = 'trace-verb';
  verb.textContent = info.verb || 'Step';

  const target = document.createElement('span');
  target.className = 'trace-target';
  target.textContent = info.target || '';

  summary.append(iconEl, verb, target);

  if (info.isFileEditable && (info.addedCount || info.removedCount)) {
    const plus = document.createElement('span');
    plus.className = 'trace-plus';
    plus.textContent = `+${info.addedCount || 0}`;
    const minus = document.createElement('span');
    minus.className = 'trace-minus';
    minus.textContent = `-${info.removedCount || 0}`;
    summary.append(plus, minus);
  } else if (info.badge) {
    const extra = document.createElement('span');
    extra.className = 'trace-extra';
    extra.textContent = info.badge;
    summary.appendChild(extra);
  }

  if (info.elapsedBadge) {
    const timeEl = document.createElement('span');
    timeEl.className = 'trace-elapsed';
    timeEl.textContent = info.elapsedBadge;
    summary.appendChild(timeEl);
  }

  if (ok === false) {
    summary.appendChild(createIcon2D('error', 12, 'icon-2d icon-err'));
  }

  const caret = document.createElement('span');
  caret.className = 'trace-caret';
  caret.textContent = '›';
  summary.appendChild(caret);

  const panel = document.createElement('div');
  panel.className = 'trace-detail-panel';

  const metaBar = document.createElement('div');
  metaBar.className = 'trace-detail-meta';
  const metaTitle = document.createElement('span');
  metaTitle.className = 'trace-detail-path';
  metaTitle.textContent = info.filePath || info.tooltip || info.target || '';
  metaBar.appendChild(metaTitle);

  if (info.isFileEditable && info.filePath) {
    const diffBtn = document.createElement('button');
    diffBtn.type = 'button';
    diffBtn.className = 'btn btn-xs';
    diffBtn.textContent = currentLang === 'th' ? 'ดู Diff ฝั่งขวา' : 'Open Diff';
    diffBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDiffInRightPane(info.filePath);
    };
    metaBar.appendChild(diffBtn);
  }
  panel.appendChild(metaBar);

  const pre = document.createElement('pre');
  pre.className = 'trace-detail-pre';
  const fallbackArgs = rawArgs && Object.keys(rawArgs).length > 0 ? JSON.stringify(rawArgs, null, 2) : '';
  pre.textContent = info.detailText || fallbackArgs || (currentLang === 'th' ? 'กำลังดำเนินการ...' : 'Working...');
  panel.appendChild(pre);

  details.append(summary, panel);
  return details;
}

function renderSteps(steps = []) {
  const wrap = $('agent-progress-wrap');
  const list = $('ide-steps-list');
  const summary = $('lbl-progress-summary');
  list.innerHTML = '';
  const startIdx = Number(sessionVM.turnStartLogIndex || 0);
  const runTools = sessionVM.toolLogs.slice(startIdx);

  if (!steps.length && !liveAgentStatus && runTools.length === 0) {
    wrap?.classList.add('hidden');
    list.classList.add('hidden');
    return;
  }
  wrap?.classList.remove('hidden');
  const doneCount = steps.filter((s) => s.status === 'done').length;
  const activeStep = steps.find((s) => s.status === 'in_progress');
  const elapsed = turnStartedAt ? ` • ${formatElapsed(Date.now() - turnStartedAt)}` : '';
  const toolBadge = runTools.length > 0 ? ` • ${runTools.length} actions` : '';

  if (summary) {
    summary.textContent = liveAgentStatus
      ? `${liveAgentStatus} (${doneCount}/${steps.length || 1})${toolBadge}${elapsed}`
      : (activeStep ? `${activeStep.title} (${doneCount}/${steps.length})${toolBadge}${elapsed}` : `เสร็จสิ้น (${doneCount}/${steps.length} ขั้นตอน)${toolBadge}${elapsed}`);
  }

  // แถวแสดงสถานะ 4 ขั้นตอนหลัก (วางแผน -> ลงมือทำ -> ตรวจสอบ -> สรุปผล)
  if (steps.length > 0) {
    const phasesRow = document.createElement('li');
    phasesRow.className = 'progress-phases-row';
    const iconMap = { pending: 'pending', in_progress: 'sync', done: 'check', failed: 'error' };
    steps.forEach((s) => {
      const chip = document.createElement('span');
      chip.className = `audit-item step-chip step-${s.status || 'pending'}`;
      chip.appendChild(createIcon2D(iconMap[s.status] || 'pending', 12, s.status === 'in_progress' ? 'icon-2d spin-2d' : 'icon-2d'));
      const txt = document.createElement('span');
      txt.textContent = `${s.id}. ${s.title}`;
      chip.appendChild(txt);
      phasesRow.appendChild(chip);
    });
    list.appendChild(phasesRow);
  }

  // แสดงรายการย่อยแบบละเอียดทั้งหมด (Antigravity Trace Feed): กดดูได้ทุกขั้นตอนทั้ง Thinking, อ่านไฟล์, รันคำสั่ง, ค้นหา และ Diff (30 พ.ย. ผู้ใช้สั่ง)
  const thinkingEvents = liveActivityEvents.filter((ev) => ev.kind !== 'tool');
  thinkingEvents.forEach((ev, idx) => {
    const info = formatDetailedActivityEvent(ev);
    const key = `think-${ev.step || idx}-${ev.kind || 'ev'}`;
    const li = document.createElement('li');
    li.className = 'trace-accordion-li';
    li.appendChild(createExpandableTraceRow(key, info, null, true));
    list.appendChild(li);
  });

  runTools.forEach((t, idx) => {
    const info = formatDetailedActivityEvent({
      kind: 'tool',
      phase: 'done',
      tool: t.tool,
      args: t.args,
      diff: t.diff,
      ok: t.ok,
      elapsedMs: t.elapsedMs,
      preview: t.preview,
      detail: t.detail
    });
    const key = `tool-${t.step || idx}-${t.tool}`;
    const li = document.createElement('li');
    li.className = 'trace-accordion-li';
    li.appendChild(createExpandableTraceRow(key, info, t.args, t.ok));
    list.appendChild(li);
  });
}

function updateDiffCountBadge() {
  const badge = $('badge-diff-count');
  if (!badge) return;
  const changes = sessionVM.getSessionFileChanges();
  if (changes.length > 0) {
    badge.textContent = String(changes.length);
    badge.classList.remove('hidden');
  } else {
    badge.textContent = '0';
    badge.classList.add('hidden');
  }
}

function switchRightTab(tabName = 'diff') {
  activeRightTab = tabName === 'web' ? 'web' : 'diff';
  const diffView = $('right-pane-diff-view');
  const webView = $('right-pane-web-view');
  const btnDiff = $('btn-right-tab-diff');
  const btnWeb = $('btn-right-tab-web');
  const titleEl = $('lbl-right-pane-title');
  if (activeRightTab === 'web') {
    diffView?.classList.add('hidden');
    webView?.classList.remove('hidden');
    btnDiff?.classList.remove('active');
    btnWeb?.classList.add('active');
    if (titleEl) titleEl.textContent = 'WEB TESTER & PREVIEW';
  } else {
    webView?.classList.add('hidden');
    diffView?.classList.remove('hidden');
    btnWeb?.classList.remove('active');
    btnDiff?.classList.add('active');
    if (titleEl) titleEl.textContent = 'CODE CHANGES';
    renderRightDiffPane();
  }
}

function toggleWebPane(show, preferredTab = null) {
  const pane = $('ide-web-pane');
  const grid = document.querySelector('.ide-grid');
  const openBtn = $('btn-open-web-pane');
  if (!pane || !grid) return;
  if (preferredTab) switchRightTab(preferredTab);
  if (show) {
    pane.classList.remove('hidden');
    grid.classList.add('with-web-pane');
    if ($('web-preview-url')?.value) openBtn?.classList.remove('hidden');
  } else {
    pane.classList.add('hidden');
    grid.classList.remove('with-web-pane');
    if ($('web-preview-url')?.value) {
      openBtn?.classList.remove('hidden');
    }
  }
}

async function renderRightDiffPane() {
  const listEl = $('diff-file-list');
  const barEl = $('diff-active-bar');
  const nameEl = $('diff-active-filename');
  const statsEl = $('diff-active-stats');
  const viewerEl = $('diff-code-viewer');
  if (!listEl || !viewerEl) return;

  const changes = sessionVM.getSessionFileChanges();
  updateDiffCountBadge();
  listEl.innerHTML = '';

  if (changes.length === 0) {
    barEl?.classList.add('hidden');
    viewerEl.innerHTML = '<div class="muted" style="padding:14px; text-align:center;">ยังไม่มีไฟล์ที่แก้ไขหรือเพิ่มใน Session นี้ — คลิกที่ชื่อไฟล์ในแชทเพื่อดูโค้ดได้ทันที</div>';
    return;
  }

  if (!selectedDiffFilePath || !changes.some((c) => c.path === selectedDiffFilePath)) {
    selectedDiffFilePath = changes[changes.length - 1].path;
  }

  changes.forEach((item) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `diff-file-chip ${item.path === selectedDiffFilePath ? 'active' : ''}`;
    btn.title = item.path;
    btn.onclick = () => {
      selectedDiffFilePath = item.path;
      renderRightDiffPane();
    };

    const left = document.createElement('span');
    left.className = 'diff-file-chip-name';
    const tag = document.createElement('span');
    tag.className = item.isNewFile ? 'diff-tag-new' : 'diff-tag-edit';
    tag.textContent = item.isNewFile ? 'NEW' : 'EDIT';
    const label = document.createElement('span');
    label.textContent = String(item.path).split(/[\\/]/).pop();
    left.append(tag, label);

    const right = document.createElement('span');
    right.className = 'diff-active-stats';
    right.innerHTML = `<span class="trace-plus">+${item.addedCount}</span><span class="trace-minus">-${item.removedCount}</span>`;
    btn.append(left, right);
    listEl.appendChild(btn);
  });

  const active = changes.find((c) => c.path === selectedDiffFilePath);
  if (!active) return;

  barEl?.classList.remove('hidden');
  if (nameEl) {
    nameEl.textContent = active.path;
    nameEl.title = active.path;
  }
  if (statsEl) {
    statsEl.innerHTML = `<span class="trace-plus">+${active.addedCount}</span><span class="trace-minus">-${active.removedCount}</span>`;
  }
  const rbBtn = $('btn-rollback-diff-file');
  if (rbBtn) {
    const snapId = active.lastDiff?.snapshotId || '';
    if (snapId) {
      rbBtn.classList.remove('hidden');
      rbBtn.onclick = async () => {
        try {
          const res = await sessionVM.rollbackFileBySnapshot(currentWorkspaceRoot, snapId);
          showToast(`ย้อนกลับไฟล์ ${res.filePath} (${res.action === 'deleted_new_file' ? 'ลบไฟล์สร้างใหม่แล้ว' : 'คืนค่าเดิมแล้ว'})`);
          await refreshWorkspaceTree();
          renderRightDiffPane();
        } catch (err) {
          showToast(`Rollback Error: ${err.message}`);
        }
      };
    } else {
      rbBtn.classList.add('hidden');
      rbBtn.onclick = null;
    }
  }

  viewerEl.innerHTML = '';
  if (diffViewMode === 'full' && currentWorkspaceRoot && api.readWorkspaceFile) {
    try {
      const fileData = await api.readWorkspaceFile({
        workspaceRoot: currentWorkspaceRoot,
        filePath: active.path,
        startLine: 1,
        endLine: 450
      });
      const lines = String(fileData?.content || '').split(/\r?\n/);
      lines.forEach((lineText, idx) => {
        const row = document.createElement('div');
        row.className = 'diff-inspector-row diff-ctx';
        const ln = document.createElement('span');
        ln.className = 'diff-ln';
        ln.textContent = String(idx + 1);
        const sign = document.createElement('span');
        sign.className = 'diff-sign';
        sign.textContent = ' ';
        const code = document.createElement('span');
        code.className = 'diff-code';
        code.textContent = lineText;
        row.append(ln, sign, code);
        viewerEl.appendChild(row);
      });
      return;
    } catch {
      // fallback เป็น Diff View หากอ่านไฟล์เต็มไม่สำเร็จ
    }
  }

  const diffLines = Array.isArray(active.lastDiff?.diffLines) ? active.lastDiff.diffLines : [];
  if (diffLines.length === 0) {
    viewerEl.innerHTML = '<div class="muted" style="padding:14px; text-align:center;">ไม่มีข้อมูล Diff รายบรรทัดสำหรับไฟล์นี้</div>';
    return;
  }

  diffLines.forEach((d) => {
    const row = document.createElement('div');
    const cls = d.type === 'add' ? 'diff-add' : (d.type === 'del' ? 'diff-del' : 'diff-ctx');
    row.className = `diff-inspector-row ${cls}`;
    const ln = document.createElement('span');
    ln.className = 'diff-ln';
    ln.textContent = String(d.line ?? d.newLine ?? d.oldLine ?? '');
    const sign = document.createElement('span');
    sign.className = 'diff-sign';
    sign.textContent = d.type === 'add' ? '+' : (d.type === 'del' ? '-' : ' ');
    const code = document.createElement('span');
    code.className = 'diff-code';
    code.textContent = d.text ?? '';
    row.append(ln, sign, code);
    viewerEl.appendChild(row);
  });
}

function openDiffInRightPane(filePath) {
  if (filePath) selectedDiffFilePath = filePath;
  diffViewMode = 'diff';
  toggleWebPane(true, 'diff');
}

function renderWebPreview(snapshot) {
  if (!snapshot) return;
  $('web-preview-url').value = snapshot.url || '';
  $('web-preview-meta').textContent = snapshot.title || '';
  const imgEl = $('web-preview-img');
  if (snapshot.screenshotDataUrl) {
    imgEl.src = snapshot.screenshotDataUrl;
    imgEl.classList.remove('hidden');
  }
  const cErrs = Array.isArray(snapshot.consoleErrors) ? snapshot.consoleErrors : [];
  const nErrs = Array.isArray(snapshot.networkErrors) ? snapshot.networkErrors : [];
  const totalErr = cErrs.length + nErrs.length;
  const badge = $('badge-web-errors');
  badge.textContent = `${totalErr} Errors`;
  badge.className = `badge ${totalErr > 0 ? 'badge-warn' : 'badge-ok'}`;

  const lines = [
    ...cErrs.map((e) => `[Console ${e.level}] ${e.message}`),
    ...nErrs.map((e) => `[Network ${e.status}] ${e.url} — ${e.message}`)
  ];
  $('web-preview-errors').textContent = lines.length > 0 ? lines.join('\n') : 'No console or network errors detected.';
  toggleWebPane(true, 'web');
}

async function renderProviderHub(keysList = null) {
  const container = $('provider-hub-list');
  if (!container) return;
  let keys = keysList;
  if (!Array.isArray(keys)) {
    try {
      keys = await api.listApiKeys();
    } catch {
      keys = [];
    }
  }
  container.innerHTML = '';
  FREE_PROVIDER_HUB.forEach((prov) => {
    const provKeys = keys.filter((k) => k.provider === prov.id);
    const activeKeys = provKeys.filter((k) => k.enabled !== false && k.status === 'active');
    const cooldownKeys = provKeys.filter((k) => k.enabled !== false && k.status === 'cooldown');

    const card = document.createElement('div');
    card.className = 'provider-card';
    if (activeKeys.length > 0) card.classList.add('provider-card-active');
    else if (provKeys.length > 0) card.classList.add('provider-card-warn');

    const info = document.createElement('div');
    const titleRow = document.createElement('div');
    titleRow.className = 'inline-row';
    titleRow.style.alignItems = 'center';
    titleRow.style.gap = '8px';

    const title = document.createElement('strong');
    title.textContent = `${prov.name} (${prov.region})`;

    const statusBadge = document.createElement('span');
    if (activeKeys.length > 0) {
      statusBadge.className = 'hub-status-badge hub-badge-ok';
      statusBadge.textContent = currentLang === 'th' ? `● กำลังใช้งาน (${activeKeys.length} Key)` : `● Active (${activeKeys.length} Key)`;
    } else if (cooldownKeys.length > 0) {
      statusBadge.className = 'hub-status-badge hub-badge-warn';
      statusBadge.textContent = currentLang === 'th' ? '⚠ ติด Cooldown' : '⚠ Cooldown';
    } else if (provKeys.length > 0) {
      statusBadge.className = 'hub-status-badge hub-badge-err';
      statusBadge.textContent = currentLang === 'th' ? '✖ Key ใช้ไม่ได้' : '✖ Invalid Key';
    } else {
      statusBadge.className = 'hub-status-badge hub-badge-idle';
      statusBadge.textContent = currentLang === 'th' ? '○ ยังไม่ได้สมัคร' : '○ Not Configured';
    }

    titleRow.append(title, statusBadge);
    const desc = document.createElement('p');
    desc.className = 'muted';
    desc.textContent = currentLang === 'th' ? prov.freeTierTH : prov.freeTierEN;
    info.append(titleRow, desc);

    const actions = document.createElement('div');
    actions.className = 'inline-row';

    const portalBtn = document.createElement('button');
    portalBtn.className = 'icon-btn';
    portalBtn.appendChild(createIcon2D('globe', 15));
    portalBtn.dataset.tip = currentLang === 'th' ? 'เปิด Chromium ในแอปเพื่อรับ Key อัตโนมัติ' : 'Open In-App Chromium Key Portal';
    portalBtn.onclick = async () => {
      try {
        await api.openKeyPortal?.({ url: prov.signupUrl, provider: prov.id });
      } catch (err) {
        api.openExternalSignup(prov.signupUrl);
      }
    };

    const btn = document.createElement('button');
    btn.className = 'icon-btn';
    btn.appendChild(createIcon2D('link', 15));
    btn.dataset.tip = currentLang === 'th' ? 'เปิดในเบราว์เซอร์ภายนอก' : 'Open in External Browser';
    btn.onclick = () => api.openExternalSignup(prov.signupUrl);

    actions.append(portalBtn, btn);
    card.append(info, actions);
    container.appendChild(card);
  });
}

async function renderKeyVault() {
  if (keyVaultAutoRefreshTimer) {
    clearTimeout(keyVaultAutoRefreshTimer);
    keyVaultAutoRefreshTimer = null;
  }
  const localKeys = await api.listApiKeys();
  const cloudPoolRaw = currentCloudState?.loggedIn
    ? (currentCloudState?.isPrivileged && Array.isArray(currentCloudState?.poolKeys)
        ? currentCloudState.poolKeys
        : (Array.isArray(currentCloudState?.ownKeys) ? currentCloudState.ownKeys : []))
    : [];
  // รวม Key จาก Local Vault และ Cloud Pool (ไม่ซ้ำกันตาม provider + maskedKey) เพื่อให้ Admin เห็น Key ทั้งระบบแม้เปิดบนเครื่องใหม่/VPS (3 ธ.ค. 2026 ผู้ใช้สั่ง)
  const localSigSet = new Set(localKeys.map((k) => `${String(k.provider || '').toLowerCase()}|${String(k.maskedKey || '')}`));
  const cloudOnlyKeys = cloudPoolRaw
    .filter((ck) => !localSigSet.has(`${String(ck.providerId || '').toLowerCase()}|${String(ck.keyMask || '')}`))
    .map((ck) => ({
      id: ck.id,
      provider: String(ck.providerId || '').toLowerCase(),
      label: `☁ ${ck.ownerUsername || 'Cloud'} (${ck.providerId})`,
      model: ck.modelId || '-',
      maskedKey: ck.keyMask || '****',
      enabled: String(ck.status || 'active').toLowerCase() !== 'disabled',
      status: String(ck.status || 'active').toLowerCase() === 'active' ? 'active' : String(ck.status || 'active').toLowerCase(),
      cooldownUntil: null,
      poolSize: 1,
      usageCount: Number(ck.usageCount || 0),
      ownerUsername: ck.ownerUsername || '',
      isCloudPool: true
    }));
  const keys = [...localKeys, ...cloudOnlyKeys];
  const now = Date.now();
  const activeCount = keys.filter((k) => k.enabled !== false && k.status === 'active').length;
  const enabledCount = keys.filter((k) => k.enabled !== false).length;
  const badge = $('badge-active-key');
  badge.textContent = `Key Pool: ${activeCount}/${enabledCount} Active`;
  badge.className = `badge ${activeCount > 0 ? 'badge-ok' : 'badge-warn'}`;

  const sideBadge = $('badge-sidebar-keys');
  if (sideBadge) {
    sideBadge.textContent = `${activeCount} Keys`;
    sideBadge.className = `badge ${activeCount > 0 ? 'badge-ok' : 'badge-warn'}`;
  }

  // หากมีคีย์ที่กำลังติด Cooldown ชั่วคราว ให้ตั้งเวลา Auto-Refresh เพื่อเปลี่ยนกลับเป็น Active อัตโนมัติเมื่อครบเวลา
  const coolingTargets = localKeys.filter((k) => k.status === 'cooldown' && k.cooldownUntil && k.cooldownUntil > now);
  if (coolingTargets.length > 0) {
    const soonestMs = Math.min(...coolingTargets.map((k) => Number(k.cooldownUntil) - now));
    keyVaultAutoRefreshTimer = setTimeout(() => {
      renderKeyVault().catch(() => {});
    }, Math.max(1000, Math.min(soonestMs + 300, 65000)));
  }

  const container = $('key-vault-list');
  container.innerHTML = '';
  renderProviderHub(keys).catch(() => {});

  // แถบสรุปสถานะ Provider ทั้งหมดในหน้า API เพื่อดูทันทีว่าตัวไหนใช้งานได้ / ตัวไหนยังไม่ได้สมัคร (28 พ.ย. ผู้ใช้สั่ง)
  const coverageBox = document.createElement('div');
  coverageBox.className = 'vault-coverage-strip';
  FREE_PROVIDER_HUB.forEach((prov) => {
    const provKeys = keys.filter((k) => k.provider === prov.id);
    const hasActive = provKeys.some((k) => k.enabled !== false && k.status === 'active');
    const pill = document.createElement('span');
    if (hasActive) {
      pill.className = 'coverage-pill coverage-ok';
      pill.textContent = `● ${prov.id}`;
      pill.title = `${prov.name}: กำลังใช้งานได้ (${provKeys.filter((k) => k.enabled !== false && k.status === 'active').length} Key)`;
    } else if (provKeys.length > 0) {
      pill.className = 'coverage-pill coverage-warn';
      pill.textContent = `⚠ ${prov.id}`;
      pill.title = `${prov.name}: มี Key แต่ยังไม่พร้อมใช้งาน (${provKeys[0].status})`;
    } else {
      pill.className = 'coverage-pill coverage-idle';
      pill.textContent = `○ ${prov.id}`;
      pill.title = `${prov.name}: ยังไม่ได้สมัคร / ยังไม่มี Key`;
    }
    coverageBox.appendChild(pill);
  });
  container.appendChild(coverageBox);

  if (keys.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = currentLang === 'th'
      ? 'ยังไม่มี API Key ใน Pool — กด "+ เพิ่ม API Key เข้า Pool" เพื่อเริ่มต้น'
      : 'No API keys in pool yet. Click "+ Add API Key to Pool" to begin.';
    container.appendChild(empty);
    return;
  }
  keys.forEach((k) => {
    const isEnabled = k.enabled !== false;
    const card = document.createElement('div');
    card.className = `vault-card${isEnabled ? '' : ' key-card-disabled'}`;
    const left = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = `${k.label} [${k.provider}]${isEnabled ? '' : (currentLang === 'th' ? ' (ปิดใช้งาน)' : ' (Disabled)')}`;
    const sub = document.createElement('p');
    sub.className = 'muted';
    const remSec = k.status === 'cooldown' && k.cooldownUntil && k.cooldownUntil > now
      ? ` (Auto-Reset ${Math.ceil((k.cooldownUntil - now) / 1000)}s)`
      : '';
    sub.textContent = k.isCloudPool
      ? `${k.maskedKey} • ${k.model} • Cloud Pool (owner: ${k.ownerUsername || '-'}) • status: ${k.status} • used: ${k.usageCount}`
      : `${k.maskedKey} • ${k.model} • Pool: ${k.poolSize || 1} models • status: ${isEnabled ? k.status : 'disabled'}${remSec} • used: ${k.usageCount}`;
    left.append(title, sub);

    if (k.isCloudPool) {
      const delCloudBtn = document.createElement('button');
      delCloudBtn.className = 'icon-btn btn-danger';
      delCloudBtn.appendChild(createIcon2D('trash', 14));
      delCloudBtn.dataset.tip = currentLang === 'th' ? 'ลบ Key ออกจาก Cloud Pool' : 'Remove from Cloud Pool';
      delCloudBtn.onclick = async () => {
        const res = await api.cloudDeleteKey?.(k.id);
        if (res?.state) renderCloudAuthState(res.state);
        await renderKeyVault();
      };
      const actions = document.createElement('div');
      actions.className = 'inline-row';
      actions.appendChild(delCloudBtn);
      card.append(left, actions);
      container.appendChild(card);
      return;
    }

    const toggleLabel = document.createElement('label');
    toggleLabel.className = 'key-toggle-switch';
    toggleLabel.dataset.tip = currentLang === 'th'
      ? (isEnabled ? 'ปิดการใช้งาน Key นี้ใน Pool' : 'เปิดใช้งาน Key นี้ใน Pool')
      : (isEnabled ? 'Disable Key in Pool' : 'Enable Key in Pool');
    const toggleInput = document.createElement('input');
    toggleInput.type = 'checkbox';
    toggleInput.checked = isEnabled;
    toggleInput.onchange = async () => {
      toggleInput.disabled = true;
      try {
        await api.setApiKeyEnabled?.({ id: k.id, enabled: toggleInput.checked });
        showToast(toggleInput.checked
          ? `✅ เปิดใช้งาน ${k.label} ใน Pool แล้ว`
          : `⏸ ปิดใช้งาน ${k.label} ชั่วคราว (Pool จะข้ามคีย์นี้)`);
        await renderKeyVault();
      } finally {
        toggleInput.disabled = false;
      }
    };
    const toggleSlider = document.createElement('span');
    toggleSlider.className = 'key-toggle-slider';
    toggleLabel.append(toggleInput, toggleSlider);

    const delBtn = document.createElement('button');
    delBtn.className = 'icon-btn btn-danger';
    delBtn.appendChild(createIcon2D('trash', 14));
    delBtn.dataset.tip = currentLang === 'th' ? 'ลบคีย์' : 'Remove Key';
    delBtn.onclick = async () => {
      await api.removeApiKey(k.id);
      await renderKeyVault();
    };

    const actions = document.createElement('div');
    actions.className = 'inline-row';
    actions.appendChild(toggleLabel);

    const testBtn = document.createElement('button');
    testBtn.className = 'icon-btn';
    testBtn.appendChild(createIcon2D('check', 14));
    testBtn.dataset.tip = currentLang === 'th' ? 'ทดสอบการเชื่อมต่อ Key' : 'Test API Key';
    testBtn.onclick = async () => {
      testBtn.disabled = true;
      try {
        const res = await api.testApiKey?.(k.id);
        showToast(res?.usable
          ? `✅ ${k.provider} ใช้งานได้ (${res.testedModel}, ${res.latencyMs}ms)`
          : `⚠️ ${k.provider} ใช้งานไม่ได้: ${res?.error || 'Error'}`);
        await renderKeyVault();
      } finally {
        testBtn.disabled = false;
      }
    };
    actions.appendChild(testBtn);

    const editBtn = document.createElement('button');
    editBtn.className = 'icon-btn';
    editBtn.appendChild(createIcon2D('edit', 14));
    editBtn.dataset.tip = currentLang === 'th' ? 'แก้ไข / ดูคีย์' : 'Edit / View Key';
    editBtn.onclick = async () => {
      editingKeyId = k.id;
      $('lbl-modal-add-key').textContent = currentLang === 'th' ? 'แก้ไข API Key' : 'Edit API Key';
      $('input-key-provider').value = k.provider;
      $('input-key-label').value = k.label;
      $('input-key-model').value = k.model || '';
      $('input-key-secret').type = 'password';
      $('btn-toggle-key-visibility').dataset.tip = currentLang === 'th' ? 'แสดงคีย์' : 'Show Key';
      $('input-key-secret').value = '';
      try {
        const revealed = await api.revealApiKey?.(k.id);
        if (revealed?.apiKey) $('input-key-secret').value = revealed.apiKey;
      } catch {
        // ข้ามหาก Main Process ยังไม่รีสตาร์ท
      }
      $('modal-add-key').classList.remove('hidden');
    };
    actions.appendChild(editBtn);

    if (k.status !== 'active') {
      const resetBtn = document.createElement('button');
      resetBtn.className = 'icon-btn';
      resetBtn.appendChild(createIcon2D('sync', 14));
      resetBtn.dataset.tip = currentLang === 'th' ? 'รีเซ็ตสถานะเป็น Active' : 'Reset to Active';
      resetBtn.onclick = async () => {
        await api.updateKeyStatus({ id: k.id, status: 'active', cooldownUntil: null, lastError: '' });
        await renderKeyVault();
      };
      actions.appendChild(resetBtn);
    }
    actions.appendChild(delBtn);

    card.append(left, actions);
    container.appendChild(card);
  });
}

function formatAssistantMeta(meta) {
  if (!meta) return '';
  if (currentCloudState?.loggedIn && !currentCloudState?.isPrivileged) {
    return 'AI Pool: Protected';
  }
  const parts = [`Provider: ${meta.provider} (${meta.model}) • Key: ${meta.keyLabel}`];
  if (meta.verifiedBy?.model) {
    parts.push(`Verified: ${meta.verifiedBy.provider}/${meta.verifiedBy.model}`);
  }
  if (Array.isArray(meta.continuations) && meta.continuations.length > 0) {
    const contModels = meta.continuations.map((c) => `${c.provider}/${c.model}`).join(', ');
    parts.push(`Continued (+${meta.continuations.length}): ${contModels}`);
  }
  return parts.join(' • ');
}

function playFastTypewriter(div, bodySpan, fullText, container, metaEl) {
  if (activeTypewriterRaf) {
    cancelAnimationFrame(activeTypewriterRaf);
    activeTypewriterRaf = null;
  }
  const cursor = document.createElement('span');
  cursor.className = 'typing-cursor';
  cursor.textContent = '▊';
  div.insertBefore(cursor, metaEl || null);

  let idx = 0;
  // ปรับความเร็วให้สไลด์พิมพ์เร็วลื่นไหล (~45 เฟรมจบ ไม่ว่าข้อความสั้นหรือยาว)
  const charsPerFrame = Math.max(4, Math.ceil(fullText.length / 45));

  const step = () => {
    if (!bodySpan.isConnected) {
      activeTypewriterRaf = null;
      return;
    }
    idx = Math.min(fullText.length, idx + charsPerFrame);
    bodySpan.textContent = fullText.slice(0, idx);
    container.scrollTop = container.scrollHeight;

    if (idx < fullText.length) {
      activeTypewriterRaf = requestAnimationFrame(step);
    } else {
      cursor.remove();
      if (metaEl) metaEl.classList.remove('hidden');
      activeTypewriterRaf = null;
    }
  };
  activeTypewriterRaf = requestAnimationFrame(step);
}

function renderChat() {
  if (activeTypewriterRaf) {
    cancelAnimationFrame(activeTypewriterRaf);
    activeTypewriterRaf = null;
  }
  const container = $('chat-messages');
  container.innerHTML = '';

  if (sessionVM.messages.length === 0) {
    const welcomeRow = document.createElement('div');
    welcomeRow.className = 'msg-row msg-row-assistant msg-slide-in';
    const av = document.createElement('div');
    av.className = 'msg-avatar-2d avatar-agent';
    av.appendChild(createIcon2D('agent', 16));
    const welcome = document.createElement('div');
    welcome.className = 'msg msg-assistant';
    welcome.textContent = currentLang === 'th'
      ? 'สวัสดีครับ! ผมคือ Telmenty Agent AI\n• แชทได้ทันทีในโหมด Default หรือกดเพิ่มโปรเจกต์ด้านซ้ายเพื่อทำงานร่วมกับไฟล์\n• กดปุ่มตั้งค่ามุมซ้ายล่างเพื่อจัดการ Free API Key Pool\n• วางภาพด้วย Ctrl+V หรือพิมพ์สั่งงานด้านล่างได้เลยครับ'
      : 'Hello! I am Telmenty Agent AI.\n• Chat right away in Default mode or add a Project on the left\n• Click Settings at the bottom-left to manage Free API Keys\n• Paste images with Ctrl+V or send a task below.';
    welcomeRow.append(av, welcome);
    container.appendChild(welcomeRow);
  }

  const { visibleMessages, hiddenCount } = sliceVisibleChatMessages(sessionVM.messages, chatWindowLimit);
  if (hiddenCount > 0) {
    const loadMoreBtn = document.createElement('button');
    loadMoreBtn.type = 'button';
    loadMoreBtn.className = 'btn btn-secondary chat-load-more-btn';
    loadMoreBtn.textContent = currentLang === 'th'
      ? `▲ โหลดข้อความก่อนหน้า (+${hiddenCount} รายการ)`
      : `▲ Load earlier messages (+${hiddenCount})`;
    loadMoreBtn.onclick = () => {
      chatWindowLimit += DEFAULT_CHAT_WINDOW_SIZE;
      renderChat();
    };
    container.appendChild(loadMoreBtn);
  }

  visibleMessages.forEach((m, idx) => {
    if (m.isToolRequest || m.hiddenInChat) return;
    if (m.role === 'tool') {
      const isFileEdit = m.tool === 'write_file' || m.tool === 'edit_file';
      const act = formatToolActivity(m);
      const details = document.createElement('details');
      details.className = `tool-card activity-row ${m.ok ? 'tool-ok' : 'tool-err'}`;
      if (shouldAutoOpenToolCard(m, idx, visibleMessages.length)) details.open = true;
      const summary = document.createElement('summary');
      summary.className = 'tool-summary-2d activity-summary';
      summary.title = act.tooltip;

      const verbSpan = document.createElement('span');
      verbSpan.className = 'activity-verb';
      verbSpan.textContent = act.verb;
      summary.appendChild(verbSpan);

      summary.appendChild(createIcon2D(act.iconName, 14, 'icon-2d activity-file-icon'));

      const targetSpan = document.createElement('span');
      targetSpan.className = 'activity-target';
      targetSpan.textContent = act.target;
      summary.appendChild(targetSpan);

      if (act.lineBadge) {
        const lineBadge = document.createElement('span');
        lineBadge.className = 'activity-badge activity-line-badge';
        lineBadge.textContent = act.lineBadge;
        summary.appendChild(lineBadge);
      }

      if (act.diffBadge) {
        const diffBadge = document.createElement('span');
        diffBadge.className = `activity-badge ${act.hasDeleted ? 'activity-del-badge' : 'activity-add-badge'}`;
        diffBadge.textContent = act.diffBadge;
        summary.appendChild(diffBadge);
      }

      summary.appendChild(createIcon2D(m.ok ? 'check' : 'error', 14, m.ok ? 'icon-2d icon-ok' : 'icon-2d icon-err'));

      if (isFileEdit && m.ok && (m.diff?.path || m.args?.filePath)) {
        const fp = m.diff?.path || m.args?.filePath;
        const inspectBtn = document.createElement('button');
        inspectBtn.type = 'button';
        inspectBtn.className = 'activity-inspect-btn';
        inspectBtn.textContent = 'ดูโค้ด';
        inspectBtn.title = `เปิดดูโค้ดที่แก้ไข/เพิ่มในหน้าต่างฝั่งขวา: ${fp}`;
        inspectBtn.onclick = (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          openDiffInRightPane(fp);
        };
        summary.appendChild(inspectBtn);
      }

      if (isFileEdit && m.diff?.diffLines?.length) {
        const diffBox = document.createElement('div');
        diffBox.className = 'diff-box';
        const capped = capDiffLines(m.diff.diffLines);
        capped.lines.forEach((d) => {
          const lineEl = document.createElement('div');
          lineEl.className = d.type === 'add' ? 'diff-line diff-add' : (d.type === 'del' ? 'diff-line diff-del' : 'diff-line');
          const prefix = d.type === 'add' ? '+' : (d.type === 'del' ? '-' : ' ');
          lineEl.textContent = `${prefix} L${d.line}: ${d.text}`;
          diffBox.appendChild(lineEl);
        });
        if (capped.omittedCount > 0) {
          const moreEl = document.createElement('div');
          moreEl.className = 'diff-omitted-note';
          moreEl.textContent = `... และอีก ${capped.omittedCount} บรรทัด (ซ่อนเพื่อความลื่นไหล)`;
          diffBox.appendChild(moreEl);
        }
        details.append(summary, diffBox);
      } else {
        const pre = document.createElement('pre');
        pre.textContent = m.preview || m.content;
        details.append(summary, pre);
      }
      container.appendChild(details);
      return;
    }

    const row = document.createElement('div');
    const isUser = m.role === 'user';
    const rawContent = isUser ? m.content : sessionVM.stripToolJsonFromDisplay(m.content);
    const displayText = String(rawContent || '').trim()
      ? rawContent
      : (!m.imageDataUrl && !(Array.isArray(m.images) && m.images.length > 0)
        ? (currentLang === 'th' ? 'โมเดลไม่ได้ส่งข้อความตอบกลับ กรุณาลองใหม่อีกครั้ง' : 'Model returned an empty response. Please try again.')
        : '');
    const shouldAnimate = m.role === 'assistant' && Boolean(m.animateReveal) && !m.imageDataUrl && Boolean(displayText);
    if (shouldAnimate) {
      m.animateReveal = false;
    }

    row.className = `msg-row ${isUser ? 'msg-row-user' : 'msg-row-assistant'}${shouldAnimate ? ' msg-slide-in' : ''}`;
    const av = document.createElement('div');
    av.className = `msg-avatar-2d ${isUser ? 'avatar-user' : 'avatar-agent'}`;
    av.appendChild(createIcon2D(isUser ? 'user' : 'agent', 16));

    const div = document.createElement('div');
    div.className = `msg ${isUser ? 'msg-user' : 'msg-assistant'}`;

    const flowchartMatches = [...String(displayText || '').matchAll(/```(?:flowchart|mermaid)\s*\n([\s\S]*?)```/gi)];
    const cleanTextWithoutChart = flowchartMatches.length > 0
      ? String(displayText || '').replace(/```(?:flowchart|mermaid)\s*\n([\s\S]*?)```/gi, '').trim()
      : displayText;

    const bodySpan = document.createElement('span');
    bodySpan.textContent = shouldAnimate ? '' : cleanTextWithoutChart;
    div.appendChild(bodySpan);

    if (flowchartMatches.length > 0) {
      flowchartMatches.forEach((fm) => {
        const svgMarkup = renderFlowchartSvg(fm[1]);
        if (svgMarkup) {
          const fcBox = document.createElement('div');
          fcBox.className = 'flowchart-box';
          fcBox.innerHTML = svgMarkup;
          div.appendChild(fcBox);
        }
      });
    }

    if (m.isPlanDraft) {
      const planBar = document.createElement('div');
      planBar.className = 'plan-action-bar';
      const hint = document.createElement('span');
      hint.className = 'muted';
      hint.textContent = currentLang === 'th'
        ? '💬 พิมพ์บอกให้แก้แผนในแชทได้เรื่อยๆ หรือกดปุ่มเพื่อเริ่มทำ'
        : '💬 Type revisions in chat or click to execute';
      const proceedBtn = document.createElement('button');
      proceedBtn.type = 'button';
      proceedBtn.className = 'btn btn-primary btn-proceed-plan';
      proceedBtn.textContent = currentLang === 'th' ? '▶ ดำเนินการตามแผน (Proceed)' : '▶ Execute Plan (Proceed)';
      proceedBtn.onclick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (isChatSending) return;
        proceedBtn.disabled = true;
        proceedBtn.textContent = currentLang === 'th' ? '⏳ กำลังเริ่มดำเนินการ...' : '⏳ Executing Plan...';
        handleSendChat('Proceed');
      };
      planBar.append(hint, proceedBtn);
      div.appendChild(planBar);
    }

    const appendImageWithDownload = (srcUrl, fileName = 'telmenty-image.png') => {
      const wrap = document.createElement('div');
      wrap.className = 'chat-media-wrap';
      const img = document.createElement('img');
      img.src = srcUrl;
      img.alt = fileName;
      img.className = 'generated-img';
      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'btn btn-secondary chat-media-dl-btn';
      dlBtn.textContent = currentLang === 'th' ? '⬇ ดาวน์โหลดภาพ' : '⬇ Download Image';
      dlBtn.onclick = async () => {
        if (api?.saveMediaToPath && String(srcUrl).startsWith('data:')) {
          const res = await api.saveMediaToPath({ dataUrl: srcUrl, defaultFileName: fileName });
          if (res?.ok) showToast(`✅ บันทึกภาพแล้ว: ${res.savedPath}`);
        } else {
          const a = document.createElement('a');
          a.href = srcUrl;
          a.download = fileName;
          a.click();
        }
      };
      wrap.append(img, dlBtn);
      div.appendChild(wrap);
    };

    if (m.imageDataUrl) {
      appendImageWithDownload(m.imageDataUrl, 'telmenty-generated.png');
    }
    if (Array.isArray(m.images) && m.images.length > 0) {
      m.images.forEach((imgObj, idx) => {
        const srcUrl = imgObj.dataUrl || `data:${imgObj.mimeType};base64,${imgObj.base64}`;
        appendImageWithDownload(srcUrl, imgObj.name || `telmenty-image-${idx + 1}.png`);
      });
    }
    if (Array.isArray(m.videos) && m.videos.length > 0) {
      m.videos.forEach((vidObj, idx) => {
        const wrap = document.createElement('div');
        wrap.className = 'chat-media-wrap';
        const videoEl = document.createElement('video');
        videoEl.controls = true;
        videoEl.src = vidObj.dataUrl;
        videoEl.className = 'chat-video-player';
        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'btn btn-secondary chat-media-dl-btn';
        dlBtn.textContent = currentLang === 'th'
          ? `⬇ บันทึกวิดีโอ (.webm + .srt)${vidObj.outputPath ? ` (${vidObj.outputPath})` : ''}`
          : '⬇ Save Video (.webm + .srt)';
        dlBtn.onclick = async () => {
          if (api?.saveMediaToPath) {
            const res = await api.saveMediaToPath({
              dataUrl: vidObj.dataUrl,
              defaultFileName: `telmenty-video-${idx + 1}.webm`,
              srtContent: vidObj.srt || ''
            });
            if (res?.ok) showToast(`✅ บันทึกวิดีโอแล้ว: ${res.savedPath}`);
          } else {
            const a = document.createElement('a');
            a.href = vidObj.dataUrl;
            a.download = `telmenty-video-${idx + 1}.webm`;
            a.click();
          }
        };
        wrap.append(videoEl, dlBtn);
        div.appendChild(wrap);
      });
    }
    let metaEl = null;
    if (m.meta) {
      metaEl = document.createElement('div');
      metaEl.className = `msg-meta${shouldAnimate ? ' hidden' : ''}`;
      metaEl.textContent = formatAssistantMeta(m.meta);
      div.appendChild(metaEl);
    }
    row.append(av, div);
    container.appendChild(row);
    if (shouldAnimate) {
      playFastTypewriter(div, bodySpan, String(m.content || ''), container, metaEl);
    }
  });

  if (liveAgentStatus) {
    const statusDetails = document.createElement('details');
    statusDetails.className = 'live-status-card live-status-dropdown';
    statusDetails.open = liveDropdownOpen;
    statusDetails.ontoggle = () => {
      liveDropdownOpen = statusDetails.open;
      if (statusDetails.open) {
        requestAnimationFrame(() => {
          container.scrollTop = container.scrollHeight;
        });
      }
    };

    const summary = document.createElement('summary');
    summary.className = 'live-status-summary';
    summary.appendChild(createIcon2D('brain', 16, 'icon-2d pulse-2d'));

    const statusTxt = document.createElement('span');
    statusTxt.className = 'live-status-text';
    statusTxt.textContent = liveAgentStatus;

    const elapsedBadge = document.createElement('span');
    elapsedBadge.id = 'live-elapsed-badge';
    elapsedBadge.className = 'live-elapsed-badge';
    elapsedBadge.textContent = turnStartedAt ? formatElapsed(Date.now() - turnStartedAt) : '0s';

    const bars = document.createElement('span');
    bars.className = 'thinking-bars';
    bars.innerHTML = '<i></i><i></i><i></i>';

    const caret = document.createElement('span');
    caret.className = 'live-dropdown-caret';
    caret.textContent = '▾';
    caret.title = currentLang === 'th' ? 'คลิกเพื่อดูรายละเอียดการทำงานปัจจุบัน' : 'Click to inspect live activity';

    summary.append(statusTxt, elapsedBadge, bars, caret);

    const traceList = document.createElement('ul');
    traceList.className = 'live-status-trace-list';
    // รวมเหตุการณ์ทั้งหมดแบบไม่ซ้ำ (done แทนที่ start) เพื่อให้กดเปิดดูได้ทุกขั้นตอนระหว่างกำลังรัน (30 พ.ย. ผู้ใช้สั่ง)
    const mergedEvents = [];
    const stepIndexMap = new Map();
    liveActivityEvents.forEach((ev) => {
      if (ev.kind === 'tool' && ev.step) {
        const key = `tool-${ev.step}`;
        if (stepIndexMap.has(key)) {
          mergedEvents[stepIndexMap.get(key)] = ev;
        } else {
          stepIndexMap.set(key, mergedEvents.length);
          mergedEvents.push(ev);
        }
      } else {
        mergedEvents.push(ev);
      }
    });

    if (mergedEvents.length === 0 && liveGatewayTrace.length === 0) {
      const li = document.createElement('li');
      li.textContent = `⏳ ${liveAgentStatus}`;
      traceList.appendChild(li);
    } else {
      liveGatewayTrace.slice(-4).forEach((item, idx) => {
        const li = document.createElement('li');
        li.className = 'trace-accordion-li';
        li.appendChild(createExpandableTraceRow(
          `gw-${idx}`,
          { iconName: 'globe', verb: 'Gateway', target: item.text, detailText: item.text },
          null,
          true
        ));
        traceList.appendChild(li);
      });
      mergedEvents.forEach((ev, idx) => {
        const info = formatDetailedActivityEvent(ev);
        const key = ev.kind === 'tool' ? `live-tool-${ev.step || idx}` : `live-${ev.kind || 'ev'}-${idx}`;
        const li = document.createElement('li');
        li.className = 'trace-accordion-li';
        li.appendChild(createExpandableTraceRow(key, info, ev.args, ev.ok !== false));
        traceList.appendChild(li);
      });
    }

    statusDetails.append(summary, traceList);
    container.appendChild(statusDetails);
  }

  container.scrollTop = container.scrollHeight;
  $('stat-tokens').textContent = `${sessionVM.estimateTokens()} tokens`;
}

function askToolApprovalModal(toolCall) {
  return new Promise((resolve) => {
    const isCritical = toolCall?.safety?.riskLevel === 'CRITICAL';
    const warns = Array.isArray(toolCall?.safety?.warnings) ? toolCall.safety.warnings : [];
    const descEl = $('approve-tool-desc');
    descEl.textContent = isCritical
      ? `🚨 [CRITICAL SAFETY GATE] เครื่องมือ: ${toolCall.tool} — ${warns.join(' | ')}`
      : `เครื่องมือ: ${toolCall.tool}`;
    descEl.style.color = isCritical ? '#fca5a5' : '';
    $('approve-tool-payload').textContent = JSON.stringify(toolCall.args || {}, null, 2);
    $('modal-approve-tool').classList.remove('hidden');

    const cleanup = (accepted) => {
      $('modal-approve-tool').classList.add('hidden');
      $('btn-approve-accept').onclick = null;
      $('btn-approve-reject').onclick = null;
      resolve(accepted);
    };
    $('btn-approve-accept').onclick = () => cleanup(true);
    $('btn-approve-reject').onclick = () => cleanup(false);
  });
}

function renderPastedImages() {
  const box = $('composer-image-preview');
  box.innerHTML = '';
  if (pendingPastedImages.length === 0) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  pendingPastedImages.forEach((img, idx) => {
    const wrap = document.createElement('div');
    wrap.className = 'pasted-thumb-wrap';
    const el = document.createElement('img');
    el.src = img.dataUrl;
    el.className = 'pasted-thumb';
    const rm = document.createElement('button');
    rm.className = 'pasted-remove';
    rm.textContent = '×';
    rm.onclick = () => {
      pendingPastedImages.splice(idx, 1);
      renderPastedImages();
    };
    wrap.append(el, rm);
    box.appendChild(wrap);
  });
}

function renderServiceListUI(services = []) {
  const bar = $('service-status-bar');
  const pill = $('btn-service-dropdown');
  const dot = $('service-pill-dot');
  const summary = $('lbl-service-summary');
  const list = $('service-dropdown-list');
  if (!bar || !list) return;

  if (!Array.isArray(services) || services.length === 0) {
    bar.classList.add('hidden');
    $('service-dropdown-panel')?.classList.add('hidden');
    return;
  }

  bar.classList.remove('hidden');
  const running = services.filter((s) => s.status === 'running');
  if (running.length > 0) {
    pill.classList.remove('stopped');
    dot.className = 'service-dot running';
    summary.textContent = running.length === 1
      ? `Running: ${running[0].command}`
      : `${running.length} Services Running`;
  } else {
    pill.classList.add('stopped');
    dot.className = 'service-dot';
    summary.textContent = `Stopped: ${services[services.length - 1].command}`;
  }

  list.innerHTML = '';
  services.slice().reverse().forEach((svc) => {
    const item = document.createElement('div');
    item.className = 'service-item';
    const top = document.createElement('div');
    top.className = 'service-item-top';

    const cmdWrap = document.createElement('div');
    cmdWrap.className = 'service-item-cmd';
    const itemDot = document.createElement('span');
    itemDot.className = `service-dot ${svc.status === 'running' ? 'running' : ''}`;
    const cmdText = document.createElement('span');
    cmdText.textContent = `${svc.command}${svc.pid ? ` (PID ${svc.pid})` : ''}`;
    cmdWrap.append(itemDot, cmdText);

    top.appendChild(cmdWrap);

    if (svc.status === 'running') {
      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.className = 'icon-btn btn-danger btn-xs';
      stopBtn.appendChild(createIcon2D('stop', 12));
      stopBtn.dataset.tip = currentLang === 'th' ? 'หยุดการทำงานของ Service นี้' : 'Stop Service';
      stopBtn.onclick = async (e) => {
        e.stopPropagation();
        const updated = await api.stopBackgroundService?.(svc.id);
        renderServiceListUI(updated || []);
        showToast(currentLang === 'th' ? `หยุด Service: ${svc.command}` : `Stopped: ${svc.command}`);
      };
      top.appendChild(stopBtn);
    }
    item.appendChild(top);

    if (Array.isArray(svc.logs) && svc.logs.length > 0) {
      const pre = document.createElement('pre');
      pre.className = 'service-log-mini';
      pre.textContent = svc.logs.slice(-4).join('\n');
      item.appendChild(pre);
    }
    list.appendChild(item);
  });
}

async function refreshBackgroundServices() {
  if (servicePollTimer) {
    clearTimeout(servicePollTimer);
    servicePollTimer = null;
  }
  try {
    const services = await api.listBackgroundServices?.();
    renderServiceListUI(services || []);
    if (Array.isArray(services) && services.some((s) => s.status === 'running')) {
      servicePollTimer = setTimeout(() => {
        refreshBackgroundServices();
      }, 3000);
    }
  } catch {
    // ข้ามหาก Main Process ยังไม่รีสตาร์ท
  }
}

if (api?.onAgentTurnStatus) {
  api.onAgentTurnStatus((ev) => {
    if (!ev?.text) return;
    liveAgentStatus = ev.text;
    liveGatewayTrace.push({ ts: ev.ts || Date.now(), text: ev.text });
    if (liveGatewayTrace.length > 20) liveGatewayTrace.shift();
    scheduleRenderChat();
  });
}

function startLiveElapsedTicker() {
  if (liveElapsedTimer) clearInterval(liveElapsedTimer);
  liveElapsedTimer = setInterval(() => {
    const badge = document.getElementById('live-elapsed-badge');
    if (badge && turnStartedAt) {
      badge.textContent = formatElapsed(Date.now() - turnStartedAt);
    }
  }, 1000);
}

function stopLiveElapsedTicker() {
  if (liveElapsedTimer) {
    clearInterval(liveElapsedTimer);
    liveElapsedTimer = null;
  }
}

let isChatSending = false;
async function handleSendChat(overrideText = null) {
  if (isChatSending) return;
  const isDirectOverride = typeof overrideText === 'string' && overrideText.trim().length > 0;
  const text = isDirectOverride ? overrideText.trim() : $('chat-input').value.trim();
  const attachedImages = isDirectOverride ? [] : [...pendingPastedImages];
  if (!text && attachedImages.length === 0) return;

  isChatSending = true;
  const promptText = text || 'วิเคราะห์รูปภาพนี้และดำเนินการตามบริบทของ Workspace';
  if (text && !isDirectOverride) sessionVM.recordPromptHistory(text);
  if (!isDirectOverride) {
    $('chat-input').value = '';
    pendingPastedImages = [];
    renderPastedImages();
  }
  $('btn-send-chat').disabled = true;
  $('btn-stop-chat').disabled = false;
  turnStartedAt = Date.now();
  liveAgentStatus = 'กำลังเตรียมคำสั่งและเชื่อมต่อ AI Agent...';
  liveGatewayTrace = [{ ts: Date.now(), text: liveAgentStatus }];
  startLiveElapsedTicker();
  renderChat();
  try {
    const mode = $('agent-mode-select').value;
    if (mode === 'image') {
      sessionVM.messages.push({ role: 'user', content: `[Image Mode] ${promptText}` });
      liveAgentStatus = 'กำลังสร้างภาพด้วยโมเดลที่รองรับ (Gemini / HuggingFace / Together)...';
      renderChat();
      const imgRes = await api.generateImage({
        prompt: promptText,
        preferredProvider: sessionVM.preferredProvider
      });
      sessionVM.messages.push({
        role: 'assistant',
        content: `สร้างภาพสำเร็จ! บันทึกไว้ที่: ${imgRes.filePath}`,
        imageDataUrl: imgRes.dataUrl,
        meta: { provider: imgRes.provider, model: imgRes.model, keyLabel: imgRes.keyLabel }
      });
      await sessionVM.persistSession(currentWorkspaceRoot);
    } else {
      liveActivityEvents = [];
      expandedTraceKeys.clear();
      await sessionVM.sendDirective(promptText, currentWorkspaceRoot, {
        images: attachedImages,
        agentMode: mode,
        tradingOptions: {
          symbol: sanitizeMarketSymbol($('trading-symbol-input')?.value || 'BTCUSDT'),
          timeframe: $('trading-tf-select')?.value || '1h'
        },
        onProgress: (logEntry) => {
          scheduleRenderChat();
          renderSteps(sessionVM.steps);
          if (logEntry?.tool === 'run_command') refreshBackgroundServices();
        },
        onActivityEvent: (ev) => {
          liveActivityEvents.push(ev);
          if (liveActivityEvents.length > 60) liveActivityEvents.shift();
          renderSteps(sessionVM.steps);
        },
        onFileDiff: (logEntry) => {
          if (logEntry?.diff?.path) {
            selectedDiffFilePath = logEntry.diff.path;
            updateDiffCountBadge();
            if (!$('ide-web-pane')?.classList.contains('hidden') && activeRightTab === 'diff') {
              renderRightDiffPane();
            }
          }
        },
        onStatusUpdate: (status) => {
          liveAgentStatus = status;
          scheduleRenderChat();
          renderSteps(sessionVM.steps);
        },
        onStepsUpdate: (steps) => renderSteps(steps),
        onWebPreview: (snapshot) => renderWebPreview(snapshot),
        requestApproval: askToolApprovalModal
      });
    }
    liveAgentStatus = '';
    stopLiveElapsedTicker();
    renderChat();
    updateDiffCountBadge();
    if (sessionVM.getSessionFileChanges().length > 0 && !$('ide-web-pane')?.classList.contains('hidden') && activeRightTab === 'diff') {
      renderRightDiffPane();
    }
    try {
      await api.saveBrainState?.({
        lastSessionId: sessionVM.sessionId,
        lastWorkspaceRoot: currentWorkspaceRoot,
        workspaces,
        promptHistory: sessionVM.promptHistory
      });
    } catch {
      // ข้ามถ้า Main Process ยังไม่ถูกรีสตาร์ท
    }
    await renderSessionList();
    await renderKeyVault();
    await refreshWorkspaceTree();
    await refreshBackgroundServices();
  } catch (err) {
    liveAgentStatus = '';
    stopLiveElapsedTicker();
    const msg = String(err?.message || '').includes('ABORTED_BY_USER')
      ? '⏹ หยุดการทำงานของ Agent ตามคำสั่งผู้ใช้แล้ว'
      : `⚠️ Error: ${err.message}`;
    sessionVM.messages.push({ role: 'assistant', content: msg });
    await sessionVM.persistSession(currentWorkspaceRoot).catch(() => {});
    renderChat();
  } finally {
    isChatSending = false;
    $('btn-send-chat').disabled = false;
    $('btn-stop-chat').disabled = true;
  }
}

function wireEvents() {
  initFloatingTooltips();

  const switchLanguage = async (lang) => {
    applyLanguage(lang);
    await api.saveBrainState?.({ lang }).catch(() => {});
  };
  $('btn-lang-th').onclick = () => switchLanguage('th');
  $('btn-lang-en').onclick = () => switchLanguage('en');
  if ($('btn-lang-ja')) $('btn-lang-ja').onclick = () => switchLanguage('ja');
  // ปุ่มสลับภาษาบน Topbar หน้าโปรแกรมหลัก (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  if ($('btn-topbar-lang-th')) $('btn-topbar-lang-th').onclick = () => switchLanguage('th');
  if ($('btn-topbar-lang-en')) $('btn-topbar-lang-en').onclick = () => switchLanguage('en');
  if ($('btn-topbar-lang-ja')) $('btn-topbar-lang-ja').onclick = () => switchLanguage('ja');

  // Settings Left Menu Navigation
  document.querySelectorAll('.settings-nav-item[data-settings-tab]').forEach((btn) => {
    btn.onclick = () => {
      const tab = btn.dataset.settingsTab;
      document.querySelectorAll('.settings-nav-item').forEach((n) => n.classList.toggle('active', n === btn));
      document.querySelectorAll('.settings-pane').forEach((p) => p.classList.add('hidden'));
      $(`settings-pane-${tab}`)?.classList.remove('hidden');
    };
  });

  // Toggle Explorer (ซ่อนเป็นค่าเริ่มต้น)
  $('btn-toggle-explorer').onclick = () => {
    explorerVisible = !explorerVisible;
    $('ide-file-tree').classList.toggle('hidden', !explorerVisible);
  };

  // Session Context Menu (⋮) Actions: Pin / Rename (2-step confirm) / Delete (confirm)
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#session-context-menu') && !e.target.closest('.session-more-btn')) {
      hideSessionContextMenu();
    }
  });

  $('menu-session-pin').onclick = async () => {
    const target = activeMenuSession;
    hideSessionContextMenu();
    if (!target) return;
    const full = await api.loadSession(target.id);
    full.pinned = !full.pinned;
    await api.saveSession(full);
    await renderSessionList();
    showToast(full.pinned
      ? (currentLang === 'th' ? '📌 ปักหมุด Session แล้ว' : '📌 Session pinned')
      : (currentLang === 'th' ? 'เลิกปักหมุด Session แล้ว' : 'Session unpinned'));
  };

  $('menu-session-rename').onclick = () => {
    const target = activeMenuSession;
    hideSessionContextMenu();
    if (!target) return;
    $('input-rename-session').value = target.title || target.id;
    $('modal-rename-session').dataset.sessionId = target.id;
    $('modal-rename-session').classList.remove('hidden');
    $('input-rename-session').focus();
  };

  $('btn-rename-cancel').onclick = () => $('modal-rename-session').classList.add('hidden');
  $('btn-rename-next').onclick = () => {
    const sessionId = $('modal-rename-session').dataset.sessionId;
    const newTitle = $('input-rename-session').value.trim();
    if (!newTitle) {
      showToast(currentLang === 'th' ? 'กรุณากรอกชื่อ Session' : 'Please enter a session name');
      return;
    }
    $('modal-rename-session').classList.add('hidden');
    openConfirmModal({
      title: currentLang === 'th' ? 'ยืนยันการเปลี่ยนชื่อ?' : 'Confirm Rename?',
      desc: currentLang === 'th'
        ? `คุณแน่ใจหรือไม่ว่าต้องการเปลี่ยนชื่อ Session เป็น "${newTitle}"?`
        : `Are you sure you want to rename this session to "${newTitle}"?`,
      danger: false,
      onConfirm: async () => {
        const full = await api.loadSession(sessionId);
        full.title = newTitle;
        await api.saveSession(full);
        if (sessionVM.sessionId === sessionId) {
          sessionVM.sessionTitle = newTitle;
        }
        await renderSessionList();
        showToast(currentLang === 'th' ? 'เปลี่ยนชื่อ Session เรียบร้อย' : 'Session renamed');
      }
    });
  };

  $('menu-session-delete').onclick = () => {
    const target = activeMenuSession;
    hideSessionContextMenu();
    if (!target) return;
    openConfirmModal({
      title: currentLang === 'th' ? 'ยืนยันการลบ Session?' : 'Confirm Delete Session?',
      desc: currentLang === 'th'
        ? `คุณแน่ใจหรือไม่ว่าต้องการลบ "${target.title || target.id}"? การลบไม่สามารถกู้คืนได้`
        : `Are you sure you want to delete "${target.title || target.id}"? This cannot be undone.`,
      danger: true,
      onConfirm: async () => {
        await api.deleteSession(target.id);
        if (target.id === sessionVM.sessionId) {
          sessionVM.resetSession(currentWorkspaceRoot);
          renderChat();
          renderSteps([]);
        }
        await renderSessionList();
        showToast(currentLang === 'th' ? 'ลบ Session เรียบร้อย' : 'Session deleted');
      }
    });
  };

  $('btn-confirm-cancel').onclick = () => {
    pendingConfirmCallback = null;
    $('modal-confirm-action').classList.add('hidden');
  };
  $('btn-confirm-accept').onclick = async () => {
    const cb = pendingConfirmCallback;
    pendingConfirmCallback = null;
    $('modal-confirm-action').classList.add('hidden');
    if (cb) await cb();
  };

  // Frameless Window Controls (Hide / Maximize / Exit)
  $('btn-win-hide').onclick = () => api.minimizeWindow?.();
  $('btn-win-max').onclick = () => api.toggleMaximizeWindow?.();
  $('btn-win-exit').onclick = () => api.closeWindow?.();

  // Bottom-Left Settings & File Viewer Popup Modals
  $('btn-open-settings').onclick = () => $('modal-settings').classList.remove('hidden');
  $('btn-close-settings').onclick = () => $('modal-settings').classList.add('hidden');
  $('btn-close-file-viewer').onclick = () => $('modal-file-viewer').classList.add('hidden');

  $('btn-stop-chat').onclick = async () => {
    $('btn-stop-chat').disabled = true;
    liveAgentStatus = '⏹ กำลังสั่งหยุด Agent...';
    renderChat();
    await sessionVM.abort();
  };

  $('btn-ide-open-folder').onclick = async () => {
    const dir = await api.selectDirectory();
    if (dir) {
      if (!workspaces.includes(dir)) workspaces.push(dir);
      currentWorkspaceRoot = dir;
      await api.saveBrainState?.({ lastWorkspaceRoot: dir, workspaces }).catch(() => {});
      renderWorkspaceList();
      await refreshWorkspaceTree();
      await renderSessionList();
    }
  };
  $('btn-ide-refresh-files').onclick = refreshWorkspaceTree;
  $('btn-insert-file-ref').onclick = () => {
    if (!selectedInspectorFile) return;
    $('chat-input').value = `${$('chat-input').value} @${selectedInspectorFile} `.trimStart();
    $('modal-file-viewer').classList.add('hidden');
    $('chat-input').focus();
  };

  $('btn-sync-hub-now').onclick = async () => {
    $('btn-sync-hub-now').disabled = true;
    try {
      const res = await api.syncHubNow?.();
      if (res?.skipped) {
        showToast('ออฟไลน์อยู่ — ข้ามการ Sync');
      } else {
        const count = res?.openrouterFreeModels?.length || 0;
        $('badge-hub-sync').textContent = `${count} Free`;
        showToast(`อัปเดต Hub สำเร็จ (${count} OpenRouter :free models)`);
      }
    } catch (err) {
      showToast(`Sync ผิดพลาด: ${err.message}`);
    } finally {
      $('btn-sync-hub-now').disabled = false;
    }
  };

  $('btn-open-add-key').onclick = () => {
    editingKeyId = null;
    $('lbl-modal-add-key').textContent = I18N[currentLang].modalAddKeyTitle;
    $('input-key-label').value = '';
    $('input-key-model').value = '';
    $('input-key-secret').type = 'password';
    $('btn-toggle-key-visibility').dataset.tip = currentLang === 'th' ? 'แสดงคีย์' : 'Show Key';
    $('input-key-secret').value = '';
    $('input-key-secret').placeholder = 'AIza... / gsk_... / sk-or-...';
    $('modal-add-key').classList.remove('hidden');
  };
  $('btn-toggle-key-visibility').onclick = () => {
    const inp = $('input-key-secret');
    const isHidden = inp.type === 'password';
    inp.type = isHidden ? 'text' : 'password';
    $('btn-toggle-key-visibility').dataset.tip = isHidden
      ? (currentLang === 'th' ? 'ซ่อนคีย์' : 'Hide Key')
      : (currentLang === 'th' ? 'แสดงคีย์' : 'Show Key');
  };
  $('input-key-provider').onchange = (e) => {
    const prov = FREE_PROVIDER_HUB.find((p) => p.id === e.target.value);
    if (prov) $('input-key-model').placeholder = prov.defaultModel;
  };
  $('btn-add-key-cancel').onclick = () => {
    editingKeyId = null;
    $('modal-add-key').classList.add('hidden');
  };
  $('btn-add-key-confirm').onclick = async () => {
    const confirmBtn = $('btn-add-key-confirm');
    confirmBtn.disabled = true;
    try {
      const payload = {
        provider: $('input-key-provider').value,
        label: $('input-key-label').value,
        model: $('input-key-model').value,
        apiKey: $('input-key-secret').value
      };
      showToast('กำลังทดสอบการเชื่อมต่อ API Key...');
      let res;
      if (editingKeyId) {
        res = await api.updateApiKey({ id: editingKeyId, ...payload });
      } else {
        res = await api.addApiKey(payload);
      }
      if (res?.usable) {
        showToast(`✅ บันทึกและทดสอบผ่าน: ${payload.provider} (${res.testedModel || payload.model}) ใช้งานได้`);
      } else {
        showToast(`⚠️ บันทึกแล้ว แต่ทดสอบไม่ผ่าน (${res?.status || 'error'}): ${res?.error || 'ตรวจสอบคีย์อีกครั้ง'}`);
      }
      editingKeyId = null;
      $('input-key-secret').value = '';
      $('modal-add-key').classList.add('hidden');
      const freshKeysState = await api.cloudListKeys?.().catch(() => null);
      if (freshKeysState?.state) {
        currentCloudState = freshKeysState.state;
      }
      await renderKeyVault();
    } catch (err) {
      showToast(`ผิดพลาด: ${err.message}`);
    } finally {
      confirmBtn.disabled = false;
    }
  };

  $('agent-provider-select').onchange = (e) => { sessionVM.preferredProvider = e.target.value; };
  if ($('agent-trust-select')) {
    $('agent-trust-select').onchange = (e) => {
      sessionVM.trustMode = e.target.value;
      api.saveBrainState?.({ trustMode: sessionVM.trustMode }).catch(() => {});
    };
  }
  $('agent-mode-select').onchange = (e) => {
    const val = e.target.value;
    sessionVM.autoApprove = val === 'auto';
    sessionVM.agentMode = val;
    const tradingBar = $('trading-quick-bar');
    if (tradingBar) tradingBar.classList.toggle('hidden', val !== 'trading');
  };

  document.querySelectorAll('.trading-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const presetId = btn.dataset.preset;
      const preset = TRADING_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      const sym = sanitizeMarketSymbol($('trading-symbol-input')?.value || 'BTCUSDT');
      const tf = $('trading-tf-select')?.value || '1h';
      const input = $('chat-input');
      if (input) {
        input.value = `${preset.prompt}${sym} (Timeframe ${tf})`;
        input.focus();
      }
    });
  });

  // รองรับ Ctrl+V วางภาพเข้าช่องแชท (รอผู้ใช้พิมพ์คำสั่งพ่วงและกดส่งเท่านั้น)
  $('chat-input').addEventListener('paste', (e) => {
    const items = e.clipboardData?.items || [];
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const blob = item.getAsFile();
        if (!blob) continue;
        if (blob.size > 5 * 1024 * 1024) {
          showToast('รูปภาพมีขนาดเกิน 5 MB');
          continue;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || '');
          const base64 = dataUrl.split(',')[1] || '';
          if (base64) {
            pendingPastedImages.push({ mimeType: item.type, base64, dataUrl });
            renderPastedImages();
            showToast('แนบภาพแล้ว — พิมพ์คำสั่งพ่วงแล้วกดส่งได้เลย');
          }
        };
        reader.readAsDataURL(blob);
      }
    }
  });

  $('btn-compact-session').onclick = () => {
    const ok = sessionVM.compactSession();
    renderChat();
    showToast(ok ? 'ย่อบริบท Session เรียบร้อย' : 'บริบทยังสั้นอยู่ ไม่จำเป็นต้องย่อ');
  };
  $('btn-clear-session').onclick = () => {
    sessionVM.resetSession(currentWorkspaceRoot);
    renderChat();
    renderSteps([]);
    renderSessionList();
  };
  $('btn-toggle-progress').onclick = () => {
    $('ide-steps-list').classList.toggle('hidden');
  };
  $('btn-collapse-web-pane').onclick = () => toggleWebPane(false);
  $('btn-open-diff-pane').onclick = () => {
    const pane = $('ide-web-pane');
    const isHidden = pane.classList.contains('hidden');
    if (isHidden || activeRightTab !== 'diff') {
      toggleWebPane(true, 'diff');
    } else {
      toggleWebPane(false);
    }
  };
  $('btn-open-web-pane').onclick = () => {
    const pane = $('ide-web-pane');
    const isHidden = pane.classList.contains('hidden');
    if (isHidden || activeRightTab !== 'web') {
      toggleWebPane(true, 'web');
    } else {
      toggleWebPane(false);
    }
  };
  $('btn-right-tab-diff').onclick = () => switchRightTab('diff');
  $('btn-right-tab-web').onclick = () => switchRightTab('web');
  $('btn-toggle-full-file').onclick = () => {
    diffViewMode = diffViewMode === 'diff' ? 'full' : 'diff';
    renderRightDiffPane();
  };
  $('btn-web-reload').onclick = async () => {
    const url = $('web-preview-url').value.trim();
    if (!url) return;
    try {
      const snap = await api.webVisit?.({ url });
      if (snap) renderWebPreview(snap);
    } catch (err) {
      showToast(`Web Error: ${err.message}`);
    }
  };
  $('btn-send-chat').onclick = () => handleSendChat();
  api.onHubKeyDetected?.(({ provider, key }) => {
    if (!key) return;
    const provSel = $('input-key-provider');
    const keyInput = $('input-key-secret');
    const labelInput = $('input-key-label');
    if (provSel && provider) provSel.value = provider;
    if (keyInput) keyInput.value = key;
    if (labelInput && !labelInput.value) labelInput.value = `${provider || 'free'}-key`;
    $('modal-add-key')?.classList.remove('hidden');
    showToast(`ตรวจพบ API Key (${provider || 'Free'}) จาก Chromium Portal แล้ว!`);
  });
  if ($('btn-translate-th-en')) {
    $('btn-translate-th-en').onclick = async () => {
      const input = $('chat-input');
      const raw = String(input?.value || '').trim();
      if (!raw || !api?.translateThToEn) return;
      const btn = $('btn-translate-th-en');
      btn.disabled = true;
      try {
        const res = await api.translateThToEn({ text: raw });
        if (res?.ok && res.translatedText && !res.skipped) {
          input.value = res.translatedText;
          showToast('แปลไทย → อังกฤษเรียบร้อย (ฟรี 0 LLM Token)');
        } else if (res?.skipped) {
          showToast('ข้อความนี้เป็นภาษาอังกฤษอยู่แล้ว');
        } else {
          showToast(`แปลไม่สำเร็จ (ใช้ข้อความเดิม): ${res?.error || 'Offline'}`);
        }
      } finally {
        btn.disabled = false;
      }
    };
  }
  $('btn-service-dropdown').onclick = (e) => {
    e.stopPropagation();
    $('service-dropdown-panel').classList.toggle('hidden');
  };
  $('btn-clear-stopped-services').onclick = async (e) => {
    e.stopPropagation();
    const updated = await api.clearStoppedServices?.();
    renderServiceListUI(updated || []);
  };
  document.addEventListener('click', (e) => {
    const bar = $('service-status-bar');
    const panel = $('service-dropdown-panel');
    if (bar && panel && !panel.classList.contains('hidden') && !bar.contains(e.target)) {
      panel.classList.add('hidden');
    }
  });
  $('chat-input').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendChat();
      return;
    }
    const el = e.currentTarget;
    if (e.key === 'ArrowUp') {
      const atFirstLine = !el.value.slice(0, el.selectionStart).includes('\n');
      if (atFirstLine) {
        const nextVal = sessionVM.navigatePromptHistory('up', el.value);
        if (nextVal !== null) {
          e.preventDefault();
          el.value = nextVal;
          el.setSelectionRange(el.value.length, el.value.length);
        }
      }
    } else if (e.key === 'ArrowDown' && sessionVM.historyCursor !== -1) {
      const atLastLine = !el.value.slice(el.selectionEnd).includes('\n');
      if (atLastLine) {
        const nextVal = sessionVM.navigatePromptHistory('down', el.value);
        if (nextVal !== null) {
          e.preventDefault();
          el.value = nextVal;
          el.setSelectionRange(el.value.length, el.value.length);
        }
      }
    }
  };
}

let latestTradingState = null;
let selectedChartMarketId = 'XAUUSD';
// กรอบเวลาที่ดูบนกราฟ (M1 คือกรอบที่บอทใช้ตีเส้นแนวโน้ม) (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
let selectedChartTimeframe = 'M1';
let tradingRenderRaf = null;
let pendingTradingState = null;
let lastTradingRenderSig = '';
let isUserScrollingTrading = false;
// ระหว่างกดเมาส์ค้างบนหน้าเทรดห้ามวาดใหม่ ไม่งั้นปุ่มถูกแทนที่ก่อนปล่อยเมาส์และคลิกหาย (17 ธ.ค. 2026 ผู้ใช้สั่ง)
let isUserPressingTrading = false;
document.addEventListener('pointerdown', (ev) => {
  if (ev.target?.closest?.('#trading-positions-list, #trading-market-toggles, #trading-guard-toggles')) isUserPressingTrading = true;
}, true);
function releaseTradingPress() {
  if (!isUserPressingTrading) return;
  // รอให้ event click ทำงานก่อน แล้วค่อยวาด State ล่าสุดที่ค้างไว้
  setTimeout(() => {
    isUserPressingTrading = false;
    if (pendingTradingState) scheduleTradingRender(pendingTradingState);
  }, 0);
}
document.addEventListener('pointerup', releaseTradingPress, true);
document.addEventListener('pointercancel', releaseTradingPress, true);
window.addEventListener('blur', releaseTradingPress);
let tradingScrollResumeTimer = null;
const closingPositionIds = new Set();

function markTradingScrolling() {
  isUserScrollingTrading = true;
  if (tradingScrollResumeTimer) clearTimeout(tradingScrollResumeTimer);
  tradingScrollResumeTimer = setTimeout(() => {
    isUserScrollingTrading = false;
    if (pendingTradingState) {
      const target = pendingTradingState;
      pendingTradingState = null;
      scheduleTradingRender(target);
    }
  }, 240);
}

function buildTradingRenderSig(state) {
  if (!state) return '';
  const openSig = (state.openPositions || []).map((p) => `${p.id}:${p.stopLoss}:${p.unrealizedUsd ?? ''}:${p.slReversePending?.ticket || ''}:${p.slReversePending?.triggerPrice || ''}`).join(',');
  const pendingSig = (state.pendingOrders || []).map((p) => `${p.id}:${p.entryPrice}:${p.stopLoss}:${p.takeProfit}`).join(',');
  // รวมสถานะวิเคราะห์รายคู่เงิน (ราคา/สัญญาณ/คะแนน/Vision/AI/เวลา) เพื่อให้หน้าการ์ดอัปเดตทันทีทุกรอบที่สแกน (6 ธ.ค. 2026 ผู้ใช้สั่ง)
  const analysisSig = Object.values(state.latestAnalyses || {})
    .map((a) => `${a.marketId}:${a.price}:${a.signal}:${a.zoneStatus}:${a.compositeScore}:${a.winProbability}:${a.stopLoss}:${a.takeProfit}:${a.sessionWindow || ''}:${a.visionAnalysis?.checkedAt || ''}:${a.aiAnalysis?.checkedAt || ''}:${a.feedError || ''}`)
    .join(';');
  // รวมลายเซ็นแท่งเทียนล่าสุดของคู่เงินที่แสดงบนกราฟ เพื่อให้กราฟวิ่งเรียลไทม์ทุกแท่ง/ทุก Tick แม้ราคาปิดเท่าเดิม (15 ธ.ค. 2026 ผู้ใช้สั่ง)
  const selM = state.latestAnalyses?.[selectedChartMarketId];
  const selCandles = Array.isArray(selM?.recentCandles) ? selM.recentCandles : [];
  const lastC = selCandles.length > 0 ? selCandles[selCandles.length - 1] : null;
  const cl = selM?.chartLines;
  const chartLinesSig = cl ? `${(cl.supports || []).join('/')}|${(cl.resistances || []).join('/')}|${cl.trigger?.price || ''}|${cl.plan?.sl || ''}:${cl.plan?.tp || ''}|${cl.wedge ? `${cl.wedge.upper?.[1]?.[1]}/${cl.wedge.lower?.[1]?.[1]}` : ''}` : '';
  const chartCandleSig = (lastC ? `${selCandles.length}:${lastC.time || ''}:${lastC.high || ''}:${lastC.low || ''}:${lastC.close || ''}` : '0') + `#${chartLinesSig}`;
  return [
    state.lastScanAt || '',
    `${state.liveView?.at || 0}:${state.liveView?.error || ''}`,
    state.scanning ? 1 : 0,
    state.isRunning ? 1 : 0,
    state.balanceUsd ?? '',
    state.equityUsd ?? '',
    state.unrealizedPnlUsd ?? '',
    state.accountCurrency || '',
    state.mt5Status?.checkedAt || '',
    state.mt5Status?.ok ? 1 : 0,
    state.activityLog?.[0]?.at || '',
    selectedChartMarketId,
    chartCandleSig,
    openSig,
    pendingSig,
    analysisSig
  ].join('|');
}

function scheduleTradingRender(state) {
  if (!state) return;
  latestTradingState = state;
  const statusBadge = $('badge-trading-engine-status');
  if (statusBadge) {
    statusBadge.textContent = state.scanning ? 'SCANNING...' : (state.isRunning ? 'RUNNING' : 'PAUSED');
    statusBadge.className = `badge ${state.isRunning ? 'badge-ok' : 'badge-warn'}`;
  }
  pendingTradingState = state;
  if (isUserScrollingTrading || isUserPressingTrading) return;
  if (tradingRenderRaf) return;
  tradingRenderRaf = requestAnimationFrame(() => {
    tradingRenderRaf = null;
    if (isUserScrollingTrading || isUserPressingTrading) return;
    const target = pendingTradingState;
    pendingTradingState = null;
    if (target) renderTradingMonitor(target);
  });
}

// หน้าจัดการ Order (v2.172.0): สร้างครั้งเดียวตอน init และเปิด/ปิด Poll ตาม Modal เทรด (11 ธ.ค. 2026 ผู้ใช้สั่ง)
let orderManagerView = null;

let tradingHeartbeatTimer = null;
function startTradingRealtimePolling() {
  // รีเซ็ต Dirty-Check Signature เมื่อเปิด Modal และเพิ่ม Lightweight Heartbeat ทุก 3 วินาทีให้กราฟและ Card อัปเดตต่อเนื่อง (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  lastTradingRenderSig = '';
  orderManagerView?.onStudioOpened().catch(() => {});
  if (tradingHeartbeatTimer) clearInterval(tradingHeartbeatTimer);
  tradingHeartbeatTimer = setInterval(() => {
    const modal = $('modal-trading-monitor');
    if (!modal || modal.classList.contains('hidden')) {
      stopTradingRealtimePolling();
      return;
    }
    window.promptStudioAPI?.getTradingState?.()
      .then((st) => { if (st) scheduleTradingRender(st); })
      .catch(() => {});
  }, 3000);
}

function stopTradingRealtimePolling() {
  if (tradingHeartbeatTimer) {
    clearInterval(tradingHeartbeatTimer);
    tradingHeartbeatTimer = null;
  }
  if (tradingRenderRaf) {
    cancelAnimationFrame(tradingRenderRaf);
    tradingRenderRaf = null;
  }
  orderManagerView?.onStudioClosed();
}

function renderTradingChartNow(state) {
  const canvas = $('trading-chart-canvas');
  if (!canvas || !state) return;
  const m = state.latestAnalyses?.[selectedChartMarketId];
  const feedLabel = m?.feedSource === 'MT5_REALTIME' ? 'MT5 REALTIME' : 'YAHOO';
  const frameCandles = (selectedChartTimeframe === 'M1' ? m?.recentCandles : m?.chartFrames?.[selectedChartTimeframe]) || [];
  renderCandlestickChart(canvas, {
    candles: frameCandles,
    trend: trendLines(frameCandles.slice(0, -1)),
    price: m?.price,
    stopLoss: m?.stopLoss,
    takeProfit: m?.takeProfit,
    supportZone: m?.supportZone,
    resistanceZone: m?.resistanceZone,
    // เส้นที่บอทใช้วิเคราะห์ + ไม้ที่เปิดอยู่ของคู่นี้ (18 ธ.ค. 2026 ผู้ใช้สั่ง)
    supports: m?.chartLines?.supports || [],
    resistances: m?.chartLines?.resistances || [],
    trigger: m?.chartLines?.trigger || null,
    plan: m?.chartLines?.plan || null,
    wedge: m?.chartLines?.wedge || null,
    positions: (state.openPositions || [])
      .filter((p) => p.marketId === selectedChartMarketId)
      .map((p) => ({ side: p.side, entry: Number(p.entryPrice), sl: Number(p.stopLoss), tp: Number(p.takeProfit) })),
    decimals: selectedChartMarketId === 'USDJPY' || selectedChartMarketId === 'SOLUSD' ? 3 : (selectedChartMarketId === 'EURUSD' || selectedChartMarketId === 'GBPUSD' || selectedChartMarketId === 'AUDUSD' ? 5 : 2),
    title: `${m?.name || selectedChartMarketId} • ${selectedChartTimeframe} (${feedLabel})`
  });
}

/**
 * ViewModel ของบรรทัด AI บนการ์ดคู่เงิน: มีผล Cloud AI ให้แสดงผล ถ้าไม่มีให้บอกเหตุผลจริง ไม่ค้างที่ "กำลังประมวลผล" (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-4, RULE-14]
 */
function buildAiCardView(m, state) {
  const d = m?.aiDisplay || null;
  const nextSec = d?.nextAt ? Math.max(0, Math.round((Number(d.nextAt) - Date.now()) / 1000)) : 0;
  if (d?.status === 'ok' && d.data) return { ai: d.data, nextSec, icon: '', text: '', tip: '' };
  const t = (th, en, ja) => (currentLang === 'th' ? th : (currentLang === 'ja' ? ja : en));
  const local = m?.aiAnalysis?.modelUsed === 'Local-Quant' && state?.isRunning
    ? ` • Local-Quant: ${m.aiAnalysis.reasonTh || ''}`
    : '';
  const view = (icon, text, tip = '') => ({ ai: null, nextSec, icon, text: text + local, tip });
  if (d?.status === 'error') {
    return view('⚠️', t(`AI ไม่ตอบ • ลองใหม่ใน ${nextSec} วิ`, `AI unavailable • retry in ${nextSec}s`, `AI応答なし • ${nextSec}秒後に再試行`), d.error || '');
  }
  if (d?.inFlight) return view('🧠', t('AI กำลังวิเคราะห์...', 'AI analyzing...', 'AI分析中...'));
  if (state?.executionMode === 'MT5_LOCAL' && !(state?.mt5Status?.ok || state?.mt5Status?.connected)) {
    return view('🔌', t('รอเชื่อมต่อ MT5 ก่อน AI จึงวิเคราะห์ได้', 'Connect MT5 to get AI analysis', 'AI分析にはMT5接続が必要です'), state?.mt5Status?.error || '');
  }
  return view('⏳', t('รอข้อมูลราคาสำหรับ AI', 'Waiting for price data', '価格データ待ち'));
}

/**
 * ViewModel แถบโหมดเงากฎ SL ทอง: ผลจริงเทียบกับผลถ้าใช้กฎใหม่ (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-4, RULE-14, RULE-20]
 */
function buildGoldShadowView(state) {
  const s = state?.goldSlShadow;
  if (!s && state?.executionMode !== 'MT5_LOCAL') return null;
  const t = (th, en, ja) => (currentLang === 'th' ? th : (currentLang === 'ja' ? ja : en));
  const tip = t(
    'โหมดเงา: ลองกฎ SL ใหม่กับไม้ทองโดยไม่แตะไม้จริง',
    'Shadow mode: tries the new gold SL rules without touching real trades',
    'シャドーモード：実際の注文に触れずに金の新SLルールを検証'
  );
  if (!s?.trades) return { text: `🧪🥇 ${t('รอไม้ทองไม้แรก', 'Waiting for the first gold trade', '最初の金取引待ち')}`, tip, color: '#94a3b8' };
  const signed = (n) => `${n >= 0 ? '+' : ''}${Number(n).toFixed(2)}`;
  const diff = Number(s.shadowUsd) - Number(s.actualUsd);
  const detail = t(
    `ตั้งแต่ ${new Date(s.since).toLocaleDateString('th-TH')} • ${s.trades} ไม้ • กฎใหม่ปิดต่างจากเดิม ${s.changed} ไม้ (ดีขึ้น ${s.better} / แย่ลง ${s.worse})`,
    `Since ${new Date(s.since).toLocaleDateString('en-GB')} • ${s.trades} trades • ${s.changed} closed differently (${s.better} better / ${s.worse} worse)`,
    `${new Date(s.since).toLocaleDateString('ja-JP')}から • ${s.trades}件 • ${s.changed}件が別の決済（改善 ${s.better} / 悪化 ${s.worse}）`
  );
  return {
    text: `🧪🥇 ${s.trades} • 📊 ${signed(s.actualUsd)} → 🧪 ${signed(s.shadowUsd)} (${signed(diff)})`,
    tip: `${tip}\n${detail}`,
    color: diff > 0 ? '#34d399' : (diff < 0 ? '#f87171' : '#94a3b8')
  };
}

/**
 * ป้ายสถานะหน้าเทรด: รันอยู่บอกเวลาสแกน, หยุดอยู่บอกว่าหยุดและข้อมูลสดถึงกี่โมง (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-14]
 */
function buildTradingStatusLabel(state) {
  const t = (th, en, ja) => (currentLang === 'th' ? th : (currentLang === 'ja' ? ja : en));
  const clock = (v) => new Date(v).toLocaleTimeString('th-TH');
  if (state.isRunning) {
    return {
      text: state.lastScanAt
        ? t(`สแกนล่าสุด: ${clock(state.lastScanAt)}`, `Last scan: ${clock(state.lastScanAt)}`, `最終スキャン: ${clock(state.lastScanAt)}`)
        : t('ยังไม่เคยสแกน', 'Not scanned yet', '未スキャン'),
      tip: '',
      color: ''
    };
  }
  const stopped = t('บอทหยุดอยู่', 'Bot stopped', 'ボット停止中');
  const at = Number(state.liveView?.at || 0);
  const error = state.liveView?.error || '';
  const fresh = at > 0 ? ` • ${t('ข้อมูลล่าสุด', 'data as of', '最新データ')} ${clock(at)}` : '';
  if (error) {
    return { text: `⚠️ ${stopped} • ${t('ดึงข้อมูลไม่ได้', 'cannot fetch data', 'データ取得不可')}${fresh}`, tip: error, color: '#fbbf24' };
  }
  return { text: stopped + (fresh || ` • ${t('กำลังดึงข้อมูล...', 'fetching data...', 'データ取得中...')}`), tip: '', color: '' };
}

function renderTradingMonitor(state) {
  if (!state) return;
  latestTradingState = state;
  const modal = $('modal-trading-monitor');
  const modalOpen = Boolean(modal && !modal.classList.contains('hidden'));
  if (modalOpen) {
    const sig = buildTradingRenderSig(state);
    if (sig === lastTradingRenderSig) return;
    lastTradingRenderSig = sig;
  }
  const pnlVal = Number(state.totalPnlUsd || 0) + Number(state.unrealizedPnlUsd || 0);
  const pnlSign = pnlVal >= 0 ? '+' : '';
  const curUnit = state.accountCurrency === 'USC' ? 'USC' : 'USD';
  const fmtMoney = (v) => (curUnit === 'USC' ? `${Number(v || 0).toFixed(2)} USC` : `$${Number(v || 0).toFixed(2)}`);
  const badge = $('badge-trading-pnl');
  if (badge) {
    badge.textContent = `${state.isRunning ? 'Auto' : 'Paused'}: ${pnlSign}${fmtMoney(pnlVal)}`;
    badge.className = `badge ${pnlVal >= 0 ? 'badge-ok' : 'badge-warn'}`;
  }
  const statusBadge = $('badge-trading-engine-status');
  if (statusBadge) {
    statusBadge.textContent = state.scanning ? 'SCANNING...' : (state.isRunning ? 'RUNNING' : 'PAUSED');
    statusBadge.className = `badge ${state.isRunning ? 'badge-ok' : 'badge-warn'}`;
  }
  const toggleBtn = $('btn-trading-toggle');
  if (toggleBtn) {
    const running = Boolean(state.isRunning);
    toggleBtn.className = `icon-btn btn-trading-lg ${running ? 'btn-danger' : 'btn-primary'}`;
    toggleBtn.innerHTML = running
      ? '<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5"/></svg><span id="lbl-trading-toggle">Stop</span>'
      : '<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor"><path d="M4.5 3.2L13 8l-8.5 4.8V3.2z"/></svg><span id="lbl-trading-toggle">Start</span>';
  }
  const modeSel = $('trading-exec-mode-select');
  if (modeSel && state.executionMode) {
    modeSel.value = state.executionMode;
  }
  const curSel = $('trading-currency-select');
  if (curSel && state.accountCurrency) {
    curSel.value = state.accountCurrency;
  }
  const fpInput = $('trading-fractal-period');
  if (fpInput && document.activeElement !== fpInput && state.fractalPeriod != null) {
    fpInput.value = String(state.fractalPeriod);
  }
  const minLotInput = $('trading-min-lot');
  if (minLotInput && document.activeElement !== minLotInput && state.minLot != null) {
    minLotInput.value = Number(state.minLot).toFixed(2);
  }
  const scanSel = $('trading-scan-interval');
  if (scanSel && document.activeElement !== scanSel && state.scanIntervalMs != null) {
    scanSel.value = String(state.scanIntervalMs);
  }
  // แสดงสถานะโหมดเดียว M1_ENGULF_BOUNCE (14 ธ.ค. 2026 ผู้ใช้สั่งยกเครื่องการเทรดใหม่) [RULE-17, RULE-20]
  const modeBtn = $('btn-trading-strategy-mode');
  if (modeBtn) {
    modeBtn.setAttribute('aria-pressed', 'true');
    modeBtn.style.color = '#34d399';
    modeBtn.dataset.tip = 'โหมด M1 Engulfing Bounce (2 แท่งกินกัน → รอเด้งทะลุ High/Low • เลื่อน SL สูตร Order Manager อัตโนมัติ)';
  }
  const mt5Badge = $('badge-mt5-health');
  const m = state.mt5Status || {};
  if (mt5Badge) {
    mt5Badge.textContent = m.ok ? `MT5: Online (#${m.login || 'OK'})` : `MT5: ${m.code || 'Offline'}`;
    mt5Badge.className = `badge ${m.ok ? 'badge-ok' : 'badge-warn'}`;
    mt5Badge.dataset.tip = m.ok
      ? `Online (ซ่อนพื้นหลัง): ${m.server || 'Exness MT5'} • Balance: ${m.balance || 0} ${m.currency || 'USD'}`
      : (m.error || 'คลิกไอคอนปลั๊กเพื่อทดสอบเชื่อมต่อ Exness MT5');
  }
  const appBadge = $('badge-mt5-app-installed');
  if (appBadge) {
    appBadge.textContent = m.mt5Installed ? 'MT5 App: Installed' : 'MT5 App: Not Installed';
    appBadge.className = `badge ${m.mt5Installed ? 'badge-ok' : 'badge-warn'}`;
    appBadge.dataset.tip = m.mt5Path || 'ไม่พบ terminal64.exe — กด Auto-Install MT5';
  }
  const pkgBadge = $('badge-mt5-pkg-installed');
  if (pkgBadge) {
    pkgBadge.textContent = m.pythonPkgInstalled ? 'Python Pkg: Ready' : 'Python Pkg: Missing';
    pkgBadge.className = `badge ${m.pythonPkgInstalled ? 'badge-ok' : 'badge-warn'}`;
  }
  const onlineBadge = $('badge-mt5-conn-online');
  if (onlineBadge) {
    const algoTxt = m.tradeAllowed === true ? ' • Algo: ON' : (m.tradeAllowed === false ? ' • Algo: OFF' : '');
    onlineBadge.textContent = m.online || m.ok ? `Status: Online (${m.currency || 'USD'}${algoTxt})` : 'Status: Offline';
    onlineBadge.className = `badge ${m.online || m.ok ? 'badge-ok' : 'badge-warn'}`;
  }
  const fbEl = $('mt5-connect-feedback');
  if (fbEl && m.error && m.code !== 'UNCHECKED') {
    fbEl.style.color = m.ok ? '#34d399' : '#fbbf24';
    fbEl.textContent = m.error;
  }
  if ($('input-mt5-path') && !$('input-mt5-path').value && m.mt5Path) {
    $('input-mt5-path').value = m.mt5Path;
  }
  if (!modalOpen) return;

  const kpi = $('trading-kpi-grid');
  renderTradingChartNow(state);
  if (kpi) {
    kpi.innerHTML = `
      <div class="trading-kpi-card"><span class="muted">Balance (${curUnit})</span><strong>${fmtMoney(state.balanceUsd)}</strong></div>
      <div class="trading-kpi-card"><span class="muted">Equity (${curUnit})</span><strong>${fmtMoney(state.equityUsd)}</strong></div>
      <div class="trading-kpi-card"><span class="muted">Realized P&L</span><strong style="color:${Number(state.totalPnlUsd) >= 0 ? '#34d399' : '#f87171'}">${Number(state.totalPnlUsd) >= 0 ? '+' : ''}${fmtMoney(state.totalPnlUsd)}</strong></div>
      <div class="trading-kpi-card"><span class="muted">Win Rate</span><strong>${Number(state.winRate || 0)}% (${state.wins || 0}W/${state.losses || 0}L)</strong></div>
    `;
  }
  const newsBanner = $('trading-news-banner');
  if (newsBanner) {
    const cal = state.economicCalendar || {};
    const todayEvs = Array.isArray(cal.todayEvents) ? cal.todayEvents : [];
    const highCount = Number(cal.highCountToday || todayEvs.filter((e) => e.impact === 'High').length || 0);
    const medCount = Number(cal.mediumCountToday || todayEvs.filter((e) => e.impact === 'Medium').length || 0);
    if (cal.locked) {
      newsBanner.style.borderColor = '#ef4444';
      newsBanner.innerHTML = `
        <div class="inline-row" style="justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <span style="font-size:12px; color:#fca5a5;"><strong>🔴 ห้ามเทรดช่วงข่าวแดง:</strong> ${escapeHtml(cal.reason || cal.activeEvent || 'งดออกไม้ ±30 นาที')}</span>
          <span class="badge badge-warn" style="font-size:10px;" title="ข่าวเศรษฐกิจที่มีผลต่อทองคำและคู่เงินวันนี้">ข่าววันนี้: แดง ${highCount} • ส้ม ${medCount}</span>
        </div>`;
    } else if (todayEvs.length > 0) {
      newsBanner.style.borderColor = highCount > 0 ? '#f59e0b' : '';
      const chips = todayEvs.slice(0, 5).map((ev) => {
        const icon = ev.impact === 'High' ? '🔴' : '🟠';
        const tip = `${ev.country} (${ev.impact}) ${ev.timeIct} น. ICT | Forecast: ${ev.forecast || '-'} | Prev: ${ev.previous || '-'}`;
        return `<span class="badge ${ev.impact === 'High' ? 'badge-warn' : ''}" style="font-size:10px;" title="${escapeHtml(tip)}">${icon} ${escapeHtml(ev.timeIct)} ${escapeHtml(ev.country)}: ${escapeHtml(ev.title)}</span>`;
      }).join(' ');
      newsBanner.innerHTML = `
        <div class="inline-row" style="justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
          <span style="font-size:12px; color:#fde68a;" title="ปฏิทินข่าวเศรษฐกิจที่มีผลต่อทองคำ (USD) และคู่เงินหลักวันนี้ (เวลาไทย ICT)"><strong>📰 ข่าวเศรษฐกิจวันนี้ (${todayEvs.length}):</strong></span>
          <div class="inline-row" style="gap:4px; flex-wrap:wrap;">${chips}${todayEvs.length > 5 ? `<span class="muted" style="font-size:10px;">+${todayEvs.length - 5} ข่าว</span>` : ''}</div>
        </div>`;
    } else {
      newsBanner.style.borderColor = '';
      newsBanner.innerHTML = `<div class="muted" style="font-size:11px;" title="ดึงจากปฏิทินข่าวเศรษฐกิจรายสัปดาห์ (ForexFactory) ทุก 30 นาที">🟢 <strong>ข่าวเศรษฐกิจวันนี้:</strong> ไม่มีข่าวแรง (High/Medium) ที่มีผลต่อทองคำและคู่เงินหลัก</div>`;
    }
    // ฝังผลวิเคราะห์ AI Market Intel (Fear & Greed + Long/Short Ratio) ลงในแถบข่าวเดิมเพื่อประหยัดทรัพยากร (28 ธ.ค. 2026) [RULE-14, RULE-17]
    const intel = state.marketIntel;
    if (intel && intel.markets) {
      const btcI = intel.markets.BTCUSD;
      const xauI = intel.markets.XAUUSD;
      const fgTxt = intel.fearGreed?.value !== null && intel.fearGreed?.value !== undefined ? `F&G ${intel.fearGreed.value}` : '';
      const btcTxt = btcI && btcI.longRatio !== null ? `BTC Buy ${btcI.longRatio}% / Sell ${btcI.shortRatio}% (Shock ${btcI.shockRisk})` : '';
      const xauTxt = xauI ? `XAU ${xauI.marketBias} (Shock ${xauI.shockRisk})` : '';
      const summaryLine = [fgTxt, btcTxt, xauTxt].filter(Boolean).join(' • ');
      if (summaryLine) {
        newsBanner.insertAdjacentHTML('beforeend', `<div style="margin-top:4px;padding-top:4px;border-top:1px solid rgba(148,163,184,0.18);font-size:10.5px;color:#7dd3fc;">🤖 <strong>AI Market Intel:</strong> ${escapeHtml(summaryLine)}</div>`);
      }
    }
  }
  const allMarkets = ['XAUUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'BTCUSD', 'AUDUSD', 'ETHUSD', 'SOLUSD'];
  const enabledList = Array.isArray(state.enabledMarkets) ? state.enabledMarkets : allMarkets;
  const enabledSet = new Set(enabledList);
  const togglesEl = $('trading-market-toggles');
  if (togglesEl) {
    togglesEl.innerHTML = `<span class="muted" style="font-size:11px; margin-right:4px;">เลือกคู่เทรด (${enabledSet.size}/${allMarkets.length}):</span>` + allMarkets.map((sym) => {
      const on = enabledSet.has(sym);
      return `<button type="button" class="icon-btn btn-xs market-toggle-btn ${on ? 'active' : ''}" data-sym="${sym}" data-tip="${on ? 'คลิกเพื่อปิดการเทรด' : 'คลิกเพื่อเปิดการเทรด'} ${sym}" style="opacity:${on ? '1' : '0.45'};">${on ? '✓' : '✕'} ${sym}</button>`;
    }).join('');
    // สวิตช์กันไล่ราคาทุกคู่ (18 ธ.ค. 2026 ผู้ใช้สั่ง) ค่าเริ่มต้นเปิด
    // ปุ่มตัวกันอยู่การ์ดแยกจากคู่เงิน (19 ธ.ค. 2026 ผู้ใช้สั่ง)
    const guardsEl = $('trading-guard-toggles');
    const guardOn = state.chaseGuardEnabled !== false;
    guardsEl.innerHTML = `<button type="button" class="icon-btn btn-xs chase-guard-btn ${guardOn ? 'active' : ''}" data-tip="ไม่ Buy ใกล้ยอด / ไม่ Sell ใกล้ก้นของ 30 นาทีล่าสุด, ไม่ Buy บนยอดเมื่อยอดเขาต่ำลง, ไม่ Sell ก้นเมื่อปลายเขาสูงขึ้น (ทุกคู่) • Don't buy tops or sell bottoms" style="opacity:${guardOn ? '1' : '0.45'};">${guardOn ? '✓' : '✕'} 🛡 กันไล่ราคา</button>`;
    guardsEl.querySelector('.chase-guard-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ chaseGuard: latestTradingState?.chaseGuardEnabled === false });
      if (st) renderTradingMonitor(st);
    };
    // กันเมฆ Ichimoku ทุกคู่ (19 ธ.ค. 2026 ผู้ใช้สั่ง) ค่าเริ่มต้นเปิด
    const cloudOn = state.cloudGuardEnabled !== false;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs cloud-guard-btn ${cloudOn ? 'active' : ''}" data-tip="ทุกคู่: ไม่เปิดไม้ตอนราคาอยู่ในเมฆ Ichimoku • All pairs: no entry inside the cloud" style="opacity:${cloudOn ? '1' : '0.45'};">${cloudOn ? '✓' : '✕'} ☁ กันเมฆ</button>`);
    guardsEl.querySelector('.cloud-guard-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ cloudGuard: latestTradingState?.cloudGuardEnabled === false });
      if (st) renderTradingMonitor(st);
    };
    // SL/TP ทองตามแนวรับต้าน (19 ธ.ค. 2026 ผู้ใช้สั่ง) ค่าเริ่มต้นปิด = SL แบบเดิม
    const srOn = state.srStopEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs sr-stop-btn ${srOn ? 'active' : ''}" data-tip="ทอง: ตั้ง SL/TP ตามแนวรับต้าน (SL ไกลกว่าเดิม) • Gold: stops at support/resistance" style="opacity:${srOn ? '1' : '0.45'};">${srOn ? '✓' : '✕'} 📐 SL ทองตามแนว</button>`);
    guardsEl.querySelector('.sr-stop-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ srStop: latestTradingState?.srStopEnabled !== true });
      if (st) renderTradingMonitor(st);
    };
    // ปิดเมื่อย่อจากยอดของทอง/BTC (19 ธ.ค. 2026 ผู้ใช้สั่ง) ค่าเริ่มต้นปิด
    const peakOn = state.peakRetraceEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs peak-retrace-btn ${peakOn ? 'active' : ''}" data-tip="ทอง/BTC: ปิดไม้เมื่อกำไรย่อจากยอด • Gold/BTC: close on pullback from peak profit" style="opacity:${peakOn ? '1' : '0.45'};">${peakOn ? '✓' : '✕'} 📉 ย่อจากยอดปิด</button>`);
    guardsEl.querySelector('.peak-retrace-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ peakRetrace: latestTradingState?.peakRetraceEnabled !== true });
      if (st) renderTradingMonitor(st);
    };
    // กฎแท่ง 5 นาที ใช้ทุกคู่เงิน (20-21 ธ.ค. 2026 ผู้ใช้สั่ง) ค่าเริ่มต้นปิด
    const breakoutOn = state.breakoutEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs breakout-btn ${breakoutOn ? 'active' : ''}" data-tip="ทุกคู่: ทะลุไส้แท่ง 5 นาที ทยอยกู้ขาดทุนจนมีกำไร แล้วรอแนวรับแนวต้าน • All pairs: 5-minute breakout, recover losses step by step, then wait for S/R" style="opacity:${breakoutOn ? '1' : '0.45'};">${breakoutOn ? '✓' : '✕'} ⚡ 5 นาที</button>`);
    guardsEl.querySelector('.breakout-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ breakout: latestTradingState?.breakoutEnabled !== true });
      if (st) renderTradingMonitor(st);
    };
    // เจอทรงลิ่มให้รอหลุดเส้นเทรนก่อน (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) ค่าเริ่มต้นปิด ทำงานคู่กับกฎ 5 นาที
    const wedgeOn = state.wedgeWaitEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs wedge-btn ${wedgeOn ? 'active' : ''}" data-tip="เจอทรงลิ่ม รอราคาหลุดเส้นเทรนก่อนเข้าไม้ (ใช้คู่กับกฎ 5 นาที) • Wedge: wait for the trendline break (5-minute rule)" style="opacity:${wedgeOn ? '1' : '0.45'};">${wedgeOn ? '✓' : '✕'} 📐 รอหลุดเส้น</button>`);
    guardsEl.querySelector('.wedge-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ wedgeWait: latestTradingState?.wedgeWaitEnabled !== true });
      if (st) renderTradingMonitor(st);
    };
    // โหมดตรงข้าม: สัญญาณ Buy เปิด Sell (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) ค่าเริ่มต้นปิด
    const inverseOn = state.inverseModeEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs inverse-btn ${inverseOn ? 'active' : ''}" data-tip="สัญญาณ Buy เปิด Sell / Sell เปิด Buy • Opposite mode: trade against the signal" style="opacity:${inverseOn ? '1' : '0.45'};">${inverseOn ? '✓' : '✕'} 🔁 โหมดตรงข้าม</button>`);
    guardsEl.querySelector('.inverse-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ inverseMode: latestTradingState?.inverseModeEnabled !== true });
      if (st) renderTradingStudio(st);
    };

    // กฎเดิมของแท่ง 5 นาที เปิดปิดได้ทีละข้อ ค่าเริ่มต้นเปิด (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
    for (const [key, icon, label, tip] of [
      ['peakClose', '🏔', 'ย่อ 30% ปิด', 'กำไรย่อจากยอด 30% ปิดเก็บกำไร • Close on 30% pullback'],
      ['reverseFlip', '🔄', 'กลับฝั่ง', 'ผิดทางแล้วปิดและเปิดฝั่งตรงข้าม • Stop and reverse'],
      ['levelWait', '🧱', 'รอแนวหลังกำไร', 'ได้กำไรครบรอบแล้วรอแนวรับ/ต้าน • Wait for levels after a profit'],
      ['closeGuard', '🌙', 'ปิดก่อนตลาดปิด', 'ปิดไม้และงดเข้าก่อนตลาดปิด • Close before market close']
    ]) {
      const on = state[`${key}Enabled`] !== false;
      guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs ${key}-btn ${on ? 'active' : ''}" data-tip="${tip}" style="opacity:${on ? '1' : '0.45'};">${on ? '✓' : '✕'} ${icon} ${label}</button>`);
      guardsEl.querySelector(`.${key}-btn`).onclick = async () => {
        const st = await api.setTradingStrategyConfig?.({ [key]: latestTradingState?.[`${key}Enabled`] === false });
        if (st) renderTradingStudio(st);
      };
    }

    // โหมดสมองเลือกกลยุทธ์อัตโนมัติ + ไฟขึ้นเองตามกลยุทธ์ที่บอทกำลังใช้ + แสดงข้อความที่บอทคิด (28 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-20]
    const autoBrainOn = state.autoBrainEnabled !== false;
    const activeMarketId = (typeof selectedTradingMarket !== 'undefined' && selectedTradingMarket) ? selectedTradingMarket : (Object.keys(state.autoBrainDecisions || {})[0] || 'BTCUSD');
    const autoDecision = autoBrainOn
      ? (state.latestAnalyses?.[activeMarketId]?.autoBrain || state.autoBrainDecisions?.[activeMarketId] || null)
      : null;
    const autoPick = autoDecision?.activeKey || '';

    guardsEl.insertAdjacentHTML(
      'beforeend',
      `<button type="button" class="icon-btn btn-xs autobrain-btn ${autoBrainOn ? 'active' : ''}" data-tip="สมองเลือกกลยุทธ์อัตโนมัติตามช่วงเวลา + สภาวะตลาด + ประวัติสมอง พร้อมขึ้นไฟและแสดงสิ่งที่บอทคิด • Auto Brain Strategy Router" style="opacity:${autoBrainOn ? '1' : '0.6'};${autoBrainOn ? 'box-shadow:0 0 0 1.5px #10b981, 0 0 10px rgba(16,185,129,0.45);border-color:#10b981;' : ''}">${autoBrainOn ? '🟢' : '⚪'} 🧠 Auto สมองเลือกเอง</button>`
    );
    guardsEl.querySelector('.autobrain-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ autoBrain: latestTradingState?.autoBrainEnabled === false });
      if (st) renderTradingStudio(st);
    };

    const autoStyle = (key, manualOn) => {
      if (autoBrainOn && autoPick === key) {
        return 'opacity:1;border-color:#10b981;box-shadow:0 0 0 1.5px #10b981, 0 0 12px rgba(16,185,129,0.55);background:rgba(16,185,129,0.16);';
      }
      if (autoBrainOn) return 'opacity:0.35;';
      return `opacity:${manualOn ? '1' : '0.45'};`;
    };
    const autoMark = (key, manualOn) => (autoBrainOn ? (autoPick === key ? '🟢' : '○') : (manualOn ? '✓' : '✕'));

    // กฎ M1 กินแท่ง (กฎเดิมก่อนแยกปุ่ม) ค่าเริ่มต้นปิด (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
    const engulfOn = state.m1EngulfEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs m1engulf-btn ${(autoBrainOn ? autoPick === 'm1Engulf' : engulfOn) ? 'active' : ''}" data-tip="M1: แท่งกินเนื้อแล้วรอเด้ง สวนแท่งใหญ่ • M1 engulf bounce" style="${autoStyle('m1Engulf', engulfOn)}">${autoMark('m1Engulf', engulfOn)} 🕯 M1 กินแท่ง</button>`);
    guardsEl.querySelector('.m1engulf-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ autoBrain: false, m1Engulf: latestTradingState?.m1EngulfEnabled !== true });
      if (st) renderTradingStudio(st);
    };

    // โหมดกวาดไส้ M1 เปิดผสมกับปุ่มอื่นได้ (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) ค่าเริ่มต้นปิด
    const sweepOn = state.wickSweepEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs sweep-btn ${(autoBrainOn ? autoPick === 'wickSweep' : sweepOn) ? 'active' : ''}" data-tip="กวาดไส้แท่งก่อนแล้วย้อน: Sell/Buy บน M1 • M1 wick sweep" style="${autoStyle('wickSweep', sweepOn)}">${autoMark('wickSweep', sweepOn)} 🧹 กวาดไส้ M1</button>`);
    guardsEl.querySelector('.sweep-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ autoBrain: false, wickSweep: latestTradingState?.wickSweepEnabled !== true });
      if (st) renderTradingStudio(st);
    };

    // โหมดแนวย่อย M1 เปิดผสมกับปุ่มอื่นได้ (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) ค่าเริ่มต้นปิด
    const microOn = state.microSrEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs microsr-btn ${(autoBrainOn ? autoPick === 'microSr' : microOn) ? 'active' : ''}" data-tip="ชนแนวรับ Buy ชนแนวต้าน Sell ปิดที่แนวฝั่งตรงข้าม • M1 micro levels" style="${autoStyle('microSr', microOn)}">${autoMark('microSr', microOn)} 📶 แนวย่อย M1</button>`);
    guardsEl.querySelector('.microsr-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ autoBrain: false, microSr: latestTradingState?.microSrEnabled !== true });
      if (st) renderTradingStudio(st);
    };

    // โหมดแท่งอิ่ม เปิดผสมกับปุ่มอื่นได้ (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) ค่าเริ่มต้นปิด
    const fullBarOn = state.fullBarEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs fullbar-btn ${(autoBrainOn ? autoPick === 'fullBar' : fullBarOn) ? 'active' : ''}" data-tip="หลังแท่งอิ่ม แท่งใหม่เปิดสีเดิมให้ตาม กลับสีให้ปิด • Full candle mode" style="${autoStyle('fullBar', fullBarOn)}">${autoMark('fullBar', fullBarOn)} 🟩 แท่งอิ่ม</button>`);
    guardsEl.querySelector('.fullbar-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ autoBrain: false, fullBar: latestTradingState?.fullBarEnabled !== true });
      if (st) renderTradingStudio(st);
    };

    // แถบแสดงกลยุทธ์ที่สมองเลือกแยกตามคู่เงินที่เปิดอยู่ + สถิติ Shadow Learning (ยุบปุ่มยาวๆ ให้ดูง่าย) (28 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
    if (autoBrainOn) {
      const enabledPairs = Array.isArray(state.enabledMarkets) && state.enabledMarkets.length > 0
        ? state.enabledMarkets
        : ['XAUUSD', 'BTCUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD'];
      const sh = state.shadowSummary || null;
      const cardsHtml = enabledPairs.map((mId) => {
        const dec = state.latestAnalyses?.[mId]?.autoBrain || state.autoBrainDecisions?.[mId] || null;
        const mSh = sh?.perMarket?.[mId] || null;
        const isHold = !dec || dec.shadowLearning === true;
        const badge = dec ? dec.activeLabel : '🛡️ รอสแกน / เก็บเงา';
        const reason = dec ? dec.reasonTh : 'กำลังวิเคราะห์กราฟและเทรดเงาเก็บสถิติ...';
        const candRows = Array.isArray(dec?.candidates) && dec.candidates.length > 0
          ? `<details style="margin-top:4px;font-size:10px;color:#94a3b8;"><summary style="cursor:pointer;color:#93c5fd;">📊 ดูคะแนนแต่ละกลยุทธ์ (${dec.candidates.length})${mSh ? ` • เงา ${mSh.settled} ไม้ (WR ${mSh.winRate}%)` : ''}</summary><div style="margin-top:3px;display:flex;flex-direction:column;gap:2px;">${dec.candidates.map((c) => `<div style="display:flex;justify-content:space-between;gap:6px;${c.blocked ? 'opacity:0.5;' : ''}"><span>${escapeHtml(c.labelTh)}</span><span>${c.blocked ? 'BLOCK' : `${c.score} pts`} · ${escapeHtml(c.note || '-')}</span></div>`).join('')}</div></details>`
          : '';
        return `<div style="padding:5px 8px;border-radius:8px;border:1px solid ${isHold ? 'rgba(245,158,11,0.35)' : 'rgba(16,185,129,0.45)'};background:${isHold ? 'rgba(245,158,11,0.08)' : 'rgba(16,185,129,0.12)'};font-size:11px;line-height:1.35;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-weight:700;color:#fff;">
            <span>${escapeHtml(mId)}</span>
            <span style="color:${isHold ? '#fde68a' : '#6ee7b7'};font-weight:600;">${escapeHtml(badge)}</span>
          </div>
          <div style="color:#cbd5e1;font-size:10.5px;margin-top:2px;">${escapeHtml(reason)}</div>${candRows}
        </div>`;
      }).join('');
      const shadowBar = sh
        ? `<div style="font-size:10.5px;color:#fde68a;margin-top:4px;">👻 Shadow Lab: สะสม ${sh.totalSettled} ไม้ (WR ${sh.winRate}% | เปิดอยู่ ${sh.activeShadowOrders}${sh.promotedChallengers?.length ? ` | 🏆 สูตรใหม่ ${sh.promotedChallengers.length}` : ''})</div>`
        : '';
      guardsEl.insertAdjacentHTML(
        'beforeend',
        `<div class="autobrain-pair-grid" style="flex-basis:100%;margin-top:4px;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:6px;">${cardsHtml}</div>${shadowBar}`
      );
    }

    // AI Vision สั่งเข้าไม้ เปิดผสมกับปุ่มอื่นได้ (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) ค่าเริ่มต้นปิด
    const aiPlanOn = state.aiPlanEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs aiplan-btn ${aiPlanOn ? 'active' : ''}" data-tip="AI บอกราคา Buy/Sell พร้อม SL/TP แล้วเปิดไม้เมื่อราคาถึง • AI Vision orders" style="opacity:${aiPlanOn ? '1' : '0.45'};">${aiPlanOn ? '✓' : '✕'} 👁️ AI สั่งเข้าไม้</button>`);
    guardsEl.querySelector('.aiplan-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ aiPlan: latestTradingState?.aiPlanEnabled !== true });
      if (st) renderTradingStudio(st);
    };

    // กันหน้าทุนแล้วเลื่อน SL ตามกำไร ใช้แทนการย่อ 30% (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) ค่าเริ่มต้นปิด
    const trailOn = state.slTrailEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs sltrail-btn ${trailOn ? 'active' : ''}" data-tip="กำไรถึง 2 แท่ง M5 กันหน้าทุน แล้วเลื่อน SL ตามห่าง 2 แท่ง (แทนย่อ 30%) • Break-even and trailing stop" style="opacity:${trailOn ? '1' : '0.45'};">${trailOn ? '✓' : '✕'} 🔒 เลื่อน SL</button>`);
    guardsEl.querySelector('.sltrail-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ slTrail: latestTradingState?.slTrailEnabled !== true });
      if (st) renderTradingStudio(st);
    };

    // รอแท่ง 1 นาทีปิด: บอทเลือกตามหรือสวนเอง (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) ค่าเริ่มต้นปิด
    const confirmOn = state.confirmCloseEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs confirm-btn ${confirmOn ? 'active' : ''}" data-tip="ปิดเลยแนว = ตาม / แตะแล้วปิดกลับ = สวน (แทนโหมดตรงข้าม) • Wait for the M1 close" style="opacity:${confirmOn ? '1' : '0.45'};">${confirmOn ? '✓' : '✕'} ⏱ รอแท่งปิด</button>`);
    guardsEl.querySelector('.confirm-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ confirmClose: latestTradingState?.confirmCloseEnabled !== true });
      if (st) renderTradingStudio(st);
    };

    // กรองแรง Bear (ทองกับ BTC): เปิดได้แค่ Sell (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) ค่าเริ่มต้นปิด
    const bearOn = state.bearSellEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs bearsell-btn ${bearOn ? 'active' : ''}" data-tip="ทอง -1.4 / BTC -50 ไม้ Buy เปลี่ยนเป็น Sell • Strong Bears: sell only" style="opacity:${bearOn ? '1' : '0.45'};">${bearOn ? '✓' : '✕'} 🐻 แรง Bear</button>`);
    guardsEl.querySelector('.bearsell-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ bearSell: latestTradingState?.bearSellEnabled !== true });
      if (st) renderTradingStudio(st);
    };

    // โหมดเทรนด์: บอทเลือกเองว่าตลาดแคบหรือมีเทรนด์ (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) ค่าเริ่มต้นปิด
    const modeOn = state.trendModeEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs trendmode-btn ${modeOn ? 'active' : ''}" data-tip="มีเทรนด์: เข้าตามเทรนด์ต่อ ไม่รอแนวรับ/ต้าน • Trend mode: keep following the trend" style="opacity:${modeOn ? '1' : '0.45'};">${modeOn ? '✓' : '✕'} 🧭 โหมดเทรนด์</button>`);
    guardsEl.querySelector('.trendmode-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ trendMode: latestTradingState?.trendModeEnabled !== true });
      if (st) renderTradingStudio(st);
    };

    // กฎเส้นแนวโน้มยอดต่อยอดจาก M1 (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) ค่าเริ่มต้นปิด
    const trendOn = state.trendLineEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs trend-btn ${trendOn ? 'active' : ''}" data-tip="ทุกคู่ (กฎ 5 นาที): แตะเส้นยอดที่ต่ำลง หรือแตะเส้นบนในขาขึ้น จะงด Buy • All pairs: no Buy after touching the trendline" style="opacity:${trendOn ? '1' : '0.45'};">${trendOn ? '✓' : '✕'} 📈 เส้นแนวโน้ม</button>`);
    guardsEl.querySelector('.trend-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ trendLine: latestTradingState?.trendLineEnabled !== true });
      if (st) renderTradingMonitor(st);
    };
    // สวิตช์ไม้สวนที่ SL (19 ธ.ค. 2026 ผู้ใช้สั่ง) ค่าเริ่มต้นปิด
    const reverseOn = state.slReverseEnabled === true;
    guardsEl.insertAdjacentHTML('beforeend', `<button type="button" class="icon-btn btn-xs sl-reverse-btn ${reverseOn ? 'active' : ''}" data-tip="วาง Stop Order ฝั่งตรงข้ามที่จุด SL (ไม่ผ่านตัวกรอง) • Reverse order at stop loss" style="opacity:${reverseOn ? '1' : '0.45'};">${reverseOn ? '✓' : '✕'} 🔁 ไม้สวนที่ SL</button>`);
    guardsEl.querySelector('.sl-reverse-btn').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ slReverse: latestTradingState?.slReverseEnabled !== true });
      if (st) renderTradingMonitor(st);
    };
    togglesEl.querySelectorAll('.market-toggle-btn').forEach((btn) => {
      btn.onclick = async () => {
        const sym = btn.dataset.sym;
        const nextSet = new Set(Array.isArray(latestTradingState?.enabledMarkets) ? latestTradingState.enabledMarkets : allMarkets);
        if (nextSet.has(sym)) nextSet.delete(sym);
        else nextSet.add(sym);
        const st = await api.setTradingEnabledMarkets?.({ enabledMarkets: Array.from(nextSet) });
        if (st) renderTradingMonitor(st);
      };
    });
  }
  const marketsGrid = $('trading-markets-grid');
  if (marketsGrid) {
    // แสดงครบทั้ง 6 คู่เงินเสมอ แม้บางคู่ยัง Sync ข้อมูลรอบแรกไม่เสร็จ (กันการ์ดหายหลังอัปเดตเวอร์ชัน) (9 ธ.ค. 2026)
    const entries = allMarkets.map((id) => ({ id, data: state.latestAnalyses?.[id] || null }));
    marketsGrid.innerHTML = entries.map(({ id, data: m }) => {
      const isOn = enabledSet.has(id);
      // คู่ที่โหลดราคาไม่ได้: บอกเหตุผลจริงแทนการค้างที่ SYNCING (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-14]
      if (m?.feedError) {
        const feedMsg = currentLang === 'th' ? 'โหลดข้อมูลราคาไม่ได้ กำลังลองใหม่อัตโนมัติ' : (currentLang === 'ja' ? '価格データを読み込めません。自動で再試行中' : 'Price data unavailable. Retrying automatically');
        return `
        <div class="trading-market-card" style="opacity:${isOn ? '0.78' : '0.45'};">
          <div class="inline-row" style="justify-content:space-between; align-items:center;">
            <strong>${escapeHtml(id)}</strong>
            <span class="badge badge-warn">${isOn ? 'NO DATA' : 'PAUSED'}</span>
          </div>
          <div class="muted" style="font-size:12px; margin-top:8px; color:#fbbf24;" title="${escapeHtml(m.feedError)}">⚠️ ${escapeHtml(feedMsg)}</div>
        </div>`;
      }
      if (!m) {
        return `
        <div class="trading-market-card" style="opacity:${isOn ? '0.78' : '0.45'};">
          <div class="inline-row" style="justify-content:space-between; align-items:center;">
            <strong>${escapeHtml(id)}</strong>
            <span class="badge">${isOn ? 'SYNCING...' : 'PAUSED'}</span>
          </div>
          <div class="muted" style="font-size:12px; margin-top:8px;">กำลังซิงค์ข้อมูลราคาและสัญญาณเทคนิครอบแรก...</div>
        </div>`;
      }
      const sc = m.sessionContext || {};
      const mn = m.marketNews || null;
      const mnToday = Array.isArray(mn?.todayEvents) ? mn.todayEvents : [];
      const mnTip = mnToday.length > 0
        ? mnToday.map((ev) => `${ev.impact === 'High' ? '🔴' : '🟠'} ${ev.timeIct} น. [${ev.country}] ${ev.title}${ev.forecast ? ` (F:${ev.forecast})` : ''}`).join(' | ')
        : `ไม่มีข่าว High/Medium ที่มีผลต่อ ${id} (${(mn?.currencies || []).join('/') || 'USD'}) ในวันนี้`;
      const mnBadgeText = mn?.locked
        ? `🔴 ช่วงข่าวแดง ±30 น.: ${mn.activeEvent || 'งดออกไม้'}`
        : (mnToday.length > 0
          ? `${Number(mn.highCountToday || 0) > 0 ? '🔴' : '🟠'} ข่าววันนี้ (${mnToday.length}): ${mn.nextEvent ? `${mn.nextEvent.timeIct} น. ${mn.nextEvent.country} ${mn.nextEvent.title}` : mnToday[0].title}`
          : `🟢 วันนี้ไม่มีข่าวแรง (${(mn?.currencies || []).join('/') || 'USD'})`);
      const mnColor = mn?.locked ? '#fca5a5' : (Number(mn?.highCountToday || 0) > 0 ? '#fda4af' : (mnToday.length > 0 ? '#fdba74' : '#86efac'));
      const aiView = buildAiCardView(m, state);
      const ai = aiView.ai;
      const vis = m.visionAnalysis || null;
      return `
        <div class="trading-market-card" style="opacity:${isOn ? '1' : '0.48'};">
          <div class="inline-row" style="justify-content:space-between; align-items:center;">
            <strong>${escapeHtml(m.name)}</strong>
            <span class="badge ${!isOn ? '' : (m.signal === 'BUY' ? 'badge-ok' : (m.signal === 'SELL' ? 'badge-warn' : ''))}">${isOn && !m.paused ? `${escapeHtml(m.signal)} (${m.winProbability}%)` : 'PAUSED'}</span>
          </div>
          <div style="font-size:16px; font-weight:700; margin:4px 0;">${m.price} <span class="badge" style="font-size:10px;">${escapeHtml(m.zoneStatus || 'FRACTAL_WAIT')}</span> <span class="badge ${m.activePlan === 'STAND_BY' ? 'badge-warn' : 'badge-ok'}" style="font-size:10px;">${escapeHtml(m.activePlan || 'PLAN_A_FRACTALS')}</span></div>
          ${m.todaySim?.reason ? `<div class="muted" style="font-size:11px; color:#7dd3fc;">🧪 Sim วันนี้ (${m.todaySim.todayBars || 0} แท่ง): ${escapeHtml(m.todaySim.reason)}</div>` : ''}
          <div class="muted" style="font-size:12px;">แนวรับ: <strong>${m.supportLevel ?? '-'}</strong> • แนวต้าน: <strong>${m.resistanceLevel ?? '-'}</strong></div>
          ${m.paused
            ? `<div class="muted" style="font-size:12px;">RSI: ${m.rsi14}</div>`
            : `<div class="muted" style="font-size:12px;">Score: <strong>${m.compositeScore}/100</strong> • M1 Scalping (P${m.fractal?.period || state.fractalPeriod || 2}) • Lot ${Number(state.minLot || 0.01).toFixed(2)}–${Number(state.maxLot || 1).toFixed(2)}</div>
          <div class="muted" style="font-size:12px;">SL: ${m.stopLoss} | Trailing Cap: ${m.takeProfit} | RSI: ${m.rsi14}</div>`}
          <div class="muted" style="font-size:11px; color:#c4b5fd;">📐 ${escapeHtml(m.patternSummary?.labelTh || 'ไซด์เวย์ปกติ')}</div>
          ${vis ? `<div class="muted" style="font-size:11px; color:#f9a8d4;">👁️ Vision (${escapeHtml(vis.visionBias)} ${vis.confidence}% • ${escapeHtml(vis.pattern || '')}): ${escapeHtml(vis.reasonTh || '-')}</div>` : ''}
          <div class="muted" style="font-size:11px; margin-top:4px; color:#93c5fd;">🌐 ${escapeHtml(sc.sessionName || '-')} (${escapeHtml(sc.ictHour || '')})</div>
          ${m.htfTrend?.hasHtfData ? `<div class="muted" style="font-size:11px; color:${m.htfTrend.allowedSide === 'BUY' ? '#86efac' : (m.htfTrend.allowedSide === 'SELL' ? '#fca5a5' : '#fde68a')};" title="${escapeHtml(m.htfTrend.reason || '')}">📊 ${escapeHtml(m.htfTrend.labelTh)} → ${m.htfTrend.allowedSide === 'HOLD' ? 'รอสอดคล้อง' : `เน้น ${m.htfTrend.allowedSide}`}</div>` : ''}
          ${Number(m.recovery?.accumulatedLossUsd || 0) > 0 ? `<div class="muted" style="font-size:11px; color:${m.recovery?.capped ? '#f87171' : '#fbbf24'};" title="${escapeHtml(`SL-Zone Stop-Reverse Recovery: ยอดรอคืนทุน $${Number(m.recovery.accumulatedLossUsd).toFixed(2)} | รอบ ${Number(m.recovery.attempts || 0)}/3${m.recovery.capped ? ' (ครบ Safety Cap แล้ว)' : ' (พร้อมปิดทันทีเมื่อได้ทุนคืนครบ)'}`)}">🛡️ -$${Number(m.recovery.accumulatedLossUsd).toFixed(2)} (${Number(m.recovery.attempts || 0)}/3${m.recovery?.capped ? ' CAP' : ''})</div>` : ''}
          <div class="muted" style="font-size:11px; color:${mnColor};" title="${escapeHtml(mnTip)}">🗓️ ${escapeHtml(mnBadgeText)}</div>
          <div class="muted" style="font-size:11px;">📅 ${escapeHtml(ai?.sessionSummary || sc.yesterdaySummary || '-')}</div>
          <div class="muted" style="font-size:11px; color:#fcd34d;">⚖️ ${escapeHtml(ai?.psychologyNote || sc.psychologyNote || '-')}</div>
          ${ai ? (() => {
            const aiSig = String(ai.aiSignal || 'HOLD').toUpperCase();
            const aiConf = Number(ai.aiConfidence || 0);
            const aiBadgeColor = aiSig === 'BUY' ? '#86efac' : (aiSig === 'SELL' ? '#fca5a5' : '#fde68a');
            const aiSummaryText = ai.reasonTh || ai.newsImpact || ai.psychologyNote || 'กำลังประเมินแนวโน้มตลาด';
            const aiTitle = currentLang === 'th' ? 'AI วิเคราะห์:' : (currentLang === 'ja' ? 'AI分析:' : 'AI Analysis:');
            const secUnit = currentLang === 'th' ? 'วิ' : (currentLang === 'ja' ? '秒' : 's');
            return `<div class="muted" style="font-size:11px; margin-top:3px; padding:4px 6px; border-radius:6px; background:rgba(167,243,208,0.07); border:1px solid rgba(167,243,208,0.18); color:#a7f3d0;">🧠 <strong>${aiTitle}</strong> <span style="color:${aiBadgeColor}; font-weight:700;">${escapeHtml(aiSig)}${aiConf > 0 ? ` (${aiConf}%)` : ''}</span> <span style="opacity:0.75;">• ${escapeHtml(ai.modelUsed || 'LLM')} • ~${aiView.nextSec}${secUnit}</span><div style="color:#e2e8f0; margin-top:2px;">${escapeHtml(aiSummaryText)}</div></div>`;
          })() : `<div class="muted" style="font-size:11px; margin-top:3px; color:#94a3b8;" title="${escapeHtml(aiView.tip)}">${aiView.icon} ${escapeHtml(aiView.text)}</div>`}
          <div class="muted" style="font-size:11px; margin-top:4px;">${m.botStatus && !m.paused ? `🤖 ${escapeHtml(m.botStatus)}` : (m.reasons || []).slice(0, 2).map(escapeHtml).join(' • ')}</div>
          ${!m.paused && (m.botThinking || []).length ? `<ul class="muted" style="font-size:10.5px; margin:3px 0 0; padding-left:15px; line-height:1.45;">${m.botThinking.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : ''}
        </div>
      `;
    }).join('');
  }
  const posList = $('trading-positions-list');
  if (posList) {
    const open = state.openPositions || [];
    const pending = state.pendingOrders || [];
    const pendingHtml = pending.map((pd) => {
      const modeBadge = pd.mt5Ticket
        ? `<span class="badge badge-warn" style="font-size:10px;">PENDING #${escapeHtml(pd.mt5Ticket)}</span>`
        : `<span class="badge badge-warn" style="font-size:10px;">PENDING ${escapeHtml(pd.orderType || 'LIMIT')}</span>`;
      return `
        <div class="trading-ledger-row">
          <span>${modeBadge} <strong>${escapeHtml(pd.marketId)}</strong> ${escapeHtml(pd.orderType || pd.side)} @ ${pd.pendingPrice} (SL ${pd.stopLoss} / TP ${pd.takeProfit})</span>
          <span class="muted">รอเกี่ยว OR</span>
        </div>
      `;
    }).join('');
    posList.innerHTML = (open.length === 0 && pending.length === 0)
      ? '<div class="muted" style="font-size:12px;">ยังไม่มีออเดอร์ที่เปิดอยู่</div>'
      : pendingHtml + open.map((p) => {
          const cur = state.latestAnalyses?.[p.marketId]?.price || p.entryPrice;
          const diff = p.side === 'BUY' ? cur - p.entryPrice : p.entryPrice - cur;
          const upnl = diff * p.units;
          const modeBadge = p.mt5Ticket
            ? `<span class="badge badge-ok" style="font-size:10px;">MT5 #${escapeHtml(p.mt5Ticket)}</span>`
            : `<span class="badge badge-warn" style="font-size:10px;">${escapeHtml(p.executionMode || 'PAPER')}</span>`;
          return `
            <div class="trading-ledger-row">
              <span>${modeBadge} <strong>${escapeHtml(p.marketId)}</strong> ${escapeHtml(p.side)} @ ${p.entryPrice} (SL ${p.stopLoss} / TP ${p.takeProfit})</span>
              <span style="color:${upnl >= 0 ? '#34d399' : '#f87171'}">${upnl >= 0 ? '+' : ''}${fmtMoney(upnl)}</span>
              <button type="button" class="icon-btn btn-xs btn-close-pos" data-pos-id="${escapeHtml(p.id)}" data-tip="${closingPositionIds.has(p.id) ? 'กำลังปิด...' : 'ปิดออเดอร์นี้ทันที'}" ${closingPositionIds.has(p.id) ? 'disabled' : ''}>${closingPositionIds.has(p.id) ? '⏳' : '✕'}</button>
            </div>
          `;
        }).join('');
    posList.querySelectorAll('.btn-close-pos').forEach((btn) => {
      btn.onclick = async () => {
        const posId = btn.dataset.posId;
        if (closingPositionIds.has(posId)) return;
        closingPositionIds.add(posId);
        btn.disabled = true;
        btn.textContent = '⏳';
        let res = null;
        try {
          res = await api.closeTradingPosition?.({ positionId: posId });
        } catch (err) {
          res = { ok: false, error: err?.message };
        } finally {
          closingPositionIds.delete(posId);
        }
        if (res?.ok) showToast(currentLang === 'th' ? 'ปิดออเดอร์แล้ว' : (currentLang === 'ja' ? '注文を決済しました' : 'Order closed'));
        else showToast(res?.error || (currentLang === 'th' ? 'ปิดออเดอร์ไม่สำเร็จ' : (currentLang === 'ja' ? '決済できませんでした' : 'Could not close the order')));
        lastTradingRenderSig = ''; // ปุ่มต้องกลับจาก ⏳ แม้รายการไม้ไม่เปลี่ยน
        renderTradingMonitor(res?.state || latestTradingState);
      };
    });
  }
  const shadowRow = $('trading-gold-shadow');
  if (shadowRow) {
    const view = buildGoldShadowView(state);
    shadowRow.classList.toggle('hidden', !view);
    if (view) {
      shadowRow.textContent = view.text;
      shadowRow.title = view.tip;
      shadowRow.style.color = view.color;
    }
  }
  const closedList = $('trading-closed-list');
  if (closedList) {
    const closed = (state.closedTrades || []).slice(0, 8);
    closedList.innerHTML = closed.length === 0
      ? ''
      : closed.map((c) => {
        const modeTag = c.mt5Ticket ? `MT5 #${c.mt5Ticket}` : (c.executionMode || 'PAPER');
        return `
        <div class="trading-ledger-row muted">
          <span>[${escapeHtml(modeTag)}] ${escapeHtml(c.marketId)} ${escapeHtml(c.side)} (${c.entryPrice} → ${c.exitPrice}) • ${escapeHtml(c.closeReason)}</span>
          <strong style="color:${c.pnlUsd >= 0 ? '#34d399' : '#f87171'}">${c.pnlUsd >= 0 ? '+' : ''}${fmtMoney(c.pnlUsd)}</strong>
        </div>
      `;
      }).join('');
  }
  const lastScanLbl = $('lbl-trading-last-scan');
  if (lastScanLbl) {
    const statusLabel = buildTradingStatusLabel(state);
    lastScanLbl.textContent = statusLabel.text;
    lastScanLbl.title = statusLabel.tip;
    lastScanLbl.style.color = statusLabel.color;
  }
  const logEl = $('trading-activity-log');
  if (logEl) {
    const prevScrollTop = logEl.scrollTop;
    const logs = (state.activityLog || []).slice(0, 15);
    logEl.innerHTML = logs.length === 0
      ? '<div class="muted" style="font-size:11px;">ยังไม่มีประวัติการสแกนหรือส่งออเดอร์</div>'
      : logs.map((entry) => {
          const t = entry.at ? new Date(entry.at).toLocaleTimeString('th-TH') : '';
          const color = entry.type === 'MT5_ERROR'
            ? '#f87171'
            : (entry.type === 'TRAILING_SL'
              ? '#38bdf8'
              : (entry.type === 'OPEN_MT5' || entry.type === 'CLOSE' ? '#34d399' : '#94a3b8'));
          return `<div class="trading-ledger-row" style="font-size:11px; color:${color};"><span>[${escapeHtml(t)}] ${escapeHtml(entry.message)}</span></div>`;
        }).join('');
    if (prevScrollTop > 0) logEl.scrollTop = prevScrollTop;
  }
}

async function init() {
  wireEvents();
  applyLanguage('en');
  renderWorkspaceList();
  renderChat();
  renderSteps([]);

  // กู้คืนสมองกลาง (~/.telmenty/brain/state.json): Language + Multi-Workspace + Session ล่าสุด
  try {
    const brain = await api.getBrainState?.();
    if (brain?.trustMode && $('agent-trust-select')) {
      sessionVM.trustMode = brain.trustMode;
      $('agent-trust-select').value = brain.trustMode;
    }
    if (brain?.lang === 'th' || brain?.lang === 'en' || brain?.lang === 'ja') {
      applyLanguage(brain.lang);
    } else if (api.detectAppLocale) {
      // ตรวจจับภาษาอัตโนมัติจาก Network Region / OS Locale ในการเปิดครั้งแรก (16 ธ.ค. 2026 ผู้ใช้สั่ง)
      const detected = await api.detectAppLocale().catch(() => null);
      if (detected?.lang) {
        applyLanguage(detected.lang);
        await api.saveBrainState?.({ lang: detected.lang }).catch(() => {});
      }
    }
    if (Array.isArray(brain?.workspaces)) {
      workspaces = brain.workspaces.filter(Boolean);
    }
    if (brain?.lastWorkspaceRoot) {
      if (!workspaces.includes(brain.lastWorkspaceRoot)) workspaces.push(brain.lastWorkspaceRoot);
      currentWorkspaceRoot = brain.lastWorkspaceRoot;
    } else if (workspaces.length > 0) {
      currentWorkspaceRoot = workspaces[0];
    }
    renderWorkspaceList();
    if (currentWorkspaceRoot) {
      await refreshWorkspaceTree();
    }
    if (Array.isArray(brain?.promptHistory)) {
      sessionVM.loadPromptHistory(brain.promptHistory);
    }
    if (brain?.lastSessionId) {
      try {
        const saved = await api.loadSession(brain.lastSessionId);
        sessionVM.loadFromData(saved);
        renderChat();
        renderSteps(sessionVM.steps);
      } catch {
        // ข้ามถ้า Session เดิมถูกลบไปแล้ว
      }
    }
  } catch (err) {
    console.error('getBrainState error:', err);
  }

  try {
    await renderKeyVault();
  } catch (err) {
    console.error('renderKeyVault error:', err);
  }
  try {
    await renderSessionList();
  } catch (err) {
    console.error('renderSessionList error:', err);
  }
  await refreshBackgroundServices();
  const openTradingMonitorDirect = async () => {
    $('modal-trading-monitor')?.classList.remove('hidden');
    const [st, mt5Cfg] = await Promise.all([
      api.getTradingState?.(),
      api.getMt5Config?.()
    ]);
    // ดึงกราฟแท่งเทียนสด + Card วิเคราะห์ + ออเดอร์เปิดทันทีเมื่อเปิดหน้าเทรด (ไม่ค้างหน้าเดิมแม้ PAUSED — 16 ธ.ค. 2026 ผู้ใช้สั่ง)
    api.scanTradingNow?.().then((fresh) => {
      if (fresh) scheduleTradingRender(fresh);
    }).catch(() => {});
    if (mt5Cfg) {
      if ($('input-mt5-path')) $('input-mt5-path').value = mt5Cfg.path || '';
      if ($('input-mt5-login')) $('input-mt5-login').value = mt5Cfg.login || '';
      if ($('input-mt5-server')) $('input-mt5-server').value = mt5Cfg.server || '';
      if ($('chk-mt5-autolaunch')) $('chk-mt5-autolaunch').checked = mt5Cfg.autoLaunch !== false;
      if ($('input-mt5-password')) {
        $('input-mt5-password').placeholder = mt5Cfg.passwordDecryptFailed
          ? 'กรุณากรอก MT5 Password ใหม่ (ย้ายเครื่อง)'
          : (mt5Cfg.hasPassword ? '•••••••• (Saved — Leave blank to keep)' : 'MT5 Password');
      }
      if (mt5Cfg.passwordDecryptFailed && $('mt5-connect-feedback')) {
        $('mt5-connect-feedback').style.color = '#fbbf24';
        $('mt5-connect-feedback').textContent = 'ตรวจพบรหัส MT5 จากเครื่องเดิมที่ไม่สามารถถอดรหัสข้ามเครื่องได้ กรุณากรอกรหัสผ่าน MT5 ใหม่แล้วกด Save & Connect';
      }
    }
    if (st) renderTradingMonitor(st);
    startTradingRealtimePolling();
    // รีเฟรชสถานะ MT5 App / Python Pkg / Online สดๆ ทุกครั้งที่เปิดหน้าต่าง Trading (1 ธ.ค. ผู้ใช้แจ้ง)
    api.checkMt5Status?.().then(async (mt5Res) => {
      if (mt5Res) {
        const refreshed = await api.getTradingState?.().catch(() => null);
        if (refreshed) {
          renderTradingMonitor(refreshed);
        } else if (latestTradingState) {
          latestTradingState.mt5Status = mt5Res;
          renderTradingMonitor(latestTradingState);
        }
      }
    }).catch(() => {});
  };

  // Popup 1-Click Auto-Setup Wizard (Python 3.12 + pip/MetaTrader5 + Exness MT5) พร้อม Progress Bar และ Error Detail (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  let mt5WizardRunning = false;
  let unsubMt5WizardProgress = null;
  const setWizardStepBadge = (elId, status) => {
    const el = $(elId);
    if (!el) return;
    if (status === 'ok') { el.textContent = 'พร้อมใช้งาน'; el.className = 'badge badge-ok'; }
    else if (status === 'working') { el.textContent = 'กำลังติดตั้ง...'; el.className = 'badge badge-warn'; }
    else if (status === 'error') { el.textContent = 'ล้มเหลว'; el.className = 'badge badge-err'; }
    else { el.textContent = 'รอติดตั้ง'; el.className = 'badge'; }
  };

  const runMt5SetupWizard = async ({ prereq = null, openTradingOnSuccess = true } = {}) => {
    const wizModal = $('modal-mt5-setup-wizard');
    if (!wizModal) {
      if (openTradingOnSuccess) await openTradingMonitorDirect();
      return;
    }
    wizModal.classList.remove('hidden');
    $('mt5-wizard-error-box')?.classList.add('hidden');
    $('btn-mt5-wizard-retry')?.classList.add('hidden');
    $('btn-mt5-wizard-skip-paper')?.classList.add('hidden');
    if ($('mt5-wizard-error-detail')) $('mt5-wizard-error-detail').textContent = '';

    setWizardStepBadge('mt5-wiz-step-python', prereq?.pythonOk ? 'ok' : 'working');
    setWizardStepBadge('mt5-wiz-step-pkg', prereq?.pkgOk ? 'ok' : 'pending');
    setWizardStepBadge('mt5-wiz-step-app', prereq?.mt5AppOk ? 'ok' : 'pending');

    const updateProgressUi = (p = {}) => {
      const pct = Math.max(0, Math.min(100, Number(p.percent) || 0));
      if ($('mt5-wizard-progress-bar')) {
        $('mt5-wizard-progress-bar').style.width = `${pct}%`;
        $('mt5-wizard-progress-bar').style.background = p.step === 'error'
          ? 'linear-gradient(90deg,#ef4444,#dc2626)'
          : 'linear-gradient(90deg,#38bdf8,#22c55e)';
      }
      if ($('mt5-wizard-percent')) $('mt5-wizard-percent').textContent = `${pct}%`;
      if ($('mt5-wizard-status-text') && p.message) $('mt5-wizard-status-text').textContent = p.message;
      if (p.step === 'python') setWizardStepBadge('mt5-wiz-step-python', 'working');
      if (p.step === 'pip' || p.step === 'pkg') {
        setWizardStepBadge('mt5-wiz-step-python', 'ok');
        setWizardStepBadge('mt5-wiz-step-pkg', 'working');
      }
      if (p.step === 'mt5') {
        setWizardStepBadge('mt5-wiz-step-python', 'ok');
        setWizardStepBadge('mt5-wiz-step-pkg', 'ok');
        setWizardStepBadge('mt5-wiz-step-app', 'working');
      }
      if (p.step === 'done') {
        setWizardStepBadge('mt5-wiz-step-python', 'ok');
        setWizardStepBadge('mt5-wiz-step-pkg', 'ok');
        setWizardStepBadge('mt5-wiz-step-app', 'ok');
      }
    };

    if (mt5WizardRunning) return;
    mt5WizardRunning = true;
    updateProgressUi({ step: 'python', percent: 8, message: 'กำลังเริ่มต้นติดตั้งอัตโนมัติ (Python 3.12 + MetaTrader5)...' });

    if (typeof unsubMt5WizardProgress === 'function') {
      try { unsubMt5WizardProgress(); } catch {}
    }
    unsubMt5WizardProgress = api.onMt5SetupProgress?.((prog) => updateProgressUi(prog)) || null;

    try {
      const res = await api.autoSetupMt5?.();
      if (res?.path && $('input-mt5-path')) $('input-mt5-path').value = res.path;
      setWizardStepBadge('mt5-wiz-step-python', res?.pythonOk ? 'ok' : 'error');
      setWizardStepBadge('mt5-wiz-step-pkg', res?.pkgOk ? 'ok' : 'error');
      setWizardStepBadge('mt5-wiz-step-app', res?.mt5AppOk ? 'ok' : 'error');

      if (res?.ok) {
        updateProgressUi({ step: 'done', percent: 100, message: 'ติดตั้งครบสมบูรณ์แล้ว! กำลังเข้าสู่หน้าเทรด...' });
        showToast('ติดตั้ง Python + MetaTrader5 พร้อมใช้งานแล้ว');
        setTimeout(async () => {
          wizModal.classList.add('hidden');
          if (openTradingOnSuccess) {
            await openTradingMonitorDirect();
          } else if (res?.health && latestTradingState) {
            latestTradingState.mt5Status = res.health;
            renderTradingMonitor(latestTradingState);
          }
        }, 700);
      } else {
        updateProgressUi({ step: 'error', percent: 100, message: res?.error || 'การติดตั้งไม่สำเร็จ' });
        $('mt5-wizard-error-box')?.classList.remove('hidden');
        if ($('mt5-wizard-error-detail')) {
          $('mt5-wizard-error-detail').textContent = res?.errorDetail || res?.error || 'ไม่ทราบสาเหตุข้อผิดพลาด';
        }
        $('btn-mt5-wizard-retry')?.classList.remove('hidden');
        $('btn-mt5-wizard-skip-paper')?.classList.remove('hidden');
      }
    } catch (err) {
      const msg = err?.message || String(err);
      updateProgressUi({ step: 'error', percent: 100, message: 'เกิดข้อผิดพลาดระหว่างติดตั้ง' });
      $('mt5-wizard-error-box')?.classList.remove('hidden');
      if ($('mt5-wizard-error-detail')) $('mt5-wizard-error-detail').textContent = msg;
      $('btn-mt5-wizard-retry')?.classList.remove('hidden');
      $('btn-mt5-wizard-skip-paper')?.classList.remove('hidden');
    } finally {
      mt5WizardRunning = false;
      if (typeof unsubMt5WizardProgress === 'function') {
        try { unsubMt5WizardProgress(); } catch {}
        unsubMt5WizardProgress = null;
      }
    }
  };

  if ($('btn-mt5-wizard-close')) {
    $('btn-mt5-wizard-close').onclick = () => {
      if (mt5WizardRunning) {
        showToast('กำลังติดตั้งอยู่ในเบื้องหลัง — ปิดหน้าต่างนี้ได้เมื่อเสร็จสิ้น');
        return;
      }
      $('modal-mt5-setup-wizard')?.classList.add('hidden');
    };
  }
  if ($('btn-mt5-wizard-retry')) {
    $('btn-mt5-wizard-retry').onclick = () => runMt5SetupWizard({ openTradingOnSuccess: true });
  }
  if ($('btn-mt5-wizard-skip-paper')) {
    $('btn-mt5-wizard-skip-paper').onclick = async () => {
      $('modal-mt5-setup-wizard')?.classList.add('hidden');
      await openTradingMonitorDirect();
    };
  }

  // VIP Multi-Broker / Multi-Account Manager (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-4, RULE-20]
  const renderMultiBrokerModal = async () => {
    const modal = $('modal-multi-broker-manager');
    if (!modal) return;
    modal.classList.remove('hidden');
    const res = await api.getTradingProfiles?.().catch(() => null);
    const lockedBox = $('multi-broker-vip-locked');
    const vipContent = $('multi-broker-vip-content');
    const fb = $('multi-broker-feedback');
    if (fb) fb.textContent = '';

    if (!res?.canMultiBroker) {
      lockedBox?.classList.remove('hidden');
      vipContent?.classList.add('hidden');
      return;
    }
    lockedBox?.classList.add('hidden');
    vipContent?.classList.remove('hidden');
    const profiles = Array.isArray(res.profiles) ? res.profiles : [];
    const maxAcc = Math.max(1, Number(res.maxTradingAccounts || 1));
    const pickMb3 = (thText, enText, jaText) => (currentLang === 'th' ? thText : (currentLang === 'ja' ? jaText : enText));
    if ($('badge-multi-broker-quota')) {
      $('badge-multi-broker-quota').textContent = `${profiles.length} / ${maxAcc} ${pickMb3('หน้า', 'Accounts', '口座')}`;
    }
    const listEl = $('multi-broker-profiles-list');
    if (listEl) {
      listEl.innerHTML = '';
      for (const prof of profiles) {
        const isActive = prof.id === res.activeProfileId;
        const row = document.createElement('div');
        row.className = 'inline-row';
        row.style.cssText = 'justify-content:space-between; padding:8px 10px; border-radius:8px; background:rgba(15,23,42,0.55); border:1px solid ' + (isActive ? 'rgba(56,189,248,0.6)' : 'rgba(148,163,184,0.18)');
        const info = document.createElement('div');
        const pnlNum = Number(prof.totalProfitUsd || 0);
        const pnlText = `${pnlNum >= 0 ? '+' : '-'}$${Math.abs(pnlNum).toFixed(2)}`;
        const statusBadge = prof.isRunning
          ? `<span class="badge badge-ok" style="margin-left:6px; background:rgba(16,185,129,0.2); color:#6ee7b7; border:1px solid rgba(16,185,129,0.45);">🟢 ${escapeHtml(pnlText)}</span>`
          : `<span class="badge" style="margin-left:6px; background:rgba(148,163,184,0.16); color:#cbd5e1; border:1px solid rgba(148,163,184,0.3);">⏸ ${escapeHtml(pickMb3('หยุด', 'Stopped', '停止中'))}</span>`;
        const activeTag = isActive
          ? `<span class="badge badge-ok" style="margin-left:4px;">${escapeHtml(pickMb3('ใช้งานอยู่', 'Active', '使用中'))}</span>`
          : '';
        info.innerHTML = `<div style="font-weight:600; font-size:12.5px;">${escapeHtml(prof.name)} ${activeTag}${statusBadge}</div><div class="muted" style="font-size:11px;">Broker: ${escapeHtml(prof.brokerLabel || 'Global MT5')}</div>`;
        const actions = document.createElement('div');
        actions.className = 'inline-row';
        actions.style.gap = '6px';
        if (!isActive) {
          const btnSwitch = document.createElement('button');
          btnSwitch.type = 'button';
          btnSwitch.className = 'icon-btn btn-xs btn-primary';
          btnSwitch.textContent = pickMb3('สลับหน้าเทรด', 'Switch', '切替');
          btnSwitch.onclick = async () => {
            try {
              const sw = await api.switchTradingProfile?.({ profileId: prof.id });
              if (sw?.ok) {
                showToast(pickMb3(`สลับไปใช้งาน ${prof.name} แล้ว`, `Switched to ${prof.name}`, `${prof.name} に切り替えました`));
                // รีโหลด state ของโปรไฟล์ใหม่ด้วย scheduleTradingRender และอัปเดต Popup ทันที (แก้ ReferenceError — 16 ธ.ค. 2026)
                const [st, mt5Cfg] = await Promise.all([
                  api.getTradingState?.().catch(() => null),
                  api.getMt5Config?.().catch(() => null)
                ]);
                if (st) scheduleTradingRender(st);
                if (mt5Cfg) {
                  if ($('input-mt5-path')) $('input-mt5-path').value = mt5Cfg.path || '';
                  if ($('input-mt5-login')) $('input-mt5-login').value = mt5Cfg.login || '';
                  if ($('input-mt5-server')) $('input-mt5-server').value = mt5Cfg.server || '';
                  if ($('chk-mt5-autolaunch')) $('chk-mt5-autolaunch').checked = mt5Cfg.autoLaunch !== false;
                }
                await renderMultiBrokerModal();
              } else {
                showToast(sw?.error || pickMb3('ไม่สามารถสลับหน้าเทรดได้', 'Failed to switch account', '口座の切り替えに失敗しました'));
              }
            } catch (err) {
              showToast(err?.message || pickMb3('เกิดข้อผิดพลาดขณะสลับหน้าเทรด', 'Error switching account', '切替エラー'));
            }
          };
          actions.appendChild(btnSwitch);
        }
        if (prof.id !== 'default') {
          const btnDel = document.createElement('button');
          btnDel.type = 'button';
          btnDel.className = 'icon-btn btn-xs btn-danger';
          btnDel.textContent = pickMb3('ลบ', 'Delete', '削除');
          btnDel.onclick = async () => {
            await api.deleteTradingProfile?.({ profileId: prof.id });
            await renderMultiBrokerModal();
          };
          actions.appendChild(btnDel);
        }
        row.appendChild(info);
        row.appendChild(actions);
        listEl.appendChild(row);
      }
    }
    if ($('btn-multi-broker-add')) {
      $('btn-multi-broker-add').disabled = profiles.length >= maxAcc;
    }
  };
  window.__refreshMultiBrokerModal = renderMultiBrokerModal;

  // รีเฟรชสถานะ Multi-Broker Popup แบบเรียลไทม์ทุก 2 วินาทีขณะเปิดอยู่ (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  let multiBrokerLiveTimer = null;
  const startMultiBrokerLivePoll = () => {
    if (multiBrokerLiveTimer) clearInterval(multiBrokerLiveTimer);
    multiBrokerLiveTimer = setInterval(() => {
      const m = $('modal-multi-broker-manager');
      if (!m || m.classList.contains('hidden')) {
        clearInterval(multiBrokerLiveTimer);
        multiBrokerLiveTimer = null;
        return;
      }
      renderMultiBrokerModal().catch(() => {});
    }, 2000);
  };

  if ($('btn-toolbar-multi-broker')) {
    $('btn-toolbar-multi-broker').onclick = () => {
      renderMultiBrokerModal().catch(() => {});
      startMultiBrokerLivePoll();
    };
  }
  if ($('btn-multi-broker-close')) {
    $('btn-multi-broker-close').onclick = () => {
      $('modal-multi-broker-manager')?.classList.add('hidden');
      if (multiBrokerLiveTimer) {
        clearInterval(multiBrokerLiveTimer);
        multiBrokerLiveTimer = null;
      }
    };
  }
  // โหลดรายชื่อ Broker จาก Catalog + MT5 ในเครื่องใส่ Searchable Datalist (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  let cachedBrokerList = [];
  const loadBrokerDatalist = async () => {
    const dl = $('datalist-mt5-brokers');
    if (!dl || dl.children.length > 0) return;
    const res = await api.listTradingBrokers?.().catch(() => null);
    cachedBrokerList = Array.isArray(res?.brokers) ? res.brokers : [];
    dl.innerHTML = '';
    for (const b of cachedBrokerList) {
      const opt = document.createElement('option');
      opt.value = b.label;
      dl.appendChild(opt);
    }
  };

  if ($('btn-multi-broker-add')) {
    $('btn-multi-broker-add').onclick = async () => {
      const btn = $('btn-multi-broker-add');
      const name = ($('input-multi-broker-name')?.value || '').trim();
      const rawBroker = ($('input-multi-broker-search')?.value || '').trim();
      const matched = cachedBrokerList.find((b) => b.label.toLowerCase() === rawBroker.toLowerCase() || b.id.toLowerCase() === rawBroker.toLowerCase());
      const brokerId = matched?.id || (rawBroker ? rawBroker.toLowerCase().replace(/[^a-z0-9]/g, '') : 'global');
      const brokerLabel = matched?.label || rawBroker || 'Global MT5';
      const fb = $('multi-broker-feedback');
      btn.disabled = true;
      if (fb) {
        fb.style.color = '#7dd3fc';
        fb.textContent = currentLang === 'th'
          ? `กำลังเตรียมและติดตั้ง MT5 สำหรับ ${brokerLabel}... (อาจใช้เวลา 10–40 วินาทีในครั้งแรก)`
          : (currentLang === 'ja' ? `${brokerLabel} 用のMT5をセットアップ中...` : `Setting up MT5 for ${brokerLabel}...`);
      }
      try {
        const addRes = await api.addTradingProfile?.({ name, brokerLabel, brokerId });
        if (addRes?.ok) {
          if ($('input-multi-broker-name')) $('input-multi-broker-name').value = '';
          if ($('input-multi-broker-search')) $('input-multi-broker-search').value = '';
          showToast(addRes.warning || (currentLang === 'th' ? `เพิ่มและติดตั้งหน้าเทรด ${addRes.profile?.name || ''} สำเร็จ` : `Added ${addRes.profile?.name || ''} successfully`));
          await renderMultiBrokerModal();
        } else if (fb) {
          fb.style.color = '#fca5a5';
          fb.textContent = addRes?.error || 'ไม่สามารถเพิ่มหน้าเทรดได้';
        }
      } finally {
        btn.disabled = false;
      }
    };
  }
  loadBrokerDatalist().catch(() => {});

  if ($('btn-toolbar-trading')) {
    $('btn-toolbar-trading').onclick = async () => {
      // เช็คความพร้อม Python + MetaTrader5 + MT5 Terminal ทันทีเมื่อกดเข้าหน้าเทรด: ครบเข้าได้เลย ไม่ครบเปิด Popup ติดตั้งพร้อม Progress Bar (16 ธ.ค. 2026 ผู้ใช้สั่ง)
      const prereq = await api.checkMt5Prerequisites?.().catch(() => null);
      if (prereq && prereq.ready === false) {
        await runMt5SetupWizard({ prereq, openTradingOnSuccess: true });
        return;
      }
      await openTradingMonitorDirect();
    };
  }
  document.querySelectorAll('.chart-sym-btn').forEach((btn) => {
    btn.onclick = () => {
      selectedChartMarketId = btn.dataset.sym || 'XAUUSD';
      document.querySelectorAll('.chart-sym-btn').forEach((b) => b.classList.toggle('active', b === btn));
      if (latestTradingState) renderTradingChartNow(latestTradingState);
    };
  });
  document.querySelectorAll('.chart-tf-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedChartTimeframe = btn.dataset.tf || 'M1';
      document.querySelectorAll('.chart-tf-btn').forEach((b) => b.classList.toggle('active', b === btn));
      if (latestTradingState) renderTradingChartNow(latestTradingState);
    });
  });
  if ($('btn-trading-vision-scan')) {
    $('btn-trading-vision-scan').onclick = async () => {
      const btn = $('btn-trading-vision-scan');
      btn.disabled = true;
      try {
        const res = await api.scanTradingChartVision?.({ marketId: selectedChartMarketId });
        if (res?.ok) {
          showToast(`👁️ Vision (${selectedChartMarketId}): ${res.visionBias} (${res.confidence}%) — ${res.reasonTh || res.pattern}`);
        } else {
          showToast(`Vision Scan: ${res?.error || 'ไม่มี Vision API Key หรือกราฟไม่พร้อม'}`);
        }
      } finally {
        btn.disabled = false;
      }
    };
  }
  if ($('btn-mt5-browse')) {
    $('btn-mt5-browse').onclick = async () => {
      const res = await api.browseMt5Path?.();
      if (res?.ok && res.path && $('input-mt5-path')) $('input-mt5-path').value = res.path;
    };
  }
  if ($('btn-mt5-save-connect')) {
    $('btn-mt5-save-connect').onclick = async () => {
      const btn = $('btn-mt5-save-connect');
      const fb = $('mt5-connect-feedback');
      const origText = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Connecting...';
      if (fb) {
        fb.style.color = '#93c5fd';
        fb.textContent = 'กำลังบันทึกข้อมูลเข้ารหัสและเชื่อมต่อ Exness MT5 (อาจใช้เวลา 5–20 วินาที)...';
      }
      try {
        const res = await api.saveMt5Config?.({
          path: $('input-mt5-path')?.value || '',
          login: $('input-mt5-login')?.value || '',
          password: $('input-mt5-password')?.value || '',
          server: $('input-mt5-server')?.value || '',
          autoLaunch: $('chk-mt5-autolaunch')?.checked !== false
        });
        if ($('input-mt5-password')) $('input-mt5-password').value = '';
        // Path ที่บันทึกจริงอาจเป็นโฟลเดอร์ MT5 ของหน้านี้ (copy จากไฟล์ที่เลือก) จึงอ่านกลับมาแสดง
        const savedCfg = await api.getMt5Config?.().catch(() => null);
        if (savedCfg?.path && $('input-mt5-path')) $('input-mt5-path').value = savedCfg.path;
        const targetState = await api.getTradingState?.().catch(() => null) || latestTradingState;
        if (targetState) {
          targetState.mt5Status = res || targetState.mt5Status;
          if (res?.ok && Number.isFinite(Number(res.balance))) {
            targetState.balanceUsd = Number(res.balance);
            targetState.equityUsd = Number(res.equity ?? res.balance);
            if (res.currency) targetState.accountCurrency = res.currency;
          }
          renderTradingMonitor(targetState);
        }
        const msg = res?.ok
          ? `เชื่อมต่อ Exness MT5 สำเร็จ (#${res.login} • ${res.server || 'Exness'} • ${res.currency || 'USD'})`
          : (res?.error || 'บันทึกแล้ว แต่ยังเชื่อมต่อ MT5 ไม่ได้');
        if (fb) {
          fb.style.color = res?.ok ? '#34d399' : '#fbbf24';
          fb.textContent = msg;
        }
        showToast(msg);
      } catch (err) {
        const errMsg = `เกิดข้อผิดพลาดขณะเชื่อมต่อ MT5: ${err?.message || err}`;
        if (fb) {
          fb.style.color = '#f87171';
          fb.textContent = errMsg;
        }
        showToast(errMsg);
      } finally {
        btn.disabled = false;
        btn.textContent = origText || 'Save & Connect';
      }
    };
  }
  if ($('trading-currency-select')) {
    $('trading-currency-select').onchange = async (e) => {
      const st = await api.setTradingCurrency?.({ currency: e.target.value });
      if (st) renderTradingMonitor(st);
    };
  }
  if ($('btn-trading-save-strategy')) {
    $('btn-trading-save-strategy').onclick = async () => {
      const fractalPeriod = Math.max(1, Math.min(5, Math.round(Number($('trading-fractal-period')?.value || 2))));
      const minLot = Math.max(0.01, Math.min(100, Number($('trading-min-lot')?.value || 0.01)));
      // ช่อง Lot ช่องเดียว: ส่ง min = max ให้บอทออกตามที่ตั้ง (20 ธ.ค. 2026 ผู้ใช้สั่ง)
      const maxLot = minLot;
      const scanIntervalMs = Math.max(1000, Math.min(60000, Math.round(Number($('trading-scan-interval')?.value || 1000))));
      const st = await api.setTradingStrategyConfig?.({ fractalPeriod, minLot, maxLot, scanIntervalMs });
      if (st) renderTradingMonitor(st);
      showToast(`บันทึก M5 Fractals (P${fractalPeriod}) • Scan ${(st?.scanIntervalMs || scanIntervalMs) / 1000}s • Lot ${minLot.toFixed(2)} เรียบร้อย`);
    };
  }
  if ($('btn-trading-strategy-mode')) {
    $('btn-trading-strategy-mode').onclick = async () => {
      const st = await api.setTradingStrategyConfig?.({ strategyMode: 'M1_ENGULF_BOUNCE' });
      if (st) renderTradingMonitor(st);
      showToast('ใช้งานโหมดหลักเดียว: M1 Engulfing Bounce (รอเด้งทะลุ High/Low • ปิดไม้ด้วยการเลื่อน SL สูตร Order Manager อัตโนมัติ)');
    };
  }
  const setMt5InstallUiBusy = (busy, label = 'MT5: Installing Python/Pkg...') => {
    const b1 = $('btn-mt5-auto-setup');
    const b2 = $('btn-mt5-install-pkg');
    if (b1) b1.disabled = busy;
    if (b2) b2.disabled = busy;
    const badge = $('badge-mt5-health');
    if (badge && busy) {
      badge.textContent = label;
      badge.className = 'badge badge-warn';
    }
  };
  if ($('btn-mt5-auto-setup')) {
    $('btn-mt5-auto-setup').onclick = async () => {
      const prereq = await api.checkMt5Prerequisites?.({ forceRefresh: true }).catch(() => null);
      await runMt5SetupWizard({ prereq, openTradingOnSuccess: false });
    };
  }
  if ($('btn-trading-close')) {
    $('btn-trading-close').onclick = () => {
      $('modal-trading-monitor')?.classList.add('hidden');
      stopTradingRealtimePolling();
    };
  }
  if ($('modal-trading-monitor')) {
    $('modal-trading-monitor').addEventListener('scroll', markTradingScrolling, { capture: true, passive: true });
    $('modal-trading-monitor').addEventListener('click', (e) => {
      if (e.target === $('modal-trading-monitor')) {
        $('modal-trading-monitor').classList.add('hidden');
        stopTradingRealtimePolling();
      }
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('modal-trading-monitor')?.classList.contains('hidden')) {
      $('modal-trading-monitor')?.classList.add('hidden');
      stopTradingRealtimePolling();
    }
  });
  if ($('btn-trading-toggle')) {
    $('btn-trading-toggle').onclick = async () => {
      if (!latestTradingState) {
        latestTradingState = await api.getTradingState?.();
      }
      const next = !(latestTradingState?.isRunning);
      const st = await api.toggleTradingEngine?.({ enabled: next });
      if (st) renderTradingMonitor(st);
      showToast(next ? 'Auto-Trading เริ่มทำงานแล้ว' : 'หยุด Auto-Trading ชั่วคราวแล้ว');
    };
  }
  if ($('btn-trading-scan')) {
    $('btn-trading-scan').onclick = async () => {
      const st = await api.scanTradingNow?.();
      if (st) renderTradingMonitor(st);
    };
  }
  let latestBacktestReport = null;
  const backtestPlayer = createBacktestPlayerController({ api, showToast });
  if ($('btn-trading-backtest-7d')) {
    $('btn-trading-backtest-7d').onclick = async () => {
      const btn = $('btn-trading-backtest-7d');
      const box = $('trading-backtest-result');
      const days = Number($('trading-backtest-days')?.value || 7);
      const rawBtLot = Number($('trading-backtest-lot')?.value || 0.01);
      const backtestLot = Number.isFinite(rawBtLot) && rawBtLot > 0 ? Math.max(0.01, Math.min(100, rawBtLot)) : 0.01;
      const rawBtBal = Number($('trading-backtest-balance')?.value || 500);
      const backtestBalance = Number.isFinite(rawBtBal) && rawBtBal > 0 ? Math.max(10, Math.min(10_000_000, rawBtBal)) : 500;
      const rawBtLev = Number($('trading-backtest-leverage')?.value || 500);
      const backtestLeverage = Number.isFinite(rawBtLev) && rawBtLev > 0 ? Math.max(1, Math.min(5000, Math.round(rawBtLev))) : 500;
      if (btn) btn.disabled = true;
      showToast(`กำลังทดสอบย้อนหลัง ${days} วัน • ทุน $${backtestBalance.toLocaleString()} • 1:${backtestLeverage} • Lot ${backtestLot.toFixed(2)} (Tick-by-Tick)...`);
      // แสดงความคืบหน้าระหว่างรัน และบอกสาเหตุเมื่อรันไม่สำเร็จ แทนการเงียบ (17 ธ.ค. 2026 ผู้ใช้สั่ง)
      backtestPlayer.renderStatus(box, { phase: 'LOAD' });
      const offProgress = api.onTradingBacktestProgress?.((p) => backtestPlayer.renderStatus(box, p));
      try {
        const res = await api.runTradingBacktest7d?.({ days, backtestLot, backtestBalance, backtestLeverage });
        offProgress?.();
        latestBacktestReport = res?.ok ? res : null;
        if (res?.ok) {
          if (box) backtestPlayer.renderPanel(box, res);
        } else {
          backtestPlayer.renderStatus(box, { error: res?.error || 'ไม่ได้รับผลการทดสอบ / No result returned.' });
        }
      } catch (err) {
        offProgress?.();
        latestBacktestReport = null;
        backtestPlayer.renderStatus(box, { error: err?.message || String(err) });
      } finally {
        offProgress?.();
        if (btn) btn.disabled = false;
      }
    };
  }
  if ($('btn-trading-backtest-export')) {
    $('btn-trading-backtest-export').onclick = async () => {
      const res = await api.exportTradingBacktest?.({ report: latestBacktestReport, format: 'html' });
      if (res?.ok) showToast(`Export รายงาน HTML Backtest สำเร็จ: ${res.filePath}`);
      else if (res && !res.canceled) showToast(res.error || 'ยังไม่มีผล Backtest สำหรับ Export');
    };
  }
  if ($('btn-trading-reset')) {
    $('btn-trading-reset').onclick = async () => {
      // ปุ่มนี้รีเซ็ตเฉพาะ Win rate ไม่ล้างกฎ/ไม้/ยอดเงิน (22 ธ.ค. 2026 ผู้ใช้สั่ง)
      const st = await api.resetTradingWinRate?.();
      if (st) renderTradingMonitor(st);
    };
  }
  if ($('trading-exec-mode-select')) {
    $('trading-exec-mode-select').onchange = async (e) => {
      const st = await api.setTradingExecutionMode?.({ mode: e.target.value });
      if (st) renderTradingMonitor(st);
    };
  }
  if ($('btn-trading-mt5-check')) {
    $('btn-trading-mt5-check').onclick = async () => {
      const res = await api.checkMt5Status?.();
      if (latestTradingState) {
        latestTradingState.mt5Status = res;
        renderTradingMonitor(latestTradingState);
      }
      showToast(res?.ok ? `เชื่อมต่อ Exness MT5 สำเร็จ (#${res.login})` : (res?.error || 'ไม่สามารถเชื่อมต่อ MT5'));
    };
  }
  try {
    orderManagerView = initOrderManagerView({ api, $, showToast });
  } catch (err) {
    console.error('initOrderManagerView error:', err);
  }
  api.onTradingStateUpdated?.((st) => scheduleTradingRender(st));
  api.getTradingState?.().then((st) => { if (st) renderTradingMonitor(st); }).catch(() => {});
  // Live Auto-Refresh Heartbeat ทุก 1.5 วินาทีขณะเปิดหน้า Trading Studio (แก้ Modal ID เป็น modal-trading-monitor เพื่อให้กราฟและตัวเลขอัปเดตตลอดเวลาโดยไม่ต้องกดรีโหลด) (15 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (!window.__telmentyLiveUiHeartbeat) {
    let hbInFlight = false;
    window.__telmentyLiveUiHeartbeat = setInterval(() => {
      const modal = $('modal-trading-monitor');
      if (!modal || modal.classList.contains('hidden') || hbInFlight) return;
      hbInFlight = true;
      Promise.resolve(api.getTradingState?.())
        .then((st) => {
          if (!st) return;
          scheduleTradingRender(st);
          renderTradingChartNow(st);
        })
        .catch(() => {})
        .finally(() => { hbInFlight = false; });
    }, 1500);
  }
  initCloudAuthUi();
}

let currentCloudState = null;
let lastPrivilegedPoolSig = '';
// ระบบเฝ้าตรวจเวลาใช้งานคงเหลือ + แจ้งเตือนเป็นรอบ (4 ชม. / 15 นาที / 1 นาทีสุดท้ายพร้อมนับถอยหลัง) + ปิดออเดอร์ทั้งหมดและเตะออก (15 ธ.ค. 2026 ผู้ใช้สั่ง)
let activeUsageExpiresAt = 0;
let activeUsagePrivileged = false;
let activeUsageLoggedIn = false;
let expiryWarnState = { last4hAt: 0, last15mAt: 0, final1mShown: false, logoutSent: false };
let usageExpiryTicker = null;

function formatUsageRemainingTh(ms) {
  if (!ms || ms <= 0) return 'หมดอายุแล้ว';
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  const mins = Math.floor((ms % 3_600_000) / 60_000);
  const secs = Math.floor((ms % 60_000) / 1000);
  if (days > 0) return `เหลือ ${days} วัน ${hours} ชม.`;
  if (hours > 0) return `เหลือ ${hours} ชม. ${mins} นาที`;
  if (mins > 0) return `เหลือ ${mins} นาที ${secs} วิ`;
  return `เหลือ ${secs} วินาที`;
}

function showUsageExpiryModal({ title, body, countdownSec = 0 }) {
  const modal = $('modal-expiry-warning');
  const titleEl = $('expiry-warn-title');
  const bodyEl = $('expiry-warn-body');
  const cdWrap = $('expiry-countdown-wrap');
  const cdClock = $('expiry-countdown-clock');
  if (!modal) return;
  if (titleEl) titleEl.textContent = title;
  if (bodyEl) bodyEl.textContent = body;
  if (cdWrap && cdClock) {
    if (countdownSec > 0) {
      cdWrap.classList.remove('hidden');
      cdClock.textContent = `${countdownSec}s`;
    } else {
      cdWrap.classList.add('hidden');
    }
  }
  modal.classList.remove('hidden');
}

function tickUsageExpiryMonitor() {
  const badge = $('badge-usage-expiry');
  if (!activeUsageLoggedIn) {
    badge?.classList.add('hidden');
    return;
  }
  if (activeUsagePrivileged || !activeUsageExpiresAt || activeUsageExpiresAt <= 0) {
    if (badge) {
      badge.textContent = '⏳ ถาวร';
      badge.className = 'badge badge-ok';
      badge.classList.remove('hidden');
    }
    return;
  }
  const now = Date.now();
  const remMs = activeUsageExpiresAt - now;
  if (badge) {
    badge.textContent = `⏳ ${formatUsageRemainingTh(remMs)}`;
    badge.className = `badge ${remMs <= 3_600_000 ? 'badge-danger' : (remMs <= 86_400_000 ? 'badge-warn' : 'badge-ok')}`;
    badge.classList.remove('hidden');
  }
  if (remMs <= 0) {
    $('modal-expiry-warning')?.classList.add('hidden');
    if (!expiryWarnState.logoutSent) {
      expiryWarnState.logoutSent = true;
      api.triggerAccountExpiredLogout?.({
        message: 'เวลาใช้งานของคุณหมดอายุแล้ว ระบบได้ปิดออเดอร์ที่เปิดอยู่ทั้งหมดและออกจากระบบแล้ว กรุณาเติมยอดการใช้งาน'
      }).catch(() => {});
    }
    return;
  }
  // 1 นาทีสุดท้าย: เตือนครั้งสุดท้ายพร้อมนับถอยหลังทุกวินาทีก่อนปิดออเดอร์ทั้งหมดและเตะออก
  if (remMs <= 60_000) {
    const sec = Math.max(1, Math.ceil(remMs / 1000));
    showUsageExpiryModal({
      title: '🚨 แจ้งเตือนครั้งสุดท้าย! เหลือเวลาใช้งานไม่ถึง 1 นาที',
      body: 'ระบบจะปิด Order ที่เปิดอยู่ทั้งหมดและออกจากระบบอัตโนมัติเมื่อนับถอยหลังครบ 0 วินาที กรุณาเติมยอดการใช้งานเพื่อใช้งานต่อ',
      countdownSec: sec
    });
    expiryWarnState.final1mShown = true;
    return;
  }
  // เหลือไม่เกิน 1 ชม.: เตือนทุกๆ 15 นาที
  if (remMs <= 3_600_000) {
    if (now - expiryWarnState.last15mAt >= 15 * 60_000) {
      expiryWarnState.last15mAt = now;
      showUsageExpiryModal({
        title: '⚠️ เหลือเวลาใช้งานไม่ถึง 1 ชั่วโมง!',
        body: `เวลาใช้งานของคุณ${formatUsageRemainingTh(remMs)} (หมดอายุ ${new Date(activeUsageExpiresAt).toLocaleString('th-TH')}) กรุณาเติมยอดการใช้งาน หรือระวังการเปิด Order ค้างไว้ (ระบบจะปิดออเดอร์ทั้งหมดอัตโนมัติเมื่อครบเวลา)`
      });
    }
    return;
  }
  // เหลือไม่ถึง 1 วัน (24 ชม.): เตือนทุกๆ 4 ชม.
  if (remMs <= 86_400_000) {
    if (now - expiryWarnState.last4hAt >= 4 * 3_600_000) {
      expiryWarnState.last4hAt = now;
      showUsageExpiryModal({
        title: '⚠️ เวลาใช้งานเหลือไม่ถึง 1 วัน',
        body: `เวลาใช้งานของคุณ${formatUsageRemainingTh(remMs)} (หมดอายุ ${new Date(activeUsageExpiresAt).toLocaleString('th-TH')}) กรุณาเติมยอดการใช้งาน หรือระวังการเปิด Order ค้างไว้`
      });
    }
  }
}

function renderCloudAuthState(cs) {
  currentCloudState = cs || null;
  const isNowPrivileged = Boolean(cs?.loggedIn && cs?.isPrivileged);
  const poolSig = isNowPrivileged
    ? `${cs.user?.id || ''}:${(Array.isArray(cs.poolKeys) ? cs.poolKeys : []).map((k) => k.id).join(',')}`
    : '';
  // เมื่อเข้าสู่ระบบเป็น Admin/SuperAdmin หรือรายการ poolKeys อัปเดต ให้รีเฟรชหน้า คลัง API Key Pool และ Hub ทันที (3 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (isNowPrivileged && poolSig !== lastPrivilegedPoolSig) {
    lastPrivilegedPoolSig = poolSig;
    renderKeyVault().catch(() => {});
  } else if (!isNowPrivileged) {
    lastPrivilegedPoolSig = '';
  }
  const gateScreen = $('auth-gate-screen');
  activeUsageLoggedIn = Boolean(cs?.loggedIn);
  activeUsagePrivileged = Boolean(cs?.isPrivileged);
  const nextExp = Number(cs?.telmentyExpiresAt || cs?.user?.telmentyExpiresAt || 0);
  if (nextExp !== activeUsageExpiresAt) {
    activeUsageExpiresAt = nextExp;
    expiryWarnState = { last4hAt: 0, last15mAt: 0, final1mShown: false, logoutSent: false };
  }
  const gateAlert = $('gate-expiry-alert');
  if (gateAlert) {
    const reason = String(cs?.revokedReason || '').trim();
    if (!cs?.loggedIn && reason) {
      gateAlert.textContent = `⛔ ${reason}`;
      gateAlert.classList.remove('hidden');
    } else if (cs?.loggedIn) {
      gateAlert.classList.add('hidden');
    }
  }
  tickUsageExpiryMonitor();
  if (!usageExpiryTicker) {
    usageExpiryTicker = setInterval(tickUsageExpiryMonitor, 1000);
  }
  const mainWs = $('main-app-workspace');
  const gateLoginStep = $('gate-step-login');
  const gateKeyStep = $('gate-step-key');
  const gateUserBadge = $('gate-user-badge');
  const gateSrv = $('gate-server-url');
  const gateLocalChk = $('chk-gate-local-worker');
  const localKeyBadge = $('badge-active-key');

  const canEnterApp = Boolean(cs?.loggedIn);
  const chatUnlocked = Boolean(cs?.loggedIn && (cs?.chatUnlocked ?? cs?.unlocked));
  if (gateScreen && mainWs) {
    if (canEnterApp) {
      gateScreen.classList.add('hidden');
      mainWs.classList.remove('hidden');
    } else {
      gateScreen.classList.remove('hidden');
      mainWs.classList.add('hidden');
    }
  }
  const chatGateBanner = $('chat-key-gate-banner');
  const chatInputEl = $('chat-input');
  const btnSendChatEl = $('btn-send-chat');
  if (chatGateBanner) {
    const lockChat = Boolean(cs?.loggedIn && !chatUnlocked);
    chatGateBanner.classList.toggle('hidden', !lockChat);
    chatGateBanner.style.display = lockChat ? 'flex' : 'none';
    if (chatInputEl) {
      chatInputEl.disabled = lockChat;
      chatInputEl.placeholder = lockChat
        ? '🔒 กรุณาเพิ่ม API Key ส่วนตัวเพื่อใช้งาน Telmenty Agentic AI Chat (ระบบเทรดอัตโนมัติใช้งานได้ทันที)'
        : 'วางภาพด้วย Ctrl+V หรือพิมพ์คำสั่งได้เลย... Enter เพื่อส่ง / Shift+Enter ขึ้นบรรทัดใหม่';
    }
    if (btnSendChatEl) btnSendChatEl.disabled = lockChat;
  }
  if (gateSrv && cs?.serverUrl && document.activeElement !== gateSrv) {
    gateSrv.value = cs.serverUrl;
  }
  if (gateLocalChk) gateLocalChk.checked = Boolean(cs?.localWorkerEnabled);
  if (gateLoginStep && gateKeyStep) {
    if (!cs?.loggedIn) {
      gateLoginStep.classList.remove('hidden');
      gateKeyStep.classList.add('hidden');
    } else {
      gateLoginStep.classList.add('hidden');
      gateKeyStep.classList.add('hidden');
      if (gateUserBadge) {
        gateUserBadge.textContent = `${cs.user?.username || 'User'} • เข้าสู่ระบบแล้ว`;
      }
    }
  }
  if (localKeyBadge) {
    // ซ่อนจำนวน Key ของเครื่องเมื่อเป็น USER ทั่วไป (ให้เห็นเฉพาะ ADMIN / SUPERADMIN) (2 ธ.ค. ผู้ใช้สั่ง)
    localKeyBadge.classList.toggle('hidden', Boolean(cs?.loggedIn && !cs?.isPrivileged));
  }
  const hidePrivilegedControls = Boolean(cs?.loggedIn && !cs?.isPrivileged);
  // คงปุ่ม Settings (#btn-open-settings) ให้ User ทั่วไปใช้ตั้งค่าภาษา/บัญชี/ออกจากระบบได้ แต่ซ่อน Hub & Vault ของ Admin (2 ธ.ค. ผู้ใช้สั่ง)
  $('badge-sidebar-keys')?.classList.toggle('hidden', hidePrivilegedControls);
  $('nav-settings-hub')?.classList.toggle('hidden', hidePrivilegedControls);
  $('nav-settings-vault')?.classList.toggle('hidden', hidePrivilegedControls);
  if (hidePrivilegedControls) {
    $('nav-settings-language')?.click();
  }
  const accLbl = $('lbl-settings-account-user');
  if (accLbl) {
    accLbl.textContent = cs?.loggedIn
      ? `${cs.user?.username || '-'} (${cs.role}) • Agent AI ใช้ Key ของคุณเอง / Trading ใช้ Pool รวม`
      : 'ยังไม่ได้เข้าสู่ระบบ';
  }
  $('btn-sidebar-logout')?.classList.toggle('hidden', !cs?.loggedIn);
  $('agent-provider-select')?.classList.toggle('hidden', hidePrivilegedControls);
  $('agent-trust-select')?.classList.toggle('hidden', hidePrivilegedControls);

  const badge = $('badge-cloud-auth');
  const loginSec = $('cloud-login-section');
  const accSec = $('cloud-account-section');
  const summaryEl = $('cloud-user-summary');
  const adminTelEl = $('cloud-admin-telemetry');
  const keysList = $('cloud-own-keys-list');
  const localChk = $('chk-cloud-local-worker');
  const srvInput = $('cloud-server-url');
  if (srvInput && cs?.serverUrl && document.activeElement !== srvInput) {
    srvInput.value = cs.serverUrl;
  }
  if (!cs?.loggedIn) {
    if (badge) {
      badge.textContent = 'Cloud: Guest';
      badge.className = 'badge';
    }
    loginSec?.classList.remove('hidden');
    accSec?.classList.add('hidden');
    return;
  }
  loginSec?.classList.add('hidden');
  accSec?.classList.remove('hidden');
  if (localChk) localChk.checked = Boolean(cs.localWorkerEnabled);
  if (badge) {
    badge.textContent = cs.unlocked
      ? (cs.isPrivileged ? `Admin: ${cs.user?.username}` : 'AI Pool: Connected')
      : 'Trading Pool: Ready';
    badge.className = `badge ${cs.unlocked ? 'badge-ok' : 'badge-ok'}`;
  }
  if (summaryEl) {
    summaryEl.textContent = cs.isPrivileged
      ? `${cs.user?.username} (${cs.role}) • Pool Unlocked`
      : `${cs.user?.username} • ${cs.unlocked ? 'Trading + Agentic Chat Ready' : 'เทรดอัตโนมัติพร้อมใช้ (ใส่ Key เพิ่มเพื่อเปิด Agentic Chat)'}`;
  }
  const btnChatOpenTrading = $('btn-chat-open-trading');
  if (btnChatOpenTrading && !btnChatOpenTrading.dataset.bound) {
    btnChatOpenTrading.dataset.bound = '1';
    btnChatOpenTrading.addEventListener('click', () => $('btn-toolbar-trading')?.click());
  }
  const btnChatOpenCloudKey = $('btn-chat-open-cloud-key');
  if (btnChatOpenCloudKey && !btnChatOpenCloudKey.dataset.bound) {
    btnChatOpenCloudKey.dataset.bound = '1';
    btnChatOpenCloudKey.addEventListener('click', () => $('btn-cloud-auth')?.click());
  }
  if (adminTelEl) {
    if (cs.isPrivileged && cs.lastProxyTelemetry) {
      const t = cs.lastProxyTelemetry;
      adminTelEl.textContent = `Admin Telemetry [${t.purpose}]: ${t.providerId}/${t.modelId} (${t.keyMask} • owner: ${t.ownerUsername})`;
      adminTelEl.classList.remove('hidden');
    } else {
      adminTelEl.classList.add('hidden');
    }
  }
  if (keysList) {
    const rows = Array.isArray(cs.ownKeys) ? cs.ownKeys : [];
    keysList.innerHTML = rows.length === 0
      ? '<li class="muted" style="padding:6px;">ยังไม่มี API Key ที่ส่งขึ้นระบบ</li>'
      : rows.map((k) => `
        <li class="inline-row" style="justify-content:space-between; padding:4px 6px;">
          <span>${escapeHtml(k.providerId)} (${escapeHtml(k.modelId)}) • <code>${escapeHtml(k.keyMask)}</code> [${escapeHtml(k.status)}]</span>
          <button type="button" class="icon-btn btn-xs btn-danger btn-cloud-del-key" data-key-id="${escapeHtml(k.id)}">ลบ</button>
        </li>
      `).join('');
  }
  const poolSec = $('cloud-pool-keys-section');
  const poolTitle = $('cloud-pool-keys-title');
  const poolList = $('cloud-pool-keys-list');
  if (poolSec && poolList) {
    if (cs.isPrivileged) {
      poolSec.classList.remove('hidden');
      const poolRows = Array.isArray(cs.poolKeys) ? cs.poolKeys : [];
      if (poolTitle) {
        poolTitle.textContent = `🌐 API Keys ทั้งหมดในระบบ Pool (${poolRows.length} Keys)`;
      }
      poolList.innerHTML = poolRows.length === 0
        ? '<li class="muted" style="padding:6px;">ยังไม่มี API Key ลงทะเบียนในระบบ Pool</li>'
        : poolRows.map((k) => `
          <li class="inline-row" style="justify-content:space-between; padding:4px 6px;">
            <span><strong>${escapeHtml(k.ownerUsername || '-')}</strong> • ${escapeHtml(k.providerId)} (${escapeHtml(k.modelId)}) • <code>${escapeHtml(k.keyMask)}</code> [${escapeHtml(k.status)}] • ใช้ ${Number(k.usageCount || 0)}</span>
            <button type="button" class="icon-btn btn-xs btn-danger btn-cloud-del-key" data-key-id="${escapeHtml(k.id)}">ลบ</button>
          </li>
        `).join('');
    } else {
      poolSec.classList.add('hidden');
      poolList.innerHTML = '';
    }
  }
}

function initCloudAuthUi() {
  $('btn-expiry-warn-ok')?.addEventListener('click', () => {
    $('modal-expiry-warning')?.classList.add('hidden');
  });
  api.onCloudAccountExpired?.((info) => {
    const gateAlert = $('gate-expiry-alert');
    const msg = info?.message || 'เวลาใช้งานของคุณหมดอายุแล้ว กรุณาเติมยอดการใช้งาน';
    if (gateAlert) {
      gateAlert.textContent = `⛔ ${msg}`;
      gateAlert.classList.remove('hidden');
    }
    showToast(msg);
  });
  const modal = $('modal-cloud-auth');
  $('btn-cloud-auth')?.addEventListener('click', async () => {
    modal?.classList.remove('hidden');
    const st = await api.cloudGetState?.().catch(() => null);
    if (st) renderCloudAuthState(st);
    const live = await api.cloudListKeys?.().catch(() => null);
    if (live?.state) renderCloudAuthState(live.state);
  });
  $('btn-cloud-close')?.addEventListener('click', () => modal?.classList.add('hidden'));
  $('btn-gate-login-web')?.addEventListener('click', async () => {
    const btn = $('btn-gate-login-web');
    if (btn) btn.disabled = true;
    showToast('กำลังเปิดหน้าเว็บ telment-platform.pages.dev เพื่อเข้าสู่ระบบ...');
    try {
      const res = await api.cloudLoginWeb?.({
        serverUrl: $('gate-server-url')?.value || ''
      });
      if (res?.ok && res.state) {
        renderCloudAuthState(res.state);
        showToast('เข้าสู่ระบบผ่านเว็บ Telment สำเร็จ!');
      } else {
        const errMsg = res?.error || 'Login ผ่านเว็บไม่สำเร็จ';
        const gateAlert = $('gate-expiry-alert');
        if (gateAlert) {
          gateAlert.textContent = `⛔ ${errMsg}`;
          gateAlert.classList.remove('hidden');
        }
        showToast(errMsg);
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  $('btn-gate-login')?.addEventListener('click', async () => {
    const res = await api.cloudLogin?.({
      serverUrl: $('gate-server-url')?.value || '',
      username: $('gate-username')?.value || '',
      password: $('gate-password')?.value || ''
    });
    if (res?.ok && res.state) {
      renderCloudAuthState(res.state);
      showToast('เข้าสู่ระบบ Telment Cloud สำเร็จ');
    } else {
      const errMsg = res?.error || 'Login ไม่สำเร็จ';
      const gateAlert = $('gate-expiry-alert');
      if (gateAlert) {
        gateAlert.textContent = `⛔ ${errMsg}`;
        gateAlert.classList.remove('hidden');
      }
      showToast(errMsg);
    }
  });
  $('btn-gate-logout')?.addEventListener('click', async () => {
    const res = await api.cloudLogout?.();
    if (res?.state) renderCloudAuthState(res.state);
  });
  $('btn-gate-submit-key')?.addEventListener('click', async () => {
    const res = await api.cloudSubmitKey?.({
      providerId: $('gate-key-provider')?.value || 'groq',
      modelId: $('gate-key-model')?.value || '',
      apiKey: $('gate-key-secret')?.value || ''
    });
    if (res?.ok && res.state) {
      if ($('gate-key-secret')) $('gate-key-secret').value = '';
      renderCloudAuthState(res.state);
      showToast('ปลดล็อกเข้าสู่โปรแกรมหลักสำเร็จ!');
    } else {
      showToast(res?.error || 'ส่ง Key ไม่สำเร็จ');
    }
  });
  $('chk-gate-local-worker')?.addEventListener('change', async (e) => {
    const res = await api.cloudSetLocalWorker?.(e.target.checked);
    if (res?.state) renderCloudAuthState(res.state);
  });
  $('btn-cloud-login-web')?.addEventListener('click', async () => {
    const btn = $('btn-cloud-login-web');
    if (btn) btn.disabled = true;
    showToast('กำลังเปิดหน้าเว็บ telment-platform.pages.dev เพื่อเข้าสู่ระบบ...');
    try {
      const res = await api.cloudLoginWeb?.({
        serverUrl: $('cloud-server-url')?.value || ''
      });
      if (res?.ok && res.state) {
        renderCloudAuthState(res.state);
        showToast('เข้าสู่ระบบผ่านเว็บ Telment สำเร็จ!');
      } else {
        const errMsg = res?.error || 'Login ผ่านเว็บไม่สำเร็จ';
        const gateAlert = $('gate-expiry-alert');
        if (gateAlert) {
          gateAlert.textContent = `⛔ ${errMsg}`;
          gateAlert.classList.remove('hidden');
        }
        showToast(errMsg);
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  $('btn-cloud-login')?.addEventListener('click', async () => {
    const res = await api.cloudLogin?.({
      serverUrl: $('cloud-server-url')?.value || 'http://127.0.0.1:5173',
      username: $('cloud-username')?.value || '',
      password: $('cloud-password')?.value || ''
    });
    if (res?.ok && res.state) {
      renderCloudAuthState(res.state);
      showToast('เข้าสู่ระบบ Telment Cloud สำเร็จ');
    } else {
      const errMsg = res?.error || 'Login ไม่สำเร็จ';
      const gateAlert = $('gate-expiry-alert');
      if (gateAlert) {
        gateAlert.textContent = `⛔ ${errMsg}`;
        gateAlert.classList.remove('hidden');
      }
      showToast(errMsg);
    }
  });
  $('btn-cloud-logout')?.addEventListener('click', async () => {
    $('modal-cloud-auth')?.classList.add('hidden');
    const res = await api.cloudLogout?.();
    if (res?.state) renderCloudAuthState(res.state);
  });
  $('btn-sidebar-logout')?.addEventListener('click', async () => {
    const res = await api.cloudLogout?.();
    if (res?.state) renderCloudAuthState(res.state);
    showToast('ออกจากระบบเรียบร้อยแล้ว');
  });
  $('btn-settings-logout')?.addEventListener('click', async () => {
    $('modal-settings')?.classList.add('hidden');
    const res = await api.cloudLogout?.();
    if (res?.state) renderCloudAuthState(res.state);
    showToast('ออกจากระบบเรียบร้อยแล้ว');
  });
  $('btn-settings-cloud-manage')?.addEventListener('click', async () => {
    $('modal-settings')?.classList.add('hidden');
    modal?.classList.remove('hidden');
    const st = await api.cloudGetState?.().catch(() => null);
    if (st) renderCloudAuthState(st);
    const live = await api.cloudListKeys?.().catch(() => null);
    if (live?.state) renderCloudAuthState(live.state);
  });
  $('btn-cloud-submit-key')?.addEventListener('click', async () => {
    const res = await api.cloudSubmitKey?.({
      providerId: $('cloud-key-provider')?.value || 'groq',
      modelId: $('cloud-key-model')?.value || '',
      apiKey: $('cloud-key-secret')?.value || ''
    });
    if (res?.ok && res.state) {
      if ($('cloud-key-secret')) $('cloud-key-secret').value = '';
      renderCloudAuthState(res.state);
      showToast('บันทึก Key เข้าคลังกลางสำเร็จ');
    } else {
      showToast(res?.error || 'ส่ง Key ไม่สำเร็จ');
    }
  });
  $('cloud-own-keys-list')?.addEventListener('click', async (e) => {
    const btn = e.target.closest?.('.btn-cloud-del-key');
    if (!btn) return;
    const res = await api.cloudDeleteKey?.(btn.dataset.keyId);
    if (res?.state) renderCloudAuthState(res.state);
  });
  $('cloud-pool-keys-list')?.addEventListener('click', async (e) => {
    const btn = e.target.closest?.('.btn-cloud-del-key');
    if (!btn) return;
    const res = await api.cloudDeleteKey?.(btn.dataset.keyId);
    if (res?.state) renderCloudAuthState(res.state);
  });
  $('btn-cloud-refresh-keys')?.addEventListener('click', async () => {
    const live = await api.cloudListKeys?.().catch(() => null);
    if (live?.state) {
      renderCloudAuthState(live.state);
      showToast('อัปเดตรายการ API Key ใน Pool แล้ว');
    }
  });
  $('chk-cloud-local-worker')?.addEventListener('change', async (e) => {
    const res = await api.cloudSetLocalWorker?.(e.target.checked);
    if (res?.state) renderCloudAuthState(res.state);
  });
  api.onCloudStateChanged?.((st) => {
    if (st) {
      renderCloudAuthState(st);
      if (!st.loggedIn && st.revokedReason) {
        showToast(st.revokedReason);
      }
    }
  });
  api.onCloudTelemetry?.((tel) => {
    const badge = $('badge-cloud-auth');
    const adminTelEl = $('cloud-admin-telemetry');
    if (!tel) return;
    if (!tel.masked && badge) {
      badge.textContent = `Admin: ${tel.providerId}/${tel.keyMask}`;
      badge.className = 'badge badge-ok';
      if (adminTelEl) {
        adminTelEl.textContent = `Admin Telemetry [${tel.purpose}]: ${tel.providerId}/${tel.modelId} (${tel.keyMask} • owner: ${tel.ownerUsername})`;
        adminTelEl.classList.remove('hidden');
      }
    } else if (badge) {
      badge.textContent = tel.label || 'AI Pool: Connected';
      badge.className = 'badge badge-ok';
      adminTelEl?.classList.add('hidden');
    }
  });
  api.cloudGetState?.().then((st) => {
    if (st) renderCloudAuthState(st);
    // ซิงค์รายการ Key จาก Cloud ทันทีตอนเปิดแอปทั้งหน้า Admin (poolKeys) และหน้า User (ownKeys) (3 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (st?.loggedIn) {
      api.cloudListKeys?.().then((live) => {
        if (live?.state) renderCloudAuthState(live.state);
      }).catch(() => {});
    }
  }).catch(() => {});

  // ตรวจสอบแพทช์อัปเดตอัตโนมัติ + ปุ่มกดเช็ก/ติดตั้งแพทช์ (9 ธ.ค. 2026 ผู้ใช้สั่ง)
  const updateBtn = $('btn-app-update');
  const runAppUpdateCheck = async (interactive = false) => {
    const chk = await api.checkAppUpdate?.().catch(() => null);
    if (!chk?.ok) {
      if (interactive) showToast(chk?.error || 'ไม่สามารถเช็กอัปเดตได้');
      return;
    }
    if (chk.hasUpdate && chk.release) {
      if (updateBtn) {
        updateBtn.style.color = '#38bdf8';
        updateBtn.dataset.tip = `มีอัปเดตใหม่ v${chk.release.version} — คลิกเพื่ออัปเดต`;
      }
      if (interactive) {
        showToast(`กำลังดาวน์โหลดอัปเดต v${chk.release.version}...`);
        const ins = await api.installAppUpdate?.({
          downloadUrl: chk.release.downloadUrl,
          fileName: chk.release.fileName
        }).catch(() => null);
        if (!ins?.ok) showToast(ins?.error || 'อัปเดตไม่สำเร็จ');
      } else if (chk.forceUpdate) {
        // โหมดบังคับอัปเดตทันทีจากหน้าเว็บ Admin: แสดง Popup ล็อกหน้าจอและบันทึกสถานะ Order ก่อนอัปเดต (15 ธ.ค. 2026 ผู้ใช้สั่ง)
        const fModal = $('modal-force-update');
        const fMsg = $('force-update-msg');
        const fProg = $('force-update-progress');
        const fBtn = $('btn-force-update-now');
        if (fMsg) {
          fMsg.textContent = `พบเวอร์ชันใหม่ v${chk.release.version} (ปัจจุบัน v${chk.currentVersion || '?'}) ซึ่งผู้ดูแลระบบกำหนดให้บังคับอัปเดตทันทีเพื่อความปลอดภัยและความถูกต้องของระบบเทรด`;
        }
        if (fBtn) {
          fBtn.disabled = false;
          fBtn.onclick = async () => {
            fBtn.disabled = true;
            if (fProg) {
              fProg.classList.remove('hidden');
              fProg.textContent = 'กำลังบันทึกสถานะออเดอร์และดาวน์โหลดแพทช์...';
            }
            const ins = await api.installAppUpdate?.({
              downloadUrl: chk.release.downloadUrl,
              fileName: chk.release.fileName
            });
            if (!ins?.ok) {
              fBtn.disabled = false;
              if (fProg) fProg.textContent = `ดาวน์โหลดไม่สำเร็จ: ${ins?.error || 'กรุณาลองใหม่'}`;
            }
          };
        }
        fModal?.classList.remove('hidden');
      } else {
        showToast(`🚀 มีแพทช์ใหม่ v${chk.release.version} พร้อมอัปเดต (คลิกไอคอน 🔄 มุมขวาบน)`);
      }
    } else if (interactive) {
      showToast('คุณกำลังใช้งานเวอร์ชันล่าสุดแล้ว');
    }
  };
  api.onAppUpdateProgress?.((p) => {
    const text = p?.stage ? p.stage : (p?.pct ? `กำลังดาวน์โหลดอัปเดต ${p.pct}% ...` : '');
    if (updateBtn && text) updateBtn.dataset.tip = text;
    const fProg = $('force-update-progress');
    if (fProg && text) {
      fProg.classList.remove('hidden');
      fProg.textContent = text;
    }
  });
  updateBtn?.addEventListener('click', () => runAppUpdateCheck(true));
  setTimeout(() => runAppUpdateCheck(false), 3000);
  // ตรวจเช็คโหมดบังคับอัปเดตระหว่างใช้งานโปรแกรมทุก 3 นาที (15 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (!window.__telmentyForceUpdatePoller) {
    window.__telmentyForceUpdatePoller = setInterval(() => {
      runAppUpdateCheck(false).catch(() => {});
    }, 180_000);
  }

  // Popup ยืนยันก่อนออกจากโปรแกรม + ตัวเลือกปิดไม้ทั้งหมด (9 ธ.ค. 2026 ผู้ใช้สั่ง)
  const exitModal = $('modal-confirm-exit');
  const exitCloseWrap = $('exit-close-all-wrap');
  const exitOpenSummary = $('lbl-exit-open-summary');
  const chkExitCloseAll = $('chk-exit-close-all');
  const btnExitCancel = $('btn-exit-cancel');
  const btnExitConfirm = $('btn-exit-confirm');

  api.onConfirmExitRequest?.(({ openCount = 0, pendingCount = 0 } = {}) => {
    if (!exitModal) {
      api.confirmAppExit?.({ closeAllTrades: false });
      return;
    }
    const total = Number(openCount || 0) + Number(pendingCount || 0);
    if (exitCloseWrap && exitOpenSummary && chkExitCloseAll) {
      if (total > 0) {
        exitCloseWrap.classList.remove('hidden');
        exitOpenSummary.textContent = `พบออเดอร์ค้างอยู่: เปิดอยู่ ${openCount} ไม้ / รอเกี่ยว (Pending) ${pendingCount} ไม้`;
        chkExitCloseAll.checked = false;
      } else {
        exitCloseWrap.classList.add('hidden');
        chkExitCloseAll.checked = false;
      }
    }
    if (btnExitConfirm) btnExitConfirm.disabled = false;
    exitModal.classList.remove('hidden');
  });

  btnExitCancel?.addEventListener('click', () => {
    exitModal?.classList.add('hidden');
  });

  btnExitConfirm?.addEventListener('click', async () => {
    const closeAllTrades = Boolean(chkExitCloseAll?.checked);
    if (btnExitConfirm) btnExitConfirm.disabled = true;
    if (closeAllTrades) {
      showToast('กำลังปิดไม้ทั้งหมดก่อนออกจากโปรแกรม...');
    }
    await api.confirmAppExit?.({ closeAllTrades }).catch(() => {});
  });
}

init();
