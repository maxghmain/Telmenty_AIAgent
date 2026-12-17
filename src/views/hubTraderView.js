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

  const status = make('div', 'hub-status');
  box.appendChild(status);
  box.appendChild(make('div', 'hub-sub', 'User ในเครื่องนี้ / Users on this server'));
  const list = make('div', 'hub-list');
  box.appendChild(list);

  let state = null;
  let armedRemove = '';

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
    if (!state.enabled) status.textContent = '⚪ ปิดอยู่ / Off';
    else if (!state.lastSync.at) status.textContent = '🟡 กำลังเชื่อมต่อเว็บ... / Connecting...';
    else if (!state.lastSync.ok) status.textContent = `🔴 ติดต่อเว็บไม่ได้ / Web unreachable: ${state.lastSync.error}`;
    else if (state.lastSync.capacityLeft > 0) status.textContent = `🟢 เปิดรับอยู่ • รับเพิ่มได้ ${state.lastSync.capacityLeft} คน (คิดจาก RAM/CPU) / Open, ${state.lastSync.capacityLeft} slots`;
    else status.textContent = '🔴 Server เต็ม (RAM หรือ CPU ไม่พอรับเพิ่ม) / Server full';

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

  api.onHubTraderChanged?.(refresh);
  api.onHubTraderExitBlocked?.(() => {
    overlay.classList.remove('hidden');
    refresh();
    say('🔒 เปิดโหมด Hub Trader อยู่ ปิดโปรแกรมไม่ได้ เพราะ User บนเว็บยังใช้เครื่องนี้เทรด — ปิดโหมดก่อนแล้วค่อยปิดโปรแกรม (Turn off Hub mode before quitting)');
  });

  refresh();
  setInterval(refresh, 15_000);
})();
