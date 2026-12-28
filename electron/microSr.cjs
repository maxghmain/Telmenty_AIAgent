/**
 * โหมดแนวย่อย M1: ตีแนวรับแนวต้านเล็กๆ หลายเส้น ชนแนวแล้วเก็บจังหวะกลับตัว ปิดเมื่อถึง/ใกล้แนวฝั่งตรงข้าม
 * (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
 * เทรดจริงและ Backtest ใช้ฟังก์ชันชุดนี้ร่วมกัน
 */
'use strict';

const { clampSlToMarketCap } = require('./breakoutTrail.cjs');

const MICRO_PLAN_ID = 'M1_MICRO_SR';

const MICRO_CONFIG = {
  lookback: 120, // แท่ง M1 ที่ปิดแล้วที่ใช้หาแนว
  wing: 3, // ยอด/ก้นต้องเด่นกว่าแท่งข้างละเท่านี้
  mergeAtr: 0.3, // แนวที่ชิดกันกว่านี้นับเป็นเส้นเดียว
  nearAtr: 0.1, // ใกล้แนวเท่านี้ถือว่าชน
  pierceAtr: 0.3, // ทะลุเกินนี้ไม่เข้าแล้ว
  stopAtr: 3, // ค่าเริ่มต้น raw (เมื่อระบุ marketId ในเทรดจริง/Backtest/Shadow จะจำกัดที่ autoStopAtr: 2.0 + เพดาน SL ต่อคู่เงิน 28 ธ.ค. 2026 รอบที่ 5)
  autoStopAtr: 2.0, // SL ที่ใช้งานจริง (2.0 ATR พร้อมเพดานต่อคู่เงิน กันโดน -$8 บนทอง)
  minTargetAtr: 0, // เป้าคือแนวเล็กถัดไปที่ใกล้สุด ไม่บังคับระยะ (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
  spreadTimes: 2, // เป้าต้องยาวกว่า spread กี่เท่า ไม่อย่างนั้นชนะก็ไม่เหลือกำไร
  fallbackTargetAtr: 1.5, // ไม่มีแนวฝั่งตรงข้ามให้ใช้ระยะนี้
  maxTargetAtr: 2.0 // เพดาน TP สูงสุดที่ราคาไปถึงได้จริง ไม่วางไกลเกินความผันผวน M1 (28 ธ.ค. 2026 รอบที่ 4) [RULE-17, RULE-28]
};

/** แนวที่ยังไม่ถูกปิดทะลุ จากแท่ง M1 ที่ปิดแล้ว */
function microLevels(closed, config = MICRO_CONFIG) {
  const bars = (closed || []).slice(-config.lookback);
  if (bars.length < 30) return null;
  const atr = bars.slice(-14).reduce((sum, b) => sum + (Number(b.high) - Number(b.low)), 0) / 14;
  if (!(atr > 0)) return null;
  const find = (field, dir) => {
    const found = [];
    for (let i = bars.length - 1 - config.wing; i >= config.wing; i -= 1) {
      const level = Number(bars[i][field]);
      let pivot = true;
      for (let k = 1; k <= config.wing && pivot; k += 1) {
        pivot = (Number(bars[i - k][field]) - level) * dir > 0 && (Number(bars[i + k][field]) - level) * dir >= 0;
      }
      if (!pivot) continue;
      // มีแท่งหลังจากนั้นปิดเลยแนวไปแล้ว แนวนั้นใช้ไม่ได้
      let broken = false;
      for (let j = i + 1; j < bars.length && !broken; j += 1) broken = (level - Number(bars[j].close)) * dir > config.nearAtr * atr;
      if (!broken && !found.some((v) => Math.abs(v - level) < config.mergeAtr * atr)) found.push(level);
    }
    return found.sort((a, b) => a - b);
  };
  return { atr, supports: find('low', 1), resistances: find('high', -1) };
}

/** ราคาเดินจาก from ไป to ชนแนวไหน (เทรดจริงส่ง from = to = ราคาปัจจุบัน) */
function microSignal(levels, from, to, config = MICRO_CONFIG) {
  if (!levels) return null;
  for (const [side, list, dir] of [['BUY', levels.supports, 1], ['SELL', levels.resistances, -1]]) {
    for (const level of list) {
      const edge = level + dir * config.nearAtr * levels.atr;
      if ((from - edge) * dir > 0 && (to - edge) * dir <= 0) return { side, level, entry: edge };
      const inside = (to - edge) * dir <= 0 && (to - level) * dir >= -config.pierceAtr * levels.atr;
      if (from === to && inside) return { side, level, entry: to };
    }
  }
  return null;
}

/** SL เลยแนวที่ชน (จำกัดเพดานต่อคู่เงินกันโดน SL หนัก) และ TP ก่อนถึงแนวฝั่งตรงข้ามที่ใกล้ที่สุดซึ่งคุ้มค่า spread พร้อมจำกัดเพดานไม่ให้ไกลเกินไปถึงจริง (28 ธ.ค. 2026 รอบที่ 5) */
function microPlan(levels, hit, spread = 0, config = MICRO_CONFIG, marketId = '') {
  const dir = hit.side === 'BUY' ? 1 : -1;
  const { atr } = levels;
  const minMove = Math.max(config.minTargetAtr * atr, config.spreadTimes * spread);
  const opposite = (dir > 0 ? levels.resistances : [...levels.supports].reverse())
    .map((level) => level - dir * config.nearAtr * atr)
    .find((target) => (target - hit.entry) * dir >= minMove);
  const rawTp = opposite ?? hit.entry + dir * Math.max(config.fallbackTargetAtr * atr, minMove);
  const effStopAtr = marketId ? Number(config.autoStopAtr || 2.0) : Number(config.stopAtr || 3);
  const rawSl = hit.level - dir * effStopAtr * atr;
  if (!marketId) {
    return { sl: rawSl, tp: rawTp };
  }
  const maxMove = Math.max(minMove, Number(config.maxTargetAtr || 2.0) * atr);
  const clampedDist = Math.min(Math.max((rawTp - hit.entry) * dir, minMove), maxMove);
  const sl = clampSlToMarketCap({ side: hit.side, entryPrice: hit.entry, sl: rawSl, marketId });
  return {
    sl,
    tp: hit.entry + dir * clampedDist
  };
}

module.exports = { MICRO_PLAN_ID, MICRO_CONFIG, microLevels, microSignal, microPlan };
