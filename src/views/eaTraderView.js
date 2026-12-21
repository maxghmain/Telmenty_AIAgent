/**
 * View: โหมด Auto your trade (EA Server) สำหรับ Admin — ปุ่มแยกเปิด/ปิด Server รับไฟล์ EA (.ex5) จากเว็บ
 * แยกจากปุ่ม Hub Trader (🖥️) ชัดเจน Logic ทั้งหมดอยู่ใน Main Process (electron/eaTrader.cjs)
 * ไฟล์นี้แสดงผลและส่งคำสั่งผ่าน window.promptStudioAPI เท่านั้น (21 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-14, RULE-17, RULE-20]
 */
(function initEaTraderView() {
  const api = window.promptStudioAPI;
  const anchor = document.getElementById('btn-trading-close');
  if (!api?.eaTraderGetState || !anchor) return;

  const make = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  // ปุ่มแยกสำหรับเปิด/ปิด Server ส่วน EA ของผู้ใช้เอง (วางข้างปุ่ม Hub Trader)
  const btn = make('button', 'icon-btn btn-trading-lg hidden', '🧩');
  btn.type = 'button';
  btn.id = 'btn-trading-ea-server';
  btn.dataset.tip = 'Auto your trade (EA Server): เปิด Server รับไฟล์ EA (.ex5) จากเว็บมาอ่าน Input และรันให้ User';
  anchor.parentNode.insertBefore(btn, anchor);

  const overlay = make('div', 'hub-overlay hidden');
  const box = make('div', 'hub-box');
  overlay.appendChild(box);
  document.body.appendChild(overlay);

  const head = make('div', 'hub-head');
  head.appendChild(make('strong', '', '🧩 Auto your trade — EA Server'));
  const closeBtn = make('button', 'icon-btn btn-xs', '✕');
  closeBtn.type = 'button';
  closeBtn.title = 'ปิดหน้าต่างนี้ / Close';
  head.appendChild(closeBtn);
  box.appendChild(head);

  const notice = make('div', 'hub-notice hidden');
  box.appendChild(notice);

  const nameLabel = make('label', 'hub-field');
  nameLabel.appendChild(make('span', '', 'ชื่อ EA Server ที่ User เห็นบนเว็บ / EA Server name'));
  const nameInput = make('input');
  nameInput.type = 'text';
  nameInput.maxLength = 80;
  nameInput.placeholder = 'เช่น Telmenty EA Server #1';
  nameLabel.appendChild(nameInput);
  box.appendChild(nameLabel);

  const toggle = make('button', 'hub-toggle');
  toggle.type = 'button';
  box.appendChild(toggle);

  const status = make('div', 'hub-status');
  box.appendChild(status);

  const inspectBox = make('div', 'hub-status');
  box.appendChild(inspectBox);

  box.appendChild(make('div', 'hub-sub', 'EA ที่กำลังรันอยู่ในเครื่องนี้ / Active EA sessions on this server'));
  const list = make('div', 'hub-list');
  box.appendChild(list);

  let state = null;

  function say(text) {
    notice.textContent = text || '';
    notice.classList.toggle('hidden', !text);
  }

  function render() {
    if (!state) return;
    btn.classList.toggle('hidden', !state.isAdmin && !state.enabled);
    btn.classList.toggle('hub-on', state.enabled);
    // อัปเดต Hover Tooltip บอกสถานะเปิด/ปิด EA For You Server ชัดเจน (21 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-20]
    btn.dataset.tip = state.enabled
      ? '🟢 EA For You Server: เปิดใช้งานอยู่ (Online) — คลิกเพื่อดูสถานะหรือปิด Server'
      : '⚪ EA For You Server: ปิดอยู่ — คลิกเพื่อเปิด Server รับไฟล์ EA (.ex5) จากเว็บ';
    btn.setAttribute('aria-pressed', state.enabled ? 'true' : 'false');
    toggle.textContent = state.enabled ? '⏹ ปิดโหมด EA Server / Turn off' : '▶ เปิดโหมด EA Server / Turn on';
    toggle.classList.toggle('hub-toggle-on', state.enabled);
    nameInput.disabled = state.enabled;
    if (document.activeElement !== nameInput) nameInput.value = state.serverName || '';

    const brokerCount = Array.isArray(state.brokers) ? state.brokers.length : 0;
    if (!state.enabled) {
      status.textContent = `⚪ ปิดอยู่ / Off (MT5 พร้อมใช้งาน ${brokerCount} โบรกเกอร์)`;
    } else if (!state.lastSync?.at) {
      status.textContent = '🟡 กำลังเชื่อมต่อเว็บ... / Connecting...';
    } else if (!state.lastSync?.ok) {
      status.textContent = `🔴 ติดต่อเว็บไม่ได้ / Web unreachable: ${state.lastSync.error}`;
    } else {
      status.textContent = `🟢 เปิดรับ EA อยู่ (MT5 พร้อม ${brokerCount} โบรกเกอร์) / Online & ready for .ex5`;
    }

    inspectBox.textContent = state.inspecting
      ? '⏳ กำลังดาวน์โหลดไฟล์ EA (.ex5) และเปิดอ่านค่า Input ส่งกลับไปที่เว็บ...'
      : (state.enabled ? '✅ พร้อมดาวน์โหลด EA (.ex5) และอ่าน Input อัตโนมัติ' : '');
    inspectBox.classList.toggle('hidden', !inspectBox.textContent);

    list.replaceChildren();
    const sessions = Array.isArray(state.sessions) ? state.sessions : [];
    if (!sessions.length) {
      list.appendChild(make('div', 'hub-empty', 'ยังไม่มี EA ที่กำลังรัน / No active EA sessions'));
    } else {
      for (const s of sessions) {
        const row = make('div', 'hub-row');
        const dot = s.status === 'RUNNING' ? '🟢' : s.status === 'FAILED' ? '🔴' : '🟡';
        row.appendChild(make('span', '', dot));
        row.appendChild(make('span', 'hub-row-main', `${s.id.slice(0, 12)} • ${s.status}${s.error ? ` — ${s.error}` : ''}`));
        list.appendChild(row);
      }
    }
  }

  async function refresh() {
    state = await api.eaTraderGetState().catch(() => state);
    render();
  }

  btn.addEventListener('click', () => {
    say('');
    overlay.classList.remove('hidden');
    refresh();
  });
  closeBtn.addEventListener('click', () => overlay.classList.add('hidden'));
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.classList.add('hidden'); });

  toggle.addEventListener('click', async () => {
    if (!state) return;
    toggle.disabled = true;
    say('');
    const res = await api.eaTraderSetEnabled({
      enabled: !state.enabled,
      serverName: nameInput.value.trim(),
    }).catch((err) => ({ ok: false, error: err?.message || 'เกิดข้อผิดพลาด' }));
    toggle.disabled = false;
    if (res?.state) state = res.state;
    if (!res?.ok) say(res?.error || 'เปลี่ยนสถานะ EA Server ไม่สำเร็จ');
    render();
  });

  api.onEaTraderChanged?.(() => { refresh(); });
  refresh();
})();
