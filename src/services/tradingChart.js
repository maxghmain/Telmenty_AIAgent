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
  const recentPositive = positiveCandles.slice(-32);
  const sortedCloses = recentPositive.map((c) => c.close).sort((a, b) => a - b);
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

  drawLevel(opts.takeProfit, '#34d399', 'TP');
  drawLevel(opts.stopLoss, '#f87171', 'SL');
  drawLevel(opts.price, '#38bdf8', 'NOW');

  // Header Title
  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 11px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(`${opts.title || 'Market'} (15m • EMA20)`, padLeft, 14);
}
