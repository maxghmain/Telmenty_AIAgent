/**
 * ============================================================================
 * ViewModel: หมวด "จัดการ Order" ของหน้าเทรด (src/viewmodels/OrderManagerViewModel.js) — v2.172.0
 * ============================================================================
 * บริบทธุรกิจ:
 *   เก็บสถานะหน้าจอ (หมวด, คู่เงินที่เลือก, ตัวอย่าง SL, ผลการปิดไม้) และคุยกับ Main Process ผ่าน
 *   window.promptStudioAPI เท่านั้น — View แค่วาดตาม state ห้ามมี Business Logic [RULE-4, Security 5.1]
 *   การคำนวณ SL จริงอยู่ฝั่ง Main (electron/orderManager.cjs) เพื่อให้ Desktop และเว็บใช้สูตรเดียวกัน
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-12-11 | Thanaphon Phetsuwan (ผู้สั่ง) | สร้างเวอร์ชันแรก
 */

export const OM_CATEGORY_AUTO = 'AUTO';
export const OM_CATEGORY_ORDER = 'ORDER_MANAGER';
export const OM_MODE_RULE = 'PRICE_LINE_RULE';
export const OM_MODE_FIXED = 'FIXED_PRICE';

/** คำอธิบายเหตุผลของ SL ใหม่แต่ละไม้ (2 ภาษา) [RULE-14] */
export const SL_REASON_LABELS = Object.freeze({
  LOSS_TRAIL: 'ไม้ยังขาดทุน → SL ห่างเส้นราคา / Losing: trail from price',
  LOCK_PROFIT: 'ล็อกกำไร → SL ห่างเส้นราคา / Lock profit',
  BREAK_EVEN: 'กันทุน +10 pip / Break-even +10 pips',
  BREAK_EVEN_TOO_CLOSE_FALLBACK: 'ใกล้เกินกันทุน → ห่างเส้นราคา / Too close for BE',
  FIXED_PRICE: 'ราคาที่กำหนดเอง / Fixed price',
  ERROR: 'คำนวณไม่ได้ / Cannot compute'
});

/** แปลงตัวเลขให้แสดงผลปลอดภัย (ค่าเพี้ยน → '-') */
export function fmtNum(v, digits = 2) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '-';
  return n.toFixed(Math.max(0, Math.min(8, digits)));
}

/** แสดงเงินพร้อมเครื่องหมาย +/- */
export function fmtMoney(v, currency = 'USD') {
  const n = Number(v);
  if (!Number.isFinite(n)) return '-';
  const sign = n >= 0 ? '+' : '-';
  return currency === 'USC' ? `${sign}${Math.abs(n).toFixed(2)} USC` : `${sign}$${Math.abs(n).toFixed(2)}`;
}

export class OrderManagerViewModel {
  /** @param {object} api window.promptStudioAPI */
  constructor(api) {
    this.api = api || {};
    this.listeners = new Set();
    this.pollTimer = null;
    this.state = {
      loading: false,
      busy: false,
      category: OM_CATEGORY_AUTO,
      settings: {},
      snapshot: null,
      selectedMarket: 'XAUUSD',
      mode: OM_MODE_RULE,
      fixedSl: '',
      slPreview: null,
      slPreviewAt: 0,
      closePreview: null,
      lastResult: null,
      error: ''
    };
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  setState(patch) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) {
      try { fn(this.state); } catch (err) { console.error('OrderManager render error:', err); }
    }
  }

  /** รายชื่อคู่เงินที่มีไม้เปิดอยู่ + คู่หลักทั้งหมด (ให้เลือกได้แม้ยังไม่มีไม้) */
  get marketOptions() {
    const fromSettings = Object.keys(this.state.settings || {});
    const fromPositions = Object.keys(this.state.snapshot?.byMarket || {});
    return [...new Set([...fromPositions, ...fromSettings])];
  }

  /** ไม้ของคู่เงินที่เลือก (ใช้แสดงตาราง SL เก่า) */
  get selectedPositions() {
    const m = this.state.selectedMarket;
    const list = Array.isArray(this.state.snapshot?.positions) ? this.state.snapshot.positions : [];
    return list.filter((p) => String(p.symbol || '').toUpperCase().startsWith(m));
  }

  async refresh() {
    if (!this.api.getOrderManagerView) return;
    this.setState({ loading: true });
    try {
      const res = await this.api.getOrderManagerView();
      const snap = res?.snapshot || null;
      const patch = {
        loading: false,
        category: res?.category === OM_CATEGORY_ORDER ? OM_CATEGORY_ORDER : OM_CATEGORY_AUTO,
        settings: res?.settings && typeof res.settings === 'object' ? res.settings : {},
        snapshot: snap,
        error: snap && snap.ok === false ? (snap.error || '') : ''
      };
      // เลือกคู่ที่มีไม้อยู่ให้อัตโนมัติ ถ้าคู่ที่เลือกไว้ไม่มีไม้
      const byMarket = snap?.byMarket || {};
      if (!byMarket[this.state.selectedMarket] && Object.keys(byMarket).length > 0) {
        patch.selectedMarket = Object.keys(byMarket)[0];
      }
      this.setState(patch);
    } catch (err) {
      this.setState({ loading: false, error: err?.message || 'โหลดข้อมูลไม่สำเร็จ' });
    }
  }

  /** Poll ทุก 2 วินาทีระหว่างเปิดหน้าจัดการ Order เพื่อให้ P&L / ราคา เป็น Realtime */
  startPolling(intervalMs = 2000) {
    this.stopPolling();
    const tick = async () => {
      if (!this.state.busy) await this.refresh().catch(() => {});
      this.pollTimer = setTimeout(tick, intervalMs);
    };
    tick();
  }

  stopPolling() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  async setCategory(category) {
    this.setState({ busy: true });
    try {
      const res = await this.api.setTradingCategory?.({ category });
      this.setState({ busy: false, category: res?.category || this.state.category, slPreview: null, closePreview: null });
      return res;
    } catch (err) {
      this.setState({ busy: false, error: err?.message || 'สลับหมวดไม่สำเร็จ' });
      return { ok: false, error: err?.message };
    }
  }

  selectMarket(market) {
    this.setState({ selectedMarket: String(market || 'XAUUSD').toUpperCase(), slPreview: null });
  }

  setMode(mode) {
    this.setState({ mode: mode === OM_MODE_FIXED ? OM_MODE_FIXED : OM_MODE_RULE, slPreview: null });
  }

  setFixedSl(v) {
    this.setState({ fixedSl: String(v ?? ''), slPreview: null });
  }

  async saveSettings(market, settings) {
    const res = await this.api.saveOrderManagerSettings?.({ market, settings });
    if (res?.ok) this.setState({ settings: res.settings, slPreview: null });
    return res;
  }

  async previewSl() {
    this.setState({ busy: true, error: '' });
    try {
      const res = await this.api.previewOrderManagerSl?.({
        market: this.state.selectedMarket,
        mode: this.state.mode,
        fixedSl: Number(this.state.fixedSl || 0)
      });
      this.setState({ busy: false, slPreview: res?.ok ? res : null, slPreviewAt: Date.now(), error: res?.ok ? '' : (res?.error || 'ดูตัวอย่างไม่สำเร็จ') });
      return res;
    } catch (err) {
      this.setState({ busy: false, error: err?.message || 'ดูตัวอย่างไม่สำเร็จ' });
      return { ok: false };
    }
  }

  async applySl() {
    const pv = this.state.slPreview;
    if (!pv?.previewId) return { ok: false, error: 'ไม่มีตัวอย่าง' };
    this.setState({ busy: true });
    try {
      const res = await this.api.applyOrderManagerSl?.({ previewId: pv.previewId });
      this.setState({ busy: false, slPreview: null, lastResult: { kind: 'SL', ...res } });
      await this.refresh();
      return res;
    } catch (err) {
      this.setState({ busy: false, error: err?.message || 'เปลี่ยน SL ไม่สำเร็จ' });
      return { ok: false };
    }
  }

  async previewClose(market, includePending = true) {
    this.setState({ busy: true, error: '' });
    try {
      const res = await this.api.previewOrderManagerCloseAll?.({ market, includePending });
      this.setState({ busy: false, closePreview: res?.ok ? res.plan : null, error: res?.ok ? '' : (res?.error || '') });
      return res;
    } catch (err) {
      this.setState({ busy: false, error: err?.message || '' });
      return { ok: false };
    }
  }

  async closeAll(confirmText) {
    const cp = this.state.closePreview;
    if (!cp) return { ok: false, error: 'ไม่มีรายการที่จะปิด' };
    this.setState({ busy: true });
    try {
      const res = await this.api.closeAllOrderManager?.({ market: cp.market, includePending: cp.includePending, confirmText });
      this.setState({ busy: false, closePreview: res?.code === 'CONFIRM_MISMATCH' ? cp : null, lastResult: { kind: 'CLOSE', ...res } });
      await this.refresh();
      return res;
    } catch (err) {
      this.setState({ busy: false, error: err?.message || 'ปิดไม้ไม่สำเร็จ' });
      return { ok: false };
    }
  }
}
