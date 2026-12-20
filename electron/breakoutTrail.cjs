/**
 * กฎ BTC แท่ง 5 นาที: ทะลุไส้แท่งก่อนหน้า กลับฝั่งเมื่อทะลุอีกด้าน ปิดเมื่อกำไรย่อจากยอด 30%
 * (20 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
 * ขาดทุนสะสมไว้ ทยอยกู้คืนด้วยกำไรทีละไม้ เมื่อคืนครบและมีกำไรจึงพักรอราคาถึงแนวรับ (Buy) หรือแนวต้าน (Sell) ก่อนใช้กฎ 5 นาทีต่อ
 * เทรดจริงและ Backtest ใช้ฟังก์ชันชุดนี้ร่วมกัน
 * SL/TP ที่โบรกเกอร์เป็นตัวกันเหนียวตอนโปรแกรมปิดหรือบอทล่ม การปิดปกติโปรแกรมเป็นคนสั่ง
 */
'use strict';

const BREAKOUT_CONFIG = {
  markets: ['BTCUSD'],
  barMs: 300_000,
  atrBars: 14,
  bufferAtr: 0.1, // ต้องพ้นไส้แท่งก่อนหน้าเท่านี้
  startMove: 500, // ราคาวิ่งเข้าทางเท่านี้จึงเริ่มจับยอด (BTC 0.01 lot = 5 USD) (20 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
  retrace: 0.3,
  stopAtr: 1, // SL กันเหนียวอยู่เลยจุดกลับฝั่งออกไปเท่านี้
  targetAtr: 5, // TP กันเหนียวห่างจากราคา
  pushAtr: 2, // ราคาเข้าใกล้ TP เท่านี้ให้เลื่อน TP ออก
  moveAtr: 0.1 // ขยับ SL ทีละอย่างน้อยเท่านี้ ไม่ยิง Modify ถี่
};

/** ระดับเข้าไม้จากแท่ง 5 นาทีที่ปิดแล้ว bars = [{openTime(ms), high, low}] แท่งสุดท้ายคือแท่งที่กำลังก่อตัว */
function breakoutLevels(bars, config = BREAKOUT_CONFIG) {
  if (!Array.isArray(bars) || bars.length < config.atrBars + 2) return null;
  const closed = bars.slice(-config.atrBars - 1, -1);
  const atr = closed.reduce((sum, b) => sum + (Number(b.high) - Number(b.low)), 0) / closed.length;
  if (!(atr > 0)) return null;
  const prev = closed[closed.length - 1];
  return {
    barTime: Number(bars[bars.length - 1].openTime),
    buyAbove: Number(prev.high) + config.bufferAtr * atr,
    sellBelow: Number(prev.low) - config.bufferAtr * atr,
    atr
  };
}

/** จุดกลับฝั่งเลื่อนตามไส้แท่งก่อนหน้า ไม่ถอยกลับ */
function nextReverseLevel(side, current, levels) {
  const candidate = side === 'BUY' ? levels.sellBelow : levels.buyAbove;
  if (!(Number(current) > 0)) return candidate;
  return side === 'BUY' ? Math.max(current, candidate) : Math.min(current, candidate);
}

const isReverseHit = (side, price, level) => (side === 'BUY' ? price <= level : price >= level);

/** ระยะกำไร (ราคา) เคยถึงเกณฑ์แล้วย่อลง 30% จากยอด */
function isPeakExit(peakMove, move, config = BREAKOUT_CONFIG) {
  return peakMove >= config.startMove && move <= (1 - config.retrace) * peakMove;
}

/** รวมผลไม้ที่ปิดเข้ารอบ: net <= 0 คือขาดทุนที่ยังต้องกู้ เมื่อรอบเป็นบวกให้ล้างยอดและพักรอแนว */
function settleCycle(state, pnl) {
  const net = Number((Number(state.net || 0) + Number(pnl || 0)).toFixed(2));
  state.net = net > 0 ? 0 : net;
  state.wait = net > 0;
  return state;
}

/**
 * แนวรับ-แนวต้านสูตรเดียวกับหน้าเทรดบนเว็บ (decisionLevels.ts) จากแท่ง 15 นาทีที่ปิดแล้ว
 * จุดเข้าอยู่ก่อนถึงแนว 0.2 ATR แนวที่ห่างกันไม่เกิน 1.2 ATR ถือว่าแคบเกินไป
 */
function waitLevels(bars) {
  if (!Array.isArray(bars) || bars.length < 40) return null;
  const closed = bars.slice(0, -1);
  const atr = closed.slice(-14).reduce((sum, b) => sum + (b.high - b.low), 0) / 14;
  const price = closed[closed.length - 1].close;
  const window = closed.slice(-89);
  const lows = [];
  const highs = [];
  for (let i = 3; i < window.length - 3; i += 1) {
    const around = window.slice(i - 3, i + 4);
    if (window[i].low === Math.min(...around.map((b) => b.low))) lows.push(window[i].low);
    if (window[i].high === Math.max(...around.map((b) => b.high))) highs.push(window[i].high);
  }
  const support = Math.max(...lows.filter((v) => v < price));
  const resistance = Math.min(...highs.filter((v) => v > price));
  const hasS = Number.isFinite(support);
  const hasR = Number.isFinite(resistance);
  if (!(atr > 0) || (!hasS && !hasR) || (hasS && hasR && resistance - support <= 1.2 * atr)) return null;
  return {
    support: hasS ? support : null,
    resistance: hasR ? resistance : null,
    buyAt: hasS ? support + 0.2 * atr : null,
    sellAt: hasR ? resistance - 0.2 * atr : null
  };
}

/** รวมแท่งเล็กเป็นแท่ง 15 นาที เรียงตามเวลา */
function toM15(candles) {
  const bars = [];
  for (const c of candles || []) {
    const key = Math.floor(new Date(c.openTime).getTime() / 900_000) * 900_000;
    const last = bars[bars.length - 1];
    if (!last || last.openTime !== key) {
      bars.push({ openTime: key, high: Number(c.high), low: Number(c.low), close: Number(c.close) });
    } else {
      last.high = Math.max(last.high, Number(c.high));
      last.low = Math.min(last.low, Number(c.low));
      last.close = Number(c.close);
    }
  }
  return bars;
}

/** ไม้ที่เข้าจากแนว ราคาอาจอยู่เลยจุดกลับฝั่งของแท่ง 5 นาทีแล้ว จึงเริ่มเลื่อนตามเมื่อราคากลับเข้าฝั่งที่ถูกก่อน */
function followReverseLevel(pos, price, levels) {
  if (pos.fromLevel) {
    const inside = pos.side === 'BUY' ? price > levels.sellBelow : price < levels.buyAbove;
    if (!inside) return pos.reverseLevel;
    pos.fromLevel = false;
  }
  return nextReverseLevel(pos.side, pos.reverseLevel, levels);
}

/** จุดกลับฝั่งเริ่มต้นของไม้ที่เข้าจากแนว: ไม่ใกล้ราคากว่า 1 ATR */
function levelEntryReverse(side, price, levels) {
  return side === 'BUY' ? Math.min(levels.sellBelow, price - levels.atr) : Math.max(levels.buyAbove, price + levels.atr);
}

/** SL/TP กันเหนียว: SL เลื่อนเข้าหากำไรเท่านั้น TP เลื่อนหนีราคาเท่านั้น */
function backstopStops({ side, price, reverseLevel, atr, sl = 0, tp = 0, digits = 2 }, config = BREAKOUT_CONFIG) {
  const dir = side === 'BUY' ? 1 : -1;
  const round = (v) => Number(v.toFixed(digits));
  const wantSl = round(reverseLevel - dir * config.stopAtr * atr);
  const nextSl = !(sl > 0) || (wantSl - sl) * dir > config.moveAtr * atr ? wantSl : sl;
  const nextTp = !(tp > 0) || (tp - price) * dir < config.pushAtr * atr ? round(price + dir * config.targetAtr * atr) : tp;
  return { sl: nextSl, tp: nextTp, changed: nextSl !== sl || nextTp !== tp };
}

module.exports = { BREAKOUT_CONFIG, breakoutLevels, nextReverseLevel, isReverseHit, isPeakExit, backstopStops, settleCycle, waitLevels, toM15, followReverseLevel, levelEntryReverse };
