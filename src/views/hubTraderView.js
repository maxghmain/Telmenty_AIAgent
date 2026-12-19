/**
 * View: โหมด Hub Trader สำหรับ Admin — ปุ่ม + หน้าต่างจัดการ Server และ User ที่เข้ามาเทรดผ่านเว็บ (v2.243.0)
 * Logic ทั้งหมดอยู่ใน Main Process (electron/hubTrader.cjs) ไฟล์นี้แสดงผลและส่งคำสั่งผ่าน promptStudioAPI เท่านั้น [RULE-4]
 * 17 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง [RULE-14, RULE-17, RULE-20]
 */
(function initHubTraderView() {
  const api = window.promptStudioAPI;
  const anchor = document.getElementById('btn-trading-close');
  if (!api?.hubTraderGetState || !anchor) return;

  const make = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  const btn = make('button', 'icon-btn btn-trading-lg hidden', '🖥️');
  btn.type = 'button';
  btn.id = 'btn-trading-hub';
  btn.dataset.tip = 'Hub Trader: ให้ User เทรดผ่านเว็บโดยใช้เครื่องนี้ (Web trading server)';
  anchor.parentNode.insertBefore(btn, anchor);

  const overlay = make('div', 'hub-overlay hidden');
  const box = make('div', 'hub-box');
  overlay.appendChild(box);
  document.body.appendChild(overlay);

  const head = make('div', 'hub-head');
  head.appendChild(make('strong', '', '🖥️ Hub Trader'));
  const closeBtn = make('button', 'icon-btn btn-xs', '✕');
  closeBtn.type = 'button';
  closeBtn.title = 'ปิดหน้าต่างนี้ / Close';
  head.appendChild(closeBtn);
  box.appendChild(head);

  const notice = make('div', 'hub-notice hidden');
  box.appendChild(notice);

  const nameLabel = make('label', 'hub-field');
  nameLabel.appendChild(make('span', '', 'ชื่อ Server ที่ User เห็นบนเว็บ / Server name'));
  const nameInput = make('input');
  nameInput.type = 'text';
  nameInput.maxLength = 80;
  nameLabel.appendChild(nameInput);
  box.appendChild(nameLabel);

  const toggle = make('button', 'hub-toggle');
  toggle.type = 'button';
  box.appendChild(toggle);

  const maxLabel = make('label', 'hub-field');
  maxLabel.appendChild(make('span', '', '👥 รับได้กี่คน (0 = คิดจาก RAM/CPU ให้เอง) / Max users (0 = auto)'));
  const maxInput = make('input');
  maxInput.type = 'number';
  maxInput.min = '0';
  maxInput.max = '1000';
  maxLabel.appendChild(maxInput);
  box.appendChild(maxLabel);

  const status = make('div', 'hub-status');
  box.appendChild(status);
  box.appendChild(make('div', 'hub-sub', 'MT5 ของโบรกเกอร์ในเครื่องนี้ (ลงครั้งเดียว) / Broker MT5 on this server'));
  const brokerList = make('div', 'hub-list');
  box.appendChild(brokerList);
  box.appendChild(make('div', 'hub-sub', 'User ในเครื่องนี้ / Users on this server'));
  const list = make('div', 'hub-list');
  box.appendChild(list);

  let state = null;
  let armedRemove = '';
  let brokers = [];
  let installing = '';

  function renderBrokers() {
    brokerList.replaceChildren();
    for (const b of brokers) {
      const row = make('div', 'hub-row');
      row.appendChild(make('span', '', b.installed ? '✅' : '⚪'));
      row.appendChild(make('span', 'hub-row-main', b.label));
      if (!b.installed) {
        const btnInstall = make('button', 'icon-btn btn-xs', installing === b.id ? '⏳' : '⬇');
        btnInstall.type = 'button';
        btnInstall.disabled = Boolean(installing);
        btnInstall.title = 'ดาวน์โหลดและติดตั้ง MT5 ของโบรกเกอร์นี้ / Download and install';
        btnInstall.addEventListener('click', async () => {
          installing = b.id;
          renderBrokers();
          say(`กำลังติดตั้ง ${b.label} ... ถ้ามีหน้าต่างติดตั้งขึ้นมา ให้กด Install 1 ครั้ง`);
          const res = await api.hubTraderInstallBroker(b.id).catch((err) => ({ ok: false, error: err?.message }));
          installing = '';
          say(res?.ok ? '' : (res?.error || 'ติดตั้งไม่สำเร็จ'));
          refreshBrokers();
        });
        row.appendChild(btnInstall);
      }
      brokerList.appendChild(row);
    }
  }

  async function refreshBrokers() {
    brokers = await api.hubTraderListBrokers().catch(() => brokers);
    renderBrokers();
  }

  function say(text) {
    notice.textContent = text || '';
    notice.classList.toggle('hidden', !text);
  }

  function render() {
    if (!state) return;
    btn.classList.toggle('hidden', !state.isAdmin && !state.enabled);
    btn.classList.toggle('hub-on', state.enabled);
    toggle.textContent = state.enabled ? '⏹ ปิดโหมด Hub / Turn off' : '▶ เปิดโหมด Hub / Turn on';
    toggle.classList.toggle('hub-toggle-on', state.enabled);
    nameInput.disabled = state.enabled;
    if (document.activeElement !== nameInput) nameInput.value = state.serverName || '';
    if (document.activeElement !== maxInput) maxInput.value = String(state.maxUsers || 0);
    if (!state.enabled) status.textContent = '⚪ ปิดอยู่ / Off';
    else if (!state.lastSync.at) status.textContent = '🟡 กำลังเชื่อมต่อเว็บ... / Connecting...';
    else if (!state.lastSync.ok) status.textContent = `🔴 ติดต่อเว็บไม่ได้ / Web unreachable: ${state.lastSync.error}`;
    else if (state.lastSync.capacityLeft > 0) status.textContent = `🟢 เปิดรับอยู่ • รับเพิ่มได้ ${state.lastSync.capacityLeft} คน (คิดจาก RAM/CPU) / Open, ${state.lastSync.capacityLeft} slots`;
    else status.textContent = ({
      RAM: '🔴 Server เต็ม: RAM ไม่พอรับเพิ่ม / Full: low memory',
      CPU: '🔴 Server เต็ม: CPU ทำงานหนัก / Full: CPU busy',
      LIMIT: '🔴 Server เต็ม: ครบจำนวนคนที่ตั้งไว้ / Full: user limit reached'
    })[state.lastSync.fullReason] || '🔴 Server เต็ม / Server full';

    list.replaceChildren();
    if (!state.sessions.length) list.appendChild(make('div', 'hub-empty', 'ยังไม่มี User / No users yet'));
    for (const s of state.sessions) {
      const row = make('div', 'hub-row');
      row.appendChild(make('span', '', s.ready ? (s.botRunning ? '🟢' : '⏸') : '🟡'));
      row.appendChild(make('span', 'hub-row-main', `${s.username} • ${s.broker} • #${s.login}`));
      row.appendChild(make('span', '', `📊 ${s.positions}`));
      const rm = make('button', 'icon-btn btn-xs', armedRemove === s.id ? 'ยืนยัน?' : '🗑');
      rm.type = 'button';
      rm.title = 'ถอด User ออกจากเครื่องนี้ (ไม่ปิดไม้ SL/TP ยังอยู่กับโบรกเกอร์) / Remove user';
      rm.addEventListener('click', async () => {
        if (armedRemove !== s.id) {
          armedRemove = s.id;
          say(s.positions > 0
            ? `${s.username} ยังมีไม้เปิดอยู่ ${s.positions} ไม้ การถอดจะไม่ปิดไม้ และจะไม่มีบอทดูแลต่อ — กดอีกครั้งเพื่อยืนยัน`
            : `กดอีกครั้งเพื่อถอด ${s.username} ออกจากเครื่องนี้`);
          render();
          return;
        }
        armedRemove = '';
        const res = await api.hubTraderRemoveSession(s.id).catch((err) => ({ ok: false, error: err?.message }));
        say(res?.ok ? '' : (res?.error || 'ถอดไม่สำเร็จ'));
        if (res?.state) state = res.state;
        render();
      });
      row.appendChild(rm);
      list.appendChild(row);
    }
  }

  async function refresh() {
    state = await api.hubTraderGetState().catch(() => state);
    render();
  }

  btn.addEventListener('click', () => {
    say('');
    armedRemove = '';
    overlay.classList.remove('hidden');
    refresh();
    refreshBrokers();
  });
  maxInput.addEventListener('change', async () => {
    const res = await api.hubTraderSetMaxUsers(Number(maxInput.value)).catch((err) => ({ ok: false, error: err?.message }));
    if (res?.state) state = res.state;
    say(res?.ok ? '' : (res?.error || 'บันทึกไม่สำเร็จ'));
    maxInput.blur();
    render();
  });
  closeBtn.addEventListener('click', () => overlay.classList.add('hidden'));
  toggle.addEventListener('click', async () => {
    toggle.disabled = true;
    say('');
    const enabling = !state?.enabled;
    const res = await api.hubTraderSetEnabled({ enabled: enabling, serverName: nameInput.value }).catch((err) => ({ ok: false, error: err?.message }));
    if (res?.state) state = res.state;
    say(res?.ok ? (res.warning || '') : (res?.error || 'ทำรายการไม่สำเร็จ'));
    toggle.disabled = false;
    render();
  });

  // Auto your trade: Server รัน EA ของ User อยู่หน้าเดียวกัน แต่เปิดปิดแยกจาก Hub (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-20]
  if (api.eaTraderGetState) {
    box.appendChild(make('div', 'hub-sub', '🧩 Auto your trade — รัน EA ของ User / Run users\' own EAs'));
    const eaToggle = make('button', 'hub-toggle');
    eaToggle.type = 'button';
    const eaStatus = make('div', 'hub-status');
    const eaList = make('div', 'hub-list');
    box.append(eaToggle, eaStatus, eaList);
    let ea = null;
    const renderEa = () => {
      if (!ea) return;
      eaToggle.textContent = ea.enabled ? '⏹ ปิด Server EA / Turn off' : '▶ เปิด Server EA / Turn on';
      eaToggle.classList.toggle('hub-toggle-on', ea.enabled);
      if (!ea.enabled) eaStatus.textContent = '⚪ ปิดอยู่ / Off';
      else if (!ea.lastSync.at) eaStatus.textContent = '🟡 กำลังเชื่อมต่อเว็บ... / Connecting...';
      else if (!ea.lastSync.ok) eaStatus.textContent = `🔴 ติดต่อเว็บไม่ได้ / Web unreachable: ${ea.lastSync.error}`;
      else eaStatus.textContent = ea.inspecting ? '🔎 กำลังอ่าน Input ของ EA / Reading EA inputs' : '🟢 เปิดรับอยู่ / Open';
      eaList.replaceChildren();
      if (!ea.sessions.length) eaList.appendChild(make('div', 'hub-empty', 'ยังไม่มี EA ที่รันอยู่ / No running EA'));
      for (const s of ea.sessions) {
        const row = make('div', 'hub-row');
        row.appendChild(make('span', '', s.status === 'RUNNING' ? '🟢' : s.status === 'FAILED' ? '🔴' : '🟡'));
        row.appendChild(make('span', 'hub-row-main', `${s.id.slice(0, 8)} • ${s.status}${s.error ? ` • ${s.error}` : ''}`));
        eaList.appendChild(row);
      }
    };
    const refreshEa = async () => { ea = await api.eaTraderGetState().catch(() => ea); renderEa(); };
    eaToggle.addEventListener('click', async () => {
      eaToggle.disabled = true;
      say('');
      const res = await api.eaTraderSetEnabled({ enabled: !ea?.enabled, serverName: nameInput.value }).catch((err) => ({ ok: false, error: err?.message }));
      if (res?.state) ea = res.state;
      say(res?.ok ? '' : (res?.error || 'ทำรายการไม่สำเร็จ'));
      eaToggle.disabled = false;
      renderEa();
    });
    btn.addEventListener('click', refreshEa);
    api.onEaTraderChanged?.(refreshEa);
    refreshEa();
  }

  api.onHubTraderChanged?.(refresh);
  api.onHubTraderExitBlocked?.(() => {
    overlay.classList.remove('hidden');
    refresh();
    say('🔒 เปิดโหมด Hub Trader อยู่ ปิดโปรแกรมไม่ได้ เพราะ User บนเว็บยังใช้เครื่องนี้เทรด — ปิดโหมดก่อนแล้วค่อยปิดโปรแกรม (Turn off Hub mode before quitting)');
  });

  refresh();
  setInterval(refresh, 15_000);
})();
