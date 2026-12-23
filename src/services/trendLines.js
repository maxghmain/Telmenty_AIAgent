// ตีเส้นยอดต่อยอด/ก้นต่อก้นบนกราฟ (แท่งกรอบเวลาใดก็ได้) สูตรเดียวกับบอท electron/breakoutTrail.cjs แก้ที่ใดต้องแก้ให้ครบ
// (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
const WINDOW = 48, SWING = 2, REPLAY = 60, TOL = 0.2, ATR_BARS = 14;

/** candles = [{openTime|time, high, low, close}] ที่ปิดแล้ว คืนเส้นเป็นจุด [เวลา ms, ราคา] และสถานะกฎ หรือ null */
export function trendLines(candles) {
  if (!Array.isArray(candles) || candles.length < 2 * SWING + 4) return null;
  const ms = (c) => {
    const t = c.openTime ?? c.time;
    const n = typeof t === 'number' ? t : Date.parse(t);
    return n < 1e12 ? n * 1000 : n;
  };
  const rows = candles.slice(-(WINDOW + REPLAY)).map((c) => [ms(c), Number(c.high), Number(c.low), Number(c.close)]);
  const step = rows[rows.length - 1][0] - rows[rows.length - 2][0] || 60_000;
  let sellOnly = false;
  let waitLower = false;
  let lines = null;
  for (let j = Math.max(2 * SWING + 3, rows.length - REPLAY); j < rows.length; j += 1) {
    const win = rows.slice(Math.max(0, j - WINDOW + 1), j + 1);
    const pivots = (col, best) => {
      const out = [];
      for (let i = SWING; i < win.length - SWING; i += 1) {
        if (win[i][col] === best(...win.slice(i - SWING, i + SWING + 1).map((r) => r[col]))) out.push([i, win[i][col]]);
      }
      return out.slice(-2);
    };
    const hi = pivots(1, Math.max);
    const lo = pivots(2, Math.min);
    if (hi.length < 2 || lo.length < 2) continue;
    const tail = win.slice(-ATR_BARS);
    const atr = tail.reduce((s, r) => s + (r[1] - r[2]), 0) / tail.length;
    const at = (p) => p[1][1] + ((p[1][1] - p[0][1]) / (p[1][0] - p[0][0])) * (win.length - p[1][0]);
    const upper = at(hi);
    const lower = at(lo);
    const falling = hi[1][1] < hi[0][1];
    const rising = hi[1][1] > hi[0][1] && lo[1][1] > lo[0][1];
    const tol = TOL * atr;
    const [, high, low, close] = rows[j];
    if (falling && high >= upper - tol && close <= upper + tol) sellOnly = true;
    if (!falling || close > upper + tol) sellOnly = false;
    if (rising && high >= upper - tol) waitLower = true;
    if (!rising || low <= lower + tol) waitLower = false;
    const endTime = win[win.length - 1][0] + step;
    lines = {
      upper,
      lower,
      upperPoints: [[win[hi[0][0]][0], hi[0][1]], [endTime, upper]],
      lowerPoints: [[win[lo[0][0]][0], lo[0][1]], [endTime, lower]]
    };
  }
  return lines ? { ...lines, sellOnly, waitLower } : null;
}
