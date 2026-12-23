/**
 * ============================================================================
 * ตัววาดกราฟแท่งเทียน Local HTML5 Canvas (src/services/tradingChart.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   วาดกราฟแท่งเทียน (OHLCV) สำหรับ XAU/USD และ USD/JPY พร้อมเส้น EMA20
 *   และเส้น Entry / Stop-Loss / Take-Profit แบบ Local 100% (ห้ามใช้ CDN ตาม RULE-9)
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-30 | Thanaphon Phetsuwan | สร้าง Local Canvas Candlestick Renderer (v2.34.0)
 */

function computeEmaLine(closes, period = 20) {
  if (!Array.isArray(closes) || closes.length === 0) return [];
  const k = 2 / (period + 1);
  const out = [closes[0]];
  for (let i = 1; i < closes.length; i++) {
    out.push(closes[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

/**
 * วาดกราฟแท่งเทียนลงบน <canvas> ที่กำหนด
 * @param {HTMLCanvasElement} canvas
 * @param {{ candles: Array, price?: number, stopLoss?: number, takeProfit?: number, decimals?: number, title?: string }} opts
 */
export function renderCandlestickChart(canvas, opts = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const width = canvas.width || 680;
  const height = canvas.height || 230;
  ctx.clearRect(0, 0, width, height);

  ctx.fillStyle = '#0b1220';
  ctx.fillRect(0, 0, width, height);

  // กรองแท่งเทียนราคา <= 0 หรือ outlier หลุดกรอบออก ก่อนคำนวณสเกลแกน Y (1 ธ.ค. ผู้ใช้แจ้ง)
  const rawCandles = Array.isArray(opts.candles) ? opts.candles : [];
  const positiveCandles = rawCandles.filter(
    (c) => c && Number.isFinite(c.open) && Number.isFinite(c.high) && Number.isFinite(c.low) && Number.isFinite(c.close)
      && c.open > 0 && c.high > 0 && c.low > 0 && c.close > 0 && c.high >= c.low
  );
  // แสดง 60 แท่งล่าสุด (เดิม 32) เพื่อให้เห็นแนวรับ-ต้านที่เกิดก่อนหน้าด้วย (18 ธ.ค. 2026 ผู้ใช้สั่ง)
  const recentPositive = positiveCandles.slice(-60);
  const sortedCloses = recentPositive.slice(-32).map((c) => c.close).sort((a, b) => a - b);
  const medianClose = sortedCloses.length ? sortedCloses[Math.floor(sortedCloses.length / 2)] : 0;
  const candles = medianClose > 0
    ? recentPositive.filter((c) => c.low >= medianClose * 0.5 && c.high <= medianClose * 1.5)
    : recentPositive;
  if (candles.length < 2) {
    ctx.fillStyle = '#94a3b8';
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('กำลังรอข้อมูลแท่งเทียนตลาด...', width / 2, height / 2);
    return;
  }

  const padLeft = 14;
  const padRight = 68;
  const padTop = 22;
  const padBottom = 18;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of candles) {
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
  }
  if (Number.isFinite(opts.stopLoss) && opts.stopLoss > 0) {
    minP = Math.min(minP, opts.stopLoss);
    maxP = Math.max(maxP, opts.stopLoss);
  }
  if (Number.isFinite(opts.takeProfit) && opts.takeProfit > 0) {
    minP = Math.min(minP, opts.takeProfit);
    maxP = Math.max(maxP, opts.takeProfit);
  }
  // เส้นวิเคราะห์ที่อยู่ไม่ไกลจากช่วงแท่งเทียน (ไม่เกิน 60% ของช่วง) ให้รวมในสเกล ไม่งั้นบีบแท่งเทียนแบนจนอ่านไม่ออก
  const baseRange = Math.max(maxP - minP, 0.0001);
  const levelOf = (arr) => (Array.isArray(arr) ? arr.filter((v) => Number.isFinite(v) && v > 0) : []);
  const extraLevels = [
    ...levelOf(opts.supports), ...levelOf(opts.resistances),
    ...(opts.trigger && Number(opts.trigger.price) > 0 ? [Number(opts.trigger.price)] : []),
    ...(Array.isArray(opts.positions) ? opts.positions.flatMap((p) => [p.entry, p.sl, p.tp]) : [])
  ].filter((v) => Number.isFinite(v) && v > 0);
  for (const v of extraLevels) {
    if (v >= minP - baseRange * 0.6 && v <= maxP + baseRange * 0.6) {
      minP = Math.min(minP, v);
      maxP = Math.max(maxP, v);
    }
  }
  const range = Math.max(maxP - minP, 0.0001);
  minP -= range * 0.03;
  maxP += range * 0.03;
  const fullRange = maxP - minP;
  const yOf = (p) => padTop + ((maxP - p) / fullRange) * plotH;

  // วาดแถบโซนแนวรับ (สีเขียว) และโซนแนวต้าน (สีแดง) สำหรับ Scalping (1 ธ.ค. ผู้ใช้สั่ง)
  const drawZoneBand = (zone, fillColor, strokeColor, tag) => {
    if (!zone || !Number.isFinite(zone.low) || !Number.isFinite(zone.high)) return;
    const clampedHigh = Math.min(maxP, zone.high);
    const clampedLow = Math.max(minP, zone.low);
    if (clampedHigh <= clampedLow) return;
    const yTop = yOf(clampedHigh);
    const yBot = yOf(clampedLow);
    ctx.fillStyle = fillColor;
    ctx.fillRect(padLeft, yTop, plotW, Math.max(2, yBot - yTop));
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft, yTop);
    ctx.lineTo(padLeft + plotW, yTop);
    ctx.stroke();
    ctx.fillStyle = strokeColor;
    ctx.font = '9px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(tag, padLeft + plotW - 4, yTop + 10);
  };
  drawZoneBand(opts.resistanceZone, 'rgba(239, 68, 68, 0.13)', 'rgba(248, 113, 113, 0.65)', 'RES ZONE');
  drawZoneBand(opts.supportZone, 'rgba(16, 185, 129, 0.13)', 'rgba(52, 211, 153, 0.65)', 'SUP ZONE');

  // Grid lines & right price labels
  const decimals = Number.isFinite(opts.decimals) ? opts.decimals : 2;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'left';
  for (let i = 0; i <= 4; i++) {
    const val = minP + (fullRange * i) / 4;
    const y = yOf(val);
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(width - padRight, y);
    ctx.stroke();
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(val.toFixed(decimals), width - padRight + 6, y + 3);
  }

  // Candlesticks
  const stepX = plotW / candles.length;
  const bodyW = Math.max(3, Math.min(10, stepX * 0.65));
  candles.forEach((c, idx) => {
    const cx = padLeft + idx * stepX + stepX / 2;
    const isBull = c.close >= c.open;
    const color = isBull ? '#10b981' : '#ef4444';
    ctx.strokeStyle = color;
    ctx.fillStyle = color;

    // Wick
    ctx.beginPath();
    ctx.moveTo(cx, yOf(c.high));
    ctx.lineTo(cx, yOf(c.low));
    ctx.stroke();

    // Body
    const yOpen = yOf(c.open);
    const yClose = yOf(c.close);
    const top = Math.min(yOpen, yClose);
    const h = Math.max(1.5, Math.abs(yClose - yOpen));
    ctx.fillRect(cx - bodyW / 2, top, bodyW, h);
  });

  // EMA20 overlay
  const ema20 = computeEmaLine(candles.map((c) => c.close), 20);
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ema20.forEach((val, idx) => {
    const cx = padLeft + idx * stepX + stepX / 2;
    const cy = yOf(val);
    if (idx === 0) ctx.moveTo(cx, cy);
    else ctx.lineTo(cx, cy);
  });
  ctx.stroke();

  // เส้นเทรนทรงลิ่มที่บอทใช้รอหลุด (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) ลากตามเวลาของแท่ง M1 ที่โชว์อยู่
  if (opts.wedge || opts.trend) {
    const timeOf = (c) => {
      const t = c.openTime ?? c.time;
      const n = typeof t === 'number' ? t : Date.parse(t);
      return n < 1e12 ? n * 1000 : n;
    };
    const drawTrend = (points) => {
      if (!Array.isArray(points) || points.length !== 2) return;
      const [[t1, p1], [t2, p2]] = points;
      ctx.beginPath();
      let started = false;
      candles.forEach((c, idx) => {
        const t = timeOf(c);
        if (!(t >= t1 && t <= t2)) return;
        const x = padLeft + idx * stepX + stepX / 2;
        const y = yOf(p1 + ((p2 - p1) * (t - t1)) / (t2 - t1));
        if (started) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        started = true;
      });
      ctx.stroke();
    };
    ctx.save();
    ctx.beginPath();
    ctx.rect(padLeft, padTop, plotW, plotH);
    ctx.clip();
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 2;
    drawTrend(opts.wedge?.upper);
    drawTrend(opts.wedge?.lower);
    // เส้นยอดต่อยอด/ก้นต่อก้น สีเหลืองอำพัน (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.5;
    drawTrend(opts.trend?.upperPoints);
    drawTrend(opts.trend?.lowerPoints);
    ctx.restore();
  }

  // Horizontal SL / TP / Current Price lines
  const drawLevel = (val, color, label) => {
    if (!Number.isFinite(val) || val <= 0) return;
    const y = yOf(val);
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(width - padRight, y);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = color;
    ctx.font = '10px sans-serif';
    ctx.fillText(`${label} ${val.toFixed(decimals)}`, padLeft + 4, y - 3);
  };

  // เส้นแนวรับ/แนวต้านที่บอทใช้วิเคราะห์ + จุดรอยิงไม้ + ไม้ที่เปิดอยู่ (18 ธ.ค. 2026 ผู้ใช้สั่ง: ให้เห็นว่ารอออก Order ตรงไหน)
  const drawSolid = (val, color, label, dash = []) => {
    if (!Number.isFinite(val) || val <= 0 || val < minP || val > maxP) return;
    const y = yOf(val);
    ctx.save();
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(width - padRight, y);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = color;
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${label} ${val.toFixed(decimals)}`, width - padRight - 4, y - 3);
    ctx.textAlign = 'left';
  };
  for (const v of levelOf(opts.supports)) drawSolid(v, '#22c55e', '▲ SUP', [2, 2]);
  for (const v of levelOf(opts.resistances)) drawSolid(v, '#f97316', '▼ RES', [2, 2]);
  const trg = opts.trigger;
  if (trg && Number(trg.price) > 0) {
    drawSolid(Number(trg.price), '#facc15', trg.side === 'SELL' ? '⏳ รอเด้งขึ้นถึง SELL' : '⏳ รอเด้งลงถึง BUY');
    if (Number(trg.invalidate) > 0) drawSolid(Number(trg.invalidate), '#94a3b8', '✕ ยกเลิก', [1, 3]);
  }
  const plan = opts.plan;
  if (plan && Number(plan.entry) > 0) {
    drawSolid(Number(plan.sl), '#f87171', `แผน SL`, [6, 3]);
    drawSolid(Number(plan.tp), '#34d399', `แผน TP`, [6, 3]);
  }
  for (const p of (Array.isArray(opts.positions) ? opts.positions : [])) {
    const col = p.side === 'BUY' ? '#38bdf8' : '#e879f9';
    drawSolid(Number(p.entry), col, `${p.side === 'BUY' ? '🟢' : '🔴'} ${p.side} เข้า`);
    drawSolid(Number(p.sl), '#f87171', 'SL ไม้จริง', [6, 3]);
    drawSolid(Number(p.tp), '#34d399', 'TP ไม้จริง', [6, 3]);
  }

  drawLevel(opts.takeProfit, '#34d399', 'TP');
  drawLevel(opts.stopLoss, '#f87171', 'SL');
  drawLevel(opts.price, '#38bdf8', 'NOW');

  // Header Title
  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 11px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(`${opts.title || 'Market'} (15m • EMA20)`, padLeft, 14);
}

/**
 * วาดกราฟ Replay Backtest แบบ MT5 Strategy Tester (14 ธ.ค. 2026 ผู้ใช้สั่ง)
 * - แสดงแท่งเทียนถึง cursorIdx พร้อมลูกศรเปิด Order (▲ BUY / ▼ SELL), จุดปิด (✕), เส้นเชื่อมกำไร/ขาดทุน และเส้น SL
 */
export function renderBacktestReplayChart(canvas, opts = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const width = canvas.width || 720;
  const height = canvas.height || 260;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#0b1220';
  ctx.fillRect(0, 0, width, height);

  const allCandles = Array.isArray(opts.candles) ? opts.candles : [];
  if (allCandles.length < 3) {
    ctx.fillStyle = '#94a3b8';
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('ไม่มีข้อมูลแท่งเทียนสำหรับ Replay คู่นี้', width / 2, height / 2);
    return;
  }

  const maxIdx = Math.max(2, Math.min(allCandles.length - 1, Number(opts.cursorIdx ?? allCandles.length - 1)));
  // รองรับยืด-หดกราฟ (Zoom In/Out 15..240 แท่ง) เพื่อให้ดูจังหวะกราฟวิ่งและจุดเข้า-ออกได้ชัดเจน (15 ธ.ค. 2026 ผู้ใช้สั่ง)
  const windowSize = Math.max(15, Math.min(240, Math.round(Number(opts.windowSize || 54))));
  const winStart = Math.max(0, maxIdx - windowSize + 1);
  const candles = allCandles.slice(winStart, maxIdx + 1);
  const decimals = Number.isFinite(opts.decimals) ? opts.decimals : 2;

  const padLeft = 14;
  const padRight = 72;
  const padTop = 26;
  const padBottom = 22;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of candles) {
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
  }
  const trades = Array.isArray(opts.trades) ? opts.trades : [];
  const visibleTrades = trades.filter((t) => {
    const o = Number(t.openBarIdx);
    const cl = Number(t.closeBarIdx);
    return (o >= winStart && o <= maxIdx) || (cl >= winStart && cl <= maxIdx) || (o <= maxIdx && cl >= winStart);
  });
  for (const t of visibleTrades) {
    if (Number(t.entryPrice) > 0) { minP = Math.min(minP, t.entryPrice); maxP = Math.max(maxP, t.entryPrice); }
    if (Number(t.exitPrice) > 0) { minP = Math.min(minP, t.exitPrice); maxP = Math.max(maxP, t.exitPrice); }
  }
  const range = Math.max(maxP - minP, 0.0001);
  minP -= range * 0.06;
  maxP += range * 0.06;
  const fullRange = maxP - minP;
  const yOf = (p) => padTop + ((maxP - p) / fullRange) * plotH;
  const stepX = plotW / Math.max(1, candles.length);
  const xOfBar = (globalIdx) => padLeft + (globalIdx - winStart) * stepX + stepX / 2;

  // Grid & Price axis
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'left';
  for (let i = 0; i <= 4; i += 1) {
    const p = minP + (fullRange * i) / 4;
    const y = yOf(p);
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(width - padRight, y);
    ctx.stroke();
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(p.toFixed(decimals), width - padRight + 6, y + 3);
  }

  // Candlesticks
  const bodyW = Math.max(3, Math.min(10, stepX * 0.62));
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    const x = padLeft + i * stepX + stepX / 2;
    const isBull = c.close >= c.open;
    const color = isBull ? '#22c55e' : '#ef4444';
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x, yOf(c.high));
    ctx.lineTo(x, yOf(c.low));
    ctx.stroke();
    const yOpen = yOf(c.open);
    const yClose = yOf(c.close);
    ctx.fillRect(x - bodyW / 2, Math.min(yOpen, yClose), bodyW, Math.max(1.5, Math.abs(yClose - yOpen)));
  }

  // วาดเส้นเชื่อมจุดเปิด-ปิด Order, ลูกศรเข้า, และจุดออก (เหมือน MT5 Strategy Tester)
  for (const t of visibleTrades) {
    const oIdx = Number(t.openBarIdx);
    const cIdx = Number(t.closeBarIdx);
    const isSelected = opts.selectedTrade && opts.selectedTrade === t;
    const isBuy = t.side === 'BUY';
    const isWin = Number(t.pnlUsd || 0) >= 0;
    const lineCol = isWin ? '#34d399' : '#f87171';

    // 1) เส้นเชื่อมจุดเปิด -> ปิด
    if (oIdx <= maxIdx && cIdx <= maxIdx && oIdx >= 0 && cIdx >= 0) {
      const x1 = xOfBar(Math.max(winStart, oIdx));
      const y1 = yOf(t.entryPrice);
      const x2 = xOfBar(Math.min(maxIdx, cIdx));
      const y2 = yOf(t.exitPrice);
      ctx.save();
      ctx.setLineDash(isSelected ? [] : [4, 3]);
      ctx.strokeStyle = isSelected ? '#fbbf24' : lineCol;
      ctx.lineWidth = isSelected ? 2.2 : 1.4;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();
    }

    // 2) จุดเปิด Order (▲ BUY สีฟ้า / ▼ SELL สีชมพูแดง) พร้อมป้ายขนาดชัดเจน (15 ธ.ค. 2026 max-nakorn)
    if (oIdx >= winStart && oIdx <= maxIdx) {
      const xo = xOfBar(oIdx);
      const yo = yOf(t.entryPrice);
      ctx.fillStyle = isBuy ? '#38bdf8' : '#fb7185';
      ctx.beginPath();
      if (isBuy) {
        ctx.moveTo(xo, yo - 8);
        ctx.lineTo(xo - 6, yo + 5);
        ctx.lineTo(xo + 6, yo + 5);
      } else {
        ctx.moveTo(xo, yo + 8);
        ctx.lineTo(xo - 6, yo - 5);
        ctx.lineTo(xo + 6, yo - 5);
      }
      ctx.closePath();
      ctx.fill();
      ctx.font = 'bold 9px sans-serif';
      ctx.fillText(isBuy ? 'BUY' : 'SELL', xo - 10, isBuy ? yo + 15 : yo - 8);
    }

    // 3) จุดปิด Order (✕) + ป้าย PnL กำไร (เขียว) / ขาดทุน (แดง) แบบมีพื้นหลังอ่านง่าย
    if (cIdx >= winStart && cIdx <= maxIdx) {
      const xc = xOfBar(cIdx);
      const yc = yOf(t.exitPrice);
      ctx.strokeStyle = lineCol;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(xc - 4.5, yc - 4.5);
      ctx.lineTo(xc + 4.5, yc + 4.5);
      ctx.moveTo(xc + 4.5, yc - 4.5);
      ctx.lineTo(xc - 4.5, yc + 4.5);
      ctx.stroke();
      const pnlLabel = `${Number(t.pnlUsd) >= 0 ? '+' : ''}$${Number(t.pnlUsd || 0).toFixed(2)}`;
      ctx.font = 'bold 9.5px sans-serif';
      const tw = ctx.measureText(pnlLabel).width;
      const bx = Math.min(width - padRight - tw - 8, xc + 6);
      const by = Math.max(padTop + 2, yc - 14);
      ctx.fillStyle = isWin ? 'rgba(6, 78, 59, 0.88)' : 'rgba(127, 29, 29, 0.88)';
      ctx.fillRect(bx - 3, by, tw + 6, 13);
      ctx.fillStyle = isWin ? '#6ee7b7' : '#fca5a5';
      ctx.fillText(pnlLabel, bx, by + 10);
    }

    // 4) เส้น Entry + เส้น SL ของไม้ที่กำลังเปิดอยู่ ณ cursorIdx (เห็นกราฟวิ่งชน SL แบบเรียลไทม์)
    if (oIdx <= maxIdx && cIdx > maxIdx) {
      if (Number(t.entryPrice) > 0) {
        const yEn = yOf(t.entryPrice);
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = isBuy ? '#38bdf8' : '#fb7185';
        ctx.beginPath();
        ctx.moveTo(padLeft, yEn);
        ctx.lineTo(width - padRight, yEn);
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = isBuy ? '#38bdf8' : '#fb7185';
        ctx.font = 'bold 9.5px sans-serif';
        ctx.fillText(`${t.side} @ ${Number(t.entryPrice).toFixed(decimals)}`, padLeft + 4, yEn - 3);
      }
      if (Number(t.stopLoss) > 0) {
        const ySl = yOf(t.stopLoss);
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = '#fbbf24';
        ctx.beginPath();
        ctx.moveTo(padLeft, ySl);
        ctx.lineTo(width - padRight, ySl);
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = '#fbbf24';
        ctx.font = '10px sans-serif';
        ctx.fillText(`SL ${Number(t.stopLoss).toFixed(decimals)}`, padLeft + 4, ySl - 3);
      }
    }
  }

  const curBar = candles[candles.length - 1];
  const curTime = String(curBar?.openTime || '').replace('T', ' ').slice(0, 16);
  const leftText = `${opts.marketId || ''} • Bar ${maxIdx + 1}/${allCandles.length} • ${curTime} • Close ${Number(curBar.close).toFixed(decimals)} • Zoom ${windowSize}b`;
  const fullRightText = `${opts.tickSourceLabel ? `${opts.tickSourceLabel} • ` : ''}▲ BUY ▼ SELL ✕ Exit`;
  const compactRightText = '▲ BUY ▼ SELL ✕ Exit';

  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 11px sans-serif';
  ctx.textAlign = 'left';
  const leftW = ctx.measureText(leftText).width;
  ctx.fillText(leftText, padLeft, 15);

  // ป้องกันข้อความหัวกราฟฝั่งซ้ายและขวาซ้อนทับกันเมื่อความกว้าง Canvas แคบ (15 ธ.ค. 2026 ผู้ใช้สั่ง)
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#94a3b8';
  const availW = Math.max(120, width - padLeft - padRight);
  const fullRightW = ctx.measureText(fullRightText).width;
  if (leftW + fullRightW + 16 <= availW) {
    ctx.fillText(fullRightText, width - padRight, 15);
  } else {
    const compactRightW = ctx.measureText(compactRightText).width;
    if (leftW + compactRightW + 16 <= availW) {
      ctx.fillText(compactRightText, width - padRight, 15);
    } else {
      ctx.fillText(compactRightText, width - padRight, 28);
    }
  }
  ctx.textAlign = 'left';
}
