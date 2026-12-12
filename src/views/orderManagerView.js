/**
 * ============================================================================
 * View: หมวด "จัดการ Order" (src/views/orderManagerView.js) — v2.172.0
 * ============================================================================
 * บริบทธุรกิจ:
 *   วาดหน้าจัดการ Order ภายใน Auto-Trading Studio ตาม state ของ OrderManagerViewModel เท่านั้น
 *   - ใช้ Icon เป็นหลัก ข้อความ 2 ภาษาแสดงตอน Hover (data-tip) [RULE-14, RULE-20]
 *   - ยืนยันทุกคำสั่งที่แตะเงินจริงด้วย Custom HTML Modal (ห้าม window.prompt/confirm) [Security 5.1]
 *   - ทุกข้อความที่มาจาก MT5/เครือข่ายผ่าน escapeHtml ก่อนแสดง (กัน XSS)
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-12-11 | Thanaphon Phetsuwan (ผู้สั่ง) | สร้างเวอร์ชันแรก
 */
import {
  OrderManagerViewModel,
  OM_CATEGORY_AUTO,
  OM_CATEGORY_ORDER,
  OM_MODE_RULE,
  OM_MODE_FIXED,
  SL_REASON_LABELS,
  fmtNum,
  fmtMoney
} from '../viewmodels/OrderManagerViewModel.js';

const ICON = {
  auto: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="8" cy="8" r="5.5"/><path d="M6.5 5.5 11 8l-4.5 2.5z" fill="currentColor"/></svg>',
  orders: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/><path d="M5 6h6M5 8.5h6M5 11h3.5" stroke-linecap="round"/></svg>',
  rule: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 11.5 6 7l3 2.5 5-5" stroke-linecap="round" stroke-linejoin="round"/><path d="M2 14h12" stroke-dasharray="2 2"/></svg>',
  fixed: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 8h12" /><circle cx="8" cy="8" r="2.2" fill="currentColor"/></svg>',
  gear: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6 5 5M11 11l1.4 1.4M3.6 12.4 5 11M11 5l1.4-1.4" stroke-linecap="round"/></svg>',
  eye: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8s-2.5 4.5-6.5 4.5S1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2"/></svg>',
  close: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 4l8 8M12 4l-8 8" stroke-linecap="round"/></svg>',
  closeAll: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2" y="2" width="12" height="12" rx="2"/><path d="M5.5 5.5l5 5M10.5 5.5l-5 5" stroke-linecap="round"/></svg>',
  refresh: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.67M13.5 2.5v2.7h-2.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  check: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 8.5l3.2 3L13 4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  pending: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="8" cy="8" r="5.5"/><path d="M8 5v3l2 1.5" stroke-linecap="round"/></svg>'
};

/** กัน XSS: ทุกข้อความจาก MT5/เครือข่ายต้องผ่านฟังก์ชันนี้ก่อนใส่ innerHTML */
export function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function digitsOf(snapshot, symbol) {
  const d = Number(snapshot?.symbols?.[symbol]?.digits);
  return Number.isFinite(d) ? d : 5;
}

/**
 * ผูกหน้าจัดการ Order เข้ากับ Auto-Trading Studio
 * @param {{ api: object, $: Function, showToast: Function }} deps
 */
export function initOrderManagerView({ api, $, showToast }) {
  const vm = new OrderManagerViewModel(api);
  const panel = $('order-manager-panel');
  const grid = document.querySelector('#modal-trading-monitor .trading-studio-grid');
  const catBtn = $('btn-trading-category');
  if (!panel || !catBtn) return null;
  let modalTimer = null;
  let includePendingPref = true;
  let lastPanelSig = '';

  // ---------- Modal กลาง (Custom HTML) ----------
  function openModal(html) {
    closeModal();
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop om-modal-backdrop';
    wrap.id = 'om-modal';
    wrap.innerHTML = `<div class="modal om-modal">${html}</div>`;
    document.body.appendChild(wrap);
    wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
    return wrap;
  }
  function closeModal() {
    if (modalTimer) clearInterval(modalTimer);
    modalTimer = null;
    document.getElementById('om-modal')?.remove();
  }

  // ---------- วาดหน้าหลัก ----------
  function render(st) {
    const isOrder = st.category === OM_CATEGORY_ORDER;
    catBtn.innerHTML = isOrder ? ICON.orders : ICON.auto;
    catBtn.classList.toggle('btn-warn', isOrder);
    catBtn.setAttribute('aria-pressed', String(isOrder));
    catBtn.dataset.tip = isOrder
      ? 'หมวด: จัดการ Order (บอทหยุด) — คลิกเพื่อกลับ Auto / Category: Order Manager (bot paused)'
      : 'หมวด: Auto (บอทเทรดเอง) — คลิกเพื่อเข้าจัดการ Order / Category: Auto trading';
    panel.classList.toggle('hidden', !isOrder);
    if (grid) grid.classList.toggle('hidden', isOrder);
    for (const id of ['btn-trading-toggle', 'btn-trading-scan']) {
      const b = $(id);
      if (b) b.disabled = isOrder;
    }
    if (!isOrder) return;
    // กำลังพิมพ์ราคา SL อยู่ → ไม่วาดทับ (Poll ทุก 2 วิ จะทำให้ช่องกรอกหลุดโฟกัส)
    const active = document.activeElement;
    if (active && panel.contains(active) && active.tagName === 'INPUT' && active.type !== 'checkbox') return;
    // ข้อมูลไม่เปลี่ยน → ไม่วาดใหม่ (ลดการกระพริบและปุ่มถูกแทนที่ระหว่างคลิก)
    const sig = JSON.stringify([st.snapshot?.positions, st.snapshot?.equity, st.snapshot?.ok, st.selectedMarket, st.mode, st.busy, st.error, st.lastResult, Object.keys(st.settings || {})]);
    if (sig === lastPanelSig && panel.innerHTML) return;
    lastPanelSig = sig;

    const snap = st.snapshot;
    const cur = snap?.currency || 'USD';
    const byMarket = snap?.byMarket || {};
    const markets = vm.marketOptions;
    const positions = vm.selectedPositions;
    const pl = Number(snap?.floatingPnl || 0);
    const sel = st.selectedMarket;
    const selStat = byMarket[sel] || { count: 0, profit: 0, pendingCount: 0 };
    const groups = groupSl(positions, snap);

    panel.innerHTML = `
      <div class="om-kpis">
        <span class="om-kpi" data-tip="ยอดเงิน / Balance">💰 ${escapeHtml(fmtNum(snap?.balance))} ${escapeHtml(cur)}</span>
        <span class="om-kpi" data-tip="Equity">📊 ${escapeHtml(fmtNum(snap?.equity))}</span>
        <span class="om-kpi ${pl >= 0 ? 'om-up' : 'om-down'}" data-tip="กำไร/ขาดทุนลอยตัวตอนนี้ (Realtime) / Floating P&L">⚡ ${escapeHtml(fmtMoney(pl, cur))}</span>
        <span class="om-kpi" data-tip="จำนวนไม้ที่เปิดอยู่ทั้งหมด / Open positions">📂 ${Array.isArray(snap?.positions) ? snap.positions.length : 0}</span>
        <span class="om-kpi ${snap?.ok ? 'om-up' : 'om-down'}" data-tip="${escapeHtml(snap?.ok ? `MT5 เชื่อมต่อแล้ว #${snap.login || ''} / Connected` : (snap?.error || 'MT5 offline'))}">${snap?.ok ? '🟢' : '🔴'} MT5</span>
        <button type="button" class="icon-btn btn-xs" id="om-refresh" data-tip="รีเฟรช / Refresh">${ICON.refresh}</button>
      </div>
      ${st.error ? `<div class="om-error">⚠️ ${escapeHtml(st.error)}</div>` : ''}
      <div class="om-markets">
        ${markets.map((m) => {
          const s = byMarket[m];
          const cls = m === sel ? 'active' : '';
          const p = Number(s?.profit || 0);
          return `<button type="button" class="icon-btn btn-xs om-mkt ${cls}" data-mkt="${escapeHtml(m)}" data-tip="${escapeHtml(m)}: ${s ? `${s.count} ไม้ / positions, P&L ${fmtMoney(p, cur)}` : 'ไม่มีไม้ / no positions'}">
            ${escapeHtml(m)}${s ? ` <b class="${p >= 0 ? 'om-up' : 'om-down'}">${s.count}</b>` : ''}</button>`;
        }).join('')}
      </div>

      <div class="om-section">
        <div class="om-row">
          <span class="om-title" data-tip="SL เดิมของไม้ในคู่นี้ (แยกกลุ่มถ้าไม่เท่ากัน) / Current SL">🛡️ ${escapeHtml(sel)}</span>
          <span class="${Number(selStat.profit) >= 0 ? 'om-up' : 'om-down'}" data-tip="P&L คู่นี้ / Pair P&L">${escapeHtml(fmtMoney(selStat.profit, cur))}</span>
          ${groups.length > 1 ? '<span class="badge badge-warn" data-tip="ไม้แต่ละไม้ใช้ SL ไม่เท่ากัน แสดงแยกกลุ่ม / SL differs between positions">SL ≠</span>' : ''}
        </div>
        <div class="om-groups">
          ${groups.length === 0 ? '<span class="muted">ไม่มีไม้ในคู่นี้ / No positions</span>' : groups.map((g) => `
            <span class="om-group" data-tip="${escapeHtml(`${g.side} ${g.count} ไม้ (${g.volume} lot) ticket: ${g.tickets.join(', ')}`)}">
              <b class="${g.side === 'BUY' ? 'om-up' : 'om-down'}">${escapeHtml(g.side)}</b> SL ${g.sl > 0 ? escapeHtml(fmtNum(g.sl, g.digits)) : '—'} × ${g.count}
            </span>`).join('')}
        </div>
        <table class="om-table">
          <thead><tr><th>#</th><th data-tip="ฝั่ง / Side">⇅</th><th data-tip="Lot">L</th><th data-tip="ราคาเปิด / Open">⤒</th><th data-tip="ราคาปัจจุบัน / Price">⌁</th><th data-tip="SL เดิม / Current SL">SL</th><th data-tip="TP">TP</th><th data-tip="กำไร/ขาดทุน / P&L">±</th></tr></thead>
          <tbody>${positions.map((p) => {
            const d = digitsOf(snap, p.symbol);
            const pp = Number(p.profit || 0) + Number(p.swap || 0);
            return `<tr><td>${escapeHtml(p.ticket)}</td><td class="${p.side === 'BUY' ? 'om-up' : 'om-down'}">${escapeHtml(p.side)}</td><td>${escapeHtml(fmtNum(p.volume, 2))}</td><td>${escapeHtml(fmtNum(p.priceOpen, d))}</td><td>${escapeHtml(fmtNum(p.priceCurrent, d))}</td><td>${Number(p.sl) > 0 ? escapeHtml(fmtNum(p.sl, d)) : '—'}</td><td>${Number(p.tp) > 0 ? escapeHtml(fmtNum(p.tp, d)) : '—'}</td><td class="${pp >= 0 ? 'om-up' : 'om-down'}">${escapeHtml(fmtMoney(pp, cur))}</td></tr>`;
          }).join('')}</tbody>
        </table>
      </div>

      <div class="om-section om-actions">
        <button type="button" class="icon-btn btn-xs ${st.mode === OM_MODE_RULE ? 'active' : ''}" id="om-mode-rule" data-tip="SL อิงเส้นราคา: ขาดทุน=ห่างราคา, กำไรน้อย=กันทุน+10pip / Price-line rule">${ICON.rule}</button>
        <button type="button" class="icon-btn btn-xs ${st.mode === OM_MODE_FIXED ? 'active' : ''}" id="om-mode-fixed" data-tip="SL ราคาตายตัวทุกไม้ / Same fixed SL for all">${ICON.fixed}</button>
        ${st.mode === OM_MODE_FIXED ? `<input type="number" step="any" id="om-fixed-sl" value="${escapeHtml(st.fixedSl)}" placeholder="SL" data-tip="ราคา SL ใหม่ / New SL price" style="width:110px;" />` : ''}
        <button type="button" class="icon-btn btn-xs" id="om-settings" data-tip="ตั้งค่าสูตร SL ของ ${escapeHtml(sel)} / SL rule settings">${ICON.gear}</button>
        <button type="button" class="icon-btn btn-xs btn-primary" id="om-preview-sl" ${st.busy || positions.length === 0 ? 'disabled' : ''} data-tip="ดูตัวอย่าง SL ใหม่ทุกไม้ก่อนยืนยัน / Preview new SL">${ICON.eye} SL</button>
        <span class="om-spacer"></span>
        <label class="om-chk" data-tip="ยกเลิก Pending Order ด้วย / Also cancel pending orders">${ICON.pending}<input type="checkbox" id="om-include-pending" ${includePendingPref ? 'checked' : ''} /></label>
        <button type="button" class="icon-btn btn-xs btn-danger" id="om-close-market" ${st.busy || (selStat.count === 0 && selStat.pendingCount === 0) ? 'disabled' : ''} data-tip="ปิดทุกไม้ของ ${escapeHtml(sel)} / Close all ${escapeHtml(sel)}">${ICON.close} ${escapeHtml(sel)}</button>
        <button type="button" class="icon-btn btn-xs btn-danger" id="om-close-all" ${st.busy ? 'disabled' : ''} data-tip="ปิดทุกไม้ทุกคู่เงิน / Close ALL positions">${ICON.closeAll} ALL</button>
      </div>
      ${renderLastResult(st.lastResult)}
    `;
  }

  /** จัดกลุ่ม SL เก่าในฝั่ง View เพื่อแสดงผลทันทีจาก snapshot (ไม่แตะเงิน) */
  function groupSl(positions, snap) {
    const map = new Map();
    for (const p of positions) {
      const d = digitsOf(snap, p.symbol);
      const sl = Number(p.sl) > 0 ? Number(Number(p.sl).toFixed(d)) : 0;
      const key = `${p.side}|${sl}`;
      if (!map.has(key)) map.set(key, { side: p.side, sl, digits: d, count: 0, volume: 0, tickets: [] });
      const g = map.get(key);
      g.count += 1;
      g.volume = Number((g.volume + Number(p.volume || 0)).toFixed(2));
      g.tickets.push(p.ticket);
    }
    return [...map.values()];
  }

  function renderLastResult(r) {
    if (!r) return '';
    const s = r.summary || {};
    const text = r.kind === 'SL'
      ? `SL: ✅ ${s.modified ?? 0} · ⏸ ${s.kept ?? 0} · ⏭ ${s.skipped ?? 0} · ❌ ${s.failed ?? 0}`
      : `Close: ✅ ${s.closed ?? 0} · 🗑 ${s.canceled ?? 0} · ❌ ${s.failed ?? 0} · ⏳ ${s.remaining ?? 0}`;
    const fails = (Array.isArray(r.results) ? r.results : []).filter((x) => x.status === 'FAILED');
    return `<div class="om-result ${r.ok ? 'om-up' : 'om-down'}" data-tip="ผลคำสั่งล่าสุด / Last result">${escapeHtml(text)}${r.error ? ` — ${escapeHtml(r.error)}` : ''}
      ${fails.length ? `<div class="muted">${fails.map((f) => `#${escapeHtml(f.ticket)}: ${escapeHtml(f.error)}`).join('<br/>')}</div>` : ''}</div>`;
  }

  /**
   * ผูก Event ครั้งเดียวแบบ Delegation ที่ตัว panel (หน้าจอวาดใหม่ทุก 2 วินาทีจาก Poll)
   * ถ้าผูกกับปุ่มตรงๆ ปุ่มจะถูกแทนที่ระหว่างคลิกแล้วคลิกหาย จึงอ่านสถานะล่าสุดจาก vm.state ตอนคลิกเสมอ
   */
  function bindPanelOnce() {
    panel.addEventListener('click', async (e) => {
      const btn = e.target instanceof Element ? e.target.closest('button') : null;
      if (!btn || btn.disabled || !panel.contains(btn)) return;
      const st = vm.state;
      if (btn.classList.contains('om-mkt')) { vm.selectMarket(btn.dataset.mkt); return; }
      switch (btn.id) {
        case 'om-refresh': vm.refresh(); break;
        case 'om-mode-rule': vm.setMode(OM_MODE_RULE); break;
        case 'om-mode-fixed': vm.setMode(OM_MODE_FIXED); break;
        case 'om-settings': openSettingsModal(st.selectedMarket); break;
        case 'om-preview-sl': {
          if (st.mode === OM_MODE_FIXED) vm.setFixedSl($('om-fixed-sl')?.value ?? st.fixedSl);
          const res = await vm.previewSl();
          if (res?.ok) openSlConfirmModal(res);
          else showToast?.(res?.error || 'ดูตัวอย่างไม่สำเร็จ');
          break;
        }
        case 'om-close-market':
        case 'om-close-all': {
          const res = await vm.previewClose(btn.id === 'om-close-all' ? 'ALL' : st.selectedMarket, includePendingPref);
          if (res?.ok) openCloseConfirmModal(res.plan);
          break;
        }
        default: break;
      }
    });
    // เก็บค่าที่พิมพ์แบบเงียบ (ไม่วาดใหม่) แล้วค่อยยืนยันตอนกดดูตัวอย่าง
    panel.addEventListener('input', (e) => {
      if (e.target?.id === 'om-fixed-sl') vm.state.fixedSl = String(e.target.value ?? '');
    });
    panel.addEventListener('change', (e) => {
      if (e.target?.id === 'om-include-pending') includePendingPref = Boolean(e.target.checked);
    });
  }
  bindPanelOnce();

  // ---------- Modal ยืนยันเปลี่ยน SL ----------
  function openSlConfirmModal(res) {
    const plan = res.plan;
    const snap = vm.state.snapshot;
    const cur = snap?.currency || 'USD';
    const s = plan.summary;
    const rows = plan.items.map((it) => {
      const d = digitsOf(snap, it.symbol);
      const act = it.action === 'MODIFY' ? '✏️' : (it.action === 'KEEP' ? '⏸' : '⏭');
      return `<tr class="${it.action === 'SKIP' ? 'om-down' : ''}">
        <td>${act}</td><td>${escapeHtml(it.ticket)}</td><td>${escapeHtml(it.side)}</td>
        <td>${it.oldSl > 0 ? escapeHtml(fmtNum(it.oldSl, d)) : '—'}</td>
        <td><b>${escapeHtml(fmtNum(it.newSl, d))}</b>${it.proposedSl ? ` <span class="muted">(${escapeHtml(fmtNum(it.proposedSl, d))})</span>` : ''}</td>
        <td>${it.estPnlAtNewSl !== null && it.estPnlAtNewSl !== undefined ? escapeHtml(fmtMoney(it.estPnlAtNewSl, cur)) : '-'}</td>
        <td class="muted">${escapeHtml(it.error || it.note || SL_REASON_LABELS[it.reason] || it.reason)}</td></tr>`;
    }).join('');
    const wrap = openModal(`
      <div class="modal-head"><h3>🛡️ ${escapeHtml(plan.market)} — ยืนยันเปลี่ยน SL / Confirm SL change</h3></div>
      <div class="om-modal-body">
        <p>จะแก้ SL <b>${s.modifyCount}</b> ไม้ · คงเดิม ${s.keepCount} · ข้าม ${s.skipCount} <span class="muted">(Modify ${s.modifyCount} / Keep ${s.keepCount} / Skip ${s.skipCount})</span></p>
        <p class="muted">ระบบจะคำนวณใหม่จากราคาล่าสุดตอนกดยืนยัน ค่าจริงอาจต่างจากตัวอย่างเล็กน้อยตามราคาที่ขยับ · P&L ที่ SL เป็นค่าประมาณ</p>
        <table class="om-table"><thead><tr><th></th><th>#</th><th>⇅</th><th>SL เดิม</th><th>SL ใหม่</th><th>± @SL</th><th>เหตุผล / Reason</th></tr></thead><tbody>${rows}</tbody></table>
      </div>
      <div class="om-modal-foot">
        <span class="muted" id="om-countdown"></span>
        <button type="button" class="icon-btn btn-ghost" id="om-cancel" data-tip="ยกเลิก / Cancel">${ICON.close}</button>
        <button type="button" class="icon-btn btn-primary" id="om-confirm" ${s.modifyCount === 0 ? 'disabled' : ''} data-tip="ยืนยันส่ง SL ใหม่ไป MT5 / Confirm">${ICON.check} SL</button>
      </div>`);
    const expiresAt = Date.now() + Number(res.expiresInMs || 60000);
    const tick = () => {
      const left = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
      const el = wrap.querySelector('#om-countdown');
      if (el) el.textContent = `⏳ ${left}s`;
      if (left <= 0) { closeModal(); showToast?.('ตัวอย่างหมดอายุ กรุณาดูตัวอย่างใหม่ / Preview expired'); }
    };
    tick();
    modalTimer = setInterval(tick, 1000);
    wrap.querySelector('#om-cancel').onclick = closeModal;
    wrap.querySelector('#om-confirm').onclick = async (e) => {
      e.currentTarget.disabled = true; // กันกดซ้ำ
      closeModal();
      const r = await vm.applySl();
      showToast?.(r?.ok ? `✅ เปลี่ยน SL สำเร็จ ${r.summary?.modified ?? 0} ไม้` : `⚠️ ${r?.error || 'บางไม้เปลี่ยน SL ไม่สำเร็จ'}`);
    };
  }

  // ---------- Modal ยืนยันปิดไม้ (ต้องพิมพ์ชื่อคู่ / ALL) ----------
  function openCloseConfirmModal(plan) {
    const cur = vm.state.snapshot?.currency || 'USD';
    const wrap = openModal(`
      <div class="modal-head"><h3>⛔ ปิดทุกไม้ ${escapeHtml(plan.market)} / Close all ${escapeHtml(plan.market)}</h3></div>
      <div class="om-modal-body">
        <p>ปิด <b>${plan.positionCount}</b> ไม้${plan.includePending ? ` + ยกเลิก Pending <b>${plan.pendingCount}</b>` : ''} · P&L ประมาณ <b class="${plan.estProfit >= 0 ? 'om-up' : 'om-down'}">${escapeHtml(fmtMoney(plan.estProfit, cur))}</b></p>
        <p class="muted">Close ${plan.positionCount} positions${plan.includePending ? ` and cancel ${plan.pendingCount} pending` : ''}. ทำย้อนกลับไม่ได้ / This cannot be undone.</p>
        <label>พิมพ์ <b>${escapeHtml(plan.market)}</b> เพื่อยืนยัน / Type <b>${escapeHtml(plan.market)}</b> to confirm
          <input type="text" id="om-confirm-text" autocomplete="off" style="width:100%; margin-top:6px;" /></label>
      </div>
      <div class="om-modal-foot">
        <button type="button" class="icon-btn btn-ghost" id="om-cancel" data-tip="ยกเลิก / Cancel">${ICON.close}</button>
        <button type="button" class="icon-btn btn-danger" id="om-confirm" disabled data-tip="ยืนยันปิดไม้ / Confirm close">${ICON.closeAll}</button>
      </div>`);
    const input = wrap.querySelector('#om-confirm-text');
    const btn = wrap.querySelector('#om-confirm');
    input.addEventListener('input', () => { btn.disabled = input.value.trim().toUpperCase() !== plan.market; });
    input.focus();
    wrap.querySelector('#om-cancel').onclick = closeModal;
    btn.onclick = async () => {
      btn.disabled = true;
      const text = input.value.trim().toUpperCase();
      closeModal();
      const r = await vm.closeAll(text);
      showToast?.(r?.ok ? `✅ ปิดไม้สำเร็จ ${r.summary?.closed ?? 0} ไม้` : `⚠️ ${r?.error || 'ปิดไม้ไม่ครบ กรุณาตรวจสอบ'}`);
    };
  }

  // ---------- Modal ตั้งค่าสูตร SL ----------
  function openSettingsModal(market) {
    const s = vm.state.settings?.[market] || {};
    const wrap = openModal(`
      <div class="modal-head"><h3>${ICON.gear} ${escapeHtml(market)} — ตั้งค่าสูตร SL / SL rule settings</h3></div>
      <div class="om-modal-body om-form">
        <label data-tip="SL ห่างเส้นราคา (หน่วยราคา) เช่น ทอง 2 = $2 / Distance from price">↔ ระยะห่างเส้นราคา / Trail distance <input type="number" step="any" min="0" id="om-s-trail" value="${escapeHtml(s.trailDistance)}" /></label>
        <label data-tip="ถ้าล็อกกำไรได้น้อยกว่านี้ ให้ตั้งกันทุนแทน / Min profit to lock">🔒 กำไรขั้นต่ำที่ล็อก / Min lock <input type="number" step="any" min="0" id="om-s-lock" value="${escapeHtml(s.minLockProfit)}" /></label>
        <label data-tip="กันทุน = ราคาเปิด ± จำนวน pip นี้ / Break-even offset">⚖️ กันทุน (pip) / BE pips <input type="number" step="any" min="0" id="om-s-be" value="${escapeHtml(s.breakEvenPips)}" /></label>
        <label data-tip="ขนาด 1 pip ของคู่นี้ (ทอง 0.1) / Pip size">📏 1 pip = <input type="number" step="any" min="0" id="om-s-pip" value="${escapeHtml(s.pipSize)}" /></label>
        <label class="om-chk" data-tip="ถ้า SL เดิมดีกว่าค่าใหม่ ไม่ถอย SL / Never loosen SL"><input type="checkbox" id="om-s-keep" ${s.keepBetterSl !== false ? 'checked' : ''} /> 🛡️ คง SL เดิมถ้าดีกว่า / Keep better SL</label>
      </div>
      <div class="om-modal-foot">
        <button type="button" class="icon-btn btn-ghost" id="om-cancel" data-tip="ยกเลิก / Cancel">${ICON.close}</button>
        <button type="button" class="icon-btn btn-primary" id="om-confirm" data-tip="บันทึก / Save">${ICON.check}</button>
      </div>`);
    wrap.querySelector('#om-cancel').onclick = closeModal;
    wrap.querySelector('#om-confirm').onclick = async () => {
      const res = await vm.saveSettings(market, {
        trailDistance: Number(wrap.querySelector('#om-s-trail').value),
        minLockProfit: Number(wrap.querySelector('#om-s-lock').value),
        breakEvenPips: Number(wrap.querySelector('#om-s-be').value),
        pipSize: Number(wrap.querySelector('#om-s-pip').value),
        keepBetterSl: wrap.querySelector('#om-s-keep').checked
      });
      closeModal();
      showToast?.(res?.ok ? 'บันทึกค่าตั้ง SL แล้ว / Saved' : (res?.error || 'บันทึกไม่สำเร็จ'));
    };
  }

  // ---------- สลับหมวด Auto ↔ จัดการ Order ----------
  catBtn.addEventListener('click', () => {
    const isOrder = vm.state.category === OM_CATEGORY_ORDER;
    if (!isOrder) {
      vm.setCategory(OM_CATEGORY_ORDER).then(() => { vm.refresh(); vm.startPolling(); });
      return;
    }
    // กลับไป Auto ต้องยืนยันเสมอ เพราะบอทจะเริ่มเปิด/ปิดไม้เองทันที
    const wrap = openModal(`
      <div class="modal-head"><h3>${ICON.auto} กลับหมวด Auto? / Back to Auto?</h3></div>
      <div class="om-modal-body"><p>บอทจะกลับมาสแกนและเปิด/ปิดไม้อัตโนมัติทันที</p><p class="muted">The bot will resume opening/closing positions automatically.</p></div>
      <div class="om-modal-foot">
        <button type="button" class="icon-btn btn-ghost" id="om-cancel" data-tip="ยกเลิก / Cancel">${ICON.close}</button>
        <button type="button" class="icon-btn btn-primary" id="om-confirm" data-tip="ยืนยันกลับ Auto / Confirm">${ICON.check}</button>
      </div>`);
    wrap.querySelector('#om-cancel').onclick = closeModal;
    wrap.querySelector('#om-confirm').onclick = async () => {
      closeModal();
      vm.stopPolling();
      await vm.setCategory(OM_CATEGORY_AUTO);
    };
  });

  vm.subscribe(render);
  render(vm.state);
  // เว็บสั่งเปลี่ยนหมวด/SL/ปิดไม้ → รีเฟรชหน้าจอทันที
  api.onOrderManagerChanged?.(() => vm.refresh());

  return {
    vm,
    /** เรียกเมื่อเปิด Modal เทรด: โหลดหมวดปัจจุบัน และเริ่ม Poll ถ้าอยู่หมวดจัดการ Order */
    async onStudioOpened() {
      await vm.refresh();
      if (vm.state.category === OM_CATEGORY_ORDER) vm.startPolling();
    },
    onStudioClosed() {
      vm.stopPolling();
      closeModal();
    }
  };
}
