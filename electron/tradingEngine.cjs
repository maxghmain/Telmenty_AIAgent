/**
 * ============================================================================
 * เครื่องมือเทรดจำลองอัตโนมัติ (Always-On Paper Trading Engine)
 * สำหรับทองคำ (XAU/USD) และเงินเยน (USD/JPY) (electron/tradingEngine.cjs)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   - วิเคราะห์ตลาด XAU/USD และ USD/JPY แบบต่อเนื่องตลอดเวลาเมื่อเปิดโปรแกรม
 *   - รวมคะแนน 3 มิติ: Trend/Technical (EMA, RSI, MACD, ATR), News Sentiment,
 *     และ Market Regime Probability (0-100 คะแนน, ความน่าจะเป็น 50-85%)
 *   - รันในโหมด Paper Trading (จำลองพอร์ตด้วยราคาตลาดจริง ไม่ใช้เงินจริง)
 *   - บันทึกพอร์ต, ออเดอร์เปิด-ปิด และผลกำไร (P&L Ledger) ลง ~/.telmenty/trading/ledger.json (RULE-19)
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-30 | Thanaphon Phetsuwan | สร้าง Auto-Trading & P&L Engine สำหรับ XAU/USD และ USD/JPY (v2.32.0)
 */

const fs = require('fs/promises');
const path = require('path');
const os = require('os');
const fsSync = require('node:fs');
const { isMt5PythonPkgInstalled, checkMt5Status, sendMt5Order, sendMt5PendingOrder, cancelMt5PendingOrder, modifyMt5PendingOrder, closeMt5Position, getMt5ClosedDealInfo, getMt5HistoryPositions, modifyMt5Position, getMt5Positions, getMt5Candles, getMt5Ticks, getMt5MarketSnapshot, launchMt5Minimized } = require('./mt5Bridge.cjs');
const {
  DEFAULT_SL_SETTINGS: OM_DEFAULT_SL_SETTINGS,
  normalizeSlSettings: normalizeOrderManagerSlSettings,
  resolveBrokerPipSize,
  alignPriceToTickSize,
  alignLotToBrokerStep,
  computeRuleSl: computeOrderManagerRuleSl,
  validateSlSide: validateOrderManagerSlSide,
  isSlImprovement: isOrderManagerSlImprovement
} = require('./orderManager.cjs');
const goldSlShadow = require('./goldSlShadow.cjs');

const TRADING_MARKETS = {
  XAUUSD: {
    id: 'XAUUSD',
    name: 'Gold / USD (XAU/USD)',
    yahooSymbol: 'GC=F',
    newsQuery: 'Gold price XAUUSD Fed inflation',
    decimals: 2,
    pipSize: 0.1,
    riskPct: 1.0
  },
  USDJPY: {
    id: 'USDJPY',
    name: 'USD / JPY',
    yahooSymbol: 'JPY=X',
    newsQuery: 'USDJPY Bank of Japan Fed rate',
    decimals: 3,
    pipSize: 0.01,
    riskPct: 1.0
  },
  EURUSD: {
    id: 'EURUSD',
    name: 'EUR / USD',
    yahooSymbol: 'EURUSD=X',
    newsQuery: 'EURUSD ECB Fed inflation rate',
    decimals: 5,
    pipSize: 0.0001,
    riskPct: 1.0
  },
  GBPUSD: {
    id: 'GBPUSD',
    name: 'GBP / USD',
    yahooSymbol: 'GBPUSD=X',
    newsQuery: 'GBPUSD Bank of England Fed rate',
    decimals: 5,
    pipSize: 0.0001,
    riskPct: 1.0
  },
  BTCUSD: {
    id: 'BTCUSD',
    name: 'Bitcoin / USD (BTC/USD)',
    yahooSymbol: 'BTC-USD',
    newsQuery: 'Bitcoin BTCUSD crypto Fed ETF',
    decimals: 2,
    pipSize: 1.0,
    riskPct: 1.0
  },
  ETHUSD: {
    id: 'ETHUSD',
    name: 'Ethereum / USD (ETH/USD)',
    yahooSymbol: 'ETH-USD',
    newsQuery: 'Ethereum ETHUSD crypto ETF',
    decimals: 2,
    pipSize: 0.1,
    riskPct: 1.0
  },
  SOLUSD: {
    id: 'SOLUSD',
    name: 'Solana / USD (SOL/USD)',
    yahooSymbol: 'SOL-USD',
    newsQuery: 'Solana SOLUSD crypto',
    decimals: 3,
    pipSize: 0.001,
    riskPct: 1.0
  },
  AUDUSD: {
    id: 'AUDUSD',
    name: 'AUD / USD',
    yahooSymbol: 'AUDUSD=X',
    newsQuery: 'AUDUSD RBA Australia Fed rate',
    decimals: 5,
    pipSize: 0.0001,
    riskPct: 1.0
  }
};

const BULLISH_NEWS_RE = /\b(?:surge|rally|soar|gain|bullish|safe.?haven|cut\s+rates|dovish|support|rebound|breakout|stronger)\b/gi;
const BEARISH_NEWS_RE = /\b(?:drop|fall|plunge|slide|bearish|hawkish|rate\s+hike|selloff|sell-off|weakness|pressure|slump)\b/gi;

function calcEMA(values, period) {
  if (!Array.isArray(values) || values.length === 0) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcRSI(closes, period = 14) {
  if (!Array.isArray(closes) || closes.length <= period) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(2));
}

function calcATR(candles, period = 14) {
  if (!Array.isArray(candles) || candles.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    trs.push(tr);
  }
  const slice = trs.slice(-period);
  const sum = slice.reduce((a, b) => a + b, 0);
  return slice.length > 0 ? sum / slice.length : 0;
}

/**
 * Bollinger Bands (M1 Scalping: period 14, stdDev 2.0) ใช้วัดกรอบความผันผวนและการดีดกลับ/Breakout (2 ธ.ค. ผู้ใช้สั่ง)
 */
function calcBollingerBands(closes = [], period = 14, stdMult = 2.0) {
  const list = Array.isArray(closes) ? closes.filter((v) => Number.isFinite(v)) : [];
  if (list.length < period) {
    const last = list[list.length - 1] || 0;
    return { upper: last, middle: last, lower: last, widthPct: 0 };
  }
  const slice = list.slice(-period);
  const mean = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / period;
  const std = Math.sqrt(variance);
  const upper = mean + stdMult * std;
  const lower = mean - stdMult * std;
  const widthPct = mean > 0 ? Number((((upper - lower) / mean) * 100).toFixed(4)) : 0;
  return { upper, middle: mean, lower, widthPct };
}

/**
 * SMMA (Smoothed Moving Average) สำหรับ Bill Williams Alligator (8 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function calcSMMA(values = [], period = 13) {
  const list = Array.isArray(values) ? values.map(Number).filter(Number.isFinite) : [];
  if (list.length === 0) return 0;
  if (list.length <= period) {
    return list.reduce((a, b) => a + b, 0) / list.length;
  }
  let smma = list.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < list.length; i += 1) {
    smma = ((smma * (period - 1)) + list[i]) / period;
  }
  return smma;
}

/**
 * Bill Williams Alligator (Jaw 13, Teeth 8, Lips 5) จับทิศทางปากจระเข้เปิดขึ้น/เปิดลง/หลับ (8 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function calcAlligator(candles = []) {
  if (!Array.isArray(candles) || candles.length < 15) {
    return { jaw: 0, teeth: 0, lips: 0, state: 'SLEEPING' };
  }
  const medians = candles.map((c) => (Number(c.high || 0) + Number(c.low || 0)) / 2);
  const jaw = calcSMMA(medians, 13);
  const teeth = calcSMMA(medians, 8);
  const lips = calcSMMA(medians, 5);
  const lastClose = Number(candles[candles.length - 1]?.close || 0);
  let state = 'SLEEPING';
  if (lips > teeth && teeth > jaw && lastClose > lips) {
    state = 'AWAKE_BULL';
  } else if (lips < teeth && teeth < jaw && lastClose < lips) {
    state = 'AWAKE_BEAR';
  } else if (lips > jaw && lastClose > teeth) {
    state = 'LEAN_BULL';
  } else if (lips < jaw && lastClose < teeth) {
    state = 'LEAN_BEAR';
  }
  return {
    jaw: Number(jaw.toFixed(5)),
    teeth: Number(teeth.toFixed(5)),
    lips: Number(lips.toFixed(5)),
    state
  };
}

/**
 * Bears Power & Bulls Power (Elder-Ray 13): วัดแรงหมีกด Low ใต้ EMA13 และแรงกระทิงดัน High เหนือ EMA13 (8 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function calcBearsBullsPower(candles = [], period = 13) {
  if (!Array.isArray(candles) || candles.length < period + 2) {
    return { bearsPower: 0, bullsPower: 0, prevBearsPower: 0, bearsExpandingDown: false, bullsExpandingUp: false };
  }
  const closes = candles.map((c) => Number(c.close || 0));
  const emaArr = calcEMA(closes, period);
  const emaCur = Number(emaArr[emaArr.length - 1] || 0);
  const emaPrev = Number(emaArr[emaArr.length - 2] || emaCur);
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const bearsPower = Number(last.low || 0) - emaCur;
  const bullsPower = Number(last.high || 0) - emaCur;
  const prevBearsPower = Number(prev.low || 0) - emaPrev;
  const prevBullsPower = Number(prev.high || 0) - emaPrev;
  return {
    bearsPower: Number(bearsPower.toFixed(5)),
    bullsPower: Number(bullsPower.toFixed(5)),
    prevBearsPower: Number(prevBearsPower.toFixed(5)),
    bearsExpandingDown: bearsPower < 0 && bearsPower <= prevBearsPower,
    bullsExpandingUp: bullsPower > 0 && bullsPower >= prevBullsPower
  };
}

/**
 * Momentum (14): วัดแรงส่งราคาปัจจุบันเทียบกับ N แท่งก่อนหน้า (8 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function calcMomentum(candles = [], period = 14) {
  if (!Array.isArray(candles) || candles.length < period + 1) {
    return { momentum: 0, momPct: 0 };
  }
  const cur = Number(candles[candles.length - 1]?.close || 0);
  const ref = Number(candles[candles.length - 1 - period]?.close || 0);
  const momentum = cur - ref;
  const momPct = ref > 0 ? (momentum / ref) * 100 : 0;
  return {
    momentum: Number(momentum.toFixed(5)),
    momPct: Number(momPct.toFixed(4))
  };
}

/** แปลงเวลาแท่งเทียน (ISO string, epoch sec, หรือ epoch ms) เป็น epoch ms อย่างปลอดภัย */
function parseCandleTimeMs(rawT) {
  if (typeof rawT === 'number') return Number.isFinite(rawT) ? (rawT > 1e12 ? rawT : rawT * 1000) : NaN;
  if (typeof rawT === 'string') {
    const s = rawT.trim();
    if (!s) return NaN;
    if (/^\d+(\.\d+)?$/.test(s)) {
      const n = Number(s);
      return n > 1e12 ? n : n * 1000;
    }
    return Date.parse(s);
  }
  return NaN;
}

/**
 * รวมแท่งเทียน M1 (1 นาที) เป็น M5 (5 นาที) แบบ Real-time โดยไม่ต้องรอ API เพิ่ม (8 ธ.ค. 2026 ผู้ใช้สั่ง)
 * แก้ v2.167.1 (10 ธ.ค. 2026): รองรับ openTime แบบ ISO string จาก mt5Bridge.py ด้วย (เดิม Number(iso) ได้ NaN ทำให้ M5 ว่าง) [RULE-17]
 */
function aggregateM1ToM5Candles(m1Candles = []) {
  if (!Array.isArray(m1Candles) || m1Candles.length === 0) return [];
  const buckets = new Map();
  for (const c of m1Candles) {
    const ms = parseCandleTimeMs(c.openTime ?? c.time ?? 0);
    if (!Number.isFinite(ms) || ms <= 0) continue;
    const bKey = Math.floor(ms / 300_000) * 300_000;
    const prev = buckets.get(bKey);
    if (!prev) {
      buckets.set(bKey, {
        openTime: bKey,
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        volume: Number(c.volume || 0)
      });
    } else {
      prev.high = Math.max(prev.high, Number(c.high));
      prev.low = Math.min(prev.low, Number(c.low));
      prev.close = Number(c.close);
      prev.volume += Number(c.volume || 0);
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.openTime - b.openTime);
}

/**
 * M1 + M5 Confluence Gate: จับคู่ Alligator + Moving Average + Momentum + Bears/Bulls Power
 * ทั้งกรอบ 1 นาที และ 5 นาทีให้สอดคล้องกัน (8 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function evaluateM1M5Confluence({ m1Candles = [], m5Candles = [], signal = 'HOLD', price = 0 } = {}) {
  if (signal !== 'BUY' && signal !== 'SELL') {
    return { allowed: true, alignedBoth: false, reason: 'HOLD' };
  }
  const m1List = Array.isArray(m1Candles) ? m1Candles : [];
  const m5List = (Array.isArray(m5Candles) && m5Candles.length >= 16)
    ? m5Candles
    : aggregateM1ToM5Candles(m1List);
  if (m1List.length < 20 || m5List.length < 16) {
    return { allowed: true, alignedBoth: false, reason: 'ข้อมูล M1/M5 ยังไม่ครบ' };
  }
  const m1Allig = calcAlligator(m1List);
  const m5Allig = calcAlligator(m5List);
  const m1Power = calcBearsBullsPower(m1List, 13);
  const m5Power = calcBearsBullsPower(m5List, 13);
  const m1Mom = calcMomentum(m1List, 14);
  const m5Mom = calcMomentum(m5List, 14);
  const m1EmaArr = calcEMA(m1List.map((c) => Number(c.close || 0)), 20);
  const m5EmaArr = calcEMA(m5List.map((c) => Number(c.close || 0)), 20);
  const m1Ema20 = Number(m1EmaArr[m1EmaArr.length - 1] || 0);
  const m5Ema20 = Number(m5EmaArr[m5EmaArr.length - 1] || 0);
  const px = Number(price || m1List[m1List.length - 1]?.close || 0);

  if (signal === 'BUY') {
    if (m5Allig.state === 'AWAKE_BEAR') {
      return { allowed: false, alignedBoth: false, m1Allig, m5Allig, m1Power, m5Power, m1Mom, m5Mom, reason: `งด BUY: M5 Alligator เปิดปากลง (${m5Allig.lips} < ${m5Allig.teeth} < ${m5Allig.jaw})` };
    }
    if (m1Power.bearsPower < 0 && m1Power.bearsExpandingDown && m1Mom.momentum < 0 && px < m1Ema20) {
      return { allowed: false, alignedBoth: false, m1Allig, m5Allig, m1Power, m5Power, m1Mom, m5Mom, reason: `งด BUY: Bears Power M1 กดลง (${m1Power.bearsPower}) + Momentum ลบ (${m1Mom.momentum})` };
    }
    if (m5Power.bearsPower < 0 && m5Mom.momentum < 0 && px < m5Ema20 && m1Allig.state !== 'AWAKE_BULL') {
      return { allowed: false, alignedBoth: false, m1Allig, m5Allig, m1Power, m5Power, m1Mom, m5Mom, reason: `งด BUY: M5 Bears Power (${m5Power.bearsPower}) & Momentum M5 ลบใต้ MA20` };
    }
    const alignedBoth = (m1Allig.state === 'AWAKE_BULL' || px > m1Ema20)
      && (m5Allig.state === 'AWAKE_BULL' || m5Allig.state === 'LEAN_BULL')
      && m1Mom.momentum > 0
      && m5Mom.momentum > 0
      && m1Power.bullsPower > 0;
    return { allowed: true, alignedBoth, m1Allig, m5Allig, m1Power, m5Power, m1Mom, m5Mom, reason: alignedBoth ? 'M1+M5 Alligator/MA/Mom/Bulls หนุนขึ้นครบ' : 'ผ่านเกณฑ์ M1+M5 BUY' };
  }

  // SELL
  if (m5Allig.state === 'AWAKE_BULL') {
    return { allowed: false, alignedBoth: false, m1Allig, m5Allig, m1Power, m5Power, m1Mom, m5Mom, reason: `งด SELL: M5 Alligator เปิดปากขึ้น (${m5Allig.lips} > ${m5Allig.teeth} > ${m5Allig.jaw})` };
  }
  if (m1Power.bearsPower >= 0 && m1Mom.momentum > 0 && px > m1Ema20) {
    return { allowed: false, alignedBoth: false, m1Allig, m5Allig, m1Power, m5Power, m1Mom, m5Mom, reason: `งด SELL: ไม่มีแรงหมี Bears Power (${m1Power.bearsPower}) & Momentum M1 ยังบวก` };
  }
  if (m5Power.bullsPower > 0 && m5Mom.momentum > 0 && px > m5Ema20 && m1Allig.state !== 'AWAKE_BEAR') {
    return { allowed: false, alignedBoth: false, m1Allig, m5Allig, m1Power, m5Power, m1Mom, m5Mom, reason: `งด SELL: M5 Bulls Power (+${m5Power.bullsPower}) & Momentum M5 บวกเหนือ MA20` };
  }
  const alignedBoth = (m1Allig.state === 'AWAKE_BEAR' || px < m1Ema20)
    && (m5Allig.state === 'AWAKE_BEAR' || m5Allig.state === 'LEAN_BEAR')
    && m1Mom.momentum < 0
    && m5Mom.momentum < 0
    && m1Power.bearsPower < 0;
  return { allowed: true, alignedBoth, m1Allig, m5Allig, m1Power, m5Power, m1Mom, m5Mom, reason: alignedBoth ? 'M1+M5 Alligator/MA/Mom/Bears หนุนลงครบ' : 'ผ่านเกณฑ์ M1+M5 SELL' };
}

/**
 * ADX (Average Directional Index) วัดความแรงของเทรนด์ (ADX >= 20 = มีเทรนด์ชัด, < 20 = ไซด์เวย์) (2 ธ.ค. ผู้ใช้สั่ง)
 */
function calcADX(candles = [], period = 10) {
  if (!Array.isArray(candles) || candles.length < period + 2) return 20;
  const slice = candles.slice(-(period * 2));
  let sumTr = 0;
  let sumPlusDm = 0;
  let sumMinusDm = 0;
  const dxList = [];
  for (let i = 1; i < slice.length; i += 1) {
    const cur = slice[i];
    const prev = slice[i - 1];
    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
    const tr = Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close));
    sumTr += tr;
    sumPlusDm += plusDm;
    sumMinusDm += minusDm;
    if (i >= period && sumTr > 0) {
      const plusDi = (sumPlusDm / sumTr) * 100;
      const minusDi = (sumMinusDm / sumTr) * 100;
      const diSum = plusDi + minusDi;
      const dx = diSum > 0 ? (Math.abs(plusDi - minusDi) / diSum) * 100 : 0;
      dxList.push(dx);
    }
  }
  if (dxList.length === 0) return 20;
  const recent = dxList.slice(-period);
  return Number((recent.reduce((a, b) => a + b, 0) / recent.length).toFixed(2));
}

/**
 * SuperTrend (M1 Fast Scalping: period 7, multiplier 2.0) จับทิศทางเทรนด์สั้นแบบคมชัด (2 ธ.ค. ผู้ใช้สั่ง)
 */
function calcSuperTrend(candles = [], period = 7, multiplier = 2.0) {
  if (!Array.isArray(candles) || candles.length < period + 2) {
    return { trend: 'NEUTRAL', value: 0, flipped: false };
  }
  let trend = 'UP';
  let prevTrend = 'UP';
  let upperBand = 0;
  let lowerBand = 0;
  for (let i = period; i < candles.length; i += 1) {
    const win = candles.slice(i - period, i + 1);
    const atr = Math.max(calcATR(win, period), candles[i].close * 0.0005);
    const hl2 = (candles[i].high + candles[i].low) / 2;
    const basicUpper = hl2 + multiplier * atr;
    const basicLower = hl2 - multiplier * atr;
    upperBand = (i === period || basicUpper < upperBand || candles[i - 1].close > upperBand) ? basicUpper : upperBand;
    lowerBand = (i === period || basicLower > lowerBand || candles[i - 1].close < lowerBand) ? basicLower : lowerBand;
    prevTrend = trend;
    if (candles[i].close > upperBand) trend = 'UP';
    else if (candles[i].close < lowerBand) trend = 'DOWN';
  }
  return {
    trend,
    value: Number((trend === 'UP' ? lowerBand : upperBand).toFixed(5)),
    flipped: trend !== prevTrend
  };
}

function scoreNewsHeadlines(headlines = []) {
  if (!Array.isArray(headlines) || headlines.length === 0) {
    return { newsScore: 50, sentiment: 'NEUTRAL', headlineCount: 0 };
  }
  let bullHits = 0;
  let bearHits = 0;
  for (const h of headlines) {
    const text = String(h || '');
    bullHits += (text.match(BULLISH_NEWS_RE) || []).length;
    bearHits += (text.match(BEARISH_NEWS_RE) || []).length;
  }
  const total = bullHits + bearHits;
  if (total === 0) return { newsScore: 50, sentiment: 'NEUTRAL', headlineCount: headlines.length };
  const ratio = (bullHits - bearHits) / total;
  const newsScore = Math.max(15, Math.min(85, Math.round(50 + ratio * 35)));
  const sentiment = newsScore >= 58 ? 'BULLISH' : newsScore <= 42 ? 'BEARISH' : 'NEUTRAL';
  return { newsScore, sentiment, headlineCount: headlines.length };
}

/**
 * กรอบเวลาหลักที่ระบบใช้: M1 (1 นาที) สำหรับ Scalping Pullback + Imbalance (3 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
const M1_TIMEFRAME = 'M1';
// คริปโท: 1 lot = 1 เหรียญ เทรดได้เสาร์อาทิตย์
const CRYPTO_MARKETS = Object.freeze(['BTCUSD', 'ETHUSD', 'SOLUSD']);
const M5_ONLY_TIMEFRAME = M1_TIMEFRAME;
const {
  startPeakHold, peakHoldAllows, BREAKOUT_CONFIG, startMoveFor, isSideways, trendDirection, botThinking, trendState, trendAllows, TREND_CONFIG, breakoutLevels, nextReverseLevel, isReverseHit, isPeakExit, backstopStops, settleCycle, waitLevels, toM15, followReverseLevel, levelEntryReverse, bearsPower, bearSellAllows, confirmEntry, trailFloor, autoBreakEvenFloor
  , WEDGE_CONFIG, wedgeLines, wedgeAllows
} = require('./breakoutTrail.cjs');
const { AI_PLAN_ID, AI_PLAN_CONFIG, parseAiPlan, aiPlanHit } = require('./aiPlan.cjs');
const { FULL_BAR_PLAN_ID, FULL_BAR_CONFIG, fullBarSide, fullBarEntry, fullBarExit, fullBarExitHit } = require('./fullBar.cjs');
const { MICRO_PLAN_ID, microLevels, microSignal, microPlan } = require('./microSr.cjs');
// สมองเลือกกลยุทธ์อัตโนมัติตามช่วงเวลา + สภาวะตลาด + agent_brain_buckets (ใช้ร่วมกันทั้งเทรดจริงและ Backtest) (28 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-23, RULE-28]
const { selectAutoBrainStrategy } = require('./autoBrainRouter.cjs');
// ห้องทดลองเทรดเงาคู่ขนานทุกคู่เงิน + คิดสูตรท้าชิงเก็บคะแนนเข้าสมองตลอดเวลา (28 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-19, RULE-23]
const { stepShadowLab, getShadowSummary } = require('./shadowLab.cjs');
const { GLOBAL_STRATEGY_META, GLOBAL_PLAN_IDS, evaluateGlobalStrategy } = require('./globalStrategies.cjs');
const { writeJsonAtomic, writeJsonAtomicSync, backupCorrupt } = require('./safeStore.cjs');
const { enqueueOrder, flushOrders } = require('./pendingOrderQueue.cjs');
const { enqueueBrainOutcome, flushBrainOutcomes } = require('./pendingBrainQueue.cjs');
const { SWEEP_PLAN_ID, SWEEP_CONFIG, sweepAtr, sweepSignal } = require('./wickSweep.cjs');
const { marketCloseGuard } = require('./marketSession.cjs');
const BREAKOUT_PLAN_ID = 'M5_BREAKOUT_TRAIL';

/**
 * ชุดกลยุทธ์ Scalping และกลยุทธ์หลัก M5 Pullback Candle (3 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
const TRADING_PLANS = {
  M5_CANDLE_PULLBACK: 'M5_CANDLE_PULLBACK',
  PLAN_A_FRACTALS: 'PLAN_A_FRACTALS',
  SCALP_SESSION_SWEEP: 'SCALP_SESSION_SWEEP',
  SCALP_SUPERTREND_ADX: 'SCALP_SUPERTREND_ADX',
  SCALP_BB_SQUEEZE_BOUNCE: 'SCALP_BB_SQUEEZE_BOUNCE',
  SCALP_EMA_MICRO_CROSS: 'SCALP_EMA_MICRO_CROSS',
  SCALP_RSI_MEAN_REVERSION: 'SCALP_RSI_MEAN_REVERSION',
  SCALP_BREAKOUT_MOMENTUM: 'SCALP_BREAKOUT_MOMENTUM',
  PLAN_B_TREND_PULLBACK: 'PLAN_B_TREND_PULLBACK',
  PLAN_C_RANGE_REVERSAL: 'PLAN_C_RANGE_REVERSAL',
  STAND_BY: 'STAND_BY'
};

/**
 * คำนวณมูลค่าต่อ 1 จุดราคา (Pip/Point Value Units) ให้ตรงกับตลาดจริงทุกคู่เงิน (2 ธ.ค. ผู้ใช้สั่ง)
 */
function computePositionUnits(marketId = 'XAUUSD', lot = 0.01, isCent = false, refPrice = 0) {
  const safeLot = Math.max(0.01, Number(lot || 0.01));
  // ใช้ getValuePerLotPerPoint() กลาง และสำหรับ USDJPY ใช้สูตรเรตจริง 100,000 / refPrice เมื่อมีราคาจริง เพื่อให้ PnL ตรงกับ MT5 เป๊ะ (15 ธ.ค. 2026 ผู้ใช้สั่ง)
  const usdPerPointPerLot = getValuePerLotPerPoint(marketId, refPrice);
  // บัญชี Cent (Exness USC): 1 Cent Lot = 0.01 Standard Lot, ผลลัพธ์เป็นหน่วย USC (100 USC = 1 USD)
  const units = isCent ? safeLot * (usdPerPointPerLot * 0.1) : safeLot * usdPerPointPerLot;
  return Number(units.toFixed(4));
}

/**
 * คำนวณ Margin ที่ต้องใช้เปิดออเดอร์ตามคู่เงิน, Lot, ราคา และ Leverage จริง (15 ธ.ค. 2026 ผู้ใช้สั่ง)
 * ใช้ในระบบ Backtest สภาพแวดล้อมจริง เพื่อตรวจ Free Margin ก่อนเปิดไม้และจำลอง Stop-Out
 */
function computeRequiredMarginUsd(marketId = 'XAUUSD', lot = 0.01, entryPrice = 0, leverage = 500, isCent = false) {
  const safeLot = Math.max(0.01, Number(lot || 0.01));
  const safeLev = Math.max(1, Math.min(5000, Number(leverage || 500)));
  const px = Math.max(0.0001, Number(entryPrice || 1));
  let notional = safeLot * 100 * px;
  if (marketId === 'USDJPY') {
    notional = safeLot * 100_000;
  } else if (marketId === 'EURUSD' || marketId === 'GBPUSD' || marketId === 'AUDUSD') {
    notional = safeLot * 100_000 * px;
  } else if (CRYPTO_MARKETS.includes(marketId)) {
    notional = safeLot * 1 * px;
  } else if (marketId === 'XAUUSD') {
    notional = safeLot * 100 * px;
  }
  if (isCent) notional *= 0.1;
  return Number(Math.max(0.01, notional / safeLev).toFixed(2));
}

/**
 * คำนวณขนาด Lot ตามความแม่นยำ (winProbability) เต็มช่วง [minLot, maxLot] ไม่กด Lot ด้วย Risk% (2 ธ.ค. ผู้ใช้สั่ง)
 */
const PER_TRADE_MAX_RISK_PCT = {
  XAUUSD: 1.25,
  BTCUSD: 1.50,
  ETHUSD: 1.50,
  SOLUSD: 1.50,
  USDJPY: 1.00,
  GBPUSD: 1.25,
  EURUSD: 1.25,
  AUDUSD: 1.50
};

function getValuePerLotPerPoint(marketId, refPrice = 0) {
  if (marketId === 'USDJPY') {
    const px = Number(refPrice || 0);
    return (Number.isFinite(px) && px > 20) ? (100_000 / px) : 650;
  }
  if (marketId === 'EURUSD' || marketId === 'GBPUSD' || marketId === 'AUDUSD') return 100_000;
  if (CRYPTO_MARKETS.includes(marketId)) return 1;
  return 100;
}

function computeDynamicLotSize({ balance = 500, isCent = false, winProbability = 55, stopDist = 2.0, baseLot = 0.1, minLot = 0.01, maxLot = 1.0, marketId = 'XAUUSD', maxRiskPct = null } = {}) {
  const safeBal = Math.max(10, Number(balance || 500));
  const safeMinLot = Math.max(0.01, Math.min(100, Number(minLot || 0.01)));
  const safeMaxLot = Math.max(safeMinLot, Math.min(100, Number(maxLot || 1.0)));
  const prob = Math.max(50, Math.min(95, Number(winProbability || 55)));
  // Scale Lot ให้เหมาะกับความมั่นใจ (3 ธ.ค. 2026 ผู้ใช้สั่ง): มั่นใจน้อยออกใกล้ minLot เพื่อซอยไม้ถี่, มั่นใจสูงออก Lot ใหญ่ขึ้นตามสัดส่วน
  const norm = Math.max(0, Math.min(1, (prob - 55) / 27));
  const confRatio = Math.max(0.08, Math.min(1.0, 0.08 + Math.pow(norm, 1.35) * 0.92));
  const scaledLot = safeMinLot + (safeMaxLot - safeMinLot) * confRatio;

  // จำกัดความเสี่ยงต่อ 1 ไม้จากระยะ SL จริงเมื่อเปิดใช้ maxRiskPct (9 ธ.ค. 2026) เพื่อไม่ให้ STOP_LOSS 1 ไม้บน XAUUSD/BTCUSD กินกำไรหลายไม้ [RULE-17]
  let riskCappedLot = safeMaxLot;
  const safeStopDist = Number(stopDist || 0);
  if (!isCent && safeStopDist > 0 && safeBal > 0 && maxRiskPct !== null && maxRiskPct !== undefined) {
    const capPct = maxRiskPct === true
      ? (PER_TRADE_MAX_RISK_PCT[marketId] || 1.5)
      : Math.max(0.1, Number(maxRiskPct));
    const maxRiskUsd = safeBal * (capPct / 100);
    const valPerPoint = getValuePerLotPerPoint(marketId);
    const computedCap = maxRiskUsd / (safeStopDist * valPerPoint);
    if (Number.isFinite(computedCap) && computedCap > 0) {
      riskCappedLot = Math.max(safeMinLot, computedCap);
    }
  }

  const lot = Number(Math.max(safeMinLot, Math.min(safeMaxLot, scaledLot, riskCappedLot)).toFixed(2));
  const posTarget = isCent
    ? Math.max(15, Math.round((lot / 0.1) * 100))
    : Math.max(1.5, Number(((lot / 0.1) * 1.0).toFixed(2)));
  return {
    lot,
    minLot: Number(safeMinLot.toFixed(2)),
    maxLot: Number(safeMaxLot.toFixed(2)),
    posTarget,
    riskPct: Number((confRatio * 100).toFixed(1)),
    balanceUsed: safeBal
  };
}

/**
 * ด่านความเสี่ยงสุดท้ายต่อ 1 ออเดอร์ (v2.158.0, 9 ธ.ค. 2026 ผู้ใช้สั่ง: "ไม่เทรดเพราะ Lot มากไปหรือเปล่า") [RULE-17]
 * ปัญหาเดิม : พอร์ตทุน ~$265 แต่ไม้ที่โดน SL เสียไม้ละ 5–10% (BTC 0.4 lot -$27, XAU 0.03 lot -$14)
 *             และ Companion LIMIT ออก Lot เท่าไม้หลักโดยไม่เช็คระยะ SL ของตัวเอง → 1 สัญญาณเสี่ยง x2
 *             เสียไม้เดียวก็ชนล็อก Session DD -5% ทันที ทำให้ Agent หยุดเปิดไม้ทั้งวัน
 * กฎที่ใช้ตอนนี้ :
 *   1) riskUsd = ระยะ SL × Lot × มูลค่าต่อจุด → ลด Lot ลงจนเสี่ยงไม่เกิน maxRiskPct ของ Balance
 *   2) ถ้าแม้แต่ minLot ยังเสี่ยงเกิน hardSkipPct (2%) → ข้ามไม้นี้ (ไม่บังคับเปิด minLot แบบเดิม)
 *   3) บัญชี Cent ไม่ใช้ด่านนี้ (สูตรมูลค่าต่อจุดต่างกัน) เพื่อไม่ให้บล็อกผิด
 */
function capLotByRiskBudget({ marketId = 'XAUUSD', balance = 0, stopDist = 0, lot = 0.01, minLot = 0.01, maxRiskPct = null, hardSkipPct = 2.0, isCent = false } = {}) {
  const safeMinLot = Math.max(0.01, Number(minLot || 0.01));
  const reqLot = Math.max(safeMinLot, Number(lot || safeMinLot));
  const bal = Number(balance || 0);
  const dist = Math.abs(Number(stopDist || 0));
  const valPerPoint = getValuePerLotPerPoint(marketId);
  const riskOf = (l) => Number((dist * l * valPerPoint).toFixed(2));
  if (isCent || !(bal > 0) || !(dist > 0)) {
    return { allowed: true, lot: Number(reqLot.toFixed(2)), riskUsd: riskOf(reqLot), riskPct: 0, reason: '' };
  }
  const capPct = Number(maxRiskPct ?? (PER_TRADE_MAX_RISK_PCT[marketId] || 1.5));
  const maxRiskUsd = bal * (capPct / 100);
  const lotByBudget = Math.floor((maxRiskUsd / (dist * valPerPoint)) * 100) / 100;
  const finalLot = Number(Math.max(safeMinLot, Math.min(reqLot, lotByBudget)).toFixed(2));
  const riskUsd = riskOf(finalLot);
  const riskPct = Number(((riskUsd / bal) * 100).toFixed(2));
  if (riskPct > Number(hardSkipPct)) {
    return {
      allowed: false,
      lot: finalLot,
      riskUsd,
      riskPct,
      reason: `แม้ ${finalLot} lot ก็เสี่ยง $${riskUsd} (${riskPct}% ของทุน $${bal.toFixed(2)}) เกินเพดาน ${hardSkipPct}% — ข้ามไม้นี้ รอ SL แคบกว่านี้`
    };
  }
  return { allowed: true, lot: finalLot, riskUsd, riskPct, reason: '' };
}

/**
 * ล็อก Session Drawdown แบบพักแล้วปลดเอง (v2.158.0, 9 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 * ปัญหาเดิม : ขาดทุนสะสมรอบนี้เกิน -5% ของ Balance แล้วล็อกยาวจนกว่าผู้ใช้กด Stop/Start หรือข้ามวัน UTC (07:00 ไทย)
 *             บน VPS ไม่มีคนกด → Agent เงียบทั้งวัน (เจอจริง 9 ธ.ค. หยุดเปิดไม้ตั้งแต่ 09:46)
 * กฎที่ใช้ตอนนี้ :
 *   1) ชน -limitPct% → ล็อก cooldownMs (ค่าเริ่ม 60 นาที) ไม่เปิดไม้ใหม่ แต่ยังดูแลไม้ที่ถืออยู่ตามปกติ
 *   2) ครบเวลา → resetSession = true ให้ Engine ตั้งฐาน PnL รอบใหม่เป็น 0 แล้วเทรดต่อเอง
 */
function evaluateSessionDrawdownLock({ sessionPnlUsd = 0, balance = 0, lockUntilMs = 0, nowMs = Date.now(), limitPct = 5, cooldownMs = 60 * 60 * 1000 } = {}) {
  const until = Number(lockUntilMs || 0);
  if (until > 0 && nowMs < until) {
    return { locked: true, lockUntilMs: until, resetSession: false, remainingMin: Math.max(1, Math.ceil((until - nowMs) / 60_000)) };
  }
  if (until > 0 && nowMs >= until) {
    return { locked: false, lockUntilMs: 0, resetSession: true, remainingMin: 0 };
  }
  const bal = Number(balance || 0);
  const pnl = Number(sessionPnlUsd || 0);
  if (bal > 0 && pnl <= -(bal * (Number(limitPct) / 100))) {
    const newUntil = nowMs + Number(cooldownMs);
    return { locked: true, lockUntilMs: newUntil, resetSession: false, remainingMin: Math.ceil(Number(cooldownMs) / 60_000), justLocked: true };
  }
  return { locked: false, lockUntilMs: 0, resetSession: false, remainingMin: 0 };
}

/**
 * ตัวกรองคุณภาพรายคู่เงินตามสถิติจริงจาก D1 agent_trade_orders (9 ธ.ค. 2026) [RULE-17]
 * - XAUUSD: กันเข้าสวนเทรนด์ M15 ยกเว้น RSI Extreme หรือมั่นใจ >= 76%
 * - USDJPY / GBPUSD / EURUSD: บล็อกช่วง Ranging แคบถ้าความมั่นใจ < 70% และจำกัด Lot USDJPY 50% ระหว่างฟื้นฟู
 * - BTCUSD: คัดกรองแผน Scalp ที่ขาดทุนสะสมสูง (SCALP_SESSION_SWEEP SELL, SCALP_BREAKOUT_MOMENTUM SELL, SCALP_RSI_MEAN_REVERSION SELL, SCALP_BB_SQUEEZE_BOUNCE BUY)
 */
function evaluatePairQualityGate({ marketId, effectiveSignal, analysis = {}, m15Timing = {}, brainBucket = null, isRecoveryFlip = false } = {}) {
  const winProb = Number(analysis.winProbability || 0);
  const regime = String(analysis.regime || 'RANGING').toUpperCase();
  const plan = String(analysis.activePlan || '').toUpperCase();
  const rsi = Number(analysis.rsi14 ?? 50);

  if (marketId === 'XAUUSD' && (effectiveSignal === 'BUY' || effectiveSignal === 'SELL')) {
    const m15Bias = String(m15Timing?.trendBias || 'NEUTRAL').toUpperCase();
    const isCounterM15 = (effectiveSignal === 'BUY' && m15Bias === 'BEAR') || (effectiveSignal === 'SELL' && m15Bias === 'BULL');
    const isRsiExtreme = (effectiveSignal === 'BUY' && rsi <= 24) || (effectiveSignal === 'SELL' && rsi >= 76);
    if (isCounterM15 && !isRecoveryFlip && !isRsiExtreme && winProb < 76) {
      return {
        allowed: false,
        code: 'XAU_M15_COUNTER_TREND_SKIP',
        reason: `งดเข้า XAUUSD ${effectiveSignal} สวนเทรนด์ M15 (${m15Bias}, ความมั่นใจ ${winProb}% < 76%)`,
        lotScale: 1
      };
    }
  }

  if (marketId === 'USDJPY' || marketId === 'GBPUSD' || marketId === 'EURUSD') {
    if (regime === 'RANGING' && !isRecoveryFlip && winProb < 70) {
      return {
        allowed: false,
        code: 'LOW_WR_PAIR_RANGE_SKIP',
        reason: `งดเข้า ${marketId} ช่วง RANGING (${winProb}% < 70%) เพื่อลดการโดนแกว่งหลอก`,
        lotScale: 1
      };
    }
    const minForexProb = marketId === 'USDJPY' ? 66 : 65;
    if (!isRecoveryFlip && winProb < minForexProb) {
      return {
        allowed: false,
        code: 'LOW_WR_PAIR_PROB_SKIP',
        reason: `รอความมั่นใจ ${marketId} (${winProb}% < ${minForexProb}%)`,
        lotScale: 1
      };
    }
    const jpyRecovered = marketId === 'USDJPY' && brainBucket && Number(brainBucket.trades || 0) >= 8 && Number(brainBucket.winRate ?? 0) >= 50;
    const lotScale = (marketId === 'USDJPY' && !jpyRecovered) ? 0.5 : 1;
    return { allowed: true, code: 'OK', reason: '', lotScale };
  }

  if (marketId === 'BTCUSD') {
    const weakBtcCombo = (
      (plan === 'SCALP_SESSION_SWEEP' && effectiveSignal === 'SELL')
      || (plan === 'SCALP_BREAKOUT_MOMENTUM' && effectiveSignal === 'SELL')
      || (plan === 'SCALP_RSI_MEAN_REVERSION' && effectiveSignal === 'SELL')
      || (plan === 'SCALP_BB_SQUEEZE_BOUNCE' && effectiveSignal === 'BUY')
    );
    if (weakBtcCombo && !isRecoveryFlip && winProb < 76) {
      return {
        allowed: false,
        code: 'BTC_WEAK_SCALP_SKIP',
        reason: `งดแผน ${plan} ${effectiveSignal} บน BTCUSD (${winProb}% < 76%) — เน้นแผนหลักที่ทำกำไร`,
        lotScale: 1
      };
    }
  }

  return { allowed: true, code: 'OK', reason: '', lotScale: 1 };
}

/**
 * Short-Term Candle Vision (9 ธ.ค. 2026) [RULE-17]:
 * วิเคราะห์โครงสร้างแท่งเทียนระยะสั้น 3-5 แท่งล่าสุด (Extension จาก EMA, ไส้เทียนปฏิเสธ, และแรงเด้งสวน)
 * เพื่อกันการไล่ยิง MARKET SELL ตรงก้นเหว (เช่น RSI 33-37) แล้วโดนเด้งกลับแตะ SL ก่อนลงต่อ
 */
function analyzeShortTermCandleVision({ candles = [], m1Candles = [], signal = 'HOLD', price = 0, atr14 = 0, ema9 = 0, ema20 = 0, rsi14 = 50, decimals = 2 } = {}) {
  const px = Number(price || 0);
  if ((signal !== 'BUY' && signal !== 'SELL') || !Number.isFinite(px) || px <= 0) {
    return { stretched: false, bouncingAgainst: false, shouldDeferMarket: false, pullbackEntryPrice: px, extAtr: 0, reason: '' };
  }
  const safeAtr = Math.max(Number(atr14 || 0), px * 0.0005, 1e-6);
  const anchor = Number(ema9 || 0) > 0 ? Number(ema9) : (Number(ema20 || 0) > 0 ? Number(ema20) : px);
  const extAtr = signal === 'SELL' ? ((anchor - px) / safeAtr) : ((px - anchor) / safeAtr);
  const rsi = Number(rsi14 ?? 50);

  const stretched = (signal === 'SELL' && (extAtr >= 1.0 || rsi < 36))
    || (signal === 'BUY' && (extAtr >= 1.0 || rsi > 64));

  const recentM5 = Array.isArray(candles) ? candles.slice(-3) : [];
  const recentM1 = Array.isArray(m1Candles) ? m1Candles.slice(-3) : [];
  const probeList = recentM1.length > 0 ? recentM1 : recentM5;
  const lastBar = probeList[probeList.length - 1] || null;
  let bouncingAgainst = false;
  if (lastBar) {
    const hi = Number(lastBar.high || 0);
    const lo = Number(lastBar.low || 0);
    const op = Number(lastBar.open || 0);
    const cl = Number(lastBar.close || 0);
    const rng = Math.max(1e-9, hi - lo);
    const lowerWickRatio = (Math.min(op, cl) - lo) / rng;
    const upperWickRatio = (hi - Math.max(op, cl)) / rng;
    const bodyRatio = Math.abs(cl - op) / rng;
    if (signal === 'SELL') {
      const bullBounce = cl > op && bodyRatio >= 0.35;
      bouncingAgainst = lowerWickRatio >= 0.48 || (bullBounce && (rsi < 40 || extAtr >= 0.65));
    } else {
      const bearBounce = cl < op && bodyRatio >= 0.35;
      bouncingAgainst = upperWickRatio >= 0.48 || (bearBounce && (rsi > 60 || extAtr >= 0.65));
    }
  }

  const shouldDeferMarket = Boolean(stretched || bouncingAgainst);
  const bounceOffset = Math.max(safeAtr * 0.30, Math.min(safeAtr * 0.65, Math.abs(anchor - px) * 0.55));
  const rawPullback = signal === 'SELL' ? (px + bounceOffset) : (px - bounceOffset);
  const pullbackEntryPrice = Number(rawPullback.toFixed(decimals));
  const reason = shouldDeferMarket
    ? `Short-Term Vision: ${stretched ? `ยืดตัว (${extAtr.toFixed(2)} ATR, RSI ${rsi.toFixed(1)})` : ''}${stretched && bouncingAgainst ? ' + ' : ''}${bouncingAgainst ? 'มีแรงเด้ง/ไส้เทียนสวน' : ''} → ดัก LIMIT ที่ ${pullbackEntryPrice}`
    : '';

  return {
    stretched,
    bouncingAgainst,
    shouldDeferMarket,
    pullbackEntryPrice,
    extAtr: Number(extAtr.toFixed(2)),
    reason
  };
}

/**
 * Smart Portfolio Cap & Scale-In When Winning (9 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]:
 * - ปรับจากล็อกแข็ง 3 ไม้รวม เป็นรองรับครบ 6 คู่เงิน (6 ไม้) และขยายได้ถึง 8 ไม้ถ้าพอร์ตยังบวกหรือสัญญาณถูกทาง >= 72%
 * - ต่อคู่เงินเมื่อ Balance < 500: ปกติ 1 ไม้/คู่ แต่ถ้าไม้เดิมในคู่นั้นกำลังกำไรสุทธิ (> 0) และสัญญาณมั่นใจ >= 72% อนุญาต Scale-In ได้ 2 ไม้/คู่
 */
function evaluatePortfolioCap({ openPositions = [], marketId, balance = 500, isCent = false, winProbability = 55, currentPrice = 0, unlimitedByConfidence = false } = {}) {
  if (unlimitedByConfidence) {
    return { allowed: true, code: 'OK', reason: '' };
  }
  const list = Array.isArray(openPositions) ? openPositions : [];
  const safeBal = Number(balance || 500);
  const winProb = Number(winProbability || 0);
  if (!isCent && safeBal < 1000) {
    const totalFloatingUsd = list.reduce((sum, p) => sum + Number(p.unrealizedPnlUsd ?? p.pnlUsd ?? 0), 0);
    const effectivePortfolioCap = (totalFloatingUsd >= 0 || winProb >= 72) ? 8 : 6;
    if (list.length >= effectivePortfolioCap) {
      return {
        allowed: false,
        code: 'PORTFOLIO_MAX_POS_SKIP',
        reason: `จำกัดออเดอร์รวมไม่เกิน ${effectivePortfolioCap} ไม้ (ถืออยู่ ${list.length} ไม้, Balance ${safeBal.toFixed(2)}) เพื่อกัน Margin Stop-Out`
      };
    }
  }
  if (!isCent && safeBal < 500) {
    const sameMarketOrders = list.filter((p) => p.marketId === marketId);
    if (sameMarketOrders.length >= 1) {
      const sameMarketProfit = sameMarketOrders.reduce((sum, p) => {
        if (Number.isFinite(Number(p.unrealizedPnlUsd))) return sum + Number(p.unrealizedPnlUsd);
        const px = Number(currentPrice || p.entryPrice || 0);
        const diff = p.side === 'BUY' ? (px - Number(p.entryPrice || 0)) : (Number(p.entryPrice || 0) - px);
        return sum + diff * Number(p.units || 1);
      }, 0);
      const allowScaleIn = sameMarketProfit > 0 && winProb >= 72 && sameMarketOrders.length < 2;
      if (!allowScaleIn) {
        return {
          allowed: false,
          code: 'MARKET_MAX_POS_SKIP',
          reason: `จำกัด 1 ไม้ต่อคู่เงินเมื่อ Balance < 500 (ยกเว้นไม้เดิมกำลังบวกและมั่นใจ >= 72%)`
        };
      }
    }
  }
  return { allowed: true, code: 'OK', reason: '' };
}

/**
 * ตรวจสอบว่า Error จาก MT5/Broker เป็นข้อจำกัดจำนวนไม้, Margin หรือ Volume Limit ของโบรกเกอร์หรือไม่ (9 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 */
function isBrokerOrderLimitError(errMsg = '') {
  const txt = String(errMsg || '').trim();
  if (!txt) return false;
  return /no money|not enough|margin|10019|10022|10035|max.*order|too many|volume.*limit|orders?\s*limit|exceeded/i.test(txt);
}

/**
 * เรียงลำดับออเดอร์ที่เปิดอยู่จาก "เสียหายน้อยที่สุด (กำไรสูงสุด/ขาดทุนน้อยสุด) -> เสียหายมากสุด"
 * เพื่อใช้ตัด Cutloss แบบเสียหายน้อยที่สุดแล้วรีเซ็ตระบบเมื่อติดข้อจำกัด Broker (9 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 */
function sortPositionsLeastDamageFirst(openPositions = [], latestAnalyses = {}) {
  const list = Array.isArray(openPositions) ? [...openPositions] : [];
  const calcPnl = (pos) => {
    if (Number.isFinite(Number(pos?.unrealizedPnlUsd))) return Number(pos.unrealizedPnlUsd);
    const entry = Number(pos?.entryPrice || 0);
    const cur = Number(latestAnalyses?.[pos?.marketId]?.price || entry);
    const diff = pos?.side === 'BUY' ? (cur - entry) : (entry - cur);
    return Number((diff * Number(pos?.units || 0)).toFixed(2));
  };
  return list.sort((a, b) => calcPnl(b) - calcPnl(a));
}

/**
 * สุ่มระยะเวลาประมวลผล AI รอบถัดไป 0 - 5 นาที (0 - 300,000 ms) เพื่อความเป็นธรรมชาติเหมือนคนคิด (1 ธ.ค. ผู้ใช้สั่ง)
 */
function pickRandomAiTtlMs() {
  return Math.floor(Math.random() * 300_001);
}

/**
 * บริหารความเสี่ยงระดับพอร์ต: เปิดไม้ทำกำไรต่อเนื่องได้เรื่อยๆ (ไม้ที่กันทุน Break-Even แล้วไม่นับเป็นความเสี่ยงสะสม) (2 ธ.ค. ผู้ใช้สั่ง)
 */
function confirmSignalWithHysteresis(
  trackerMap,
  marketId,
  rawSignal,
  isStandBy = false,
  nowMs = Date.now(),
  minConfirmTicks = 3,
  minConfirmMs = 2000
) {
  /**
   * Anti-Flicker Signal Confirmation (3 ธ.ค. 2026 ผู้ใช้สั่ง):
   * ป้องกัน Score/% แกว่งรายวินาทีแล้วสั่งปิด-เปิดไม้รัวๆ จนเสีย Spread
   * ต้องยืนยันสัญญาณใหม่ต่อเนื่องครบ minConfirmTicks และ minConfirmMs ก่อนสลับทิศหรือสั่ง HOLD
   */
  const target = (isStandBy || rawSignal === 'HOLD') ? 'HOLD' : (rawSignal === 'BUY' || rawSignal === 'SELL' ? rawSignal : 'HOLD');
  const map = trackerMap && typeof trackerMap === 'object' ? trackerMap : {};
  const entry = map[marketId];
  if (!entry) {
    map[marketId] = {
      stableSignal: target,
      pendingSignal: target,
      pendingCount: 1,
      pendingSince: nowMs
    };
    return { confirmedSignal: target, prevSignal: target, changed: false, isTransitioning: false, pendingTarget: null, pendingCount: 1 };
  }
  if (target === entry.stableSignal) {
    entry.pendingSignal = target;
    entry.pendingCount = 1;
    entry.pendingSince = nowMs;
    return { confirmedSignal: entry.stableSignal, prevSignal: entry.stableSignal, changed: false, isTransitioning: false, pendingTarget: null, pendingCount: 1 };
  }
  if (entry.pendingSignal === target) {
    entry.pendingCount += 1;
  } else {
    entry.pendingSignal = target;
    entry.pendingCount = 1;
    entry.pendingSince = nowMs;
  }
  const elapsedMs = Math.max(0, nowMs - Number(entry.pendingSince || nowMs));
  if (entry.pendingCount >= minConfirmTicks && elapsedMs >= minConfirmMs) {
    const prevSignal = entry.stableSignal;
    entry.stableSignal = target;
    entry.pendingSignal = target;
    entry.pendingCount = 1;
    entry.pendingSince = nowMs;
    return { confirmedSignal: target, prevSignal, changed: true, isTransitioning: false, pendingTarget: null, pendingCount: 1 };
  }
  return {
    confirmedSignal: entry.stableSignal,
    prevSignal: entry.stableSignal,
    changed: false,
    isTransitioning: true,
    pendingTarget: target,
    pendingCount: entry.pendingCount
  };
}

function evaluatePortfolioRisk({ openPositions = [], balance = 500, marketId = 'XAUUSD', signal = 'HOLD', nextRiskAmount = 0, winProbability = 55, aiAnalysis = null, entryPrice = 0, atr14 = 0, useMaxLotCap = false, minLot = 0.01, maxLot = 0.5, nextLot = 0.01 } = {}) {
  const safeBal = Math.max(10, Number(balance || 500));
  const list = Array.isArray(openPositions) ? openPositions : [];
  const isBreakEvenSecured = (p) => {
    if (p?.breakEvenActivated) return true;
    const entry = Number(p?.entryPrice || 0);
    const sl = Number(p?.stopLoss || 0);
    if (!entry || !sl) return false;
    return p?.side === 'BUY' ? sl >= entry : sl <= entry;
  };
  const atRiskList = list.filter((p) => !isBreakEvenSecured(p));
  const sameMarket = list.filter((p) => p.marketId === marketId);
  const sameMarketAtRisk = atRiskList.filter((p) => p.marketId === marketId);
  const maxPerMarket = 5;
  const maxTotal = Object.keys(TRADING_MARKETS).length * maxPerMarket; // 20 ไม้รวม (5 ไม้ต่อคู่เงิน)

  let cappedLot = Number(nextLot || minLot || 0.01);
  if (useMaxLotCap) {
    // หลักการ MM แบบ Cumulative Max-Lot ต่อคู่เงิน (3 ธ.ค. 2026 ผู้ใช้สั่ง): ไม่จำกัดจำนวนไม้ และไม่สนฝั่ง ขอแค่ผลรวม Lot <= maxLot
    const usedLotForMarket = Number(sameMarket.reduce((s, p) => s + Math.max(0, Number(p.lot || 0)), 0).toFixed(2));
    const safeMinLot = Math.max(0.01, Number(minLot || 0.01));
    const safeMaxLot = Math.max(safeMinLot, Number(maxLot || 0.5));
    const remainingLot = Number((safeMaxLot - usedLotForMarket).toFixed(2));
    if (remainingLot < safeMinLot) {
      return {
        allowed: false,
        lotScale: 1,
        cappedLot: 0,
        usedLotForMarket,
        remainingLot,
        totalRiskPct: 0,
        openCount: list.length,
        sameMarketCount: sameMarket.length,
        reason: `${marketId} สะสมครบเพดาน Max Lot (${usedLotForMarket}/${safeMaxLot} lot) แล้ว`
      };
    }
    cappedLot = Math.max(safeMinLot, Math.min(remainingLot, cappedLot));
  } else {
    if (sameMarket.length >= maxPerMarket) {
      return { allowed: false, lotScale: 1, totalRiskPct: 0, openCount: list.length, sameMarketCount: sameMarket.length, reason: `${marketId} เปิดครบ ${maxPerMarket} ไม้แล้ว (จำกัดไม่เกิน ${maxPerMarket} ไม้ต่อคู่เงิน)` };
    }
    // Single-Direction Lock: ในคู่เงินเดียวกันเลือกเพียงทิศทางเดียว ห้ามเปิด BUY และ SELL สวนทางกันจน TP/SL ทับกัน (2 ธ.ค. ผู้ใช้สั่ง)
    const oppositeOrder = (signal === 'BUY' || signal === 'SELL') ? sameMarket.find((p) => p.side && p.side !== signal) : null;
    if (oppositeOrder) {
      return {
        allowed: false,
        lotScale: 1,
        totalRiskPct: 0,
        openCount: list.length,
        sameMarketCount: sameMarket.length,
        reason: `${marketId} กำลังถือฝั่ง ${oppositeOrder.side} อยู่ — เลือกทางเดียว ไม่เปิด ${signal} สวนทาง`
      };
    }
    if (list.length >= maxTotal) {
      return { allowed: false, lotScale: 1, totalRiskPct: 0, openCount: list.length, sameMarketCount: sameMarket.length, reason: `เปิดครบโควตาพอร์ตแล้ว (${list.length}/${maxTotal} ไม้)` };
    }
  }
  if (!useMaxLotCap && sameMarketAtRisk.length >= 1 && aiAnalysis && aiAnalysis.allowAdditionalOrder === false) {
    return { allowed: false, lotScale: 1, totalRiskPct: 0, openCount: list.length, sameMarketCount: sameMarket.length, reason: `AI ประเมินความเสี่ยงแล้ว: ยังไม่ควรเปิดไม้เพิ่มใน ${marketId}` };
  }
  // Min Entry Spacing Guard: ในโหมด Max-Lot MM ลดเหลือ 0.15x ATR เพื่อให้ออกไม้ถี่ได้ (3 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (sameMarket.length >= 1 && Number(entryPrice) > 0 && Number(atr14) > 0) {
    const minSpacing = Number(atr14) * (useMaxLotCap ? 0.15 : 0.5);
    const tooClose = sameMarket.find((p) => Number(p.entryPrice) > 0 && Math.abs(Number(p.entryPrice) - Number(entryPrice)) < minSpacing);
    if (tooClose) {
      return {
        allowed: false,
        lotScale: 1,
        cappedLot: 0,
        totalRiskPct: 0,
        openCount: list.length,
        sameMarketCount: sameMarket.length,
        reason: `${marketId} ราคาเข้า (${Number(entryPrice)}) ใกล้ไม้เดิม (${tooClose.entryPrice}) เกินไป (< ${useMaxLotCap ? '0.15' : '0.5'}x ATR)`
      };
    }
  }

  // ปลดล็อก Risk% Cap (ไม่ปฏิเสธ Order จาก projectedRiskPct ตามที่ผู้ใช้สั่ง) แต่คงคำนวณ % ไว้แสดงผล (2 ธ.ค. ผู้ใช้สั่ง)
  const currentRisk = atRiskList.reduce((sum, p) => sum + Math.max(0, Number(p.riskUsd || 0)), 0);
  const projectedRiskPct = Number((((currentRisk + Math.max(0, Number(nextRiskAmount || 0))) / safeBal) * 100).toFixed(2));

  // USD Correlation Guard: XAUUSD/EURUSD/GBPUSD BUY = Short USD, USDJPY BUY = Long USD
  const usdDirOf = (mId, s) => {
    const isBuy = s === 'BUY';
    if (mId === 'USDJPY') return isBuy ? 'LONG_USD' : 'SHORT_USD';
    return isBuy ? 'SHORT_USD' : 'LONG_USD';
  };
  const targetUsdDir = usdDirOf(marketId, signal);
  const sameUsdCount = atRiskList.filter((p) => usdDirOf(p.marketId, p.side) === targetUsdDir).length;
  const lotScale = sameUsdCount >= 3 ? 0.5 : 1.0;

  return {
    allowed: true,
    lotScale,
    cappedLot,
    totalRiskPct: projectedRiskPct,
    openCount: list.length,
    sameMarketCount: sameMarketAtRisk.length,
    reason: lotScale < 1 ? `ผ่านเกณฑ์ (ลด Lot 50% กันซ้ำทาง ${targetUsdDir})` : `ผ่านเกณฑ์ (${projectedRiskPct}% • No Risk% Block)`
  };
}

/**
 * ระบบวิเคราะห์ความเสี่ยงและรวบปิดหลายไม้แบบ Hybrid (2 ธ.ค. ผู้ใช้สั่ง):
 * 1) Per-Pair Net-Profit Basket Trailing / Target (เฉพาะคู่ที่มี >= 2 ไม้)
 * 2) Per-Pair Basket Cut-Loss (เฉพาะคู่ที่มี >= 2 ไม้)
 * 3) Portfolio Emergency Drawdown Guard (รวบปิดชุดที่ขาดทุนหนักที่สุดเมื่อพอร์ตรวมติดลบเกินเพดาน)
 */
function evaluateBasketRiskAndClose({
  openPositions = [],
  latestAnalyses = {},
  balance = 500,
  basketPeakPnlByMarket = {},
  pairProfitArmPct = 0.8,
  pairProfitTargetPct = 1.5,
  pairProfitGivebackRatio = 0.6,
  pairCutLossPct = -3.0,
  portfolioCutLossPct = -6.0,
  portfolioProfitTargetPct = 0,
  portfolioPeakPnlUsd = 0,
  portfolioProfitArmPct = 0,
  portfolioGivebackRatio = 0.50,
  gracePeriodMs = 20_000
} = {}) {
  const safeBal = Math.max(10, Number(balance || 500));
  const list = Array.isArray(openPositions) ? openPositions : [];
  const nextBasketPeakByMarket = { ...(basketPeakPnlByMarket && typeof basketPeakPnlByMarket === 'object' ? basketPeakPnlByMarket : {}) };

  const byMarket = {};
  let portfolioNetPnlUsd = 0;

  for (const pos of list) {
    if (!pos || !pos.marketId) continue;
    const entry = Number(pos.entryPrice || 0);
    const curPrice = Number(latestAnalyses?.[pos.marketId]?.price || entry);
    const diff = pos.side === 'BUY' ? (curPrice - entry) : (entry - curPrice);
    const units = Number(pos.units || 0);
    const hasMt5Profit = pos.executionMode === 'MT5_LOCAL' && pos.mt5Profit !== undefined && pos.mt5Profit !== null && Number.isFinite(Number(pos.mt5Profit));
    const pnlUsd = hasMt5Profit ? Number(Number(pos.mt5Profit).toFixed(2)) : Number((diff * units).toFixed(2));
    const openedMs = pos.openedAt ? Date.parse(pos.openedAt) : 0;
    const ageMs = openedMs > 0 ? (Date.now() - openedMs) : 999_999;
    const inGracePeriod = ageMs >= 0 && ageMs < Math.max(0, Number(gracePeriodMs || 0));
    portfolioNetPnlUsd = Number((portfolioNetPnlUsd + pnlUsd).toFixed(2));
    if (!byMarket[pos.marketId]) byMarket[pos.marketId] = [];
    byMarket[pos.marketId].push({ pos, exitPrice: curPrice, pnlUsd, inGracePeriod });
  }

  const closeItems = [];
  const closedMarketIds = new Set();
  const actions = [];
  const pairSummaries = {};

  // 1) Portfolio Peak Trailing Close (9 ธ.ค. 2026 ผู้ใช้สั่ง): เมื่อกำไรรวมถึง +1% ของ Balance ให้เริ่มจำยอดสูงสุด (Peak)
  // หากยอดกำไรลดลงเกิน 50% ของยอดสูงสุดที่เคยทำได้ (เช่น ได้ 20 Cent แล้วลดลงต่ำกว่า 10 Cent) ให้ปิด Order ทั้งหมดทันที
  const totalPortfolioPct = Number(((portfolioNetPnlUsd / safeBal) * 100).toFixed(2));
  let nextPortfolioPeakPnlUsd = list.length === 0 ? 0 : Number(portfolioPeakPnlUsd || 0);
  if (portfolioProfitArmPct > 0 && list.length > 0) {
    if (totalPortfolioPct >= portfolioProfitArmPct || nextPortfolioPeakPnlUsd > 0) {
      nextPortfolioPeakPnlUsd = Number(Math.max(nextPortfolioPeakPnlUsd, portfolioNetPnlUsd).toFixed(2));
    }
    const peakArmedPct = (nextPortfolioPeakPnlUsd / safeBal) * 100;
    if (nextPortfolioPeakPnlUsd > 0 && peakArmedPct >= portfolioProfitArmPct && portfolioNetPnlUsd <= nextPortfolioPeakPnlUsd * portfolioGivebackRatio) {
      for (const [marketId, items] of Object.entries(byMarket)) {
        closedMarketIds.add(marketId);
        delete nextBasketPeakByMarket[marketId];
        for (const it of items) {
          closeItems.push({ id: it.pos.id, marketId, exitPrice: it.exitPrice, pnlUsd: it.pnlUsd, reason: 'PORTFOLIO_PEAK_TRAILING_CLOSE' });
        }
        pairSummaries[marketId] = {
          count: items.length,
          netPnlUsd: Number(items.reduce((s, it) => s + it.pnlUsd, 0).toFixed(2)),
          netPnlPct: Number(((items.reduce((s, it) => s + it.pnlUsd, 0) / safeBal) * 100).toFixed(2)),
          peakPnlUsd: 0
        };
      }
      actions.push({
        type: 'PORTFOLIO_PEAK_TRAILING',
        marketId: 'ALL',
        reason: 'PORTFOLIO_PEAK_TRAILING_CLOSE',
        count: closeItems.length,
        netPnlUsd: portfolioNetPnlUsd,
        peakPnlUsd: nextPortfolioPeakPnlUsd,
        netPnlPct: totalPortfolioPct
      });
      return {
        closeItems,
        actions,
        nextBasketPeakByMarket,
        nextPortfolioPeakPnlUsd: 0,
        portfolioNetPnlUsd,
        portfolioNetPnlPct: totalPortfolioPct,
        pairSummaries
      };
    }
  }

  // 2) Portfolio Global Profit Close (กรณีกำหนด target ปิดทันที)
  if (portfolioProfitTargetPct > 0 && list.length > 0 && portfolioNetPnlUsd > 0 && totalPortfolioPct >= portfolioProfitTargetPct) {
    for (const [marketId, items] of Object.entries(byMarket)) {
      closedMarketIds.add(marketId);
      delete nextBasketPeakByMarket[marketId];
      for (const it of items) {
        closeItems.push({ id: it.pos.id, marketId, exitPrice: it.exitPrice, pnlUsd: it.pnlUsd, reason: 'PORTFOLIO_PROFIT_TARGET_CLOSE' });
      }
      pairSummaries[marketId] = {
        count: items.length,
        netPnlUsd: Number(items.reduce((s, it) => s + it.pnlUsd, 0).toFixed(2)),
        netPnlPct: Number(((items.reduce((s, it) => s + it.pnlUsd, 0) / safeBal) * 100).toFixed(2)),
        peakPnlUsd: 0
      };
    }
    actions.push({
      type: 'PORTFOLIO_PROFIT_TARGET',
      marketId: 'ALL',
      reason: 'PORTFOLIO_PROFIT_TARGET_CLOSE',
      count: closeItems.length,
      netPnlUsd: portfolioNetPnlUsd,
      netPnlPct: totalPortfolioPct
    });
    return {
      closeItems,
      actions,
      nextBasketPeakByMarket,
      nextPortfolioPeakPnlUsd: 0,
      portfolioNetPnlUsd,
      portfolioNetPnlPct: totalPortfolioPct,
      pairSummaries
    };
  }

  for (const [marketId, items] of Object.entries(byMarket)) {
    const netPnlUsd = Number(items.reduce((s, it) => s + it.pnlUsd, 0).toFixed(2));
    const netPnlPct = Number(((netPnlUsd / safeBal) * 100).toFixed(2));

    if (items.length < 2) {
      delete nextBasketPeakByMarket[marketId];
      pairSummaries[marketId] = { count: items.length, netPnlUsd, netPnlPct, peakPnlUsd: 0 };
      continue;
    }

    const hasBuy = items.some((it) => it.pos.side === 'BUY');
    const hasSell = items.some((it) => it.pos.side === 'SELL');
    const isHedgedPair = hasBuy && hasSell;
    const allOutsideGrace = items.every((it) => !it.inGracePeriod);

    // Hedge Recovery Mode (9 ธ.ค. 2026 ผู้ใช้สั่ง): เมื่อถือทั้ง BUY และ SELL (กันทุนออกแล้ว) ห้าม Cutloss เด็ดขาด — รอจนผลรวมกำไรสุทธิค่อยปิดรวบแล้วออกไม้ใหม่ทันที
    if (isHedgedPair) {
      const hedgeProfitReady = allOutsideGrace && netPnlUsd > 0 && (netPnlPct >= 0.15 || netPnlUsd >= 0.50);
      if (hedgeProfitReady) {
        closedMarketIds.add(marketId);
        delete nextBasketPeakByMarket[marketId];
        for (const it of items) {
          closeItems.push({ id: it.pos.id, marketId, exitPrice: it.exitPrice, pnlUsd: it.pnlUsd, reason: 'HEDGE_RECOVERY_PROFIT_CLOSE' });
        }
        actions.push({ type: 'HEDGE_RECOVERY_PROFIT', marketId, reason: 'HEDGE_RECOVERY_PROFIT_CLOSE', count: items.length, netPnlUsd, netPnlPct });
      }
      pairSummaries[marketId] = { count: items.length, netPnlUsd, netPnlPct, peakPnlUsd: 0, isHedgedPair: true };
      continue;
    }

    if (allOutsideGrace && netPnlPct <= pairCutLossPct) {
      closedMarketIds.add(marketId);
      delete nextBasketPeakByMarket[marketId];
      for (const it of items) {
        closeItems.push({ id: it.pos.id, marketId, exitPrice: it.exitPrice, pnlUsd: it.pnlUsd, reason: 'BASKET_PAIR_CUTLOSS' });
      }
      actions.push({ type: 'PAIR_CUTLOSS', marketId, reason: 'BASKET_PAIR_CUTLOSS', count: items.length, netPnlUsd, netPnlPct });
      pairSummaries[marketId] = { count: items.length, netPnlUsd, netPnlPct, peakPnlUsd: 0 };
      continue;
    }

    const prevPeak = Number(nextBasketPeakByMarket[marketId] || 0);
    let peakPnlUsd = prevPeak;
    if (netPnlPct >= pairProfitArmPct || prevPeak > 0) {
      peakPnlUsd = Number(Math.max(prevPeak, netPnlUsd).toFixed(2));
      nextBasketPeakByMarket[marketId] = peakPnlUsd;
    }

    const peakPct = (peakPnlUsd / safeBal) * 100;
    const hitTarget = netPnlPct >= pairProfitTargetPct;
    const hitGiveback = peakPnlUsd > 0 && peakPct >= pairProfitArmPct && netPnlUsd > 0 && netPnlUsd <= peakPnlUsd * pairProfitGivebackRatio;

    if (hitTarget || hitGiveback) {
      closedMarketIds.add(marketId);
      delete nextBasketPeakByMarket[marketId];
      for (const it of items) {
        closeItems.push({ id: it.pos.id, marketId, exitPrice: it.exitPrice, pnlUsd: it.pnlUsd, reason: 'BASKET_NET_PROFIT' });
      }
      actions.push({ type: 'PAIR_NET_PROFIT', marketId, reason: 'BASKET_NET_PROFIT', count: items.length, netPnlUsd, netPnlPct });
    }

    pairSummaries[marketId] = { count: items.length, netPnlUsd, netPnlPct, peakPnlUsd };
  }

  for (const mId of Object.keys(nextBasketPeakByMarket)) {
    if (!byMarket[mId] || byMarket[mId].length < 2) {
      delete nextBasketPeakByMarket[mId];
    }
  }

  const portfolioNetPnlPct = Number(((portfolioNetPnlUsd / safeBal) * 100).toFixed(2));
  let remainingPortfolioPnlUsd = Number(
    Object.entries(byMarket)
      .filter(([mId]) => !closedMarketIds.has(mId))
      .reduce((sum, [, items]) => sum + items.reduce((s, it) => s + it.pnlUsd, 0), 0)
      .toFixed(2)
  );
  let remainingPortfolioPnlPct = Number(((remainingPortfolioPnlUsd / safeBal) * 100).toFixed(2));

  if (remainingPortfolioPnlPct <= portfolioCutLossPct) {
    const losingMarkets = Object.entries(byMarket)
      .filter(([mId, items]) => {
        if (closedMarketIds.has(mId)) return false;
        const hasB = items.some((it) => it.pos.side === 'BUY');
        const hasS = items.some((it) => it.pos.side === 'SELL');
        return !(hasB && hasS); // คู่ที่ Hedge 2 ทางอยู่ (กันทุนออกแล้ว) ไม่โดน Portfolio Cutloss (9 ธ.ค. 2026)
      })
      .map(([mId, items]) => ({
        marketId: mId,
        items,
        allOutsideGrace: items.every((it) => !it.inGracePeriod),
        netPnlUsd: Number(items.reduce((s, it) => s + it.pnlUsd, 0).toFixed(2))
      }))
      .filter((m) => m.netPnlUsd < 0 && m.allOutsideGrace)
      .sort((a, b) => a.netPnlUsd - b.netPnlUsd);

    for (const lm of losingMarkets) {
      if (remainingPortfolioPnlPct > portfolioCutLossPct) break;
      closedMarketIds.add(lm.marketId);
      delete nextBasketPeakByMarket[lm.marketId];
      for (const it of lm.items) {
        closeItems.push({ id: it.pos.id, marketId: lm.marketId, exitPrice: it.exitPrice, pnlUsd: it.pnlUsd, reason: 'PORTFOLIO_DD_CUTLOSS' });
      }
      const lmPct = Number(((lm.netPnlUsd / safeBal) * 100).toFixed(2));
      actions.push({ type: 'PORTFOLIO_DD_CUTLOSS', marketId: lm.marketId, reason: 'PORTFOLIO_DD_CUTLOSS', count: lm.items.length, netPnlUsd: lm.netPnlUsd, netPnlPct: lmPct });
      remainingPortfolioPnlUsd = Number((remainingPortfolioPnlUsd - lm.netPnlUsd).toFixed(2));
      remainingPortfolioPnlPct = Number(((remainingPortfolioPnlUsd / safeBal) * 100).toFixed(2));
    }
  }

  return {
    closeItems,
    actions,
    pairSummaries,
    portfolioNetPnlUsd,
    portfolioNetPnlPct,
    nextBasketPeakByMarket,
    nextPortfolioPeakPnlUsd
  };
}

/**
 * ระบบปิดรวมไม้ขาดทุนที่ -5% ของทุน แล้วเปิดไม้สวนในคู่เงินและขนาด Lot เดิมเท่าจำนวนที่ปิดไป (9 ธ.ค. 2026 ผู้ใช้สั่ง)
 * - นับเฉพาะไม้ที่ติดลบ (pnlUsd < 0) และพ้น Grace Period (60s) เพื่อกันสลับไปมาทันทีจากค่า Spread
 * - เมื่อยอดขาดทุนรวมถึง <= -5.0% ของ Balance -> ปิดไม้ขาดทุนทุกไม้ แล้วเปิดไม้สวนตรงข้าม 1:1 ทันที
 */
function evaluateFivePctLossReverse({
  openPositions = [],
  latestAnalyses = {},
  balance = 500,
  lossTriggerPct = -5.0,
  gracePeriodMs = 60_000
} = {}) {
  const safeBal = Math.max(10, Number(balance || 500));
  const list = Array.isArray(openPositions) ? openPositions : [];
  const losingPositions = [];
  let totalLosingPnlUsd = 0;

  for (const pos of list) {
    if (!pos || !pos.marketId) continue;
    const entry = Number(pos.entryPrice || 0);
    const curPrice = Number(latestAnalyses?.[pos.marketId]?.price || entry);
    const diff = pos.side === 'BUY' ? (curPrice - entry) : (entry - curPrice);
    const units = Number(pos.units || 0);
    const hasMt5Profit = pos.executionMode === 'MT5_LOCAL' && pos.mt5Profit !== undefined && pos.mt5Profit !== null && Number.isFinite(Number(pos.mt5Profit));
    const pnlUsd = hasMt5Profit ? Number(Number(pos.mt5Profit).toFixed(2)) : Number((diff * units).toFixed(2));
    if (pnlUsd >= 0) continue;

    const openedMs = pos.openedAt ? Date.parse(pos.openedAt) : 0;
    const ageMs = openedMs > 0 ? (Date.now() - openedMs) : 999_999;
    if (ageMs >= 0 && ageMs < Math.max(0, Number(gracePeriodMs || 0))) continue;

    losingPositions.push({ pos, exitPrice: curPrice, pnlUsd });
    totalLosingPnlUsd = Number((totalLosingPnlUsd + pnlUsd).toFixed(2));
  }

  const losingPct = Number(((totalLosingPnlUsd / safeBal) * 100).toFixed(2));
  const triggered = losingPositions.length > 0 && losingPct <= Number(lossTriggerPct);
  return { triggered, losingPositions, totalLosingPnlUsd, losingPct };
}

/**
 * คำนวณราคาเข้าและประเภท Pending Order (BUY_LIMIT / SELL_LIMIT / BUY_STOP / SELL_STOP)
 * พร้อม SL/TP ที่ผ่าน Broker Cap เพื่อไม่ให้เข้ากลางทาง (2 ธ.ค. ผู้ใช้สั่ง)
 */
const HYBRID_MARKET_PLANS = new Set([
  TRADING_PLANS.SCALP_SESSION_SWEEP,
  TRADING_PLANS.SCALP_BREAKOUT_MOMENTUM,
  TRADING_PLANS.SCALP_SUPERTREND_ADX,
  TRADING_PLANS.SCALP_EMA_MICRO_CROSS
]);

/**
 * ตัดสินใจว่าจะเปิด Market Order ทันทีหรือไม่ (6 ธ.ค. 2026 ผู้ใช้สั่ง):
 *  - มั่นใจสูง (winProbability >= 75%) -> เปิด MARKET ทันที ไม่ต้องรอ Pending
 *  - ออกไม้แก้ (M15 Sub-Trend Flip) หรือจังหวะไส้ M15 เวลาใกล้หมด (M15_UPPER_WICK_SWEEP_EXPIRY) -> เปิด MARKET ทันที
 *  - แผนใน HYBRID_MARKET_PLANS -> เปิด MARKET ทันที (ยกเว้นช่วง Volatility Spike)
 */
function shouldUseInstantMarket({ winProbability = 0, activePlan = '', m15Pattern = '', isRecoveryFlip = false, isVolatilitySpike = false } = {}) {
  if (isVolatilitySpike) return false;
  if (HYBRID_MARKET_PLANS.has(activePlan)) return true;
  if (Number(winProbability || 0) >= 75) return true;
  if (Boolean(isRecoveryFlip) || m15Pattern === 'M15_UPPER_WICK_SWEEP_EXPIRY') return true;
  return false;
}

function computePendingOrderSetup({ signal, price, atr14 = 0, stopLoss, takeProfit, decimals = 2, brokerCap = null, activePlan = 'PLAN_A_FRACTALS' } = {}) {
  if ((signal !== 'BUY' && signal !== 'SELL') || !Number.isFinite(price) || price <= 0) return null;
  const brokerMinDist = Math.max(0, Number(brokerCap?.minStopDist || 0));
  const slDist = Math.max(Math.abs(price - Number(stopLoss || price)), brokerMinDist, Math.pow(10, -decimals) * 10);
  const tpDist = Math.max(Math.abs(Number(takeProfit || price) - price), slDist * 4.5, brokerMinDist * 2.0);

  // Hybrid Execution: แผนโมเมนตัม/Sweep เปิด MARKET ทันทีไม่ตกรถ; แผนดักโซน/Fractals ใช้ Pending LIMIT รอราคาย่อ (2 ธ.ค. ผู้ใช้สั่ง)
  if (HYBRID_MARKET_PLANS.has(activePlan)) {
    const mktEntry = Number(price.toFixed(decimals));
    const mktSl = Number((signal === 'BUY' ? (mktEntry - slDist) : (mktEntry + slDist)).toFixed(decimals));
    const mktTp = Number((signal === 'BUY' ? (mktEntry + tpDist) : (mktEntry - tpDist)).toFixed(decimals));
    return { executionType: 'MARKET', orderType: signal, entryPrice: mktEntry, stopLoss: mktSl, takeProfit: mktTp };
  }

  const entryOffset = Math.max(brokerMinDist, Number(atr14 || 0) * 0.25, slDist * 0.25);

  // Trend Pullback (Plan B) ใช้ STOP ตามโครงสร้างเทรนด์; แผนอื่นๆ ใช้ LIMIT รอราคาย่อเข้าโซนคุ้มค่า (2 ธ.ค. ผู้ใช้สั่ง)
  const useStop = activePlan === TRADING_PLANS.PLAN_B_TREND_PULLBACK;
  let orderType = 'BUY_LIMIT';
  let entryPrice = price - entryOffset;
  if (signal === 'BUY') {
    orderType = useStop ? 'BUY_STOP' : 'BUY_LIMIT';
    entryPrice = useStop ? (price + entryOffset) : (price - entryOffset);
  } else {
    orderType = useStop ? 'SELL_STOP' : 'SELL_LIMIT';
    entryPrice = useStop ? (price - entryOffset) : (price + entryOffset);
  }
  entryPrice = Number(entryPrice.toFixed(decimals));
  const pendingSl = Number((signal === 'BUY' ? (entryPrice - slDist) : (entryPrice + slDist)).toFixed(decimals));
  const pendingTp = Number((signal === 'BUY' ? (entryPrice + tpDist) : (entryPrice - tpDist)).toFixed(decimals));
  return { executionType: 'PENDING', orderType, entryPrice, stopLoss: pendingSl, takeProfit: pendingTp };
}

/**
 * ออกไม้แบบ Stop + Limit ควบคู่กันเมื่อสัญญาณมา (3 ธ.ค. 2026 ผู้ใช้สั่ง):
 * - ขาหลัก (primary): MARKET หรือ STOP ตามน้ำ (BUY_STOP / SELL_STOP)
 * - ขาคู่ (companionLimit): LIMIT ดักย่อ/ดักเด้ง (BUY_LIMIT / SELL_LIMIT) ควบคู่กัน
 */
/**
 * สถิติระยะ SL ขั้นต่ำแยกตามคู่เงินและฝั่ง BUY/SELL จากประวัติย่อสูงสุดจริงใน D1 agent_trade_orders (9 ธ.ค. 2026 ผู้ใช้สั่ง)
 * - XAUUSD: ย่อสูงสุด BUY 5.73 / SELL 5.28 → เผื่อกันสะบัด 6.90 / 6.40
 * - BTCUSD: ย่อสูงสุด BUY 193.97 / SELL 183.74 → เผื่อกันสะบัด 225.0 / 215.0
 * - EURUSD/GBPUSD/USDJPY/AUDUSD: ขยายเผื่อสวิงรายฝั่ง 12–25 pips
 */
const PAIR_DIRECTION_MIN_SL_FLOOR = {
  XAUUSD: { BUY: 6.90, SELL: 6.40 },
  BTCUSD: { BUY: 225.0, SELL: 215.0 },
  ETHUSD: { BUY: 7.5, SELL: 7.2 },
  SOLUSD: { BUY: 0.29, SELL: 0.27 },
  EURUSD: { BUY: 0.00180, SELL: 0.00190 },
  GBPUSD: { BUY: 0.00210, SELL: 0.00190 },
  USDJPY: { BUY: 0.250, SELL: 0.240 },
  AUDUSD: { BUY: 0.00120, SELL: 0.00120 }
};

function getPairDirectionalMinSlFloor(marketId, side) {
  const m = PAIR_DIRECTION_MIN_SL_FLOOR[String(marketId || '').toUpperCase()];
  if (!m) return 0;
  return String(side || '').toUpperCase() === 'SELL' ? Number(m.SELL || 0) : Number(m.BUY || 0);
}

function computeDualStopLimitSetup({ signal, price, atr14 = 0, stopLoss, takeProfit, decimals = 2, brokerCap = null, activePlan = 'PLAN_A_FRACTALS', marketId = '' } = {}) {
  if ((signal !== 'BUY' && signal !== 'SELL') || !Number.isFinite(price) || price <= 0) return null;
  const brokerMinDist = Math.max(0, Number(brokerCap?.minStopDist || 0));
  const safeAtr = Math.max(0, Number(atr14 || 0));
  const rawSlDist = Number(stopLoss) > 0 ? Math.abs(price - Number(stopLoss)) : 0;
  const rawTpDist = Number(takeProfit) > 0 ? Math.abs(Number(takeProfit) - price) : 0;
  const dirSlFloor = getPairDirectionalMinSlFloor(marketId, signal);
  // ขยาย SL ตามสถิติย่อสูงสุดของแต่ละคู่เงินและฝั่ง BUY/SELL + กัน SL หด (9 ธ.ค. 2026 ผู้ใช้สั่ง)
  const slDist = Math.max(rawSlDist, safeAtr * 0.85, brokerMinDist, dirSlFloor, Math.pow(10, -decimals) * 10);
  const tpDist = Math.max(rawTpDist, slDist * 1.85, safeAtr * 1.25, brokerMinDist * 2.0);
  const entryOffset = Math.max(brokerMinDist, safeAtr * 0.25, slDist * 0.25);

  let primary;
  if (HYBRID_MARKET_PLANS.has(activePlan)) {
    const mktEntry = Number(price.toFixed(decimals));
    primary = {
      executionType: 'MARKET',
      orderType: signal,
      entryPrice: mktEntry,
      stopLoss: Number((signal === 'BUY' ? (mktEntry - slDist) : (mktEntry + slDist)).toFixed(decimals)),
      takeProfit: Number((signal === 'BUY' ? (mktEntry + tpDist) : (mktEntry - tpDist)).toFixed(decimals))
    };
  } else {
    const stopOrderType = signal === 'BUY' ? 'BUY_STOP' : 'SELL_STOP';
    const stopEntry = Number((signal === 'BUY' ? (price + entryOffset) : (price - entryOffset)).toFixed(decimals));
    primary = {
      executionType: 'PENDING',
      orderType: stopOrderType,
      entryPrice: stopEntry,
      stopLoss: Number((signal === 'BUY' ? (stopEntry - slDist) : (stopEntry + slDist)).toFixed(decimals)),
      takeProfit: Number((signal === 'BUY' ? (stopEntry + tpDist) : (stopEntry - tpDist)).toFixed(decimals))
    };
  }

  const limitOrderType = signal === 'BUY' ? 'BUY_LIMIT' : 'SELL_LIMIT';
  const limitEntry = Number((signal === 'BUY' ? (price - entryOffset) : (price + entryOffset)).toFixed(decimals));
  const companionLimit = {
    executionType: 'PENDING',
    orderType: limitOrderType,
    entryPrice: limitEntry,
    stopLoss: Number((signal === 'BUY' ? (limitEntry - slDist) : (limitEntry + slDist)).toFixed(decimals)),
    takeProfit: Number((signal === 'BUY' ? (limitEntry + tpDist) : (limitEntry - tpDist)).toFixed(decimals))
  };
  return { primary, companionLimit };
}

/*
    สูตรเดี่ยว "M5 Last-2-Minute Follow" (v2.167.0, 10 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
    ปัญหาเดิม : คืน 9 ธ.ค. (691 ไม้) ฝั่งปิดกำไรได้ +549.94 USD แต่ MT5_SL_HIT 62 ไม้ (-560.48) + SOFT_PRE_SL_CLOSE 14 ไม้ (-111.63)
                ดูดกำไรคืนหมด สาเหตุคือ 10+ แผนแย่งกันเปิด/ปิด + SL ไม่ผูกกับโครงสร้างแท่ง
    กฎที่ใช้ตอนนี้ (ทุกคู่เงิน ใช้สูตรนี้สูตรเดียว ปิดสูตรอื่นทั้งหมด) :
      1) เข้าเฉพาะ 2 นาทีสุดท้ายของแท่ง M5 (วินาทีที่ 180–299 ของแท่ง) ตามสีแท่ง M5 ปัจจุบัน
         เขียว (Close > Open) = BUY, แดง (Close < Open) = SELL, ตัวแท่งเล็กกว่า 5% ATR = ถือว่ายังไม่มีสี (HOLD)
      2) SL = ปลายไส้ฝั่งตรงข้ามของแท่ง M5 นั้น + ATR × 0.15 (BUY ใช้ Low − cap / SELL ใช้ High + cap)
      3) ระหว่าง 2 นาทีสุดท้าย ถ้าแท่ง M5 เปลี่ยนสีสวนไม้ → ปิดทันที (กำไรหรือขาดทุนก็ปิด) แล้วเปิดไม้ใหม่ตามสีใหม่
         จำกัดการพลิกไม่เกิน maxFlipsPerCandle ครั้ง/แท่ง กันสะบัดไปมา (ping-pong ที่เคยเจอใน v2.161–v2.166)
      4) แท่ง M5 ที่เปิดไม้ปิดแล้ว → ปิดไม้ทั้งหมดของสูตรนี้ แล้วรอรอบใหม่ (2 นาทีสุดท้ายของแท่งถัดไป)
    หมายเหตุเวลา : ใช้เวลาเครื่อง (wall-clock) หาตำแหน่งในแท่ง เพราะ Server Broker ต่างกันเป็นชั่วโมงเต็ม เฟส 5 นาทีจึงตรงกันเสมอ
*/
const M5_LAST2M_PLAN_ID = 'M5_LAST2M_FOLLOW';
const AI_VISION_PLAN_ID = 'AI_VISION_ANALYST';
const STRATEGY_MODE_AI_VISION_ONLY = 'AI_VISION_ONLY';
const STRATEGY_MODE_M5_LAST2M_ONLY = 'M5_LAST2M_ONLY';
const STRATEGY_MODE_LEGACY = 'LEGACY_MULTI_PLAN';
const AI_VISION_ONLY_CONFIG = {
  refreshIntervalMs: 180_000,
  minConfidence: 65,
  errorCooldownMs: 15_000
};

/** โหมดเริ่มต้น v2.169.0 = AI_VISION_ONLY (AI Vision + AI กราฟคิดคะแนนและเทรดตาม TP/SL ของ AI เท่านั้น) (10 ธ.ค. 2026 ผู้ใช้สั่ง) */
function isAiVisionOnlyMode(ledger = {}) {
  return String(ledger?.strategyMode || STRATEGY_MODE_AI_VISION_ONLY) === STRATEGY_MODE_AI_VISION_ONLY;
}

/** ตรวจว่า TP/SL ที่ AI ให้มาอยู่ถูกฝั่งและห่างจากราคาตลาดเกิน brokerMinDist หรือไม่ */
function resolveAiTpSl({ signal, price, vision = null, analyst = null, decimals = 2, brokerMinDist = 0 } = {}) {
  const px = Number(price || 0);
  if (!(px > 0) || (signal !== 'BUY' && signal !== 'SELL')) return null;
  const minDist = Math.max(Number(brokerMinDist || 0), Math.pow(10, -decimals) * 10);
  const isValid = (sl, tp) => {
    if (!(sl > 0 && tp > 0 && Number.isFinite(sl) && Number.isFinite(tp))) return false;
    return signal === 'BUY'
      ? (sl <= px - minDist && tp >= px + minDist)
      : (sl >= px + minDist && tp <= px - minDist);
  };
  const vOk = vision?.ok && String(vision.visionBias || '').toUpperCase() === signal;
  const aOk = analyst?.ok && String(analyst.aiSignal || '').toUpperCase() === signal;
  const cands = [];
  if (vOk) cands.push({ src: 'VISION', conf: Number(vision.confidence || 0), sl: Number(vision.stopLoss || 0), tp: Number(vision.takeProfit || 0) });
  if (aOk) cands.push({ src: 'ANALYST', conf: Number(analyst.aiConfidence || 0), sl: Number(analyst.stopLoss || 0), tp: Number(analyst.takeProfit || 0) });
  cands.sort((a, b) => b.conf - a.conf);
  for (const c of cands) {
    if (isValid(c.sl, c.tp)) {
      return {
        stopLoss: Number(c.sl.toFixed(decimals)),
        takeProfit: Number(c.tp.toFixed(decimals)),
        stopDist: Number(Math.abs(px - c.sl).toFixed(decimals + 2)),
        source: c.src
      };
    }
  }
  return null;
}

/**
 * รวมคะแนน AI Vision + AI วิเคราะห์กราฟ (10 ธ.ค. 2026 ผู้ใช้สั่ง):
 *  - สวนทางกัน (BUY vs SELL) -> HOLD
 *  - เห็นตรงกัน (BUY+BUY / SELL+SELL) -> เฉลี่ยความมั่นใจ +5%
 *  - ตัวหนึ่ง BUY/SELL อีกตัว NEUTRAL/HOLD -> เข้าตามตัวที่มั่นใจสูง (ต้อง >= minConfidence และมี TP/SL ถูกต้อง)
 */
function combineAiVisionAndAnalyst({ vision = null, analyst = null, price = 0, decimals = 2, brokerMinDist = 0, minConfidence = 65 } = {}) {
  const vBias = vision?.ok ? String(vision.visionBias || 'NEUTRAL').toUpperCase() : 'NEUTRAL';
  const vConf = vision?.ok ? Math.max(0, Math.min(100, Number(vision.confidence || 0))) : 0;
  const aSig = analyst?.ok ? String(analyst.aiSignal || 'HOLD').toUpperCase() : 'HOLD';
  const aConf = analyst?.ok ? Math.max(0, Math.min(100, Number(analyst.aiConfidence || 0))) : 0;
  const vDir = (vBias === 'BUY' || vBias === 'SELL') ? vBias : 'HOLD';
  const aDir = (aSig === 'BUY' || aSig === 'SELL') ? aSig : 'HOLD';
  const base = { signal: 'HOLD', score: 0, stopLoss: 0, takeProfit: 0, stopDist: 0, tpSlSource: '' };

  if (vDir !== 'HOLD' && aDir !== 'HOLD' && vDir !== aDir) {
    return { ...base, reason: `AI เห็นสวนทาง (Vision=${vDir} ${vConf}% vs กราฟ=${aDir} ${aConf}%) → งดเข้า (HOLD)` };
  }
  let dir = 'HOLD';
  let score = 0;
  if (vDir !== 'HOLD' && aDir === vDir) {
    dir = vDir;
    score = Math.min(100, Math.round((vConf + aConf) / 2 + 5));
  } else if (vDir !== 'HOLD') {
    dir = vDir;
    score = Math.round(vConf);
  } else if (aDir !== 'HOLD') {
    dir = aDir;
    score = Math.round(aConf);
  } else {
    return { ...base, reason: 'รอสัญญาณจาก AI Vision / AI วิเคราะห์กราฟ' };
  }
  if (score < Number(minConfidence || 65)) {
    return { ...base, score, reason: `คะแนนรวม AI ${dir} (${score}% < ${minConfidence}%) → รอจังหวะชัดกว่านี้` };
  }
  const tpSl = resolveAiTpSl({ signal: dir, price, vision, analyst, decimals, brokerMinDist });
  if (!tpSl) {
    return { ...base, score, reason: `AI ${dir} (${score}%) แต่ยังไม่มี TP/SL ที่ถูกต้องตามระยะ Broker → ข้าม` };
  }
  return {
    signal: dir,
    score,
    stopLoss: tpSl.stopLoss,
    takeProfit: tpSl.takeProfit,
    stopDist: tpSl.stopDist,
    tpSlSource: tpSl.source,
    reason: `AI (${vDir === aDir ? 'Vision+กราฟตรงกัน' : (vDir !== 'HOLD' ? 'Vision' : 'กราฟ')}) ${dir} ${score}% | SL ${tpSl.stopLoss} / TP ${tpSl.takeProfit} [${tpSl.source}]`
  };
}

/**
 * ============================================================================
 * กลยุทธ์หลักเพียงหนึ่งเดียว v2.173.0 (14 ธ.ค. 2026 ผู้ใช้สั่งยกเครื่องการเทรดใหม่ทั้งหมด) [RULE-17]
 *   M1_ENGULF_BOUNCE — แท่งเทียน 1 นาที (2 แท่งก่อนหน้า Body Engulfing + รอเด้งทะลุ High/Low + เลื่อน SL สูตร Order Manager)
 * ----------------------------------------------------------------------------
 * บริบททางธุรกิจ:
 *   1) ดูแท่ง M1 ที่ปิดแล้ว 2 แท่งก่อนหน้า (prev1 = C[n-3], prev2 = C[n-2]) และแท่งปัจจุบัน (live = C[n-1]):
 *      - ฝั่ง SELL: แท่งแรก (prev1) แดง + แท่งสอง (prev2) เขียวกินเนื้อเทียนแท่งแดงขึ้นไป
 *        (prev2.close > prev1.open และเนื้อเทียนแท่ง 2 > เนื้อเทียนแท่ง 1)
 *        → ตั้งสถานะรอฝั่ง SELL แล้วรอแท่งปัจจุบันเป็นเขียวเด้งสูงกว่า High ของแท่งก่อนหน้า จึงยิง SELL
 *      - ฝั่ง BUY: แท่งแรก (prev1) เขียว + แท่งสอง (prev2) แดงกินเนื้อเทียนแท่งเขียวลงมา
 *        (prev2.close < prev1.open และเนื้อเทียนแท่ง 2 > เนื้อเทียนแท่ง 1)
 *        → ตั้งสถานะรอฝั่ง BUY แล้วรอแท่งปัจจุบันเป็นแดงเด้งลงต่ำกว่า Low ของแท่งก่อนหน้า จึงยิง BUY
 *   2) การปิด Order: ไม่ตั้ง Hard TP สั้น (tp = 0) แต่ใช้สูตร Order Manager อิงเส้นราคา (computeRuleSl)
 *      เลื่อน SL อัตโนมัติทุก Scan (ทอง: ห่างเส้นราคา $2 / ล็อกกำไร ≥ $1 / กันทุน +10 pip, 1 pip = 0.10 และสัดส่วนคู่อื่น)
 *      พร้อมกฎ keepBetterSl = true ห้ามถอย SL ออกให้เสี่ยงขึ้นเด็ดขาด
 *   3) ความต่อเนื่อง: เก็บ m1EngulfState ลง ~/.telmenty/trading/ledger.json [RULE-19]
 *      และคง Category Lock หมวด ORDER_MANAGER (v2.172.0) + Token Refresh (v2.171.0) ไว้ครบ 100%
 * ============================================================================
 */
const STRATEGY_MODE_M1_ENGULF_BOUNCE = 'M1_ENGULF_BOUNCE';
const M1_ENGULF_BOUNCE_PLAN_ID = 'M1_ENGULF_BOUNCE';
// ค่าถูกประกาศด้านบนแล้ว (import) ใช้บอกว่าไม้ไหนมีกลยุทธ์เจ้าของดูแล
const OTHER_STRATEGY_PLANS = new Set([BREAKOUT_PLAN_ID, AI_PLAN_ID, FULL_BAR_PLAN_ID, MICRO_PLAN_ID, SWEEP_PLAN_ID, ...GLOBAL_PLAN_IDS]);
const M1_ENGULF_BOUNCE_CONFIG = Object.freeze({
  candleMs: 60_000,
  // ขยายอายุ Setup จาก 3 เป็น 5 แท่ง M1 เพื่อไม่ให้ Setup หมดอายุก่อนราคาเด้งถึงจุดเข้า (14 ธ.ค. 2026 max-nakorn)
  // setupMaxAgeBars: 3,
  setupMaxAgeBars: 5,
  noMoneyCooldownMs: 60_000, // พัก 60 วิหาก MT5 แจ้ง No money เพื่อไม่ให้ spam log
  errorCooldownMs: 15_000,
  slModifyCooldownMs: 3_000,
  settingsCacheTtlMs: 5_000
});

/** จัดเรียงและกรองแท่ง M1 ที่สมบูรณ์ (open/high/low/close > 0, high >= low) จากเก่าไปใหม่ */
function normalizeM1Candles(m1Candles = []) {
  if (!Array.isArray(m1Candles) || m1Candles.length === 0) return [];
  const byTime = new Map();
  for (let i = 0; i < m1Candles.length; i += 1) {
    const c = m1Candles[i];
    if (!c || typeof c !== 'object') continue;
    const open = Number(c.open);
    const high = Number(c.high);
    const low = Number(c.low);
    const close = Number(c.close);
    if (!(open > 0 && high > 0 && low > 0 && close > 0 && high >= low)) continue;
    const openMs = parseCandleTimeMs(c.openMs ?? c.openTime ?? c.time ?? 0) || ((i + 1) * 60_000);
    byTime.set(openMs, { openMs, open, high, low, close, volume: Number(c.volume || 0) });
  }
  return Array.from(byTime.values()).sort((a, b) => a.openMs - b.openMs);
}

/**
 * ตรวจจับแพทเทิร์น Body Engulfing จากแท่ง M1 ที่ปิดแล้ว 2 แท่งก่อนหน้า (prev1, prev2)
 * - prev1 แดง + prev2 เขียวกินเนื้อเทียนแท่งแดงขึ้นไป → Setup ฝั่ง SELL (รอเด้งทะลุ High)
 * - prev1 เขียว + prev2 แดงกินเนื้อเทียนแท่งเขียวลงมา → Setup ฝั่ง BUY (รอเด้งหลุด Low)
 */
function detectM1TwoCandleEngulfSetup(m1Candles = [], options = {}) {
  const sorted = normalizeM1Candles(m1Candles);
  if (sorted.length < 3) return null;
  const prev1 = sorted[sorted.length - 3];
  const prev2 = sorted[sorted.length - 2];
  const liveCandle = sorted[sorted.length - 1];
  const body1 = Math.abs(prev1.close - prev1.open);
  const body2 = Math.abs(prev2.close - prev2.open);
  const minBody = Math.max(Number(options.minBody || 0), 1e-9);
  // กันแท่งจิ๋วที่เนื้อเทียนเล็กกว่า 1.5x Spread (ลดการเปิดไม้กิน Spread ฟรีใน AUDUSD / USDJPY) (14 ธ.ค. 2026 ผู้ใช้สั่ง)
  const minEngulfBody = Math.max(minBody, Number(options.minEngulfBody || 0));
  if (!(body1 >= minBody && body2 >= body1 && body2 >= minEngulfBody)) return null;

  const prev1Red = prev1.close < prev1.open;
  const prev1Green = prev1.close > prev1.open;
  const prev2Green = prev2.close > prev2.open;
  const prev2Red = prev2.close < prev2.open;

  // แท่งแรกแดง + แท่งสองเขียวกินเนื้อเทียนขึ้นไป (Bullish Body Engulfing) → เล่นฝั่ง SELL
  if (prev1Red && prev2Green && prev2.close > prev1.open) {
    return {
      side: 'SELL',
      setupKey: prev2.openMs,
      // ใช้จุดสูงสุดระหว่าง High แท่งแรกกับราคาปิดแท่งกิน (แทนยอดไส้บนสุด prev2.high ที่ราคาไม่ค่อยกลับไปแตะจน HOLD ตลอด) (14 ธ.ค. 2026 max-nakorn)
      // triggerPrice: Math.max(prev1.high, prev2.high),
      triggerPrice: Math.max(prev1.high, prev2.close),
      invalidatePrice: Math.min(prev1.low, prev2.low),
      prev1: { openMs: prev1.openMs, open: prev1.open, high: prev1.high, low: prev1.low, close: prev1.close },
      prev2: { openMs: prev2.openMs, open: prev2.open, high: prev2.high, low: prev2.low, close: prev2.close },
      createdBarMs: liveCandle.openMs,
      expiresAtBarMs: liveCandle.openMs + (Math.max(1, Number(options.setupMaxAgeBars || M1_ENGULF_BOUNCE_CONFIG.setupMaxAgeBars)) * M1_ENGULF_BOUNCE_CONFIG.candleMs)
    };
  }
  // แท่งแรกเขียว + แท่งสองแดงกินเนื้อเทียนลงมา (Bearish Body Engulfing) → เล่นฝั่ง BUY
  if (prev1Green && prev2Red && prev2.close < prev1.open) {
    return {
      side: 'BUY',
      setupKey: prev2.openMs,
      // ใช้จุดต่ำสุดระหว่าง Low แท่งแรกกับราคาปิดแท่งกิน เพื่อไม่ให้รอไส้ล่างสุดจนพลาดจังหวะเข้า (14 ธ.ค. 2026 max-nakorn)
      // triggerPrice: Math.min(prev1.low, prev2.low),
      triggerPrice: Math.min(prev1.low, prev2.close),
      invalidatePrice: Math.max(prev1.high, prev2.high),
      prev1: { openMs: prev1.openMs, open: prev1.open, high: prev1.high, low: prev1.low, close: prev1.close },
      prev2: { openMs: prev2.openMs, open: prev2.open, high: prev2.high, low: prev2.low, close: prev2.close },
      createdBarMs: liveCandle.openMs,
      expiresAtBarMs: liveCandle.openMs + (Math.max(1, Number(options.setupMaxAgeBars || M1_ENGULF_BOUNCE_CONFIG.setupMaxAgeBars)) * M1_ENGULF_BOUNCE_CONFIG.candleMs)
    };
  }
  return null;
}

/**
 * ประเมินจังหวะเข้าออเดอร์ M1 Engulfing + รอเด้งทะลุ High/Low (Pure Function)
 * - ฝั่ง SELL: แท่งปัจจุบันต้องเป็นแท่งเขียว (px > liveCandle.open) และราคาเด้งขึ้น >= triggerPrice (High ของแท่งก่อนหน้า)
 * - ฝั่ง BUY : แท่งปัจจุบันต้องเป็นแท่งแดง  (px < liveCandle.open) และราคาเด้งลง <= triggerPrice (Low ของแท่งก่อนหน้า)
 */
function evaluateM1EngulfBounceSignal({ candles = [], livePrice = 0, brokerCap = null, pendingSetup = null, lastTradedSetupKey = 0, decimals = 2, setupMaxAgeBars = M1_ENGULF_BOUNCE_CONFIG.setupMaxAgeBars } = {}) {
  const sorted = normalizeM1Candles(candles);
  if (sorted.length < 3) {
    return {
      signal: 'HOLD',
      score: 50,
      waitingBounce: false,
      activeSetup: null,
      zoneStatus: 'M1_DATA_WAIT',
      reason: 'รอแท่งเทียน M1 อย่างน้อย 3 แท่งเพื่อวิเคราะห์ 2 แท่งก่อนหน้า'
    };
  }
  const liveCandle = sorted[sorted.length - 1];
  const px = Number(livePrice) > 0 ? Number(livePrice) : liveCandle.close;
  const minBody = Math.max(Math.pow(10, -Math.max(0, Number(decimals || 2))), Number(brokerCap?.point || 0));
  const spread = Math.max(0, Number(brokerCap?.spread || 0));
  const minEngulfBody = spread > 0 ? spread * 1.5 : minBody;
  const detected = detectM1TwoCandleEngulfSetup(sorted, { minBody, minEngulfBody, setupMaxAgeBars });
  const tradedKey = Number(lastTradedSetupKey || 0);

  // เลือก Setup ที่ใช้งานอยู่: ถ้ามี Setup ใหม่ที่ยังไม่เคยเทรด ให้แทนที่ของเดิมทันที
  let activeSetup = (pendingSetup && Number(pendingSetup.setupKey || 0) > 0 && Number(pendingSetup.setupKey) !== tradedKey)
    ? { ...pendingSetup }
    : null;
  if (detected && detected.setupKey !== tradedKey) {
    if (!activeSetup || detected.setupKey > Number(activeSetup.setupKey || 0)) {
      activeSetup = detected;
    }
  }

  if (!activeSetup) {
    return {
      signal: 'HOLD',
      score: 50,
      waitingBounce: false,
      activeSetup: null,
      zoneStatus: 'M1_SCAN_WAIT',
      reason: 'รอแพทเทิร์น M1 2 แท่งก่อนหน้า (แดง+เขียวกินแดง → Sell / เขียว+แดงกินเขียว → Buy)'
    };
  }

  // ตรวจอายุ Setup (หมดอายุเมื่อเกินจำนวนแท่งที่กำหนด) และตรวจการตกรถ/พังโครงสร้าง
  if (Number(activeSetup.expiresAtBarMs || 0) > 0 && liveCandle.openMs > Number(activeSetup.expiresAtBarMs)) {
    return {
      signal: 'HOLD',
      score: 48,
      waitingBounce: false,
      activeSetup: null,
      expired: true,
      zoneStatus: 'M1_SETUP_EXPIRED',
      reason: `Setup ${activeSetup.side} หมดอายุ (ไม่เด้งถึง ${Number(activeSetup.triggerPrice).toFixed(decimals)} ภายใน ${setupMaxAgeBars} แท่ง M1)`
    };
  }
  if (activeSetup.side === 'SELL' && Number(activeSetup.invalidatePrice) > 0 && px < Number(activeSetup.invalidatePrice)) {
    return {
      signal: 'HOLD',
      score: 48,
      waitingBounce: false,
      activeSetup: null,
      invalidated: true,
      zoneStatus: 'M1_SETUP_INVALIDATED',
      reason: `ราคาไหลลงหลุด Low (${Number(activeSetup.invalidatePrice).toFixed(decimals)}) ก่อนเด้ง → ยกเลิก Setup SELL`
    };
  }
  if (activeSetup.side === 'BUY' && Number(activeSetup.invalidatePrice) > 0 && px > Number(activeSetup.invalidatePrice)) {
    return {
      signal: 'HOLD',
      score: 48,
      waitingBounce: false,
      activeSetup: null,
      invalidated: true,
      zoneStatus: 'M1_SETUP_INVALIDATED',
      reason: `ราคาพุ่งทะลุ High (${Number(activeSetup.invalidatePrice).toFixed(decimals)}) ก่อนย่อ → ยกเลิก Setup BUY`
    };
  }

  const isLiveGreen = px > liveCandle.open;
  const isLiveRed = px < liveCandle.open;
  const trig = Number(activeSetup.triggerPrice);

  if (activeSetup.side === 'SELL') {
    if (isLiveGreen && px >= trig) {
      return {
        signal: 'SELL',
        score: 86,
        waitingBounce: false,
        triggered: true,
        activeSetup,
        zoneStatus: 'M1_SELL_BOUNCE_TRIGGER',
        reason: `M1 แดง+เขียวกินแดง → เขียวเด้งทะลุ High (${px.toFixed(decimals)} ≥ ${trig.toFixed(decimals)}) → ยิง SELL`
      };
    }
    return {
      signal: 'HOLD',
      score: 65,
      waitingBounce: true,
      activeSetup,
      zoneStatus: 'M1_WAIT_GREEN_BOUNCE_SELL',
      reason: `พบแดง+เขียวกินแดง → รอเขียวเด้งสูงกว่า High ${trig.toFixed(decimals)} เพื่อ SELL (ปัจจุบัน ${px.toFixed(decimals)})`
    };
  }

  if (activeSetup.side === 'BUY') {
    if (isLiveRed && px <= trig) {
      return {
        signal: 'BUY',
        score: 86,
        waitingBounce: false,
        triggered: true,
        activeSetup,
        zoneStatus: 'M1_BUY_BOUNCE_TRIGGER',
        reason: `M1 เขียว+แดงกินเขียว → แดงเด้งหลุด Low (${px.toFixed(decimals)} ≤ ${trig.toFixed(decimals)}) → ยิง BUY`
      };
    }
    return {
      signal: 'HOLD',
      score: 65,
      waitingBounce: true,
      activeSetup,
      zoneStatus: 'M1_WAIT_RED_BOUNCE_BUY',
      reason: `พบเขียว+แดงกินเขียว → รอแดงเด้งต่ำกว่า Low ${trig.toFixed(decimals)} เพื่อ BUY (ปัจจุบัน ${px.toFixed(decimals)})`
    };
  }

  return {
    signal: 'HOLD',
    score: 50,
    waitingBounce: false,
    activeSetup: null,
    zoneStatus: 'M1_SCAN_WAIT',
    reason: 'รอสัญญาณ M1'
  };
}

/**
 * ตั้งค่า SL/TP อิงแนวรับ-แนวต้าน (18 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17][RULE-28]
 * - SL วางต่ำกว่าแนวรับ (BUY) / สูงกว่าแนวต้าน (SELL) แล้วเผื่อระยะ bufferAtr x ATR(M5) ให้ทะลุจริงจึงโดน
 * - TP วางที่ tpFraction (65%) ของระยะไปแนวตรงข้ามที่ใกล้ที่สุด ไม่ชิดแนวเกินไป
 * - ไม่มีแนวรองรับ/แนวเป้าหมายชัดเจน = ไม่เข้าไม้ (กันเข้าตอนไม่มีโครงสร้างราคารองรับ)
 * - ใช้เฉพาะ XAUUSD: Backtest ในเอนจินจริง (1 ไม้ต่อคู่) 7 วัน เทรดน้อยลง ~70% (634→181 ไม้) กำไรไม่น้อยกว่าเดิม ($52→$59)
 *   ส่วน BTCUSD ผลแย่ลง ($102→$38) จึงคงสูตรเดิมไว้ ส่วนคู่ Forex ไม่ได้ทดสอบ ใช้สูตรเดิม
 * - ไม้ที่ใช้โหมดนี้ (srManaged) ไม่เลื่อน SL ตาม Trailing และไม่ใช้ Peak Retrace/Profit-Protect เดิม ปล่อยให้ชน SL หรือ TP ตามแนว
 */
const SR_STOP_CONFIG = {
  enabled: true,
  markets: ['XAUUSD'],
  lookbackBars: 60,
  pivotWidth: 2,
  atrBars: 14,
  minStopAtr: 0.5,
  minTargetAtr: 0.8,
  bufferAtr: 0.6,
  tpFraction: 0.65,
  maxStopAtr: 8
};

function isSrStopMarket(marketId, cfg = SR_STOP_CONFIG) {
  return Boolean(cfg.enabled) && cfg.markets.includes(String(marketId || '').toUpperCase());
}

/**
 * หาแนวรับ-แนวต้านจากจุดกลับตัว (Swing) บนแท่ง M5 ที่ปิดแล้ว ใช้ร่วมกันทั้งตัวตั้ง SL/TP และเส้นที่วาดบนกราฟ (18 ธ.ค. 2026 ผู้ใช้สั่ง)
 * คืน { ok, atr, pivotLows, pivotHighs } — ไม่พอข้อมูลจะคืน ok=false พร้อมเหตุผล
 */
function findSrPivots(candles = [], config = SR_STOP_CONFIG) {
  // ตัดแท่ง M5 ที่ยังไม่ปิด (แท่งสุดท้าย) ออก เพื่อไม่ให้แนวขยับตามราคาสด
  const bars = aggregateM1ToM5Candles(candles).slice(0, -1).slice(-config.lookbackBars);
  if (bars.length < config.atrBars + config.pivotWidth * 2 + 2) return { ok: false, reason: 'NOT_ENOUGH_BARS' };
  const rng = bars.slice(-config.atrBars).map((b) => b.high - b.low);
  const atr = rng.reduce((a, b) => a + b, 0) / rng.length;
  if (!(atr > 0)) return { ok: false, reason: 'NO_ATR' };
  const w = config.pivotWidth;
  const pivotLows = [];
  const pivotHighs = [];
  for (let k = w; k < bars.length - w; k++) {
    const win = bars.slice(k - w, k + w + 1);
    if (bars[k].low === Math.min(...win.map((b) => b.low))) pivotLows.push(bars[k].low);
    if (bars[k].high === Math.max(...win.map((b) => b.high))) pivotHighs.push(bars[k].high);
  }
  return { ok: true, atr, pivotLows, pivotHighs };
}

/**
 * ภาพกราฟย่อของไม้หนึ่งไม้ ส่งขึ้นตาราง agent_trade_orders คอลัมน์ chart_json ให้หน้าเว็บเปิด Popup ดูย้อนหลัง (18 ธ.ค. 2026 ผู้ใช้สั่ง)
 * - แท่ง M1 ตั้งแต่ 30 นาทีก่อนเข้าไม้ ถึง 2 นาทีหลังปิด (สูงสุด 150 แท่ง) แถวละ [เวลาวินาที, O, H, L, C]
 * - เส้นแนวรับ/แนวต้าน/จุดรอยิง ที่บอทเห็น ณ ตอนเข้าไม้ (srLines ที่เก็บไว้กับไม้)
 * - คืนค่า '' ถ้าไม่มีแท่งพอ หรือก้อนใหญ่เกิน 15,000 ตัวอักษร (ไม้ยังบันทึกปกติ แค่ไม่มีภาพ)
 */
function buildOrderChartJson({ candles = [], entryRows = [], openedMs = 0, closedMs = 0, srLines = null, srManaged = false } = {}) {
  if (!Array.isArray(candles) || !(openedMs > 0) || !(closedMs >= openedMs)) return '';
  const from = openedMs - 30 * 60_000;
  const to = closedMs + 2 * 60_000;
  // แท่งที่เก็บไว้ตอนเข้าไม้ (entryRows) กันกรณีถือไม้นานจนแท่งช่วงเข้าไม้หลุดจากบัฟเฟอร์ 120 นาที แล้วรวมกับแท่งปัจจุบัน ตัดซ้ำตามเวลา
  const byTime = new Map();
  for (const r of Array.isArray(entryRows) ? entryRows : []) {
    if (Array.isArray(r) && r.length === 5 && r[0] * 1000 >= from && r[0] * 1000 <= to) byTime.set(r[0], r);
  }
  for (const c of candles) {
    const ms = parseCandleTimeMs(c?.openTime ?? c?.time ?? 0);
    if (!Number.isFinite(ms) || ms < from || ms > to) continue;
    const r = [Math.round(ms / 1000), Number(c.open), Number(c.high), Number(c.low), Number(c.close)];
    if (r.slice(1).every((x) => Number.isFinite(x) && x > 0)) byTime.set(r[0], r);
  }
  const rows = Array.from(byTime.values()).sort((a, b) => a[0] - b[0]);
  if (rows.length < 2) return '';
  const pack = (list) => JSON.stringify({
    candles: list,
    lines: {
      supports: Array.isArray(srLines?.supports) ? srLines.supports.slice(0, 3) : [],
      resistances: Array.isArray(srLines?.resistances) ? srLines.resistances.slice(0, 3) : [],
      trigger: srLines?.trigger || null
    },
    openedSec: Math.round(openedMs / 1000),
    closedSec: Math.round(closedMs / 1000),
    srSource: srManaged ? 'SR' : 'ATR'
  });
  let text = pack(rows.slice(-150));
  if (text.length > 15_000) text = pack(rows.slice(-90));
  return text.length <= 15_000 ? text : '';
}

/**
 * เส้นที่ใช้วิเคราะห์ส่งไปวาดบนกราฟ (18 ธ.ค. 2026 ผู้ใช้สั่ง: เพราะมองไม่เห็นว่าบอทรอออก Order ตรงไหน)
 * - supports/resistances = แนวรับที่ใกล้ใต้ราคาสุด 3 เส้น / แนวต้านใกล้เหนือราคาสุด 3 เส้น
 * - trigger = ราคาที่รอเด้งเพื่อยิงไม้ (จาก Setup 2 แท่ง) และราคาที่ยกเลิก Setup
 * - plan = SL/TP ที่จะใช้ถ้าเข้าไม้ตอนนี้ (ว่างเมื่อไม่มีสัญญาณ)
 */
function buildChartLines({ candles = [], price = 0, activeSetup = null, signal = 'HOLD', srPlan = null, previewSl = null, decimals = 2, config = SR_STOP_CONFIG } = {}) {
  const px = Number(price || 0);
  const piv = findSrPivots(candles, config);
  const near = (arr, above) => Array.from(new Set(arr.filter((x) => (above ? x > px : x < px)).map((x) => Number(x.toFixed(decimals)))))
    .sort((a, b) => (above ? a - b : b - a)).slice(0, 3);
  const trig = activeSetup && Number(activeSetup.triggerPrice) > 0
    ? { side: activeSetup.side, price: Number(Number(activeSetup.triggerPrice).toFixed(decimals)), invalidate: Number(activeSetup.invalidatePrice) > 0 ? Number(Number(activeSetup.invalidatePrice).toFixed(decimals)) : 0 }
    : null;
  let plan = null;
  if (signal === 'BUY' || signal === 'SELL') {
    plan = srPlan?.ok
      ? { side: signal, entry: Number(px.toFixed(decimals)), sl: srPlan.stopLoss, tp: srPlan.takeProfit, source: 'SR' }
      : (previewSl ? { side: signal, entry: Number(px.toFixed(decimals)), sl: previewSl.stopLoss, tp: 0, source: 'ATR' } : null);
  }
  return {
    supports: piv.ok ? near(piv.pivotLows, false) : [],
    resistances: piv.ok ? near(piv.pivotHighs, true) : [],
    trigger: trig,
    plan,
    srStatus: srPlan ? (srPlan.ok ? 'OK' : srPlan.reason) : ''
  };
}

function computeSrStopTargets({ side, entryPrice, candles = [], brokerCap = null, decimals = 2, config = SR_STOP_CONFIG } = {}) {
  const px = Number(entryPrice || 0);
  if (!(px > 0) || (side !== 'BUY' && side !== 'SELL')) return { ok: false, reason: 'INVALID_INPUT' };
  const piv = findSrPivots(candles, config);
  if (!piv.ok) return { ok: false, reason: piv.reason };
  const { atr, pivotLows, pivotHighs } = piv;
  const digits = Math.max(0, Math.min(10, Math.round(Number(brokerCap?.digits ?? decimals ?? 2))));
  const tickSize = Number(brokerCap?.tickSize || brokerCap?.point || 0);
  const isBuy = side === 'BUY';
  const supports = (isBuy ? pivotLows : pivotHighs).filter((x) => (isBuy ? x < px - config.minStopAtr * atr : x > px + config.minStopAtr * atr));
  const targets = (isBuy ? pivotHighs : pivotLows).filter((x) => (isBuy ? x > px + config.minTargetAtr * atr : x < px - config.minTargetAtr * atr));
  if (!supports.length) return { ok: false, reason: 'NO_SUPPORT_LEVEL', atr };
  if (!targets.length) return { ok: false, reason: 'NO_TARGET_LEVEL', atr };
  const guardLevel = isBuy ? Math.max(...supports) : Math.min(...supports);
  const farLevel = isBuy ? Math.min(...targets) : Math.max(...targets);
  const rawSl = isBuy ? guardLevel - config.bufferAtr * atr : guardLevel + config.bufferAtr * atr;
  const rawTp = px + (farLevel - px) * config.tpFraction;
  const stopLoss = alignPriceToTickSize(rawSl, tickSize, digits);
  const takeProfit = alignPriceToTickSize(rawTp, tickSize, digits);
  const stopDist = Math.abs(px - stopLoss);
  const minStop = Math.max(0, Number(brokerCap?.minStopDist || 0)) + Math.max(0, Number(brokerCap?.spread || 0));
  if (stopDist < minStop) return { ok: false, reason: 'STOP_TOO_CLOSE_TO_BROKER_LIMIT', atr };
  if (stopDist > config.maxStopAtr * atr) return { ok: false, reason: 'STOP_TOO_FAR', atr };
  return {
    ok: true,
    stopLoss,
    takeProfit,
    stopDist: Number(stopDist.toFixed(digits + 2)),
    supportLevel: Number(guardLevel.toFixed(digits)),
    targetLevel: Number(farLevel.toFixed(digits)),
    atr: Number(atr.toFixed(digits + 2))
  };
}

/**
 * คำนวณ Initial SL ตอนเปิดไม้ตามสูตร Order Manager อิงเส้นราคา (ไม่ตั้ง Hard TP — ใช้ Trailing SL ปิด Order)
 */
function resolveM1InitialSl({ marketId, side, entryPrice, brokerCap = null, slSettings = null, decimals = 2, atrM1 = 0 } = {}) {
  const px = Number(entryPrice || 0);
  if (!(px > 0) || (side !== 'BUY' && side !== 'SELL')) return null;
  const cfg = normalizeOrderManagerSlSettings(slSettings, marketId);
  const dynamicPipSize = resolveBrokerPipSize(marketId, brokerCap);
  const effectiveCfg = { ...cfg, pipSize: dynamicPipSize };
  const digits = Math.max(0, Math.min(10, Math.round(Number(brokerCap?.digits ?? decimals ?? 2))));
  const tickSize = Number(brokerCap?.tickSize || brokerCap?.point || 0);
  const spread = Math.max(0, Number(brokerCap?.spread || 0));
  const minStop = Math.max(0, Number(brokerCap?.minStopDist || 0));
  // Dynamic ATR SL (15 ธ.ค. 2026 ผู้ใช้สั่ง): ขยาย SL อัตโนมัติตาม 2.2x ATR_M1 เมื่อตลาดผันผวนแรง + ปัดลงล็อก tickSize ของแต่ละ Broker (16 ธ.ค. 2026)
  const atrFloor = Number(atrM1) > 0 ? Number(atrM1) * 2.2 : 0;
  const slDist = Math.max(effectiveCfg.trailDistance, atrFloor, minStop + spread, Math.pow(10, -digits) * 10);
  const rawSl = side === 'BUY' ? (px - slDist) : (px + slDist);
  const stopLoss = alignPriceToTickSize(rawSl, tickSize, digits);
  return {
    stopLoss,
    takeProfit: 0, // ปิด Order ด้วยการเลื่อน SL กันทุน/ตามกำไรเรื่อยๆ เท่านั้น (14 ธ.ค. 2026 ผู้ใช้สั่ง)
    stopDist: Number(slDist.toFixed(digits + 2)),
    settings: effectiveCfg
  };
}

/**
 * คำนวณการเลื่อน SL อัตโนมัติทุก Scan ด้วยสูตร Order Manager อิงเส้นราคา (computeRuleSl)
 * - รองรับทุก Broker ทั่วโลก: คำนวณ pipSize จาก digits/point จริง และปัดราคาลงล็อก trade_tick_size (16 ธ.ค. 2026 ผู้ใช้สั่ง)
 * - บังคับ keepBetterSl = true เสมอ (ห้ามถอย SL ให้เสี่ยงขึ้น) และเช็คระยะขั้นต่ำ Broker ก่อนส่ง
 */
function computeM1OrderManagerTrailingSl({ pos, marketId, livePrice = 0, brokerCap = null, slSettings = null, decimals = 2 } = {}) {
  if (!pos || (pos.side !== 'BUY' && pos.side !== 'SELL')) return { shouldMove: false, reason: 'INVALID_POS' };
  // ไม้ที่ตั้ง SL/TP อิงแนวรับ-แนวต้าน ให้ SL คงที่ตามแนว ไม่ถูกลากเข้าใกล้ราคาจนโดนไส้เทียนสะบัด (18 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
  if (pos.srManaged) return { shouldMove: false, reason: 'SR_MANAGED' };
  const dynamicPipSize = resolveBrokerPipSize(marketId, brokerCap);
  const cfg = normalizeOrderManagerSlSettings({ ...(slSettings || {}), pipSize: dynamicPipSize, keepBetterSl: true }, marketId);
  const digits = Math.max(0, Math.min(10, Math.round(Number(brokerCap?.digits ?? decimals ?? 2))));
  const tickSize = Number(brokerCap?.tickSize || brokerCap?.point || 0);
  const spread = Math.max(0, Number(brokerCap?.spread || 0));
  const minStopDist = Math.max(0, Number(brokerCap?.minStopDist || 0));
  const bid = Number(brokerCap?.bid) > 0 ? Number(brokerCap.bid) : Number(livePrice || 0);
  const ask = Number(brokerCap?.ask) > 0 ? Number(brokerCap.ask) : (bid > 0 ? bid + spread : 0);
  if (!(bid > 0 && ask > 0)) return { shouldMove: false, reason: 'NO_PRICE' };

  const meta = { bid, ask, digits, minStopDist };
  const omPos = {
    side: pos.side,
    priceOpen: Number(pos.entryPrice),
    sl: Number(pos.stopLoss || 0)
  };
  const ruleRes = computeOrderManagerRuleSl(omPos, meta, cfg);
  if (ruleRes.error || !(Number(ruleRes.newSl) > 0)) {
    return { shouldMove: false, reason: ruleRes.error || 'NO_RULE_SL' };
  }
  const roundedNewSl = alignPriceToTickSize(ruleRes.newSl, tickSize, digits);
  const oldSl = Number(pos.stopLoss || 0);

  // กฎเหล็ก keepBetterSl: เลื่อนเฉพาะเมื่อ SL ใหม่ดีกว่า SL เดิมเท่านั้น (ห้ามถอย SL ออก)
  if (!isOrderManagerSlImprovement(pos.side, oldSl, roundedNewSl)) {
    return { shouldMove: false, reason: 'KEEP_BETTER_SL', candidateSl: roundedNewSl, ruleReason: ruleRes.reason };
  }

  // ตรวจระยะขั้นต่ำ Broker (BUY: SL <= Bid - minStop, SELL: SL >= Ask + minStop)
  const sideErr = validateOrderManagerSlSide(omPos, meta, roundedNewSl);
  if (sideErr) {
    return { shouldMove: false, reason: 'BROKER_MIN_STOP_WAIT', detail: sideErr, candidateSl: roundedNewSl };
  }

  // กรองการขยับจิ๋วเกินไป (เช่น < 0.5 pip) เพื่อไม่ยิง modify_position ถี่เกินจำเป็น
  const minStep = Math.max(Math.pow(10, -digits), Number(cfg.pipSize || 0) * 0.5);
  if (oldSl > 0 && Math.abs(roundedNewSl - oldSl) < minStep) {
    return { shouldMove: false, reason: 'BELOW_MIN_STEP', candidateSl: roundedNewSl, ruleReason: ruleRes.reason };
  }

  return {
    shouldMove: true,
    newSl: roundedNewSl,
    oldSl,
    ruleReason: ruleRes.reason, // 'EARLY_BREAK_EVEN' | 'BREAK_EVEN' | 'PROGRESSIVE_LOCK' | 'LOCK_PROFIT' | 'LOSS_TRAIL' | 'BREAK_EVEN_TOO_CLOSE_FALLBACK'
    isBreakEven: ruleRes.reason === 'EARLY_BREAK_EVEN' || ruleRes.reason === 'BREAK_EVEN' || ruleRes.reason === 'PROGRESSIVE_LOCK' || ruleRes.reason === 'LOCK_PROFIT',
    isLockProfit: ruleRes.reason === 'PROGRESSIVE_LOCK' || ruleRes.reason === 'LOCK_PROFIT',
    refPrice: pos.side === 'BUY' ? bid : ask,
    settings: cfg
  };
}

/**
 * กลยุทธ์หลักเพียงหนึ่งเดียว (10 ธ.ค. 2026 ผู้ใช้สั่ง: Logic อื่นเอาออกให้หมด):
 *  - ดูแท่งเทียน 4Hr + 1D ทิศทางเดียวกัน (ฟ้า/เขียว = BUY, แดง = SELL) แล้ว Follow ตาม
 *  - หากแพ้/ผิดทาง ต้องรอยืนยันแท่งเทียน 1Hr ใหม่ว่าเป็นทางเดียวกับ 4Hr (และ 4Hr ตรง 1D) จึง Follow ต่อได้
 *  - TP/SL ใช้ค่าเฉลี่ยกลางๆ จากสถิติจริงใน D1 agent_trade_orders (2,472 ไม้) [RULE-17]
 */
const STRATEGY_MODE_MTF_4H_1D_FOLLOW = 'MTF_4H_1D_FOLLOW';
const MTF_4H_1D_PLAN_ID = 'MTF_4H_1D_FOLLOW';
const MTF_AVG_STATS_TPSL = {
  XAUUSD: { slDist: 5.27,    tpDist: 10.83 },
  BTCUSD: { slDist: 138.48,  tpDist: 276.31 },
  ETHUSD: { slDist: 4.6, tpDist: 9.2 },
  SOLUSD: { slDist: 0.18, tpDist: 0.36 },
  USDJPY: { slDist: 0.215,   tpDist: 0.412 },
  EURUSD: { slDist: 0.00152, tpDist: 0.00284 },
  GBPUSD: { slDist: 0.00180, tpDist: 0.00332 },
  AUDUSD: { slDist: 0.00101, tpDist: 0.00184 }
};

/**
 * ตัวกันไล่ราคา (18 ธ.ค. 2026 ผู้ใช้สั่ง: บอทชอบ Buy บนยอดตอนกราฟกำลังลง) [RULE-17]
 * ดูกรอบ High-Low ของแท่ง M1 ที่ปิดแล้ว 30 แท่งล่าสุด: ห้าม Buy ใน 30% บนสุด และห้าม Sell ใน 30% ล่างสุด
 */
// ใช้กันยอดก้นและกันเมฆกับทุกคู่ (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
const CHASE_GUARD_CONFIG = Object.freeze({ markets: ['XAUUSD', 'BTCUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'AUDUSD', 'ETHUSD', 'SOLUSD'], lookbackBars: 30, edge: 0.7 });

/**
 * ห้าม Buy บนยอดเมื่อยอดเขาต่ำลง และห้าม Sell ก้นเมื่อปลายเขาสูงขึ้น (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-28]
 * ยอด/ปลายเขา = แท่งที่ High/Low สุดกว่า 2 แท่งทั้งสองข้าง ใช้สวิตช์เดียวกับตัวกันไล่ราคา
 */
const PEAK_STRUCTURE_CONFIG = { lookbackBars: 60, wing: 2, pivots: 2, edge: 0.3 };

function findPivots(bars, field, wing) {
  const better = field === 'high' ? (a, b) => a > b : (a, b) => a < b;
  const out = [];
  for (let i = wing; i < bars.length - wing; i += 1) {
    const value = Number(bars[i][field]);
    let isPivot = true;
    for (let k = 1; k <= wing && isPivot; k += 1) {
      isPivot = better(value, Number(bars[i - k][field])) && !better(Number(bars[i + k][field]), value);
    }
    if (isPivot) out.push({ index: i, price: value });
  }
  return out;
}

function evaluatePeakStructureGuard({ side = '', price = 0, closedCandles = [], config = PEAK_STRUCTURE_CONFIG } = {}) {
  const bars = closedCandles.slice(-config.lookbackBars);
  if (!(price > 0) || (side !== 'BUY' && side !== 'SELL')) return { blocked: false };
  const buy = side === 'BUY';
  const found = findPivots(bars, buy ? 'high' : 'low', config.wing).slice(-config.pivots);
  if (found.length < config.pivots) return { blocked: false };
  const trending = found.every((p, i) => i === 0 || (buy ? p.price < found[i - 1].price : p.price > found[i - 1].price));
  if (!trending) return { blocked: false };
  // วัดตำแหน่งราคาในช่วงแกว่งล่าสุด: จากยอด/ปลายเขาล่าสุดถึงอีกฝั่งหนึ่งนับตั้งแต่จุดนั้น
  const last = found[found.length - 1];
  const after = bars.slice(last.index);
  const far = buy ? Math.min(...after.map((b) => Number(b.low)), price) : Math.max(...after.map((b) => Number(b.high)), price);
  const span = Math.abs(last.price - far);
  if (!(span > 0)) return { blocked: false };
  const position = buy ? (price - far) / span : (far - price) / span;
  if (position <= config.edge) return { blocked: false, position };
  return {
    blocked: true,
    position,
    reason: buy ? 'ข้าม BUY: ยอดเขาต่ำลงเรื่อยๆ และราคาเด้งขึ้นมาใกล้ยอด' : 'ข้าม SELL: ปลายเขาสูงขึ้นเรื่อยๆ และราคาย่อลงมาใกล้ก้น'
  };
}

function evaluateChaseGuard({ marketId = '', side = '', price = 0, closedCandles = [], config = CHASE_GUARD_CONFIG } = {}) {
  if (!config.markets.includes(String(marketId || '').toUpperCase())) return { blocked: false };
  const structure = evaluatePeakStructureGuard({ side, price, closedCandles });
  if (structure.blocked) return structure;
  const bars = closedCandles.slice(-config.lookbackBars);
  if (bars.length < config.lookbackBars || !(price > 0)) return { blocked: false };
  const high = Math.max(...bars.map((b) => Number(b.high)));
  const low = Math.min(...bars.map((b) => Number(b.low)));
  if (!(high > low)) return { blocked: false };
  const position = (price - low) / (high - low);
  const blocked = (side === 'BUY' && position > config.edge) || (side === 'SELL' && position < 1 - config.edge);
  if (!blocked) return { blocked: false, position };
  const where = side === 'BUY' ? 'ใกล้ยอด' : 'ใกล้ก้น';
  return { blocked: true, position, reason: `ข้าม ${side}: ราคาอยู่${where}ของกรอบ ${config.lookbackBars} นาที (${Math.round(position * 100)}%) รอให้${side === 'BUY' ? 'ย่อ' : 'เด้ง'}ก่อน` };
}

/**
 * กันเมฆ Ichimoku ทุกคู่ (เริ่มจากทอง) (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 * ราคาอยู่ในเมฆ (Kumo) = ตลาดยังไม่เลือกข้าง จึงไม่เปิดไม้ใหม่ เมฆของแท่งปัจจุบันคำนวณจากข้อมูลเมื่อ 26 แท่งก่อน
 */
const CLOUD_GUARD_CONFIG = Object.freeze({ markets: ['XAUUSD', 'BTCUSD', 'USDJPY', 'EURUSD', 'GBPUSD', 'AUDUSD', 'ETHUSD', 'SOLUSD'], tenkan: 9, kijun: 26, senkouB: 52 });

function evaluateCloudGuard({ marketId = '', price = 0, closedCandles = [], config = CLOUD_GUARD_CONFIG } = {}) {
  if (!config.markets.includes(String(marketId || '').toUpperCase())) return { blocked: false };
  const end = closedCandles.length - config.kijun;
  if (end < config.senkouB || !(price > 0)) return { blocked: false };
  const mid = (period) => {
    const bars = closedCandles.slice(end - period, end);
    return (Math.max(...bars.map((b) => Number(b.high))) + Math.min(...bars.map((b) => Number(b.low)))) / 2;
  };
  const spanA = (mid(config.tenkan) + mid(config.kijun)) / 2;
  const spanB = mid(config.senkouB);
  const top = Math.max(spanA, spanB);
  const bottom = Math.min(spanA, spanB);
  if (price < bottom || price > top) return { blocked: false, top, bottom };
  return { blocked: true, top, bottom, reason: `ข้าม: ราคาอยู่ในเมฆ Ichimoku (${bottom.toFixed(top < 10 ? 5 : 3)}–${top.toFixed(top < 10 ? 5 : 3)}) รอให้หลุดเมฆก่อน` };
}

/**
 * spread สำรองของ Backtest เมื่อไม่มีค่าสดจาก MT5 (หน่วยราคา) เฉลี่ยจากไม้จริงตั้งแต่ 15 ธ.ค. 2026 (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
 * ค่าเดิมคิดจาก pip ทำให้ BTC เหลือ 1.2 และทอง 0.12 ผลย้อนหลังจึงดีเกินจริง
 */
const BACKTEST_SPREAD = Object.freeze({ XAUUSD: 0.23, BTCUSD: 9.1, USDJPY: 0.0124, EURUSD: 0.00008, GBPUSD: 0.0001, AUDUSD: 0.00009, ETHUSD: 0.3, SOLUSD: 0.012 });

/**
 * ราคาที่ไม้จะได้จริง: BUY ได้ Ask, SELL ได้ Bid ใช้คิด SL/TP ให้ตรงกับ Backtest (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
 * เดิม Live คิดจาก Bid ทั้งสองฝั่ง ไม้ Buy จึงได้ TP น้อยกว่าและเสีย SL มากกว่าที่ตั้งใจเท่ากับ spread
 */
function resolveEntryFillPrice(side, price, brokerCap = null) {
  const bid = Number(price || 0);
  if (side !== 'BUY' || !(bid > 0)) return bid;
  const ask = Number(brokerCap?.ask || 0);
  return ask >= bid ? ask : bid + Math.max(0, Number(brokerCap?.spread || 0));
}

/**
 * ด่านต้นทุน spread ของเหรียญที่เพิ่มใหม่ (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 * spread ของโบรกต้องไม่เกิน 11% ของช่วงแกว่ง M5 (ค่ากลางจากแท่ง M1 ล่าสุด) ข้อมูลไม่พอถือว่าไม่ผ่าน
 */
const SPREAD_GATE_CONFIG = Object.freeze({ markets: ['ETHUSD', 'SOLUSD'], maxRatio: 0.11, minBars: 12, maxBars: 60 });

function evaluateSpreadCost({ marketId = '', spread = 0, closedCandles = [], config = SPREAD_GATE_CONFIG } = {}) {
  if (!config.markets.includes(String(marketId || '').toUpperCase())) return { blocked: false };
  // จัดกลุ่มตามเวลาจริงช่วง 5 นาที (ใช้ได้ทั้งแท่ง M1 และ M5) ไม่มีเวลาให้นับทีละ 5 แท่ง
  const buckets = new Map();
  closedCandles.forEach((bar, i) => {
    const ms = parseCandleTimeMs(bar.openTime ?? bar.time ?? 0);
    const key = ms > 0 ? Math.floor(ms / 300_000) : Math.floor(i / 5);
    const box = buckets.get(key) || { high: -Infinity, low: Infinity };
    box.high = Math.max(box.high, Number(bar.high));
    box.low = Math.min(box.low, Number(bar.low));
    buckets.set(key, box);
  });
  const ranges = [...buckets.values()].slice(-config.maxBars).map((x) => x.high - x.low);
  if (!(spread > 0) || ranges.length < config.minBars) return { blocked: true, reason: 'ข้าม: ยังไม่มีข้อมูลพอเทียบ spread กับช่วงแกว่ง' };
  ranges.sort((a, b) => a - b);
  const median = ranges[Math.floor(ranges.length / 2)];
  const ratio = median > 0 ? spread / median : Infinity;
  if (ratio <= config.maxRatio) return { blocked: false, ratio };
  return { blocked: true, ratio, reason: `ข้าม: spread กินช่วงแกว่ง ${Math.round(ratio * 100)}% (เกิน ${Math.round(config.maxRatio * 100)}%)` };
}

/** ตรวจสี/ทิศทางแท่งเทียน: เขียว/ฟ้า (close > open) = BUY, แดง (close < open) = SELL */
function getCandleDirection(candle) {
  if (!candle || typeof candle !== 'object') return 'HOLD';
  const o = Number(candle.open || 0);
  const c = Number(candle.close || 0);
  if (!(o > 0 && c > 0)) return 'HOLD';
  if (c > o) return 'BUY';
  if (c < o) return 'SELL';
  return 'HOLD';
}

/** รวมแท่ง M1 เป็นกรอบเวลาที่กำหนด (H1/H4/D1) สำหรับ fallback เมื่อไม่มีข้อมูลตรงจาก MT5 */
function aggregateM1ToTimeframeCandles(m1Candles = [], tfMs = 3_600_000) {
  if (!Array.isArray(m1Candles) || m1Candles.length === 0 || !(tfMs > 0)) return [];
  const buckets = new Map();
  for (const c of m1Candles) {
    const ms = parseCandleTimeMs(c.openTime ?? c.time ?? 0);
    if (!Number.isFinite(ms) || ms <= 0) continue;
    const bKey = Math.floor(ms / tfMs) * tfMs;
    const prev = buckets.get(bKey);
    if (!prev) {
      buckets.set(bKey, {
        openTime: bKey,
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        volume: Number(c.volume || 0)
      });
    } else {
      prev.high = Math.max(prev.high, Number(c.high));
      prev.low = Math.min(prev.low, Number(c.low));
      prev.close = Number(c.close);
      prev.volume += Number(c.volume || 0);
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.openTime - b.openTime);
}

/** คำนวณ TP/SL จากค่าเฉลี่ยสถิติเทรดจริงของแต่ละคู่เงิน (ไม่แคบจนโดนไส้ และไม่กว้างเกินไป) */
function resolveMtfAvgTpSl({ marketId, signal, price, decimals = 2, brokerMinDist = 0 } = {}) {
  const px = Number(price || 0);
  if (!(px > 0) || (signal !== 'BUY' && signal !== 'SELL')) return null;
  const stat = MTF_AVG_STATS_TPSL[marketId] || { slDist: px * 0.002, tpDist: px * 0.004 };
  const minDist = Math.max(Number(brokerMinDist || 0), Math.pow(10, -decimals) * 10);
  const slDist = Math.max(Number(stat.slDist), minDist);
  const tpDist = Math.max(Number(stat.tpDist), minDist * 1.5);
  const stopLoss = signal === 'BUY' ? Number((px - slDist).toFixed(decimals)) : Number((px + slDist).toFixed(decimals));
  const takeProfit = signal === 'BUY' ? Number((px + tpDist).toFixed(decimals)) : Number((px - tpDist).toFixed(decimals));
  return {
    stopLoss,
    takeProfit,
    stopDist: Number(slDist.toFixed(decimals + 2)),
    tpDist: Number(tpDist.toFixed(decimals + 2))
  };
}

/**
 * ประเมินทิศทางแนวโน้มใหญ่จากแท่งเทียน 4H + 1H + 1D สำหรับคุมทิศทางโหมด M1_ENGULF_BOUNCE (ป้องกันโดนลากกิน SL)
 * กฎ: แท่ง 4H และ 1H ต้องสีเดียวกัน (เขียวเหมือนกัน -> เน้น BUY, แดงเหมือนกัน -> เน้น SELL) โดยมี 1D ยืนยันความแข็งแกร่ง (15 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 */
function evaluateM1HtfTrendBias({ h4Candles = [], h1Candles = [], d1Candles = [] } = {}) {
  const h4 = Array.isArray(h4Candles) && h4Candles.length > 0 ? h4Candles[h4Candles.length - 1] : null;
  const h1 = Array.isArray(h1Candles) && h1Candles.length > 0 ? h1Candles[h1Candles.length - 1] : null;
  const d1 = Array.isArray(d1Candles) && d1Candles.length > 0 ? d1Candles[d1Candles.length - 1] : null;
  const h4Dir = getCandleDirection(h4);
  const h1Dir = getCandleDirection(h1);
  const d1Dir = getCandleDirection(d1);
  const hasHtfData = Boolean(h4 && h1 && (h4Dir !== 'HOLD' || h1Dir !== 'HOLD'));
  const icon = (d) => (d === 'BUY' ? '🟢เขียว' : (d === 'SELL' ? '🔴แดง' : '⚪โดจิ'));
  const labelTh = `4H:${icon(h4Dir)} • 1H:${icon(h1Dir)} • 1D:${icon(d1Dir)}`;

  // ยึด 4H+1H หรือ 1H+1D ตรงกัน (ดู 1H เป็นหลัก ถ้า 1H ตรงกับ 1D ให้เชื่อฝั่งนั้น) (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17][RULE-28]
  if ((h4Dir === 'BUY' && h1Dir === 'BUY') || (h1Dir === 'BUY' && d1Dir === 'BUY')) {
    const strong = h4Dir === 'BUY' && h1Dir === 'BUY' && d1Dir === 'BUY';
    return {
      allowedSide: 'BUY',
      h4Dir, h1Dir, d1Dir,
      hasHtfData: true,
      strength: strong ? 'STRONG' : 'MODERATE',
      labelTh,
      reason: `แนวโน้มใหญ่ขาขึ้น (${labelTh}) → เน้นฝั่ง BUY`
    };
  }
  if ((h4Dir === 'SELL' && h1Dir === 'SELL') || (h1Dir === 'SELL' && d1Dir === 'SELL')) {
    const strong = h4Dir === 'SELL' && h1Dir === 'SELL' && d1Dir === 'SELL';
    return {
      allowedSide: 'SELL',
      h4Dir, h1Dir, d1Dir,
      hasHtfData: true,
      strength: strong ? 'STRONG' : 'MODERATE',
      labelTh,
      reason: `แนวโน้มใหญ่ขาลง (${labelTh}) → เน้นฝั่ง SELL`
    };
  }
  return {
    allowedSide: 'HOLD',
    h4Dir, h1Dir, d1Dir,
    hasHtfData,
    strength: 'CONFLICT',
    labelTh,
    reason: `1H/4H/1D ยังไม่ไปทางเดียวกัน (${labelTh}) → รอสอดคล้องกันเพื่อกันโดนลากกิน SL`
  };
}

/** ตรวจว่าเวลาไทย (UTC+7) อยู่ในช่วงค่ำตลาด NY (19:00–01:59 ICT) หรือไม่ (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28] */
function isNyEveningIct(nowMs = Date.now()) {
  const ict = new Date(Number(nowMs || Date.now()) + 7 * 3600_000);
  const hr = ict.getUTCHours();
  return hr >= 19 || hr < 2;
}

/**
 * กรองแท่งสะบัดแรง (Spike Guard) เฉพาะ 5 คู่ที่กำไรต่ำกว่า $100 (XAUUSD, GBPUSD, EURUSD, AUDUSD, USDJPY)
 * ไม่แตะ BTCUSD 100% เพราะ BTCUSD เป็นตัวทำกำไรหลักอยู่แล้ว (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17][RULE-28]
 */
function evaluateNonBtcSpikeGuard({ marketId = '', candles = [], atrM1 = 0 } = {}) {
  const mId = String(marketId || '').trim().toUpperCase();
  if (mId === 'BTCUSD') return { blocked: false, reason: 'BTC_EXEMPT' };
  const safeAtr = Number(atrM1 || 0);
  if (!(safeAtr > 0) || !Array.isArray(candles) || candles.length < 2) return { blocked: false, reason: 'OK' };
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const rLast = Math.abs(Number(last?.high || 0) - Number(last?.low || 0));
  const rPrev = Math.abs(Number(prev?.high || 0) - Number(prev?.low || 0));
  const maxRange = Math.max(rLast, rPrev);
  if (maxRange > safeAtr * 2.2) {
    return {
      blocked: true,
      ratio: Number((maxRange / safeAtr).toFixed(2)),
      reason: `แท่ง M1 สะบัดแรงผิดปกติ (${(maxRange / safeAtr).toFixed(2)}x ATR) → ข้ามเพื่อกันโดนลาก SL`
    };
  }
  return { blocked: false, reason: 'OK' };
}

/**
 * ประเมินสัญญาณ Follow 4Hr + 1D พร้อมเกตยืนยัน 1Hr หลังแพ้:
 *  1) 4Hr และ 1D ต้องสีเดียวกัน (BUY=ฟ้า/เขียว, SELL=แดง)
 *  2) ถ้าเคยแพ้ล่าสุด (lossState.at > 0) ต้องรอแท่ง 1Hr ใหม่ที่สีเดียวกับ 4Hr จึง Follow ต่อได้
 */
function evaluateMtf4h1dSignal({ h4Candles = [], d1Candles = [], h1Candles = [], lossState = null } = {}) {
  const h4 = Array.isArray(h4Candles) && h4Candles.length > 0 ? h4Candles[h4Candles.length - 1] : null;
  const d1 = Array.isArray(d1Candles) && d1Candles.length > 0 ? d1Candles[d1Candles.length - 1] : null;
  const h1 = Array.isArray(h1Candles) && h1Candles.length > 0 ? h1Candles[h1Candles.length - 1] : null;
  const h4Dir = getCandleDirection(h4);
  const d1Dir = getCandleDirection(d1);
  const h1Dir = getCandleDirection(h1);
  const h1OpenMs = parseCandleTimeMs(h1?.openTime ?? h1?.time ?? 0) || 0;
  const label = (d) => (d === 'BUY' ? 'ฟ้า/ขึ้น' : (d === 'SELL' ? 'แดง/ลง' : 'โดจิ/รอ'));

  if (h4Dir === 'HOLD' || d1Dir === 'HOLD') {
    return {
      signal: 'HOLD',
      score: 50,
      h4Dir,
      d1Dir,
      h1Dir,
      h1OpenMs,
      waiting1hConfirm: false,
      reason: `รอทิศทางแท่ง 4Hr (${label(h4Dir)}) / 1D (${label(d1Dir)})`
    };
  }
  if (h4Dir !== d1Dir) {
    return {
      signal: 'HOLD',
      score: 45,
      h4Dir,
      d1Dir,
      h1Dir,
      h1OpenMs,
      waiting1hConfirm: false,
      reason: `4Hr (${label(h4Dir)}) สวนทาง 1D (${label(d1Dir)}) → งดเข้า (HOLD)`
    };
  }
  if (lossState && Number(lossState.at || 0) > 0) {
    const lossH1Ms = Number(lossState.h1CandleTimeMs || 0);
    const isSameH1Bar = lossH1Ms > 0 && h1OpenMs > 0 && h1OpenMs <= lossH1Ms;
    if (isSameH1Bar || h1Dir !== h4Dir) {
      return {
        signal: 'HOLD',
        score: 55,
        h4Dir,
        d1Dir,
        h1Dir,
        h1OpenMs,
        waiting1hConfirm: true,
        reason: isSameH1Bar
          ? `แพ้ล่าสุด → รอแท่ง 1Hr ใหม่ยืนยันทางเดียวกับ 4Hr (${label(h4Dir)})`
          : `แพ้ล่าสุด → 1Hr (${label(h1Dir)}) ยังไม่ตรงทางเดียวกับ 4Hr (${label(h4Dir)})`
      };
    }
    return {
      signal: h4Dir,
      score: 85,
      h4Dir,
      d1Dir,
      h1Dir,
      h1OpenMs,
      waiting1hConfirm: false,
      confirmedBy1h: true,
      reason: `1Hr ยืนยันทางเดียวกับ 4Hr + 1D (${label(h4Dir)}) → Follow ${h4Dir}`
    };
  }
  return {
    signal: h4Dir,
    score: 80,
    h4Dir,
    d1Dir,
    h1Dir,
    h1OpenMs,
    waiting1hConfirm: false,
    confirmedBy1h: false,
    reason: `4Hr + 1D ทิศทางตรงกัน (${label(h4Dir)}) → Follow ${h4Dir}`
  };
}
const M5_LAST2M_CONFIG = {
  candleMs: 300_000,
  windowSec: 120,
  minEntrySecondsLeft: 40,
  minReopenSecondsLeft: 45,
  wickCapAtrMult: 0.15,
  minBodyAtrRatio: 0.25,
  maxFlipsPerCandle: 2,
  safetyTpSlMult: 3.0
};

/**
 * 5 แผนที่ทำกำไรสุทธิเป็นบวกจริงใน D1 (v2.168.0, 10 ธ.ค. 2026 ผู้ใช้สั่ง "แผนไหนไม่เวิร์คตัดออกให้หมด") [RULE-17]
 * ตัด 5 แผนที่ขาดทุนหนักออกถาวรจากวงจรเลือกแผน:
 *   PLAN_B_TREND_PULLBACK (-102.17), SCALP_EMA_MICRO_CROSS (-96.60),
 *   SCALP_RSI_MEAN_REVERSION (-52.50), M5_CANDLE_PULLBACK (-45.74), SCALP_BREAKOUT_MOMENTUM (-16.65)
 */
const PROFITABLE_CORE_PLANS = [
  'SCALP_SUPERTREND_ADX',
  'PLAN_C_RANGE_REVERSAL',
  'PLAN_A_FRACTALS',
  'SCALP_SESSION_SWEEP',
  'SCALP_BB_SQUEEZE_BOUNCE'
];
const DISABLED_LOSING_PLANS = new Set([
  'PLAN_B_TREND_PULLBACK',
  'SCALP_EMA_MICRO_CROSS',
  'SCALP_RSI_MEAN_REVERSION',
  'M5_CANDLE_PULLBACK',
  'SCALP_BREAKOUT_MOMENTUM'
]);

/** โหมดเริ่มต้น v2.168.0 = LEGACY_MULTI_PLAN (ใช้ 5 แผนหลักที่ทำกำไรจริง) — เปิด M5_LAST2M_ONLY ได้ผ่านปุ่มสลับ */
function isM5Last2mOnlyMode(ledger = {}) {
  return String(ledger?.strategyMode || STRATEGY_MODE_LEGACY) === STRATEGY_MODE_M5_LAST2M_ONLY;
}

/** บอกตำแหน่งเวลาในแท่ง M5 ปัจจุบันจากนาฬิกาเครื่อง: secIntoCandle, candleEndMs และอยู่ในหน้าต่าง 2 นาทีสุดท้ายหรือไม่ */
function getM5CandlePhase(nowMs = Date.now(), cfg = M5_LAST2M_CONFIG) {
  const candleMs = Number(cfg.candleMs || 300_000);
  const startMs = Math.floor(Number(nowMs) / candleMs) * candleMs;
  const secIntoCandle = Math.floor((Number(nowMs) - startMs) / 1000);
  const windowStartSec = Math.round(candleMs / 1000) - Number(cfg.windowSec || 120);
  return {
    candleStartMs: startMs,
    candleEndMs: startMs + candleMs,
    secIntoCandle,
    secondsLeft: Math.max(0, Math.round(candleMs / 1000) - secIntoCandle),
    inWindow: secIntoCandle >= windowStartSec
  };
}

/** อ่านสีแท่ง M5 จาก open/close โดยตัด Doji (ตัวแท่ง < 5% ATR) ทิ้ง เพื่อไม่ให้พลิกไม้เพราะราคาแกว่งที่จุดเปิดแท่ง */
function getM5CandleColor(candle, atr14 = 0, cfg = M5_LAST2M_CONFIG) {
  if (!candle) return 'NONE';
  const body = Number(candle.close) - Number(candle.open);
  const minBody = Math.max(0, Number(atr14 || 0) * Number(cfg.minBodyAtrRatio || 0));
  if (!Number.isFinite(body) || Math.abs(body) <= minBody || body === 0) return 'NONE';
  return body > 0 ? 'GREEN' : 'RED';
}

/** คำนวณ SL จากปลายไส้ฝั่งตรงข้าม + ATR × 0.15 และกันระยะไม่ให้แคบกว่าข้อกำหนด Broker */
function computeM5WickStopLoss({ side, candle, price, atr14 = 0, decimals = 2, brokerMinDist = 0, cfg = M5_LAST2M_CONFIG } = {}) {
  const px = Number(price || 0);
  if (!candle || !(px > 0) || (side !== 'BUY' && side !== 'SELL')) return null;
  const cap = Math.max(0, Number(atr14 || 0)) * Number(cfg.wickCapAtrMult || 0.15);
  const minDist = Math.max(Number(brokerMinDist || 0), Math.pow(10, -decimals) * 10);
  let sl = side === 'BUY' ? Number(candle.low) - cap : Number(candle.high) + cap;
  const dist = side === 'BUY' ? px - sl : sl - px;
  // ราคาแตะปลายไส้พอดี หรือ ATR เล็กมาก → ดัน SL ออกให้ได้ระยะขั้นต่ำของ Broker
  if (!(dist >= minDist)) sl = side === 'BUY' ? px - minDist : px + minDist;
  const stopDist = Math.abs(px - sl);
  const tpDist = stopDist * Number(cfg.safetyTpSlMult || 3);
  return {
    stopLoss: Number(sl.toFixed(decimals)),
    stopDist: Number(stopDist.toFixed(decimals + 2)),
    // TP ไกลไว้เป็นเกราะเท่านั้น จุดออกจริงคือ "แท่ง M5 ปิด" หรือ "สีแท่งพลิก"
    takeProfit: Number((side === 'BUY' ? px + tpDist : px - tpDist).toFixed(decimals))
  };
}

/**
 * สัญญาณเข้าไม้ของสูตร M5 Last-2m: คืน BUY/SELL เฉพาะเมื่ออยู่ใน 2 นาทีสุดท้ายและแท่ง M5 มีสีชัด
 * m1Candles = แท่ง M1 จาก Feed (ถูกรวมเป็น M5 ในฟังก์ชันนี้) — ต้องมีแท่ง M1 ของนาทีที่ 2+ ในแท่งแล้ว กันข้อมูลค้างจากแท่งก่อน
 */
function evaluateM5Last2mEntry({ m1Candles = [], price = 0, atr14 = 0, decimals = 2, brokerMinDist = 0, nowMs = Date.now(), cfg = M5_LAST2M_CONFIG } = {}) {
  const phase = getM5CandlePhase(nowMs, cfg);
  const base = { signal: 'HOLD', phase, candle: null, color: 'NONE', stopLoss: 0, takeProfit: 0, stopDist: 0 };
  if (!phase.inWindow) return { ...base, reason: `รอ 2 นาทีสุดท้ายของแท่ง M5 (อีก ${Math.max(0, phase.secondsLeft - cfg.windowSec)}s)` };
  if (phase.secondsLeft < Number(cfg.minEntrySecondsLeft || 40)) {
    return { ...base, reason: `เหลือเวลา ${phase.secondsLeft}s < ${cfg.minEntrySecondsLeft || 40}s — งดเปิดไม้ท้ายแท่งกันโดน Spread` };
  }
  const m5 = aggregateM1ToM5Candles(m1Candles);
  const cur = m5[m5.length - 1];
  const lastM1 = Array.isArray(m1Candles) ? m1Candles[m1Candles.length - 1] : null;
  const lastM1Ms = parseCandleTimeMs(lastM1?.openTime ?? lastM1?.time ?? 0);
  const minuteIdx = (cur && Number.isFinite(lastM1Ms)) ? Math.floor((lastM1Ms - Number(cur.openTime)) / 60_000) : -1;
  if (!cur || minuteIdx < 2) return { ...base, reason: 'ข้อมูลแท่ง M5 ปัจจุบันยังไม่อัปเดต (รอ Feed)' };
  const color = getM5CandleColor(cur, atr14, cfg);
  if (color === 'NONE') return { ...base, candle: cur, reason: 'แท่ง M5 ตัวแท่งเล็ก (< 25% ATR) — รอแท่งมีแรงชัด' };
  const side = color === 'GREEN' ? 'BUY' : 'SELL';
  // กรองตามเทรนด์ M5 (EMA8 vs EMA21) เพื่อไม่ให้เข้าสวนเทรนด์หลัก (v2.167.2, 10 ธ.ค. 2026)
  if (m5.length >= 21) {
    const closes = m5.map((c) => Number(c.close));
    const ema8 = calcEMA(closes, 8).pop();
    const ema21 = calcEMA(closes, 21).pop();
    if (side === 'BUY' && Number(cur.close) < ema21 && ema8 < ema21) {
      return { ...base, candle: cur, color, reason: 'แท่งเขียวสวนเทรนด์ M5 (ราคา & EMA8 < EMA21) — ข้ามรอบนี้' };
    }
    if (side === 'SELL' && Number(cur.close) > ema21 && ema8 > ema21) {
      return { ...base, candle: cur, color, reason: 'แท่งแดงสวนเทรนด์ M5 (ราคา & EMA8 > EMA21) — ข้ามรอบนี้' };
    }
  }
  const slInfo = computeM5WickStopLoss({ side, candle: cur, price, atr14, decimals, brokerMinDist, cfg });
  if (!slInfo) return { ...base, candle: cur, color, reason: 'คำนวณ SL ไม่ได้' };
  return {
    ...base,
    signal: side,
    candle: cur,
    color,
    ...slInfo,
    reason: `แท่ง M5 ${color === 'GREEN' ? 'เขียว' : 'แดง'} ใน 2 นาทีสุดท้าย (เหลือ ${phase.secondsLeft}s) → ${side} SL ไส้ฝั่งตรงข้าม+0.15ATR @ ${slInfo.stopLoss}`
  };
}

/**
 * ตัดสินการออกของไม้สูตร M5 Last-2m (ปรับ v2.167.2, 10 ธ.ค. 2026):
 *  - แท่ง M5 ที่เปิดไม้ปิดแล้ว → ถ้ากำไรและแท่งปิดสีเดียวกับไม้ ให้เลื่อน SL กันทุน (Break-Even) ปล่อยวิ่งต่อพ้น Spread; ถ้าขาดทุนหรือสีตรงข้าม ปิดทันทีรอรอบใหม่
 *  - สีแท่งพลิกสวนไม้ → ปิดทันที และเปิดแก้เฉพาะเมื่อยังไม่เกินโควตา + เหลือเวลา >= 45 วินาที (กันเปิดแก้ตอนเหลือ 10 วินาทีแล้วโดน Spread)
 */
function evaluateM5Last2mExit({ pos, currentCandle = null, closedCandle = null, currentPrice = 0, atr14 = 0, nowMs = Date.now(), flipsUsed = 0, cfg = M5_LAST2M_CONFIG } = {}) {
  if (!pos) return { shouldClose: false };
  const endMs = Number(pos.m5CandleEndMs || 0);
  const px = Number(currentPrice || 0);
  if (endMs > 0 && Number(nowMs) >= endMs) {
    const inProfit = px > 0 && (pos.side === 'BUY' ? px > Number(pos.entryPrice) : px < Number(pos.entryPrice));
    const closedColor = getM5CandleColor(closedCandle || currentCandle, atr14, { ...cfg, minBodyAtrRatio: 0.05 });
    const sameColor = (pos.side === 'BUY' && closedColor === 'GREEN') || (pos.side === 'SELL' && closedColor === 'RED');
    if (inProfit && sameColor && !pos.m5ExtendedToNextCandle) {
      return { shouldClose: false, moveToBreakEven: true, extendCandle: true };
    }
    return { shouldClose: true, reason: 'M5_LAST2M_CANDLE_CLOSED_EXIT', reopenSide: null };
  }
  const color = getM5CandleColor(currentCandle, atr14, cfg);
  const opposite = (pos.side === 'BUY' && color === 'RED') || (pos.side === 'SELL' && color === 'GREEN');
  if (!opposite) return { shouldClose: false, color };
  const phase = getM5CandlePhase(nowMs, cfg);
  const enoughTime = phase.secondsLeft >= Number(cfg.minReopenSecondsLeft || 45);
  const canReopen = Number(flipsUsed || 0) < Number(cfg.maxFlipsPerCandle || 0) && enoughTime;
  return {
    shouldClose: true,
    reason: 'M5_LAST2M_COLOR_FLIP_EXIT',
    reopenSide: canReopen ? (color === 'GREEN' ? 'BUY' : 'SELL') : null,
    color
  };
}

/**
 * คำนวณจุดย้าย Stop Loss แบบ Auto Break-Even (กันทุนอัตโนมัติ) และ Trailing Stop เพื่อปิด Order เมื่อได้กำไร
 * พร้อมเช็ค Broker Cap (Stops/Freeze Level + Spread) กันติด Cap ของโบรกเกอร์ (2 ธ.ค. ผู้ใช้สั่ง)
 */
function computeTrailingSlTarget({ pos, currentPrice, decimals = 2, pipSize = 0.01, atr14 = 0, brokerCap = null, aiSuggestedSl = null, aiTrailGap = null, profitHeldSec = null, lossDebtUsd = 0, floatingProfitUsd = null, letWinnersRun = false, fastBeMinR = 0.35, fastBeSec = 10 } = {}) {
  if (!pos || !Number.isFinite(currentPrice) || currentPrice <= 0) return { shouldMove: false };
  const entry = Number(pos.entryPrice);
  const tp = Number(pos.takeProfit);
  const oldSl = Number(pos.stopLoss);
  const initialSl = Number(pos.initialStopLoss || pos.stopLoss);
  const isBuy = pos.side === 'BUY';
  const tpDist = Number.isFinite(tp) && tp > 0 ? Math.abs(tp - entry) : 0;
  const brokerMinDist = Math.max(0, Number(brokerCap?.minStopDist || 0));
  const pairPip = Math.max(Math.pow(10, -decimals), Number(pipSize || Math.pow(10, -decimals)));
  const initialRisk = Math.abs(entry - initialSl) > 0
    ? Math.abs(entry - initialSl)
    : (tpDist > 0 ? tpDist * 0.25 : Math.max(Number(atr14 || 0) * 0.5, brokerMinDist, pairPip * 5));
  if (!Number.isFinite(initialRisk) || initialRisk <= 0) return { shouldMove: false };

  const profitDist = isBuy ? (currentPrice - entry) : (entry - currentPrice);
  const rMultiple = profitDist / initialRisk;
  const progress = tpDist > 0 ? (profitDist / tpDist) : rMultiple;
  // Recovery-Gated Trailing (6 ธ.ค. 2026 ผู้ใช้สั่ง):
  // หากมีหนี้ขาดทุนสะสม (lossDebtUsd > 0) ห้ามเปิด Break-Even / Trailing จนกว่ากำไรลอยตัวจะ Recovery ส่วนที่เสียได้แล้วเท่านั้น
  const debt = Math.max(0, Number(lossDebtUsd || 0));
  const unitsNum = Math.max(0, Number(pos.units || 0));
  const fltUsd = floatingProfitUsd !== null && Number.isFinite(Number(floatingProfitUsd))
    ? Number(floatingProfitUsd)
    : (profitDist * unitsNum);
  if (debt > 0 && fltUsd < debt) {
    return {
      shouldMove: false,
      recoveryPending: true,
      lossDebtUsd: Number(debt.toFixed(2)),
      floatingProfitUsd: Number(fltUsd.toFixed(2)),
      rMultiple: Number(rMultiple.toFixed(2)),
      progress: Number(progress.toFixed(2))
    };
  }

  // กันทุนอัตโนมัติ (Break-Even + Buffer ชดเชย Spread/Slippage เต็มจำนวน >= 1.6x Spread เพื่อไม่ให้ปิดแล้วขาดทุน 3 ธ.ค. 2026)
  const spreadBuf = Math.max(0, Number(brokerCap?.spread || 0));
  const beBuffer = Math.max(initialRisk * 0.10, Number(atr14 || 0) * 0.08, spreadBuf * 1.6, pairPip * 3);
  const safeGap = Math.max(brokerMinDist, pairPip * 2);
  const heldSec = Number.isFinite(Number(profitHeldSec)) && profitHeldSec !== null
    ? Number(profitHeldSec)
    : (pos.profitSinceAt ? Math.max(0, (Date.now() - Date.parse(pos.profitSinceAt)) / 1000) : 0);
  const beMinR = letWinnersRun ? 0.70 : Math.max(0.15, Number(fastBeMinR || 0.35));
  const trailMinR = letWinnersRun ? 1.00 : 0.45;
  const timeTriggeredBe = !letWinnersRun && heldSec >= Math.max(3, Number(fastBeSec || 10)) && profitDist > (beBuffer + safeGap);

  // Auto Break-Even: โหมด letWinnersRun รอ >= 0.70R เพื่อให้ไม้ชนะวิ่งกินคำใหญ่ (6 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (profitDist <= (beBuffer + safeGap * 0.5) || (rMultiple < beMinR && !timeTriggeredBe)) {
    return { shouldMove: false, rMultiple: Number(rMultiple.toFixed(2)), progress: Number(progress.toFixed(2)) };
  }

  const recoveryPriceOffset = (debt > 0 && unitsNum > 0)
    ? Math.min(debt / unitsNum, Math.max(0, profitDist - safeGap - pairPip))
    : 0;
  const effectiveBeOffset = Math.max(beBuffer, recoveryPriceOffset);
  const beFloor = isBuy ? (entry + effectiveBeOffset) : (entry - effectiveBeOffset);

  // Continuous Trailing Stop: โหมด letWinnersRun เริ่มไต่ที่ >= 0.90R และขยาย Gap เป็น 0.50x ATR / 0.45R (6 ธ.ค. 2026 ผู้ใช้สั่ง)
  const parsedAiGap = Number(aiTrailGap);
  const riskGapMult = letWinnersRun ? 0.45 : 0.25;
  const atrGapMult = letWinnersRun ? 0.50 : 0.28;
  const basePairGap = Math.max(initialRisk * riskGapMult, Number(atr14 || 0) * atrGapMult, spreadBuf * 2.0, pairPip * 6, brokerMinDist);
  const trailGap = Number.isFinite(parsedAiGap) && parsedAiGap > 0
    ? Math.max(parsedAiGap, brokerMinDist, pairPip * 3)
    : basePairGap;
  const trailCandidate = isBuy ? (currentPrice - trailGap) : (currentPrice + trailGap);
  const isTrailingPhase = rMultiple >= trailMinR && (isBuy ? trailCandidate > beFloor : trailCandidate < beFloor);
  let quantTarget = isTrailingPhase ? trailCandidate : beFloor;

  // บังคับระยะห่างจากราคาปัจจุบันไม่ให้น้อยกว่า Broker Cap จริง (Stops/Freeze Level)
  if (isBuy && quantTarget > currentPrice - safeGap) {
    quantTarget = currentPrice - safeGap;
    if (quantTarget < entry) return { shouldMove: false, reason: 'BROKER_CAP_WAIT', rMultiple: Number(rMultiple.toFixed(2)) };
  } else if (!isBuy && quantTarget < currentPrice + safeGap) {
    quantTarget = currentPrice + safeGap;
    if (quantTarget > entry) return { shouldMove: false, reason: 'BROKER_CAP_WAIT', rMultiple: Number(rMultiple.toFixed(2)) };
  }

  let candidate = quantTarget;
  const aiSl = Number(aiSuggestedSl);
  if (Number.isFinite(aiSl) && aiSl > 0) {
    // Safety Guard: ยอมรับค่า AI เฉพาะเมื่อไม่ถอยหลังกว่า Break-Even และไม่ติด Broker Cap
    if (isBuy && aiSl >= beFloor && aiSl < currentPrice - safeGap) {
      candidate = Math.max(quantTarget, aiSl);
    } else if (!isBuy && aiSl <= beFloor && aiSl > currentPrice + safeGap) {
      candidate = Math.min(quantTarget, aiSl);
    }
  }

  const rounded = Number(candidate.toFixed(decimals));
  // Step การขยับไต่ SL เฉพาะคู่เงิน (ขยับต่อเนื่องทุกครั้งที่วิ่งพ้น minStep ของคู่นั้น)
  const minStep = Math.max(pairPip, initialRisk * 0.03);
  const improved = isBuy ? (rounded - oldSl >= minStep) : (oldSl - rounded >= minStep);
  if (!improved) return { shouldMove: false, rMultiple: Number(rMultiple.toFixed(2)), progress: Number(progress.toFixed(2)) };

  return {
    shouldMove: true,
    newSl: rounded,
    mode: isTrailingPhase ? 'TRAILING_LOCK' : 'BREAK_EVEN',
    rMultiple: Number(rMultiple.toFixed(2)),
    progress: Number((Math.max(0, Math.min(1, progress)) * 100).toFixed(0))
  };
}

/**
 * Soft Pre-SL Early Exit: ตั้ง Hard SL บน MT5 เป็นเบาะนิรภัย แล้วให้ระบบชิงปิดก่อนถึง SL
 * เมื่อราคาวิ่งย้อนเข้ามาในโซน Buffer (ตาม Spread + สัดส่วน Initial Risk) เพื่อลด Slippage ทะลุ SL (5 ธ.ค. ผู้ใช้สั่ง)
 */
function evaluateSoftPreSlExit({ pos, currentPrice, spreadPrice = 0, decimals = 2, spreadMult = 1.5, riskRatio = 0.15, maxRiskRatio = 0.35 } = {}) {
  if (!pos || !Number.isFinite(Number(currentPrice)) || !Number.isFinite(Number(pos.stopLoss)) || Number(pos.stopLoss) <= 0) {
    return { shouldClose: false };
  }
  const isBuy = pos.side === 'BUY';
  const px = Number(currentPrice);
  const sl = Number(pos.stopLoss);
  const distToSl = isBuy ? (px - sl) : (sl - px);
  if (distToSl <= 0) {
    return { shouldClose: false, alreadyHitSl: true };
  }
  const entry = Number(pos.entryPrice || px);
  const initSl = Number(pos.initialStopLoss || sl);
  const initialRisk = Math.max(Math.abs(entry - initSl), Math.abs(entry - sl), 1e-6);
  const sp = Math.max(0, Number(spreadPrice || 0));
  const rawBuffer = (pos.trailingActivated || pos.breakEvenActivated)
    ? Math.max(sp * Math.min(1.25, spreadMult), initialRisk * Math.min(0.08, riskRatio))
    : Math.max(sp * spreadMult, initialRisk * riskRatio);
  const preSlBuffer = Math.min(rawBuffer, Math.max(sp * spreadMult, initialRisk * maxRiskRatio));
  if (preSlBuffer > 0 && distToSl <= preSlBuffer) {
    return {
      shouldClose: true,
      reason: pos.trailingActivated ? 'SOFT_PRE_TRAILING_SL_CLOSE' : 'SOFT_PRE_SL_CLOSE',
      distToSl: Number(distToSl.toFixed(decimals)),
      preSlBuffer: Number(preSlBuffer.toFixed(decimals))
    };
  }
  return {
    shouldClose: false,
    distToSl: Number(distToSl.toFixed(decimals)),
    preSlBuffer: Number(preSlBuffer.toFixed(decimals))
  };
}

/**
 * ตรวจจับเคส Slippage ผิดปกติ (5 ธ.ค. ผู้ใช้สั่ง):
 *  1) EXIT_BEYOND_SL: ราคาปิดจริงทะลุพ้น Stop Loss ที่ตั้งไว้
 *  2) ENTRY_BEYOND_TP: ราคาเปิดออเดอร์จริงพุ่งเลย Take Profit ไปแล้ว
 */
function detectSlippageAnomaly({ kind = 'EXIT', pos = {}, price = null, reason = '' } = {}) {
  const isBuy = pos.side === 'BUY';
  if (kind === 'ENTRY') {
    const entry = Number(price ?? pos.entryPrice);
    const tp = Number(pos.takeProfit);
    if (!Number.isFinite(entry) || !Number.isFinite(tp) || tp <= 0) return null;
    const beyondTp = isBuy ? (entry >= tp) : (entry <= tp);
    if (!beyondTp) return null;
    const overshoot = isBuy ? (entry - tp) : (tp - entry);
    return {
      caseType: 'ENTRY_BEYOND_TP',
      marketId: pos.marketId || '',
      side: pos.side || '',
      mt5Ticket: pos.mt5Ticket || null,
      orderType: pos.orderType || 'MARKET',
      planUsed: pos.planUsed || '',
      pendingPrice: pos.pendingPrice || null,
      entryPrice: entry,
      takeProfit: tp,
      overshootPrice: Number(Math.max(0, overshoot).toFixed(6)),
      executionMode: pos.executionMode || 'PAPER'
    };
  }

  const exitP = Number(price ?? pos.exitPrice);
  const sl = Number(pos.stopLoss);
  if (!Number.isFinite(exitP) || !Number.isFinite(sl) || sl <= 0) return null;
  const isSlRelated = /SL|STOP|MT5_CLOSED_SYNC|CUTLOSS/i.test(String(reason || ''));
  if (!isSlRelated) return null;
  const overshoot = isBuy ? (sl - exitP) : (exitP - sl);
  if (overshoot <= 0) return null;
  return {
    caseType: 'EXIT_BEYOND_SL',
    marketId: pos.marketId || '',
    side: pos.side || '',
    mt5Ticket: pos.mt5Ticket || null,
    planUsed: pos.planUsed || '',
    closeReason: reason || '',
    entryPrice: pos.entryPrice || null,
    stopLoss: sl,
    exitPrice: exitP,
    overshootPrice: Number(overshoot.toFixed(6)),
    executionMode: pos.executionMode || 'PAPER'
  };
}

/**
 * ระบุโซนเวลาตลาด (Session), เปรียบเทียบพฤติกรรมช่วงเวลาเดียวกันของวันก่อน และจิตวิทยาตลาด (1 ธ.ค. ผู้ใช้สั่ง)
 */
function detectMarketSessionContext(candles = [], rsi14 = 50, zoneStatus = 'MID_RANGE', newsSentiment = 'NEUTRAL', nowDate = new Date()) {
  const utcHour = nowDate.getUTCHours();
  const ictHour = (utcHour + 7) % 24;
  let sessionName = 'Asian (Tokyo/Sydney)';
  let marketRegion = 'Asia-Pacific';
  let sessionTrait = 'กรอบแคบ เคารพแนวรับ/แนวต้านดี';

  if (utcHour >= 6 && utcHour < 8) {
    sessionName = 'Pre-London Transition';
    marketRegion = 'Asia → Europe';
    sessionTrait = 'เริ่มสะสมวอลุ่มก่อนตลาดยุโรปเปิด';
  } else if (utcHour >= 8 && utcHour < 13) {
    sessionName = 'London Session (Europe)';
    marketRegion = 'Europe / London';
    sessionTrait = 'วอลุ่มสูง ทดสอบแนวรับ/แนวต้านชัดเจน';
  } else if (utcHour >= 13 && utcHour < 17) {
    sessionName = 'London–New York Overlap';
    marketRegion = 'Europe + US';
    sessionTrait = 'สภาพคล่องสูงสุด ระวัง Stop Hunt และข่าวสหรัฐฯ';
  } else if (utcHour >= 17) {
    sessionName = 'New York Late / Rollover';
    marketRegion = 'US / Rollover';
    sessionTrait = 'แรงซื้อขายเริ่มแผ่ว ระวัง Spread ช่วง Rollover';
  }

  // เปรียบเทียบแท่งเทียนช่วงชั่วโมงเดียวกันของวันก่อน (±2 ชม. UTC)
  const todayUtcDate = nowDate.toISOString().slice(0, 10);
  const prevSameHour = (Array.isArray(candles) ? candles : []).filter((c) => {
    if (!c?.openTime) return false;
    const d = new Date(c.openTime);
    if (Number.isNaN(d.getTime())) return false;
    const cDate = d.toISOString().slice(0, 10);
    if (cDate >= todayUtcDate) return false;
    const diffH = Math.abs(d.getUTCHours() - utcHour);
    return diffH <= 2 || diffH >= 22;
  });

  let yesterdaySummary = 'ยังไม่มีข้อมูลวันก่อนหน้าเพียงพอ';
  let yesterdayBias = 'UNKNOWN';
  if (prevSameHour.length >= 2) {
    const firstOpen = prevSameHour[0].open;
    const lastClose = prevSameHour[prevSameHour.length - 1].close;
    const prevHigh = Math.max(...prevSameHour.map((c) => c.high));
    const prevLow = Math.min(...prevSameHour.map((c) => c.low));
    const chgPct = firstOpen > 0 ? ((lastClose - firstOpen) / firstOpen) * 100 : 0;
    yesterdayBias = chgPct > 0.08 ? 'BULLISH' : (chgPct < -0.08 ? 'BEARISH' : 'SIDEWAYS');
    yesterdaySummary = `เมื่อวานช่วงเวลานี้ (${yesterdayBias}): ${chgPct >= 0 ? '+' : ''}${chgPct.toFixed(2)}% (กรอบ ${prevLow.toFixed(2)}–${prevHigh.toFixed(2)})`;
  }

  let psychologyNote = 'ตลาดสมดุล (Neutral Crowd) — รอราคาเข้าโซนค่อยเข้า';
  if (zoneStatus === 'IN_RESISTANCE' && rsi14 >= 62) {
    psychologyNote = 'ฝูงชน FOMO ไล่ซื้อที่แนวต้าน — เสี่ยงโดนเจ้ามือทุบเก็บ Stop (เหมาะหาจังหวะ SELL)';
  } else if (zoneStatus === 'IN_SUPPORT' && rsi14 <= 38) {
    psychologyNote = 'ฝูงชน Panic Sell ที่แนวรับ — มีโอกาสเด้งกลับจากแรงช้อนซื้อ (เหมาะหาจังหวะ BUY)';
  } else if (newsSentiment === 'BULLISH' && zoneStatus === 'IN_RESISTANCE') {
    psychologyNote = 'ข่าวบวกหนุนแต่ราคาติดแนวต้าน — ระวัง Buy the Rumor, Sell the Fact';
  } else if (newsSentiment === 'BEARISH' && zoneStatus === 'IN_SUPPORT') {
    psychologyNote = 'ข่าวลบกดดันแต่ราคาถึงแนวรับ — ระวัง Bear Trap ก่อนเด้งสั้น';
  }

  return {
    sessionName,
    marketRegion,
    ictHour: `${String(ictHour).padStart(2, '0')}:${String(nowDate.getUTCMinutes()).padStart(2, '0')} ICT`,
    sessionTrait,
    yesterdayBias,
    yesterdaySummary,
    psychologyNote
  };
}

/**
 * วิเคราะห์โครงสร้างกราฟ (HH/HL vs LH/LL) และรูปแบบ M / W Pattern เพื่อประกอบคะแนนออก Order (1 ธ.ค. ผู้ใช้สั่ง)
 */
/**
 * ตรวจจับแท่ง Imbalance (ราคาพุ่งขึ้น/ทุบลงแรงผิดปกติ >= 1.45x ATR และเนื้อแท่งแน่น >= 52%)
 * ทั้งแท่ง M5 ปัจจุบันที่กำลังวิ่ง (curr) และแท่ง M5 ที่เพิ่งปิด (prev) เพื่อไม่ให้สวนเทรนด์ฉับพลันทุกคู่เงิน (3 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function detectCandleImbalance({ candles = [], atr14 = 0, price = 0 } = {}) {
  const valid = Array.isArray(candles)
    ? candles.filter((c) => c && Number.isFinite(c.open) && Number.isFinite(c.high) && Number.isFinite(c.low) && Number.isFinite(c.close))
    : [];
  if (valid.length < 2 || !Number.isFinite(price) || price <= 0) {
    return { type: 'NONE', atrMult: 0, candle: null, isLive: false };
  }
  const safeAtr = Math.max(Number(atr14 || 0), price * 0.0008);
  const curr = valid[valid.length - 1];
  const prev = valid[valid.length - 2];

  const checkBar = (c, isLive) => {
    const range = Math.max(0, c.high - c.low);
    const body = c.close - c.open;
    const absBody = Math.abs(body);
    if (range <= 0 || absBody < safeAtr * 1.45) return null;
    const bodyRatio = absBody / range;
    if (bodyRatio < 0.52) return null;
    const atrMult = Number((absBody / safeAtr).toFixed(2));
    if (body > 0) {
      const holdMin = c.open + absBody * (isLive ? 0.70 : 0.50);
      if (price >= holdMin) return { type: 'BULL_IMBALANCE', atrMult, candle: c, isLive };
    } else if (body < 0) {
      const holdMax = c.open - absBody * (isLive ? 0.70 : 0.50);
      if (price <= holdMax) return { type: 'BEAR_IMBALANCE', atrMult, candle: c, isLive };
    }
    return null;
  };

  return checkBar(curr, true) || checkBar(prev, false) || { type: 'NONE', atrMult: 0, candle: null, isLive: false };
}

/**
 * กลยุทธ์ M5 Pullback Candle + Imbalance Trend-Follow (3 ธ.ค. 2026 ผู้ใช้สั่ง):
 *   - หากเกิดแท่ง Imbalance พุ่งแรง (ขาขึ้น/ขาลง) ให้ไปตามทิศทาง Imbalance ทันที ห้ามเปิดสวน
 *   - แนวโน้มขาขึ้น (EMA20 > EMA50 และราคาเหนือ EMA50): รอแท่ง M5 ปิดเป็นแท่งแดง -> BUY, TP = High ของแท่งแดง
 *   - แนวโน้มขาลง  (EMA20 < EMA50 และราคาต่ำกว่า EMA50): รอแท่ง M5 ปิดเป็นแท่งเขียว -> SELL, TP = Low ของแท่งเขียว
 */
function evaluateM5PullbackCandle({ candles = [], price = 0, ema20 = 0, ema50 = 0, atr14 = 0, rsi14 = 50, macdHist = null, decimals = 2, brokerCap = null } = {}) {
  const valid = Array.isArray(candles)
    ? candles.filter((c) => c && Number.isFinite(c.open) && Number.isFinite(c.high) && Number.isFinite(c.low) && Number.isFinite(c.close))
    : [];
  if (valid.length < 2 || !Number.isFinite(price) || price <= 0) {
    return {
      signal: 'HOLD',
      zoneStatus: 'M5_PULLBACK_WAIT',
      takeProfit: 0,
      stopLoss: 0,
      trend: 'SIDEWAY',
      triggerCandle: null,
      reason: 'ข้อมูลแท่งเทียนยังไม่เพียงพอ'
    };
  }
  const prev = valid[valid.length - 2];
  const brokerMinDist = Math.max(0, Number(brokerCap?.minStopDist || 0));
  const safeAtr = Math.max(Number(atr14 || 0), price * 0.0008);
  const safeRsi = Number.isFinite(Number(rsi14)) ? Number(rsi14) : 50;
  // ตัวกรองกันเปิดยอดดอย/โคนตม: ในเทรนด์ขึ้นยาว/ลงยาวชัดเจน ให้ขยายเพดาน RSI เป็น 78/22 และ 2.5x ATR เพื่อไม่ให้ตกรถ (6 ธ.ค. 2026 ผู้ใช้สั่ง)
  const isStrongUp = ema20 > ema50 && price > ema20;
  const isStrongDown = ema20 < ema50 && price < ema20;
  const isOverboughtPeak = safeRsi >= (isStrongUp ? 78 : 68) || (ema20 > 0 && (price - ema20) > safeAtr * (isStrongUp ? 2.5 : 1.35));
  const isOversoldValley = safeRsi <= (isStrongDown ? 22 : 32) || (ema20 > 0 && (ema20 - price) > safeAtr * (isStrongDown ? 2.5 : 1.35));
  // สำหรับแท่ง Imbalance พุ่งแรง อนุญาตให้วิ่งตามได้ตราบใดที่ยังไม่สุดรอบ (RSI < 72 และห่าง EMA20 <= 3.2x ATR)
  const isImbalancePeak = safeRsi >= 72 || (ema20 > 0 && (price - ema20) > safeAtr * 3.2);
  const isImbalanceValley = safeRsi <= 28 || (ema20 > 0 && (ema20 - price) > safeAtr * 3.2);

  // 1) ตรวจแท่ง Imbalance พุ่งแรงก่อนเสมอ: ถ้าราคาพุ่ง/ทุบแรง ให้วิ่งตามเทรนด์ Imbalance ทันที แต่ห้ามไล่ยอดดอย/โคนตม (3 ธ.ค. 2026 ผู้ใช้สั่ง)
  const imb = detectCandleImbalance({ candles: valid, atr14: safeAtr, price });
  if (imb.type === 'BULL_IMBALANCE' && imb.candle) {
    if (isImbalancePeak || (macdHist !== null && Number(macdHist) < 0)) {
      return {
        signal: 'HOLD',
        zoneStatus: 'PEAK_BUY_BLOCK',
        takeProfit: 0,
        stopLoss: 0,
        trend: 'UPTREND',
        triggerCandle: imb.candle,
        reason: macdHist !== null && Number(macdHist) < 0
          ? 'งด BUY Imbalance: MACD ยังติดลบอยู่ (รอแรงส่งเป็นบวกก่อน)'
          : `งด BUY ยอดดอยแม้มี Imbalance ขาขึ้น (RSI ${safeRsi.toFixed(1)} หรือห่าง EMA20 > 1.35x ATR)`
      };
    }
    const slDist = Math.max(safeAtr * 0.90, brokerMinDist * 1.5, Math.abs(price - imb.candle.low) * 0.65);
    const sl = Number((price - slDist).toFixed(decimals));
    const tp = Number((price + Math.max(slDist * 2.0, brokerMinDist * 2.5)).toFixed(decimals));
    return {
      signal: 'BUY',
      zoneStatus: 'M5_BULL_IMBALANCE_BUY',
      takeProfit: tp,
      stopLoss: sl,
      trend: 'UPTREND',
      triggerCandle: imb.candle,
      reason: `พบแท่ง Imbalance ขาขึ้นพุ่งแรง (${imb.atrMult}x ATR) → ตามเทรนด์ BUY ทันที`
    };
  }
  if (imb.type === 'BEAR_IMBALANCE' && imb.candle) {
    if (isImbalanceValley || (macdHist !== null && Number(macdHist) > 0)) {
      return {
        signal: 'HOLD',
        zoneStatus: 'VALLEY_SELL_BLOCK',
        takeProfit: 0,
        stopLoss: 0,
        trend: 'DOWNTREND',
        triggerCandle: imb.candle,
        reason: macdHist !== null && Number(macdHist) > 0
          ? 'งด SELL Imbalance: MACD ยังเป็นบวกอยู่ (รอแรงส่งติดลบก่อน)'
          : `งด SELL โคนตมแม้มี Imbalance ขาลง (RSI ${safeRsi.toFixed(1)} หรือห่าง EMA20 > 1.35x ATR)`
      };
    }
    const slDist = Math.max(safeAtr * 0.90, brokerMinDist * 1.5, Math.abs(imb.candle.high - price) * 0.65);
    const sl = Number((price + slDist).toFixed(decimals));
    const tp = Number((price - Math.max(slDist * 2.0, brokerMinDist * 2.5)).toFixed(decimals));
    return {
      signal: 'SELL',
      zoneStatus: 'M5_BEAR_IMBALANCE_SELL',
      takeProfit: tp,
      stopLoss: sl,
      trend: 'DOWNTREND',
      triggerCandle: imb.candle,
      reason: `พบแท่ง Imbalance ขาลงทุบแรง (${imb.atrMult}x ATR) → ตามเทรนด์ SELL ทันที`
    };
  }
  const isUptrend = ema20 > ema50 && price > ema50;
  const isDowntrend = ema20 < ema50 && price < ema50;
  const curr = valid[valid.length - 1];
  const isRedClosed = prev.close < prev.open;
  const isGreenClosed = prev.close > prev.open;
  // กันแท่งแดงเถือกกลับตัวลงแล้วไป BUY (หรือแท่งเขียวกลับตัวขึ้นแล้วไป SELL) (6 ธ.ค. 2026 ผู้ใช้สั่ง)
  const currBearBreak = curr && (curr.close < prev.low || (curr.close < curr.open && (curr.open - curr.close) > safeAtr * 0.8));
  const currBullBreak = curr && (curr.close > prev.high || (curr.close > curr.open && (curr.close - curr.open) > safeAtr * 0.8));
  const bearReversalActive = (macdHist !== null && Number(macdHist) < 0) || (ema20 > 0 && price < ema20) || currBearBreak;
  const bullReversalActive = (macdHist !== null && Number(macdHist) > 0) || (ema20 > 0 && price > ema20) || currBullBreak;

  if (isUptrend && isRedClosed) {
    if (bearReversalActive) {
      return {
        signal: 'HOLD',
        zoneStatus: 'M5_REVERSAL_GUARD_HOLD',
        takeProfit: 0,
        stopLoss: 0,
        trend: 'SIDEWAY',
        triggerCandle: prev,
        reason: 'แท่งแดงกำลังทุบลง/หลุด EMA20 หรือ MACD ติดลบ → งด BUY สวนแท่งแดงกลับตัว'
      };
    }
    if (isOverboughtPeak) {
      return {
        signal: 'HOLD',
        zoneStatus: 'PEAK_BUY_BLOCK',
        takeProfit: 0,
        stopLoss: 0,
        trend: 'UPTREND',
        triggerCandle: prev,
        reason: `งด BUY ยอดดอย (RSI ${safeRsi.toFixed(1)} / ราคาห่าง EMA20 > 1.35x ATR)`
      };
    }
    // ถ้าราคาเลย High แท่งแดงไปแล้ว หรือระยะถึง High สั้นเกิน ATR (TP เล็กเกินไป) ให้ขยับ TP ออกไปอย่างน้อย 1.35x ATR (6 ธ.ค. 2026 ผู้ใช้สั่ง)
    const minPullbackTpDist = Math.max(brokerMinDist * 1.5, safeAtr * 0.35);
    const tp = (price < prev.high && (prev.high - price) >= minPullbackTpDist)
      ? Number(prev.high.toFixed(decimals))
      : Number((price + Math.max(safeAtr * 1.35, brokerMinDist * 2.0)).toFixed(decimals));
    const slDist = Math.max(safeAtr * 0.85, brokerMinDist * 1.5, Math.abs(price - prev.low) + safeAtr * 0.15);
    const sl = Number((price - slDist).toFixed(decimals));
    return {
      signal: 'BUY',
      zoneStatus: 'M5_RED_PULLBACK_BUY',
      takeProfit: tp,
      stopLoss: sl,
      trend: 'UPTREND',
      triggerCandle: prev,
      reason: `แนวโน้มขาขึ้น + แท่งแดงปิดแล้ว → BUY (TP ${tp})`
    };
  }

  if (isDowntrend && isGreenClosed) {
    if (bullReversalActive) {
      return {
        signal: 'HOLD',
        zoneStatus: 'M5_REVERSAL_GUARD_HOLD',
        takeProfit: 0,
        stopLoss: 0,
        trend: 'SIDEWAY',
        triggerCandle: prev,
        reason: 'แท่งเขียวกำลังพุ่งทะลุ EMA20 หรือ MACD เป็นบวก → งด SELL สวนแท่งเขียวกลับตัว'
      };
    }
    if (isOversoldValley) {
      return {
        signal: 'HOLD',
        zoneStatus: 'VALLEY_SELL_BLOCK',
        takeProfit: 0,
        stopLoss: 0,
        trend: 'DOWNTREND',
        triggerCandle: prev,
        reason: `งด SELL โคนตม (RSI ${safeRsi.toFixed(1)} / ราคาห่าง EMA20 > 1.35x ATR)`
      };
    }
    const minPullbackTpDist = Math.max(brokerMinDist * 1.5, safeAtr * 0.35);
    const tp = (price > prev.low && (price - prev.low) >= minPullbackTpDist)
      ? Number(prev.low.toFixed(decimals))
      : Number((price - Math.max(safeAtr * 1.35, brokerMinDist * 2.0)).toFixed(decimals));
    const slDist = Math.max(safeAtr * 0.85, brokerMinDist * 1.5, Math.abs(prev.high - price) + safeAtr * 0.15);
    const sl = Number((price + slDist).toFixed(decimals));
    return {
      signal: 'SELL',
      zoneStatus: 'M5_GREEN_PULLBACK_SELL',
      takeProfit: tp,
      stopLoss: sl,
      trend: 'DOWNTREND',
      triggerCandle: prev,
      reason: `แนวโน้มขาลง + แท่ง M5 เขียวปิดแล้ว → SELL (TP Low แท่งเขียว ${tp})`
    };
  }

  return {
    signal: 'HOLD',
    zoneStatus: 'M5_PULLBACK_WAIT',
    takeProfit: 0,
    stopLoss: 0,
    trend: isUptrend ? 'UPTREND' : (isDowntrend ? 'DOWNTREND' : 'SIDEWAY'),
    triggerCandle: prev,
    reason: isUptrend
      ? 'แนวโน้มขาขึ้น: รอแท่ง M5 ปิดสีแดงก่อนค่อย BUY'
      : (isDowntrend
        ? 'แนวโน้มขาลง: รอแท่ง M5 ปิดสีเขียวก่อนค่อย SELL'
        : 'แนวโน้มยังไม่ชัดเจน (Sideway): รอเทรนด์และแท่ง M5 ปิด')
  };
}

function detectMoveExhaustion({ candles = [], bb = null, rsi14 = 50, rsi7 = 50, ema5 = null, zones = null, fractalInfo = null } = {}) {
  /**
   * ตรวจจับจุดสิ้นสุดรอบ BUY / SELL (Move Exhaustion) จาก 4 ปัจจัยรวมกัน (3 ธ.ค. 2026 ผู้ใช้สั่ง):
   * 1) RSI14 / RSI7 เข้าเขตตึงตัว (Overbought/Oversold)
   * 2) ราคาแตะ/ทะลุขอบ Bollinger Band บน/ล่าง
   * 3) แท่งเทียนเกิด Rejection Wick (>= 40% ของแท่ง) หรือ Engulfing กลับตัว
   * 4) แตะแนวต้าน/แนวรับ หรือกวาด Up/Down Fractal แล้วปิดกลับเข้ามา
   */
  const valid = Array.isArray(candles) ? candles : [];
  if (valid.length < 3 || !bb) return { exhaustion: 'NONE', buyEndScore: 0, sellEndScore: 0, reason: '' };
  const last = valid[valid.length - 1];
  const prev = valid[valid.length - 2];
  const barRange = Math.max(1e-9, Number(last.high) - Number(last.low));
  const upperWickRatio = (Number(last.high) - Math.max(Number(last.open), Number(last.close))) / barRange;
  const lowerWickRatio = (Math.min(Number(last.open), Number(last.close)) - Number(last.low)) / barRange;
  const isBearCandle = Number(last.close) < Number(last.open);
  const isBullCandle = Number(last.close) > Number(last.open);
  const bearEngulf = isBearCandle && Number(prev.close) > Number(prev.open) && Number(last.close) <= Number(prev.open);
  const bullEngulf = isBullCandle && Number(prev.close) < Number(prev.open) && Number(last.close) >= Number(prev.open);

  let buyEndScore = 0;
  const buyEndReasons = [];
  if (rsi14 >= 65 || rsi7 >= 70) { buyEndScore += 1; buyEndReasons.push(`แรงซื้อตึงตัว (${rsi14}/100)`); }
  if (Number(last.high) >= Number(bb.upper)) { buyEndScore += 1; buyEndReasons.push('ราคาพุ่งชนเพดานบน'); }
  if (upperWickRatio >= 0.40 || bearEngulf) { buyEndScore += 1; buyEndReasons.push(bearEngulf ? 'แท่งแดงกลืนกลับลง' : 'มีไส้บนโดนตบขาย'); }
  if ((zones?.resistanceLevel && Number(last.high) >= Number(zones.resistanceLevel) * 0.9995)
    || (fractalInfo?.upFractal && Number(last.high) >= Number(fractalInfo.upFractal.price) && Number(last.close) < Number(last.high))) {
    buyEndScore += 1;
    buyEndReasons.push('ชนจุดต้านด้านบน');
  }

  let sellEndScore = 0;
  const sellEndReasons = [];
  if (rsi14 <= 35 || rsi7 <= 30) { sellEndScore += 1; sellEndReasons.push(`แรงขายตึงตัว (${rsi14}/100)`); }
  if (Number(last.low) <= Number(bb.lower)) { sellEndScore += 1; sellEndReasons.push('ราคาลงชนพื้นล่าง'); }
  if (lowerWickRatio >= 0.40 || bullEngulf) { sellEndScore += 1; sellEndReasons.push(bullEngulf ? 'แท่งเขียวกลืนกลับขึ้น' : 'มีไส้ล่างโดนช้อนซื้อ'); }
  if ((zones?.supportLevel && Number(last.low) <= Number(zones.supportLevel) * 1.0005)
    || (fractalInfo?.downFractal && Number(last.low) <= Number(fractalInfo.downFractal.price) && Number(last.close) > Number(last.low))) {
    sellEndScore += 1;
    sellEndReasons.push('ชนจุดรับด้านล่าง');
  }

  const hasBearRejection = upperWickRatio >= 0.40 || bearEngulf;
  const hasBullRejection = lowerWickRatio >= 0.40 || bullEngulf;
  // ยืนยันจากราคาจริง (3 ธ.ค. 2026 ผู้ใช้สั่ง): ถ้าราคายังปิดเขียวเหนือ EMA5 = ยังพุ่งโหด ห้ามสวน SELL; ถ้าราคายังปิดแดงใต้ EMA5 = ยังลงแรง ห้ามสวน BUY
  const stillPumpingAboveEma5 = Number.isFinite(Number(ema5)) && Number(ema5) > 0 && isBullCandle && Number(last.close) >= Number(ema5);
  const stillDumpingBelowEma5 = Number.isFinite(Number(ema5)) && Number(ema5) > 0 && isBearCandle && Number(last.close) <= Number(ema5);

  if (hasBearRejection && !stillPumpingAboveEma5 && buyEndScore >= 3 && buyEndScore > sellEndScore) {
    return { exhaustion: 'BUY_EXHAUSTED', buyEndScore, sellEndScore, reason: `สิ้นสุดรอบ BUY (${buyEndReasons.join(' + ')})` };
  }
  if (hasBullRejection && !stillDumpingBelowEma5 && sellEndScore >= 3 && sellEndScore > buyEndScore) {
    return { exhaustion: 'SELL_EXHAUSTED', buyEndScore, sellEndScore, reason: `สิ้นสุดรอบ SELL (${sellEndReasons.join(' + ')})` };
  }
  return { exhaustion: 'NONE', buyEndScore, sellEndScore, reason: '' };
}

function detectChartPatterns(candles = [], atr14 = 0) {
  const slice = (Array.isArray(candles) ? candles : []).slice(-36);
  if (slice.length < 12) {
    return { patternName: 'NONE', structure: 'NEUTRAL', scoreDelta: 0, labelTh: 'ยังไม่พบรูปแบบชัดเจน' };
  }
  const swingHighs = [];
  const swingLows = [];
  for (let i = 1; i < slice.length - 1; i++) {
    if (slice[i].high >= slice[i - 1].high && slice[i].high >= slice[i + 1].high) {
      swingHighs.push({ idx: i, price: slice[i].high });
    }
    if (slice[i].low <= slice[i - 1].low && slice[i].low <= slice[i + 1].low) {
      swingLows.push({ idx: i, price: slice[i].low });
    }
  }

  let structure = 'NEUTRAL';
  let scoreDelta = 0;
  const notes = [];
  if (swingHighs.length >= 2 && swingLows.length >= 2) {
    const h1 = swingHighs[swingHighs.length - 2];
    const h2 = swingHighs[swingHighs.length - 1];
    const l1 = swingLows[swingLows.length - 2];
    const l2 = swingLows[swingLows.length - 1];
    if (h2.price < h1.price && l2.price < l1.price) {
      structure = 'LOWER_HIGHS_LOWS';
      scoreDelta -= 10;
      notes.push('โครงสร้างทำ High/Low ต่ำลง (แรงซื้อลดลง)');
    } else if (h2.price > h1.price && l2.price > l1.price) {
      structure = 'HIGHER_HIGHS_LOWS';
      scoreDelta += 10;
      notes.push('โครงสร้างยก High/Low สูงขึ้น (แรงซื้อต่อเนื่อง)');
    }
  }

  let patternName = 'NONE';
  const lastClose = slice[slice.length - 1].close;
  const tol = Math.max(atr14 * 0.45, lastClose * 0.0015);
  const minDepth = Math.max(atr14 * 0.35, lastClose * 0.0005);

  if (swingLows.length >= 2) {
    const l1 = swingLows[swingLows.length - 2];
    const l2 = swingLows[swingLows.length - 1];
    if (l2.idx - l1.idx >= 3 && Math.abs(l1.price - l2.price) <= tol) {
      const midHigh = Math.max(...slice.slice(l1.idx, l2.idx + 1).map((c) => c.high));
      if (midHigh - Math.max(l1.price, l2.price) >= minDepth && lastClose > l2.price) {
        patternName = 'W_DOUBLE_BOTTOM';
        scoreDelta += 14;
        notes.unshift('W Pattern (Double Bottom)');
      }
    }
  }
  if (patternName === 'NONE' && swingHighs.length >= 2) {
    const h1 = swingHighs[swingHighs.length - 2];
    const h2 = swingHighs[swingHighs.length - 1];
    if (h2.idx - h1.idx >= 3 && Math.abs(h1.price - h2.price) <= tol) {
      const midLow = Math.min(...slice.slice(h1.idx, h2.idx + 1).map((c) => c.low));
      if (Math.min(h1.price, h2.price) - midLow >= minDepth && lastClose < h2.price) {
        patternName = 'M_DOUBLE_TOP';
        scoreDelta -= 14;
        notes.unshift('M Pattern (Double Top)');
      }
    }
  }

  return {
    patternName,
    structure,
    scoreDelta,
    labelTh: notes.join(' • ') || 'ไซด์เวย์ปกติ'
  };
}

/**
 * คำนวณโซนแนวรับ (Support Zone) และโซนแนวต้าน (Resistance Zone) จากแท่งเทียนระยะสั้น
 * สำหรับกลยุทธ์ Scalping เข้า Order เฉพาะเมื่อราคาสัมผัสโซนสำคัญ (1 ธ.ค. ผู้ใช้สั่ง)
 */
function detectSupportResistanceZones(candles = [], atr14 = 0, decimals = 2) {
  // ใช้ 36 แท่งล่าสุด (M5 = 3 ชม.) เพื่อให้โซนแคบและเข้า-ออกไวแบบ Fast Scalping (1 ธ.ค. ผู้ใช้สั่ง)
  const windowCandles = candles.slice(-36);
  const highs = windowCandles.map((c) => c.high);
  const lows = windowCandles.map((c) => c.low);
  const resistanceLevel = highs.length > 0 ? Math.max(...highs) : 0;
  const supportLevel = lows.length > 0 ? Math.min(...lows) : 0;
  const range = Math.max(resistanceLevel - supportLevel, atr14 * 2);
  const zoneBuffer = Math.max(atr14 * 0.55, range * 0.18);

  return {
    supportLevel: Number(supportLevel.toFixed(decimals)),
    resistanceLevel: Number(resistanceLevel.toFixed(decimals)),
    supportZone: {
      low: Number((supportLevel - zoneBuffer * 0.3).toFixed(decimals)),
      high: Number((supportLevel + zoneBuffer).toFixed(decimals))
    },
    resistanceZone: {
      low: Number((resistanceLevel - zoneBuffer).toFixed(decimals)),
      high: Number((resistanceLevel + zoneBuffer * 0.3).toFixed(decimals))
    }
  };
}

/**
 * ตรวจสอบแนวรับ-แนวต้าน (Support & Resistance Guard) ก่อนเปิด Order (5 ธ.ค. ผู้ใช้สั่ง):
 *  - ห้าม BUY เมื่อราคาเข้าโซนแนวต้าน (resistanceZone.low <= price) เพราะเสี่ยงโดนทุบกลับ
 *  - ห้าม SELL เมื่อราคาเข้าโซนแนวรับ (price <= supportZone.high) เพราะเสี่ยงโดนดีดสวน
 */
function evaluateSupportResistanceGuard({ signal, price, zones, atr14 = 0 } = {}) {
  if ((signal !== 'BUY' && signal !== 'SELL') || !Number.isFinite(Number(price)) || !zones) {
    return { blocked: false };
  }
  const px = Number(price);
  const resLow = Number(zones?.resistanceZone?.low || 0);
  const resLvl = Number(zones?.resistanceLevel || 0);
  const supHigh = Number(zones?.supportZone?.high || 0);
  const supLvl = Number(zones?.supportLevel || 0);
  // บล็อกเฉพาะตอนราคาจ่อติดขอบแนวต้าน/แนวรับจริง (<= 0.25x ATR) เพื่อไม่ให้ขวางไม้ตามเทรนด์ (6 ธ.ค. 2026 ผู้ใช้สั่ง)
  const minRoom = Math.max(Number(atr14 || 0) * 0.25, 0);

  if (signal === 'BUY' && resLvl > 0 && px >= resLow) {
    const roomToRes = resLvl - px;
    if (roomToRes <= minRoom) {
      return {
        blocked: true,
        reasonCode: 'RESISTANCE_BLOCK',
        reason: `งด BUY ชนแนวต้าน: ราคา ${px} จ่อขอบแนวต้าน (${resLvl})`
      };
    }
  }
  if (signal === 'SELL' && supLvl > 0 && px <= supHigh) {
    const roomToSup = px - supLvl;
    if (roomToSup <= minRoom) {
      return {
        blocked: true,
        reasonCode: 'SUPPORT_BLOCK',
        reason: `งด SELL ชนแนวรับ: ราคา ${px} จ่อขอบแนวรับ (${supLvl})`
      };
    }
  }
  return { blocked: false };
}

/**
 * วิเคราะห์กราฟ M5 + แท่ง M15 ปัจจุบัน + เวลาที่เหลือของแท่งเทียน (6 ธ.ค. 2026 ผู้ใช้สั่ง):
 *  - พฤติกรรมขาขึ้น: ถ้าราคาลงเกือบถึงไส้ล่างของแท่ง M15 (ยังไม่พ้นไส้) มักเด้งกลับ -> BUY
 *  - พฤติกรรมขาลง: ถ้าราคาขึ้นเกือบถึงไส้บนของแท่ง M15 แล้วเวลาแท่ง M15 ใกล้หมด -> มักลงกลับมากินแท่งนั้น -> SELL
 *  - ตรวจเทรนด์ย่อยในรอบ 15 นาทีปัจจุบัน: หากเปลี่ยนทิศกระทันหัน ให้สัญญาณเพื่อออกไม้แก้
 */
function evaluateM15M5CandleTiming({ candles = [], price = 0, atr14 = 0, ema20 = 0, nowMs = Date.now(), decimals = 2 } = {}) {
  const list = Array.isArray(candles) ? candles.filter((c) => Number.isFinite(c?.high) && Number.isFinite(c?.low)) : [];
  const windowStartMs = Math.floor(nowMs / 900_000) * 900_000;
  const m15ElapsedSec = Math.max(0, Math.min(900, Math.floor((nowMs - windowStartMs) / 1000)));
  const m15RemainingSec = Math.max(0, 900 - m15ElapsedSec);
  if (list.length === 0) {
    return {
      windowStartMs,
      m15ElapsedSec,
      m15RemainingSec,
      subTrend: 'FLAT',
      subTrendFlipped: false,
      signal: 'HOLD',
      pattern: 'NO_DATA'
    };
  }

  let m15Bars = list.filter((c) => {
    const tMs = Number(c.timeMs || (c.time ? c.time * 1000 : 0));
    return tMs >= windowStartMs && tMs < windowStartMs + 900_000;
  });
  if (m15Bars.length === 0) {
    const expectedBars = Math.max(1, Math.min(3, Math.floor(m15ElapsedSec / 300) + 1));
    m15Bars = list.slice(-expectedBars);
  }

  const m15Open = Number(m15Bars[0].open);
  const m15High = Math.max(...m15Bars.map((b) => Number(b.high)));
  const m15Low = Math.min(...m15Bars.map((b) => Number(b.low)));
  const px = Number.isFinite(Number(price)) && Number(price) > 0 ? Number(price) : Number(m15Bars[m15Bars.length - 1].close);
  const m15Range = Math.max(m15High - m15Low, Number(atr14 || 0) * 0.5, 1e-6);
  const bodyTop = Math.max(m15Open, px);
  const bodyBot = Math.min(m15Open, px);
  const lowerWick = Math.max(0, bodyBot - m15Low);
  const upperWick = Math.max(0, m15High - bodyTop);

  const lastBar = m15Bars[m15Bars.length - 1];
  const firstBar = m15Bars[0];
  let subTrend = 'FLAT';
  if (px > m15Open + m15Range * 0.08 && lastBar.close >= lastBar.open) {
    subTrend = 'UP';
  } else if (px < m15Open - m15Range * 0.08 && lastBar.close <= lastBar.open) {
    subTrend = 'DOWN';
  } else if (px > m15Open) {
    subTrend = 'UP';
  } else if (px < m15Open) {
    subTrend = 'DOWN';
  }

  const firstDir = firstBar.close > firstBar.open ? 'UP' : (firstBar.close < firstBar.open ? 'DOWN' : 'FLAT');
  const subTrendFlipped = m15Bars.length >= 2 && firstDir !== 'FLAT' && subTrend !== 'FLAT' && firstDir !== subTrend;

  let signal = 'HOLD';
  let pattern = 'M15_NEUTRAL';
  const distToLow = px - m15Low;
  const distToHigh = m15High - px;

  if ((subTrend === 'UP' || (ema20 > 0 && px >= ema20)) && lowerWick >= m15Range * 0.15 && distToLow > 0 && distToLow <= Math.max(lowerWick * 0.7, m15Range * 0.28) && m15RemainingSec >= 60) {
    signal = 'BUY';
    pattern = 'M15_LOWER_WICK_BOUNCE';
  } else if ((subTrend === 'DOWN' || (ema20 > 0 && px <= ema20)) && upperWick >= m15Range * 0.15 && distToHigh >= 0 && distToHigh <= Math.max(upperWick * 0.7, m15Range * 0.28) && m15RemainingSec <= 300) {
    signal = 'SELL';
    pattern = 'M15_UPPER_WICK_SWEEP_EXPIRY';
  } else if (subTrendFlipped) {
    signal = subTrend === 'UP' ? 'BUY' : 'SELL';
    pattern = `M15_SUBTREND_FLIP_${signal}`;
  }

  return {
    windowStartMs,
    m15ElapsedSec,
    m15RemainingSec,
    m15Open: Number(m15Open.toFixed(decimals)),
    m15High: Number(m15High.toFixed(decimals)),
    m15Low: Number(m15Low.toFixed(decimals)),
    m15Close: Number(px.toFixed(decimals)),
    lowerWick: Number(lowerWick.toFixed(decimals)),
    upperWick: Number(upperWick.toFixed(decimals)),
    subTrend,
    subTrendFlipped,
    signal,
    pattern
  };
}

/**
 * Trend-Follow Fallback (6 ธ.ค. 2026 ผู้ใช้สั่ง):
 * เมื่อไม่ได้อยู่ในโหมด STAND_BY และแผนหลักยังคืน HOLD แต่กราฟมีเทรนด์ชัด (EMA20/EMA50) -> ออกไม้ตามเทรนด์ทันที
 */
function evaluateTrendFollowEntry({ price = 0, ema20 = 0, ema50 = 0, rsi14 = 50, activePlan = '' } = {}) {
  if (activePlan === TRADING_PLANS.STAND_BY) return { signal: 'HOLD', reasonCode: 'STAND_BY' };
  const px = Number(price || 0);
  const e20 = Number(ema20 || 0);
  const e50 = Number(ema50 || 0);
  const rsi = Number(rsi14 || 50);
  if (px <= 0 || e20 <= 0 || e50 <= 0) return { signal: 'HOLD', reasonCode: 'NO_DATA' };
  // ผ่อนกรอบ RSI (BUY <= 74, SELL >= 26) เพื่อไม่ให้พลาดต้นเทรนด์หรือเทรนด์แรง (6 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (px > e20 && e20 > e50 && rsi <= 74) {
    return { signal: 'BUY', reasonCode: 'TREND_FOLLOW_BUY' };
  }
  if (px < e20 && e20 < e50 && rsi >= 26) {
    return { signal: 'SELL', reasonCode: 'TREND_FOLLOW_SELL' };
  }
  return { signal: 'HOLD', reasonCode: 'NO_CLEAR_TREND' };
}

/**
 * Adverse Loss Time-Cut & Instant Opposite Recovery (6 ธ.ค. 2026 ผู้ใช้สั่ง):
 * หากออกไม้แล้วราคาติดลบค้างเกิน 10 วินาที (และเกินระยะ Noise/Spread) ให้ปิดไม้นั้นแล้วออก Order สวนทันที
 */
function evaluateAdverseTimeCutAndReverse({ pos, currentPrice, lossHeldSec = 0, spreadPrice = 0, minLossHeldSec = 10, maxReverseChain = 2 } = {}) {
  if (!pos || !Number.isFinite(Number(currentPrice)) || Number(currentPrice) <= 0) return { shouldReverse: false };
  if (Number(pos.reverseChainCount || 0) >= maxReverseChain) return { shouldReverse: false, reason: 'MAX_REVERSE_CHAIN_REACHED' };
  const isBuy = pos.side === 'BUY';
  const entry = Number(pos.entryPrice || 0);
  const px = Number(currentPrice);
  const lossDist = isBuy ? (entry - px) : (px - entry);
  if (lossDist <= 0 || Number(lossHeldSec || 0) < minLossHeldSec) {
    return { shouldReverse: false };
  }
  const initSl = Number(pos.initialStopLoss || pos.stopLoss || entry);
  const initialRisk = Math.max(Math.abs(entry - initSl), 1e-6);
  const minAdverseDist = Math.max(Number(spreadPrice || 0) * 1.5, initialRisk * 0.20);
  if (lossDist < minAdverseDist) {
    return { shouldReverse: false };
  }
  return {
    shouldReverse: true,
    reverseSide: isBuy ? 'SELL' : 'BUY',
    lossHeldSec: Number(Number(lossHeldSec).toFixed(1)),
    lossDist
  };
}

/**
 * คำนวณ Take Profit สำหรับไม้แก้/ไม้สวน ให้ครอบคลุมจำนวนเงินที่เสียไปล่าสุด + Buffer 15% (6 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function computeRecoveryTakeProfit({ entryPrice, side, stopLoss, lossToRecoverUsd = 0, units = 0, decimals = 2 } = {}) {
  const entry = Number(entryPrice || 0);
  const sl = Number(stopLoss || entry);
  const slDist = Math.max(Math.abs(entry - sl), Math.pow(10, -decimals) * 10);
  const targetUsd = Math.max(0, Number(lossToRecoverUsd || 0)) * 1.15;
  const unitsNum = Math.max(0, Number(units || 0));
  const rawTpDist = (unitsNum > 0 && targetUsd > 0) ? (targetUsd / unitsNum) : (slDist * 2.0);
  const clampedTpDist = Math.max(slDist * 1.15, Math.min(slDist * 5.0, rawTpDist));
  return Number((side === 'BUY' ? (entry + clampedTpDist) : (entry - clampedTpDist)).toFixed(decimals));
}

/**
 * คำนวณสัญญาณ Fractals (Bill Williams) บนกรอบ M5 เท่านั้น (ไม่ Repaint เพราะยืนยันแท่งขวาครบ period แท่ง)
 * - ลูกศรขึ้น (Up Fractal): จุดยอด High -> สัญญาณ SELL
 * - ลูกศรลง (Down Fractal): จุดฐาน Low -> สัญญาณ BUY
 * (2 ธ.ค. ผู้ใช้สั่ง)
 */
function detectBillWilliamsFractals(candles = [], period = 2) {
  const safePeriod = Math.max(1, Math.min(5, Math.round(Number(period || 2))));
  const list = Array.isArray(candles) ? candles : [];
  if (list.length < safePeriod * 2 + 1) {
    return {
      period: safePeriod,
      timeframe: M5_ONLY_TIMEFRAME,
      upFractal: null,
      downFractal: null,
      latestFractal: null,
      activeSignal: 'HOLD',
      arrow: 'NONE',
      signalKey: ''
    };
  }

  let latestUp = null;
  let latestDown = null;
  for (let i = safePeriod; i <= list.length - 1 - safePeriod; i += 1) {
    const center = list[i];
    let isUp = true;
    let isDown = true;
    for (let offset = 1; offset <= safePeriod; offset += 1) {
      const left = list[i - offset];
      const right = list[i + offset];
      if (!left || !right) {
        isUp = false;
        isDown = false;
        break;
      }
      if (center.high <= left.high || center.high <= right.high) isUp = false;
      if (center.low >= left.low || center.low >= right.low) isDown = false;
    }
    if (isUp) {
      latestUp = {
        index: i,
        barsAgo: (list.length - 1) - i,
        time: center.time || i,
        price: Number(center.high),
        signal: 'SELL',
        arrow: 'UP'
      };
    }
    if (isDown) {
      latestDown = {
        index: i,
        barsAgo: (list.length - 1) - i,
        time: center.time || i,
        price: Number(center.low),
        signal: 'BUY',
        arrow: 'DOWN'
      };
    }
  }

  let latestFractal = null;
  if (latestUp && latestDown) {
    latestFractal = latestUp.index >= latestDown.index ? latestUp : latestDown;
  } else {
    latestFractal = latestUp || latestDown;
  }

  // ยอมรับเฉพาะ Fractal ล่าสุดที่ยังสดใหม่ (ยืนยันมาไม่เกิน safePeriod + 3 แท่ง M5) เพื่อไม่ให้เข้าออเดอร์ช้าเกินไป
  const maxFreshBarsAgo = safePeriod + 3;
  const isFresh = Boolean(latestFractal && latestFractal.barsAgo <= maxFreshBarsAgo);
  const activeSignal = isFresh ? latestFractal.signal : 'HOLD';
  const arrow = isFresh ? latestFractal.arrow : 'NONE';
  const signalKey = latestFractal
    ? `${latestFractal.signal}_${latestFractal.time}_${latestFractal.price}`
    : '';

  return {
    period: safePeriod,
    timeframe: M5_ONLY_TIMEFRAME,
    upFractal: latestUp,
    downFractal: latestDown,
    latestFractal,
    isFresh,
    activeSignal,
    arrow,
    signalKey
  };
}

/**
 * ตัดแท่งเทียนเฉพาะช่วงเวลา 4 ชั่วโมงปัจจุบัน (03:00, 07:00, 11:00, 15:00, 19:00, 23:00 ICT)
 * เพื่อให้การสแกนและคำนวณ Score ตรงกับพฤติกรรมตลาดของช่วงเวลานั้นๆ (2 ธ.ค. ผู้ใช้สั่ง)
 */
function get4HourSessionWindow(candles = [], nowMs = Date.now()) {
  const ictOffsetMs = 7 * 3600_000;
  const ictNow = new Date(nowMs + ictOffsetMs);
  const ictHour = ictNow.getUTCHours();
  // หาจุดเริ่มต้นของบล็อก 4 ชม.: 03, 07, 11, 15, 19, 23
  const blockStartHours = [3, 7, 11, 15, 19, 23];
  let startHour = 23;
  let dayShift = 0;
  if (ictHour < 3) {
    startHour = 23;
    dayShift = -1;
  } else {
    for (const h of blockStartHours) {
      if (ictHour >= h) startHour = h;
    }
  }
  const endHour = (startHour + 4) % 24;
  const label = `${String(startHour).padStart(2, '0')}:00-${String(endHour).padStart(2, '0')}:00 ICT`;
  const startIctMs = Date.UTC(ictNow.getUTCFullYear(), ictNow.getUTCMonth(), ictNow.getUTCDate() + dayShift, startHour, 0, 0, 0);
  const startUtcMs = startIctMs - ictOffsetMs;
  const endUtcMs = startUtcMs + 4 * 3600_000;

  const list = Array.isArray(candles) ? candles : [];
  const inBlock = list.filter((c) => {
    const rawT = c?.openTime ? Date.parse(c.openTime) : (Number.isFinite(c?.time) && c.time > 1_000_000_000 ? (c.time < 1e12 ? c.time * 1000 : c.time) : NaN);
    return Number.isFinite(rawT) && rawT >= startUtcMs && rawT < endUtcMs;
  });
  return {
    label,
    startHour,
    endHour,
    startUtcMs,
    endUtcMs,
    inBlockCount: inBlock.length,
    sessionCandles: inBlock.length >= 25 ? inBlock : list.slice(-90)
  };
}

/**
 * ตรวจจับ Liquidity Sweep ข้ามช่วงตลาดโลกทั้ง 3 เซสชัน (Asia 07-13, Europe 13-19, America/NY 19-03 ICT)
 * เช่น เอเชียเก็บของถูก -> ยุโรปเปิดลากกิน Stop บนแล้วเทขาย หรือ ยุโรปทำกรอบ -> เมกาเปิดลากกวาด Stop แล้วกลับตัว (2 ธ.ค. ผู้ใช้สั่ง)
 */
function detectSessionLiquiditySweep(candles = [], nowMs = Date.now()) {
  const list = Array.isArray(candles) ? candles : [];
  const ictOffsetMs = 7 * 3600_000;
  const ictNow = new Date(nowMs + ictOffsetMs);
  const ictHour = ictNow.getUTCHours();
  const activeSession = (ictHour >= 13 && ictHour < 19)
    ? 'EUROPE'
    : ((ictHour >= 19 || ictHour < 3) ? 'AMERICA' : 'ASIA');

  const getCandleIctHour = (c) => {
    const rawT = c?.openTime ? Date.parse(c.openTime) : (Number.isFinite(c?.time) && c.time > 1_000_000_000 ? (c.time < 1e12 ? c.time * 1000 : c.time) : NaN);
    if (!Number.isFinite(rawT)) return null;
    return new Date(rawT + ictOffsetMs).getUTCHours();
  };

  const buildRange = (bars) => {
    if (!bars.length) return null;
    return {
      bars: bars.length,
      high: Math.max(...bars.map((b) => b.high)),
      low: Math.min(...bars.map((b) => b.low))
    };
  };

  const asiaBars = [];
  const europeBars = [];
  const americaBars = [];
  for (const c of list) {
    const h = getCandleIctHour(c);
    if (h == null) continue;
    if (h >= 7 && h < 13) asiaBars.push(c);
    else if (h >= 13 && h < 19) europeBars.push(c);
    else americaBars.push(c);
  }

  const asiaRange = buildRange(asiaBars);
  const europeRange = buildRange(europeBars);
  const americaRange = buildRange(americaBars);

  // เลือกกรอบอ้างอิงของเซสชันก่อนหน้าตามเวลาตลาดปัจจุบัน
  let refName = '';
  let refRange = null;
  if (activeSession === 'EUROPE') {
    refName = 'ASIA';
    refRange = asiaRange;
  } else if (activeSession === 'AMERICA') {
    refName = europeRange ? 'EUROPE' : 'ASIA';
    refRange = europeRange || asiaRange;
  } else {
    refName = americaRange ? 'AMERICA' : 'EUROPE';
    refRange = americaRange || europeRange;
  }

  const emptyResult = {
    activeSession,
    refSession: refName,
    asiaRange,
    europeRange,
    americaRange,
    sweepSignal: 'HOLD',
    sweepStatus: 'SESSION_SWEEP_WAIT',
    reason: ''
  };

  if (!refRange || list.length < 5) return emptyResult;
  const recentLookback = list.slice(-6);
  const confirmed = list[list.length - 2] || list[list.length - 1];
  const recentMaxHigh = Math.max(...recentLookback.map((b) => b.high));
  const recentMinLow = Math.min(...recentLookback.map((b) => b.low));
  const isBearishClose = confirmed.close <= confirmed.open;
  const isBullishClose = confirmed.close >= confirmed.open;

  if (recentMaxHigh >= refRange.high && confirmed.close < refRange.high && isBearishClose) {
    return {
      ...emptyResult,
      sweepSignal: 'SELL',
      sweepStatus: 'BEARISH_SESSION_SWEEP',
      reason: `${activeSession} เปิดลากกวาด High ของ ${refName} (${refRange.high.toFixed(2)}) แล้วเทขายปิดต่ำกว่ากรอบ → SELL`
    };
  }
  if (recentMinLow <= refRange.low && confirmed.close > refRange.low && isBullishClose) {
    return {
      ...emptyResult,
      sweepSignal: 'BUY',
      sweepStatus: 'BULLISH_SESSION_SWEEP',
      reason: `${activeSession} เปิดทุบกวาด Low ของ ${refName} (${refRange.low.toFixed(2)}) แล้วช้อนซื้อปิดเหนือกรอบ → BUY`
    };
  }
  return emptyResult;
}

/**
 * คำนวณโซนของถูก/ของแพง (Discount <= 35% / Premium >= 65% ของกรอบ 24–30 ชม.)
 * และราคาทุนเฉลี่ยของแต่ละตลาด (Asia, Europe, America) เพื่อประกอบการ Scalp สั้น (2 ธ.ค. ผู้ใช้สั่ง)
 */
function computeSessionCostProfile(candles = [], currentPrice = 0, nowMs = Date.now()) {
  const list = Array.isArray(candles) ? candles : [];
  const valid = list.filter((c) => Number.isFinite(c?.high) && Number.isFinite(c?.low) && Number.isFinite(c?.close) && c.close > 0);
  const price = Number(currentPrice || valid[valid.length - 1]?.close || 0);
  if (valid.length < 10 || price <= 0) {
    return {
      zone: 'EQUILIBRIUM',
      rangePct: 50,
      high24h: price,
      low24h: price,
      equilibrium: price,
      sessions: {},
      summary: 'ข้อมูลประวัติข้ามวันยังไม่พอสำหรับคำนวณโซนของถูก/แพง'
    };
  }
  const window24h = valid.slice(-1440);
  const high24h = Math.max(...window24h.map((c) => c.high));
  const low24h = Math.min(...window24h.map((c) => c.low));
  const equilibrium = Number(((high24h + low24h) / 2).toFixed(5));
  const span = high24h - low24h;
  const rangePct = span > 0 ? Number(Math.max(0, Math.min(100, ((price - low24h) / span) * 100)).toFixed(1)) : 50;
  const zone = rangePct <= 35 ? 'DISCOUNT' : (rangePct >= 65 ? 'PREMIUM' : 'EQUILIBRIUM');

  const ictOffsetMs = 7 * 3600_000;
  const ictNow = new Date(nowMs + ictOffsetMs);
  const todayKey = `${ictNow.getUTCFullYear()}-${ictNow.getUTCMonth()}-${ictNow.getUTCDate()}`;
  const buckets = {
    prevAsia: [],
    prevEurope: [],
    prevAmerica: [],
    todayAsia: [],
    todayEurope: [],
    todayAmerica: []
  };
  for (const c of valid) {
    const rawT = c?.openTime ? Date.parse(c.openTime) : NaN;
    if (!Number.isFinite(rawT)) continue;
    const d = new Date(rawT + ictOffsetMs);
    const dKey = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
    const h = d.getUTCHours();
    const isToday = dKey === todayKey;
    if (h >= 7 && h < 13) (isToday ? buckets.todayAsia : buckets.prevAsia).push(c);
    else if (h >= 13 && h < 19) (isToday ? buckets.todayEurope : buckets.prevEurope).push(c);
    else (isToday ? buckets.todayAmerica : buckets.prevAmerica).push(c);
  }
  const summarize = (arr) => {
    if (!arr.length) return null;
    const avg = arr.reduce((s, c) => s + Number(c.close), 0) / arr.length;
    return {
      bars: arr.length,
      avgPrice: Number(avg.toFixed(5)),
      high: Math.max(...arr.map((c) => c.high)),
      low: Math.min(...arr.map((c) => c.low))
    };
  };
  const sessions = {
    prevAsia: summarize(buckets.prevAsia),
    prevEurope: summarize(buckets.prevEurope),
    prevAmerica: summarize(buckets.prevAmerica),
    todayAsia: summarize(buckets.todayAsia),
    todayEurope: summarize(buckets.todayEurope),
    todayAmerica: summarize(buckets.todayAmerica)
  };
  const zoneTh = zone === 'DISCOUNT' ? 'โซนของถูก (Discount)' : (zone === 'PREMIUM' ? 'โซนของแพง (Premium)' : 'โซนสมดุล (Equilibrium)');
  return {
    zone,
    rangePct,
    high24h,
    low24h,
    equilibrium,
    sessions,
    summary: `${zoneTh} ${rangePct}% ของกรอบ 24 ชม. (${low24h.toFixed(2)}–${high24h.toFixed(2)})`
  };
}

/**
 * ตรวจจับสัญญาณสวนเทรนด์หลัก (EMA20/50 + Macro EMA200)
 * อนุญาตเฉพาะกรณี RSI สุดโต่งจัด (>= 78 หรือ <= 22) เพื่อกัน XAUUSD เข้าไม้สวนเทรนด์ (2 ธ.ค. ผู้ใช้สั่ง)
 */
function isCounterTrendSignal(signal, price, ema20, ema50, rsi14 = 50, atr14 = 0, ema200 = null, candleCount = 0) {
  if (signal !== 'BUY' && signal !== 'SELL') {
    return { blocked: false, trend: 'NEUTRAL', reason: '' };
  }
  if (!Number.isFinite(price) || !Number.isFinite(ema20) || !Number.isFinite(ema50)) {
    return { blocked: false, trend: 'NEUTRAL', reason: '' };
  }
  const minSeparation = Number.isFinite(atr14) && atr14 > 0 ? atr14 * 0.25 : 0;
  const bullTrend = price > ema20 && (ema20 - ema50) > minSeparation;
  const bearTrend = price < ema20 && (ema50 - ema20) > minSeparation;
  const macroBull = candleCount >= 120 && Number.isFinite(ema200) && price > ema200 && ema50 > ema200;
  const macroBear = candleCount >= 120 && Number.isFinite(ema200) && price < ema200 && ema50 < ema200;
  if ((bullTrend || macroBull) && signal === 'SELL' && Number(rsi14) < 78) {
    return {
      blocked: true,
      trend: 'BULL',
      reason: `งด SELL สวนเทรนด์ขาขึ้นหลัก (${macroBull ? 'Macro EMA200' : 'EMA20/50'}, RSI ${rsi14})`
    };
  }
  if ((bearTrend || macroBear) && signal === 'BUY' && Number(rsi14) > 22) {
    return {
      blocked: true,
      trend: 'BEAR',
      reason: `งด BUY สวนเทรนด์ขาลงหลัก (${macroBear ? 'Macro EMA200' : 'EMA20/50'}, RSI ${rsi14})`
    };
  }
  return { blocked: false, trend: (bullTrend || macroBull) ? 'BULL' : ((bearTrend || macroBear) ? 'BEAR' : 'NEUTRAL'), reason: '' };
}

/**
 * วิเคราะห์ข้อมูลแท่งเทียน 5M (M5 Only) + Fractals Parameter + ข่าวสาร (2 ธ.ค. ผู้ใช้สั่ง)
 */
function analyzeMarketSnapshot(marketId, candles = [], headlines = [], livePriceOverride = null, strategyOptions = {}) {
  const spec = TRADING_MARKETS[marketId] || TRADING_MARKETS.XAUUSD;
  const fractalPeriod = Math.max(1, Math.min(5, Math.round(Number(strategyOptions?.fractalPeriod || 2))));
  // กรองแท่งเทียนที่เป็น null/0 ออก ป้องกันกราฟ XAUUSD ยุบลงไปที่ 0 (1 ธ.ค. ผู้ใช้แจ้ง)
  const valid = (Array.isArray(candles) ? candles : []).filter(
    (c) => Number.isFinite(c?.close) && Number.isFinite(c?.high) && Number.isFinite(c?.low)
      && c.close > 0 && c.high > 0 && c.low > 0 && c.high >= c.low
      && (c.open == null || (Number.isFinite(c.open) && c.open > 0))
  );
  if (valid.length < 25) {
    return {
      marketId: spec.id,
      name: spec.name,
      timeframe: M5_ONLY_TIMEFRAME,
      price: livePriceOverride || 0,
      compositeScore: 50,
      trendScore: 50,
      momentumScore: 50,
      newsScore: 50,
      winProbability: 50,
      signal: 'HOLD',
      regime: 'INSUFFICIENT_DATA',
      rsi14: 50,
      atr14: 0,
      stopLoss: 0,
      takeProfit: 0,
      fractal: detectBillWilliamsFractals(valid, fractalPeriod),
      reasons: ['ข้อมูลแท่งเทียน M5 ยังไม่เพียงพอสำหรับคำนวณ Fractals']
    };
  }

  const closes = valid.map((c) => c.close);
  const price = Number(livePriceOverride || closes[closes.length - 1]);
  const ema20Arr = calcEMA(closes, 20);
  const ema50Arr = calcEMA(closes, 50);
  const ema12Arr = calcEMA(closes, 12);
  const ema26Arr = calcEMA(closes, 26);
  const macdSeries = ema12Arr.map((v, i) => v - ema26Arr[i]);
  const macdSignalArr = calcEMA(macdSeries, 9);

  const ema20 = ema20Arr[ema20Arr.length - 1];
  const ema50 = ema50Arr[ema50Arr.length - 1];
  const ema200Arr = calcEMA(closes, Math.min(200, closes.length));
  const ema200 = ema200Arr[ema200Arr.length - 1];
  const macdHist = macdSeries[macdSeries.length - 1] - macdSignalArr[macdSignalArr.length - 1];
  const rsi14 = calcRSI(closes, 14);
  const atr14 = Math.max(calcATR(valid, 14), price * 0.0015);
  const evalNowMs = Number.isFinite(strategyOptions?.nowMs) ? strategyOptions.nowMs : Date.now();
  const sessionInfo = get4HourSessionWindow(valid, evalNowMs);
  const sessionSweep = detectSessionLiquiditySweep(valid, evalNowMs);
  const costProfile = computeSessionCostProfile(valid, price, evalNowMs);
  const zones = detectSupportResistanceZones(sessionInfo.sessionCandles, atr14, spec.decimals);
  const lastCandle = valid[valid.length - 1];
  // Closed-Candle Confirmation: ใช้แท่งเทียน M1 ที่ปิดสมบูรณ์แล้ว (valid[len - 2]) ยืนยันทิศทาง ลดอาการสัญญาณกระพริบ (2 ธ.ค. ผู้ใช้สั่ง)
  const confirmedCandle = valid.length >= 2 ? valid[valid.length - 2] : lastCandle;
  const lastBearish = confirmedCandle ? confirmedCandle.close <= confirmedCandle.open : false;
  const lastBullish = confirmedCandle ? confirmedCandle.close >= confirmedCandle.open : false;

  // 1) Trend Score (35%) + S/R Zone Positioning
  let trendScore = 50;
  const reasons = [];
  if (price > ema20 && ema20 > ema50) {
    trendScore = 72;
    reasons.push('แนวโน้มขาขึ้นแข็งแรง (ราคาวิ่งเหนือค่าเฉลี่ยระยะสั้นและกลาง)');
  } else if (price < ema20 && ema20 < ema50) {
    trendScore = 28;
    reasons.push('แนวโน้มขาลงชัดเจน (ราคาอยู่ต่ำกว่าค่าเฉลี่ยระยะสั้นและกลาง)');
  } else if (price > ema20) {
    trendScore = 58;
    reasons.push('ราคายืนเหนือค่าเฉลี่ยระยะสั้น (มีแรงซื้อพยุงขึ้น)');
  } else {
    trendScore = 42;
    reasons.push('ราคาหลุดต่ำกว่าค่าเฉลี่ยระยะสั้น (มีแรงขายกดลง)');
  }

  // 2) Momentum Score (30%): RSI + MACD Histogram
  let momentumScore = 50;
  if (rsi14 >= 55 && rsi14 <= 70) momentumScore += 18;
  else if (rsi14 > 75) momentumScore += (macdHist > 0 ? 12 : -10);
  else if (rsi14 <= 45 && rsi14 >= 30) momentumScore -= 18;
  // ถ้าราคากำลังเทขายต่อเนื่อง (macdHist < 0) ห้ามบวกคะแนนเด้งกลับตอน RSI < 25 เพราะจะทำให้คะแนนเอียงไป BUY สวนขาลง (6 ธ.ค. 2026 ผู้ใช้สั่ง)
  else if (rsi14 < 25) momentumScore += (macdHist < 0 ? -18 : 10);

  const rsiMood = rsi14 >= 68
    ? 'ซื้อเยอะเริ่มแพง'
    : (rsi14 <= 32 ? 'ขายเยอะเริ่มถูก' : 'กำลังสมดุล');
  if (macdHist > 0) {
    momentumScore += 14;
    reasons.push(`แรงส่งฝั่งขึ้นเป็นบวก · ความร้อนแรง ${rsi14}/100 (${rsiMood})`);
  } else {
    momentumScore -= 14;
    reasons.push(`แรงส่งฝั่งลงกดดัน · ความร้อนแรง ${rsi14}/100 (${rsiMood})`);
  }
  momentumScore = Math.max(10, Math.min(90, momentumScore));

  // 3) News Sentiment Score (15%)
  const newsEval = scoreNewsHeadlines(headlines);
  if (newsEval.headlineCount > 0) {
    reasons.push(`ข่าว (${newsEval.headlineCount}): ${newsEval.sentiment}`);
  }

  // 4) คำนวณสัญญาณเข้า Order ตามแผนที่เลือก (ค่าเริ่มต้นใน scanAndTradeOnce/PlanHunt: M5_CANDLE_PULLBACK) (3 ธ.ค. 2026 ผู้ใช้สั่ง)
  const requestedPlan = Object.values(TRADING_PLANS).includes(strategyOptions?.activePlan)
    ? strategyOptions.activePlan
    : TRADING_PLANS.PLAN_A_FRACTALS;
  const fractalInfo = detectBillWilliamsFractals(valid, fractalPeriod);

  if (requestedPlan === TRADING_PLANS.M5_CANDLE_PULLBACK) {
    const m5Pullback = evaluateM5PullbackCandle({
      candles: valid,
      price,
      ema20,
      ema50,
      atr14,
      rsi14,
      macdHist,
      decimals: spec.decimals,
      brokerCap: strategyOptions?.brokerCap || null
    });
    // บังคับใช้ตัวกรอง Session Sweep และป้องกันการไล่ยอดดอย/ก้นเหวเฉพาะขา Imbalance กับ M5_CANDLE_PULLBACK (3 ธ.ค. 2026)
    let m5Signal = m5Pullback.signal;
    let m5ZoneStatus = m5Pullback.zoneStatus;
    const m5Reasons = [m5Pullback.reason, ...reasons];
    const isImbBuy = m5ZoneStatus === 'M5_BULL_IMBALANCE_BUY';
    const isImbSell = m5ZoneStatus === 'M5_BEAR_IMBALANCE_SELL';
    let pendingConfidence = null;
    let preferredOrderMode = null;
    if (m5Signal === 'BUY' && (sessionSweep.sweepSignal === 'BEARISH_SESSION_SWEEP' || sessionSweep.sweepSignal === 'SELL')) {
      m5Signal = 'HOLD';
      m5ZoneStatus = 'SESSION_SWEEP_BLOCK';
      m5Reasons.unshift(`งด BUY สวน Session Sweep: ${sessionSweep.reason}`);
    } else if (m5Signal === 'SELL' && sessionSweep.sweepSignal === 'BUY') {
      m5Signal = 'HOLD';
      m5ZoneStatus = 'SESSION_SWEEP_BLOCK';
      m5Reasons.unshift(`งด SELL สวน Session Sweep: ${sessionSweep.reason}`);
    } else if (isImbBuy && macdHist < 0) {
      // Anti-Trap (7 ธ.ค. 2026 ผู้ใช้สั่ง): แท่ง Imbalance ขาขึ้นที่สวน MACD (< 0) มักเป็น Sweep หลอก -> สวน SELL ตาม MACD ถ้าราคาไม่ต่ำเกินไป หรือยืนรอ
      const sweepMin = Math.max(0, Number(strategyOptions?.brokerCap?.minStopDist || 0));
      const sweepSl = Math.max(atr14 * 1.1, sweepMin * 1.5, Math.pow(10, -spec.decimals) * 10);
      const sweepTp = Math.max(sweepSl * 1.75, sweepMin * 2.0);
      if (rsi14 >= 48) {
        m5Signal = 'SELL';
        m5ZoneStatus = 'IMBALANCE_SWEEP_FADE_SELL';
        pendingConfidence = 66;
        preferredOrderMode = 'PENDING_LIMIT';
        m5Pullback.stopLoss = Number((price + sweepSl).toFixed(spec.decimals));
        m5Pullback.takeProfit = Number((price - sweepTp).toFixed(spec.decimals));
        m5Reasons.unshift(`Anti-Trap: แท่ง Imbalance ขาขึ้นสวน MACD (${macdHist.toFixed(4)}) → สลับดัก SELL_LIMIT`);
      } else {
        m5Signal = 'HOLD';
        m5ZoneStatus = 'SESSION_SWEEP_BLOCK';
        m5Reasons.unshift(`งด BUY แท่ง Imbalance สวน MACD (${macdHist.toFixed(4)})`);
      }
    } else if (isImbSell && macdHist > 0) {
      // Anti-Trap (7 ธ.ค. 2026 ผู้ใช้สั่ง): แท่ง Imbalance ขาลงที่สวน MACD (> 0) มักเป็น Sweep หลอก (เช่น BTCUSD 0.41 lot) -> สวน BUY ตาม MACD
      const sweepMin = Math.max(0, Number(strategyOptions?.brokerCap?.minStopDist || 0));
      const sweepSl = Math.max(atr14 * 1.1, sweepMin * 1.5, Math.pow(10, -spec.decimals) * 10);
      const sweepTp = Math.max(sweepSl * 1.75, sweepMin * 2.0);
      if (rsi14 <= 52) {
        m5Signal = 'BUY';
        m5ZoneStatus = 'IMBALANCE_SWEEP_FADE_BUY';
        pendingConfidence = 66;
        preferredOrderMode = 'PENDING_LIMIT';
        m5Pullback.stopLoss = Number((price - sweepSl).toFixed(spec.decimals));
        m5Pullback.takeProfit = Number((price + sweepTp).toFixed(spec.decimals));
        m5Reasons.unshift(`Anti-Trap: แท่ง Imbalance ขาลงสวน MACD (+${macdHist.toFixed(4)}) → สลับดัก BUY_LIMIT`);
      } else {
        m5Signal = 'HOLD';
        m5ZoneStatus = 'SESSION_SWEEP_BLOCK';
        m5Reasons.unshift(`งด SELL แท่ง Imbalance สวน MACD (+${macdHist.toFixed(4)})`);
      }
    } else if (isImbBuy && (rsi14 >= 74 || (atr14 > 0 && (price - ema20) > atr14 * 1.8))) {
      m5Signal = 'HOLD';
      m5ZoneStatus = 'PEAK_BUY_BLOCK';
      m5Reasons.unshift(`งด BUY ไล่ยอดดอย Imbalance (RSI ${rsi14}/100 หรือยืดจาก EMA20 > 1.8x ATR)`);
    } else if (isImbSell && (rsi14 <= 26 || (atr14 > 0 && (ema20 - price) > atr14 * 1.8))) {
      m5Signal = 'HOLD';
      m5ZoneStatus = 'VALLEY_SELL_BLOCK';
      m5Reasons.unshift(`งด SELL ไล่ก้นเหว Imbalance (RSI ${rsi14}/100 หรือยืดจาก EMA20 > 1.8x ATR)`);
    } else if (m5Signal === 'SELL' && ema20 > 0 && price > ema20 + Math.max(atr14 * 0.35, 0)) {
      // ไม่มั่นใจเต็มร้อย (ราคายืนเหนือ EMA20): ไม่ต้องงดเทรด แต่ลดความมั่นใจเป็น 62% เพื่อวาง SELL_LIMIT รอแทน (6 ธ.ค. 2026 ผู้ใช้สั่ง)
      m5ZoneStatus = 'EMA20_ALIGNMENT_WAIT';
      pendingConfidence = 62;
      preferredOrderMode = 'PENDING_LIMIT';
      m5Reasons.unshift('ความมั่นใจปานกลาง (ราคายืนเหนือ EMA20) → วาง SELL_LIMIT รอเข้าโซน');
    } else if (m5Signal === 'BUY' && ema20 > 0 && price < ema20 - Math.max(atr14 * 0.35, 0)) {
      m5ZoneStatus = 'EMA20_ALIGNMENT_WAIT';
      pendingConfidence = 62;
      preferredOrderMode = 'PENDING_LIMIT';
      m5Reasons.unshift('ความมั่นใจปานกลาง (ราคาอยู่ใต้ EMA20) → วาง BUY_LIMIT รอเข้าโซน');
    } else if (m5Signal === 'HOLD' && m5Pullback.zoneStatus === 'M5_PULLBACK_WAIT' && (m5Pullback.trend === 'UPTREND' || m5Pullback.trend === 'DOWNTREND')) {
      // มีทิศทางเทรนด์ชัดแต่ยังไม่จบแท่ง Pullback -> วาง Pending LIMIT (ความมั่นใจ 60%) พร้อมคำนวณ SL/TP จาก ATR ไม่ปล่อยเป็น 0 (6 ธ.ค. 2026 ผู้ใช้สั่ง)
      m5Signal = m5Pullback.trend === 'UPTREND' ? 'BUY' : 'SELL';
      pendingConfidence = 60;
      preferredOrderMode = 'PENDING_LIMIT';
      const waitBrokerMin = Math.max(0, Number(strategyOptions?.brokerCap?.minStopDist || 0));
      const waitSlDist = Math.max(atr14 * 1.0, waitBrokerMin * 1.5, Math.pow(10, -spec.decimals) * 10);
      const waitTpDist = Math.max(waitSlDist * 1.85, waitBrokerMin * 2.0);
      m5Pullback.stopLoss = Number((m5Signal === 'BUY' ? (price - waitSlDist) : (price + waitSlDist)).toFixed(spec.decimals));
      m5Pullback.takeProfit = Number((m5Signal === 'BUY' ? (price + waitTpDist) : (price - waitTpDist)).toFixed(spec.decimals));
      m5Reasons.unshift(`แนวโน้ม ${m5Pullback.trend} (รอจังหวะย่อ) → วาง ${m5Signal}_LIMIT รอรับ`);
    }
    const baseScore = Math.round(trendScore * 0.45 + momentumScore * 0.35 + newsEval.newsScore * 0.20);
    const compositeScore = m5Signal === 'BUY'
      ? Math.max(68, baseScore)
      : (m5Signal === 'SELL' ? Math.min(32, baseScore) : baseScore);
    const winProbability = m5Signal === 'HOLD' ? 50 : (pendingConfidence ?? 75);
    const regime = m5Pullback.trend === 'UPTREND' ? 'TRENDING_BULL' : (m5Pullback.trend === 'DOWNTREND' ? 'TRENDING_BEAR' : 'RANGING');
    const sessionContext = detectMarketSessionContext(valid, rsi14, m5ZoneStatus, newsEval.sentiment);
    return {
      marketId: spec.id,
      name: spec.name,
      timeframe: M5_ONLY_TIMEFRAME,
      price: Number(price.toFixed(spec.decimals)),
      compositeScore,
      trendScore,
      momentumScore,
      newsScore: newsEval.newsScore,
      winProbability,
      preferredOrderMode,
      signal: m5Signal,
      activePlan: TRADING_PLANS.M5_CANDLE_PULLBACK,
      regime,
      zoneStatus: m5ZoneStatus,
      rsi14,
      atr14: Number(atr14.toFixed(spec.decimals)),
      ema20: Number(ema20.toFixed(spec.decimals)),
      ema50: Number(ema50.toFixed(spec.decimals)),
      ema200: Number(ema200.toFixed(spec.decimals)),
      macdHist: Number(macdHist.toFixed(4)),
      stopLoss: m5Pullback.stopLoss,
      takeProfit: m5Pullback.takeProfit,
      brokerCap: strategyOptions?.brokerCap || null,
      isVolatilitySpike: false,
      fractal: fractalInfo,
      supportZone: zones.supportZone,
      resistanceZone: zones.resistanceZone,
      supportResistance: zones,
      recentCandles: valid.slice(-48),
      sessionWindow: sessionInfo.label,
      sessionSweep,
      costProfile,
      sessionContext,
      headlineSentiment: newsEval.sentiment,
      headlineCount: newsEval.headlineCount,
      reasons: m5Reasons
    };
  }

  let zoneStatus = 'FRACTAL_WAIT';
  let signal = 'HOLD';
  let zoneBonus = 0;

  if (requestedPlan === TRADING_PLANS.STAND_BY) {
    zoneStatus = 'STAND_BY';
    signal = 'HOLD';
    reasons.push('AI/Sim วันนี้ยังไม่มั่นใจ → STAND_BY งดเทรดชั่วคราว');
  } else if (requestedPlan === TRADING_PLANS.SCALP_SESSION_SWEEP) {
    zoneStatus = sessionSweep.sweepStatus || 'SESSION_SWEEP_WAIT';
    if (sessionSweep.sweepSignal === 'SELL') {
      signal = 'SELL';
      zoneBonus = -25;
      reasons.push(sessionSweep.reason);
    } else if (sessionSweep.sweepSignal === 'BUY') {
      signal = 'BUY';
      zoneBonus = 25;
      reasons.push(sessionSweep.reason);
    } else {
      reasons.push(`Session Sweep (${sessionSweep.activeSession} vs ${sessionSweep.refSession || '-'}): รอกวาดกรอบ High/Low`);
    }
  } else if (requestedPlan === TRADING_PLANS.SCALP_SUPERTREND_ADX) {
    zoneStatus = 'SUPERTREND_WAIT';
    const st = calcSuperTrend(valid, 7, 2.0);
    const adx = calcADX(valid, 10);
    if (adx >= 18 && st.trend === 'UP' && price > ema20 && lastBullish && rsi14 <= 72) {
      signal = 'BUY';
      zoneStatus = 'SUPERTREND_ADX_BUY';
      zoneBonus = 24;
      reasons.push(`เทรนด์ขาขึ้นชัดและมีแรงส่ง (ความแรง ${adx}) → เปิด BUY`);
    } else if (adx >= 18 && st.trend === 'DOWN' && price < ema20 && lastBearish && rsi14 >= 28) {
      signal = 'SELL';
      zoneStatus = 'SUPERTREND_ADX_SELL';
      zoneBonus = -24;
      reasons.push(`เทรนด์ขาลงชัดและมีแรงส่ง (ความแรง ${adx}) → เปิด SELL`);
    } else {
      reasons.push(`กำลังดูทิศทางเทรนด์ (ความแรง ${adx}) → รอจังหวะชัดกว่านี้`);
    }
  } else if (requestedPlan === TRADING_PLANS.SCALP_BB_SQUEEZE_BOUNCE) {
    zoneStatus = 'BB_SCALP_WAIT';
    const bb = calcBollingerBands(closes, 14, 2.0);
    if (price <= bb.lower && rsi14 <= 46 && lastBullish) {
      signal = 'BUY';
      zoneStatus = 'BB_BOUNCE_BUY';
      zoneBonus = 21;
      reasons.push(`ราคาลงแตะกรอบล่างแล้วเริ่มเด้งกลับ @ ${bb.lower.toFixed(spec.decimals)} → เปิด BUY`);
    } else if (price >= bb.upper && rsi14 >= 54 && lastBearish) {
      signal = 'SELL';
      zoneStatus = 'BB_BOUNCE_SELL';
      zoneBonus = -21;
      reasons.push(`ราคาขึ้นแตะกรอบบนแล้วเริ่มย่อลง @ ${bb.upper.toFixed(spec.decimals)} → เปิด SELL`);
    } else {
      reasons.push(`ราคายังวิ่งอยู่กลางกรอบ → รอแตะขอบบน/ล่างก่อนค่อยเข้า`);
    }
  } else if (requestedPlan === TRADING_PLANS.SCALP_EMA_MICRO_CROSS) {
    zoneStatus = 'EMA_MICRO_WAIT';
    const ema5Arr = calcEMA(closes, 5);
    const ema13Arr = calcEMA(closes, 13);
    const e5 = ema5Arr[ema5Arr.length - 1];
    const e13 = ema13Arr[ema13Arr.length - 1];
    const prevE5 = ema5Arr[ema5Arr.length - 2] ?? e5;
    const prevE13 = ema13Arr[ema13Arr.length - 2] ?? e13;
    if (e5 > e13 && (prevE5 <= prevE13 || (price > e5 && lastBullish && rsi14 <= 68))) {
      signal = 'BUY';
      zoneStatus = 'EMA_MICRO_BUY';
      zoneBonus = 22;
      reasons.push(`แรงซื้อระยะสั้นพลิกกลับมาชนะ → เปิด BUY`);
    } else if (e5 < e13 && (prevE5 >= prevE13 || (price < e5 && lastBearish && rsi14 >= 32))) {
      signal = 'SELL';
      zoneStatus = 'EMA_MICRO_SELL';
      zoneBonus = -22;
      reasons.push(`แรงขายระยะสั้นพลิกกลับมากดดัน → เปิด SELL`);
    } else {
      reasons.push('แรงซื้อขายระยะสั้นยังไม่ชัดเจน → รอจังหวะกลับตัว');
    }
  } else if (requestedPlan === TRADING_PLANS.SCALP_RSI_MEAN_REVERSION) {
    zoneStatus = 'RSI_SCALP_WAIT';
    const rsi7 = calcRSI(closes, 7);
    const strongDowntrendBear = price < ema20 && ema20 < ema50 && macdHist < 0;
    const strongUptrendBull = price > ema20 && ema20 > ema50 && macdHist > 0;
    if (rsi7 <= 34 && lastBullish && !strongDowntrendBear) {
      signal = 'BUY';
      zoneStatus = 'RSI_SCALP_BUY';
      zoneBonus = 22;
      reasons.push(`Dynamic Scalp (RSI7=${rsi7} Oversold เด้งขึ้น) → เปิด BUY`);
    } else if (rsi7 >= 66 && lastBearish && !strongUptrendBull) {
      signal = 'SELL';
      zoneStatus = 'RSI_SCALP_SELL';
      zoneBonus = -22;
      reasons.push(`Dynamic Scalp (RSI7=${rsi7} Overbought ย่อลง) → เปิด SELL`);
    } else {
      reasons.push(`Dynamic Scalp (RSI7=${rsi7}): รอโซนกลับตัวระยะสั้น`);
    }
  } else if (requestedPlan === TRADING_PLANS.SCALP_BREAKOUT_MOMENTUM) {
    zoneStatus = 'BREAKOUT_WAIT';
    const lookback = valid.slice(-9, -1);
    const prevHigh = lookback.length ? Math.max(...lookback.map((c) => c.high)) : price;
    const prevLow = lookback.length ? Math.min(...lookback.map((c) => c.low)) : price;
    if (price > prevHigh && macdHist > 0 && lastBullish) {
      signal = 'BUY';
      zoneStatus = 'BREAKOUT_BUY';
      zoneBonus = 24;
      reasons.push(`Dynamic Scalp (Breakout High 8 แท่ง @ ${prevHigh.toFixed(spec.decimals)}) → เปิด BUY`);
    } else if (price < prevLow && macdHist < 0 && lastBearish) {
      signal = 'SELL';
      zoneStatus = 'BREAKOUT_SELL';
      zoneBonus = -24;
      reasons.push(`Dynamic Scalp (Breakdown Low 8 แท่ง @ ${prevLow.toFixed(spec.decimals)}) → เปิด SELL`);
    } else {
      reasons.push('Dynamic Scalp (Breakout): รอทะลุกรอบ 8 แท่ง M5');
    }
  } else if (requestedPlan === TRADING_PLANS.PLAN_B_TREND_PULLBACK) {
    zoneStatus = 'PLAN_B_WAIT';
    if (price > ema20 && ema20 > ema50 && rsi14 <= 58 && lastBullish) {
      signal = 'BUY';
      zoneStatus = 'PLAN_B_TREND_BUY';
      zoneBonus = 22;
      reasons.push(`แผนสำรอง B (Trend Pullback M5): ขาขึ้นย่อตัว RSI(${rsi14}) → เปิด BUY`);
    } else if (price < ema20 && ema20 < ema50 && rsi14 >= 42 && lastBearish) {
      signal = 'SELL';
      zoneStatus = 'PLAN_B_TREND_SELL';
      zoneBonus = -22;
      reasons.push(`แผนสำรอง B (Trend Pullback M5): ขาลงเด้งตัว RSI(${rsi14}) → เปิด SELL`);
    } else {
      reasons.push('แผนสำรอง B (Trend Pullback M5): รอจังหวะย่อ/เด้งตามเทรนด์');
    }
  } else if (requestedPlan === TRADING_PLANS.PLAN_C_RANGE_REVERSAL) {
    zoneStatus = 'PLAN_C_WAIT';
    if (price <= zones.supportZone.high && rsi14 <= 48 && lastBullish) {
      signal = 'BUY';
      zoneStatus = 'PLAN_C_RANGE_BUY';
      zoneBonus = 20;
      reasons.push(`แผนสำรอง C (Range Bounce M5): แนวรับ (${zones.supportLevel}) RSI(${rsi14}) → เปิด BUY`);
    } else if (price >= zones.resistanceZone.low && rsi14 >= 52 && lastBearish) {
      signal = 'SELL';
      zoneStatus = 'PLAN_C_RANGE_SELL';
      zoneBonus = -20;
      reasons.push(`แผนสำรอง C (Range Bounce M5): แนวต้าน (${zones.resistanceLevel}) RSI(${rsi14}) → เปิด SELL`);
    } else {
      reasons.push('แผนสำรอง C (Range Bounce M5): รอราคาแตะกรอบแนวรับ/แนวต้าน');
    }
  } else if (fractalInfo.activeSignal === 'SELL' && fractalInfo.upFractal) {
    signal = 'SELL';
    zoneStatus = 'FRACTAL_UP_SELL';
    zoneBonus = -24;
    reasons.push(`M5 Fractal ลูกศรขึ้น ↑ (${Number(fractalInfo.upFractal.price).toFixed(spec.decimals)}) → เปิด SELL (Period ${fractalInfo.period})`);
  } else if (fractalInfo.activeSignal === 'BUY' && fractalInfo.downFractal) {
    signal = 'BUY';
    zoneStatus = 'FRACTAL_DOWN_BUY';
    zoneBonus = 24;
    reasons.push(`M5 Fractal ลูกศรลง ↓ (${Number(fractalInfo.downFractal.price).toFixed(spec.decimals)}) → เปิด BUY (Period ${fractalInfo.period})`);
  } else {
    reasons.push(`M5 Fractals (Period ${fractalInfo.period}) ยังไม่มีลูกศรใหม่ → รอสัญญาณ`);
  }

  // Precision Momentum Filter: งดเข้าไม้สวนแท่งเทียนโมเมนตัมรุนแรง (> 1.3x ATR) เพื่อลดการโดนลาก (2 ธ.ค. ผู้ใช้สั่ง)
  if (lastCandle && atr14 > 0) {
    const bodyMove = lastCandle.close - lastCandle.open;
    if (signal === 'SELL' && bodyMove > atr14 * 1.3) {
      signal = 'HOLD';
      zoneStatus = 'MOMENTUM_BLOCK';
      reasons.push('งด SELL: แท่งล่าสุดพุ่งขึ้นแรงเกิน 1.3x ATR');
    } else if (signal === 'BUY' && -bodyMove > atr14 * 1.3) {
      signal = 'HOLD';
      zoneStatus = 'MOMENTUM_BLOCK';
      reasons.push('งด BUY: แท่งล่าสุดทุบลงแรงเกิน 1.3x ATR');
    }
  }

  // Trend-Alignment Guard: กันเข้าไม้สวนเทรนด์หลัก (ยกเว้นกรณี Session Sweep กวาด Stop ข้ามเซสชันจริง) (2 ธ.ค. ผู้ใช้สั่ง)
  const isGenuineSessionSweep = requestedPlan === TRADING_PLANS.SCALP_SESSION_SWEEP && (sessionSweep.sweepSignal === 'BUY' || sessionSweep.sweepSignal === 'SELL');
  if ((signal === 'BUY' || signal === 'SELL') && !strategyOptions?.allowCounterTrend && !strategyOptions?.invertSignal && !isGenuineSessionSweep) {
    const trendGuard = isCounterTrendSignal(signal, price, ema20, ema50, rsi14, atr14, ema200, valid.length);
    if (trendGuard.blocked) {
      signal = 'HOLD';
      zoneStatus = 'TREND_GUARD_BLOCK';
      zoneBonus = 0;
      reasons.push(trendGuard.reason);
    }
  }
  // ห้ามเปิดไม้ไล่ราคาสวนกับ Session Sweep (เช่น ยุโรปเทขายหลัง Sweep High เอเชีย -> ห้ามเปิด BUY ไล่ยอด)
  if (signal === 'BUY' && sessionSweep.sweepSignal === 'BEARISH_SESSION_SWEEP' || (signal === 'BUY' && sessionSweep.sweepSignal === 'SELL' && requestedPlan !== TRADING_PLANS.SCALP_SESSION_SWEEP)) {
    signal = 'HOLD';
    zoneStatus = 'SESSION_SWEEP_BLOCK';
    reasons.push(`งด BUY ไล่ยอด: ${sessionSweep.reason}`);
  } else if (signal === 'SELL' && sessionSweep.sweepSignal === 'BUY' && requestedPlan !== TRADING_PLANS.SCALP_SESSION_SWEEP) {
    signal = 'HOLD';
    zoneStatus = 'SESSION_SWEEP_BLOCK';
    reasons.push(`งด SELL ไล่ก้น: ${sessionSweep.reason}`);
  }

  // Adaptive 4H Signal Inversion: ห้ามกลับทิศสวนเทรนด์แข็งแรง (เช่น ขาขึ้นแข็งแรง Price > EMA20 > EMA50 และ MACD+) (3 ธ.ค. 2026 ผู้ใช้สั่ง)
  const strongBullTrend = price > ema20 && ema20 > ema50 && macdHist > 0;
  const strongBearTrend = price < ema20 && ema20 < ema50 && macdHist < 0;
  const blockInvertByStrongTrend = Boolean(strategyOptions?.blockInvertOnStrongTrend) && ((signal === 'BUY' && strongBullTrend) || (signal === 'SELL' && strongBearTrend));
  if (strategyOptions?.invertSignal && !blockInvertByStrongTrend && (signal === 'BUY' || signal === 'SELL')) {
    const origSignal = signal;
    signal = origSignal === 'BUY' ? 'SELL' : 'BUY';
    zoneStatus = `${zoneStatus}_INVERTED`;
    zoneBonus = -zoneBonus;
    reasons.unshift(`4H Adaptive Invert (${sessionInfo.label}): กลับทิศ ${origSignal} → ${signal}`);
  }

  // Anti-Peak / Anti-Valley Guard: ในเทรนด์ขึ้นยาว/ลงยาว (strongBullTrend/strongBearTrend) ขยายเพดานเป็น RSI 78/22 และ 2.5x ATR เพื่อออกตามเทรนด์ได้จริง (6 ธ.ค. 2026 ผู้ใช้สั่ง)
  if (signal === 'BUY') {
    const overboughtPeak = rsi14 >= (strongBullTrend ? 78 : 68);
    const extendedAboveEma = atr14 > 0 && (price - ema20) > (strongBullTrend ? atr14 * 2.5 : atr14 * 1.35);
    if (overboughtPeak || extendedAboveEma) {
      signal = 'HOLD';
      zoneStatus = 'PEAK_BUY_BLOCK';
      zoneBonus = 0;
      reasons.push(`งด BUY ไล่ราคาเพราะขึ้นมาแพงเกินช่วงปกติแล้ว (ความร้อนแรง ${rsi14}/100)`);
    }
  } else if (signal === 'SELL') {
    const oversoldValley = rsi14 <= (strongBearTrend ? 22 : 32);
    const extendedBelowEma = atr14 > 0 && (ema20 - price) > (strongBearTrend ? atr14 * 2.5 : atr14 * 1.35);
    if (oversoldValley || extendedBelowEma) {
      signal = 'HOLD';
      zoneStatus = 'VALLEY_SELL_BLOCK';
      zoneBonus = 0;
      reasons.push(`งด SELL ไล่ก้นเพราะราคาลงมาลึกเกินช่วงปกติแล้ว (ความร้อนแรง ${rsi14}/100)`);
    }
  }

  const bb14 = calcBollingerBands(closes, 14, 2.0);
  const rsi7Val = calcRSI(closes, 7);
  const ema5Arr = calcEMA(closes, 5);
  const ema5Val = ema5Arr[ema5Arr.length - 1] ?? price;
  const moveExhaustion = detectMoveExhaustion({
    candles: valid,
    bb: bb14,
    rsi14,
    rsi7: rsi7Val,
    ema5: ema5Val,
    zones,
    fractalInfo
  });
  if (requestedPlan !== TRADING_PLANS.STAND_BY) {
    const strongDowntrendBear = price < ema20 && ema20 < ema50 && macdHist < 0;
    const strongUptrendBull = price > ema20 && ema20 > ema50 && macdHist > 0;
    if (moveExhaustion.exhaustion === 'BUY_EXHAUSTED' && !strongUptrendBull) {
      signal = 'SELL';
      zoneStatus = 'EXHAUSTION_SELL_ENTRY';
      zoneBonus = -8;
      reasons.unshift(moveExhaustion.reason);
    } else if (moveExhaustion.exhaustion === 'SELL_EXHAUSTED' && !strongDowntrendBear) {
      signal = 'BUY';
      zoneStatus = 'EXHAUSTION_BUY_ENTRY';
      zoneBonus = 8;
      reasons.unshift(moveExhaustion.reason);
    }
  }

  const patternSummary = detectChartPatterns(valid, atr14);
  if (patternSummary.patternName !== 'NONE' || patternSummary.structure !== 'NEUTRAL') {
    reasons.push(patternSummary.labelTh);
  }
  if (costProfile.zone === 'PREMIUM' && signal === 'SELL') {
    zoneBonus -= 6;
    reasons.push(`${costProfile.summary} → หนุน Scalp SELL`);
  } else if (costProfile.zone === 'DISCOUNT' && signal === 'BUY') {
    zoneBonus += 6;
    reasons.push(`${costProfile.summary} → หนุน Scalp BUY`);
  }

  const baseScore = Math.round(trendScore * 0.40 + momentumScore * 0.35 + newsEval.newsScore * 0.25);
  const compositeScore = Math.max(10, Math.min(90, baseScore + zoneBonus + patternSummary.scoreDelta));

  // Weight-Based Direction (3 ธ.ค. / 6 ธ.ค. 2026 ผู้ใช้สั่ง): หากแผนหลักยังรอ แต่ Score ชัดเจน ให้เปิดตามน้ำหนักคะแนน; ถ้าตลาดกำลังเลือกทางแคบ (EMA20~EMA50) บังคับ Score >= 62 / <= 38
  const hardBlockedStatuses = new Set(['STAND_BY', 'PEAK_BUY_BLOCK', 'VALLEY_SELL_BLOCK', 'MOMENTUM_BLOCK', 'SESSION_SWEEP_BLOCK', 'TREND_GUARD_BLOCK']);
  const isTightChop = atr14 > 0 && Math.abs(ema20 - ema50) < atr14 * 0.22;
  const biasThreshold = strategyOptions?.useWeightBias ? 3 : (isTightChop ? 12 : 8);
  let weightBiasPreferredMode = null;
  if (requestedPlan !== TRADING_PLANS.STAND_BY && signal === 'HOLD' && !hardBlockedStatuses.has(zoneStatus)) {
    if (compositeScore >= 50 + biasThreshold) {
      signal = 'BUY';
      zoneStatus = 'WEIGHT_BIAS_BUY';
      weightBiasPreferredMode = compositeScore >= 75 ? 'MARKET' : 'PENDING_LIMIT';
      reasons.unshift(`น้ำหนักผลวิเคราะห์เอียงขึ้น (${compositeScore}/100) → เปิด BUY`);
    } else if (compositeScore <= 50 - biasThreshold) {
      signal = 'SELL';
      zoneStatus = 'WEIGHT_BIAS_SELL';
      weightBiasPreferredMode = compositeScore <= 25 ? 'MARKET' : 'PENDING_LIMIT';
      reasons.unshift(`น้ำหนักผลวิเคราะห์เอียงลง (${compositeScore}/100) → เปิด SELL`);
    }
  }

  let exhaustionCapProb = null;
  if (signal === 'BUY' && rsi14 >= 68) {
    if (macdHist <= 0) {
      signal = 'SELL';
      zoneStatus = 'EXTREME_EXHAUSTION_FADE_SELL';
      weightBiasPreferredMode = 'PENDING_LIMIT';
      exhaustionCapProb = 66;
      reasons.unshift(`Anti-Trap: RSI สูงสุดทาง (${rsi14}) + MACD แผ่ว (${macdHist.toFixed(4)}) → สลับดัก SELL สวนกลับ`);
    } else {
      exhaustionCapProb = 64;
      reasons.unshift(`ลดความมั่นใจ BUY (RSI ตึงตัว ${rsi14}) เพื่อป้องกันอัด Lot ใหญ่บนยอด`);
    }
  } else if (signal === 'SELL' && rsi14 <= 32) {
    if (macdHist >= 0) {
      signal = 'BUY';
      zoneStatus = 'EXTREME_EXHAUSTION_FADE_BUY';
      weightBiasPreferredMode = 'PENDING_LIMIT';
      exhaustionCapProb = 66;
      reasons.unshift(`Anti-Trap: RSI ต่ำสุดทาง (${rsi14}) + MACD ฟื้นตัว (+${macdHist.toFixed(4)}) → สลับดัก BUY สวนกลับ`);
    } else {
      exhaustionCapProb = 64;
      reasons.unshift(`ลดความมั่นใจ SELL (RSI ตึงตัว ${rsi14}) เพื่อป้องกันอัด Lot ใหญ่ก้นเหว`);
    }
  }

  const distanceFromNeutral = Math.abs(compositeScore - 50);
  const rawWinProb = Number(Math.min(88, signal === 'HOLD' ? 50 : 60 + distanceFromNeutral * 0.70).toFixed(1));
  const winProbability = exhaustionCapProb !== null ? Math.min(rawWinProb, exhaustionCapProb) : rawWinProb;

  const regime = trendScore >= 68 ? 'TRENDING_BULL' : trendScore <= 32 ? 'TRENDING_BEAR' : 'RANGING';
  const sessionContext = detectMarketSessionContext(valid, rsi14, zoneStatus, newsEval.sentiment);
  // คำนวณ Initial SL/TP สเกล M1 Scalping (1 นาที) + เผื่อ Broker Cap และ ATR จริงของ XAUUSD (2 ธ.ค. ผู้ใช้สั่ง)
  const brokerCap = strategyOptions?.brokerCap || null;
  const brokerMinDist = Math.max(0, Number(brokerCap?.minStopDist || 0));
  const isGold = spec.id === 'XAUUSD';
  const isJpy = spec.id === 'USDJPY';
  const isBtc = CRYPTO_MARKETS.includes(spec.id);
  // ระยะขั้นต่ำ/สูงสุดของคริปโทย่อตามระดับราคา (19 ธ.ค. 2026)
  const [cryptoMin, cryptoMax] = { BTCUSD: [25, 60], ETHUSD: [0.75, 1.8], SOLUSD: [0.0325, 0.078] }[spec.id] || [0, 0];
  const btcAdaptiveMin = Math.max(cryptoMin, Number((atr14 * 0.65).toFixed(spec.decimals)));
  const btcAdaptiveMax = Math.max(cryptoMax, Number((atr14 * 1.25).toFixed(spec.decimals)));
  const goldAdaptiveMax = Math.max(2.5, Number((atr14 * 0.65).toFixed(spec.decimals)));
  const goldAdaptiveMin = Math.min(goldAdaptiveMax, Math.max(1.2, Number((atr14 * 0.50).toFixed(spec.decimals))));
  const minStop = Math.max(isGold ? goldAdaptiveMin : (isJpy ? 0.05 : (isBtc ? btcAdaptiveMin : 0.0005)), brokerMinDist);
  const maxStop = Math.max(isGold ? goldAdaptiveMax : (isJpy ? 0.15 : (isBtc ? btcAdaptiveMax : 0.0015)), brokerMinDist * 1.5);
  let fractalBasedDist = atr14 * (isGold ? 0.55 : 0.45);
  if (signal === 'SELL' && fractalInfo.upFractal) {
    fractalBasedDist = Math.max(fractalBasedDist, (fractalInfo.upFractal.price - price) + atr14 * 0.15);
  } else if (signal === 'BUY' && fractalInfo.downFractal) {
    fractalBasedDist = Math.max(fractalBasedDist, (price - fractalInfo.downFractal.price) + atr14 * 0.15);
  }
  const stopDist = Math.min(maxStop, Math.max(minStop, Number(fractalBasedDist.toFixed(spec.decimals))));
  // ตรวจจับแท่ง M1 ทองคำที่สวิงแรงเกินระยะ SL สั้น (กันโดนไส้เทียนกวาด SL โดยไม่ขยาย SL เพิ่ม) (2 ธ.ค. ผู้ใช้สั่ง)
  const lastBar = valid[valid.length - 1];
  const latestBarRange = Number(((lastBar?.high || 0) - (lastBar?.low || 0)).toFixed(spec.decimals));
  const isVolatilitySpike = isGold && atr14 > 0 && latestBarRange > Math.max(atr14 * 1.5, stopDist * 2.0);
  // ปรับ TP เป้าหมายให้เก็บกำไรรอบสั้นถี่ๆ ได้จริง (1.85x SL) ร่วมกับ Trailing Stop (3 ธ.ค. 2026 ผู้ใช้สั่ง)
  const tpDist = Number(Math.max(stopDist * 1.85, brokerMinDist * 2.0).toFixed(spec.decimals));
  const stopLoss = Number((signal === 'SELL' ? price + stopDist : price - stopDist).toFixed(spec.decimals));
  const takeProfit = Number((signal === 'SELL' ? price - tpDist : price + tpDist).toFixed(spec.decimals));

  return {
    marketId: spec.id,
    name: spec.name,
    timeframe: M5_ONLY_TIMEFRAME,
    price: Number(price.toFixed(spec.decimals)),
    compositeScore,
    trendScore,
    momentumScore,
    newsScore: newsEval.newsScore,
    newsSentiment: newsEval.sentiment,
    winProbability,
    preferredOrderMode: weightBiasPreferredMode || undefined,
    signal,
    activePlan: requestedPlan,
    regime,
    zoneStatus,
    fractal: fractalInfo,
    brokerCap,
    supportZone: zones.supportZone,
    resistanceZone: zones.resistanceZone,
    supportLevel: zones.supportLevel,
    resistanceLevel: zones.resistanceLevel,
    rsi14,
    atr14: Number(atr14.toFixed(spec.decimals)),
    latestBarRange,
    isVolatilitySpike,
    stopLoss,
    takeProfit,
    recentCandles: valid.slice(-36),
    headlines: headlines.slice(0, 5),
    patternSummary,
    sessionContext,
    sessionSweep,
    costProfile,
    reasons,
    updatedAt: new Date().toISOString()
  };
}

/**
 * จำลองกราฟ M5 ย้อนหลังของ "วันนี้ (ตั้งแต่เปิดตลาดของวันนี้ถึงปัจจุบัน)" เทียบทั้ง 3 แผน (A: Fractals, B: Trend, C: Range)
 * เพื่อให้ AI หรือระบบเลือกแผนที่เข้ากับสภาพตลาดวันนี้ หรือสั่ง STAND_BY หากไม่มั่นใจ (2 ธ.ค. ผู้ใช้สั่ง)
 */
function simulateTodayMarketReadiness(marketId, candles = [], options = {}) {
  const spec = TRADING_MARKETS[marketId] || TRADING_MARKETS.XAUUSD;
  const fractalPeriod = Math.max(1, Math.min(5, Math.round(Number(options?.fractalPeriod || 2))));
  const brokerCap = options?.brokerCap || null;
  const valid = (Array.isArray(candles) ? candles : []).filter(
    (c) => Number.isFinite(c?.close) && Number.isFinite(c?.high) && Number.isFinite(c?.low) && c.close > 0 && c.high >= c.low
  );
  if (valid.length < 30) {
    return {
      todayBars: valid.length,
      plans: {},
      recommendedPlan: TRADING_PLANS.PLAN_A_FRACTALS,
      confident: false,
      reason: 'ข้อมูล M5 วันนี้ยังไม่พอจำลอง'
    };
  }

  // หาจุดเริ่มต้นของ "วันนี้" จาก openTime ของแท่งล่าสุด (หรือใช้ 96 แท่งล่าสุด ~8 ชม. หากไม่มี openTime)
  const lastBar = valid[valid.length - 1];
  const lastDayPrefix = typeof lastBar?.openTime === 'string' && lastBar.openTime.length >= 10
    ? lastBar.openTime.slice(0, 10)
    : '';
  let todayStartIdx = lastDayPrefix
    ? valid.findIndex((c) => typeof c.openTime === 'string' && c.openTime.startsWith(lastDayPrefix))
    : -1;
  if (todayStartIdx < 0) {
    todayStartIdx = Math.max(25, valid.length - 96);
  }
  // ใช้เฉพาะแท่งเทียนในช่วงเวลา 4 ชั่วโมงปัจจุบัน (03/07/11/15/19/23 ICT) เพื่อจัดอันดับ Scoreboard ให้ตรงสถานการณ์ (2 ธ.ค. ผู้ใช้สั่ง)
  const sessionInfo = get4HourSessionWindow(valid);
  const simCandles = sessionInfo.sessionCandles.length >= 30 ? sessionInfo.sessionCandles : valid;
  const simStartIdx = Math.max(25, simCandles.length - Math.min(simCandles.length - 1, 240));
  const learnedModifiers = options?.learnedModifiers && typeof options.learnedModifiers === 'object' ? options.learnedModifiers : {};
  // คัดเหลือเฉพาะ 5 แผนที่ทำกำไรสุทธิเป็นบวกจริงใน D1 (v2.168.0, 10 ธ.ค. 2026 ผู้ใช้สั่ง)
  const planIds = [...PROFITABLE_CORE_PLANS];

  const runSimPass = (planId, invertSignal = false) => {
    let openPos = null;
    let lastKey = '';
    let wins = 0;
    let losses = 0;
    let netPnl = 0;
    let consecutiveLosses = 0;

    for (let idx = simStartIdx; idx < simCandles.length; idx += 1) {
      const windowCandles = simCandles.slice(Math.max(0, idx - 60), idx + 1);
      const bar = simCandles[idx];
      const curPrice = Number(bar.close);
      const atr14 = Math.max(calcATR(windowCandles, 14), curPrice * 0.0015);

      if (openPos) {
        const hitSL = openPos.side === 'BUY' ? bar.low <= openPos.stopLoss : bar.high >= openPos.stopLoss;
        const hitTP = openPos.side === 'BUY' ? bar.high >= openPos.takeProfit : bar.low <= openPos.takeProfit;
        if (hitSL || hitTP) {
          const exitPrice = hitSL ? openPos.stopLoss : openPos.takeProfit;
          const diff = openPos.side === 'BUY' ? (exitPrice - openPos.entryPrice) : (openPos.entryPrice - exitPrice);
          const pnl = Number((diff * 10).toFixed(2));
          netPnl = Number((netPnl + pnl).toFixed(2));
          if (pnl >= 0) {
            wins += 1;
            consecutiveLosses = 0;
          } else {
            losses += 1;
            consecutiveLosses += 1;
          }
          openPos = null;
          continue;
        }
        const trail = computeTrailingSlTarget({ pos: openPos, currentPrice: curPrice, decimals: spec.decimals, atr14, brokerCap });
        if (trail.shouldMove) openPos.stopLoss = trail.newSl;
        continue;
      }

      const snap = analyzeMarketSnapshot(marketId, windowCandles, [], curPrice, {
        fractalPeriod,
        brokerCap,
        activePlan: planId,
        invertSignal
      });
      const key = planId === TRADING_PLANS.PLAN_A_FRACTALS ? (snap.fractal?.signalKey || `${idx}`) : `${snap.signal}_${idx}`;
      if ((snap.signal === 'BUY' || snap.signal === 'SELL') && key !== lastKey) {
        lastKey = key;
        openPos = {
          side: snap.signal,
          entryPrice: snap.price,
          initialStopLoss: snap.stopLoss,
          stopLoss: snap.stopLoss,
          takeProfit: snap.takeProfit
        };
      }
    }
    const trades = wins + losses;
    const winRate = trades > 0 ? Number(((wins / trades) * 100).toFixed(1)) : 0;
    const passed = trades === 0 || (netPnl >= 0 && winRate >= 50 && consecutiveLosses < 2);
    const rawScore = trades === 0
      ? 50
      : 50 + (winRate - 50) * 0.6 + Math.max(-25, Math.min(25, netPnl / 4)) - consecutiveLosses * 8;
    const strategyScore = Number(Math.max(0, Math.min(100, rawScore)).toFixed(1));
    return { trades, wins, losses, winRate, netPnl, consecutiveLosses, passed, strategyScore };
  };

  const plans = {};
  for (const planId of planIds) {
    const baseStat = runSimPass(planId, false);
    const mem = learnedModifiers[planId];
    let learnedBonus = Number(mem?.learnedBonus || 0);
    let quarantined = Boolean(mem?.quarantined);
    let probation = Boolean(mem?.probation);

    // Live 4H Sim Override: ถ้าแผนที่เคยติด Quarantine กลับมาชนะชัดในรอบ 4 ชม. ปัจจุบัน (>=65% Winrate & กำไร > 0) ให้ปลดเข้าโหมด Probation ทันที (2 ธ.ค. ผู้ใช้สั่ง)
    if (quarantined && baseStat.trades >= 2 && baseStat.winRate >= 65 && baseStat.netPnl > 0) {
      quarantined = false;
      probation = true;
      learnedBonus = Number((learnedBonus < 0 ? learnedBonus * 0.5 : learnedBonus).toFixed(1));
    }

    const adjustedScore = Number(Math.max(0, Math.min(100, baseStat.strategyScore + learnedBonus)).toFixed(1));
    plans[planId] = {
      ...baseStat,
      learnedBonus,
      quarantined,
      probation,
      passed: quarantined ? false : baseStat.passed,
      strategyScore: adjustedScore
    };
  }

  // ใส่สถานะ disabled/quarantined ให้แผนที่ถูกตัดออก (กันเลือกใช้จริง แต่คง key ใน plans เพื่อความเข้ากันได้กับ Report/Tests) (10 ธ.ค. 2026)
  for (const disabledId of DISABLED_LOSING_PLANS) {
    plans[disabledId] = {
      trades: 0,
      wins: 0,
      losses: 0,
      netPnl: 0,
      winRate: 0,
      passed: false,
      quarantined: true,
      disabledLosingPlan: true,
      strategyScore: 0
    };
  }
  // เลือกแผนที่ทำกำไรสูงสุดจาก 5 แผนหลัก (PROFITABLE_CORE_PLANS) ที่ไม่ติด Quarantine (v2.168.0) [RULE-17]
  const nonQuarantined = Object.entries(plans)
    .filter(([pid, st]) => !DISABLED_LOSING_PLANS.has(pid) && !st.quarantined)
    .sort((a, b) => (b[1].strategyScore || 0) - (a[1].strategyScore || 0));
  const recommendedPlan = nonQuarantined[0]?.[0] || TRADING_PLANS.SCALP_SUPERTREND_ADX;
  const invertRecommended = false;
  const invertedPlan = null;

  return {
    todayBars: Math.max(0, valid.length - simStartIdx),
    sessionWindow: sessionInfo.label,
    plans,
    recommendedPlan,
    invertRecommended,
    invertedPlan,
    confident: true,
    reason: `ช่วง ${sessionInfo.label} ใช้ 5 แผนทำกำไรหลัก (แนะนำ ${recommendedPlan})`
  };
}

/**
 * วนหาเทคนิค Scalping ทุกตัวจนกว่าจะเจอตัวที่มีสัญญาณเข้า (BUY/SELL) แล้วนำมาใช้ทันที (2 ธ.ค. ผู้ใช้สั่ง)
 */
function analyzeWithPlanHunt(marketId, candles = [], headlines = [], livePriceOverride = null, options = {}) {
  const fractalPeriod = Math.max(1, Math.min(5, Math.round(Number(options?.fractalPeriod || 2))));
  const brokerCap = options?.brokerCap || null;
  const rawPreferred = Object.values(TRADING_PLANS).includes(options?.preferredPlan)
    ? options.preferredPlan
    : TRADING_PLANS.SCALP_SUPERTREND_ADX;
  const preferredPlan = DISABLED_LOSING_PLANS.has(rawPreferred)
    ? TRADING_PLANS.SCALP_SUPERTREND_ADX
    : rawPreferred;
  // AI Dynamic Plan Hunt (v2.168.0): วนเฉพาะ 5 แผนที่ทำกำไรจริงใน D1 (ตัดแผนขาดทุน 5 ตัวออกถาวร) (10 ธ.ค. 2026 ผู้ใช้สั่ง)
  const allCandidates = [...PROFITABLE_CORE_PLANS];
  // เรียงลำดับโดยให้ preferredPlan ขึ้นก่อน (หากไม่ใช่ STAND_BY) ตามด้วยกลยุทธ์ที่ได้ strategyScore สูงสุดใน todaySim (ข้ามแผนที่ขาดทุน)
  const simPlans = options?.todaySim?.plans || {};
  const sortedOthers = allCandidates
    .filter((p) => {
      if (p === preferredPlan) return false;
      const stat = simPlans[p];
      if (stat && stat.trades > 0 && stat.passed === false && Number(stat.netPnl || 0) < 0) return false;
      return true;
    })
    .sort((a, b) =>
      (Number(simPlans[b]?.strategyScore || 50) - Number(simPlans[a]?.strategyScore || 50)) ||
      (Number(simPlans[b]?.netPnl || 0) - Number(simPlans[a]?.netPnl || 0))
    );
  const orderToTry = (preferredPlan === TRADING_PLANS.STAND_BY && options?.strictStandBy) ? [] : (preferredPlan === TRADING_PLANS.STAND_BY ? sortedOthers : [preferredPlan, ...sortedOthers]);
  if (preferredPlan === TRADING_PLANS.STAND_BY && options?.strictStandBy) {
    return analyzeMarketSnapshot(marketId, candles, headlines, livePriceOverride, {
      fractalPeriod,
      brokerCap,
      activePlan: TRADING_PLANS.STAND_BY
    });
  }

  let fallbackSnap = null;
  for (const planId of orderToTry) {
    const snap = analyzeMarketSnapshot(marketId, candles, headlines, livePriceOverride, {
      fractalPeriod,
      brokerCap,
      activePlan: planId,
      invertSignal: Boolean(options?.invertSignal),
      blockInvertOnStrongTrend: Boolean(options?.blockInvertOnStrongTrend)
    });
    if (!fallbackSnap) fallbackSnap = snap;
    if (snap.signal === 'BUY' || snap.signal === 'SELL') {
      if (planId !== preferredPlan) {
        snap.reasons.unshift(`Plan Hunt: สลับจาก ${preferredPlan} → ${planId} (เจอจุดเข้า)`);
      }
      return snap;
    }
  }
  if (options?.useWeightBias) {
    return analyzeMarketSnapshot(marketId, candles, headlines, livePriceOverride, {
      fractalPeriod,
      brokerCap,
      activePlan: preferredPlan,
      invertSignal: Boolean(options?.invertSignal),
      blockInvertOnStrongTrend: Boolean(options?.blockInvertOnStrongTrend),
      useWeightBias: true
    });
  }
  return fallbackSnap || analyzeMarketSnapshot(marketId, candles, headlines, livePriceOverride, { fractalPeriod, brokerCap, activePlan: preferredPlan });
}

async function fetchYahooCandles(yahooSymbol, interval = '1m', range = '2d', allowHigherTf = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    // โหมดเทรดจริงใช้ 1m (1 นาที); สำหรับ Backtest >7 วันอนุญาตให้ใช้ 5m/60m เพื่อดึงย้อนหลังได้ครบถึง 1 ปี (2 ธ.ค. ผู้ใช้สั่ง)
    const lockedInterval = allowHigherTf && (interval === '5m' || interval === '15m' || interval === '60m' || interval === '1h') ? interval : '1m';
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=${encodeURIComponent(lockedInterval)}&range=${encodeURIComponent(range)}`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`Yahoo Finance ${res.status}`);
    const data = await res.json();
    const result = data?.chart?.result?.[0];
    if (!result) throw new Error('Empty chart result');
    const ts = result.timestamp || [];
    const quote = result.indicators?.quote?.[0] || {};
    const candles = [];
    for (let i = 0; i < ts.length; i++) {
      // Yahoo Finance ส่ง null ในแท่งที่ตลาดพัก/ข้อมูลขาด — ใน JS Number(null) === 0 จึงต้องเช็ก != null และ > 0 (1 ธ.ค.)
      const rawO = quote.open?.[i];
      const rawH = quote.high?.[i];
      const rawL = quote.low?.[i];
      const rawC = quote.close?.[i];
      if (rawO == null || rawH == null || rawL == null || rawC == null) continue;
      const o = Number(rawO);
      const h = Number(rawH);
      const l = Number(rawL);
      const c = Number(rawC);
      if (Number.isFinite(o) && Number.isFinite(h) && Number.isFinite(l) && Number.isFinite(c) && o > 0 && h > 0 && l > 0 && c > 0 && h >= l) {
        candles.push({
          openTime: new Date(ts[i] * 1000).toISOString(),
          open: o,
          high: h,
          low: l,
          close: c,
          volume: Number(quote.volume?.[i] || 0)
        });
      }
    }
    const livePrice = Number(result.meta?.regularMarketPrice || candles[candles.length - 1]?.close || 0);
    return { livePrice, candles };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchGoogleNewsHeadlines(query) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return [];
    const xml = await res.text();
    const titles = [];
    const re = /<item>[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/gi;
    let m;
    while ((m = re.exec(xml)) !== null && titles.length < 6) {
      const clean = String(m[1] || '').replace(/<[^>]+>/g, '').trim();
      if (clean) titles.push(clean);
    }
    return titles;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

const MARKET_NEWS_CURRENCIES = {
  XAUUSD: ['USD'],
  EURUSD: ['EUR', 'USD'],
  GBPUSD: ['GBP', 'USD'],
  USDJPY: ['USD', 'JPY'],
  AUDUSD: ['AUD', 'USD'],
  BTCUSD: ['USD'],
  ETHUSD: ['USD'],
  SOLUSD: ['USD']
};

/**
 * แปลงรหัสตลาด (เช่น XAUUSD, EURUSD, AUDUSD) เป็นรหัสสกุลเงินที่มีผลกระทบทางข่าวเศรษฐกิจ (15 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 */
function getMarketNewsCurrencies(marketId) {
  const sym = String(marketId || '').trim().toUpperCase();
  if (MARKET_NEWS_CURRENCIES[sym]) return MARKET_NEWS_CURRENCIES[sym];
  if (sym.startsWith('XAU') || sym.startsWith('XAG') || sym.startsWith('BTC')) return ['USD'];
  if (/^[A-Z]{6}$/.test(sym)) {
    const base = sym.slice(0, 3);
    const quote = sym.slice(3, 6);
    return base === quote ? [base] : [base, quote];
  }
  return ['USD'];
}

/**
 * ดึงปฏิทินข่าวเศรษฐกิจแรงสูงและปานกลาง (Economic Calendar: NFP, CPI, FOMC, BoJ, RBA, ECB) รายสัปดาห์
 * อัปเดต: รองรับ High + Medium และขยายสกุลเงิน AUD/CAD/CHF/NZD เพื่อให้การ์ดแต่ละคู่แสดงข่าววันนี้ได้ครบ (15 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
 */
async function fetchEconomicCalendarEvents() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.json', { signal: controller.signal });
    if (!res.ok) return [];
    const data = await res.json();
    if (!Array.isArray(data)) return [];
    return data
      .filter((ev) => {
        if (!ev) return false;
        const imp = String(ev.impact || '').toLowerCase();
        const ccy = String(ev.country || '').trim().toUpperCase();
        return (imp === 'high' || imp === 'medium') && /^(USD|EUR|GBP|JPY|AUD|CAD|CHF|NZD)$/.test(ccy);
      })
      .map((ev) => {
        const impRaw = String(ev.impact || '').toLowerCase();
        return {
          title: String(ev.title || ''),
          country: String(ev.country || '').trim().toUpperCase(),
          impact: impRaw === 'high' ? 'High' : 'Medium',
          forecast: String(ev.forecast || ''),
          previous: String(ev.previous || ''),
          dateIso: String(ev.date || ''),
          timeMs: Date.parse(String(ev.date || ''))
        };
      })
      .filter((ev) => Number.isFinite(ev.timeMs) && ev.title);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * ตรวจสอบข่าวเศรษฐกิจที่มีผลต่อตลาดวันนี้ (ตามเวลาไทย ICT) และเช็กช่วงงดออกไม้ข่าวแดง (±30 นาที)
 * หากระบุ marketId จะกรองเฉพาะสกุลเงินของคู่นั้น (เช่น XAUUSD -> USD, AUDUSD -> AUD/USD) (15 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function evaluateEconomicCalendarLock(events = [], nowMs = Date.now(), marketId = null) {
  const ict = new Date(nowMs + 7 * 3600_000);
  const ictDateKey = `${ict.getUTCFullYear()}-${String(ict.getUTCMonth() + 1).padStart(2, '0')}-${String(ict.getUTCDate()).padStart(2, '0')}`;
  const isFriday = ict.getUTCDay() === 5;
  const isFirstWeek = ict.getUTCDate() <= 7;
  const ictMinutes = ict.getUTCHours() * 60 + ict.getUTCMinutes();
  const currencies = marketId ? getMarketNewsCurrencies(marketId) : null;
  const hasUsd = !currencies || currencies.includes('USD');
  const inBuiltinNfp = hasUsd && isFriday && isFirstWeek && ictMinutes >= (19 * 60) && ictMinutes <= (22 * 60 + 15);

  const scoped = (Array.isArray(events) ? events : []).filter((ev) => {
    if (!ev || !Number.isFinite(Number(ev.timeMs))) return false;
    if (!currencies) return true;
    return currencies.includes(String(ev.country || '').trim().toUpperCase());
  });

  const formatEv = (ev) => {
    const evIct = new Date(Number(ev.timeMs) + 7 * 3600_000);
    const timeIct = `${String(evIct.getUTCHours()).padStart(2, '0')}:${String(evIct.getUTCMinutes()).padStart(2, '0')}`;
    const diffMin = Math.round((Number(ev.timeMs) - nowMs) / 60_000);
    return {
      title: String(ev.title || ''),
      country: String(ev.country || ''),
      impact: ev.impact === 'Medium' ? 'Medium' : 'High',
      forecast: String(ev.forecast || ''),
      previous: String(ev.previous || ''),
      timeMs: Number(ev.timeMs),
      timeIct,
      diffMin
    };
  };

  const todayEvents = scoped
    .filter((ev) => {
      const evIct = new Date(Number(ev.timeMs) + 7 * 3600_000);
      const key = `${evIct.getUTCFullYear()}-${String(evIct.getUTCMonth() + 1).padStart(2, '0')}-${String(evIct.getUTCDate()).padStart(2, '0')}`;
      return key === ictDateKey;
    })
    .sort((a, b) => a.timeMs - b.timeMs)
    .map(formatEv);

  const nearbyHigh = scoped.filter((ev) => {
    if (String(ev.impact || '').toLowerCase() !== 'high') return false;
    const diffMin = (ev.timeMs - nowMs) / 60_000;
    return diffMin >= -30 && diffMin <= 30;
  });
  const upcoming = scoped
    .filter((ev) => ev.timeMs >= nowMs - 30 * 60_000 && ev.timeMs <= nowMs + 18 * 3600_000)
    .sort((a, b) => a.timeMs - b.timeMs)
    .slice(0, 8)
    .map(formatEv);
  const nextEvent = upcoming[0] || todayEvents.find((ev) => ev.diffMin >= -30) || todayEvents[0] || null;

  if (nearbyHigh.length > 0) {
    const ev = formatEv(nearbyHigh[0]);
    return {
      locked: true,
      activeEvent: `${ev.country}: ${ev.title}`,
      reason: `งดออกไม้ช่วงข่าวแดง (${ev.country}: ${ev.title} ${ev.timeIct} น. ±30 นาที)`,
      currencies: currencies || ['ALL'],
      upcomingEvents: upcoming,
      todayEvents,
      nextEvent,
      highCountToday: todayEvents.filter((e) => e.impact === 'High').length,
      mediumCountToday: todayEvents.filter((e) => e.impact === 'Medium').length
    };
  }
  if (inBuiltinNfp) {
    return {
      locked: true,
      activeEvent: 'USD: Non-Farm Payrolls (NFP Window)',
      reason: 'งดออกไม้ช่วงข่าว Non-Farm Payrolls (ศุกร์แรกของเดือน 19:00–22:15 ICT)',
      currencies: currencies || ['ALL'],
      upcomingEvents: upcoming,
      todayEvents,
      nextEvent,
      highCountToday: todayEvents.filter((e) => e.impact === 'High').length + 1,
      mediumCountToday: todayEvents.filter((e) => e.impact === 'Medium').length
    };
  }
  return {
    locked: false,
    activeEvent: '',
    reason: '',
    currencies: currencies || ['ALL'],
    upcomingEvents: upcoming,
    todayEvents,
    nextEvent,
    highCountToday: todayEvents.filter((e) => e.impact === 'High').length,
    mediumCountToday: todayEvents.filter((e) => e.impact === 'Medium').length
  };
}

// คู่เงินเริ่มต้นที่ทำกำไรคุ้มค่าที่สุดจากผล Backtest (XAUUSD + BTCUSD) — คู่อื่นที่ขาดทุน/กำไรต่ำปิดเป็นค่าเริ่มต้น (ผู้ใช้เปิดเองได้) (16 ธ.ค. 2026 ผู้ใช้สั่ง)
const DEFAULT_ENABLED_MARKETS = Object.freeze(['XAUUSD', 'BTCUSD']);

function normalizeEnabledMarkets(raw) {
  const allKeys = Object.keys(TRADING_MARKETS);
  if (!Array.isArray(raw)) return [...DEFAULT_ENABLED_MARKETS];
  const validSet = new Set(allKeys);
  const out = [];
  for (const item of raw) {
    const k = String(item || '').trim().toUpperCase();
    if (validSet.has(k) && !out.includes(k)) out.push(k);
  }
  return out;
}

function createDefaultLedger() {
  return {
    version: '2.52.0',
    mode: 'PAPER_TRADING',
    executionMode: 'PAPER', // 'PAPER' | 'MT5_LOCAL'
    accountCurrency: 'USC', // 'USD' | 'USC' (Exness Cent)
    timeframe: M5_ONLY_TIMEFRAME,
    fractalPeriod: 2,
    scanIntervalMs: 1000,
    lotSize: 0.1,
    minLot: 0.01,
    maxLot: 1.0,
    minProfitTarget: 100,
    // ค่าเริ่มต้น v2.173.0 (14 ธ.ค. 2026 ผู้ใช้สั่งยกเครื่องการเทรดใหม่): M1 2-Candle Body Engulfing + รอเด้งทะลุ High/Low + Trailing SL สูตร Order Manager [RULE-17]
    strategyMode: STRATEGY_MODE_M1_ENGULF_BOUNCE,
    m1EngulfState: {},
    mtfLossState: {},
    // หมวดหน้าเทรด: 'AUTO' = บอทเทรดอัตโนมัติ / 'ORDER_MANAGER' = หน้าจัดการ Order อย่างเดียว บอทหยุดทุกการเปิด-แก้-ปิดไม้
    // (11 ธ.ค. 2026 ผู้ใช้สั่ง: เลือกหมวดนี้แล้วโหมด Auto ต้องไม่ทำงาน, เว็บสลับได้) [RULE-17, RULE-19]
    tradingCategory: 'AUTO',
    enabledMarkets: [...DEFAULT_ENABLED_MARKETS],
    lastFractalSignalKeys: {},
    mt5Status: { ok: false, code: 'UNCHECKED', error: '' },
    autoEnabled: true,
    initialBalanceUsd: 10000,
    balanceUsd: 10000,
    peakBalanceUsd: 10000,
    maxDrawdownPct: 0,
    totalPnlUsd: 0,
    lossDebtUsd: 0,
    wins: 0,
    losses: 0,
    pendingOrders: [],
    openPositions: [],
    closedTrades: [],
    activityLog: [],
    latestAnalyses: {},
    lastScanAt: null
  };
}

/** ข้อมูลตลาดย่อสำหรับให้ AI วิเคราะห์ตอนบอทหยุด คำนวณจากแท่งเทียนสด ไม่ใช้สัญญาณเก่าที่ค้างใน ledger */
function buildPausedAiSnapshot(marketId, candles, price) {
  const last20 = candles.slice(-20);
  return {
    marketId,
    name: marketId,
    price,
    rsi14: Number(calcRSI(candles.slice(-30).map((c) => Number(c.close)), 14) || 50),
    supportLevel: Math.min(...last20.map((c) => Number(c.low))),
    resistanceLevel: Math.max(...last20.map((c) => Number(c.high))),
    signal: 'HOLD',
    zoneStatus: 'PAUSED_VIEW',
    sessionContext: detectMarketSessionContext(candles)
  };
}

/**
 * สร้างป้ายเปรียบเทียบมุมมอง AI (`this.aiDisplay`) กับทิศทางไม้ที่เปิด/ปิด เพื่อบันทึกเทียบลงตาราง `agent_trade_orders` คอลัมน์ `reasons_json`
 * โดยยังไม่นำ AI มากรองหรือบล็อกการออกไม้ (Shadow Observer) (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17][RULE-25]
 */
function buildAiComparisonTag(aiDisplayEntry, tradeSide = '', stage = 'ENTRY') {
  const prefix = stage === 'EXIT' ? 'AI_COMPARE_EXIT' : 'AI_COMPARE_ENTRY';
  const sideU = String(tradeSide || '').trim().toUpperCase();
  const data = aiDisplayEntry?.data || null;
  if (!data || typeof data !== 'object') {
    const st = String(aiDisplayEntry?.status || 'NONE').toUpperCase();
    return `${prefix}: UNAVAILABLE (status=${st} vs TRADE=${sideU || '-'})`;
  }
  const rawDir = String(data.verdict || data.action || data.direction || data.signal || 'HOLD').trim().toUpperCase();
  const aiDir = (rawDir === 'BUY' || rawDir === 'LONG')
    ? 'BUY'
    : ((rawDir === 'SELL' || rawDir === 'SHORT') ? 'SELL' : 'HOLD');
  const conf = Number(data.confidence ?? data.score ?? 0);
  const confText = Number.isFinite(conf) && conf > 0 ? ` ${Math.round(conf)}%` : '';
  let alignment = 'NEUTRAL';
  if (aiDir === 'BUY' || aiDir === 'SELL') {
    alignment = (sideU && aiDir === sideU) ? 'AGREE' : 'OPPOSITE';
  }
  const rawSummary = String(data.summary || data.reason || data.analysis || '').replace(/\s+/g, ' ').trim();
  const shortSummary = rawSummary ? ` | ${rawSummary.slice(0, 120)}` : '';
  return `${prefix}: ${alignment} (AI=${aiDir}${confText} vs TRADE=${sideU || '-'})${shortSummary}`;
}

class AutoTradingEngine {
  /** ส่งคำสั่งเปิดไม้ของบอท พร้อมตรวจเพดานความเสี่ยงต่อไม้ (60% ของ Balance ขั้นต่ำ $1.50 — ปรับจาก 15% ตามมติ 29 ธ.ค. 2026 รอบที่ 20 Thanaphon Phetsuwan สั่ง เพื่อให้พอร์ตเล็กออกไม้ได้จริง) และแจ้งโหมดสัญญาณกลาง [RULE-17, RULE-19, RULE-34] */
  async sendBotOrder(params) {
    // พักคู่เงินนั้น 1 นาที (60s) หลังเพิ่งโดน SL กันเปิดสวนใน 2 วินาทีตอนตลาดสะบัด Whipsaw (29 ธ.ค. 2026 รอบที่ 23 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-34]
    const symKey = String(params?.symbol || '').toUpperCase();
    const lastSlAt = Number(this.ledger?.lastSlAtByMarket?.[symKey] || 0);
    if (symKey && lastSlAt > 0 && (Date.now() - lastSlAt) < 60_000) {
      const waitSec = Math.max(1, Math.ceil((60_000 - (Date.now() - lastSlAt)) / 1000));
      const msg = `พัก ${symKey} หลังโดน SL อีก ${waitSec} วินาที (กันตลาดสะบัด)`;
      this.pushActivity('POST_SL_COOLDOWN', symKey, msg);
      return { ok: false, code: 'POST_SL_COOLDOWN', error: msg };
    }
    // เพดานความเสี่ยงต่อไม้ตาม Balance จริงของบัญชี MT5 (ไม่เกิน 60% ของพอร์ต ขั้นต่ำ $1.50) — ซิงค์ตรงกับ Shadow Lab 100%
    const bal = Number(this.ledger?.mt5Status?.balance || 0);
    const isCent = (this.ledger?.mt5Status?.currency || this.ledger?.accountCurrency) === 'USC';
    const slPx = Number(params?.sl || 0);
    const refPx = Number(params?.price || this.ledger?.latestAnalyses?.[params?.symbol]?.currentPrice || 0);
    if (bal > 0 && slPx > 0 && refPx > 0 && params?.symbol) {
      const lot = Math.max(0.01, Number(params?.lot || 0.01));
      const units = computePositionUnits(params.symbol, lot, isCent, refPx);
      const estRisk = Math.abs(refPx - slPx) * units;
      const maxRisk = Math.max(isCent ? 150 : 1.5, bal * 0.60);
      if (estRisk > maxRisk) {
        const msg = `ข้ามไม้ ${params.symbol} (${params.side}): ความเสี่ยง SL ประมาณ ${estRisk.toFixed(2)} เกินเพดาน 60% ของพอร์ต (${maxRisk.toFixed(2)})`;
        this.pushActivity('RISK_CAP_SKIP', params.symbol, msg);
        return { ok: false, code: 'RISK_CAP_EXCEEDED', error: msg };
      }
    }
    let settle = null;
    try {
      settle = this.onOrderIntent?.({ symbol: params.symbol, side: params.side, sl: params.sl, tp: params.tp }) || null;
    } catch (err) {
      this.logError?.('tradingEngine:orderIntent', err);
    }
    let res = null;
    try {
      // แนบ Order Comment ประจำบัญชี (เช่น TFX-RS2TR) เข้า MT5 ทุกออเดอร์ (29 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-19]
      const accountComment = String(this.ledger?.orderComment || '').replace(/[^\x20-\x7E]/g, '').trim().slice(0, 31);
      const effectiveParams = accountComment && !params?.comment ? { ...params, comment: accountComment } : params;
      res = await sendMt5Order(effectiveParams);
      return res;
    } finally {
      settle?.(res);
    }
  }

  constructor({ dataDir, onStateUpdate, logError, getMt5Auth, askAiAnalyst, askAiTrailingSl, askAiChartVision, onOrderIntent, isTradingPausedFn, isAuthorizedFn, onAuthPaused, fetchCloudBrain, fetchMarketIntel, pushCloudBrainOutcome, pushCloudTradeOrder, fetchCloudTradeOrders, seedCloudBrain, askAiPlan, getCloudOwnerId, minScanIntervalMs = 0 }) {
    this.getCloudOwnerId = typeof getCloudOwnerId === 'function' ? getCloudOwnerId : () => '';
    this.dataDir = dataDir;
    this.minScanIntervalMs = Math.max(0, Number(minScanIntervalMs) || 0);
    this.ledgerPath = path.join(dataDir, 'trading', 'ledger.json');
    this.aiMemoryPath = path.join(dataDir, 'trading', 'ai-memory.json');
    this.aiMemory = { version: '2.70.0', updatedAt: null, buckets: {} };
    this.onStateUpdate = typeof onStateUpdate === 'function' ? onStateUpdate : () => {};
    this.logError = typeof logError === 'function' ? logError : () => {};
    this.onOrderIntent = typeof onOrderIntent === 'function' ? onOrderIntent : null;
    this.isTradingPausedFn = typeof isTradingPausedFn === 'function' ? isTradingPausedFn : null;
    this.getMt5Auth = typeof getMt5Auth === 'function' ? getMt5Auth : async () => ({});
    this.askAiAnalyst = typeof askAiAnalyst === 'function' ? askAiAnalyst : null;
    this.askAiTrailingSl = typeof askAiTrailingSl === 'function' ? askAiTrailingSl : null;
    this.askAiChartVision = typeof askAiChartVision === 'function' ? askAiChartVision : null;
    this.askAiPlan = typeof askAiPlan === 'function' ? askAiPlan : null;
    this.isAuthorizedFn = typeof isAuthorizedFn === 'function' ? isAuthorizedFn : () => true;
    this.onAuthPausedFn = typeof onAuthPaused === 'function' ? onAuthPaused : null;
    this.lastAuthPauseNoticeAt = 0;
    this.fetchCloudBrain = typeof fetchCloudBrain === 'function' ? fetchCloudBrain : null;
    this.fetchMarketIntel = typeof fetchMarketIntel === 'function' ? fetchMarketIntel : null;
    this.marketIntelCache = null;
    this.marketIntelInFlight = false;
    this.pushCloudBrainOutcome = typeof pushCloudBrainOutcome === 'function' ? pushCloudBrainOutcome : null;
    this.pushCloudTradeOrder = typeof pushCloudTradeOrder === 'function' ? pushCloudTradeOrder : null;
    this.fetchCloudTradeOrders = typeof fetchCloudTradeOrders === 'function' ? fetchCloudTradeOrders : null;
    this.seedCloudBrain = typeof seedCloudBrain === 'function' ? seedCloudBrain : null;
    this.aiCache = {};
    this.aiInFlight = {};
    this.visionCache = {};
    this.visionInFlight = {};
    this.aiSlCache = {};
    this.newsCache = {};
    this.calendarCache = { at: 0, events: [] };
    this.yesterdayCache = {};
    this.historyCandles = {};
    this.runtimeCandles = {};
    this.m1SlCooldownUntil = {};
    this.lastYesterdayRefreshAt = 0;
    this.lastLedgerSaveAt = 0;
    this.lastScanLogAt = 0;
    this.lastRegimeByMarket = {};
    this.lastPendingFlipAt = {};
    this.signalStability = {};
    this.planLockByMarket = {};
    this.lastLossCooldownUntil = {};
    this.m15SubTrendState = {};
    this.loopActive = false;
    this.loopIntervalOverrideMs = null;
    this.ledger = createDefaultLedger();
    this.timer = null;
    this.scanning = false;
    this.initialized = false;
    this.initPromise = null;
  }

  ensureInitialized() {
    if (this.initialized) return Promise.resolve(this.getState());
    if (this.initPromise) return this.initPromise;
    return this.init();
  }

  async init() {
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      await fs.mkdir(path.dirname(this.ledgerPath), { recursive: true });
      try {
        const raw = await fs.readFile(this.ledgerPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          // ย้าย ledger เวอร์ชันเก่าเข้าสู่โหมดหลักเดียว M1_ENGULF_BOUNCE และปรับรอบสแกน 1 วิเพื่อจับจังหวะเด้ง M1 (14 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-19]
          const migratedFromOldMode = parsed.strategyMode && parsed.strategyMode !== STRATEGY_MODE_M1_ENGULF_BOUNCE;
          const nextScanMs = migratedFromOldMode && Number(parsed.scanIntervalMs || 0) >= 5000
            ? 1000
            : Number(parsed.scanIntervalMs || 1000);
          this.ledger = {
            ...createDefaultLedger(),
            ...parsed,
            strategyMode: STRATEGY_MODE_M1_ENGULF_BOUNCE,
            scanIntervalMs: Math.max(1000, Math.min(60_000, Math.round(nextScanMs))),
            m1EngulfState: (parsed.m1EngulfState && typeof parsed.m1EngulfState === 'object') ? parsed.m1EngulfState : {},
            enabledMarkets: normalizeEnabledMarkets(parsed.enabledMarkets)
          };
        }
        this.initialized = true;
      } catch (err) {
        await this.keepUnreadableFile(this.ledgerPath, err);
        this.initialized = true;
        await this.saveLedger();
      }
    let localMem = null;
    try {
      const memRaw = await fs.readFile(this.aiMemoryPath, 'utf8');
      const memParsed = JSON.parse(memRaw);
      if (memParsed && typeof memParsed === 'object' && memParsed.buckets) {
        localMem = memParsed;
      }
    } catch (err) {
      // ENOENT = ยังไม่มีไฟล์ Brain ในเครื่อง
      await this.keepUnreadableFile(this.aiMemoryPath, err);
    }
    // โหลด Brain ที่ฝังมากับโปรแกรม (data/brain/ai-memory.json) และอัปเดตลงทับเมื่อลง Version ใหม่ (4 ธ.ค. ผู้ใช้สั่ง)
    let bundledMem = null;
    try {
      const bundledPath = path.resolve(__dirname, '..', 'data', 'brain', 'ai-memory.json');
      const bRaw = (await fs.readFile(bundledPath, 'utf8')).replace(/^\uFEFF/, '');
      const bParsed = JSON.parse(bRaw);
      if (bParsed && typeof bParsed === 'object' && bParsed.buckets) {
        bundledMem = bParsed;
      }
    } catch {
      // ignore if bundled brain not present
    }
    if (bundledMem && (!localMem || (bundledMem.bundledVersion && localMem.bundledVersion !== bundledMem.bundledVersion))) {
      this.aiMemory = {
        version: bundledMem.version || '2.70.0',
        bundledVersion: bundledMem.bundledVersion || null,
        updatedAt: bundledMem.updatedAt || new Date().toISOString(),
        buckets: bundledMem.buckets
      };
      await this.saveAiMemory();
    } else if (localMem) {
      this.aiMemory = {
        version: localMem.version || '2.70.0',
        bundledVersion: localMem.bundledVersion || null,
        updatedAt: localMem.updatedAt || null,
        buckets: localMem.buckets
      };
    } else {
      await this.saveAiMemory();
    }
    if (this.ledger.executionMode === 'MT5_LOCAL') {
      const auth = await this.getMt5Auth().catch(() => ({}));
      this.refreshMt5Health({ allowLaunch: auth?.autoLaunch !== false }).catch(() => {});
    } else {
      // โหมด PAPER: ตรวจสถานะไฟล์/แพ็กเกจ MT5 เฉยๆ โดยไม่สั่งเปิด MT5 ขึ้นมา (1 ธ.ค. ผู้ใช้สั่ง)
      this.refreshMt5Health({ allowLaunch: false }).catch(() => {});
    }
    if (this.ledger.autoEnabled && this.isAuthorizedFn()) {
      this.startLoop();
    }
    this.syncCloudBrain().catch(() => {});
    // ซิงค์สมองจากตาราง D1 agent_brain_buckets อัตโนมัติทุก 5 นาที ให้ทุกเครื่องตรงกับฐานข้อมูลกลาง 100% (28 ธ.ค. 2026 รอบที่ 14 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-25]
    if (!this.cloudBrainSyncTimer && this.fetchCloudBrain) {
      this.cloudBrainSyncTimer = setInterval(() => {
        this.syncCloudBrain().catch(() => {});
      }, 5 * 60_000);
      if (typeof this.cloudBrainSyncTimer.unref === 'function') {
        this.cloudBrainSyncTimer.unref();
      }
    }
    this.onStateUpdate(this.getState());
    return this.getState();
    })();
    return this.initPromise;
  }

  /**
   * ดึงข้อมูลสมองจากตาราง D1 agent_brain_buckets เป็นฐานข้อมูลหลัก 100% (Single Source of Truth)
   * 28 ธ.ค. 2026 รอบที่ 14 Thanaphon Phetsuwan สั่ง: แทนที่ถังในเครื่องด้วยข้อมูลจาก D1 ทันทีที่โหลดสำเร็จ
   * เพื่อไม่ให้ถังเก่าที่ค้างอยู่ใน .telmenty/trading/ai-memory.json มาบังข้อมูลจริงจาก D1
   * และคงไฟล์ในเครื่องไว้เป็น Offline Cache เท่านั้น (ไม่ Auto-Seed ถังเก่ากลับขึ้น D1) [RULE-17, RULE-19, RULE-25]
   */
  async syncCloudBrain() {
    if (!this.fetchCloudBrain) return { ok: false, skipped: true };
    const res = await this.fetchCloudBrain().catch(() => null);
    if (!res?.ok) return { ok: false };
    const cloudBuckets = res.buckets && typeof res.buckets === 'object' ? res.buckets : {};
    const nextBuckets = {};
    for (const [k, cb] of Object.entries(cloudBuckets)) {
      if (cb && typeof cb === 'object') {
        nextBuckets[k] = cb;
      }
    }
    if (!this.aiMemory || typeof this.aiMemory !== 'object') {
      this.aiMemory = { buckets: {} };
    }
    const prevJson = JSON.stringify(this.aiMemory.buckets || {});
    const nextJson = JSON.stringify(nextBuckets);
    const changed = prevJson !== nextJson;
    this.aiMemory.buckets = nextBuckets;
    this._lastCloudBrainSyncAt = Date.now();
    if (changed) {
      await this.saveAiMemory().catch(() => {});
      this.onStateUpdate(this.getState());
    }
    return { ok: true, replaced: true, merged: changed, total: Object.keys(nextBuckets).length };
  }

  pushActivity(type, marketId, message) {
    // บันทึกไทม์ไลน์การทำงานของบอทไว้ใน ledger เพื่อให้ผู้ใช้เห็นว่าสแกนเมื่อไร/เปิดจริงหรือถูก MT5 ปฏิเสธ (1 ธ.ค. ผู้ใช้สั่ง)
    if (!Array.isArray(this.ledger.activityLog)) {
      this.ledger.activityLog = [];
    }
    this.ledger.activityLog.unshift({
      at: new Date().toISOString(),
      type: String(type || 'INFO'),
      marketId: String(marketId || 'SYSTEM'),
      message: String(message || '')
    });
    this.ledger.activityLog = this.ledger.activityLog.slice(0, 30);
  }

  async saveLedger() {
    if (!this.initialized && require('node:fs').existsSync(this.ledgerPath)) return;
    await fs.mkdir(path.dirname(this.ledgerPath), { recursive: true });
    // แยก recentCandles ออกจาก ledger.json เพื่อลด Disk I/O (จาก ~84 KB เหลือ < 8 KB) (1 ธ.ค. ผู้ใช้สั่ง)
    const compactAnalyses = {};
    for (const [k, v] of Object.entries(this.ledger.latestAnalyses || {})) {
      if (!v || typeof v !== 'object') continue;
      const { recentCandles, aiDisplay, ...rest } = v;
      if (Array.isArray(recentCandles) && recentCandles.length > 0) {
        this.runtimeCandles[k] = recentCandles;
      }
      compactAnalyses[k] = rest;
    }
    const payload = { ...this.ledger, latestAnalyses: compactAnalyses };
    await writeJsonAtomic(this.ledgerPath, payload);
  }

  /** ไฟล์มีอยู่แต่อ่านไม่ได้: สำรองไว้ก่อนและแจ้งลง Log (ไม่ขึ้น Console) [RULE-19, RULE-31] */
  async keepUnreadableFile(file, err) {
    if (err?.code === 'ENOENT') return;
    const backup = await backupCorrupt(file).catch(() => '');
    this.logError('trading:stateFileUnreadable', err, { file, backup });
  }

  /** ส่งประวัติ Order ขึ้นตาราง agent_trade_orders ถ้าไม่สำเร็จเก็บเข้าคิวใน .telmenty [RULE-19, RULE-25] */
  async deliverTradeOrder(entry) {
    const closeReason = String(entry?.closeReason || '');
    const mKey = String(entry?.marketId || entry?.symbol || '').toUpperCase();
    if (mKey && (closeReason === 'MT5_SL_HIT' || closeReason === 'MT5_STOP_OUT_HIT')) {
      if (!this.ledger.lastSlAtByMarket || typeof this.ledger.lastSlAtByMarket !== 'object') this.ledger.lastSlAtByMarket = {};
      this.ledger.lastSlAtByMarket[mKey] = Date.now();
    }
    const res = await Promise.resolve(this.pushCloudTradeOrder(entry)).catch(() => null);
    if (res?.ok) return this.flushPendingOrders();
    await enqueueOrder(this.dataDir, entry, this.getCloudOwnerId())
      .catch((err) => this.logError('trading:orderQueue', err, { orderId: entry.id }));
    return null;
  }

  async flushPendingOrders() {
    if (!this.pushCloudTradeOrder) return null;
    return flushOrders(this.dataDir, this.pushCloudTradeOrder, this.getCloudOwnerId())
      .catch((err) => this.logError('trading:orderQueue', err));
  }

  /** ส่งผลเรียนรู้สมองขึ้นตาราง agent_brain_buckets ถ้าไม่สำเร็จเก็บเข้าคิวใน .telmenty แล้วส่งซ้ำ (28 ธ.ค. 2026 รอบที่ 3) [RULE-19, RULE-25] */
  async deliverBrainOutcome(outcome) {
    if (!this.pushCloudBrainOutcome) return null;
    const res = await Promise.resolve(this.pushCloudBrainOutcome(outcome)).catch(() => null);
    if (res?.ok) {
      if (res.skipped) return res;
      return this.flushPendingBrainOutcomes();
    }
    await enqueueBrainOutcome(this.dataDir, outcome, this.getCloudOwnerId())
      .catch((err) => this.logError('trading:brainQueue', err, { marketId: outcome?.marketId, planId: outcome?.planId }));
    return null;
  }

  async flushPendingBrainOutcomes() {
    if (!this.pushCloudBrainOutcome) return null;
    return flushBrainOutcomes(this.dataDir, this.pushCloudBrainOutcome, this.getCloudOwnerId())
      .catch((err) => this.logError('trading:brainQueue', err));
  }

  /**
   * บันทึกหน่วยความจำการเรียนรู้ระยะยาวของ AI ลง .telmenty/trading/ai-memory.json (RULE-19, 2 ธ.ค. ผู้ใช้สั่ง)
   */
  async saveAiMemory() {
    this.aiMemory.updatedAt = new Date().toISOString();
    await writeJsonAtomic(this.aiMemoryPath, this.aiMemory);
  }

  /**
   * เรียนรู้จากผลเทรดจริงที่ปิดแล้ว: เพิ่มโบนัสให้แผนที่ทำกำไร และ Auto-Quarantine แผนที่แพ้ซ้ำซาก (2 ธ.ค. ผู้ใช้สั่ง)
   */
  recordTradeExperience(closedTrade = {}) {
    if (!closedTrade || !closedTrade.marketId) return null;
    const marketId = String(closedTrade.marketId);
    const planId = String(closedTrade.planUsed || this.ledger.activePlans?.[marketId] || TRADING_PLANS.PLAN_A_FRACTALS);
    const closedMs = closedTrade.closedAt ? Date.parse(closedTrade.closedAt) : Date.now();
    const sessionWindow = closedTrade.sessionWindow || get4HourSessionWindow([], Number.isFinite(closedMs) ? closedMs : Date.now()).label;
    const key = `${marketId}__${planId}__${sessionWindow}`;
    if (!this.aiMemory || typeof this.aiMemory !== 'object') {
      this.aiMemory = { version: '2.70.0', updatedAt: null, buckets: {} };
    }
    const prev = this.aiMemory.buckets[key] || {
      marketId,
      planId,
      sessionWindow,
      trades: 0,
      wins: 0,
      losses: 0,
      netPnlUsd: 0,
      consecutiveLosses: 0,
      learnedBonus: 0,
      quarantined: false,
      updatedAt: null
    };
    const pnl = Number(closedTrade.pnlUsd || 0);
    const isWin = pnl >= 0;
    // Recency Decay: ลดน้ำหนักผลเก่าลง 15% เมื่อสะสมครบ >= 6 ไม้ เพื่อไม่ให้อดีตเก่าเกินไปฉุดคะแนนปัจจุบัน (2 ธ.ค. ผู้ใช้สั่ง)
    const decay = prev.trades >= 6 ? 0.85 : 1.0;
    const trades = prev.trades + 1;
    const wins = Number((prev.wins * decay + (isWin ? 1 : 0)).toFixed(2));
    const losses = Number((prev.losses * decay + (isWin ? 0 : 1)).toFixed(2));
    const netPnlUsd = Number((prev.netPnlUsd * decay + pnl).toFixed(2));
    const consecutiveLosses = isWin ? 0 : (prev.consecutiveLosses + 1);
    const effTotal = wins + losses;
    const winRate = effTotal > 0 ? Number(((wins / effTotal) * 100).toFixed(1)) : 50;

    // คำนวณโบนัส/บทลงโทษจากประสบการณ์จริง (-20 ถึง +20 คะแนน) และ Auto-Quarantine พร้อม Cooldown 60 นาที
    const rawBonus = ((winRate - 50) * 0.35) + (netPnlUsd > 0 ? Math.min(8, netPnlUsd / 10) : Math.max(-8, netPnlUsd / 10)) - (consecutiveLosses * 4);
    const learnedBonus = Number(Math.max(-20, Math.min(20, rawBonus)).toFixed(1));
    // ซิงค์กฎ Quarantine แพ้ติดกัน 2 ไม้พัก 60 นาที ให้ตรงกันทั้ง Live, Shadow, Router และ Web (28 ธ.ค. 2026 รอบที่ 9) [RULE-17, RULE-25, RULE-33]
    const quarantined = !isWin && trades >= 2 && (consecutiveLosses >= 2 || (trades >= 3 && winRate < 35 && netPnlUsd < 0));
    const baseTimeMs = Number.isFinite(closedMs) ? closedMs : Date.now();
    const quarantinedUntil = quarantined ? (baseTimeMs + 60 * 60_000) : null;

    const updated = {
      marketId,
      planId,
      sessionWindow,
      trades,
      wins,
      losses,
      winRate,
      netPnlUsd,
      consecutiveLosses,
      learnedBonus,
      quarantined,
      quarantinedUntil,
      probation: false,
      updatedAt: new Date().toISOString()
    };
    this.aiMemory.buckets[key] = updated;
    this.saveAiMemory().catch(() => {});
    if (this.pushCloudBrainOutcome) {
      this.deliverBrainOutcome({ marketId, planId, sessionWindow, pnlUsd: pnl, closedMs: baseTimeMs }).catch(() => {});
    }
    return updated;
  }

  getLearnedPlanModifiers(marketId, sessionWindow = '', nowMs = Date.now()) {
    const out = {};
    const buckets = this.aiMemory?.buckets || {};
    const normalizeBucket = (stat) => {
      if (stat.quarantined && stat.quarantinedUntil && nowMs >= Number(stat.quarantinedUntil)) {
        return {
          ...stat,
          quarantined: false,
          probation: true,
          learnedBonus: Number((Number(stat.learnedBonus || 0) * 0.5).toFixed(1))
        };
      }
      return stat;
    };
    for (const stat of Object.values(buckets)) {
      if (stat.marketId !== marketId) continue;
      const normalized = normalizeBucket(stat);
      // จำกัดเพดานโทษไม่ให้ต่ำกว่า -12 เพื่อไม่ให้ Brain กักกันจนทุกแผนกลายเป็น STAND_BY (4 ธ.ค. ผู้ใช้แจ้ง)
      const capped = { ...normalized, learnedBonus: Math.max(-12, Number(normalized.learnedBonus || 0)) };
      if (sessionWindow && stat.sessionWindow === sessionWindow) {
        out[stat.planId] = capped;
      } else if (!out[stat.planId]) {
        out[stat.planId] = capped;
      }
    }
    // ถ้าทุกแผนของคู่นี้โดน Quarantine พร้อมกัน ให้ปลดล็อกแผนที่ติดลบน้อยที่สุดเข้าโหมด Probation เพื่อไม่ให้ระบบนิ่งสนิท
    const vals = Object.values(out);
    if (vals.length >= 2 && vals.every((v) => v.quarantined)) {
      const best = vals.sort((a, b) => Number(b.learnedBonus || 0) - Number(a.learnedBonus || 0))[0];
      if (best && out[best.planId]) {
        out[best.planId] = { ...best, quarantined: false, probation: true };
      }
    }
    return out;
  }

  getAiMemorySummary(marketId = null) {
    const list = Object.values(this.aiMemory?.buckets || {})
      .filter((b) => !marketId || b.marketId === marketId)
      .sort((a, b) => (b.learnedBonus - a.learnedBonus) || (b.trades - a.trades));
    return list.slice(0, 12);
  }

  /**
   * ไม้ที่จะแสดงบน UI — ตอน PAUSED ใช้ภาพสดจาก MT5 (อายุไม่เกิน 15 วิ) โดยไม่เขียนกลับลง ledger.json
   * เพื่อให้ตอนกด Start บอทยังเห็นไม้ที่ปิดไประหว่างหยุด และบันทึกผลขึ้น agent_trade_orders ได้ครบ (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-25]
   */
  getDisplayOpenPositions() {
    const running = Boolean(this.loopActive || this.timer);
    const view = this.liveViewPositions;
    if (!running && view && (Date.now() - view.at) < 15_000) return view.positions;
    return this.ledger.openPositions;
  }

  getState() {
    const totalClosed = this.ledger.wins + this.ledger.losses;
    const winRate = totalClosed > 0 ? Number(((this.ledger.wins / totalClosed) * 100).toFixed(1)) : 0;
    const hydratedAnalyses = {};
    for (const [k, v] of Object.entries(this.ledger.latestAnalyses || {})) {
      if (!v || typeof v !== 'object') continue;
      hydratedAnalyses[k] = {
        ...v,
        aiDisplay: this.aiDisplay?.[k] || null,
        recentCandles: Array.isArray(v.recentCandles) && v.recentCandles.length > 0
          ? v.recentCandles
          : (this.runtimeCandles[k] || [])
      };
    }
    const mt5Live = this.ledger.executionMode === 'MT5_LOCAL'
      && this.ledger.mt5Status?.ok
      && Number.isFinite(Number(this.ledger.mt5Status.balance));
    if (mt5Live) {
      // ซิงค์ยอดเงินจริงจากบัญชี Exness MT5 ให้ตรงกัน 100% (1 ธ.ค. ผู้ใช้สั่ง)
      const realBalance = Number(Number(this.ledger.mt5Status.balance).toFixed(2));
      const realEquity = Number(Number(this.ledger.mt5Status.equity ?? realBalance).toFixed(2));
      const realUnrealized = Number((realEquity - realBalance).toFixed(2));
      return {
        ...this.ledger,
        openPositions: this.getDisplayOpenPositions(),
        enabledMarkets: normalizeEnabledMarkets(this.ledger.enabledMarkets),
        blockedMarkets: this.ledger.blockedMarkets || [],
        availableMarkets: Object.keys(TRADING_MARKETS),
        latestAnalyses: hydratedAnalyses,
        liveView: this.liveViewStatus || null,
        accountCurrency: this.ledger.mt5Status.currency || this.ledger.accountCurrency,
        balanceUsd: realBalance,
        equityUsd: realEquity,
        unrealizedPnlUsd: realUnrealized,
        isRunning: Boolean(this.loopActive || this.timer),
        scanIntervalMs: this.resolveEffectiveScanIntervalMs(),
        aiMemorySummary: this.getAiMemorySummary(),
        economicCalendar: evaluateEconomicCalendarLock(this.calendarCache?.events || []),
      marketIntel: this.marketIntelCache?.intel || null,
        scanning: this.scanning,
        winRate
      };
    }
    const unrealizedPnlUsd = (this.ledger.openPositions || []).reduce((sum, p) => {
      const curPrice = hydratedAnalyses?.[p.marketId]?.price || p.entryPrice;
      const diff = p.side === 'BUY' ? curPrice - p.entryPrice : p.entryPrice - curPrice;
      return sum + diff * p.units;
    }, 0);
    return {
      ...this.ledger,
      openPositions: this.getDisplayOpenPositions(),
      enabledMarkets: normalizeEnabledMarkets(this.ledger.enabledMarkets),
      availableMarkets: Object.keys(TRADING_MARKETS),
      latestAnalyses: hydratedAnalyses,
      liveView: this.liveViewStatus || null,
      isRunning: Boolean(this.loopActive || this.timer),
      scanIntervalMs: this.resolveEffectiveScanIntervalMs(),
      aiMemorySummary: this.getAiMemorySummary(),
      economicCalendar: evaluateEconomicCalendarLock(this.calendarCache?.events || []),
      marketIntel: this.marketIntelCache?.intel || null,
      scanning: this.scanning,
      winRate,
      unrealizedPnlUsd: Number(unrealizedPnlUsd.toFixed(2)),
      equityUsd: Number((this.ledger.balanceUsd + unrealizedPnlUsd).toFixed(2))
    };
  }

  /**
   * ดึง/แคชแท่งเทียนกรอบใหญ่ H4 / H1 / D1 แบบ Non-Blocking ทุก 60 วินาที (รองรับ MT5 + Fallback Aggregate) (15 ธ.ค. 2026 ผู้ใช้สั่ง)
   */
  getOrRefreshHtfCandles(marketId, m1Candles = [], isMt5 = false, mt5Auth = null) {
    if (!this.htfCandlesCache) this.htfCandlesCache = {};
    if (!this.htfCandlesInFlight) this.htfCandlesInFlight = {};
    const now = Date.now();
    const cached = this.htfCandlesCache[marketId];
    if (isMt5 && (!cached || (now - Number(cached.at || 0)) >= 60_000) && !this.htfCandlesInFlight[marketId]) {
      this.htfCandlesInFlight[marketId] = true;
      Promise.all([
        getMt5Candles(marketId, 'H4', 6, mt5Auth || {}).catch(() => null),
        getMt5Candles(marketId, 'H1', 8, mt5Auth || {}).catch(() => null),
        getMt5Candles(marketId, 'D1', 4, mt5Auth || {}).catch(() => null)
      ]).then(([r4, r1, rd]) => {
        const h4 = Array.isArray(r4?.candles) && r4.candles.length ? r4.candles : (cached?.h4Candles || []);
        const h1 = Array.isArray(r1?.candles) && r1.candles.length ? r1.candles : (cached?.h1Candles || []);
        const d1 = Array.isArray(rd?.candles) && rd.candles.length ? rd.candles : (cached?.d1Candles || []);
        if (h4.length || h1.length || d1.length) {
          this.htfCandlesCache[marketId] = { at: Date.now(), h4Candles: h4, h1Candles: h1, d1Candles: d1, source: 'MT5_HTF' };
        }
      }).catch(() => {}).finally(() => {
        this.htfCandlesInFlight[marketId] = false;
      });
    }
    if (cached && (cached.h4Candles?.length || cached.h1Candles?.length)) {
      return cached;
    }
    // Fallback เมื่อยังไม่มี MT5 HTF Cache: รวมจากแท่ง M1 ที่มี (ต้องมีอย่างน้อย 60 แท่งจึงจะเชื่อถือได้)
    // แก้บัค v2.185.0: ใช้ aggregateM1ToTimeframeCandles(m1Candles, tfMs) แทนชื่อฟังก์ชันที่ไม่มีอยู่จริง (15 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (Array.isArray(m1Candles) && m1Candles.length >= 60) {
      return {
        h4Candles: aggregateM1ToTimeframeCandles(m1Candles, 14_400_000),
        h1Candles: aggregateM1ToTimeframeCandles(m1Candles, 3_600_000),
        d1Candles: aggregateM1ToTimeframeCandles(m1Candles, 86_400_000),
        source: 'M1_AGG'
      };
    }
    return { h4Candles: [], h1Candles: [], d1Candles: [], source: 'NONE' };
  }

  /**
   * ดึงปฏิทินข่าวเศรษฐกิจรายสัปดาห์แบบ Non-Blocking ทุก 30 นาที (ใช้ร่วมกันทุกโหมด) (15 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
   */
  refreshEconomicCalendarIfNeeded() {
    if (!this.calendarCache || (Date.now() - Number(this.calendarCache.at || 0)) >= 1_800_000) {
      if (!this.calendarInFlight) {
        this.calendarInFlight = true;
        fetchEconomicCalendarEvents()
          .then((evs) => {
            this.calendarCache = { at: Date.now(), events: evs };
            this.onStateUpdate(this.getState());
          })
          .catch(() => {})
          .finally(() => { this.calendarInFlight = false; });
      }
    }
    // ดึง AI Market Intelligence (Sentiment + Long/Short + Fear&Greed) แบบประหยัดทรัพยากร ทุก 5 นาที ใช้จังหวะอัพเดตข่าวเดิม (28 ธ.ค. 2026) [RULE-17]
    if (this.fetchMarketIntel && (!this.marketIntelCache || (Date.now() - Number(this.marketIntelCache.at || 0)) >= 300_000)) {
      if (!this.marketIntelInFlight) {
        this.marketIntelInFlight = true;
        this.fetchMarketIntel()
          .then((res) => {
            if (res?.ok && res.intel) {
              this.marketIntelCache = { at: Date.now(), intel: res.intel };
              this.onStateUpdate(this.getState());
            }
          })
          .catch(() => {})
          .finally(() => { this.marketIntelInFlight = false; });
      }
    }
  }

  /**
   * คำนวณรอบเวลาสแกนที่เหมาะสม (1 วินาทีสำหรับ MT5_LOCAL และ >= 5 วินาทีสำหรับ PAPER เพื่อกัน Yahoo 429) (2 ธ.ค. ผู้ใช้สั่ง)
   */
  resolveEffectiveScanIntervalMs() {
    const requested = Math.max(1000, Math.min(60_000, Math.round(Number(this.loopIntervalOverrideMs ?? this.ledger?.scanIntervalMs ?? 1000))));
    // Engine ของ User บนเว็บมีพื้นรอบสแกนช้ากว่า เพื่อให้เครื่อง Server รับได้หลายคน (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
    if (this.ledger?.executionMode === 'MT5_LOCAL') return Math.max(this.minScanIntervalMs, requested);
    return Math.max(3000, this.minScanIntervalMs, requested);
  }

  scheduleNextScan(delayMs = null) {
    if (!this.loopActive || !this.ledger.autoEnabled) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const waitMs = Number.isFinite(delayMs) ? Math.max(250, delayMs) : this.resolveEffectiveScanIntervalMs();
    this.timer = setTimeout(async () => {
      this.timer = null;
      if (!this.loopActive || !this.ledger.autoEnabled) return;
      try {
        await this.scanAndTradeOnce();
      } catch {}
      // Reconcile ประวัติ MT5 ↔ D1 ทุก 5 นาที หรือทุก 1 นาทีถ้ายังมีไม้ค้างส่ง (ไม่บล็อก Loop) (16 ธ.ค. 2026 ผู้ใช้สั่ง)
      if (typeof this.reconcileMt5HistoryToCloud === 'function' && Date.now() - Number(this.lastReconcileAt || 0) > (this.reconcilePending > 0 ? 60_000 : 300_000)) {
        this.lastReconcileAt = Date.now();
        this.reconcileMt5HistoryToCloud().catch((err) => {
          this.pushActivity('MT5_RECONCILE', 'SYSTEM', `ซิงก์ประวัติ MT5 → D1 ไม่สำเร็จ: ${err?.message || err}`);
        });
      }
      if (this.loopActive && this.ledger.autoEnabled) {
        this.scheduleNextScan();
      }
    }, waitMs);
  }

  /** อยู่หมวดจัดการ Order หรือไม่ (บอทต้องไม่เปิด/แก้/ปิดไม้ใดๆ) (11 ธ.ค. 2026 ผู้ใช้สั่ง) */
  isOrderManagerCategory() {
    return this.ledger?.tradingCategory === 'ORDER_MANAGER';
  }

  /**
   * สลับหมวดหน้าเทรด AUTO ↔ ORDER_MANAGER (11 ธ.ค. 2026 ผู้ใช้สั่ง)
   * - เข้า ORDER_MANAGER: หยุด Loop ทันทีแต่คง autoEnabled เดิมไว้ เพื่อกลับมาเทรดต่อได้เมื่อสลับกลับ
   * - กลับ AUTO: เริ่ม Loop ใหม่ถ้าเดิมเปิด Auto ไว้และสิทธิ์ Cloud ยังใช้ได้
   * บันทึกลง ledger.json เพื่อให้เปิดโปรแกรมใหม่ก็ยังอยู่หมวดเดิม (บอทไม่เผลอกลับมาเทรดเอง) [RULE-19]
   */
  async setTradingCategory(category) {
    const next = String(category || '').toUpperCase() === 'ORDER_MANAGER' ? 'ORDER_MANAGER' : 'AUTO';
    const prev = this.isOrderManagerCategory() ? 'ORDER_MANAGER' : 'AUTO';
    this.ledger.tradingCategory = next;
    if (next === 'ORDER_MANAGER') {
      this.stopLoop({ preserveAutoEnabled: true });
      if (prev !== next) this.pushActivity('CATEGORY_ORDER_MANAGER', 'SYSTEM', 'สลับเป็นหมวดจัดการ Order: หยุดบอท Auto (ไม่เปิด/แก้/ปิดไม้เอง)');
    } else {
      if (prev !== next) this.pushActivity('CATEGORY_AUTO', 'SYSTEM', 'สลับกลับหมวด Auto: บอทกลับมาสแกนและเทรดตามปกติ');
      if (this.ledger.autoEnabled && this.isAuthorizedFn()) this.startLoop();
    }
    await this.saveLedger().catch(() => {});
    this.onStateUpdate(this.getState());
    return this.getState();
  }

  startLoop(intervalMs = null) {
    // หมวดจัดการ Order: ห้ามเริ่ม Loop เด็ดขาด (รวมกรณี Heartbeat/Auth กลับมาแล้วพยายาม Auto-Resume) (11 ธ.ค. 2026)
    if (this.isOrderManagerCategory()) {
      this.onStateUpdate(this.getState());
      return;
    }
    if (this.loopActive) return;
    this.loopIntervalOverrideMs = Number.isFinite(intervalMs) ? Number(intervalMs) : null;
    this.loopActive = true;
    this.scanAbortRequested = false;
    this.liveViewPositions = null;
    this.ledger.autoEnabled = true;
    // รีเซ็ตยอดขาดทุนสะสมของ Session ปัจจุบันทุกครั้งที่เริ่ม Auto-Trade เพื่อไม่ให้ยอดเก่าค้างล็อกบอททั้งวัน (8 ธ.ค. 2026)
    this.sessionRealizedPnlUsd = 0;
    this.sessionDdLockUntilMs = 0;
    this.saveLedger().catch(() => {});
    // สแกนรอบแรกทันทีหลังเปิดโปรแกรม 1.5 วินาที แล้ววนซ้ำแบบ Chained setTimeout (2 ธ.ค. ผู้ใช้สั่ง)
    this.scheduleNextScan(1500);
    this.onStateUpdate(this.getState());
  }

  stopLoop({ preserveAutoEnabled = false } = {}) {
    this.loopActive = false;
    // สั่งให้รอบ Scan ที่กำลังวิ่งค้างอยู่หยุดก่อนถึงจุดส่งคำสั่งเทรด (16 ธ.ค. 2026 ผู้ใช้สั่ง)
    this.scanAbortRequested = Boolean(this.scanning);
    this.loopIntervalOverrideMs = null;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!preserveAutoEnabled) {
      this.ledger.autoEnabled = false;
      this.saveLedger().catch(() => {});
    }
    this.onStateUpdate(this.getState());
  }

  /**
   * บันทึกเคส Slippage หรือการปิด Soft Pre-SL แยกเป็นรายเคสลง ~/.telmenty/trading/slippage-cases.jsonl (5 ธ.ค. ผู้ใช้สั่ง)
   */
  recordSlippageCase(caseObj) {
    if (!caseObj || !this.dataDir) return null;
    const rec = {
      ts: new Date().toISOString(),
      ...caseObj
    };
    try {
      const fsSync = require('node:fs');
      const tradingDir = path.join(this.dataDir, 'trading');
      const logPath = path.join(tradingDir, 'slippage-cases.jsonl');
      fsSync.mkdirSync(tradingDir, { recursive: true });
      fsSync.appendFileSync(logPath, `${JSON.stringify(rec)}\n`, 'utf8');
    } catch {
      // ignore file append failure
    }
    return rec;
  }

  /**
   * อ่านประวัติเคส Slippage ล่าสุดเรียงจากใหม่ไปเก่า
   */
  getSlippageCases(limit = 100) {
    try {
      const fsSync = require('node:fs');
      const logPath = path.join(this.dataDir, 'trading', 'slippage-cases.jsonl');
      if (!fsSync.existsSync(logPath)) return [];
      const lines = fsSync.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean);
      return lines
        .slice(-Math.max(1, Number(limit || 100)))
        .reverse()
        .map((line) => {
          try { return JSON.parse(line); } catch { return null; }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  /**
   * บันทึกประวัติทุก Order (แพ้/ชนะ) ขึ้น Cloud D1 (agent_trade_orders) อย่างเดียว ไม่เก็บไฟล์ซ้ำในเครื่อง (7 ธ.ค. 2026 ผู้ใช้สั่ง)
   */
  recordTradeOrderJournal(closed) {
    if (!closed || !closed.marketId) return null;
    const marketId = String(closed.marketId || 'UNKNOWN').toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    const pnlUsd = Number(closed.pnlUsd || 0);
    const openedMs = Date.parse(closed.openedAt || '') || Date.now();
    const closedMs = Date.parse(closed.closedAt || '') || Date.now();
    const latestSnap = this.ledger?.latestAnalyses?.[marketId] || {};
    const planUsed = closed.planUsed || latestSnap.activePlan || 'UNKNOWN';
    const zoneStatus = closed.zoneStatus || latestSnap.zoneStatus || '';
    const reasons = Array.isArray(closed.reasons) ? closed.reasons : (Array.isArray(latestSnap.reasons) ? latestSnap.reasons : []);
    const strategyPrinciple = closed.strategyPrinciple || `${planUsed}${zoneStatus ? ` (${zoneStatus})` : ''}${reasons[0] ? ` • ${reasons[0]}` : ''}`;

    const entry = {
      id: closed.id || `ord_${marketId}_${Date.now()}`,
      marketId,
      side: closed.side || 'BUY',
      executionMode: closed.executionMode || this.ledger?.executionMode || 'PAPER',
      planUsed,
      zoneStatus,
      strategyPrinciple,
      compositeScore: Number(closed.score ?? latestSnap.compositeScore ?? 50),
      trendScore: Number(closed.trendScore ?? latestSnap.trendScore ?? 50),
      momentumScore: Number(closed.momentumScore ?? latestSnap.momentumScore ?? 50),
      newsScore: Number(closed.newsScore ?? latestSnap.newsScore ?? 50),
      winProbability: Number(closed.probability ?? latestSnap.winProbability ?? 50),
      rsi14: Number(closed.rsi14 ?? latestSnap.rsi14 ?? 50),
      macdHist: Number(closed.macdHist ?? latestSnap.macdHist ?? 0),
      ema20: Number(closed.ema20 ?? latestSnap.ema20 ?? 0),
      ema50: Number(closed.ema50 ?? latestSnap.ema50 ?? 0),
      entryPrice: Number(closed.entryPrice || 0),
      exitPrice: Number(closed.exitPrice || 0),
      stopLoss: Number(closed.stopLoss || 0),
      takeProfit: Number(closed.takeProfit || 0),
      lot: Number(closed.lot || 0.01),
      pnlUsd,
      outcome: pnlUsd >= 0 ? 'WIN' : 'LOSS',
      closeReason: closed.closeReason || 'CLOSED',
      // แนบผลเทียบมุมมอง AI ณ ตอนปิดไม้ลงคอลัมน์ reasons_json ของตาราง agent_trade_orders (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-25]
      reasons: [
        ...(Array.isArray(reasons) ? reasons : []),
        buildAiComparisonTag(this.aiDisplay?.[marketId], closed.side, 'EXIT')
      ],
      openedAt: closed.openedAt || new Date(openedMs).toISOString(),
      closedAt: closed.closedAt || new Date(closedMs).toISOString(),
      durationSec: Math.max(0, Math.round((closedMs - openedMs) / 1000)),
      // Telemetry เชิงลึกระหว่างถือไม้ (ตาราง agent_trade_orders) สำหรับวิเคราะห์และลดการโดน SL บ่อย (15 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-25]
      mfePoints: Number(closed.mfePoints || 0),
      maePoints: Number(closed.maePoints || 0),
      atrM1AtEntry: Number(closed.atrM1AtEntry ?? closed.atr14 ?? 0),
      spreadAtEntry: Number(closed.spreadAtEntry || 0),
      htfTrendM5: String(closed.htfTrendM5 || 'SIDEWAY'),
      slTrailCount: Number(closed.slTrailCount || 0),
      beReached: Boolean(closed.breakEvenActivated || closed.beReached),
      // ภาพกราฟย่อให้หน้าเว็บเปิด Popup ดูย้อนหลัง (ตาราง agent_trade_orders คอลัมน์ chart_json) (18 ธ.ค. 2026 ผู้ใช้สั่ง)
      chartJson: buildOrderChartJson({ candles: this.runtimeCandles?.[marketId] || [], entryRows: closed.entryRows, openedMs, closedMs, srLines: closed.srLines, srManaged: closed.srManaged })
    };

    // หลังโดน SL ขาดทุน ให้พักคู่เงินนั้น 3 นาที (180s) ป้องกันยิงไม้ใหม่ซ้ำเข้าแท่งเดิมทันที (15 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (pnlUsd < 0 && /SL|STOP_LOSS|STOP_OUT/i.test(String(closed.closeReason || ''))) {
      if (!this.m1SlCooldownUntil) this.m1SlCooldownUntil = {};
      this.m1SlCooldownUntil[marketId] = Date.now() + 180_000;
    }

    // อัปเดต Per-Market Recovery Loss Ledger (สะสมขาดทุนเฉพาะตลาด + ล้างเมื่อได้เงินคืนครบ) และบันทึกลง ~/.telmenty (15 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-19][RULE-25]
    if (!this.ledger.recoveryLedger || typeof this.ledger.recoveryLedger !== 'object') {
      this.ledger.recoveryLedger = {};
    }
    updateRecoveryLedgerOnClose(this.ledger.recoveryLedger, {
      marketId,
      pnlUsd,
      closeReason: closed.closeReason || '',
      isRecoveryOrder: Boolean(closed.isRecoveryOrder),
      side: closed.side || 'BUY',
      lot: Number(closed.lot || 0.01),
      stopLoss: Number(closed.stopLoss || 0)
    });
    this.saveRecoveryLedgerFile();

    // หากไม้หลักปิดกำไร (ไม่โดน SL) และมี Pending Stop-Reverse ค้างบน MT5 ให้ยกเลิกทันทีเพื่อไม่ให้เปิดไม้สวนซ้ำ
    if (pnlUsd >= 0 && closed.slReversePending?.ticket && this.ledger?.executionMode === 'MT5_LOCAL') {
      const pendingTicket = closed.slReversePending.ticket;
      // ต้องใช้ Auth ของโปรไฟล์นี้เอง ไม่เช่นนั้นคำสั่งยกเลิกจะวิ่งไป Daemon ของบัญชีหลัก (16 ธ.ค. 2026 ผู้ใช้สั่ง)
      Promise.resolve(this.getMt5Auth())
        .then((auth) => cancelMt5PendingOrder(pendingTicket, auth || {}))
        .catch(() => {});
    }

    if (typeof this.pushCloudTradeOrder === 'function') {
      this.deliverTradeOrder(entry).catch(() => {});
    }
    return entry;
  }

  /**
   * บันทึก Per-Market Recovery Loss Ledger ลง ~/.telmenty/recovery-ledger.json เพื่อคงยอดขาดทุนรอแก้ข้ามการรีสตาร์ท (15 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-19]
   */
  saveRecoveryLedgerFile() {
    try {
      // แยกไฟล์ต่อหน้าเทรด (บัญชีหลัก dataDir = ~/.telmenty จึงเป็นไฟล์เดิม)
      const dir = this.dataDir || path.join(os.homedir(), '.telmenty');
      writeJsonAtomicSync(path.join(dir, 'recovery-ledger.json'), {
        updatedAt: new Date().toISOString(),
        markets: this.ledger?.recoveryLedger || {}
      });
    } catch {
      // ไม่ให้การเขียนไฟล์สำรองขัดจังหวะลูปเทรด
    }
  }

  /**
   * อ่านประวัติทุก Order แยกตามคู่เงินจาก Cloud D1 (agent_trade_orders) (7 ธ.ค. 2026 ผู้ใช้สั่ง)
   */
  async getTradeJournalByMarket({ marketId = '', limit = 200 } = {}) {
    const result = { ok: true, byMarket: {}, summary: {} };
    if (typeof this.fetchCloudTradeOrders !== 'function') return result;
    try {
      const res = await this.fetchCloudTradeOrders({ marketId, limit });
      const byMarket = res?.byMarket && typeof res.byMarket === 'object' ? res.byMarket : {};
      for (const [mId, orders] of Object.entries(byMarket)) {
        const list = Array.isArray(orders) ? orders : [];
        const wins = list.filter((o) => o.outcome === 'WIN').length;
        const losses = list.filter((o) => o.outcome === 'LOSS').length;
        const netPnlUsd = Number(list.reduce((s, o) => s + Number(o.pnlUsd || 0), 0).toFixed(2));
        result.byMarket[mId] = list;
        result.summary[mId] = { total: list.length, wins, losses, netPnlUsd };
      }
    } catch {
      // ignore
    }
    return result;
  }

  /**
   * ดึงราคาปิดจริง + กำไรสุทธิจริง (profit + swap + commission) จาก MT5 Deal หลังสั่งปิดไม้เอง (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-25]
   * ปัญหาเดิม: PROFIT_PROTECT_GUARD / PEAK_RETRACE / RECOVERY_BREAKEVEN ปิดไม้แล้วคำนวณกำไรเองจากราคา Bid/Ask ที่เห็น
   *            → ไม่หัก commission/swap, ฝั่ง SELL ใช้ราคาปิดผิดข้าง (ไม่คิด Spread) ทำให้ยอด D1 (agent_trade_orders.pnl_usd)
   *            ไม่ตรงกับ MT5 History จริง
   * แก้ไข: รอ Deal ถูกบันทึก (Retry 4 ครั้ง) แล้วส่ง exactPnlUsd เข้า closePositionRecord; ถ้าดึงไม่ได้ค่อย Fallback ประมาณการ
   */
  async resolveMt5CloseFill(pos, fallbackPrice, mt5Auth) {
    const out = { exitPx: Number(fallbackPrice), exactPnl: null };
    if (!pos?.mt5Ticket) return out;
    for (let i = 0; i < 4; i += 1) {
      const info = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
      if (info?.ok && info.closed !== false && Number(info.closePrice) > 0 && Number.isFinite(Number(info.netProfit))) {
        out.exitPx = Number(info.closePrice);
        out.exactPnl = Number(info.netProfit);
        return out;
      }
      await new Promise((r) => setTimeout(r, 250 * (i + 1)));
    }
    return out;
  }

  /**
   * บันทึกไม้ใน Ledger ที่ MT5 ปิดไปแล้วขณะบอทไม่ได้วนรอบ (ใช้กับ Hub ก่อนลบโปรไฟล์ผู้เล่น) (18 ธ.ค. 2026 ผู้ใช้สั่ง)
   * บันทึกเฉพาะไม้ที่ MT5 ยืนยันราคาปิดจริง ไม้ที่ยืนยันไม่ได้คงไว้ใน Ledger ตามเดิม
   * @returns {Promise<number>} จำนวนไม้ที่บันทึก
   */
  async recordClosedBrokerPositions(openTickets = [], mt5Auth = {}) {
    const stillOpen = new Set((Array.isArray(openTickets) ? openTickets : []).map(Number));
    let recorded = 0;
    for (const pos of [...(this.ledger.openPositions || [])]) {
      if (!pos.mt5Ticket || stillOpen.has(Number(pos.mt5Ticket))) continue;
      const info = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
      if (!(info?.ok && info.closed !== false && Number(info.closePrice) > 0)) continue;
      const reason = info.dealReason === 'TP' ? 'MT5_TP_HIT'
        : info.dealReason === 'SL' ? 'MT5_SL_HIT'
          : info.dealReason === 'STOP_OUT' ? 'MT5_STOP_OUT' : 'MANUAL_CLOSE';
      this.ledger.openPositions = this.ledger.openPositions.filter((p) => p.id !== pos.id);
      this.closePositionRecord(pos, Number(info.closePrice), reason, {
        exactPnlUsd: Number.isFinite(Number(info.netProfit)) ? Number(info.netProfit) : null
      });
      recorded += 1;
    }
    if (recorded) await this.saveLedger().catch(() => {});
    return recorded;
  }

  closePositionRecord(pos, exitPrice, reason, { exactPnlUsd = null } = {}) {
    // กันบันทึกปิดออเดอร์ซ้ำซ้อน (เช่น PROFIT_PROTECT_GUARD_CLOSE แล้ว MT5_CLOSED_SYNC ยิงซ้ำใน 20 วินาที) สำหรับตาราง agent_trade_orders และ agent_brain_buckets (28 ธ.ค. 2026 รอบที่ 10) [RULE-17, RULE-25]
    if (!this._closedPosKeys) this._closedPosKeys = new Set();
    const idKey = pos?.id ? `id:${pos.id}` : '';
    const tkKey = pos?.mt5Ticket ? `tk:${Number(pos.mt5Ticket)}` : '';
    if ((idKey && this._closedPosKeys.has(idKey)) || (tkKey && this._closedPosKeys.has(tkKey))) {
      return (this.ledger.closedTrades || []).find((t) => (pos?.id && t.id === pos.id) || (pos?.mt5Ticket && Number(t.mt5Ticket) === Number(pos.mt5Ticket))) || null;
    }
    if (idKey) this._closedPosKeys.add(idKey);
    if (tkKey) this._closedPosKeys.add(tkKey);
    if (this._closedPosKeys.size > 400) {
      const first = this._closedPosKeys.values().next().value;
      if (first) this._closedPosKeys.delete(first);
    }
    const diff = pos.side === 'BUY' ? exitPrice - pos.entryPrice : pos.entryPrice - exitPrice;
    const pnlUsd = (exactPnlUsd !== null && Number.isFinite(Number(exactPnlUsd)))
      ? Number(Number(exactPnlUsd).toFixed(2))
      : Number((diff * pos.units).toFixed(2));
    this.ledger.balanceUsd = Number((this.ledger.balanceUsd + pnlUsd).toFixed(2));
    this.ledger.totalPnlUsd = Number((this.ledger.totalPnlUsd + pnlUsd).toFixed(2));
    if (pnlUsd >= 0) this.ledger.wins += 1;
    else this.ledger.losses += 1;
    // รอบกู้ขาดทุนของกฎ BTC แยกจากหนี้รวมของกลยุทธ์อื่น (20 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
    if (pos.planUsed === BREAKOUT_PLAN_ID) {
      const cycleState = settleCycle(this.breakoutStateOf(pos.marketId), pnlUsd);
      if (this.ledger.levelWaitEnabled === false) cycleState.wait = false;
    }
    // นับหนี้ขาดทุนสะสมและหักลบเมื่อชนะ เพื่อใช้คุม Recovery-Gated Trailing (6 ธ.ค. 2026 ผู้ใช้สั่ง)
    const curDebt = Math.max(0, Number(this.ledger.lossDebtUsd || 0));
    if (pnlUsd < 0) {
      this.ledger.lossDebtUsd = Number((curDebt + Math.abs(pnlUsd)).toFixed(2));
    } else if (pnlUsd > 0) {
      this.ledger.lossDebtUsd = Number(Math.max(0, curDebt - pnlUsd).toFixed(2));
    }

    if (this.ledger.balanceUsd > this.ledger.peakBalanceUsd) {
      this.ledger.peakBalanceUsd = this.ledger.balanceUsd;
    }
    const dd = this.ledger.peakBalanceUsd > 0
      ? ((this.ledger.peakBalanceUsd - this.ledger.balanceUsd) / this.ledger.peakBalanceUsd) * 100
      : 0;
    if (dd > this.ledger.maxDrawdownPct) {
      this.ledger.maxDrawdownPct = Number(dd.toFixed(2));
    }

    const exitSlip = detectSlippageAnomaly({ kind: 'EXIT', pos, price: exitPrice, reason });
    const closed = {
      ...pos,
      planUsed: pos.planUsed || this.ledger.activePlans?.[pos.marketId] || TRADING_PLANS.PLAN_A_FRACTALS,
      exitPrice,
      pnlUsd,
      closeReason: reason,
      slippageOvershoot: exitSlip ? exitSlip.overshootPrice : 0,
      closedAt: new Date().toISOString()
    };
    // โหมดเงากฎ SL ทอง: เทียบผลจริงกับผลเงา และถอด slShadow ออกก่อนบันทึกประวัติ/ส่งขึ้น Cloud (17 ธ.ค. 2026 ผู้ใช้สั่ง)
    try { goldSlShadow.finalize(this.ledger, closed, path.join(path.dirname(this.ledgerPath), 'gold-sl-shadow.jsonl')); } catch { delete closed.slShadow; }
    this.ledger.closedTrades.unshift(closed);
    this.ledger.closedTrades = this.ledger.closedTrades.slice(0, 100);
    this.recordTradeExperience(closed);
    this.recordTradeOrderJournal(closed);
    if (exitSlip) {
      this.recordSlippageCase({ ...exitSlip, pnlUsd });
      this.pushActivity(
        'SLIPPAGE_SL',
        pos.marketId,
        `Slippage พ้น SL: ${pos.side} SL=${pos.stopLoss} ปิดจริง=${exitPrice} (ลื่น ${exitSlip.overshootPrice}) [${reason}]`
      );
    }
    if (pnlUsd < 0 || reason === 'SIGNAL_REVERSAL_CLOSE') {
      if (!this.lastLossCooldownUntil) this.lastLossCooldownUntil = {};
      if (!this.lastLossDirection) this.lastLossDirection = {};
      // พัก 90 วินาทีหลังแพ้เพื่อลด Overtrading/เสีย Spread ฟรี (8 ธ.ค. 2026 ผู้ใช้สั่ง)
      this.lastLossCooldownUntil[pos.marketId] = Date.now() + 90_000;
      if (pnlUsd < 0) {
        this.lastLossDirection[pos.marketId] = { side: pos.side, untilMs: Date.now() + 180_000 };
        // โหมดลงตรงกันข้ามชั่วคราวหลังปิดติดลบ: แพ้ BUY -> รอบหน้าออก SELL, ถ้าแพ้ SELL -> สลับกลับ BUY (9 ธ.ค. 2026 ผู้ใช้สั่ง)
        if (!this.tempReverseByMarket) this.tempReverseByMarket = {};
        this.tempReverseByMarket[pos.marketId] = {
          side: pos.side === 'BUY' ? 'SELL' : 'BUY',
          fromLossSide: pos.side,
          at: Date.now()
        };
      }
    } else if (pnlUsd >= 0 && this.tempReverseByMarket?.[pos.marketId]) {
      // ปิดกำไรแล้ว -> ยกเลิกโหมดสลับฝั่งชั่วคราว กลับสู่การวิเคราะห์ปกติ (9 ธ.ค. 2026)
      delete this.tempReverseByMarket[pos.marketId];
    }
    // สะสม PnL รายวันและราย Session เพื่อใช้ Session Drawdown Circuit Breaker (-5% ต่อรอบการรัน) (8 ธ.ค. 2026)
    const todayKey = new Date().toISOString().slice(0, 10);
    if (!this.ledger.dailyPnlTracker || this.ledger.dailyPnlTracker.dateStr !== todayKey) {
      this.ledger.dailyPnlTracker = { dateStr: todayKey, realizedPnlUsd: 0 };
      this.sessionRealizedPnlUsd = 0;
      this.sessionDdLockUntilMs = 0;
    }
    this.ledger.dailyPnlTracker.realizedPnlUsd = Number((Number(this.ledger.dailyPnlTracker.realizedPnlUsd || 0) + pnlUsd).toFixed(2));
    this.sessionRealizedPnlUsd = Number((Number(this.sessionRealizedPnlUsd || 0) + pnlUsd).toFixed(2));
    const modeTag = pos.mt5Ticket ? `MT5 #${pos.mt5Ticket}` : (pos.executionMode || 'PAPER');
    this.pushActivity(
      'CLOSE',
      pos.marketId,
      `ปิด ${pos.side} [${modeTag}] @ ${exitPrice} (${reason}) P&L: ${pnlUsd >= 0 ? '+' : ''}${pnlUsd}`
    );
    return closed;
  }

  /**
   * ผู้ใช้กดปิดไม้เอง: ลบออกจากรายการเมื่อ MT5 ปิดให้จริงเท่านั้น และยกเลิก Stop Order สวนทางของไม้นั้นด้วย
   * ระหว่างปิดจะรอรอบสแกนที่ค้างอยู่ให้จบ ไม่งั้นรอบสแกนเขียนไม้เดิมกลับเข้ามา (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
   */
  async manualClosePosition(positionId) {
    this.manualCloseBusy = Number(this.manualCloseBusy || 0) + 1;
    try {
      if (this.scanning) this.scanAbortRequested = true;
      for (let i = 0; this.scanning && i < 240; i += 1) await new Promise((r) => setTimeout(r, 250));
      if (this.scanning) return { ok: false, error: 'บอทกำลังรอ MT5 ตอบอยู่ กรุณากดปิดอีกครั้ง' };
      const pos = this.ledger.openPositions.find((p) => p.id === positionId);
      if (!pos) return { ok: false, error: 'ไม่พบ Position ที่ระบุ (อาจปิดไปแล้ว)', state: this.getState() };
      let exitPx = this.ledger.latestAnalyses?.[pos.marketId]?.price || pos.entryPrice;
      let exactPnl = null;
      if (pos.mt5Ticket) {
        const mt5Auth = this.ledger.executionMode === 'MT5_LOCAL' ? await this.getMt5Auth().catch(() => ({})) : {};
        const res = await closeMt5Position(pos.mt5Ticket, mt5Auth || {})
          .catch((err) => ({ ok: false, error: err?.message }));
        if (!res?.ok && res?.code !== 'POSITION_NOT_FOUND') {
          const reason = String(res?.error || res?.code || 'MT5 ไม่ตอบ');
          this.pushActivity('MT5_ERROR', pos.marketId, `ปิดไม้ #${pos.mt5Ticket} ไม่สำเร็จ: ${reason}`);
          this.onStateUpdate(this.getState());
          return { ok: false, error: `MT5 ปิดไม้ #${pos.mt5Ticket} ไม่สำเร็จ: ${reason}`, state: this.getState() };
        }
        const fill = await this.resolveMt5CloseFill(pos, exitPx, mt5Auth);
        exitPx = fill.exitPx;
        exactPnl = fill.exactPnl;
        const stopTicket = Number(pos.slReversePending?.ticket || 0);
        if (stopTicket > 0) {
          const cRes = await cancelMt5PendingOrder(stopTicket, mt5Auth || {}).catch(() => ({ ok: false }));
          if (!cRes?.ok) this.pushActivity('MT5_ERROR', pos.marketId, `ปิดไม้แล้ว แต่ยกเลิก Stop Order สวนทาง #${stopTicket} ไม่สำเร็จ กรุณาตรวจใน MT5`);
        }
      }
      this.ledger.openPositions = this.ledger.openPositions.filter((p) => p.id !== positionId);
      const closed = this.closePositionRecord(pos, exitPx, 'MANUAL_CLOSE', { exactPnlUsd: exactPnl });
      await this.saveLedger();
      this.onStateUpdate(this.getState());
      return { ok: true, closed, state: this.getState() };
    } finally {
      this.manualCloseBusy -= 1;
    }
  }

  /**
   * ปิดไม้ที่เปิดอยู่และยกเลิก Pending Orders ทั้งหมด (ใช้เมื่อผู้ใช้ยืนยันปิดไม้ก่อนออกจากโปรแกรม) (9 ธ.ค. 2026)
   */
  async closeAllPositionsAndPending({ reason = 'USER_EXIT_CLOSE_ALL' } = {}) {
    const mt5Auth = this.ledger.executionMode === 'MT5_LOCAL' ? await this.getMt5Auth().catch(() => ({})) : {};
    const openList = [...(this.ledger.openPositions || [])];
    const pendingList = [...(this.ledger.pendingOrders || [])];
    const closedRecords = [];
    let closedCount = 0;
    let canceledPendingCount = 0;

    for (const pos of openList) {
      if (pos.mt5Ticket && this.ledger.executionMode === 'MT5_LOCAL') {
        await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => {});
      }
      const curPrice = this.ledger.latestAnalyses?.[pos.marketId]?.price || pos.entryPrice;
      const exactPnl = (pos.executionMode === 'MT5_LOCAL' && Number.isFinite(Number(pos.mt5Profit)))
        ? Number(pos.mt5Profit)
        : null;
      const rec = this.closePositionRecord(pos, curPrice, reason, { exactPnlUsd: exactPnl });
      if (rec) closedRecords.push(rec);
      closedCount += 1;
    }
    this.ledger.openPositions = [];

    for (const pd of pendingList) {
      if (pd.mt5Ticket && this.ledger.executionMode === 'MT5_LOCAL') {
        await cancelMt5PendingOrder(pd.mt5Ticket, mt5Auth || {}).catch(() => {});
      }
      canceledPendingCount += 1;
    }
    this.ledger.pendingOrders = [];

    if (closedCount > 0 || canceledPendingCount > 0) {
      this.pushActivity('EXIT_CLOSE_ALL', 'SYSTEM', `ปิดไม้ทั้งหมด (${closedCount} ออเดอร์ / ยกเลิก ${canceledPendingCount} Pending)`);
      await this.saveLedger().catch(() => {});
      this.onStateUpdate(this.getState());
    }
    return { ok: true, closedCount, canceledPendingCount, closedRecords };
  }

  /**
   * หลังปิดรวบทั้งพอร์ต (Peak Trailing / TP Cascade): ตรวจทุกไม้ที่เพิ่งปิดไป (9 ธ.ค. 2026 ผู้ใช้สั่ง)
   * - ไม้/คู่เงินไหนปิดเป็นบวก (>= 0) -> ถูกทางแล้ว ไม่ต้องออกไม้ทันที รอจังหวะตาม AI ปกติ
   * - ไม้/คู่เงินไหนปิดขาดทุน (< 0) -> ออกไม้สวนทิศทางตรงข้ามทันที จนกว่าการปิดรวบรอบต่อไปจะปิดเป็นบวก
   */
  async reenterLosingAfterBasketClose(closedRecords = [], mt5Auth = {}) {
    const list = Array.isArray(closedRecords) ? closedRecords : [];
    if (list.length === 0) return { reversedCount: 0, skippedProfitCount: 0 };

    let reversedCount = 0;
    let skippedProfitCount = 0;
    for (const rec of list) {
      if (!rec || !rec.marketId) continue;
      if (Number(rec.pnlUsd || 0) >= 0) {
        if (this.tempReverseByMarket?.[rec.marketId]) {
          delete this.tempReverseByMarket[rec.marketId];
        }
        skippedProfitCount += 1;
        continue;
      }

      const marketId = rec.marketId;
      const spec = TRADING_MARKETS[marketId] || { decimals: 2, pipSize: 0.1 };
      const analysis = this.ledger.latestAnalyses?.[marketId] || {};
      const reverseSide = rec.side === 'BUY' ? 'SELL' : 'BUY';
      const lot = Math.max(0.01, Number(rec.lot || 0.01));
      const basePrice = Number(analysis.price || rec.exitPrice || rec.entryPrice);
      const slDist = Math.max(
        Math.abs(Number(rec.entryPrice || basePrice) - Number(rec.initialStopLoss || rec.stopLoss || basePrice)),
        Number(analysis.atr14 || 0) * 1.4,
        spec.pipSize * 15
      );
      const tpDist = Math.max(slDist * 2.0, spec.pipSize * 30);
      let entryPrice = Number(basePrice.toFixed(spec.decimals));
      let sl = Number((reverseSide === 'BUY' ? (entryPrice - slDist) : (entryPrice + slDist)).toFixed(spec.decimals));
      let tp = Number((reverseSide === 'BUY' ? (entryPrice + tpDist) : (entryPrice - tpDist)).toFixed(spec.decimals));
      let mt5Ticket = null;
      let brokerSymbol = rec.brokerSymbol || marketId;
      let canRecord = true;

      if (this.ledger.executionMode === 'MT5_LOCAL') {
        const mt5Res = await this.sendBotOrder({
          symbol: marketId,
          side: reverseSide,
          lot,
          sl,
          tp,
          ...mt5Auth
        }).catch((err) => ({ ok: false, error: err?.message }));
        if (mt5Res?.ok) {
          mt5Ticket = mt5Res.ticket;
          entryPrice = mt5Res.price || entryPrice;
          sl = mt5Res.sl || sl;
          tp = mt5Res.tp || tp;
          brokerSymbol = mt5Res.symbol || brokerSymbol;
        } else {
          canRecord = false;
          this.pushActivity('MT5_ERROR', marketId, `ออกไม้สวนหลังปิดรวบ (${reverseSide} ${lot} lot) ไม่สำเร็จ: ${mt5Res?.error || 'Unknown'}`);
        }
      }

      if (canRecord) {
        this.ledger.openPositions.push({
          id: `pos_${marketId}_brev_${Date.now()}_${reversedCount}`,
          marketId,
          brokerSymbol,
          mt5Ticket,
          executionMode: this.ledger.executionMode,
          timeframe: M5_ONLY_TIMEFRAME,
          planUsed: 'BASKET_LOSS_IMMEDIATE_REVERSE',
          side: reverseSide,
          lot,
          minProfitTarget: Number(rec.minProfitTarget || this.ledger.minProfitTarget || 100),
          entryPrice,
          initialStopLoss: sl,
          stopLoss: sl,
          takeProfit: tp,
          units: Number(rec.units || computePositionUnits(marketId, lot, Boolean(this.ledger.mt5Status?.isCent || this.ledger.accountCurrency === 'USC'))),
          trailingActivated: false,
          breakEvenActivated: false,
          openedAt: new Date().toISOString()
        });
        reversedCount += 1;
      }
    }

    if (reversedCount > 0) {
      this.pushActivity(
        'BASKET_LOSS_IMMEDIATE_REVERSE',
        'SYSTEM',
        `หลังปิดรวบ: พบไม้ติดลบ → ออกไม้สวนทันที ${reversedCount} ไม้ (ไม้บวก ${skippedProfitCount} ไม้รอจังหวะ AI ตามปกติ)`
      );
      await this.saveLedger().catch(() => {});
      this.onStateUpdate(this.getState());
    }
    return { reversedCount, skippedProfitCount };
  }

  /**
   * ปิดรวมไม้ที่ขาดทุนทุกไม้เมื่อขาดทุนรวมถึง -5% ของทุน และเปิดไม้สวนในคู่เงินเดิมเท่าจำนวนที่ปิดไป (9 ธ.ค. 2026 ผู้ใช้สั่ง)
   */
  async executeFivePctLossReverse(mt5Auth = {}) {
    const activeBalance = this.ledger.executionMode === 'MT5_LOCAL' && Number(this.ledger.mt5Status?.balance) > 0
      ? Number(this.ledger.mt5Status.balance)
      : Number(this.ledger.balanceUsd || 500);
    const evalRes = evaluateFivePctLossReverse({
      openPositions: this.ledger.openPositions || [],
      latestAnalyses: this.ledger.latestAnalyses || {},
      balance: activeBalance,
      lossTriggerPct: -5.0,
      gracePeriodMs: 0
    });
    if (!evalRes.triggered) return { triggered: false, closedCount: 0, reversedCount: 0 };

    const losingIds = new Set(evalRes.losingPositions.map((x) => x.pos.id));
    const keptPositions = (this.ledger.openPositions || []).filter((p) => !losingIds.has(p.id));
    this.ledger.openPositions = keptPositions;

    let closedCount = 0;
    let reversedCount = 0;
    for (const item of evalRes.losingPositions) {
      const pos = item.pos;
      if (pos.executionMode === 'MT5_LOCAL' && pos.mt5Ticket) {
        await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => {});
      }
      const exactPnl = (pos.executionMode === 'MT5_LOCAL' && Number.isFinite(Number(pos.mt5Profit))) ? Number(pos.mt5Profit) : null;
      this.closePositionRecord(pos, item.exitPrice, 'LOSS_5PCT_REVERSE_CLOSE', { exactPnlUsd: exactPnl });
      closedCount += 1;

      const marketId = pos.marketId;
      const spec = TRADING_MARKETS[marketId] || { decimals: 2, pipSize: 0.1 };
      const analysis = this.ledger.latestAnalyses?.[marketId] || {};
      const reverseSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
      const lot = Math.max(0.01, Number(pos.lot || 0.01));
      const basePrice = Number(analysis.price || item.exitPrice || pos.entryPrice);
      const slDist = Math.max(
        Math.abs(Number(pos.entryPrice || basePrice) - Number(pos.initialStopLoss || pos.stopLoss || basePrice)),
        Number(analysis.atr14 || 0) * 1.4,
        spec.pipSize * 15
      );
      const tpDist = Math.max(slDist * 2.0, spec.pipSize * 30);
      let entryPrice = Number(basePrice.toFixed(spec.decimals));
      let sl = Number((reverseSide === 'BUY' ? (entryPrice - slDist) : (entryPrice + slDist)).toFixed(spec.decimals));
      let tp = Number((reverseSide === 'BUY' ? (entryPrice + tpDist) : (entryPrice - tpDist)).toFixed(spec.decimals));
      let mt5Ticket = null;
      let brokerSymbol = pos.brokerSymbol || marketId;
      let canRecord = true;

      if (this.ledger.executionMode === 'MT5_LOCAL') {
        const mt5Res = await this.sendBotOrder({
          symbol: marketId,
          side: reverseSide,
          lot,
          sl,
          tp,
          ...mt5Auth
        }).catch((err) => ({ ok: false, error: err?.message }));
        if (mt5Res?.ok) {
          mt5Ticket = mt5Res.ticket;
          entryPrice = mt5Res.price || entryPrice;
          sl = mt5Res.sl || sl;
          tp = mt5Res.tp || tp;
          brokerSymbol = mt5Res.symbol || brokerSymbol;
        } else {
          canRecord = false;
          this.pushActivity('MT5_ERROR', marketId, `เปิดไม้สวน -5% (${reverseSide} ${lot} lot) ไม่สำเร็จ: ${mt5Res?.error || 'Unknown'}`);
        }
      }

      if (canRecord) {
        this.ledger.openPositions.push({
          ...pos,
          id: `pos_${marketId}_rev5_${Date.now()}_${reversedCount}`,
          brokerSymbol,
          mt5Ticket,
          side: reverseSide,
          lot,
          entryPrice,
          initialStopLoss: sl,
          stopLoss: sl,
          takeProfit: tp,
          planUsed: 'LOSS_5PCT_REVERSE_FLIP',
          trailingActivated: false,
          breakEvenActivated: false,
          openedAt: new Date().toISOString()
        });
        reversedCount += 1;
      }
    }

    this.portfolioPeakPnlUsd = 0;
    this.sessionDdLockUntilMs = 0;
    this.pushActivity(
      'LOSS_5PCT_REVERSE_FLIP',
      'SYSTEM',
      `ขาดทุนรวม ${evalRes.totalLosingPnlUsd} (${evalRes.losingPct}%) ถึง -5% → ปิดไม้ขาดทุน ${closedCount} ไม้ และเปิดไม้สวน ${reversedCount} ไม้ทันที`
    );
    await this.saveLedger().catch(() => {});
    this.onStateUpdate(this.getState());
    return { triggered: true, closedCount, reversedCount, losingPct: evalRes.losingPct };
  }

  async setExecutionMode(mode) {
    this.ledger.executionMode = mode === 'MT5_LOCAL' ? 'MT5_LOCAL' : 'PAPER';
    this.ledger.mode = this.ledger.executionMode === 'MT5_LOCAL' ? 'EXNESS_MT5_LOCAL' : 'PAPER_TRADING';
    if (this.ledger.executionMode === 'MT5_LOCAL') {
      await this.refreshMt5Health();
    }
    if (this.loopActive && this.ledger.autoEnabled) {
      this.scheduleNextScan();
    }
    await this.saveLedger();
    this.onStateUpdate(this.getState());
    return this.getState();
  }

  /**
   * สถานะการติดตั้งในเครื่อง (ไม่เกี่ยวกับการล็อกอิน) — หน้าที่ยังไม่กรอกบัญชีต้องไม่ขึ้นว่า Not Installed / Missing (16 ธ.ค. 2026 ผู้ใช้สั่ง)
   */
  async describeLocalMt5Install(auth) {
    const mt5Path = String(auth?.path || '');
    return {
      mt5Path,
      mt5Installed: Boolean(mt5Path && fsSync.existsSync(mt5Path)),
      pythonPkgInstalled: Boolean(await isMt5PythonPkgInstalled().catch(() => false))
    };
  }

  async refreshMt5Health({ allowLaunch = true } = {}) {
    const auth = await this.getMt5Auth().catch(() => ({}));
    // โปรไฟล์เสริมที่ยังไม่ได้กรอก Login/Password ต้องเป็น Offline เสมอ ห้ามไปเกาะสถานะ Online ของหน้าหลัก (16 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (auth?.profileId && auth.profileId !== 'default' && !String(auth.login || '').trim()) {
      this.ledger.mt5Status = {
        ok: false,
        connected: false,
        balance: 0,
        equity: 0,
        ...(await this.describeLocalMt5Install(auth)),
        error: 'ยังไม่ได้ตั้งค่าบัญชี MT5 (กรุณากรอก Login / Password / Server แล้วกด Save & Connect)',
        checkedAt: new Date().toISOString()
      };
      this.onStateUpdate(this.getState());
      return this.ledger.mt5Status;
    }
    const effectiveLaunch = Boolean(allowLaunch && auth?.autoLaunch !== false);
    const res = await checkMt5Status(auth, { allowLaunch: effectiveLaunch });
    this.ledger.mt5Status = { ...res, checkedAt: new Date().toISOString() };
    if (res.ok && (res.currency === 'USC' || res.currency === 'USD')) {
      this.ledger.accountCurrency = res.currency;
    }
    await this.saveLedger().catch(() => {});
    this.onStateUpdate(this.getState());
    return this.ledger.mt5Status;
  }

  async setAccountCurrency(currency) {
    this.ledger.accountCurrency = String(currency || 'USD').toUpperCase() === 'USC' ? 'USC' : 'USD';
    await this.saveLedger();
    this.onStateUpdate(this.getState());
    return this.getState();
  }

  /**
   * เปิด/ปิดคู่เงินที่ต้องการให้ AI Agent สแกนและออกออเดอร์ (5 ธ.ค. 2026 ผู้ใช้สั่ง)
   */
  /** คู่เงินที่เปิดไม้ใหม่ได้จริง = ที่ผู้ใช้เลือก ลบคู่ที่ Admin ปิด (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17] */
  tradableMarkets() {
    const blocked = new Set(this.ledger.blockedMarkets || []);
    return normalizeEnabledMarkets(this.ledger.enabledMarkets).filter((m) => !blocked.has(m));
  }

  /** Admin ปิดคู่เงินของ Hub: ไม่แก้รายการที่ผู้ใช้เลือกไว้ เปิดคืนแล้วกลับมาเทรดเอง ไม้ที่เปิดอยู่ยังดูแลต่อ */
  async setBlockedMarkets(markets = []) {
    const clean = (Array.isArray(markets) ? markets : []).map((m) => String(m).toUpperCase()).filter((m) => TRADING_MARKETS[m]);
    const before = this.tradableMarkets();
    this.ledger.blockedMarkets = clean;
    const after = new Set(this.tradableMarkets());
    const turnedOff = before.filter((m) => !after.has(m));
    if (turnedOff.length > 0 && this.ledger.executionMode === 'MT5_LOCAL') {
      const auth = (await this.getMt5Auth().catch(() => ({}))) || {};
      const snap = await getMt5Positions(auth).catch(() => null);
      if (snap?.ok) {
        for (const m of turnedOff) await this.cancelStaleStopOrdersForMarket(m, 0, auth, snap.pendingOrders || []);
      }
    }
    await this.saveLedger();
    this.onStateUpdate(this.getState());
    return this.getState();
  }

  async setEnabledMarkets(markets = []) {
    const clean = normalizeEnabledMarkets(markets);
    const turnedOff = normalizeEnabledMarkets(this.ledger.enabledMarkets).filter((m) => !clean.includes(m));
    this.ledger.enabledMarkets = clean;
    // ปิดคู่เงิน = Stop Order ที่บอทวางรอไว้ของคู่นั้นต้องหายด้วย ไม่งั้นมันเปิดไม้ใหม่เองทีหลัง แม้บอทหยุดอยู่ (17 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (turnedOff.length > 0 && this.ledger.executionMode === 'MT5_LOCAL') {
      const auth = (await this.getMt5Auth().catch(() => ({}))) || {};
      const snap = await getMt5Positions(auth).catch(() => null);
      if (snap?.ok) {
        for (const m of turnedOff) await this.cancelStaleStopOrdersForMarket(m, 0, auth, snap.pendingOrders || []);
      }
    }
    this.pushActivity(
      'MARKETS_FILTER_UPDATED',
      'SYSTEM',
      clean.length > 0
        ? `อัปเดตคู่เงินที่เปิดเทรด: ${clean.join(', ')}`
        : 'ปิดการเทรดชั่วคราวทุกคู่เงิน (ไม่ได้เลือกคู่เงินใด)'
    );
    await this.saveLedger();
    this.onStateUpdate(this.getState());
    return this.getState();
  }

  /**
   * ตั้งค่า Fractals Period และช่วงขนาด Lot (Min Lot – Max Lot) บนกรอบเวลา 5M (2 ธ.ค. ผู้ใช้สั่ง)
   */
  async setStrategyConfig({ lotSize, minLot, maxLot, fractalPeriod, minProfitTarget, scanIntervalMs, chaseGuard, slReverse, cloudGuard, srStop, peakRetrace, wedgeWait, trendLine, trendMode, inverseMode, bearSell, confirmClose, slTrail, aiPlan, peakClose, reverseFlip, levelWait, closeGuard, fullBar, microSr, wickSweep, breakout, m1Engulf, autoBrain, orderComment } = {}) {
    if (typeof orderComment === 'string') {
      // บันทึก Order Comment ประจำบัญชีลง .telmenty (ASCII สูงสุด 31 ตัวอักษรตามข้อกำหนด MT5) (29 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-19]
      this.ledger.orderComment = orderComment.replace(/[^\x20-\x7E]/g, '').trim().slice(0, 31);
    }
    if (typeof autoBrain === 'boolean') this.ledger.autoBrainEnabled = autoBrain;
    if (typeof peakRetrace === 'boolean') this.ledger.peakRetraceEnabled = peakRetrace;
    if (typeof breakout === 'boolean') this.ledger.breakoutEnabled = breakout;
    if (breakout === false) for (const a of Object.values(this.ledger.latestAnalyses || {})) { delete a.botStatus; delete a.botThinking; }
    // เจอทรงลิ่มให้รอหลุดเส้นเทรนก่อนเข้าไม้ (ปิดไว้เป็นค่าเริ่มต้น 22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
    if (typeof wedgeWait === 'boolean') this.ledger.wedgeWaitEnabled = wedgeWait;
    if (typeof trendLine === 'boolean') this.ledger.trendLineEnabled = trendLine;
    if (typeof trendMode === 'boolean') this.ledger.trendModeEnabled = trendMode;
    if (typeof inverseMode === 'boolean') this.ledger.inverseModeEnabled = inverseMode;
    if (typeof bearSell === 'boolean') this.ledger.bearSellEnabled = bearSell;
    if (typeof confirmClose === 'boolean') this.ledger.confirmCloseEnabled = confirmClose;
    if (typeof slTrail === 'boolean') this.ledger.slTrailEnabled = slTrail;
    if (typeof aiPlan === 'boolean') this.ledger.aiPlanEnabled = aiPlan;
    if (typeof fullBar === 'boolean') this.ledger.fullBarEnabled = fullBar;
    if (typeof microSr === 'boolean') this.ledger.microSrEnabled = microSr;
    if (typeof wickSweep === 'boolean') this.ledger.wickSweepEnabled = wickSweep;
    if (typeof m1Engulf === 'boolean') this.ledger.m1EngulfEnabled = m1Engulf;
    // กฎเดิมของแท่ง 5 นาที ปิดได้ทีละข้อ ไม่เคยตั้งค่า = เปิด (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-28]
    for (const [key, value] of Object.entries({ peakClose, reverseFlip, levelWait, closeGuard })) {
      if (typeof value === 'boolean') this.ledger[`${key}Enabled`] = value;
    }
    if (typeof srStop === 'boolean') this.ledger.srStopEnabled = srStop;
    if (typeof cloudGuard === 'boolean') this.ledger.cloudGuardEnabled = cloudGuard;
    if (typeof chaseGuard === 'boolean') this.ledger.chaseGuardEnabled = chaseGuard;
    if (typeof slReverse === 'boolean') {
      this.ledger.slReverseEnabled = slReverse;
      // ปิดสวิตช์ = ยกเลิก Stop Order สวนที่ค้างบน MT5 ทันที แม้บอทหยุดอยู่
      if (!slReverse) {
        for (const pos of this.ledger.openPositions || []) pos.slReversePending = null;
        if (this.ledger.executionMode === 'MT5_LOCAL') {
          const auth = (await this.getMt5Auth().catch(() => ({}))) || {};
          const snap = await getMt5Positions(auth).catch(() => null);
          if (snap?.ok) {
            for (const m of Object.keys(TRADING_MARKETS)) await this.cancelStaleStopOrdersForMarket(m, 0, auth, snap.pendingOrders || []);
          }
        }
      }
    }
    // บังคับใช้โหมดหลักเดียว M1_ENGULF_BOUNCE (14 ธ.ค. 2026 ผู้ใช้สั่งแทนที่ MTF_4H_1D_FOLLOW ทั้งหมด) [RULE-17]
    this.ledger.strategyMode = STRATEGY_MODE_M1_ENGULF_BOUNCE;
    const cleanMinLot = Math.max(0.01, Math.min(100, Number(minLot ?? this.ledger.minLot ?? 0.01)));
    const cleanMaxLot = Math.max(cleanMinLot, Math.min(100, Number(maxLot ?? this.ledger.maxLot ?? 1.0)));
    const rawLot = Number(lotSize ?? this.ledger.lotSize ?? cleanMinLot);
    const cleanLot = Math.max(cleanMinLot, Math.min(cleanMaxLot, Number.isFinite(rawLot) ? rawLot : cleanMinLot));
    const cleanPeriod = Math.max(1, Math.min(5, Math.round(Number(fractalPeriod ?? this.ledger.fractalPeriod ?? 2))));
    const cleanScanMs = Math.max(1000, Math.min(60_000, Math.round(Number(scanIntervalMs ?? this.ledger.scanIntervalMs ?? 1000))));
    const defaultTarget = Math.max(10, Math.round((cleanLot / 0.1) * 100));
    const cleanTarget = Number(minProfitTarget) > 0 ? Number(minProfitTarget) : defaultTarget;
    this.ledger.timeframe = M5_ONLY_TIMEFRAME;
    this.ledger.fractalPeriod = cleanPeriod;
    this.ledger.scanIntervalMs = cleanScanMs;
    this.loopIntervalOverrideMs = null;
    this.ledger.minLot = Number(cleanMinLot.toFixed(2));
    this.ledger.maxLot = Number(cleanMaxLot.toFixed(2));
    this.ledger.lotSize = Number(cleanLot.toFixed(2));
    this.ledger.minProfitTarget = Number(cleanTarget.toFixed(2));
    if (this.loopActive && this.ledger.autoEnabled) {
      this.scheduleNextScan();
    }
    await this.saveLedger();
    this.onStateUpdate(this.getState());
    return this.getState();
  }

  /**
   * รีเซ็ตเฉพาะอัตราชนะ (Win rate) = ล้างจำนวนชนะ/แพ้ เท่านั้น (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
   * ไม่แตะกฎและสถานะของบอท: breakoutState (โหมดรอแนว, ยอดขาดทุนสะสมที่ใช้กู้คืน), ไม้ที่เปิดอยู่, ประวัติไม้, ยอดเงิน, การตั้งค่า
   * (ต่างจาก resetLedger ที่สร้างบัญชีใหม่ทั้งก้อนและล้างทุกอย่างรวมถึงกฎ)
   */
  async resetWinRate() {
    this.ledger.wins = 0;
    this.ledger.losses = 0;
    await this.saveLedger();
    this.onStateUpdate(this.getState());
    return this.getState();
  }

  async resetLedger() {
    const wasRunning = Boolean(this.timer);
    this.ledger = createDefaultLedger();
    this.ledger.autoEnabled = wasRunning;
    await this.saveLedger();
    this.onStateUpdate(this.getState());
    return this.getState();
  }

  /**
   * เมื่อออกไม้ไม่ได้เพราะติดข้อจำกัดของ Broker (Margin/Max Orders/No Money):
   * ตัด Cutloss เรียงจากไม้ที่เสียหายน้อยที่สุดไปมากสุดจนครบ (ตัดไม้ทั้งหมด) แล้วยกเลิก Pending + รีเซ็ต Cooldown เพื่อเริ่มระบบใหม่ทันที (9 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
   */
  async executeBrokerLimitLeastDamageReset(mt5Auth = {}, triggerMarketId = 'SYSTEM', reasonMsg = '') {
    const ordered = sortPositionsLeastDamageFirst(this.ledger.openPositions || [], this.ledger.latestAnalyses || {});
    let closedCount = 0;
    for (const pos of ordered) {
      if (this.ledger.executionMode === 'MT5_LOCAL' && pos.mt5Ticket) {
        await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => {});
      }
      const exitPx = Number(this.ledger.latestAnalyses?.[pos.marketId]?.price || pos.entryPrice);
      this.closePositionRecord(pos, exitPx, 'BROKER_LIMIT_CUTLOSS_RESET');
      closedCount += 1;
    }
    this.ledger.openPositions = [];

    for (const pend of (this.ledger.pendingOrders || [])) {
      if (this.ledger.executionMode === 'MT5_LOCAL' && pend.mt5Ticket) {
        await cancelMt5PendingOrder(pend.mt5Ticket, mt5Auth || {}).catch(() => {});
      }
    }
    this.ledger.pendingOrders = [];

    // รีเซ็ต Cooldown และ Session DD เพื่อให้ระบบเริ่มเปิดรอบใหม่ได้ทันที
    this.lastEntryAtByMarket = {};
    this.lastLossCooldownUntil = {};
    this.lastLossDirection = {};
    this.sessionRealizedPnlUsd = 0;
    this.sessionDdLockUntilMs = 0;
    this.basketPeakPnlByMarket = {};
    this.pushActivity(
      'BROKER_LIMIT_CUTLOSS_RESET',
      triggerMarketId,
      `ติดข้อจำกัด Broker (${reasonMsg || 'Margin/Order Limit'}) → ตัด Cutloss เรียงจากเสียหายน้อยสุด ${closedCount} ไม้ และรีเซ็ตเริ่มระบบใหม่ทันที`
    );
    await this.saveLedger().catch(() => {});
    this.onStateUpdate(this.getState());
    return { ok: true, closedCount };
  }

  /**
   * โหลดค่าตั้งสูตร SL อิงเส้นราคาของ Order Manager จาก ~/.telmenty/order-manager/settings.json [RULE-19]
   * Cache 5 วินาทีเพื่อให้ใช้ค่าตั้งเดียวกับหน้าจัดการ Order โดยไม่เปิดไฟล์ถี่เกินไป (14 ธ.ค. 2026 ผู้ใช้สั่ง)
   */
  /**
   * กวาดลบ Pending Stop Order (BUY_STOP / SELL_STOP) ของคู่เงินเดียวกันที่ค้างเก่าหรือซ้ำซ้อนบน MT5
   * เพื่อบังคับให้ 1 คู่เงินมี Stop Order ค้างอยู่ไม่เกิน 1 ไม้ (keepTicket) เสมอ (v2.201.0 — 15 ธ.ค. 2026 ผู้ใช้สั่ง)
   */
  /** ไม้สวนที่ SL เปิดใช้เมื่อผู้ใช้กดเปิดเท่านั้น ค่าเริ่มต้นปิด เพราะคำสั่งรอไม่ผ่านตัวกรองจึงเกิดไม้ Sell ก้น/Buy ยอด (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17] */
  isSlReverseOn() {
    return SL_RECOVERY_CONFIG.enabled && this.ledger?.slReverseEnabled === true;
  }

  /** SL/TP ทองตามแนวรับต้านใช้เมื่อผู้ใช้กดเปิดเท่านั้น ค่าเริ่มต้นใช้ SL แบบเดิมเพราะพลาดแล้วเสียเบากว่า (19 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17] */
  isSrStopOn(marketId) {
    return this.ledger?.srStopEnabled === true && isSrStopMarket(marketId);
  }

  /** กฎแท่ง 5 นาทีเปิดทุกคู่เมื่อเปิดสวิตช์ breakout (21 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17] */
  /**
   * ก่อนตลาดปิด (ประจำวัน/สุดสัปดาห์): ปิดไม้ของบอทคู่นี้ ยกเลิก Pending และงดเข้าไม้ คืน true ขณะอยู่ในช่วงห้าม
   * ไม้ที่ผู้ใช้เปิดเองบน MT5 ไม่แตะ • ปิดไม่สำเร็จจะคงไว้และลองใหม่รอบถัดไป
   * (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-28]
   */
  async enforceMarketCloseGuard({ marketId, price = 0, mt5Auth = null, liveMt5Positions = [], mt5PositionsSynced = false, isMarketEnabled = true, candles = [] } = {}) {
    const nowMs = typeof this.marketClockFn === 'function' ? this.marketClockFn() : Date.now();
    const guard = marketCloseGuard(marketId, nowMs);
    if (!guard.active || this.ledger.closeGuardEnabled === false) return false;
    const isMt5 = this.ledger.executionMode === 'MT5_LOCAL';
    const label = guard.kind === 'WEEKEND' ? 'ปิดตลาดสุดสัปดาห์' : 'พักตลาดประจำวัน';
    const reason = guard.kind === 'WEEKEND' ? 'WEEKEND_CLOSE_GUARD' : 'DAILY_CLOSE_GUARD';

    const stale = (this.ledger.pendingOrders || []).filter((p) => p.marketId === marketId);
    for (const p of stale) {
      if (isMt5 && p.mt5Ticket) await cancelMt5PendingOrder(p.mt5Ticket, mt5Auth || {}).catch(() => {});
    }
    if (stale.length > 0) this.ledger.pendingOrders = this.ledger.pendingOrders.filter((p) => p.marketId !== marketId);

    const kept = [];
    let closed = 0;
    for (const pos of (this.ledger.openPositions || [])) {
      if (pos.marketId !== marketId) { kept.push(pos); continue; }
      const live = pos.mt5Ticket ? liveMt5Positions.find((p) => Number(p.ticket) === Number(pos.mt5Ticket)) : null;
      if (live && live.magic !== undefined && Number(live.magic) !== 20261130) { kept.push(pos); continue; }
      const exitPrice = Number(live?.priceCurrent) > 0 ? Number(live.priceCurrent) : (Number(price) > 0 ? Number(price) : Number(pos.entryPrice));
      if (isMt5 && pos.mt5Ticket) {
        if (mt5PositionsSynced && !live) {
          const deal = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
          if (!(deal?.ok && deal.closed !== false && Number(deal.closePrice) > 0)) { kept.push(pos); continue; }
          this.closePositionRecord(pos, Number(deal.closePrice), deal.dealReason ? `MT5_${deal.dealReason}_HIT` : 'MT5_CLOSED_SYNC', { exactPnlUsd: Number.isFinite(Number(deal.netProfit)) ? Number(deal.netProfit) : null });
          closed += 1;
          continue;
        }
        if (live && Number.isFinite(Number(live.profit))) pos.mt5Profit = Number(live.profit);
        const res = await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => ({ ok: false }));
        if (!res?.ok) { kept.push(pos); continue; }
        const fill = await this.resolveMt5CloseFill(pos, exitPrice, mt5Auth);
        this.closePositionRecord(pos, fill.exitPx, reason, { exactPnlUsd: fill.exactPnl });
      } else {
        this.closePositionRecord(pos, exitPrice, reason);
      }
      closed += 1;
    }
    this.ledger.openPositions = kept;
    if (closed > 0) {
      this.pushActivity('MARKET_CLOSE_GUARD', marketId, `ปิด ${closed} ไม้ก่อน${label}`);
      await this.saveLedger().catch(() => {});
    }

    this.ledger.latestAnalyses[marketId] = {
      ...(this.ledger.latestAnalyses[marketId] || {}),
      marketId,
      price: Number(price) > 0 ? Number(price) : this.ledger.latestAnalyses[marketId]?.price,
      signal: 'HOLD',
      confirmedSignal: 'HOLD',
      zoneStatus: 'MARKET_CLOSE_GUARD',
      botStatus: `พักช่วง${label}: ปิดไม้และงดเข้าจนตลาดเปิด`,
      botThinking: [],
      reasons: [`ช่วงก่อน/ระหว่าง${label}: ปิดไม้และงดเข้าไม้ใหม่จนตลาดเปิดอีกครั้ง`],
      chartLines: null,
      recentCandles: candles.length ? candles.slice(-120) : (this.ledger.latestAnalyses[marketId]?.recentCandles || []),
      paused: false,
      disabledByUser: !isMarketEnabled,
      updatedAt: new Date(nowMs).toISOString()
    };
    return true;
  }

  /**
   * สมองแหล่งเดียว: this.aiMemory.buckets (ซิงค์กับตาราง agent_brain_buckets) ซึ่งมีผลเงา SHADOW: อยู่แล้ว
   * เดิมต่อรวมกับ ledger.brainBuckets ของ Shadow Lab ทำให้ไม้เงาเดียวมีสองถังคนละสูตร (28 ธ.ค. 2026) [RULE-23, RULE-25]
   */
  getMergedBrainBuckets() {
    return this.aiMemory?.buckets && typeof this.aiMemory.buckets === 'object' ? Object.values(this.aiMemory.buckets) : [];
  }

  /** ตัดสินใจของ Auto Brain ณ เวลาที่ระบุ ใช้ร่วมกันทั้งเทรดจริงและ Backtest [RULE-28] */
  decideAutoBrain(marketId, candles, nowMs, marketIntel = null) {
    return selectAutoBrainStrategy({
      marketId,
      candles,
      brainBuckets: this.getMergedBrainBuckets(),
      nowMs,
      allowM5: BREAKOUT_CONFIG.markets.includes(String(marketId || '').toUpperCase()),
      marketIntel
    });
  }

  /**
   * กลยุทธ์ที่เปิดอยู่ของคู่นี้:
   * - ค่าเริ่มต้น (Default = เปิด): โหมด autoBrainEnabled !== false บอทจะใช้สมองจริง (aiMemory.buckets + agent_brain_buckets) + สภาวะตลาด (Regime) + ช่วงเวลา ICT + AI Market Intel เลือกกลยุทธ์ที่ได้เปรียบที่สุดให้อัตโนมัติ (28 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-23, RULE-28]
   * - หากผู้ใช้กดปิด (autoBrainEnabled === false) ใช้ตามปุ่มที่ผู้ใช้ติ๊กเอง ไม่เปิดเลย = Hold
   */
  strategiesOn(marketId, candles = null, nowMs = Date.now()) {
    const normM = String(marketId || '').toUpperCase();
    const m5 = BREAKOUT_CONFIG.markets.includes(normM);
    if (this.ledger?.autoBrainEnabled !== false) {
      const bars = Array.isArray(candles) && candles.length > 0 ? candles : (this.historyCandles?.[marketId] || []);
      const intelForMarket = this.marketIntelCache?.intel?.markets?.[normM] || null;
      const decision = this.decideAutoBrain(marketId, bars, nowMs, intelForMarket);
      if (!this.ledger.autoBrainDecisions || typeof this.ledger.autoBrainDecisions !== 'object') {
        this.ledger.autoBrainDecisions = {};
      }
      this.ledger.autoBrainDecisions[marketId] = decision;
      return decision.strategiesMap;
    }
    const on = (key) => this.ledger?.[key] === true;
    return {
      aiPlan: m5 && on('aiPlanEnabled'), fullBar: m5 && on('fullBarEnabled'), microSr: m5 && on('microSrEnabled'),
      wickSweep: m5 && on('wickSweepEnabled'), breakout: m5 && on('breakoutEnabled'), m1Engulf: on('m1EngulfEnabled')
    };
  }

  isPeakRetraceOn(marketId) {
    return !['XAUUSD', ...CRYPTO_MARKETS].includes(String(marketId || '').toUpperCase()) || this.ledger?.peakRetraceEnabled === true;
  }

  async cancelStaleStopOrdersForMarket(marketId, keepTicket = 0, mt5Auth = null, livePendingList = null) {
    if (!marketId || this.ledger?.executionMode !== 'MT5_LOCAL') return 0;
    let pendingList = Array.isArray(livePendingList) ? livePendingList : null;
    if (!pendingList) {
      const snap = await getMt5Positions(mt5Auth || {}).catch(() => null);
      pendingList = Array.isArray(snap?.pendingOrders) ? snap.pendingOrders : [];
    }
    if (!pendingList.length) return 0;
    const normMarket = String(marketId).toUpperCase();
    const mappedBrokerSym = String(this.ledger.mt5Status?.symbols?.[marketId] || '').toUpperCase();
    const keepNum = Number(keepTicket || 0);
    let pruned = 0;
    for (const mo of pendingList) {
      const moTicket = Number(mo?.ticket || 0);
      if (!moTicket || (keepNum > 0 && moTicket === keepNum)) continue;
      const moType = String(mo?.orderType || '').toUpperCase();
      if (moType !== 'BUY_STOP' && moType !== 'SELL_STOP') continue;
      // ยกเลิกเฉพาะ Order ที่บอทวางเอง (magic 20261130) ไม่แตะ Order ที่ผู้ใช้วางมือใน MT5
      if (mo.magic !== undefined && Number(mo.magic) !== 20261130) continue;
      const moSym = String(mo?.symbol || '').toUpperCase();
      const symMatch = moSym.startsWith(normMarket) || (mappedBrokerSym && moSym === mappedBrokerSym);
      if (!symMatch) continue;
      const cRes = await cancelMt5PendingOrder(moTicket, mt5Auth || {}).catch(() => ({ ok: false }));
      if (cRes?.ok) {
        pruned += 1;
        this.pushActivity(
          'SL_REVERSE_PRUNE',
          marketId,
          `ยกเลิก Stop Order เก่า/ซ้ำซ้อน (${moType} #${moTicket}) เพื่อคงเหลือเพียง 1 ไม้ล่าสุด`
        );
      }
    }
    return pruned;
  }

  async loadOrderManagerSlSettings(marketId) {
    const now = Date.now();
    if (!this.omSettingsCache || (now - Number(this.omSettingsCache.at || 0)) >= M1_ENGULF_BOUNCE_CONFIG.settingsCacheTtlMs) {
      let parsed = {};
      try {
        const settingsPath = path.join(path.dirname(this.dataDir), 'order-manager', 'settings.json');
        const raw = await fs.readFile(settingsPath, 'utf8');
        const obj = JSON.parse(raw);
        if (obj && typeof obj === 'object') parsed = obj;
      } catch {
        // ยังไม่มีไฟล์ตั้งค่า Order Manager → ใช้ค่าตั้งต้น DEFAULT_SL_SETTINGS
      }
      this.omSettingsCache = { at: now, data: parsed };
    }
    const perMarket = this.omSettingsCache?.data?.[marketId] || {};
    return normalizeOrderManagerSlSettings(perMarket, marketId);
  }

  /**
   * กลยุทธ์หลักเพียงหนึ่งเดียว v2.173.0 (14 ธ.ค. 2026 ผู้ใช้สั่งยกเครื่องการเทรดใหม่):
   * - ดูแท่งเทียน M1 ที่ปิดแล้ว 2 แท่งก่อนหน้า (Body Engulfing):
   *     แดง + เขียวกินแดงขึ้นไป → รอเขียวเด้งสูงกว่า High ของแท่งก่อนหน้า → เปิด SELL
   *     เขียว + แดงกินเขียวลงมา → รอแดงเด้งต่ำกว่า Low ของแท่งก่อนหน้า → เปิด BUY
   * - เปิด 1 ไม้ต่อคู่เงิน, ไม่ตั้ง Hard TP (tp = 0)
   * - ปิด Order ด้วยการเลื่อน SL อัตโนมัติทุก Scan ตามสูตร Order Manager อิงเส้นราคา
   *   (ทอง: Trail $2 / ล็อก ≥ $1 / กันทุน +10 pip และสัดส่วนคู่อื่น, keepBetterSl = true)
   */
  /**
   * รอบเทรดของกฎ BTC แท่ง 5 นาที (20 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-28]
   * ไม้เดียวต่อคู่ ไม่มี Pending บนโบรกเกอร์ โปรแกรมเฝ้าราคาแล้วส่ง Market Order เอง ผู้ใช้ที่ตามสัญญาณจึงได้พร้อมกัน
   */
  breakoutStateOf(marketId) {
    if (!this.ledger.breakoutState || typeof this.ledger.breakoutState !== 'object') this.ledger.breakoutState = {};
    return this.ledger.breakoutState[marketId] || (this.ledger.breakoutState[marketId] = {});
  }

  /** แท่ง 15 นาทีสำหรับตีแนว ดึงจาก MT5 เฉพาะช่วงพักรอ (จำไว้ 15 วินาที) */
  /** แท่ง M5 และ M15 ไว้ให้กราฟเลือกดู (M15 ดึงจาก MT5 ย้อนหลังเมื่อแท่ง M1 สะสมยังไม่พอ) (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) */
  async chartFrames(marketId, candles, mt5Auth) {
    const group = (list, ms) => {
      const out = [];
      for (const c of list || []) {
        const key = Math.floor(new Date(c.openTime || c.time).getTime() / ms) * ms;
        if (!Number.isFinite(key)) continue;
        const last = out[out.length - 1];
        if (!last || last.openTime !== key) out.push({ openTime: key, open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close) });
        else { last.high = Math.max(last.high, Number(c.high)); last.low = Math.min(last.low, Number(c.low)); last.close = Number(c.close); }
      }
      return out.slice(-96);
    };
    const frames = { M5: group(candles, 300_000), M15: group(candles, 900_000) };
    if (this.ledger.executionMode === 'MT5_LOCAL' && frames.M15.length < 48) {
      if (!this.chartM15) this.chartM15 = {};
      let hit = this.chartM15[marketId];
      if (!hit || Date.now() - hit.at > 60_000) {
        const res = await getMt5Candles(marketId, 'M15', 96, mt5Auth || {}).catch(() => null);
        hit = { at: Date.now(), bars: res?.ok ? group(res.candles, 900_000) : [] };
        this.chartM15[marketId] = hit;
      }
      if (hit.bars.length > frames.M15.length) {
        // ประวัติจาก MT5 (โหลดทุก 60 วินาที) แท่งล่าสุดทับด้วยแท่งที่รวมจาก M1 รอบนี้ ให้ราคาสดตามจริง (ข้ามแท่งแรกที่อาจไม่ครบ)
        const byTime = new Map(hit.bars.map((b) => [b.openTime, b]));
        for (const b of frames.M15.slice(1)) byTime.set(b.openTime, b);
        frames.M15 = [...byTime.values()].sort((a, b) => a.openTime - b.openTime).slice(-96);
      }
    }
    return frames;
  }

  async loadBreakoutM15(marketId, candles, mt5Auth) {
    if (this.ledger.executionMode !== 'MT5_LOCAL') return toM15(candles);
    if (!this.breakoutM15) this.breakoutM15 = {};
    const hit = this.breakoutM15[marketId];
    // สำเร็จเก็บ 15 วินาที ล้มเหลวเก็บแค่ 3 วินาที จะได้ลองดึงใหม่เร็วๆ (เดิมเก็บแท่งว่าง 15 วินาทีเหมือนกัน)
    if (hit && Date.now() - hit.at < (hit.failed ? 3_000 : 15_000)) return hit.bars;
    // ดึงแท่ง M15 ย้อนหลังจาก MT5 ถ้าได้ไม่ถึง 40 แท่งหรือล้มเหลว ลองอีกครั้งด้วยจำนวนที่มากขึ้น
    // (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง: BTC ไม่มีแนวรับ/ต้านเพราะแท่งไม่พอ ให้ดึงจาก MT5 ย้อนหลัง ไม่ใช้ข้อมูลอื่นแทน) [RULE-17]
    let bars = [];
    let reason = '';
    for (const count of [120, 300]) {
      const res = await getMt5Candles(marketId, 'M15', count, mt5Auth || {}).catch((err) => ({ ok: false, error: err?.message || String(err) }));
      bars = res?.ok ? toM15(res.candles) : [];
      if (bars.length >= 40) break;
      reason = res?.ok ? `ได้แท่ง M15 เพียง ${bars.length} แท่ง (ขอ ${count})` : `${res?.code || 'ERR'} ${res?.error || ''}`.trim();
    }
    if (bars.length >= 40) {
      this.breakoutM15[marketId] = { at: Date.now(), bars, good: { at: Date.now(), bars } };
      return bars;
    }
    // ดึงไม่ได้: ใช้แท่งชุดล่าสุดที่เคยดึงสำเร็จ (ไม่เกิน 30 นาที) เส้นจะได้ไม่หายไปเฉยๆ และบันทึกสาเหตุไว้ดู
    const good = hit?.good && Date.now() - hit.good.at < 30 * 60_000 ? hit.good : null;
    if (!this.breakoutM15Warned) this.breakoutM15Warned = {};
    if (Date.now() - Number(this.breakoutM15Warned[marketId] || 0) >= 60_000) {
      this.breakoutM15Warned[marketId] = Date.now();
      this.logError('trading:breakoutM15', new Error(`${marketId}: ดึงแท่ง M15 จาก MT5 ไม่พอ (${reason})${good ? ' ใช้ชุดเดิมที่เคยดึงได้' : ''}`));
    }
    this.breakoutM15[marketId] = { at: Date.now(), bars: good ? good.bars : bars, good, failed: true };
    return this.breakoutM15[marketId].bars;
  }

  /**
   * โหมดกวาดไส้ M1 (สวิตช์ ค่าเริ่มต้นปิด): เปิดและปิดด้วยรูป 2 แท่งเท่านั้น เจอคู่ตรงข้ามจึงปิดแล้วกลับฝั่ง
   * (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17]
   */
  /**
   * ตัวกรองกลางแบบอิสระสำหรับทุกกลยุทธ์: กดปุ่มไหน เงื่อนไขนั้นทำงานทันทีทุกกลยุทธ์
   * ครอบคลุม: cloudGuard, inverseMode, bearSell, chaseGuard, trendLine
   * (26 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-25, RULE-28]
   * ตารางที่เกี่ยวข้อง: agent_hub_settings, agent_trade_orders
   */
  applyIndependentEntryGuards({ marketId, side, price, closedCandles = [], bears = null, trend = null } = {}) {
    if (this.ledger.cloudGuardEnabled === true) {
      const cloudRes = evaluateCloudGuard({ marketId, price, closedCandles });
      if (cloudRes?.blocked) return { blocked: true, reason: cloudRes.reason || 'ข้าม: ราคาอยู่ในเมฆ Ichimoku', side, guardTags: [] };
    }
    let finalSide = side;
    const guardTags = [];
    if (this.ledger.inverseModeEnabled === true) {
      finalSide = finalSide === 'BUY' ? 'SELL' : 'BUY';
      guardTags.push('INVERSE');
    }
    const bearsVal = bears !== null ? bears : (this.ledger.bearSellEnabled === true ? bearsPower(closedCandles) : null);
    if (this.ledger.bearSellEnabled === true && !bearSellAllows(finalSide, bearsVal, marketId)) {
      finalSide = 'SELL';
      guardTags.push('BEAR_SELL');
    }
    if (this.ledger.chaseGuardEnabled === true) {
      const chaseRes = evaluateChaseGuard({ marketId, side: finalSide, price, closedCandles });
      if (chaseRes?.blocked) return { blocked: true, reason: chaseRes.reason || `ข้าม ${finalSide}: กันไล่ราคา`, side: finalSide, guardTags };
    }
    const trendVal = trend !== null ? trend : (this.ledger.trendLineEnabled === true && TREND_CONFIG.markets.includes(marketId) ? trendState(closedCandles) : null);
    if (this.ledger.trendLineEnabled === true && !trendAllows(finalSide, trendVal)) {
      return { blocked: true, reason: `ถึงจุด ${finalSide} แล้วแต่ยังไม่เข้า: ราคาชนเส้นแนวโน้มด้านบน`, side: finalSide, guardTags };
    }
    return { blocked: false, reason: '', side: finalSide, guardTags };
  }

  async runWickSweepCycle({ marketId, spec, candles = [], livePrice = 0, brokerCap = null, mt5Auth = null, liveMt5Positions = [], mt5PositionsSynced = false, isMarketEnabled = true, feedSource = '' } = {}) {
    const nowMs = Date.now();
    const price = Number(livePrice || candles[candles.length - 1]?.close || 0);
    if (!(price > 0) || !spec || candles.length < 20) return;
    const isMt5 = this.ledger.executionMode === 'MT5_LOCAL';
    if (isMt5 && feedSource !== 'MT5_REALTIME') return;
    const barMsOf = (b) => parseCandleTimeMs(b.openTime || b.time);
    const cur = candles[candles.length - 1];
    const closed = candles.slice(0, -1);
    const curMs = barMsOf(cur);
    const atr = sweepAtr(closed);
    if (!(atr > 0) || nowMs - curMs > 3 * BREAKOUT_CONFIG.barMs) return;
    this.runtimeCandles[marketId] = candles.slice(-120);
    if (!this.sweepState) this.sweepState = {};
    const state = this.sweepState[marketId] || (this.sweepState[marketId] = { bar: 0, errAt: 0 });

    // 1) ดูแลไม้: ซิงค์ผลปิดจากโบรกเกอร์ แล้วปิดเมื่อเจอรูป 2 แท่งฝั่งตรงข้าม
    const prev = closed[closed.length - 1];
    const hit = sweepSignal(prev, cur, price);
    const kept = [];
    let closedNow = false;
    for (const pos of (this.ledger.openPositions || [])) {
      if (pos.marketId !== marketId || pos.planUsed !== SWEEP_PLAN_ID) { kept.push(pos); continue; }
      const live = isMt5 ? liveMt5Positions.find((p) => Number(p.ticket) === Number(pos.mt5Ticket)) : null;
      if (isMt5 && pos.mt5Ticket && mt5PositionsSynced && !live) {
        const deal = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
        const confirmed = Boolean(deal?.ok) && deal.closed !== false && Number(deal.closePrice) > 0;
        if (!confirmed) {
          if (!pos.mt5MissingSince) pos.mt5MissingSince = nowMs;
          if (nowMs - Number(pos.mt5MissingSince) < 120_000) { kept.push(pos); continue; }
        }
        const exact = confirmed && Number.isFinite(Number(deal.netProfit)) ? Number(deal.netProfit) : null;
        this.closePositionRecord(pos, confirmed ? Number(deal.closePrice) : price, confirmed && deal.dealReason ? `MT5_${deal.dealReason}_HIT` : 'MT5_CLOSED_SYNC', { exactPnlUsd: exact });
        closedNow = true;
        continue;
      }
      if (isMt5 && !live) { kept.push(pos); continue; }
      if (live && Number.isFinite(Number(live.profit))) pos.mt5Profit = Number(live.profit);
      const dir = pos.side === 'BUY' ? 1 : -1;
      const holdSec = Math.max(0, (nowMs - Date.parse(pos.openedAt || '')) / 1000);
      const inProfit = (price - Number(pos.entryPrice || 0)) * dir > 0;
      // ลด Whipsaw ของ SWEEP_OPPOSITE (29 ธ.ค. 2026 รอบที่ 15 Thanaphon Phetsuwan สั่ง): ปิดสลับฝั่งเฉพาะเมื่อถือเกิน 180 วินาที หรือกำไรเป็นบวกแล้วเท่านั้น [RULE-17, RULE-28]
      const flip = Boolean(hit) && hit.side !== pos.side && (holdSec >= 180 || inProfit);
      // บัญชีจำลองไม่มีโบรกเกอร์ตัด SL ฉุกเฉินให้
      const stop = !isMt5 && (price - pos.stopLoss) * dir <= 0;
      if (!flip && !stop) { kept.push(pos); continue; }
      if (isMt5 && pos.mt5Ticket) {
        const res = await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => ({ ok: false }));
        if (!res?.ok) { kept.push(pos); continue; }
      }
      const fill = await this.resolveMt5CloseFill(pos, price, mt5Auth);
      this.closePositionRecord(pos, fill.exitPx, flip ? 'SWEEP_OPPOSITE' : 'SWEEP_SL', { exactPnlUsd: fill.exactPnl });
      this.pushActivity('SWEEP_CLOSE', marketId, `ปิด ${pos.side} ${flip ? 'เจอรูปฝั่งตรงข้าม' : 'ชน SL ฉุกเฉิน'} ที่ ${price}`);
      // ปิดเพราะรูปตรงข้าม เปิดฝั่งใหม่ต่อได้เลย
      if (!flip) closedNow = true;
    }
    this.ledger.openPositions = kept;

    // 2) เส้นและข้อความบนหน้าเทรด
    const show = (v) => Number(v).toFixed(spec.decimals);
    const green = Number(prev.close) > Number(prev.open);
    const mine = kept.find((p) => p.marketId === marketId);
    const status = mine
      ? (mine.planUsed === SWEEP_PLAN_ID ? `ถือ ${mine.side} กวาดไส้ • ปิดเมื่อเจอรูป ${mine.side === 'BUY' ? 'Sell' : 'Buy'} • SL ฉุกเฉิน ${show(mine.stopLoss)}` : `มีไม้ ${mine.side} ของคู่นี้เปิดอยู่ ไม่เปิดซ้อน`)
      : (!isMarketEnabled ? 'คู่นี้ปิดอยู่ ไม่เข้าไม้' : (green ? `รอขึ้นเลย ${show(prev.high)} แล้วย้อนลงเป็นแดงเพื่อ Sell` : `รอลงต่ำกว่า ${show(prev.low)} แล้วย้อนขึ้นเป็นเขียวเพื่อ Buy`));
    if (!this.ledger.latestAnalyses) this.ledger.latestAnalyses = {};
    this.ledger.latestAnalyses[marketId] = {
      ...(this.ledger.latestAnalyses[marketId] || {}),
      marketId,
      price,
      signal: 'HOLD',
      confirmedSignal: 'HOLD',
      zoneStatus: 'M1_WICK_SWEEP',
      reasons: [status],
      botStatus: status,
      botThinking: [status],
      chartLines: { supports: green ? [] : [Number(show(prev.low))], resistances: green ? [Number(show(prev.high))] : [], wedge: null },
      recentCandles: this.runtimeCandles[marketId],
      chartFrames: await this.chartFrames(marketId, candles, mt5Auth),
      paused: false,
      disabledByUser: !isMarketEnabled,
      updatedAt: new Date(nowMs).toISOString()
    };

    // 3) เข้าไม้: ไม้เดียวต่อคู่ แท่งละครั้ง + ผสานปุ่มตัวกรองกลางแบบอิสระ (26 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-28]
    if (this.scanAbortRequested || !isMarketEnabled || closedNow || mine || state.bar === curMs) return;
    if (await this.enforceMarketCloseGuard({ marketId, price, mt5Auth, liveMt5Positions, mt5PositionsSynced, nowMs })) return;
    if (!hit || nowMs - Number(state.errAt || 0) < M1_ENGULF_BOUNCE_CONFIG.errorCooldownMs) return;
    if (!this.tradableMarkets().includes(marketId)) return;
    const guard = this.applyIndependentEntryGuards({ marketId, side: hit.side, price, closedCandles: candles.slice(0, -1) });
    if (guard.blocked) {
      this.ledger.latestAnalyses[marketId].botStatus = guard.reason;
      this.ledger.latestAnalyses[marketId].botThinking = [guard.reason];
      return;
    }
    const finalSide = guard.side;
    const dir = finalSide === 'BUY' ? 1 : -1;
    const minDist = Number(brokerCap?.minStopDist || 0);
    let sl = Number(show(price - dir * SWEEP_CONFIG.emergencyAtr * atr));
    let tp = Number(show(price + dir * 2 * SWEEP_CONFIG.emergencyAtr * atr));
    if (Math.abs(price - sl) < minDist) return;
    const isCent = (this.ledger.mt5Status?.currency || this.ledger.accountCurrency) === 'USC';
    const lot = Math.max(0.01, Number(this.ledger.minLot || 0.01));
    let entryPrice = Number(show(price));
    let mt5Ticket = null;
    let brokerSymbol = marketId;
    if (isMt5) {
      const res = await this.sendBotOrder({ symbol: marketId, side: finalSide, lot, sl, tp, ...(mt5Auth || {}) })
        .catch((e) => ({ ok: false, error: e?.message || 'MT5 order failed' }));
      if (!res?.ok) {
        state.errAt = nowMs;
        this.pushActivity('MT5_ERROR', marketId, `เปิด ${finalSide} (กวาดไส้) ไม่สำเร็จ: ${res?.error || res?.code || 'MT5 error'}`);
        this.logError('trading:wickSweepOrder', new Error(res?.error || 'MT5 order failed'), { marketId, side: finalSide, lot });
        return;
      }
      mt5Ticket = res.ticket || null;
      entryPrice = Number(res.price || entryPrice);
      sl = Number(res.sl || sl);
      tp = Number(res.tp || tp);
      brokerSymbol = res.symbol || marketId;
    }
    state.bar = curMs;
    this.ledger.openPositions.push({
      id: `pos_${marketId}_m1ws_${nowMs}`,
      marketId,
      brokerSymbol,
      mt5Ticket,
      executionMode: this.ledger.executionMode,
      timeframe: 'M1',
      planUsed: SWEEP_PLAN_ID,
      side: finalSide,
      lot,
      entryPrice,
      initialStopLoss: sl,
      stopLoss: sl,
      takeProfit: tp,
      entryBar: curMs,
      units: computePositionUnits(marketId, lot, isCent),
      srManaged: true,
      spreadAtEntry: Number(brokerCap?.spread || 0),
      slTrailCount: 0,
      strategyPrinciple: `${SWEEP_PLAN_ID} • ${hit.side} หลังกวาดไส้`,
      reasons: [status],
      openedAt: new Date(nowMs).toISOString()
    });
    this.pushActivity('SWEEP_OPEN', marketId, `เปิด ${hit.side} ${lot} lot @ ${entryPrice} (กวาดไส้) | SL ${sl}`);
  }

  /**
   * โหมดแนวย่อย M1 (สวิตช์ ค่าเริ่มต้นปิด): ชนแนวรับ Buy ชนแนวต้าน Sell ปิดที่แนวฝั่งตรงข้าม
   * TP/SL วางที่โบรกเกอร์ตั้งแต่เปิดไม้ (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
   */
  /**
   * โหมดแนวย่อย M1 (M1_MICRO_SR): ชนแนวรับ/แนวต้านย่อย M1 ผสานปุ่มตัวกรองส่วนกลางครบทุกปุ่ม
   * (closeGuard, inverseMode, bearSell, cloudGuard, chaseGuard, trendLine, slTrail, peakRetrace)
   * (26 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-25, RULE-28]
   * ตารางที่เกี่ยวข้อง: agent_trade_orders (atr_m1_at_entry, strategy_principle, reasons_json), agent_hub_settings
   */
  async runMicroSrCycle({ marketId, spec, candles = [], livePrice = 0, brokerCap = null, mt5Auth = null, liveMt5Positions = [], mt5PositionsSynced = false, isMarketEnabled = true, feedSource = '' } = {}) {
    const nowMs = typeof this.marketClockFn === 'function' ? this.marketClockFn() : Date.now();
    const price = Number(livePrice || candles[candles.length - 1]?.close || 0);
    if (!(price > 0) || !spec) return;
    const isMt5 = this.ledger.executionMode === 'MT5_LOCAL';
    if (isMt5 && feedSource !== 'MT5_REALTIME') return;
    // ปุ่มปิดก่อนตลาดปิด (closeGuard): ปิดไม้ที่ถือและงดเข้าใหม่ก่อนตลาดปิด (26 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-28]
    if (await this.enforceMarketCloseGuard({ marketId, price, mt5Auth, liveMt5Positions, mt5PositionsSynced, nowMs })) return;
    const closedCandles = candles.slice(0, -1);
    const levels = microLevels(closedCandles);
    const lastMs = parseCandleTimeMs(candles[candles.length - 1]?.openTime || candles[candles.length - 1]?.time);
    if (!levels || nowMs - lastMs > 3 * BREAKOUT_CONFIG.barMs) return;
    this.runtimeCandles[marketId] = candles.slice(-120);
    if (!this.microState) this.microState = {};
    const state = this.microState[marketId] || (this.microState[marketId] = { used: [], errAt: 0 });
    const bears = this.ledger.bearSellEnabled === true ? bearsPower(closedCandles) : null;
    const trend = this.ledger.trendLineEnabled === true && TREND_CONFIG.markets.includes(marketId) ? trendState(closedCandles) : null;

    // 1) ซิงค์ไม้ที่โบรกเกอร์ปิดแล้ว + เช็คปุ่มกันทุน/เลื่อน SL (slTrail) และย่อจากยอดปิด (peakRetrace)
    const kept = [];
    let closedNow = false;
    for (const pos of (this.ledger.openPositions || [])) {
      if (pos.marketId !== marketId || pos.planUsed !== MICRO_PLAN_ID) { kept.push(pos); continue; }
      let live = null;
      if (isMt5) {
        live = liveMt5Positions.find((p) => Number(p.ticket) === Number(pos.mt5Ticket));
        if (live) {
          pos.mt5Profit = Number(live.profit) || 0;
        } else {
          if (!mt5PositionsSynced || !pos.mt5Ticket) { kept.push(pos); continue; }
          const deal = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
          const confirmed = Boolean(deal?.ok) && deal.closed !== false && Number(deal.closePrice) > 0;
          if (!confirmed) {
            if (!pos.mt5MissingSince) pos.mt5MissingSince = nowMs;
            if (nowMs - Number(pos.mt5MissingSince) < 120_000) { kept.push(pos); continue; }
          }
          const exact = confirmed && Number.isFinite(Number(deal.netProfit)) ? Number(deal.netProfit) : null;
          this.closePositionRecord(pos, confirmed ? Number(deal.closePrice) : price, confirmed && deal.dealReason ? `MT5_${deal.dealReason}_HIT` : 'MT5_CLOSED_SYNC', { exactPnlUsd: exact });
          closedNow = true;
          continue;
        }
      }
      const dir = pos.side === 'BUY' ? 1 : -1;
      const closePrice = Number(live?.priceCurrent) > 0 ? Number(live.priceCurrent) : price;
      const move = (closePrice - Number(pos.entryPrice)) * dir;
      pos.peakMove = Math.max(Number(pos.peakMove || 0), move);
      // บันทึก MFE / MAE ทุกสแกนเพื่อวิเคราะห์ระยะที่ราคาไปถึงเทียบกับ TP/SL ในตาราง agent_trade_orders (28 ธ.ค. 2026 รอบที่ 4) [RULE-17, RULE-25]
      pos.mfePoints = Math.max(Number(pos.mfePoints || 0), Math.max(0, move));
      pos.maePoints = Math.max(Number(pos.maePoints || 0), Math.max(0, -move));
      // ตรวจปุ่มกันทุน + เลื่อน SL (slTrail) และย่อจากยอดปิด (peakRetrace) — เมื่อเปิด Auto Brain ให้ระบบตัดสินใจปิดยอดกำไรอัตโนมัติ (28 ธ.ค. 2026 รอบที่ 4) [RULE-17, RULE-28]
      const trailOn = this.ledger.slTrailEnabled === true;
      const peakOn = this.ledger.peakRetraceEnabled === true || this.ledger.autoBrainEnabled !== false;
      const floor = trailOn ? trailFloor(pos.peakMove, levels.atr) : null;
      const trailExit = trailOn && floor !== null && move <= floor;
      const retraceExit = !trailExit && peakOn && isPeakExit(pos.peakMove, move, startMoveFor(marketId, levels.atr));
      if (trailExit || retraceExit) {
        const exitReason = trailExit ? 'MICRO_SL_TRAIL' : 'MICRO_PEAK_RETRACE';
        let ok = true;
        let exactPnlUsd = null;
        let actualClosePrice = closePrice;
        if (isMt5 && pos.mt5Ticket) {
          const res = await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => ({ ok: false }));
          ok = Boolean(res?.ok);
          if (ok) {
            const deal = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
            if (deal?.ok && Number.isFinite(Number(deal.netProfit))) exactPnlUsd = Number(deal.netProfit);
            if (deal?.ok && Number(deal.closePrice) > 0) actualClosePrice = Number(deal.closePrice);
          }
        }
        if (ok) {
          this.closePositionRecord(pos, actualClosePrice, exitReason, exactPnlUsd !== null ? { exactPnlUsd } : {});
          closedNow = true;
          continue;
        }
      }
      if (!isMt5) {
        if ((price - pos.stopLoss) * dir <= 0) { this.closePositionRecord(pos, price, 'MICRO_SL'); closedNow = true; continue; }
        if ((price - pos.takeProfit) * dir >= 0) { this.closePositionRecord(pos, price, 'MICRO_TP'); closedNow = true; continue; }
      }
      kept.push(pos);
    }
    this.ledger.openPositions = kept;

    // 2) เส้นและข้อความบนหน้าเทรด
    const show = (v) => Number(v).toFixed(spec.decimals);
    const supports = levels.supports.filter((v) => v <= price + levels.atr).slice(-6).map((v) => Number(show(v)));
    const resistances = levels.resistances.filter((v) => v >= price - levels.atr).slice(0, 6).map((v) => Number(show(v)));
    const mine = kept.find((p) => p.marketId === marketId);
    const status = mine
      ? (mine.planUsed === MICRO_PLAN_ID ? `ถือ ${mine.side} แนวย่อย M1 • ปิดกำไรที่ ${show(mine.takeProfit)} ตัดขาดทุนที่ ${show(mine.stopLoss)}` : `มีไม้ ${mine.side} ของคู่นี้เปิดอยู่ ไม่เปิดซ้อน`)
      : (!isMarketEnabled ? 'คู่นี้ปิดอยู่ ไม่เข้าไม้' : `รอชนแนว: Buy ที่ ${supports.length ? show(supports[supports.length - 1]) : '-'} หรือ Sell ที่ ${resistances.length ? show(resistances[0]) : '-'}`);
    if (!this.ledger.latestAnalyses) this.ledger.latestAnalyses = {};
    this.ledger.latestAnalyses[marketId] = {
      ...(this.ledger.latestAnalyses[marketId] || {}),
      marketId,
      price,
      signal: 'HOLD',
      confirmedSignal: 'HOLD',
      zoneStatus: 'M1_MICRO_SR',
      reasons: [status],
      botStatus: status,
      botThinking: [status],
      chartLines: { supports, resistances, wedge: null },
      recentCandles: this.runtimeCandles[marketId],
      chartFrames: await this.chartFrames(marketId, candles, mt5Auth),
      paused: false,
      disabledByUser: !isMarketEnabled,
      updatedAt: new Date(nowMs).toISOString()
    };

    // 3) เข้าไม้เมื่อชนแนว ไม้เดียวต่อคู่ แนวหนึ่งใช้ครั้งเดียว + ผสานปุ่มตัวกรองทั้งหมด
    if (this.scanAbortRequested || !isMarketEnabled || closedNow || mine) return;
    const hit = microSignal(levels, price, price);
    if (!hit || state.used.includes(hit.level) || nowMs - Number(state.errAt || 0) < M1_ENGULF_BOUNCE_CONFIG.errorCooldownMs) return;
    if (!this.tradableMarkets().includes(marketId)) return;

    const sayBlocked = (msg) => {
      this.ledger.latestAnalyses[marketId].botStatus = msg;
      this.ledger.latestAnalyses[marketId].botThinking = [msg];
      this.ledger.latestAnalyses[marketId].reasons = [msg];
    };
    // ปุ่มกันเมฆ Ichimoku (cloudGuard) (26 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-28]
    if (this.ledger.cloudGuardEnabled === true) {
      const cloudRes = evaluateCloudGuard({ marketId, price, closedCandles });
      if (cloudRes?.blocked) return sayBlocked(cloudRes.reason || 'ข้าม: ราคาอยู่ในเมฆ Ichimoku');
    }
    // ปุ่มโหมดตรงข้าม (inverseMode) และกรองแรง Bear (bearSell) (26 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-28]
    let finalSide = hit.side;
    const guardTags = [];
    if (this.ledger.inverseModeEnabled === true) {
      finalSide = finalSide === 'BUY' ? 'SELL' : 'BUY';
      guardTags.push('INVERSE');
    }
    if (this.ledger.bearSellEnabled === true && !bearSellAllows(finalSide, bears, marketId)) {
      finalSide = 'SELL';
      guardTags.push('BEAR_SELL');
    }
    // ปุ่มกันไล่ราคา (chaseGuard) และเส้นแนวโน้ม (trendLine) (26 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-28]
    if (this.ledger.chaseGuardEnabled === true) {
      const chaseRes = evaluateChaseGuard({ marketId, side: finalSide, price, closedCandles });
      if (chaseRes?.blocked) return sayBlocked(chaseRes.reason || `ข้าม ${finalSide}: กันไล่ราคา`);
    }
    if (this.ledger.trendLineEnabled === true && !trendAllows(finalSide, trend)) {
      return sayBlocked(`ถึงจุด ${finalSide} แล้วแต่ยังไม่เข้า: ราคาชนเส้นแนวโน้มด้านบน`);
    }

    const plan = microPlan(levels, { ...hit, side: finalSide }, Number(brokerCap?.spread || 0), undefined, marketId);
    const minDist = Number(brokerCap?.minStopDist || 0);
    if (Math.abs(price - plan.sl) < minDist || Math.abs(plan.tp - price) < minDist) return;
    const isCent = (this.ledger.mt5Status?.currency || this.ledger.accountCurrency) === 'USC';
    const lot = Math.max(0.01, Number(this.ledger.minLot || 0.01));
    let sl = Number(show(plan.sl));
    let tp = Number(show(plan.tp));
    let entryPrice = Number(show(price));
    let mt5Ticket = null;
    let brokerSymbol = marketId;
    if (isMt5) {
      const res = await this.sendBotOrder({ symbol: marketId, side: finalSide, lot, sl, tp, ...(mt5Auth || {}) })
        .catch((e) => ({ ok: false, error: e?.message || 'MT5 order failed' }));
      if (!res?.ok) {
        state.errAt = nowMs;
        this.pushActivity('MT5_ERROR', marketId, `เปิด ${finalSide} (แนวย่อย M1) ไม่สำเร็จ: ${res?.error || res?.code || 'MT5 error'}`);
        this.logError('trading:microSrOrder', new Error(res?.error || 'MT5 order failed'), { marketId, side: finalSide, lot });
        return;
      }
      mt5Ticket = res.ticket || null;
      entryPrice = Number(res.price || entryPrice);
      sl = Number(res.sl || sl);
      tp = Number(res.tp || tp);
      brokerSymbol = res.symbol || marketId;
    }
    state.used = [...state.used, hit.level].slice(-50);
    const tagSuffix = guardTags.length ? ` [${guardTags.join('+')}]` : '';
    this.ledger.openPositions.push({
      id: `pos_${marketId}_m1sr_${nowMs}`,
      marketId,
      brokerSymbol,
      mt5Ticket,
      executionMode: this.ledger.executionMode,
      timeframe: 'M1',
      planUsed: MICRO_PLAN_ID,
      side: finalSide,
      lot,
      entryPrice,
      initialStopLoss: sl,
      stopLoss: sl,
      takeProfit: tp,
      peakMove: 0,
      atrM1AtEntry: Number(levels.atr.toFixed(spec.decimals)),
      units: computePositionUnits(marketId, lot, isCent),
      srManaged: true,
      spreadAtEntry: Number(brokerCap?.spread || 0),
      slTrailCount: 0,
      strategyPrinciple: `${MICRO_PLAN_ID} • ${finalSide} ที่แนว ${show(hit.level)}${tagSuffix}`,
      reasons: [status, ...guardTags.map((t) => `GUARD:${t}`)],
      openedAt: new Date(nowMs).toISOString()
    });
    this.pushActivity('MICRO_SR_OPEN', marketId, `เปิด ${finalSide} ${lot} lot @ ${entryPrice} ที่แนว ${show(hit.level)}${tagSuffix} | SL ${sl} | TP ${tp}`);
  }

  /**
   * รอบการทำงานของกลยุทธ์มาตรฐานโลก (Global Strategy Arena — 8 กลยุทธ์)
   * ทำงานเมื่อ Auto Brain คัดเลือกกลยุทธ์นี้เป็นอันดับ 1 ณ เวลานั้น หรือมีไม้ออเดอร์เดิมถือค้างอยู่
   * ใช้ฟังก์ชัน evaluateGlobalStrategy เดียวกัน 100% กับ Shadow Lab พร้อม Auto Break-Even + Peak-Profit Retrace + MFE/MAE
   * ตารางที่เกี่ยวข้อง: agent_trade_orders (plan_used = GLOBAL_*, mfe_points, mae_points), agent_brain_buckets
   * (28 ธ.ค. 2026 รอบที่ 6 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-25, RULE-28]
   */
  async runGlobalStrategyCycle(planId, { marketId, spec, candles = [], livePrice = 0, brokerCap = null, mt5Auth = null, liveMt5Positions = [], mt5PositionsSynced = false, isMarketEnabled = true, feedSource = '' } = {}) {
    const nowMs = typeof this.marketClockFn === 'function' ? this.marketClockFn() : Date.now();
    const price = Number(livePrice || candles[candles.length - 1]?.close || 0);
    if (!(price > 0) || !spec || candles.length < 35) return;
    const isMt5 = this.ledger.executionMode === 'MT5_LOCAL';
    if (isMt5 && feedSource !== 'MT5_REALTIME') return;
    if (await this.enforceMarketCloseGuard({ marketId, price, mt5Auth, liveMt5Positions, mt5PositionsSynced, nowMs })) return;
    // เก็บแท่งเทียนล่าสุดเข้า runtimeCandles เพื่อให้กราฟบนหน้าเว็บ (Hub Snapshot) แสดงผลได้ตลอดเมื่อ Auto Brain สลับมาใช้กลยุทธ์มาตรฐานโลก (28 ธ.ค. 2026) [RULE-17]
    this.runtimeCandles[marketId] = candles.slice(-120);
    const show = (n) => Number(n || 0).toFixed(spec.decimals);
    const atr = Math.max(1e-6, candles.slice(-14).reduce((s, b) => s + Math.max(0, Number(b.high || 0) - Number(b.low || 0)), 0) / 14);

    // 1) ดูแลไม้ที่เปิดอยู่ของกลยุทธ์นี้ (ซิงค์ MT5 + Auto Break-Even + Peak-Profit Retrace + MFE/MAE)
    const kept = [];
    let closedNow = false;
    for (const pos of (this.ledger.openPositions || [])) {
      if (pos.marketId !== marketId || pos.planUsed !== planId) { kept.push(pos); continue; }
      let live = null;
      if (isMt5) {
        live = liveMt5Positions.find((p) => Number(p.ticket) === Number(pos.mt5Ticket));
        if (live) {
          pos.mt5Profit = Number(live.profit) || 0;
        } else {
          if (!mt5PositionsSynced || !pos.mt5Ticket) { kept.push(pos); continue; }
          const deal = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
          const confirmed = Boolean(deal?.ok) && deal.closed !== false && Number(deal.closePrice) > 0;
          if (!confirmed) {
            if (!pos.mt5MissingSince) pos.mt5MissingSince = nowMs;
            if (nowMs - Number(pos.mt5MissingSince) < 120_000) { kept.push(pos); continue; }
          }
          const exact = confirmed && Number.isFinite(Number(deal.netProfit)) ? Number(deal.netProfit) : null;
          this.closePositionRecord(pos, confirmed ? Number(deal.closePrice) : price, confirmed && deal.dealReason ? `MT5_${deal.dealReason}_HIT` : 'MT5_CLOSED_SYNC', { exactPnlUsd: exact });
          closedNow = true;
          continue;
        }
      }
      const dir = pos.side === 'BUY' ? 1 : -1;
      const closePrice = Number(live?.priceCurrent) > 0 ? Number(live.priceCurrent) : price;
      const move = (closePrice - Number(pos.entryPrice)) * dir;
      pos.peakMove = Math.max(Number(pos.peakMove || 0), move);
      pos.mfePoints = Math.max(Number(pos.mfePoints || 0), Math.max(0, move));
      pos.maePoints = Math.max(Number(pos.maePoints || 0), Math.max(0, -move));
      const posAtr = Math.max(Number(pos.atrM1AtEntry || atr), 1e-6);
      const peakOn = this.ledger.peakRetraceEnabled === true || this.ledger.autoBrainEnabled !== false;
      const beFloor = autoBreakEvenFloor(pos.peakMove, posAtr);
      const beExit = beFloor !== null && move <= beFloor;
      const peakExit = !beExit && peakOn && isPeakExit(pos.peakMove, move, startMoveFor(marketId, posAtr));
      const hitSl = !isMt5 && (dir > 0 ? closePrice <= Number(pos.stopLoss) : closePrice >= Number(pos.stopLoss));
      const hitTp = !isMt5 && (dir > 0 ? closePrice >= Number(pos.takeProfit) : closePrice <= Number(pos.takeProfit));
      if (beExit || peakExit || hitSl || hitTp) {
        const exitReason = beExit ? 'GLOBAL_AUTO_BE' : (peakExit ? 'GLOBAL_PEAK_RETRACE' : (hitTp ? 'GLOBAL_TP_HIT' : 'GLOBAL_SL_HIT'));
        let ok = true;
        let exactPnlUsd = null;
        let actualClosePrice = closePrice;
        if (isMt5 && pos.mt5Ticket) {
          const res = await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => ({ ok: false }));
          ok = Boolean(res?.ok);
          if (ok) {
            const deal = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
            if (deal?.ok && Number.isFinite(Number(deal.netProfit))) exactPnlUsd = Number(deal.netProfit);
            if (deal?.ok && Number(deal.closePrice) > 0) actualClosePrice = Number(deal.closePrice);
          }
        }
        if (ok) {
          this.closePositionRecord(pos, actualClosePrice, exitReason, { exactPnlUsd });
          closedNow = true;
          continue;
        }
      }
      kept.push(pos);
    }
    this.ledger.openPositions = kept;

    // 2) ถ้ามีไม้เปิดอยู่แล้ว หรือปิดไม้ในรอบนี้ หรือตลาดปิดการเทรด -> อัปเดตการ์ดหน้าเว็บให้ตรงกับสถานะจริง (ปลดล็อกเฉพาะ GLOBAL_BOUNDED_GRID เปิดได้สูงสุด 3 ไม้ห่างกัน 0.8 ATR) (28 ธ.ค. 2026 รอบที่ 13) [RULE-17, RULE-28]
    const isBoundedGrid = planId === 'GLOBAL_BOUNDED_GRID';
    const openGridList = (this.ledger.openPositions || []).filter((p) => p.marketId === marketId && p.planUsed === planId);
    const openPos = openGridList[openGridList.length - 1] || null;
    const updateCard = (sigState, zone, statusText, reasonList = []) => {
      const prevCard = this.ledger.latestAnalyses?.[marketId] || {};
      if (!this.ledger.latestAnalyses) this.ledger.latestAnalyses = {};
      this.ledger.latestAnalyses[marketId] = {
        ...prevCard,
        marketId,
        currentPrice: Number(show(price)),
        signal: sigState,
        confirmedSignal: sigState,
        zoneStatus: zone,
        botStatus: statusText,
        reasons: reasonList.length ? reasonList : [statusText],
        updatedAt: new Date(nowMs).toISOString()
      };
    };
    const otherPlanOpen = (this.ledger.openPositions || []).some((p) => p.marketId === marketId && p.planUsed !== planId);
    if (openPos && (!isBoundedGrid || openGridList.length >= 3)) {
      updateCard(openPos.side, planId, `ถือไม้ ${openPos.side} (${planId}${isBoundedGrid ? ` ${openGridList.length}/3` : ''}) @ ${show(openPos.entryPrice)} | SL ${show(openPos.stopLoss)} | TP ${show(openPos.takeProfit)}`);
      return;
    }
    if (closedNow || !isMarketEnabled || otherPlanOpen) {
      updateCard('HOLD', planId, closedNow ? `เพิ่งปิดไม้ ${planId} รอรอบถัดไป` : `รอจังหวะ ${planId}`);
      return;
    }

    // 3) ประเมินสัญญาณจากคลังกลยุทธ์มาตรฐานโลก
    const sig = evaluateGlobalStrategy(planId, { marketId, candles, livePrice: price, spread: Number(brokerCap?.spread || 0) });
    if (!sig) {
      if (openPos) {
        updateCard(openPos.side, planId, `ถือไม้ Grid ${openGridList.length}/3 (${openPos.side}) รอจังหวะถัวหรือปิดรวบ`);
      } else {
        updateCard('HOLD', planId, `กำลังสแกนรอสัญญาณ ${planId}`);
      }
      return;
    }
    // เฉพาะ GLOBAL_BOUNDED_GRID ไม้ที่ 2-3: ต้องฝั่งเดียวกันและราคาห่างจากไม้ล่าสุดอย่างน้อย 0.8 ATR (ไม่เบิ้ล Lot) (28 ธ.ค. 2026 รอบที่ 13) [RULE-17]
    if (isBoundedGrid && openPos) {
      if (openPos.side !== sig.side) return;
      const stepDist = sig.side === 'BUY' ? (Number(openPos.entryPrice) - price) : (price - Number(openPos.entryPrice));
      if (stepDist < atr * 0.8) {
        updateCard(openPos.side, planId, `ถือไม้ Grid ${openGridList.length}/3 (${openPos.side}) @ ${show(openPos.entryPrice)}`);
        return;
      }
    }

    const minDist = Number(brokerCap?.minStopDist || 0);
    if (Math.abs(price - sig.sl) < minDist || Math.abs(sig.tp - price) < minDist) return;
    const isCent = (this.ledger.mt5Status?.currency || this.ledger.accountCurrency) === 'USC';
    const lot = Math.max(0.01, Number(this.ledger.minLot || 0.01));
    let sl = Number(show(sig.sl));
    let tp = Number(show(sig.tp));
    let entryPrice = Number(show(price));
    let mt5Ticket = null;
    let brokerSymbol = marketId;
    if (isMt5) {
      const res = await this.sendBotOrder({ symbol: marketId, side: sig.side, lot, price, sl, tp, ...(mt5Auth || {}) })
        .catch((e) => ({ ok: false, error: e?.message || 'MT5 order failed' }));
      if (!res?.ok) {
        this.pushActivity('MT5_ERROR', marketId, `เปิด ${sig.side} (${planId}) ไม่สำเร็จ: ${res?.error || res?.code || 'MT5 error'}`);
        return;
      }
      mt5Ticket = res.ticket || null;
      entryPrice = Number(res.price || entryPrice);
      sl = Number(res.sl || sl);
      tp = Number(res.tp || tp);
      brokerSymbol = res.symbol || marketId;
    }
    this.ledger.openPositions.push({
      id: `pos_${marketId}_glb_${nowMs}`,
      marketId,
      brokerSymbol,
      mt5Ticket,
      executionMode: this.ledger.executionMode,
      timeframe: 'M1',
      planUsed: planId,
      side: sig.side,
      lot,
      entryPrice,
      initialStopLoss: sl,
      stopLoss: sl,
      takeProfit: tp,
      peakMove: 0,
      atrM1AtEntry: Number(atr.toFixed(spec.decimals)),
      units: computePositionUnits(marketId, lot, isCent),
      spreadAtEntry: Number(brokerCap?.spread || 0),
      slTrailCount: 0,
      strategyPrinciple: `${planId} • ${sig.reason}`,
      reasons: [sig.reason],
      openedAt: new Date(nowMs).toISOString()
    });
    this.pushActivity('GLOBAL_ARENA_OPEN', marketId, `เปิด ${sig.side} ${lot} lot @ ${entryPrice} (${planId}: ${sig.reason}) | SL ${sl} | TP ${tp}`);
    updateCard(sig.side, planId, `เปิด ${sig.side} (${planId}: ${sig.reason}) @ ${entryPrice}`, [sig.reason]);
  }

  /**
   * โหมดแท่งอิ่ม (สวิตช์ ค่าเริ่มต้นปิด): ใช้แทนกฎ 5 นาที เข้าต้นแท่งถัดจากแท่งอิ่ม ปิดเมื่อกลับสี
   * (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17, RULE-28]
   */
  async runFullBarCycle({ marketId, spec, candles = [], livePrice = 0, brokerCap = null, mt5Auth = null, liveMt5Positions = [], mt5PositionsSynced = false, isMarketEnabled = true, feedSource = '' } = {}) {
    const nowMs = typeof this.marketClockFn === 'function' ? this.marketClockFn() : Date.now();
    const price = Number(livePrice || candles[candles.length - 1]?.close || 0);
    if (!(price > 0) || !spec) return;
    const isMt5 = this.ledger.executionMode === 'MT5_LOCAL';
    if (isMt5 && feedSource !== 'MT5_REALTIME') return;
    const m5Bars = aggregateM1ToM5Candles(candles);
    const levels = breakoutLevels(m5Bars);
    if (!levels || Date.now() - levels.barTime > 3 * BREAKOUT_CONFIG.barMs) return;
    this.runtimeCandles[marketId] = candles.slice(-120);
    const cur = m5Bars[m5Bars.length - 1];
    const closedBars = m5Bars.slice(0, -1);
    if (!this.fullBarState) this.fullBarState = {};
    const state = this.fullBarState[marketId] || (this.fullBarState[marketId] = { bar: 0, seenAt: 0, done: true, errAt: 0 });
    // แท่งแรกที่เห็นหลังเปิดบอทไม่เข้า เพราะไม่รู้ว่าเปิดมานานแค่ไหนแล้ว
    if (state.bar !== levels.barTime) {
      state.done = state.bar === 0;
      state.bar = levels.barTime;
      state.seenAt = nowMs;
    }

    // 1) ดูแลไม้: ซิงค์ผลปิดจากโบรกเกอร์ แล้วปิดเมื่อกลับสี
    const kept = [];
    let closedNow = false;
    for (const pos of (this.ledger.openPositions || [])) {
      if (pos.marketId !== marketId || pos.planUsed !== FULL_BAR_PLAN_ID) { kept.push(pos); continue; }
      const live = isMt5 ? liveMt5Positions.find((p) => Number(p.ticket) === Number(pos.mt5Ticket)) : null;
      if (isMt5 && pos.mt5Ticket && mt5PositionsSynced && !live) {
        const deal = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
        const confirmed = Boolean(deal?.ok) && deal.closed !== false && Number(deal.closePrice) > 0;
        if (!confirmed) {
          if (!pos.mt5MissingSince) pos.mt5MissingSince = nowMs;
          if (nowMs - Number(pos.mt5MissingSince) < 120_000) { kept.push(pos); continue; }
        }
        const exact = confirmed && Number.isFinite(Number(deal.netProfit)) ? Number(deal.netProfit) : null;
        this.closePositionRecord(pos, confirmed ? Number(deal.closePrice) : price, confirmed && deal.dealReason ? `MT5_${deal.dealReason}_HIT` : 'MT5_CLOSED_SYNC', { exactPnlUsd: exact });
        closedNow = true;
        continue;
      }
      if (isMt5 && !live) { kept.push(pos); continue; }
      if (live && Number.isFinite(Number(live.profit))) pos.mt5Profit = Number(live.profit);
      const flip = fullBarExitHit(pos.side, price, fullBarExit(pos.side, cur, closedBars, pos.entryBar === levels.barTime));
      const dir = pos.side === 'BUY' ? 1 : -1;
      // บัญชีจำลองไม่มีโบรกเกอร์ตัด SL/TP ให้
      const stop = !isMt5 && (price - pos.stopLoss) * dir <= 0;
      const target = !isMt5 && (price - pos.takeProfit) * dir >= 0;
      if (!flip && !stop && !target) { kept.push(pos); continue; }
      const reason = flip ? 'FULLBAR_COLOR_FLIP' : (stop ? 'FULLBAR_SL' : 'FULLBAR_TP');
      if (isMt5 && pos.mt5Ticket) {
        const res = await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => ({ ok: false }));
        if (!res?.ok) { kept.push(pos); continue; }
      }
      const fill = await this.resolveMt5CloseFill(pos, price, mt5Auth);
      this.closePositionRecord(pos, fill.exitPx, reason, { exactPnlUsd: fill.exactPnl });
      this.pushActivity('FULLBAR_CLOSE', marketId, `ปิด ${pos.side} ${flip ? 'แท่งกลับสี' : reason} ที่ ${price}`);
      closedNow = true;
    }
    this.ledger.openPositions = kept;

    // 2) ข้อความบนหน้าเทรด
    const show = (v) => Number(v).toFixed(spec.decimals);
    const signal = fullBarSide(closedBars[closedBars.length - 1], levels.atr);
    const mine = kept.find((p) => p.marketId === marketId);
    const color = (side) => (side === 'BUY' ? 'เขียว' : 'แดง');
    const exit = mine?.planUsed === FULL_BAR_PLAN_ID ? fullBarExit(mine.side, cur, closedBars, mine.entryBar === levels.barTime) : null;
    const status = mine
      ? (mine.planUsed === FULL_BAR_PLAN_ID ? `ถือ ${mine.side} โหมดแท่งอิ่ม${exit ? ` • ปิดเมื่อราคา${mine.side === 'BUY' ? 'ต่ำกว่า' : 'สูงกว่า'} ${show(exit.level)}` : ''}` : `มีไม้ ${mine.side} ของคู่นี้เปิดอยู่ ไม่เปิดซ้อน`)
      : (!isMarketEnabled ? 'คู่นี้ปิดอยู่ ไม่เข้าไม้'
        : (signal ? `แท่งก่อนเป็นแท่งอิ่ม${color(signal)} รอแท่งนี้เปิดมา${color(signal)}เพื่อ ${signal}` : 'รอแท่งอิ่ม M5'));
    if (!this.ledger.latestAnalyses) this.ledger.latestAnalyses = {};
    this.ledger.latestAnalyses[marketId] = {
      ...(this.ledger.latestAnalyses[marketId] || {}),
      marketId,
      price,
      signal: 'HOLD',
      confirmedSignal: 'HOLD',
      zoneStatus: 'M5_FULL_BAR',
      reasons: [status],
      botStatus: status,
      botThinking: [status],
      chartLines: null,
      recentCandles: this.runtimeCandles[marketId],
      chartFrames: await this.chartFrames(marketId, candles, mt5Auth),
      paused: false,
      disabledByUser: !isMarketEnabled,
      updatedAt: new Date(nowMs).toISOString()
    };

    // 3) เข้าไม้: ตัดสินครั้งเดียวต่อแท่ง ที่รอบแรกหลังครบ 2 วินาที + ผสานปุ่มตัวกรองกลางแบบอิสระ (26 ธ.ค. 2026 ผู้ใช้สั่ง)
    const elapsed = nowMs - state.seenAt;
    if (state.done || elapsed < FULL_BAR_CONFIG.decideAfterMs) return;
    state.done = true;
    if (this.scanAbortRequested || !isMarketEnabled || closedNow || mine || elapsed > FULL_BAR_CONFIG.decideWithinMs) return;
    if (await this.enforceMarketCloseGuard({ marketId, price, mt5Auth, liveMt5Positions, mt5PositionsSynced, nowMs })) return;
    const rawSide = fullBarEntry(signal, cur.open, price);
    if (!rawSide || nowMs - Number(state.errAt || 0) < M1_ENGULF_BOUNCE_CONFIG.errorCooldownMs) return;
    if (!this.tradableMarkets().includes(marketId)) return;
    const guard = this.applyIndependentEntryGuards({ marketId, side: rawSide, price, closedCandles: candles.slice(0, -1) });
    if (guard.blocked) {
      this.ledger.latestAnalyses[marketId].botStatus = guard.reason;
      this.ledger.latestAnalyses[marketId].botThinking = [guard.reason];
      return;
    }
    const side = guard.side;
    const isCent = (this.ledger.mt5Status?.currency || this.ledger.accountCurrency) === 'USC';
    const lot = Math.max(0.01, Number(this.ledger.minLot || 0.01));
    const signalBar = closedBars[closedBars.length - 1];
    let { sl, tp } = backstopStops({ side, price, reverseLevel: side === 'BUY' ? signalBar.low : signalBar.high, atr: levels.atr, digits: spec.decimals, minDist: Number(brokerCap?.minStopDist || 0) });
    let entryPrice = Number(show(price));
    let mt5Ticket = null;
    let brokerSymbol = marketId;
    if (isMt5) {
      const res = await this.sendBotOrder({ symbol: marketId, side, lot, sl, tp, ...(mt5Auth || {}) })
        .catch((e) => ({ ok: false, error: e?.message || 'MT5 order failed' }));
      if (!res?.ok) {
        state.errAt = nowMs;
        this.pushActivity('MT5_ERROR', marketId, `เปิด ${side} (แท่งอิ่ม) ไม่สำเร็จ: ${res?.error || res?.code || 'MT5 error'}`);
        this.logError('trading:fullBarOrder', new Error(res?.error || 'MT5 order failed'), { marketId, side, lot });
        return;
      }
      mt5Ticket = res.ticket || null;
      entryPrice = Number(res.price || entryPrice);
      sl = Number(res.sl || sl);
      tp = Number(res.tp || tp);
      brokerSymbol = res.symbol || marketId;
    }
    this.ledger.openPositions.push({
      id: `pos_${marketId}_m5fb_${nowMs}`,
      marketId,
      brokerSymbol,
      mt5Ticket,
      executionMode: this.ledger.executionMode,
      timeframe: M5_ONLY_TIMEFRAME,
      planUsed: FULL_BAR_PLAN_ID,
      side,
      lot,
      entryPrice,
      initialStopLoss: sl,
      stopLoss: sl,
      takeProfit: tp,
      entryBar: levels.barTime,
      units: computePositionUnits(marketId, lot, isCent),
      srManaged: true,
      spreadAtEntry: Number(brokerCap?.spread || 0),
      slTrailCount: 0,
      strategyPrinciple: `${FULL_BAR_PLAN_ID} • ${side} ตามแท่งอิ่ม`,
      reasons: [status],
      openedAt: new Date(nowMs).toISOString()
    });
    this.pushActivity('FULLBAR_OPEN', marketId, `เปิด ${side} ${lot} lot @ ${entryPrice} (แท่งอิ่ม)`);
  }

  /**
   * AI Vision สั่งเข้าไม้ (สวิตช์ ค่าเริ่มต้นปิด): ใช้แทนกฎ 5 นาที ถามแผนราคาจาก AI แล้วเปิดไม้เมื่อราคาถึง
   * ปิดไม้ด้วย SL/TP ที่โบรกเกอร์ตามแผน ไม่เลื่อนและไม่กลับฝั่ง (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17]
   */
  async runAiPlanCycle({ marketId, spec, candles = [], livePrice = 0, mt5Auth = null, liveMt5Positions = [], mt5PositionsSynced = false, isMarketEnabled = true, feedSource = '' } = {}) {
    const nowMs = Date.now();
    const price = Number(livePrice || candles[candles.length - 1]?.close || 0);
    if (!(price > 0) || !spec) return;
    const isMt5 = this.ledger.executionMode === 'MT5_LOCAL';
    if (isMt5 && feedSource !== 'MT5_REALTIME') return;
    const m5Bars = aggregateM1ToM5Candles(candles);
    const levels = breakoutLevels(m5Bars);
    if (!levels || nowMs - levels.barTime > 3 * BREAKOUT_CONFIG.barMs) return;
    this.runtimeCandles[marketId] = candles.slice(-120);
    if (!this.aiPlans) this.aiPlans = {};
    const state = this.aiPlans[marketId] || (this.aiPlans[marketId] = { askedAt: 0, plan: null, busy: false, note: '' });

    // 1) ซิงค์ไม้ที่โบรกเกอร์ปิดแล้ว (SL/TP ตามแผน)
    const kept = [];
    for (const pos of (this.ledger.openPositions || [])) {
      if (pos.marketId !== marketId || pos.planUsed !== AI_PLAN_ID) { kept.push(pos); continue; }
      if (isMt5) {
        const live = liveMt5Positions.find((p) => Number(p.ticket) === Number(pos.mt5Ticket));
        if (live) { pos.mt5Profit = Number(live.profit) || 0; kept.push(pos); continue; }
        if (!mt5PositionsSynced || !pos.mt5Ticket) { kept.push(pos); continue; }
        const deal = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
        const confirmed = Boolean(deal?.ok) && deal.closed !== false && Number(deal.closePrice) > 0;
        if (!confirmed) {
          if (!pos.mt5MissingSince) pos.mt5MissingSince = nowMs;
          if (nowMs - Number(pos.mt5MissingSince) < 120_000) { kept.push(pos); continue; }
        }
        const exact = confirmed && Number.isFinite(Number(deal.netProfit)) ? Number(deal.netProfit) : null;
        this.closePositionRecord(pos, confirmed ? Number(deal.closePrice) : price, confirmed && deal.dealReason ? `MT5_${deal.dealReason}_HIT` : 'MT5_CLOSED_SYNC', { exactPnlUsd: exact });
        continue;
      }
      const dir = pos.side === 'BUY' ? 1 : -1;
      if ((price - pos.stopLoss) * dir <= 0) { this.closePositionRecord(pos, price, 'AI_PLAN_SL'); continue; }
      if ((price - pos.takeProfit) * dir >= 0) { this.closePositionRecord(pos, price, 'AI_PLAN_TP'); continue; }
      kept.push(pos);
    }
    this.ledger.openPositions = kept;
    const mine = kept.find((p) => p.marketId === marketId);

    // 2) ถามแผนใหม่เมื่อไม่มีไม้ ไม่บล็อกรอบสแกน
    if (isMarketEnabled && !mine && !state.busy && this.askAiPlan && nowMs - state.askedAt >= AI_PLAN_CONFIG.refreshMs) {
      state.askedAt = nowMs;
      state.busy = true;
      this.askAiPlan({ marketId, price, atr: Number(levels.atr.toFixed(spec.decimals)), bars: m5Bars.slice(0, -1) })
        .then((res) => {
          state.plan = res?.ok ? parseAiPlan(res.text, price, levels.atr) : null;
          if (state.plan) state.plan.at = Date.now();
          state.note = state.plan ? '' : (res?.ok ? 'AI ยังไม่เห็นจุดเข้าที่ผ่านเกณฑ์' : `เรียก AI ไม่สำเร็จ: ${res?.error || 'ไม่ทราบสาเหตุ'}`);
        })
        .catch((err) => { state.plan = null; state.note = `เรียก AI ไม่สำเร็จ: ${err?.message || err}`; })
        .finally(() => { state.busy = false; });
    }
    if (state.plan && nowMs - state.plan.at > AI_PLAN_CONFIG.expireMs) state.plan = null;

    // 3) ข้อความและเส้นบนหน้าเทรด
    const show = (v) => Number(v).toFixed(spec.decimals);
    const sides = state.plan?.sides || [];
    const lines = sides.map((s) => `${s.side} ที่ ${show(s.entry)} (SL ${show(s.sl)} / TP ${show(s.tp)})`);
    const status = mine
      ? (mine.planUsed === AI_PLAN_ID ? `ถือ ${mine.side} ตามแผน AI • ปิดเมื่อชน SL ${show(mine.stopLoss)} หรือ TP ${show(mine.takeProfit)}` : `มีไม้ ${mine.side} ของคู่นี้เปิดอยู่ ไม่เปิดซ้อน`)
      : (!isMarketEnabled ? 'คู่นี้ปิดอยู่ ไม่เข้าไม้'
        : (!this.askAiPlan ? 'ยังไม่มี AI ให้ถาม ต้องล็อกอิน Cloud หรือใส่ API Key'
          : (sides.length ? `รอราคาตามแผน AI: ${lines.join(' หรือ ')}` : (state.note || 'กำลังถามแผนจาก AI'))));
    const reasons = [status, ...(state.plan?.reasonTh ? [`👁️ AI ${state.plan.confidence}%: ${state.plan.reasonTh}`] : [])];
    if (!this.ledger.latestAnalyses) this.ledger.latestAnalyses = {};
    this.ledger.latestAnalyses[marketId] = {
      ...(this.ledger.latestAnalyses[marketId] || {}),
      marketId,
      price,
      signal: 'HOLD',
      confirmedSignal: 'HOLD',
      zoneStatus: 'AI_PLAN',
      reasons,
      botStatus: status,
      botThinking: reasons,
      chartLines: { supports: sides.filter((s) => s.side === 'BUY').map((s) => Number(show(s.entry))), resistances: sides.filter((s) => s.side === 'SELL').map((s) => Number(show(s.entry))), wedge: null },
      recentCandles: this.runtimeCandles[marketId],
      chartFrames: await this.chartFrames(marketId, candles, mt5Auth),
      paused: false,
      disabledByUser: !isMarketEnabled,
      updatedAt: new Date(nowMs).toISOString()
    };

    // 4) ราคาถึงแผน: ส่งคำสั่งพร้อม SL/TP ไม้เดียวต่อคู่ + ผสานปุ่มตัวกรองกลางแบบอิสระ (26 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (this.scanAbortRequested || !isMarketEnabled || mine || !state.plan) return;
    if (await this.enforceMarketCloseGuard({ marketId, price, mt5Auth, liveMt5Positions, mt5PositionsSynced, nowMs })) return;
    const hit = aiPlanHit(state.plan, price);
    if (!hit || nowMs - Number(state.errAt || 0) < M1_ENGULF_BOUNCE_CONFIG.errorCooldownMs) return;
    if (!this.tradableMarkets().includes(marketId)) return;
    const guard = this.applyIndependentEntryGuards({ marketId, side: hit.side, price, closedCandles: candles.slice(0, -1) });
    if (guard.blocked) {
      this.ledger.latestAnalyses[marketId].botStatus = guard.reason;
      this.ledger.latestAnalyses[marketId].botThinking = [guard.reason];
      return;
    }
    const finalSide = guard.side;
    const isCent = (this.ledger.mt5Status?.currency || this.ledger.accountCurrency) === 'USC';
    const lot = Math.max(0.01, Number(this.ledger.minLot || 0.01));
    const flipped = finalSide !== hit.side;
    const slDist = Math.abs(price - Number(hit.sl));
    const tpDist = Math.abs(Number(hit.tp) - price);
    const sl = Number(show(flipped ? (finalSide === 'BUY' ? price - slDist : price + slDist) : hit.sl));
    const tp = Number(show(flipped ? (finalSide === 'BUY' ? price + tpDist : price - tpDist) : hit.tp));
    let entryPrice = Number(show(price));
    let mt5Ticket = null;
    let brokerSymbol = marketId;
    if (isMt5) {
      const res = await this.sendBotOrder({ symbol: marketId, side: finalSide, lot, sl, tp, ...(mt5Auth || {}) })
        .catch((e) => ({ ok: false, error: e?.message || 'MT5 order failed' }));
      if (!res?.ok) {
        state.errAt = nowMs;
        this.pushActivity('MT5_ERROR', marketId, `AI Vision เปิด ${finalSide} ไม่สำเร็จ: ${res?.error || res?.code || 'MT5 error'}`);
        this.logError('trading:aiPlanOrder', new Error(res?.error || 'MT5 order failed'), { marketId, side: finalSide, lot });
        return;
      }
      mt5Ticket = res.ticket || null;
      entryPrice = Number(res.price || entryPrice);
      brokerSymbol = res.symbol || marketId;
    }
    state.plan = null; // แผนหนึ่งใช้ได้ไม้เดียว ปิดแล้วถามใหม่
    this.ledger.openPositions.push({
      id: `pos_${marketId}_aip_${nowMs}`,
      marketId,
      brokerSymbol,
      mt5Ticket,
      executionMode: this.ledger.executionMode,
      timeframe: M5_ONLY_TIMEFRAME,
      planUsed: AI_PLAN_ID,
      side: finalSide,
      lot,
      entryPrice,
      initialStopLoss: sl,
      stopLoss: sl,
      takeProfit: tp,
      units: computePositionUnits(marketId, lot, isCent),
      srManaged: true,
      slTrailCount: 0,
      strategyPrinciple: `${AI_PLAN_ID} • ${hit.side} ที่ ${show(hit.entry)} ตามแผน AI`,
      reasons,
      openedAt: new Date(nowMs).toISOString()
    });
    this.pushActivity('AI_PLAN_OPEN', marketId, `AI Vision เปิด ${hit.side} ${lot} lot @ ${entryPrice} | SL ${sl} | TP ${tp}`);
  }

  async runBreakoutCycle({ marketId, spec, candles = [], livePrice = 0, brokerCap = null, mt5Auth = null, liveMt5Positions = [], mt5PositionsSynced = false, isMarketEnabled = true, feedSource = '' } = {}) {
    const nowMs = Date.now();
    const price = Number(livePrice || candles[candles.length - 1]?.close || 0);
    if (!(price > 0) || !spec) return;
    const isMt5 = this.ledger.executionMode === 'MT5_LOCAL';
    const isCent = (this.ledger.mt5Status?.currency || this.ledger.accountCurrency) === 'USC';
    // ราคาจากแหล่งสำรองไม่ตรงกับโบรกเกอร์ ห้ามใช้ตัดสินใจส่งคำสั่งจริง
    if (isMt5 && feedSource !== 'MT5_REALTIME') return;
    const m5Bars = aggregateM1ToM5Candles(candles);
    const levels = breakoutLevels(m5Bars);
    if (!levels || nowMs - levels.barTime > 3 * BREAKOUT_CONFIG.barMs) return;
    const state = this.breakoutStateOf(marketId);
    const m5Closed = m5Bars.slice(0, -1);
    // โหมดเทรนด์ (สวิตช์ ค่าเริ่มต้นปิด): บอทดูเองว่าตอนนี้มีเทรนด์ฝั่งไหน หรือตลาดแคบ (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
    const trendDir = this.ledger.trendModeEnabled === true ? trendDirection(m5Closed) : null;
    // เส้นลิ่มคำนวณเสมอเพื่อวาดบนกราฟโปรแกรมและเว็บ ส่วนการกั้นไม้ขึ้นกับสวิตช์ (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
    const wedge = wedgeLines(m5Closed);
    // กฎเส้นแนวโน้มยอดต่อยอดจากแท่ง M1 (สวิตช์ ค่าเริ่มต้นปิด) (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
    const trend = this.ledger.trendLineEnabled === true && TREND_CONFIG.markets.includes(marketId) ? trendState(candles.slice(0, -1)) : null;
    // กรองแรง Bear จากแท่ง M1 ที่ปิดแล้ว (สวิตช์ ค่าเริ่มต้นปิด) (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
    const bears = this.ledger.bearSellEnabled === true ? bearsPower(candles.slice(0, -1)) : null;
    // สลับบัญชี MT5 หรือโหมดเทรด ยอดขาดทุนของบัญชีเดิมไม่ตามไป
    const login = this.ledger.mt5Status?.login;
    if (isMt5 && login) {
      if (state.account && state.account !== String(login)) Object.assign(state, { net: 0, wait: false, hold: null });
      state.account = String(login);
    }
    if (!this.breakoutErrAt) this.breakoutErrAt = {};
    this.runtimeCandles[marketId] = candles.slice(-120);

    // ล้าง Pending ของกลยุทธ์เดิมที่ค้างอยู่ ไม่ให้เปิดไม้ซ้อน
    const stale = (this.ledger.pendingOrders || []).filter((p) => p.marketId === marketId);
    if (stale.length > 0) {
      for (const p of stale) {
        if (p.executionMode === 'MT5_LOCAL' && p.mt5Ticket) await cancelMt5PendingOrder(p.mt5Ticket, mt5Auth || {}).catch(() => {});
      }
      this.ledger.pendingOrders = this.ledger.pendingOrders.filter((p) => p.marketId !== marketId);
    }

    // ระยะ SL/TP ขั้นต่ำของโบรกเกอร์ (stops level + spread) กันคำสั่งถูกปฏิเสธ
    const minDist = Math.max(0, Number(brokerCap?.minStopDist || 0)) + Math.max(0, Number(brokerCap?.spread || 0));
    let reverseTo = null;
    let closedNow = false;
    const kept = [];
    for (const pos of (this.ledger.openPositions || [])) {
      if (pos.marketId !== marketId || pos.planUsed !== BREAKOUT_PLAN_ID || this.scanAbortRequested) { kept.push(pos); continue; }
      const live = pos.mt5Ticket ? liveMt5Positions.find((p) => Number(p.ticket) === Number(pos.mt5Ticket)) : null;
      // ไม้ที่ผู้ใช้เปิดเองบน MT5: ไม่แตะ
      if (live && live.magic !== undefined && Number(live.magic) !== 20261130) { kept.push(pos); continue; }
      if (isMt5 && pos.mt5Ticket && mt5PositionsSynced && !live) {
        const deal = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
        const confirmed = Boolean(deal?.ok) && deal.closed !== false && Number(deal.closePrice) > 0;
        if (!confirmed) {
          if (!pos.mt5MissingSince) pos.mt5MissingSince = nowMs;
          if (nowMs - Number(pos.mt5MissingSince) < 120_000) { kept.push(pos); continue; }
        }
        const reason = confirmed && deal.dealReason ? `MT5_${deal.dealReason}_HIT` : 'MT5_CLOSED_SYNC';
        const exact = confirmed && Number.isFinite(Number(deal.netProfit)) ? Number(deal.netProfit) : null;
        this.closePositionRecord(pos, confirmed ? Number(deal.closePrice) : price, reason, { exactPnlUsd: exact });
        continue;
      }
      if (isMt5 && !live) { kept.push(pos); continue; }
      if (live) {
        if (Number.isFinite(Number(live.profit))) pos.mt5Profit = Number(live.profit);
        if (Number(live.sl) > 0) pos.stopLoss = Number(live.sl);
        if (Number(live.tp) > 0) pos.takeProfit = Number(live.tp);
      }
      // ระยะกำไรเป็นราคา วัดจากราคาที่จะปิดได้จริง (priceCurrent ของ MT5 รวม spread แล้ว)
      const closePrice = Number(live?.priceCurrent) > 0 ? Number(live.priceCurrent) : price;
      const move = pos.side === 'BUY' ? closePrice - Number(pos.entryPrice) : Number(pos.entryPrice) - closePrice;
      pos.peakMove = Math.max(Number(pos.peakMove || 0), move);
      pos.reverseLevel = followReverseLevel(pos, price, levels);

      // ขาดทุนสะสมทยอยคืนทีละไม้ ไม่ต้องรอไม้เดียวคืนครบ (20 ธ.ค. 2026 ผู้ใช้สั่ง)
      // ตัดกำไรแบบเดิม ย่อ 30% หลังถึงเกณฑ์จับยอด และกลับฝั่งตามราคาอย่างเดียว ไม่ใช้ Bears (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
      // สวิตช์กันทุน + เลื่อน SL ใช้แทนการย่อ 30% (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-28]
      const trailOn = this.ledger.slTrailEnabled === true;
      const autoBeOn = this.ledger.autoBrainEnabled !== false;
      const floor = trailOn ? trailFloor(pos.peakMove, levels.atr) : null;
      const autoBe = !trailOn && autoBeOn ? autoBreakEvenFloor(pos.peakMove, levels.atr) : null;
      const lockFloor = floor !== null ? floor : autoBe;
      const peakExit = trailOn
        ? floor !== null && move <= floor
        : (this.ledger.peakCloseEnabled !== false && isPeakExit(pos.peakMove, move, startMoveFor(marketId, levels.atr))) || (autoBe !== null && move <= autoBe);
      const reverseOn = this.ledger.reverseFlipEnabled !== false;
      const reverse = !peakExit && reverseOn && isReverseHit(pos.side, price, pos.reverseLevel);
      // บัญชีจำลองไม่มีโบรกเกอร์ตัด SL ให้ เมื่อปิดกฎกลับฝั่งต้องตัดที่ SL กันเหนียวเอง
      const backstop = !reverseOn && !isMt5 && Number(pos.stopLoss) > 0 && isReverseHit(pos.side, price, Number(pos.stopLoss));
      if (backstop) {
        this.closePositionRecord(pos, price, 'BREAKOUT_BACKSTOP');
        closedNow = true;
        continue;
      }
      if (peakExit || reverse) {
        let ok = true;
        if (isMt5 && pos.mt5Ticket) {
          const res = await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => ({ ok: false }));
          ok = Boolean(res?.ok);
        }
        if (!ok) { kept.push(pos); continue; }
        const fill = await this.resolveMt5CloseFill(pos, price, mt5Auth);
        // ปิดเก็บกำไรแล้วหยุดดูท่าที รอเข้าสูตรรอบใหม่
        if (peakExit) startPeakHold(state, levels.barTime);
        const peakReason = trailOn ? 'BREAKOUT_SL_TRAIL' : (autoBe !== null && move <= autoBe ? 'BREAKOUT_AUTO_BE' : 'BREAKOUT_PEAK_RETRACE');
        this.closePositionRecord(pos, fill.exitPx, peakExit ? peakReason : 'BREAKOUT_REVERSE', { exactPnlUsd: fill.exactPnl });
        this.pushActivity('BREAKOUT_CLOSE', marketId, peakExit
          ? `ปิดเก็บกำไร ${pos.side}: ราคาวิ่งเข้าทางสุด ${pos.peakMove.toFixed(spec.decimals)} ย่อเหลือ ${move.toFixed(spec.decimals)}`
          : `ปิด ${pos.side} กลับฝั่ง: ราคา ${price} ทะลุ ${pos.reverseLevel.toFixed(spec.decimals)}`);
        // กลับฝั่งแล้วรอบเป็นกำไร: ไม่เปิดฝั่งตรงข้าม พักรอแนว
        // โหมดเทรนด์: หลังรอบกำไรยังกลับฝั่งได้ถ้าฝั่งใหม่ตรงกับเทรนด์
        const nextSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
        // โหมดตรงข้าม: ปิดแล้วไม่กลับฝั่งต่อ รอสัญญาณใหม่
        if (reverse && !pos.inverted && this.ledger.inverseModeEnabled !== true && this.ledger.confirmCloseEnabled !== true && (!state.wait || nextSide === trendDir)) reverseTo = nextSide;
        else closedNow = true;
        continue;
      }

      const stops = backstopStops({ side: pos.side, price, reverseLevel: pos.reverseLevel, atr: levels.atr, sl: Number(pos.stopLoss || 0), tp: Number(pos.takeProfit || 0), digits: spec.decimals, minDist, marketId: autoBeOn ? marketId : '', capTp: autoBeOn });
      // เลื่อน SL ที่โบรกเกอร์มาที่ระดับล็อกด้วย เผื่อโปรแกรมล่ม เลื่อนเข้าหากำไรเท่านั้น
      if (lockFloor !== null) {
        const dir = pos.side === 'BUY' ? 1 : -1;
        const lock = Number((Number(pos.entryPrice) + dir * lockFloor).toFixed(spec.decimals));
        if ((price - lock) * dir > minDist && (!(stops.sl > 0) || (lock - stops.sl) * dir > 0)) {
          stops.sl = lock;
          stops.changed = stops.changed || lock !== Number(pos.stopLoss || 0);
        }
      }
      if (stops.changed && nowMs - Number(pos.stopsTriedAt || 0) >= M1_ENGULF_BOUNCE_CONFIG.slModifyCooldownMs) {
        pos.stopsTriedAt = nowMs;
        let ok = true;
        if (isMt5 && pos.mt5Ticket) {
          const res = await modifyMt5Position(pos.mt5Ticket, { sl: stops.sl, tp: stops.tp }, mt5Auth || {}).catch(() => ({ ok: false }));
          ok = Boolean(res?.ok);
        }
        if (ok) {
          pos.stopLoss = stops.sl;
          pos.takeProfit = stops.tp;
          pos.slTrailCount = Number(pos.slTrailCount || 0) + 1;
        }
      }
      kept.push(pos);
    }
    this.ledger.openPositions = kept;

    if (this.ledger.levelWaitEnabled === false) state.wait = false;
    // โหมดเทรนด์: มีเทรนด์ไม่ต้องรอแนวรับ/ต้าน
    const waitActive = Boolean(state.wait) && !trendDir;
    const waiting = waitActive && !kept.some((p) => p.marketId === marketId);
    const sr = waiting ? waitLevels(await this.loadBreakoutM15(marketId, candles, mt5Auth)) : null;
    const show = (v) => (v === null || v === undefined ? '-' : v.toFixed(spec.decimals));
    const debt = Math.max(0, -Number(state.net || 0));
    const lines = waiting
      ? { supports: sr?.support ? [sr.support] : [], resistances: sr?.resistance ? [sr.resistance] : [] }
      : { supports: [levels.sellBelow], resistances: [levels.buyAbove] };

    this.ledger.latestAnalyses[marketId] = {
      ...(this.ledger.latestAnalyses[marketId] || {}),
      marketId,
      price,
      signal: 'HOLD',
      confirmedSignal: 'HOLD',
      zoneStatus: waiting ? 'M5_BREAKOUT_WAIT_SR' : 'M5_BREAKOUT',
      reasons: [...(state.hold ? ['ปิดเก็บกำไรแล้ว หยุดดูท่าที รอเข้าสูตรรอบใหม่'] : []), waiting
        ? `กฎ 5 นาที: มีกำไรครบรอบแล้ว รอ Buy ที่แนวรับ ${show(sr?.buyAt)} หรือ Sell ที่แนวต้าน ${show(sr?.sellAt)}`
        : `กฎแท่ง 5 นาที: Buy เหนือ ${show(levels.buyAbove)} / Sell ใต้ ${show(levels.sellBelow)}${debt > 0 ? ` • ต้องกู้ขาดทุน ${debt.toFixed(2)}` : ''}`],
      chartLines: { supports: lines.supports.map((v) => Number(v.toFixed(spec.decimals))), resistances: lines.resistances.map((v) => Number(v.toFixed(spec.decimals))), wedge: wedge ? { type: wedge.type, upper: wedge.upperPoints, lower: wedge.lowerPoints } : null },
      recentCandles: this.runtimeCandles[marketId],
      chartFrames: await this.chartFrames(marketId, candles, mt5Auth),
      paused: false,
      disabledByUser: !isMarketEnabled,
      updatedAt: new Date(nowMs).toISOString()
    };

    // คำบอกว่าบอทกำลังทำอะไร แสดงบนหน้าเทรดทั้งโปรแกรมและเว็บ ไม่มีผลต่อการตัดสินใจ (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-4, RULE-17]
    const say = (status) => { this.ledger.latestAnalyses[marketId].botStatus = status; };
    const ENTRY_TEXT = { break: 'ราคาทะลุแท่ง 5 นาที', level: 'ราคาถึงแนวรับ/แนวต้าน', reverse: 'กลับฝั่งจากไม้ก่อน' };
    const mine = kept.find((p) => p.marketId === marketId);
    // ความคิดของบอทเป็นข้อๆ ให้หน้าเทรดทั้งโปรแกรมและเว็บ (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
    this.ledger.latestAnalyses[marketId].botThinking = botThinking({
      price, digits: spec.decimals, levels, sideways: isSideways(m5Closed), trendDir: trendDirection(m5Closed), trendMode: this.ledger.trendModeEnabled === true,
      wedge: this.ledger.wedgeWaitEnabled === true ? wedge : null, trend, pos: mine?.planUsed === BREAKOUT_PLAN_ID ? mine : null,
      sr, waiting, debt, startMove: startMoveFor(marketId, levels.atr), hold: Boolean(state.hold), inverse: this.ledger.inverseModeEnabled === true, bears, marketId, confirm: this.ledger.confirmCloseEnabled === true, trailOn: this.ledger.slTrailEnabled === true,
      peakClose: this.ledger.peakCloseEnabled !== false, reverseFlip: this.ledger.reverseFlipEnabled !== false
    });
    if (mine) {
      say(mine.planUsed !== BREAKOUT_PLAN_ID
        ? `มีไม้ ${mine.side} ของคู่นี้เปิดอยู่ ไม่เปิดซ้อน`
        : `ถือ ${mine.side}${mine.inverted ? ' (โหมดตรงข้าม)' : ''} (เข้าเพราะ${ENTRY_TEXT[mine.entryBy] || 'กฎ 5 นาที'}) • ${this.ledger.slTrailEnabled === true ? (trailFloor(Number(mine.peakMove || 0), levels.atr) === null ? 'รอกำไรถึงจุดเลื่อน SL' : 'เลื่อน SL ตามกำไรแล้ว') : (Number(mine.peakMove || 0) >= startMoveFor(marketId, levels.atr) ? 'กำลังจับยอด ปิดเมื่อกำไรย่อ 30%' : 'รอกำไรถึงเกณฑ์จับยอด')} • กลับฝั่งถ้าราคาทะลุอีกด้าน`
          .replace(/กำลังจับยอด ปิดเมื่อกำไรย่อ 30%|รอกำไรถึงเกณฑ์จับยอด/, (text) => (this.ledger.peakCloseEnabled === false ? 'ปิดกฎย่อ 30% อยู่' : text))
          .replace('กลับฝั่งถ้าราคาทะลุอีกด้าน', this.ledger.reverseFlipEnabled === false ? 'ปิดกฎกลับฝั่งอยู่ ตัดขาดทุนที่ SL' : 'กลับฝั่งถ้าราคาทะลุอีกด้าน'));
    } else if (!isMarketEnabled) say('คู่นี้ปิดอยู่ ไม่เข้าไม้');
    else if (closedNow) say(state.hold ? 'ปิดเก็บกำไรแล้ว หยุดดูก่อน รอสัญญาณรอบใหม่' : 'เพิ่งปิดไม้ รอรอบถัดไป');

    // เข้าไม้: ไม้เดียวต่อคู่ และฝั่งเดิมไม่เข้าซ้ำในแท่งเดิม
    if (this.scanAbortRequested || !isMarketEnabled || closedNow || mine) return;
    let side;
    // รอแท่ง 1 นาทีปิด (สวิตช์ ค่าเริ่มต้นปิด): บอทเลือกเองว่าตามหรือสวน แทนโหมดตรงข้าม (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-28]
    const confirmOn = this.ledger.confirmCloseEnabled === true;
    const lastM1 = candles[candles.length - 2];
    const hit = confirmOn && !waitActive && lastM1 && parseCandleTimeMs(lastM1.openTime || lastM1.time) >= levels.barTime ? confirmEntry(lastM1, price, levels) : null;
    if (waitActive) {
      side = sr?.buyAt && price <= sr.buyAt ? 'BUY' : (sr?.sellAt && price >= sr.sellAt ? 'SELL' : null);
    } else if (confirmOn) {
      side = hit?.signal || null;
    } else {
      side = reverseTo || (price >= levels.buyAbove ? 'BUY' : (price <= levels.sellBelow ? 'SELL' : null));
    }
    // ช่วงหยุดดูหลังปิดเก็บกำไร: ยังไม่เปิดไม้
    if (!peakHoldAllows(state, side, levels.barTime)) return say('ปิดเก็บกำไรแล้ว หยุดดูก่อน รอสัญญาณรอบใหม่');
    if (!side) {
      return say(waitActive
        ? `รอ Buy ใกล้แนวรับ ${show(sr?.buyAt)} หรือ Sell ใกล้แนวต้าน ${show(sr?.sellAt)}`
        : `รอราคาเบรก: Buy เหนือ ${show(levels.buyAbove)} / Sell ใต้ ${show(levels.sellBelow)}`);
    }
    // รอบกำไรแล้วแต่มีเทรนด์: เข้าได้เฉพาะฝั่งเดียวกับเทรนด์
    if (state.wait && trendDir && side !== trendDir) return say(`มีเทรนด์ ${trendDir} ไม่เข้า ${side} สวนเทรนด์`);
    if (!waitActive && !reverseTo && state[side] === levels.barTime) return say(`แท่งนี้เข้า ${side} ไปแล้ว รอแท่งใหม่`);
    // ทรงลิ่มที่ยังไม่หลุดเส้น: รอ ไม่เปิดไม้
    if (this.ledger.wedgeWaitEnabled === true && !wedgeAllows(side, price, wedge)) return say(`ถึงจุด ${side} แล้วแต่ยังไม่เข้า: อยู่ในทรงลิ่ม รอหลุดเส้น${wedge.type === 'RISING' ? 'ล่างแล้วค่อย Sell' : 'บนแล้วค่อย Buy'}`);
    // แตะเส้นแนวโน้มแล้ว: งด Buy
    // โหมดตรงข้าม (สวิตช์ ค่าเริ่มต้นปิด): ตัวกรองตัดสินสัญญาณเดิม แล้วเปิดฝั่งตรงข้าม กฎเส้นแนวโน้มกั้นฝั่งที่เปิดจริง
    // (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-28]
    const signalSide = side;
    const inverted = confirmOn ? Boolean(hit?.fade) : this.ledger.inverseModeEnabled === true;
    if (inverted) side = side === 'BUY' ? 'SELL' : 'BUY';
    // กรองแรง Bear (สวิตช์): Bear ยังแรง ไม้ที่จะเป็น Buy เปลี่ยนเป็น Sell (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-28]
    const toSell = !bearSellAllows(side, bears, marketId);
    if (toSell && reverseTo) return say(`ไม่กลับฝั่งเป็น BUY: แรง Bear ${bears.toFixed(2)} ยังแรง`);
    if (toSell) side = 'SELL';
    if (!trendAllows(side, trend)) return say('ถึงจุด BUY แล้วแต่ยังไม่เข้า: ราคาชนเส้นแนวโน้มด้านบน');
    // ปุ่มกันเมฆและกันไล่ราคาทำงานอิสระในกฎ 5 นาทีด้วย (26 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-28]
    if (this.ledger.cloudGuardEnabled === true) {
      const cloudRes = evaluateCloudGuard({ marketId, price, closedCandles: candles.slice(0, -1) });
      if (cloudRes?.blocked) return say(cloudRes.reason || 'ข้าม: ราคาอยู่ในเมฆ Ichimoku');
    }
    if (this.ledger.chaseGuardEnabled === true) {
      const chaseRes = evaluateChaseGuard({ marketId, side, price, closedCandles: candles.slice(0, -1) });
      if (chaseRes?.blocked) return say(chaseRes.reason || `ข้าม ${side}: กันไล่ราคา`);
    }
    if (nowMs - Number(this.breakoutErrAt[marketId] || 0) < M1_ENGULF_BOUNCE_CONFIG.errorCooldownMs) {
      const lastReason = this.breakoutErrMsg?.[marketId];
      return say(lastReason ? `งดเข้าชั่วคราว: ${lastReason}` : 'ส่งคำสั่งไม่สำเร็จเมื่อครู่ รอลองใหม่');
    }
    if (!this.tradableMarkets().includes(marketId)) return say('คู่นี้ยังเทรดไม่ได้ตอนนี้');

    const lot = Math.max(0.01, Number(this.ledger.minLot || 0.01));
    const fromLevel = waitActive;
    // ไม้ตรงข้าม: จุดกลับฝั่งต้องห่างราคาอย่างน้อย 1 แท่ง M5 เพราะแนวเบรกอยู่ติดราคาเข้า
    const reverseLevel = fromLevel || inverted ? levelEntryReverse(side, price, levels) : nextReverseLevel(side, 0, levels);
    let entryPrice = Number(price.toFixed(spec.decimals));
    const autoCapOn = this.ledger.autoBrainEnabled !== false;
    let { sl, tp } = backstopStops({ side, price, reverseLevel, atr: levels.atr, digits: spec.decimals, minDist, marketId: autoCapOn ? marketId : '', capTp: autoCapOn });
    let mt5Ticket = null;
    let brokerSymbol = marketId;
    if (isMt5) {
      const res = await this.sendBotOrder({ symbol: marketId, side, lot, price: entryPrice, sl, tp, ...(mt5Auth || {}) })
        .catch((e) => ({ ok: false, error: e?.message || 'MT5 order failed' }));
      if (!res?.ok) {
        this.breakoutErrAt[marketId] = nowMs;
        const msg = String(res?.error || res?.code || 'MT5 error');
        if (!this.breakoutErrMsg) this.breakoutErrMsg = {};
        this.breakoutErrMsg[marketId] = msg.slice(0, 100);
        this.pushActivity('MT5_ERROR', marketId, `เปิด ${side} (M5 Breakout) ไม่สำเร็จ: ${msg}`);
        this.logError('trading:breakoutOrder', new Error(msg), { marketId, side, lot });
        return say(`เปิด ${side} ไม่สำเร็จ: ${msg.slice(0, 120)}`);
      }
      mt5Ticket = res.ticket || null;
      entryPrice = Number(res.price || entryPrice);
      sl = Number(res.sl || sl);
      tp = Number(res.tp || tp);
      brokerSymbol = res.symbol || marketId;
    }
    state[signalSide] = levels.barTime;
    state.wait = false;
    state.hold = null;
    this.ledger.openPositions.push({
      id: `pos_${marketId}_m5bo_${nowMs}`,
      marketId,
      brokerSymbol,
      mt5Ticket,
      executionMode: this.ledger.executionMode,
      timeframe: M5_ONLY_TIMEFRAME,
      planUsed: BREAKOUT_PLAN_ID,
      side,
      entryBy: fromLevel ? 'level' : (reverseTo ? 'reverse' : 'break'),
      lot,
      entryPrice,
      initialStopLoss: sl,
      stopLoss: sl,
      takeProfit: tp,
      reverseLevel,
      fromLevel,
      inverted: inverted && !toSell,
      peakMove: 0,
      units: computePositionUnits(marketId, lot, isCent),
      srManaged: true, // SL/TP ดูแลโดยกฎนี้เอง สูตรเลื่อน SL เดิมไม่ยุ่ง
      spreadAtEntry: Number(brokerCap?.spread || 0),
      mfePoints: 0,
      maePoints: 0,
      slTrailCount: 0,
      strategyPrinciple: `${BREAKOUT_PLAN_ID} • ${side} ${fromLevel ? 'ที่แนวรับแนวต้าน' : 'ทะลุไส้แท่ง 5 นาทีก่อนหน้า'}`,
      reasons: this.ledger.latestAnalyses[marketId].reasons,
      openedAt: new Date(nowMs).toISOString()
    });
    say(`เพิ่งเปิด ${side} (${fromLevel ? ENTRY_TEXT.level : (reverseTo ? ENTRY_TEXT.reverse : ENTRY_TEXT.break)})`);
    this.pushActivity('BREAKOUT_OPEN', marketId, `เปิด ${side} ${lot} lot @ ${entryPrice} (SL กันเหนียว ${sl})`);
  }

  async runM1EngulfBounceCycle({ marketId, spec, candles = [], livePrice = 0, brokerCap = null, mt5Auth = null, liveMt5Positions = [], liveMt5PendingOrders = [], mt5PositionsSynced = false, isMarketEnabled = true } = {}) {
    const nowMs = Date.now();
    const price = Number(livePrice || candles[candles.length - 1]?.close || 0);
    if (!(price > 0) || !spec) return;
    const isMt5 = this.ledger.executionMode === 'MT5_LOCAL';
    const isCent = (this.ledger.mt5Status?.currency || this.ledger.accountCurrency) === 'USC';
    if (!this.m1ErrAt) this.m1ErrAt = {};
    if (!this.m1NoMoneyUntil) this.m1NoMoneyUntil = {};
    if (!this.m1SlModifyErrAt) this.m1SlModifyErrAt = {};
    if (!this.ledger.m1EngulfState || typeof this.ledger.m1EngulfState !== 'object') {
      this.ledger.m1EngulfState = {};
    }

    const slSettings = await this.loadOrderManagerSlSettings(marketId);
    // คำนวณ ATR14 ล่วงหน้าก่อนลูปดูแลไม้เปิด เพื่อป้องกัน ReferenceError (TDZ) ตอนซิงค์ Stop Order สวนทาง (15 ธ.ค. 2026 ผู้ใช้สั่ง)
    const atr14 = calcATR(candles.slice(-30), 14);

    // 0) ไม่ใช้ Pending Orders → ล้าง Pending ค้างของคู่นี้
    const pendHere = (this.ledger.pendingOrders || []).filter((p) => p.marketId === marketId);
    if (pendHere.length > 0) {
      for (const cp of pendHere) {
        if (cp.executionMode === 'MT5_LOCAL' && cp.mt5Ticket) {
          await cancelMt5PendingOrder(cp.mt5Ticket, mt5Auth || {}).catch(() => {});
        }
      }
      this.ledger.pendingOrders = (this.ledger.pendingOrders || []).filter((p) => p.marketId !== marketId);
    }

    // 1) ดูแลไม้ที่เปิดอยู่: Sync ปิดไม้จาก MT5 + เลื่อน SL อัตโนมัติทุก Scan ตามสูตร Order Manager อิงเส้นราคา
    const kept = [];
    for (const pos of (this.ledger.openPositions || [])) {
      // ไม้ของกลยุทธ์อื่นให้เจ้าของดูแล ที่เหลือ (รวมไม้เก่า) ดูแลตามสูตร Order Manager
      if (pos.marketId !== marketId || OTHER_STRATEGY_PLANS.has(pos.planUsed) || this.scanAbortRequested) { kept.push(pos); continue; }
      const liveMt5 = pos.mt5Ticket ? liveMt5Positions.find((mp) => Number(mp.ticket) === Number(pos.mt5Ticket)) : null;

      // กรณีไม้ถูกปิดบน MT5 แล้ว (ชน SL กันทุน / SL Trailing / ปิดมือ)
      if (isMt5 && pos.mt5Ticket && mt5PositionsSynced && !liveMt5) {
        const dealInfo = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
        const confirmed = Boolean(dealInfo?.ok) && dealInfo.closed !== false && Number(dealInfo.closePrice) > 0;
        if (!confirmed) {
          // รอ Deal ปิดจาก MT5 สูงสุด 2 นาที เกินนั้นบันทึกด้วยราคาประมาณ เพื่อไม่ให้ไม้หายจากประวัติ (16 ธ.ค. 2026 ผู้ใช้สั่ง)
          if (!pos.mt5MissingSince) pos.mt5MissingSince = nowMs;
          if (nowMs - Number(pos.mt5MissingSince) < 120_000) { kept.push(pos); continue; }
        }
        const exitPx = confirmed ? Number(dealInfo.closePrice) : price;
        const exactPnl = (confirmed && Number.isFinite(Number(dealInfo.netProfit))) ? Number(dealInfo.netProfit) : null;
        const dealReason = confirmed ? dealInfo.dealReason : '';
        let reason = 'MT5_CLOSED_SYNC';
        if (dealReason === 'TP') reason = 'MT5_TP_HIT';
        else if (dealReason === 'SL') reason = (pos.trailingActivated || pos.breakEvenActivated) ? 'MT5_TRAILING_SL_HIT' : 'MT5_SL_HIT';
        else if (dealReason === 'STOP_OUT') reason = 'MT5_STOP_OUT';
        this.closePositionRecord(pos, exitPx, reason, { exactPnlUsd: exactPnl });
        continue;
      }

      if (liveMt5) {
        if (Number.isFinite(Number(liveMt5.profit))) pos.mt5Profit = Number(liveMt5.profit);
        if (Number(liveMt5.sl) > 0) pos.stopLoss = Number(liveMt5.sl);
      }

      // เก็บสถิติ MFE (กำไรสูงสุดที่เคยไปถึง) และ MAE (ติดลบสูงสุดที่เคยลาก) แบบเรียลไทม์ทุก Scan (15 ธ.ค. 2026 ผู้ใช้สั่ง)
      const favDist = pos.side === 'BUY' ? Math.max(0, price - Number(pos.entryPrice || 0)) : Math.max(0, Number(pos.entryPrice || 0) - price);
      const advDist = pos.side === 'BUY' ? Math.max(0, Number(pos.entryPrice || 0) - price) : Math.max(0, price - Number(pos.entryPrice || 0));
      pos.mfePoints = Math.max(Number(pos.mfePoints || 0), Number(favDist.toFixed(spec.decimals + 1)));
      pos.maePoints = Math.max(Number(pos.maePoints || 0), Number(advDist.toFixed(spec.decimals + 1)));

      // โหมดเงากฎ SL ทอง: จดผลอย่างเดียว ไม่ปิดไม้และไม่ขยับ SL จริง (17 ธ.ค. 2026 ผู้ใช้สั่ง)
      if (isMt5) {
        try { goldSlShadow.observe(pos, { candles, brokerCap, nowMs }); } catch { /* เงาพังต้องไม่กระทบการดูแลไม้ */ }
      }

      // คำนวณและเลื่อน SL อัตโนมัติทุก Scan (สูตร Order Manager อิงเส้นราคา: กันทุน → ล็อกกำไรขยับตามเรื่อยๆ)
      const trail = computeM1OrderManagerTrailingSl({
        pos,
        marketId,
        livePrice: price,
        brokerCap,
        slSettings,
        decimals: spec.decimals
      });
      if (trail.shouldMove) {
        const lastModErr = Number(this.m1SlModifyErrAt[pos.id] || 0);
        if (isMt5 && pos.mt5Ticket) {
          if ((nowMs - lastModErr) >= M1_ENGULF_BOUNCE_CONFIG.slModifyCooldownMs) {
            const modRes = await modifyMt5Position(pos.mt5Ticket, { sl: trail.newSl, tp: Number(pos.takeProfit || 0) }, mt5Auth || {})
              .catch((e) => ({ ok: false, error: e?.message || 'Modify SL failed' }));
            if (modRes?.ok) {
              pos.stopLoss = Number(modRes.sl || trail.newSl);
              pos.slTrailCount = Number(pos.slTrailCount || 0) + 1;
              if (trail.isBreakEven) pos.breakEvenActivated = true;
              if (trail.isLockProfit) pos.trailingActivated = true;
              this.pushActivity(
                'M1_SL_TRAIL',
                marketId,
                `เลื่อน SL ${pos.side} #${pos.mt5Ticket}: ${trail.oldSl} → ${pos.stopLoss} (${trail.ruleReason} @ ${trail.refPrice})`
              );
            } else {
              this.m1SlModifyErrAt[pos.id] = nowMs;
            }
          }
        } else {
          pos.stopLoss = trail.newSl;
          pos.slTrailCount = Number(pos.slTrailCount || 0) + 1;
          if (trail.isBreakEven) pos.breakEvenActivated = true;
          if (trail.isLockProfit) pos.trailingActivated = true;
          this.pushActivity(
            'M1_SL_TRAIL',
            marketId,
            `เลื่อน SL ${pos.side}: ${trail.oldSl} → ${pos.stopLoss} (${trail.ruleReason} @ ${trail.refPrice})`
          );
        }
      }

      // ซิงค์ Stop Order สวนทาง (SELL_STOP / BUY_STOP) ทุก Scan สำหรับทุกไม้ของทุกคู่เงิน (15 ธ.ค. 2026 ผู้ใช้สั่ง)
      // - Auto-Link Pending จริงบน MT5 (liveMt5PendingOrders) เข้ากับ pos.slReversePending เพื่อให้ไม้ที่ Adopt/Restart เลื่อน Stop Order เดิมได้ทันที
      // - ใช้ modifyMt5PendingOrder (TRADE_ACTION_MODIFY) เลื่อนราคาแบบ In-Place ก่อนเสมอ ลดโอกาสลบแล้วสร้างใหม่ไม่ผ่าน
      // - หาก SL ล็อกกำไรสุทธิพ้นระยะ Slippage Buffer แล้ว → ยกเลิก Stop Order ทันที ไม่ให้เปิดไม้สวนเมื่อปิดกำไร
      if (!this.m1RevSyncErrAt) this.m1RevSyncErrAt = {};
      if (!isMarketEnabled || !this.isSlReverseOn()) pos.slReversePending = null;
      if (isMt5 && mt5PositionsSynced && isMarketEnabled && this.isSlReverseOn()) {
        const expectedType = pos.side === 'BUY' ? 'SELL_STOP' : 'BUY_STOP';
        const mappedBrokerSym = String(this.ledger.mt5Status?.symbols?.[marketId] || '').toUpperCase();
        const curTicket = Number(pos.slReversePending?.ticket || 0);
        let matchedLivePend = curTicket > 0
          ? liveMt5PendingOrders.find((mo) => Number(mo.ticket) === curTicket)
          : null;
        if (!matchedLivePend) {
          matchedLivePend = liveMt5PendingOrders.find((mo) => {
            if (mo.magic !== undefined && Number(mo.magic) !== 20261130) return false; // ไม่ดึง Stop Order ที่ผู้ใช้วางมือมาเป็นของบอท
            const moSym = String(mo.symbol || '').toUpperCase();
            const symMatch = moSym.startsWith(marketId) || (mappedBrokerSym && moSym === mappedBrokerSym);
            return symMatch && String(mo.orderType || '').toUpperCase() === expectedType;
          }) || null;
        }
        if (matchedLivePend) {
          pos.slReversePending = {
            ticket: Number(matchedLivePend.ticket),
            pendingType: expectedType,
            side: pos.side === 'BUY' ? 'SELL' : 'BUY',
            triggerPrice: Number(matchedLivePend.priceOpen || pos.slReversePending?.triggerPrice || 0),
            sl: Number(matchedLivePend.sl || pos.slReversePending?.sl || 0),
            lot: Number(matchedLivePend.volume || pos.lot || 0.01)
          };
        } else if (curTicket > 0) {
          // Ticket เดิมหายไปจาก MT5 แล้ว (อาจถูก Trigger หรือยกเลิกไปแล้ว) → เคลียร์เพื่อสร้างใหม่ได้หากจำเป็น
          pos.slReversePending = null;
        }
        // บังคับ Single-Active Stop Order (v2.201.0): กวาดลบ BUY_STOP/SELL_STOP ส่วนเกินหรือของไม้เก่าที่ค้างบน MT5 ให้เหลือไม่เกิน 1 ไม้ต่อคู่เงิน (15 ธ.ค. 2026 ผู้ใช้สั่ง)
        const keepStopTicket = Number(pos.slReversePending?.ticket || 0);
        await this.cancelStaleStopOrdersForMarket(marketId, keepStopTicket, mt5Auth, liveMt5PendingOrders);
      }
      const recStatusTrail = this.ledger.recoveryLedger?.[marketId];
      // Safety Cancel Pending: หาก Recovery ครบ maxAttempts (capped) แล้วแต่ยังมี Stop Order ค้างอยู่บน MT5 ให้ยกเลิกทันที (15 ธ.ค. 2026 ผู้ใช้สั่ง)
      if (recStatusTrail?.capped && pos.slReversePending) {
        const cappedTicket = pos.slReversePending.ticket;
        if (isMt5 && cappedTicket) {
          await cancelMt5PendingOrder(cappedTicket, mt5Auth || {}).catch(() => {});
        }
        pos.slReversePending = null;
        this.pushActivity(
          'SL_REVERSE_CANCEL',
          marketId,
          `ยกเลิก Stop Order สวนทาง (${pos.side}) อัตโนมัติ เนื่องจาก Recovery ครบโควตาสูงสุด (capped)`
        );
      }
      const lastRevErr = Number(this.m1RevSyncErrAt[pos.id] || 0);
      if (this.isSlReverseOn() && isMarketEnabled && Number(pos.stopLoss) > 0 && !recStatusTrail?.capped && (nowMs - lastRevErr) >= M1_ENGULF_BOUNCE_CONFIG.slModifyCooldownMs) {
        const revSync = evaluateSlZoneReverseSync({
          pos,
          newSl: pos.stopLoss,
          marketId,
          brokerCap,
          slSettings,
          decimals: spec.decimals,
          atrM1: atr14
        });
        if (revSync.action === 'CANCEL_STOP' && pos.slReversePending) {
          const oldTicket = pos.slReversePending.ticket;
          if (isMt5 && oldTicket) {
            await cancelMt5PendingOrder(oldTicket, mt5Auth || {}).catch(() => {});
          }
          pos.slReversePending = null;
          this.pushActivity(
            'SL_REVERSE_CANCEL',
            marketId,
            `ยกเลิก Stop Order สวนทาง (${pos.side}) เนื่องจาก SL=${pos.stopLoss} ล็อกกำไรพ้น Slippage Buffer (+${revSync.slippageBuffer})`
          );
        } else if (revSync.action === 'MOVE_STOP' && revSync.revSetup?.ok) {
          const oldTrigger = pos.slReversePending?.triggerPrice || 0;
          if (isMt5) {
            const oldTicket = pos.slReversePending?.ticket || null;
            let finalRes = null;
            if (oldTicket) {
              // เลื่อนราคา In-Place บน Ticket เดิมก่อน (Atomic) เพื่อไม่ให้ Stop Order หายกลางทาง
              finalRes = await modifyMt5PendingOrder(
                oldTicket,
                {
                  price: revSync.revSetup.triggerPrice,
                  sl: revSync.revSetup.reverseSl,
                  tp: 0
                },
                mt5Auth || {}
              ).catch(() => ({ ok: false }));
            }
            if (!finalRes?.ok) {
              // Fallback: หาก Modify ไม่ผ่านหรือยังไม่มี Ticket ให้ลบของเดิม (ถ้ามี) แล้วสร้างใหม่
              if (oldTicket) {
                await cancelMt5PendingOrder(oldTicket, mt5Auth || {}).catch(() => {});
              }
              finalRes = await sendMt5PendingOrder({
                symbol: marketId,
                side: revSync.revSetup.reverseSide,
                orderType: revSync.revSetup.pendingType,
                price: revSync.revSetup.triggerPrice,
                lot: revSync.revSetup.lot,
                sl: revSync.revSetup.reverseSl,
                tp: 0,
                comment: 'Telmenty SL-Reverse Trail',
                ...(mt5Auth || {})
              }).catch(() => ({ ok: false }));
            }
            if (finalRes?.ok) {
              const appliedTrigger = Number(finalRes.price || revSync.revSetup.triggerPrice);
              const appliedSl = Number(finalRes.sl || revSync.revSetup.reverseSl);
              pos.slReversePending = {
                ticket: finalRes.ticket || oldTicket || null,
                pendingType: revSync.revSetup.pendingType,
                side: revSync.revSetup.reverseSide,
                triggerPrice: appliedTrigger,
                sl: appliedSl,
                lot: revSync.revSetup.lot
              };
              this.pushActivity(
                'SL_REVERSE_MOVE',
                marketId,
                `${oldTrigger > 0 ? 'เลื่อน' : 'สร้าง'} ${revSync.revSetup.pendingType} ตาม SL (${revSync.reason}): ${oldTrigger > 0 ? `${oldTrigger} → ` : ''}${appliedTrigger} (Buffer ${revSync.slippageBuffer})`
              );
            } else {
              // หากลบของเก่าไปแล้วและสร้างใหม่ไม่ผ่าน ให้เคลียร์ state ไม่ให้ค้าง triggerPrice เก่า
              if (oldTicket) pos.slReversePending = null;
              this.m1RevSyncErrAt[pos.id] = nowMs;
            }
          } else {
            pos.slReversePending = {
              ticket: null,
              pendingType: revSync.revSetup.pendingType,
              side: revSync.revSetup.reverseSide,
              triggerPrice: revSync.revSetup.triggerPrice,
              sl: revSync.revSetup.reverseSl,
              lot: revSync.revSetup.lot
            };
            this.pushActivity(
              'SL_REVERSE_MOVE',
              marketId,
              `${oldTrigger > 0 ? 'เลื่อน' : 'สร้าง'} ${revSync.revSetup.pendingType} ตาม SL (${revSync.reason}): ${oldTrigger > 0 ? `${oldTrigger} → ` : ''}${revSync.revSetup.triggerPrice} (Buffer ${revSync.slippageBuffer})`
            );
          }
        }
      }

      // Universal Auto Break-Even & Software Profit-Protection Guard (29 ธ.ค. 2026 รอบที่ 15 & 17 Thanaphon Phetsuwan สั่ง) [RULE-17, RULE-28]:
      // 1) Universal Auto-BE: ทำงานกับทุกกลยุทธ์ 100% (ไม่เว้น srManaged) เมื่อราคาวิ่งบวก >= 60% ของระยะ SL หรือกำไรสูงสุด >= $1.00 -> เลื่อน SL มาที่ Entry + Spread (be_reached = 1)
      // 2) Profit-Protection Guard: ล็อกกำไรขั้นต่ำไม่ต่ำกว่า 35% ของ MFE สูงสุด (ไม่ปิดทิ้งตอนเหลือแค่ +$0.09 หลังเคยบวก +$2.59)
      const guardTrailDist = Number(slSettings?.trailDistance || 0);
      const guardPipSize = Number(slSettings?.pipSize || Math.pow(10, -spec.decimals));
      const guardSpread = Math.max(0, Number(pos.spreadAtEntry || 0), Number(brokerCap?.spread || 0));
      const guardSlDist = Math.abs(Number(pos.entryPrice || 0) - Number(pos.initialStopLoss || pos.stopLoss || 0));
      const curSlInLoss = pos.side === 'BUY'
        ? (Number(pos.stopLoss || 0) < Number(pos.entryPrice || 0))
        : (Number(pos.stopLoss || 0) > Number(pos.entryPrice || 0));
      const mfeUsdNow = Number(pos.mfePoints || 0) * Number(pos.lot || 0.01) * getValuePerLotPerPoint(marketId);
      const hitBeTrigger = (guardSlDist > 0 && Number(pos.mfePoints || 0) >= guardSlDist * 0.60) || mfeUsdNow >= 1.0;
      if (curSlInLoss && hitBeTrigger) {
        const beBuf = Math.max(guardPipSize * 2, guardSpread * 1.2);
        const beSl = Number((pos.side === 'BUY'
          ? (Number(pos.entryPrice) + beBuf)
          : (Number(pos.entryPrice) - beBuf)).toFixed(spec.decimals));
        let beApplied = true;
        if (isMt5 && pos.mt5Ticket) {
          const beRes = await modifyMt5PositionSl(pos.mt5Ticket, beSl, Number(pos.takeProfit || 0), mt5Auth || {}).catch(() => ({ ok: false }));
          beApplied = Boolean(beRes?.ok);
        }
        if (beApplied) {
          pos.stopLoss = beSl;
          pos.breakEvenActivated = true;
          pos.beReached = true;
          pos.slTrailCount = Number(pos.slTrailCount || 0) + 1;
          this.pushActivity('AUTO_BE', marketId, `เลื่อน SL กันทุนอัตโนมัติ (${pos.side} @ ${beSl}) หลังวิ่งบวก >= 60% ของระยะ SL`);
        }
      }
      const guardFloor = Math.max(guardPipSize * 2, guardTrailDist * 0.08, guardSpread * 1.5, Number(pos.mfePoints || 0) * 0.35);
      const guardTrigger = Math.max(guardTrailDist * 0.50, guardSlDist * 0.50, guardPipSize * 2, guardFloor + guardPipSize * 2);
      const stillSlInLoss = pos.side === 'BUY'
        ? (Number(pos.stopLoss || 0) < Number(pos.entryPrice || 0))
        : (Number(pos.stopLoss || 0) > Number(pos.entryPrice || 0));
      if (!pos.srManaged && guardTrailDist > 0 && stillSlInLoss && Number(pos.mfePoints || 0) >= guardTrigger && favDist <= guardFloor && favDist >= 0) {
        let closedOk = true;
        if (isMt5 && pos.mt5Ticket) {
          const closeRes = await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => ({ ok: false }));
          closedOk = Boolean(closeRes?.ok);
        }
        if (closedOk) {
          const guardFill = await this.resolveMt5CloseFill(pos, price, mt5Auth);
          this.closePositionRecord(pos, guardFill.exitPx, 'PROFIT_PROTECT_GUARD_CLOSE', { exactPnlUsd: guardFill.exactPnl });
          this.pushActivity(
            'PROFIT_PROTECT_CLOSE',
            marketId,
            `ปิดกันกำไรหาย (${pos.side} @ ${price}) หลังเคยบวกสูงสุด +${pos.mfePoints} แต่ราคาถอยกลับใกล้ทุนขณะ SL ยังไม่พ้นทุน`
          );
          continue;
        }
      }

      // Peak-Profit Retrace Close (v2.199.0 / v2.207.0): ป้องกันกำไรหดหายครอบคลุมทั้ง 6 คู่เงินและทุกขนาด Lot (16 ธ.ค. 2026 ผู้ใช้สั่ง)
      // 1) เกณฑ์สัดส่วนคู่เงิน: mfePoints >= 0.80x trailDistance แล้วถอยลงมาเหลือ <= 65% ของยอด Peak
      // 2) เกณฑ์ยอดเงิน USD: กำไรสูงสุดเคยแตะ >= $6.00 แล้วถอยลงมาเหลือ <= 60% ของยอด Peak (เช่น ขึ้น $12 ถอยแตะ $7.20 ปิดเก็บทันที)
      const valPerLotPtPeak = getValuePerLotPerPoint(marketId);
      const peakPnlUsd = Number((Number(pos.mfePoints || 0) * Number(pos.lot || 0.01) * valPerLotPtPeak).toFixed(2));
      const curFavPnlUsd = Number((favDist * Number(pos.lot || 0.01) * valPerLotPtPeak).toFixed(2));
      const peakArmDist = guardTrailDist * 0.80;
      const hitDistPeakRetrace = guardTrailDist > 0
        && Number(pos.mfePoints || 0) >= peakArmDist
        && favDist > 0
        && favDist <= Number(pos.mfePoints) * 0.65;
      const hitUsdPeakRetrace = peakPnlUsd >= 6.0
        && curFavPnlUsd > 0
        && curFavPnlUsd <= peakPnlUsd * 0.60;
      if (!pos.srManaged && this.isPeakRetraceOn(marketId) && (hitDistPeakRetrace || hitUsdPeakRetrace)) {
        let peakClosedOk = true;
        if (isMt5 && pos.mt5Ticket) {
          const closeRes = await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => ({ ok: false }));
          peakClosedOk = Boolean(closeRes?.ok);
        }
        if (peakClosedOk) {
          const peakFill = await this.resolveMt5CloseFill(pos, price, mt5Auth);
          this.closePositionRecord(pos, peakFill.exitPx, 'PEAK_PROFIT_RETRACE_CLOSE', { exactPnlUsd: peakFill.exactPnl });
          this.pushActivity(
            'PEAK_PROFIT_CLOSE',
            marketId,
            `ปิดเก็บกำไร Peak Retrace (${pos.side} @ ${price}) หลังทำกำไรสูงสุด +${pos.mfePoints} (+$${peakPnlUsd}) แล้วถอยลงมาเหลือ +${Number(favDist.toFixed(spec.decimals))} (+$${curFavPnlUsd})`
          );
          continue;
        }
      }

      // ตรวจสอบเป้าปิดกันทุนของระบบ Recovery: หากมีขาดทุนสะสมของตลาดนี้ และกำไรลอยตัวถึงยอดคืนทุนแล้ว ให้ปิดทันทีเพื่อกันทุน (15 ธ.ค. 2026 ผู้ใช้สั่ง)
      const recState = this.ledger.recoveryLedger?.[marketId] || null;
      const valPerLotPt = getValuePerLotPerPoint(marketId);
      const livePnlEst = Number(((pos.side === 'BUY' ? (price - Number(pos.entryPrice || price)) : (Number(pos.entryPrice || price) - price)) * Number(pos.lot || 0.01) * valPerLotPt).toFixed(2));
      const recCheck = evaluateRecoveryBreakevenClose({ pos, floatingPnlUsd: livePnlEst, recoveryState: recState });
      if (recCheck.shouldClose) {
        if (isMt5 && pos.mt5Ticket) {
          const closeRes = await closeMt5Position(pos.mt5Ticket, mt5Auth || {})
            .catch((e) => ({ ok: false, error: e?.message || 'Close recovery failed' }));
          if (closeRes?.ok) {
            const recFill = await this.resolveMt5CloseFill(pos, Number(closeRes.price || price), mt5Auth);
            this.closePositionRecord(pos, recFill.exitPx, 'RECOVERY_BREAKEVEN_CLOSE', { exactPnlUsd: recFill.exactPnl });
            this.pushActivity('RECOVERY_CLOSE', marketId, `ปิดกันทุน Recovery สำเร็จ (${pos.side} +$${livePnlEst.toFixed(2)} >= เป้า $${recCheck.targetUsd.toFixed(2)}) — ล้างยอดขาดทุนสะสมแล้ว`);
            continue;
          }
        } else {
          this.closePositionRecord(pos, price, 'RECOVERY_BREAKEVEN_CLOSE');
          this.pushActivity('RECOVERY_CLOSE', marketId, `ปิดกันทุน Recovery สำเร็จ (${pos.side} +$${livePnlEst.toFixed(2)} >= เป้า $${recCheck.targetUsd.toFixed(2)}) — ล้างยอดขาดทุนสะสมแล้ว`);
          continue;
        }
      }

      // โหมด Paper: ปิดไม้เมื่อราคาชน SL (หรือ TP หากมีค่า > 0) และเปิดไม้สวนทันทีหากมี SL-Zone Stop-Reverse
      if (!isMt5 || !pos.mt5Ticket) {
        const refClosePx = pos.side === 'BUY'
          ? (Number(brokerCap?.bid) > 0 ? Number(brokerCap.bid) : price)
          : (Number(brokerCap?.ask) > 0 ? Number(brokerCap.ask) : (price + Math.max(0, Number(brokerCap?.spread || 0))));
        const hitSL = Number(pos.stopLoss) > 0 && (pos.side === 'BUY' ? refClosePx <= Number(pos.stopLoss) : refClosePx >= Number(pos.stopLoss));
        const hitTP = Number(pos.takeProfit) > 0 && (pos.side === 'BUY' ? refClosePx >= Number(pos.takeProfit) : refClosePx <= Number(pos.takeProfit));
        if (hitSL || hitTP) {
          const reason = hitSL
            ? ((pos.trailingActivated || pos.breakEvenActivated) ? 'M1_TRAILING_SL_CLOSE' : 'STOP_LOSS')
            : 'TAKE_PROFIT_CAP';
          this.closePositionRecord(pos, hitSL ? Number(pos.stopLoss) : Number(pos.takeProfit), reason);
          // หากโดน SL ขาดทุนและมี Pending Stop-Reverse ที่วางไว้ตรงโซน SL + ยังไม่เกิน Safety Cap -> เปิดไม้สวนทันที
          const afterRec = this.ledger.recoveryLedger?.[marketId];
          if (hitSL && isMarketEnabled && pos.slReversePending && afterRec?.active && !afterRec?.capped) {
            const rev = pos.slReversePending;
            const nextRevSetup = computeSlZoneReverseSetup({
              side: rev.side,
              stopLoss: rev.sl,
              lot: rev.lot,
              marketId,
              brokerCap,
              slSettings,
              decimals: spec.decimals,
              atrM1: Number(pos.atrM1AtEntry || 0)
            });
            kept.push({
              id: `pos_${marketId}_rec_${nowMs}`,
              marketId,
              brokerSymbol: pos.brokerSymbol || marketId,
              mt5Ticket: null,
              executionMode: this.ledger.executionMode,
              timeframe: M5_ONLY_TIMEFRAME,
              planUsed: M1_ENGULF_BOUNCE_PLAN_ID,
              side: rev.side,
              lot: rev.lot,
              entryPrice: rev.triggerPrice,
              initialStopLoss: rev.sl,
              stopLoss: rev.sl,
              takeProfit: 0,
              units: computePositionUnits(marketId, rev.lot, isCent),
              riskUsd: Number((Math.abs(rev.triggerPrice - rev.sl) * rev.lot * valPerLotPt).toFixed(2)),
              score: 60,
              probability: 60,
              atr14: Number(pos.atr14 || 0),
              atrM1AtEntry: Number(pos.atrM1AtEntry || 0),
              spreadAtEntry: Number(brokerCap?.spread || 0),
              htfTrendM5: pos.htfTrendM5 || 'SIDEWAY',
              mfePoints: 0,
              maePoints: 0,
              slTrailCount: 0,
              zoneStatus: 'SL_ZONE_RECOVERY',
              strategyPrinciple: `SL_ZONE_RECOVERY (${rev.pendingType}) • เป้าคืนทุน $${afterRec.accumulatedLossUsd.toFixed(2)}`,
              reasons: [`เปิดไม้สวนอัตโนมัติที่โซน SL (${rev.pendingType} @ ${rev.triggerPrice}) เพื่อเก็บยอดขาดทุนสะสม $${afterRec.accumulatedLossUsd.toFixed(2)}`],
              trailingActivated: false,
              breakEvenActivated: false,
              isRecoveryOrder: true,
              slReversePending: nextRevSetup.ok ? {
                ticket: null,
                pendingType: nextRevSetup.pendingType,
                side: nextRevSetup.reverseSide,
                triggerPrice: nextRevSetup.triggerPrice,
                sl: nextRevSetup.reverseSl,
                lot: nextRevSetup.lot
              } : null,
              openedAt: new Date(nowMs).toISOString()
            });
            this.pushActivity('RECOVERY_OPEN', marketId, `เปิดไม้สวน ${rev.pendingType} ${rev.lot} lot @ ${rev.triggerPrice} (เป้าคืนทุน $${afterRec.accumulatedLossUsd.toFixed(2)}, รอบ ${afterRec.attempts + 1}/${SL_RECOVERY_CONFIG.maxAttempts})`);
          }
          continue;
        }
      }
      kept.push(pos);
    }
    this.ledger.openPositions = kept;

    if (!this.isSlReverseOn() && mt5PositionsSynced && this.ledger.executionMode === 'MT5_LOCAL') {
      await this.cancelStaleStopOrdersForMarket(marketId, 0, mt5Auth, liveMt5PendingOrders);
    }

    // 2) ประเมินสัญญาณ M1 2-Candle Body Engulfing + รอเด้งทะลุ High/Low พร้อมคง State ลง ledger.json [RULE-19]
    const prevState = this.ledger.m1EngulfState[marketId] || {};
    const m1Eval = evaluateM1EngulfBounceSignal({
      candles,
      livePrice: price,
      brokerCap,
      pendingSetup: prevState.pendingSetup || null,
      lastTradedSetupKey: Number(prevState.lastTradedSetupKey || 0),
      decimals: spec.decimals
    });
    this.ledger.m1EngulfState[marketId] = {
      pendingSetup: m1Eval.activeSetup || null,
      lastTradedSetupKey: Number(prevState.lastTradedSetupKey || 0),
      updatedAt: new Date(nowMs).toISOString()
    };

    const closes = candles.slice(-60).map((c) => Number(c.close));
    const rsi14 = calcRSI(closes.slice(-30), 14);
    const ema20Now = closes.length >= 20 ? closes.slice(-20).reduce((a, b) => a + b, 0) / 20 : price;
    const ema50Now = closes.length >= 50 ? closes.slice(-50).reduce((a, b) => a + b, 0) / 50 : ema20Now;
    const trendGap = atr14 > 0 ? (ema20Now - ema50Now) / atr14 : 0;
    const htfTrendM5 = trendGap >= 0.45 ? 'UP' : (trendGap <= -0.45 ? 'DOWN' : 'SIDEWAY');

    const fillPrice = resolveEntryFillPrice(m1Eval.signal, price, brokerCap);
    let previewSl = m1Eval.signal !== 'HOLD'
      ? resolveM1InitialSl({ marketId, side: m1Eval.signal, entryPrice: fillPrice, brokerCap, slSettings, decimals: spec.decimals, atrM1: atr14 })
      : null;
    // SL/TP อิงแนวรับ-แนวต้านบนแท่ง M5 (18 ธ.ค. 2026 ผู้ใช้สั่ง): SL พ้นแนวจริง, TP 65% ของระยะไปแนวตรงข้าม
    let srPlan = null;
    if (previewSl && this.isSrStopOn(marketId)) {
      srPlan = computeSrStopTargets({ side: m1Eval.signal, entryPrice: fillPrice, candles, brokerCap, decimals: spec.decimals });
      if (srPlan.ok) previewSl = { ...previewSl, stopLoss: srPlan.stopLoss, stopDist: srPlan.stopDist };
    }

    const highs = candles.slice(-20).map((c) => Number(c.high));
    const lows = candles.slice(-20).map((c) => Number(c.low));
    const supportLevel = lows.length ? Number(Math.min(...lows).toFixed(spec.decimals)) : price;
    const resistanceLevel = highs.length ? Number(Math.max(...highs).toFixed(spec.decimals)) : price;

    if (!this.ledger.latestAnalyses) this.ledger.latestAnalyses = {};
    if (!this.runtimeCandles) this.runtimeCandles = {};
    this.runtimeCandles[marketId] = candles.slice(-120);

    const reasons = [
      m1Eval.reason,
      `SL อิงเส้นราคา: Trail ${slSettings.trailDistance} | Lock ≥ ${slSettings.minLockProfit} | BE +${slSettings.breakEvenPips} pip`
    ];
    // คำนวณ Session Context (🌐 โซนเวลา / 📅 สรุปเมื่อวาน / 🧠 จิตวิทยาตลาด) + ปฏิทินข่าวรายคู่ + แนวโน้มใหญ่ 4H/1H/1D (15 ธ.ค. 2026 ผู้ใช้สั่ง)
    this.refreshEconomicCalendarIfNeeded();
    const marketNews = evaluateEconomicCalendarLock(this.calendarCache?.events || [], nowMs, marketId);
    const htfSet = this.getOrRefreshHtfCandles(marketId, candles, isMt5, mt5Auth);
    const htfTrend = evaluateM1HtfTrendBias(htfSet);
    const sessionContext = detectMarketSessionContext(candles, rsi14, m1Eval.zoneStatus || 'MID_RANGE', 'NEUTRAL', new Date(nowMs));
    const aiRefreshMs = 90_000;
    const aiCached = this.aiCache?.[marketId];
    // หากยังไม่มีผลจาก Cloud AI ให้ใช้ Local-Quant แสดงบน Card ทันที เพื่อไม่ให้ค้าง "รอ ~90วิ" ตลอดไป (16 ธ.ค. 2026 ผู้ใช้สั่ง)
    const aiData = aiCached?.data || {
      ok: true,
      signal: m1Eval.signal || 'HOLD',
      confidence: Math.max(50, Math.min(85, Math.round(Number(m1Eval.score || 60)))),
      modelUsed: 'Local-Quant',
      reasonTh: `${htfTrend?.labelTh || 'แนวโน้มกลาง'} • RSI ${Number(rsi14 || 50).toFixed(1)} • ${m1Eval.reason || 'กำลังติดตามราคาเรียลไทม์'}`,
      sessionSummary: sessionContext?.yesterdaySummary || ''
    };
    const aiTtlSec = aiCached?.nextAt ? Math.max(0, Math.round((aiCached.nextAt - nowMs) / 1000)) : 30;
    if (aiData?.reasonTh) {
      reasons.unshift(`AI (${aiData.modelUsed || 'LLM'}): ${aiData.reasonTh}`);
    }

    const analysisSnapshot = {
      ...(this.ledger.latestAnalyses[marketId] || {}),
      marketId,
      price,
      atr14: Number(atr14.toFixed(spec.decimals + 2)),
      rsi14: Number(rsi14.toFixed(1)),
      ema20: Number(ema20Now.toFixed(spec.decimals)),
      ema50: Number(ema50Now.toFixed(spec.decimals)),
      htfTrendM5,
      supportLevel,
      resistanceLevel,
      compositeScore: m1Eval.score,
      winProbability: m1Eval.score,
      stopLoss: previewSl ? previewSl.stopLoss : 0,
      takeProfit: srPlan?.ok ? srPlan.takeProfit : 0,
      // เส้นแนวรับ/แนวต้าน/จุดรอเข้า/แผน SL-TP ให้กราฟวาดทับ (18 ธ.ค. 2026 ผู้ใช้สั่ง)
      chartLines: buildChartLines({ candles, price, activeSetup: m1Eval.activeSetup, signal: m1Eval.signal, srPlan, previewSl, decimals: spec.decimals }),
      signal: m1Eval.signal,
      confirmedSignal: m1Eval.signal,
      activePlan: M1_ENGULF_BOUNCE_PLAN_ID,
      zoneStatus: m1Eval.zoneStatus || 'M1_SCAN_WAIT',
      sessionContext,
      marketNews,
      htfTrend,
      recovery: this.ledger.recoveryLedger?.[marketId] || null,
      aiAnalysis: aiData,
      aiTtlSec,
      reasons,
      // ใส่แท่งล่าสุดทุกรอบ ไม่งั้นแท่งที่ค้างมาจากตอน PAUSED จะถูกก๊อปต่อและกราฟไม่ขยับ (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
      recentCandles: this.runtimeCandles[marketId],
      paused: false,
      disabledByUser: !isMarketEnabled,
      updatedAt: new Date().toISOString()
    };
    this.ledger.latestAnalyses[marketId] = analysisSnapshot;

    // Cloud AI ใช้แสดงบนการ์ดเท่านั้น: ผลไม่เข้า aiCache จึงไม่มีผลกับ AI Veto / การเข้าไม้ (16 ธ.ค. 2026 ผู้ใช้สั่ง)
    this.requestAiDisplay(marketId, analysisSnapshot, { enabled: isMarketEnabled });
    if (!this.ledger.activePlans || typeof this.ledger.activePlans !== 'object') this.ledger.activePlans = {};
    this.ledger.activePlans[marketId] = M1_ENGULF_BOUNCE_PLAN_ID;

    // 3) เข้า 1 ไม้ต่อคู่เงินเมื่อราคาเด้งผ่าน High (SELL) หรือ Low (BUY) ของแท่งก่อนหน้า
    const hasOwnPos = kept.some((p) => p.marketId === marketId);
    if (this.scanAbortRequested || !isMarketEnabled || hasOwnPos || m1Eval.signal === 'HOLD' || !previewSl) return;
    // ไม่มีแนวรับ/แนวต้านรองรับชัดเจน = ไม่เข้าไม้ (18 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (srPlan && !srPlan.ok) {
      analysisSnapshot.zoneStatus = 'M1_SR_NO_LEVEL';
      analysisSnapshot.signal = 'HOLD';
      analysisSnapshot.confirmedSignal = 'HOLD';
      analysisSnapshot.reasons = [...(analysisSnapshot.reasons || []), `ข้ามไม้: ไม่มีแนวรับ/แนวต้านรองรับชัดเจน (${srPlan.reason})`];
      this.ledger.latestAnalyses[marketId] = analysisSnapshot;
      return;
    }
    // ตรวจ AI Direction Veto Gate: หาก AI มั่นใจ >= 70% ว่าสวนทางกับสัญญาณ M1 ให้บล็อกไม้เพื่อลดโอกาสโดน SL (15 ธ.ค. 2026 ผู้ใช้สั่ง)
    const aiVeto = evaluateAiDirectionVeto({ signal: m1Eval.signal, aiData, minConfidence: 70 });
    if (aiVeto.blocked) {
      analysisSnapshot.zoneStatus = 'M1_AI_VETO_BLOCK';
      analysisSnapshot.signal = 'HOLD';
      analysisSnapshot.confirmedSignal = 'HOLD';
      analysisSnapshot.reasons = [...(analysisSnapshot.reasons || []), aiVeto.reasonTh];
      this.ledger.latestAnalyses[marketId] = analysisSnapshot;
      return;
    }
    if (nowMs < Number(this.m1NoMoneyUntil[marketId] || 0)) return;
    if ((nowMs - Number(this.m1ErrAt[marketId] || 0)) < M1_ENGULF_BOUNCE_CONFIG.errorCooldownMs) return;

    // ด่านกันแพ้รัวๆ (15 ธ.ค. 2026 ผู้ใช้สั่ง):
    // 3.0) ข่าวแดงเศรษฐกิจแรงสูง ±30 นาที (High Impact News Blackout)
    if (marketNews?.locked) {
      this.ledger.latestAnalyses[marketId].zoneStatus = 'NEWS_BLACKOUT_HOLD';
      this.ledger.latestAnalyses[marketId].reasons.unshift(marketNews.reason);
      this.pushActivity('NEWS_BLACKOUT_HOLD', marketId, marketNews.reason);
      return;
    }
    // 3.1) SL Cooldown 3 นาทีหลังโดน SL ขาดทุน (กันยิงไม้ซ้ำเข้าแท่งเดิมภายในไม่กี่วินาที)
    const slCdUntil = Number(this.m1SlCooldownUntil?.[marketId] || 0);
    if (nowMs < slCdUntil) {
      const remSec = Math.ceil((slCdUntil - nowMs) / 1000);
      this.ledger.latestAnalyses[marketId].zoneStatus = 'M1_SL_COOLDOWN';
      this.ledger.latestAnalyses[marketId].reasons.unshift(`พักหลังโดน SL อีก ${remSec} วินาที (กันแพ้ซ้ำแท่งเดิม)`);
      return;
    }
    // 3.2) เคารพสถานะ Quarantine ของสมอง AI ในช่วงเวลา ICT ปัจจุบัน (ตาราง agent_brain_buckets)
    const sessionWin = get4HourSessionWindow([], nowMs).label;
    const bKey = `${marketId}__${M1_ENGULF_BOUNCE_PLAN_ID}__${sessionWin}`;
    const bRow = this.aiMemory?.buckets?.[bKey];
    if (bRow?.quarantined && (!bRow.quarantinedUntil || Number(bRow.quarantinedUntil) > nowMs)) {
      this.ledger.latestAnalyses[marketId].zoneStatus = 'M1_BRAIN_QUARANTINED';
      this.ledger.latestAnalyses[marketId].reasons.unshift(`สมอง AI กักกันช่วง ${sessionWin} ชั่วคราว (แพ้ติด ${bRow.consecutiveLosses || 0} ไม้)`);
      return;
    }
    if (isChronicLosingBucket(bRow, nowMs)) {
      this.ledger.latestAnalyses[marketId].zoneStatus = 'M1_BRAIN_QUARANTINED';
      this.ledger.latestAnalyses[marketId].reasons.unshift(`สมอง AI พักช่วง ${sessionWin} 7 วัน (${bRow.trades} ไม้ ชนะ ${bRow.winRate}% ขาดทุนสุทธิ)`);
      return;
    }
    // 3.3) กรองไม่ให้สวนเทรนด์แรง (Strong Breakout Impulse Guard)
    if ((htfTrendM5 === 'UP' && rsi14 >= 68 && m1Eval.signal === 'SELL') || (htfTrendM5 === 'DOWN' && rsi14 <= 32 && m1Eval.signal === 'BUY')) {
      this.ledger.latestAnalyses[marketId].zoneStatus = 'M1_IMPULSE_FILTER';
      this.ledger.latestAnalyses[marketId].reasons.unshift(`ข้ามการสวนเทรนด์แรง (${htfTrendM5} • RSI ${rsi14.toFixed(1)})`);
      return;
    }
    // 3.4) กรองทิศทางตามแนวโน้มใหญ่ 4H + 1H + 1D (ยึด 4H+1H หรือ 1H+1D ตรงกัน) (17 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (htfTrend?.hasHtfData && htfTrend.allowedSide !== m1Eval.signal) {
      this.ledger.latestAnalyses[marketId].zoneStatus = 'M1_HTF_TREND_FILTER';
      this.ledger.latestAnalyses[marketId].reasons.unshift(`ข้าม ${m1Eval.signal} เพื่อกันโดนลาก SL: ${htfTrend.reason}`);
      return;
    }
    // 3.43) ต้นทุน spread ของ ETH/SOL เทียบกับช่วงแกว่ง (19 ธ.ค. 2026 ผู้ใช้สั่ง)
    const spreadCost = evaluateSpreadCost({ marketId, spread: Number(brokerCap?.spread || 0), closedCandles: candles.slice(0, -1) });
    if (spreadCost.blocked) {
      this.ledger.latestAnalyses[marketId].zoneStatus = 'M1_SPREAD_COST';
      this.ledger.latestAnalyses[marketId].reasons.unshift(spreadCost.reason);
      return;
    }
    // 3.45) กันไล่ราคา (เปิด/ปิดได้จากหน้าเทรด) แท่งสุดท้ายยังไม่ปิดจึงไม่นับ (18 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (this.ledger.chaseGuardEnabled !== false) {
      const chase = evaluateChaseGuard({ marketId, side: m1Eval.signal, price, closedCandles: candles.slice(0, -1) });
      if (chase.blocked) {
        this.ledger.latestAnalyses[marketId].zoneStatus = 'M1_CHASE_GUARD';
        this.ledger.latestAnalyses[marketId].reasons.unshift(chase.reason);
        return;
      }
    }
    // 3.47) กันเมฆ Ichimoku ของทอง (เปิด/ปิดได้จากหน้าเทรด) (19 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (this.ledger.cloudGuardEnabled !== false) {
      const cloud = evaluateCloudGuard({ marketId, price, closedCandles: candles.slice(0, -1) });
      if (cloud.blocked) {
        this.ledger.latestAnalyses[marketId].zoneStatus = 'M1_CLOUD_GUARD';
        this.ledger.latestAnalyses[marketId].reasons.unshift(cloud.reason);
        return;
      }
    }
    // 3.5) Spike Guard เฉพาะ 5 คู่ที่กำไรต่ำกว่า $100 (ไม่แตะ BTCUSD 100%) (17 ธ.ค. 2026 ผู้ใช้สั่ง)
    const spikeGuard = evaluateNonBtcSpikeGuard({ marketId, candles, atrM1: atr14 });
    if (spikeGuard.blocked) {
      this.ledger.latestAnalyses[marketId].zoneStatus = 'M1_SPIKE_GUARD';
      this.ledger.latestAnalyses[marketId].reasons.unshift(spikeGuard.reason);
      return;
    }

    const minLot = Math.max(0.01, Number(this.ledger.minLot || 0.01));
    const maxLot = Math.max(minLot, Number(this.ledger.maxLot || minLot));
    // Lot ตามช่องตั้งค่าช่องเดียว (20 ธ.ค. 2026 ผู้ใช้สั่ง) ค่า lotSize เดิมที่ไม่มีช่องกรอกไม่ถูกใช้แล้ว [RULE-17]
    let reqLot = minLot;
    const balance = (isMt5 && Number(this.ledger.mt5Status?.balance) > 0) ? Number(this.ledger.mt5Status.balance) : Number(this.ledger.balanceUsd || 500);
    // 3.6) ไม่มีการพักเทรดตามกำไรรายวัน: ให้บอทเทรดได้ตลอด 24 ชม. (ถอด Daily Profit Lock ออก 17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17][RULE-28]
    // 3.7) สำหรับ 5 คู่ที่ไม่ใช่ BTCUSD: ลด Lot ช่วงค่ำ NY (19:00-01:59 ICT) 50% และคุม Risk-Cap 1.5% (17 ธ.ค. 2026 ผู้ใช้สั่ง)
    const isNonBtc = String(marketId || '').toUpperCase() !== 'BTCUSD';
    if (isNonBtc && isNyEveningIct(nowMs)) {
      reqLot = Math.max(minLot, Number((reqLot * 0.5).toFixed(2)));
    }
    const budget = capLotByRiskBudget({
      marketId,
      balance,
      stopDist: previewSl.stopDist,
      lot: reqLot,
      minLot,
      isCent,
      ...(isNonBtc ? { maxRiskPct: 1.5 } : {})
    });
    const lot = budget.allowed ? budget.lot : minLot;

    const side = m1Eval.signal;
    let entryPrice = Number(fillPrice.toFixed(spec.decimals));
    let sl = previewSl.stopLoss;
    // คำนวณ Hard TP อัตโนมัติ (3x trailDistance) เพื่อให้ MT5 ปิดเก็บกำไรทันทีเมื่อราคาพุ่งชนเป้า (v2.199.0, 15 ธ.ค. 2026 ผู้ใช้สั่ง)
    // 2) คำนวณ Hard TP อัตโนมัติตามประเภทสินทรัพย์ (ทอง/BTC = 3.0x, คู่ Forex = 2.1x เพื่อให้เก็บกำไรได้จริงก่อนราคาย้อนกลับ) (15 ธ.ค. 2026 ผู้ใช้สั่ง [RULE-28])
    const hardTpDist = Number(slSettings?.trailDistance || 0) * getHardTpMultiplier(marketId);
    let tp = hardTpDist > 0
      ? Number((side === 'BUY' ? (entryPrice + hardTpDist) : (entryPrice - hardTpDist)).toFixed(spec.decimals))
      : 0;
    if (srPlan?.ok) tp = srPlan.takeProfit; // TP = 65% ของระยะไปแนวตรงข้าม (18 ธ.ค. 2026 ผู้ใช้สั่ง)
    let mt5Ticket = null;
    let brokerSymbol = marketId;
    // ผู้ใช้อาจเพิ่งกดปิดคู่นี้ระหว่างรอบสแกน: เช็คค่าล่าสุดอีกครั้งก่อนส่ง Order
    if (!this.tradableMarkets().includes(marketId)) return;
    if (isMt5) {
      const res = await this.sendBotOrder({ symbol: marketId, side, lot, sl, tp, ...(mt5Auth || {}) })
        .catch((e) => ({ ok: false, error: e?.message || 'MT5 order failed' }));
      if (!res?.ok) {
        const errMsg = String(res?.error || res?.code || 'MT5 error');
        const isNoMoney = /no\s*money|not\s*enough\s*money|10019/i.test(errMsg);
        if (isNoMoney) {
          this.m1NoMoneyUntil[marketId] = nowMs + M1_ENGULF_BOUNCE_CONFIG.noMoneyCooldownMs;
        } else {
          this.m1ErrAt[marketId] = nowMs;
        }
        this.pushActivity('MT5_ERROR', marketId, `เปิด ${side} (M1 Engulf Bounce) ไม่สำเร็จ: ${errMsg}${isNoMoney ? ' (พัก 60 วิ)' : ''}`);
        this.logError('trading:m1EngulfOrder', new Error(errMsg), { marketId, side, lot, isNoMoney });
        return;
      }
      mt5Ticket = res.ticket || null;
      entryPrice = Number(res.price || entryPrice);
      sl = Number(res.sl || sl);
      tp = Number(res.tp || 0);
      brokerSymbol = res.symbol || marketId;
    }

    // กวาดลบ Stop Order เก่าที่ค้างอยู่บน MT5 ของคู่เงินนี้ทันทีเมื่อเปิดออเดอร์ใหม่ เพื่อไม่ให้ Stop Order เก่าซ้อนกับของใหม่ (v2.201.0 — 15 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (isMt5) {
      await this.cancelStaleStopOrdersForMarket(marketId, 0, mt5Auth);
    }

    // วาง Pending Order สวนทางตรงโซน SL (SELL_STOP สำหรับ BUY / BUY_STOP สำหรับ SELL) เพื่อเก็บยอดคืนทุนทันทีหากโดน SL (15 ธ.ค. 2026 ผู้ใช้สั่ง)
    let slReversePending = null;
    const recStatusNow = this.ledger.recoveryLedger?.[marketId];
    if (this.isSlReverseOn() && sl > 0 && !recStatusNow?.capped) {
      const revSetup = computeSlZoneReverseSetup({
        side,
        stopLoss: sl,
        lot,
        marketId,
        brokerCap,
        slSettings,
        decimals: spec.decimals,
        atrM1: atr14
      });
      if (revSetup.ok) {
        if (isMt5) {
          const pRes = await sendMt5PendingOrder({
            symbol: marketId,
            side: revSetup.reverseSide,
            orderType: revSetup.pendingType,
            price: revSetup.triggerPrice,
            lot: revSetup.lot,
            sl: revSetup.reverseSl,
            tp: 0,
            comment: 'Telmenty SL-Reverse',
            ...(mt5Auth || {})
          }).catch(() => ({ ok: false }));
          if (pRes?.ok) {
            slReversePending = {
              ticket: pRes.ticket || null,
              pendingType: revSetup.pendingType,
              side: revSetup.reverseSide,
              triggerPrice: revSetup.triggerPrice,
              sl: revSetup.reverseSl,
              lot: revSetup.lot
            };
          }
        } else {
          slReversePending = {
            ticket: null,
            pendingType: revSetup.pendingType,
            side: revSetup.reverseSide,
            triggerPrice: revSetup.triggerPrice,
            sl: revSetup.reverseSl,
            lot: revSetup.lot
          };
        }
      }
    }

    const valuePerLotPerPoint = getValuePerLotPerPoint(marketId);
    this.ledger.openPositions.push({
      id: `pos_${marketId}_m1eb_${nowMs}`,
      marketId,
      brokerSymbol,
      mt5Ticket,
      executionMode: this.ledger.executionMode,
      timeframe: M5_ONLY_TIMEFRAME,
      planUsed: M1_ENGULF_BOUNCE_PLAN_ID,
      side,
      lot,
      entryPrice,
      srManaged: Boolean(srPlan?.ok),
      // เส้นแนวรับ/แนวต้าน ณ ตอนเข้าไม้ เก็บไว้ทำภาพกราฟย่อตอนปิดไม้ (18 ธ.ค. 2026 ผู้ใช้สั่ง)
      srLines: analysisSnapshot.chartLines || null,
      entryRows: candles.slice(-30).map((c) => [Math.round(parseCandleTimeMs(c.openTime ?? c.time ?? 0) / 1000), Number(c.open), Number(c.high), Number(c.low), Number(c.close)]).filter((r) => r[0] > 0 && r.slice(1).every((x) => Number.isFinite(x) && x > 0)),
      srSupportLevel: srPlan?.ok ? srPlan.supportLevel : 0,
      srTargetLevel: srPlan?.ok ? srPlan.targetLevel : 0,
      initialStopLoss: sl,
      stopLoss: sl,
      takeProfit: tp,
      units: computePositionUnits(marketId, lot, isCent),
      riskUsd: Number((Math.abs(entryPrice - sl) * lot * valuePerLotPerPoint).toFixed(2)),
      score: m1Eval.score,
      probability: m1Eval.score,
      atr14,
      atrM1AtEntry: Number(atr14.toFixed(spec.decimals + 2)),
      spreadAtEntry: Number(brokerCap?.spread || 0),
      htfTrendM5,
      mfePoints: 0,
      maePoints: 0,
      slTrailCount: 0,
      zoneStatus: m1Eval.zoneStatus,
      strategyPrinciple: `${M1_ENGULF_BOUNCE_PLAN_ID} • ${m1Eval.reason}`,
      // แนบผลเทียบมุมมอง AI ณ ตอนออกไม้ลง reasons เพื่อส่งต่อไปยังตาราง agent_trade_orders คอลัมน์ reasons_json (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-25]
      reasons: [
        ...(Array.isArray(reasons) ? reasons : []),
        buildAiComparisonTag(this.aiDisplay?.[marketId], side, 'ENTRY')
      ],
      trailingActivated: false,
      breakEvenActivated: false,
      isRecoveryOrder: false,
      slReversePending,
      openedAt: new Date(nowMs).toISOString()
    });
    // มาร์ก Setup นี้ว่าเทรดไปแล้ว เพื่อไม่ยิงซ้ำบนชุด 2 แท่งเดิม
    this.ledger.m1EngulfState[marketId] = {
      pendingSetup: null,
      lastTradedSetupKey: Number(m1Eval.activeSetup?.setupKey || 0),
      updatedAt: new Date(nowMs).toISOString()
    };
    this.pushActivity(
      'M1_ENGULF_OPEN',
      marketId,
      `เปิด ${side} ${lot} lot @ ${entryPrice} | SL ${sl} (เลื่อน SL สูตร Order Manager อัตโนมัติ, ไม่ตั้ง TP)${mt5Ticket ? ` #${mt5Ticket}` : ''}`
    );
  }

  /**
   * รอบทำงานหลักเพียงหนึ่งเดียว: MTF 4Hr + 1D Follow + ยืนยัน 1Hr หลังแพ้ (10 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
   * - ดูทิศทางแท่ง 4Hr + 1D ต้องตรงกัน (ฟ้า=ฟ้า BUY / แดง=แดง SELL) แล้ว Follow ตาม
   * - หากแพ้/ปิดขาดทุน ต้องรอแท่ง 1Hr ใหม่ยืนยันว่าเป็นทางเดียวกับ 4Hr จึง Follow ต่อได้
   * - TP/SL ใช้ค่าเฉลี่ยกลางๆ จากสถิติจริงใน D1 agent_trade_orders
   */
  async runMtf4h1dFollowCycle({ marketId, spec, candles = [], mtfCandles = null, livePrice = 0, brokerCap = null, mt5Auth = null, liveMt5Positions = [], mt5PositionsSynced = false, isMarketEnabled = true } = {}) {
    const nowMs = Date.now();
    const price = Number(livePrice || candles[candles.length - 1]?.close || 0);
    if (!(price > 0) || !spec) return;
    const brokerMinDist = Math.max(0, Number(brokerCap?.minStopDist || 0));
    const isMt5 = this.ledger.executionMode === 'MT5_LOCAL';
    const isCent = (this.ledger.mt5Status?.currency || this.ledger.accountCurrency) === 'USC';
    if (!this.mtfErrAt) this.mtfErrAt = {};
    if (!this.ledger.mtfLossState || typeof this.ledger.mtfLossState !== 'object') {
      this.ledger.mtfLossState = {};
    }

    // ดึงแท่ง D1, H4, H1 จาก MT5 Snapshot หรือ Fallback จากแท่ง M1 ที่สะสมไว้
    const d1Candles = Array.isArray(mtfCandles?.D1) && mtfCandles.D1.length > 0
      ? mtfCandles.D1
      : aggregateM1ToTimeframeCandles(candles, 86_400_000);
    const h4Candles = Array.isArray(mtfCandles?.H4) && mtfCandles.H4.length > 0
      ? mtfCandles.H4
      : aggregateM1ToTimeframeCandles(candles, 14_400_000);
    const h1Candles = Array.isArray(mtfCandles?.H1) && mtfCandles.H1.length > 0
      ? mtfCandles.H1
      : aggregateM1ToTimeframeCandles(candles, 3_600_000);
    const latestH1Ms = parseCandleTimeMs(h1Candles[h1Candles.length - 1]?.openTime ?? h1Candles[h1Candles.length - 1]?.time ?? 0) || 0;

    // 0) ไม่ใช้ Pending Orders → ล้าง Pending ค้างของคู่นี้
    const pendHere = (this.ledger.pendingOrders || []).filter((p) => p.marketId === marketId);
    if (pendHere.length > 0) {
      for (const cp of pendHere) {
        if (cp.executionMode === 'MT5_LOCAL' && cp.mt5Ticket) {
          await cancelMt5PendingOrder(cp.mt5Ticket, mt5Auth || {}).catch(() => {});
        }
      }
      this.ledger.pendingOrders = (this.ledger.pendingOrders || []).filter((p) => p.marketId !== marketId);
    }

    // 1) ดูแลไม้ที่เปิดอยู่: รอปิดตาม TP/SL สถิติเท่านั้น และบันทึกสถานะแพ้-ชนะเพื่อใช้เกต 1Hr
    const kept = [];
    for (const pos of (this.ledger.openPositions || [])) {
      if (pos.marketId !== marketId) { kept.push(pos); continue; }
      const liveMt5 = pos.mt5Ticket ? liveMt5Positions.find((mp) => Number(mp.ticket) === Number(pos.mt5Ticket)) : null;
      if (isMt5 && pos.mt5Ticket && mt5PositionsSynced && !liveMt5) {
        const dealInfo = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
        const exitPx = (dealInfo?.ok && Number(dealInfo.closePrice) > 0) ? Number(dealInfo.closePrice) : price;
        const exactPnl = (dealInfo?.ok && Number.isFinite(Number(dealInfo.netProfit))) ? Number(dealInfo.netProfit) : null;
        let reason = 'MT5_CLOSED_SYNC';
        if (dealInfo?.dealReason === 'TP') reason = 'MT5_TP_HIT';
        else if (dealInfo?.dealReason === 'SL') reason = 'MT5_SL_HIT';
        else if (dealInfo?.dealReason === 'STOP_OUT') reason = 'MT5_STOP_OUT';
        const closed = this.closePositionRecord(pos, exitPx, reason, { exactPnlUsd: exactPnl });
        const closedPnl = Number(closed?.pnlUsd ?? exactPnl ?? 0);
        if (closedPnl < 0 || reason === 'MT5_SL_HIT' || reason === 'MT5_STOP_OUT') {
          this.ledger.mtfLossState[marketId] = { at: nowMs, side: pos.side, h1CandleTimeMs: latestH1Ms };
          this.pushActivity('MTF_WAIT_1H', marketId, `ปิดขาดทุน (${closedPnl.toFixed(2)} USD) → รอยืนยันแท่ง 1Hr ใหม่ทางเดียวกับ 4Hr`);
        } else {
          delete this.ledger.mtfLossState[marketId];
        }
        continue;
      }
      if (liveMt5 && Number.isFinite(Number(liveMt5.profit))) pos.mt5Profit = Number(liveMt5.profit);
      if (!isMt5 || !pos.mt5Ticket) {
        const hitSL = pos.side === 'BUY' ? price <= Number(pos.stopLoss) : price >= Number(pos.stopLoss);
        const hitTP = pos.side === 'BUY' ? price >= Number(pos.takeProfit) : price <= Number(pos.takeProfit);
        if (hitSL || hitTP) {
          const reason = hitSL ? 'STOP_LOSS' : 'TAKE_PROFIT_CAP';
          this.closePositionRecord(pos, hitSL ? Number(pos.stopLoss) : Number(pos.takeProfit), reason);
          if (hitSL) {
            this.ledger.mtfLossState[marketId] = { at: nowMs, side: pos.side, h1CandleTimeMs: latestH1Ms };
          } else {
            delete this.ledger.mtfLossState[marketId];
          }
          continue;
        }
      }
      kept.push(pos);
    }
    this.ledger.openPositions = kept;

    // 2) ประเมินสัญญาณแท่งเทียน 4Hr + 1D (+ เกต 1Hr หลังแพ้)
    const mtfEval = evaluateMtf4h1dSignal({
      h4Candles,
      d1Candles,
      h1Candles,
      lossState: this.ledger.mtfLossState[marketId] || null
    });
    const previewTpSl = mtfEval.signal !== 'HOLD'
      ? resolveMtfAvgTpSl({ marketId, signal: mtfEval.signal, price, decimals: spec.decimals, brokerMinDist })
      : null;

    const m5 = aggregateM1ToM5Candles(candles);
    const atr14 = calcATR((m5.length >= 15 ? m5 : candles).slice(-30), 14);
    const closes = (m5.length >= 15 ? m5 : candles).map((c) => Number(c.close));
    const rsi14 = calcRSI(closes, 14);
    const highs = (m5.length >= 20 ? m5 : candles).slice(-20).map((c) => Number(c.high));
    const lows = (m5.length >= 20 ? m5 : candles).slice(-20).map((c) => Number(c.low));
    const supportLevel = lows.length ? Number(Math.min(...lows).toFixed(spec.decimals)) : price;
    const resistanceLevel = highs.length ? Number(Math.max(...highs).toFixed(spec.decimals)) : price;

    if (!this.ledger.latestAnalyses) this.ledger.latestAnalyses = {};
    if (!this.runtimeCandles) this.runtimeCandles = {};
    this.runtimeCandles[marketId] = candles.slice(-120);

    const reasons = [
      mtfEval.reason,
      `4Hr=${mtfEval.h4Dir} | 1D=${mtfEval.d1Dir} | 1Hr=${mtfEval.h1Dir}${this.ledger.mtfLossState[marketId] ? ' (ติดเกต 1Hr หลังแพ้)' : ''}`
    ];
    this.ledger.latestAnalyses[marketId] = {
      ...(this.ledger.latestAnalyses[marketId] || {}),
      marketId,
      price,
      atr14: Number(atr14.toFixed(spec.decimals + 2)),
      rsi14: Number(rsi14.toFixed(1)),
      supportLevel,
      resistanceLevel,
      compositeScore: mtfEval.score,
      winProbability: mtfEval.score,
      stopLoss: previewTpSl ? previewTpSl.stopLoss : 0,
      takeProfit: previewTpSl ? previewTpSl.takeProfit : 0,
      signal: mtfEval.signal,
      confirmedSignal: mtfEval.signal,
      activePlan: MTF_4H_1D_PLAN_ID,
      zoneStatus: mtfEval.signal !== 'HOLD'
        ? `MTF_${mtfEval.signal}`
        : (mtfEval.waiting1hConfirm ? 'WAIT_1H_CONFIRM' : 'MTF_WAIT'),
      reasons,
      disabledByUser: !isMarketEnabled,
      updatedAt: new Date().toISOString()
    };
    if (!this.ledger.activePlans || typeof this.ledger.activePlans !== 'object') this.ledger.activePlans = {};
    this.ledger.activePlans[marketId] = MTF_4H_1D_PLAN_ID;

    // 3) เข้า 1 ไม้ต่อคู่เงิน (ทุกคู่ใช้เกณฑ์เดียวกัน + TP/SL สถิติเฉลี่ยกลางๆ)
    const hasOwnPos = kept.some((p) => p.marketId === marketId);
    if (!isMarketEnabled || hasOwnPos || mtfEval.signal === 'HOLD' || !previewTpSl) return;
    if (nowMs - Number(this.mtfErrAt[marketId] || 0) < 15_000) return;

    const minLot = Math.max(0.01, Number(this.ledger.minLot || 0.01));
    const maxLot = Math.max(minLot, Number(this.ledger.maxLot || minLot));
    const reqLot = Math.max(minLot, Math.min(maxLot, Number(this.ledger.lotSize || minLot)));
    const balance = (isMt5 && Number(this.ledger.mt5Status?.balance) > 0) ? Number(this.ledger.mt5Status.balance) : Number(this.ledger.balanceUsd || 500);
    const budget = capLotByRiskBudget({ marketId, balance, stopDist: previewTpSl.stopDist, lot: reqLot, minLot, isCent });
    // ใช้ minLot เป็น fallback เพื่อให้เปิดเทรดได้ครบทุกคู่แม้ SL สถิติจะกว้างกว่าระยะสั้น (10 ธ.ค. 2026 ผู้ใช้สั่ง)
    const lot = budget.allowed ? budget.lot : minLot;

    const side = mtfEval.signal;
    let entryPrice = Number(price.toFixed(spec.decimals));
    let sl = previewTpSl.stopLoss;
    let tp = previewTpSl.takeProfit;
    let mt5Ticket = null;
    let brokerSymbol = marketId;
    if (isMt5) {
      const res = await this.sendBotOrder({ symbol: marketId, side, lot, sl, tp, ...(mt5Auth || {}) })
        .catch((e) => ({ ok: false, error: e?.message || 'MT5 order failed' }));
      if (!res?.ok) {
        this.mtfErrAt[marketId] = nowMs;
        this.pushActivity('MT5_ERROR', marketId, `เปิด ${side} (4Hr+1D) ไม่สำเร็จ: ${res?.error || res?.code || 'MT5 error'}`);
        this.logError('trading:mtfOrder', new Error(res?.error || 'MT5 order failed'), { marketId, side, lot });
        return;
      }
      mt5Ticket = res.ticket || null;
      entryPrice = Number(res.price || entryPrice);
      sl = Number(res.sl || sl);
      tp = Number(res.tp || tp);
      brokerSymbol = res.symbol || marketId;
    }
    const valuePerLotPerPoint = getValuePerLotPerPoint(marketId);
    this.ledger.openPositions.push({
      id: `pos_${marketId}_mtf_${nowMs}`,
      marketId,
      brokerSymbol,
      mt5Ticket,
      executionMode: this.ledger.executionMode,
      timeframe: 'H4_D1',
      planUsed: MTF_4H_1D_PLAN_ID,
      side,
      lot,
      entryPrice,
      initialStopLoss: sl,
      stopLoss: sl,
      takeProfit: tp,
      units: computePositionUnits(marketId, lot, isCent),
      riskUsd: Number((Math.abs(entryPrice - sl) * lot * valuePerLotPerPoint).toFixed(2)),
      score: mtfEval.score,
      probability: mtfEval.score,
      atr14,
      zoneStatus: `MTF_${side}`,
      strategyPrinciple: `${MTF_4H_1D_PLAN_ID} • ${mtfEval.reason}`,
      reasons,
      trailingActivated: false,
      breakEvenActivated: false,
      openedAt: new Date().toISOString()
    });
    // ล้างสถานะรอ 1Hr เมื่อผ่านเกตและเปิดไม้ใหม่สำเร็จแล้ว
    delete this.ledger.mtfLossState[marketId];
    this.pushActivity(
      'MTF_OPEN',
      marketId,
      `เปิด ${side} ${lot} lot @ ${entryPrice} | SL ${sl} | TP ${tp} (${mtfEval.reason})${mt5Ticket ? ` #${mt5Ticket}` : ''}`
    );
  }

  /**
   * รอบทำงานของสูตรเดี่ยว M5 Last-2m ต่อ 1 คู่เงิน (v2.167.0, 10 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
   * โหมดนี้ข้ามแผนอื่นทั้งหมด (PlanHunt / Hedge / Basket / TP Cascade / Soft Pre-SL) เพื่อทดลองสูตรนี้สูตรเดียว
   * ไม้ของแผนเก่าที่ค้างอยู่ปล่อยให้ SL/TP บน MT5 ทำงานเอง ระบบแค่ซิงค์ผลปิดลงบัญชี
   */
  async runM5Last2mCycle({ marketId, spec, candles = [], livePrice = 0, brokerCap = null, mt5Auth = null, liveMt5Positions = [], mt5PositionsSynced = false, isMarketEnabled = true } = {}) {
    const cfg = M5_LAST2M_CONFIG;
    const nowMs = Date.now();
    const price = Number(livePrice || candles[candles.length - 1]?.close || 0);
    if (!(price > 0) || !spec) return;
    const m5 = aggregateM1ToM5Candles(candles);
    const atr14 = calcATR(m5.slice(-30), 14);
    const curM5 = m5[m5.length - 1] || null;
    const phase = getM5CandlePhase(nowMs, cfg);
    const brokerMinDist = Math.max(0, Number(brokerCap?.minStopDist || 0));
    const isMt5 = this.ledger.executionMode === 'MT5_LOCAL';
    const isCent = (this.ledger.mt5Status?.currency || this.ledger.accountCurrency) === 'USC';

    // สถานะรายแท่ง: นับจำนวนเข้า/พลิก และ done = แท่งนี้จบรอบแล้ว (โดน SL หรือพลิกเกินโควตา) ให้รอแท่งถัดไป
    if (!this.m5L2State) this.m5L2State = {};
    let st = this.m5L2State[marketId];
    if (!st || st.candleStartMs !== phase.candleStartMs) {
      st = { candleStartMs: phase.candleStartMs, entries: 0, flips: 0, done: false, pendingReopen: null, lastErrorAt: 0 };
      this.m5L2State[marketId] = st;
    }

    // 0) สูตรนี้ไม่ใช้ Pending → ล้าง Pending ค้างของแผนเก่าในคู่นี้ กันโดนเติมไม้แปลกปลอมระหว่างทดลอง
    const pendHere = (this.ledger.pendingOrders || []).filter((p) => p.marketId === marketId);
    if (pendHere.length > 0) {
      for (const cp of pendHere) {
        if (cp.executionMode === 'MT5_LOCAL' && cp.mt5Ticket) {
          await cancelMt5PendingOrder(cp.mt5Ticket, mt5Auth || {}).catch(() => {});
        }
      }
      this.ledger.pendingOrders = (this.ledger.pendingOrders || []).filter((p) => p.marketId !== marketId);
      this.pushActivity('M5_LAST2M_PENDING_CANCEL', marketId, `โหมดสูตร M5 Last-2m → ลบ Pending แผนเก่า ${pendHere.length} รายการ`);
    }

    // 1) ดูแลไม้ที่เปิดอยู่: ซิงค์ไม้ที่ MT5 ปิดไปแล้ว → ตัดสินปิดตาม "แท่งปิด" หรือ "สีพลิก"
    const kept = [];
    for (const pos of (this.ledger.openPositions || [])) {
      if (pos.marketId !== marketId) { kept.push(pos); continue; }
      const liveMt5 = pos.mt5Ticket ? liveMt5Positions.find((mp) => Number(mp.ticket) === Number(pos.mt5Ticket)) : null;
      if (isMt5 && pos.mt5Ticket && mt5PositionsSynced && !liveMt5) {
        const dealInfo = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
        const exitPx = (dealInfo?.ok && Number(dealInfo.closePrice) > 0) ? Number(dealInfo.closePrice) : price;
        const exactPnl = (dealInfo?.ok && Number.isFinite(Number(dealInfo.netProfit))) ? Number(dealInfo.netProfit) : null;
        let reason = 'MT5_CLOSED_SYNC';
        if (dealInfo?.dealReason === 'TP') reason = 'MT5_TP_HIT';
        else if (dealInfo?.dealReason === 'SL') reason = 'MT5_SL_HIT';
        else if (dealInfo?.dealReason === 'STOP_OUT') reason = 'MT5_STOP_OUT';
        this.closePositionRecord(pos, exitPx, reason, { exactPnlUsd: exactPnl });
        // โดน SL ในแท่งเดียวกัน = แท่งนี้จบรอบ ไม่ไล่เปิดซ้ำ รอแท่ง M5 ถัดไป
        if (pos.planUsed === M5_LAST2M_PLAN_ID && Number(pos.m5CandleStartMs) === phase.candleStartMs) st.done = true;
        continue;
      }
      if (liveMt5 && Number.isFinite(Number(liveMt5.profit))) pos.mt5Profit = Number(liveMt5.profit);
      if (pos.planUsed !== M5_LAST2M_PLAN_ID) { kept.push(pos); continue; }

      // Paper: เช็คชน SL/TP เองเพราะไม่มี Broker คุม
      if (!isMt5 || !pos.mt5Ticket) {
        const hitSl = pos.side === 'BUY' ? price <= Number(pos.stopLoss) : price >= Number(pos.stopLoss);
        if (hitSl) {
          this.closePositionRecord(pos, Number(pos.stopLoss), 'STOP_LOSS');
          if (Number(pos.m5CandleStartMs) === phase.candleStartMs) st.done = true;
          continue;
        }
      }

      const closedM5 = m5.length >= 2 ? m5[m5.length - 2] : null;
      const exit = evaluateM5Last2mExit({ pos, currentCandle: curM5, closedCandle: closedM5, currentPrice: price, atr14, nowMs, flipsUsed: st.flips, cfg });
      if (!exit.shouldClose) {
        if (exit.moveToBreakEven) {
          const beSl = Number(Number(pos.entryPrice).toFixed(spec.decimals));
          const improved = pos.side === 'BUY' ? beSl > Number(pos.stopLoss) : beSl < Number(pos.stopLoss);
          if (improved) {
            pos.stopLoss = beSl;
            pos.breakEvenActivated = true;
            if (isMt5 && pos.mt5Ticket) {
              await modifyMt5Position(pos.mt5Ticket, { sl: beSl, tp: pos.takeProfit }, mt5Auth || {}).catch(() => {});
            }
          }
          if (exit.extendCandle) {
            pos.m5ExtendedToNextCandle = true;
            pos.m5CandleEndMs = phase.candleEndMs;
          }
          this.pushActivity('M5_LAST2M_BE_RIDE', marketId, `จบแท่ง M5 ยังกำไร+สีเดิม → เลื่อน SL กันทุน @ ${pos.stopLoss} ปล่อยวิ่งต่ออีก 1 แท่ง`);
        }
        kept.push(pos);
        continue;
      }
      if (isMt5 && pos.mt5Ticket) {
        await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => {});
      }
      const exactPnl = (isMt5 && Number.isFinite(Number(pos.mt5Profit))) ? Number(pos.mt5Profit) : null;
      const rec = this.closePositionRecord(pos, price, exit.reason, { exactPnlUsd: exactPnl });
      if (exit.reason === 'M5_LAST2M_COLOR_FLIP_EXIT') {
        if (exit.reopenSide) {
          st.flips += 1;
          st.pendingReopen = exit.reopenSide;
          this.pushActivity('M5_LAST2M_COLOR_FLIP', marketId, `แท่ง M5 พลิกสี → ปิด ${pos.side} (${Number(rec?.pnlUsd || 0) >= 0 ? '+' : ''}${rec?.pnlUsd ?? 0}) แล้วเปิด ${exit.reopenSide} ตามสีใหม่ (พลิก ${st.flips}/${cfg.maxFlipsPerCandle})`);
        } else {
          st.done = true;
          this.pushActivity('M5_LAST2M_FLIP_LIMIT', marketId, `แท่ง M5 พลิกสีเกิน ${cfg.maxFlipsPerCandle} ครั้ง → ปิด ${pos.side} แล้วพักรอแท่งถัดไป`);
        }
      } else {
        this.pushActivity('M5_LAST2M_CANDLE_CLOSED', marketId, `แท่ง M5 ปิดแล้ว → ปิด ${pos.side} (${Number(rec?.pnlUsd || 0) >= 0 ? '+' : ''}${rec?.pnlUsd ?? 0}) รอรอบใหม่`);
      }
    }
    this.ledger.openPositions = kept;

    // 2) อัปเดตหน้าจอวิเคราะห์ให้เห็นสถานะสูตร (ไม่ยุ่งแผนเก่า)
    const entry = evaluateM5Last2mEntry({ m1Candles: candles, price, atr14, decimals: spec.decimals, brokerMinDist, nowMs, cfg });
    if (!this.ledger.latestAnalyses) this.ledger.latestAnalyses = {};
    if (!this.runtimeCandles) this.runtimeCandles = {};
    this.runtimeCandles[marketId] = candles.slice(-120);
    this.ledger.latestAnalyses[marketId] = {
      ...(this.ledger.latestAnalyses[marketId] || {}),
      marketId,
      price,
      atr14: Number(atr14.toFixed(spec.decimals + 2)),
      signal: entry.signal,
      confirmedSignal: entry.signal,
      activePlan: M5_LAST2M_PLAN_ID,
      zoneStatus: phase.inWindow ? `M5_LAST2M_WINDOW_${entry.color}` : 'M5_LAST2M_WAIT',
      reasons: [entry.reason],
      disabledByUser: !isMarketEnabled,
      updatedAt: new Date().toISOString()
    };
    if (!this.ledger.activePlans || typeof this.ledger.activePlans !== 'object') this.ledger.activePlans = {};
    this.ledger.activePlans[marketId] = M5_LAST2M_PLAN_ID;

    // 3) เข้าไม้: 1 ไม้ต่อคู่ต่อครั้ง, เข้าครั้งแรกของแท่ง หรือเปิดแก้หลังสีพลิกเท่านั้น
    const hasOwnPos = kept.some((p) => p.marketId === marketId && p.planUsed === M5_LAST2M_PLAN_ID);
    const allowedRound = st.entries === 0 || Boolean(st.pendingReopen);
    if (!isMarketEnabled || hasOwnPos || st.done || !allowedRound || entry.signal === 'HOLD') return;
    if (st.pendingReopen && entry.signal !== st.pendingReopen) return;
    if (nowMs - Number(st.lastErrorAt || 0) < 10_000) return;

    const minLot = Math.max(0.01, Number(this.ledger.minLot || 0.01));
    const maxLot = Math.max(minLot, Number(this.ledger.maxLot || minLot));
    const reqLot = Math.max(minLot, Math.min(maxLot, Number(this.ledger.lotSize || minLot)));
    const balance = (isMt5 && Number(this.ledger.mt5Status?.balance) > 0) ? Number(this.ledger.mt5Status.balance) : Number(this.ledger.balanceUsd || 500);
    const budget = capLotByRiskBudget({ marketId, balance, stopDist: entry.stopDist, lot: reqLot, minLot, isCent });
    if (!budget.allowed) {
      st.lastErrorAt = nowMs;
      this.pushActivity('M5_LAST2M_RISK_SKIP', marketId, budget.reason);
      return;
    }
    const lot = budget.lot;
    const side = entry.signal;
    let entryPrice = Number(price.toFixed(spec.decimals));
    let sl = entry.stopLoss;
    let tp = entry.takeProfit;
    let mt5Ticket = null;
    let brokerSymbol = marketId;
    if (isMt5) {
      const res = await this.sendBotOrder({ symbol: marketId, side, lot, sl, tp, ...(mt5Auth || {}) })
        .catch((e) => ({ ok: false, error: e?.message || 'MT5 order failed' }));
      if (!res?.ok) {
        st.lastErrorAt = nowMs;
        this.pushActivity('MT5_ERROR', marketId, `สูตร M5 Last-2m เปิด ${side} ไม่สำเร็จ: ${res?.error || res?.code || 'MT5 error'}`);
        this.logError('trading:m5Last2mOrder', new Error(res?.error || 'MT5 order failed'), { marketId, side, lot });
        return;
      }
      mt5Ticket = res.ticket || null;
      entryPrice = Number(res.price || entryPrice);
      sl = Number(res.sl || sl);
      tp = Number(res.tp || tp);
      brokerSymbol = res.symbol || marketId;
    }
    const valuePerLotPerPoint = getValuePerLotPerPoint(marketId);
    const isReopen = Boolean(st.pendingReopen);
    st.entries += 1;
    st.pendingReopen = null;
    this.ledger.openPositions.push({
      id: `pos_${marketId}_m5l2_${nowMs}`,
      marketId,
      brokerSymbol,
      mt5Ticket,
      executionMode: this.ledger.executionMode,
      timeframe: 'M5',
      planUsed: M5_LAST2M_PLAN_ID,
      side,
      lot,
      entryPrice,
      initialStopLoss: sl,
      stopLoss: sl,
      takeProfit: tp,
      units: computePositionUnits(marketId, lot, isCent),
      riskUsd: Number((Math.abs(entryPrice - sl) * lot * valuePerLotPerPoint).toFixed(2)),
      m5CandleStartMs: phase.candleStartMs,
      m5CandleEndMs: phase.candleEndMs,
      atr14,
      zoneStatus: `M5_LAST2M_${entry.color}${isReopen ? '_REOPEN' : ''}`,
      strategyPrinciple: `${M5_LAST2M_PLAN_ID} • ${entry.reason}`,
      reasons: [entry.reason],
      trailingActivated: false,
      breakEvenActivated: false,
      openedAt: new Date().toISOString()
    });
    this.pushActivity(
      isReopen ? 'M5_LAST2M_REOPEN' : 'M5_LAST2M_OPEN',
      marketId,
      `${isReopen ? 'เปิดไม้แก้ตามสีใหม่' : 'เปิด'} ${side} ${lot} lot @ ${entryPrice} | SL ${sl} (ไส้ฝั่งตรงข้าม+0.15ATR) | ปิดเมื่อแท่ง M5 ปิดใน ${phase.secondsLeft}s${mt5Ticket ? ` #${mt5Ticket}` : ''}`
    );
  }

  /**
   * รีเฟรชข้อมูลหน้าเทรดตอนบอทไม่ได้รัน: แท่งเทียน ยอดเงิน และไม้จาก MT5 (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-4, RULE-17]
   * ไม่เรียกคำสั่งเทรดใดๆ, ไม่เปิด/kill MT5 (allowLaunch=false) และไม่กดปุ่ม Algo Trading (readOnly=true)
   */
  /**
   * ขอบทวิเคราะห์ Cloud AI มาแสดงบนการ์ดคู่เงิน (16 ธ.ค. 2026 ผู้ใช้สั่ง: แสดงผลอย่างเดียว) [RULE-4, RULE-17]
   * ผลเก็บใน this.aiDisplay แยกจาก this.aiCache โดยเจตนา — aiCache คือค่าที่ AI Veto, การเลือกแผน
   * และ allowAdditionalOrder อ่าน ห้ามเอาผลนี้ไปใส่ที่นั่นจนกว่าผู้ใช้จะสั่งเปิดให้ AI มีผลกับการเทรด
   * บอทรันอยู่ถามทุก 90 วิ, บอทหยุดถามทุก 5 นาที, ถ้าไม่ตอบลองใหม่ใน 60 วิ
   */
  requestAiDisplay(marketId, snapshot, { paused = false, enabled = true } = {}) {
    if (!this.askAiAnalyst || !enabled || !snapshot || !this.isAuthorizedFn()) return null;
    if (!this.aiDisplay) this.aiDisplay = {};
    const prev = this.aiDisplay[marketId];
    if (prev && (prev.inFlight || Date.now() < Number(prev.nextAt || 0))) return null;
    this.aiDisplay[marketId] = { ...(prev || {}), inFlight: true, status: prev?.data ? prev.status : 'loading' };
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('AI_TIMEOUT')), this.aiDisplayTimeoutMs || 30_000);
      timer.unref?.();
    });
    const call = Promise.resolve().then(() => this.askAiAnalyst({ name: marketId, ...snapshot, marketId }, {
      aiMemorySummary: this.getAiMemorySummary(marketId)
    }));
    return Promise.race([call, timeout]).then((res) => {
      if (!res?.ok) throw new Error(res?.error || 'AI_NO_RESPONSE');
      this.aiDisplay[marketId] = { status: 'ok', data: res, at: Date.now(), nextAt: Date.now() + (paused ? 300_000 : 90_000) };
      this.saveSharedAiAnalysisCacheFile();
    }).catch((err) => {
      const error = String(err?.message || err).slice(0, 160);
      this.aiDisplay[marketId] = { status: 'error', error, at: Date.now(), nextAt: Date.now() + 60_000 };
      this.logError('trading:aiDisplay', new Error(`${marketId}: ${error}`));
    }).finally(() => {
      clearTimeout(timer);
      this.onStateUpdate(this.getState());
    });
  }

  markMarketFeedError(marketId, err) {
    const detail = String(err?.message || err).slice(0, 160);
    if (!this.ledger.latestAnalyses) this.ledger.latestAnalyses = {};
    this.ledger.latestAnalyses[marketId] = {
      ...(this.ledger.latestAnalyses[marketId] || {}),
      marketId,
      signal: 'HOLD',
      confirmedSignal: 'HOLD',
      feedError: detail,
      updatedAt: new Date().toISOString()
    };
    if (!this.feedErrorLoggedAt) this.feedErrorLoggedAt = {};
    if ((Date.now() - Number(this.feedErrorLoggedAt[marketId] || 0)) >= 60_000) {
      this.feedErrorLoggedAt[marketId] = Date.now();
      this.logError('trading:marketFeed', new Error(`${marketId}: ${detail}`));
    }
    this.onStateUpdate(this.getState());
  }

  // บอทหยุดอยู่: คำนวณตัวชี้วัดใหม่จากแท่งสด ส่วนสัญญาณ/คะแนน/SL ไม่ได้ประเมิน จึงล้างออกไม่ให้ดูเหมือนค่าปัจจุบัน (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
  buildPausedAnalysis(marketId, candles, price, prev = {}) {
    const decimals = TRADING_MARKETS[marketId].decimals;
    const last20 = candles.slice(-20);
    const rsi14 = calcRSI(candles.slice(-30).map((c) => Number(c.close)), 14);
    const session = detectMarketSessionContext(candles, rsi14, 'MID_RANGE', 'NEUTRAL', new Date());
    return {
      ...prev,
      marketId,
      name: prev.name || TRADING_MARKETS[marketId].name || marketId,
      feedError: null,
      paused: true,
      price,
      atr14: Number(calcATR(candles.slice(-30), 14).toFixed(decimals + 2)),
      rsi14: Number(rsi14.toFixed(1)),
      supportLevel: Number(Math.min(...last20.map((c) => Number(c.low))).toFixed(decimals)),
      resistanceLevel: Number(Math.max(...last20.map((c) => Number(c.high))).toFixed(decimals)),
      sessionContext: {
        ...session,
        yesterdayBias: prev.sessionContext?.yesterdayBias || session.yesterdayBias,
        yesterdaySummary: prev.sessionContext?.yesterdaySummary || session.yesterdaySummary
      },
      marketNews: evaluateEconomicCalendarLock(this.calendarCache?.events || [], Date.now(), marketId),
      // เส้นแนวรับ/ต้าน/จุดรอยิงของรอบก่อนไม่ใช่ค่าปัจจุบันแล้ว ล้างทิ้งไม่ให้ค้างอยู่นอกกรอบกราฟ (22 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
      chartLines: null,
      htfTrend: null,
      htfTrendM5: null,
      signal: 'HOLD',
      confirmedSignal: 'HOLD',
      zoneStatus: 'PAUSED',
      compositeScore: null,
      winProbability: null,
      stopLoss: 0,
      takeProfit: 0,
      aiAnalysis: null,
      visionAnalysis: null,
      reasons: [],
      recentCandles: candles,
      updatedAt: new Date().toISOString()
    };
  }

  refreshLiveViewReadOnly({ aiDisplay = true } = {}) {
    if (this.loopActive && this.ledger.autoEnabled) return Promise.resolve(this.getState());
    if (this.liveViewInFlight) return this.liveViewInFlight;
    if ((Date.now() - Number(this.lastLiveViewAt || 0)) < 2500) return Promise.resolve(this.getState());
    this.liveViewInFlight = (async () => {
      const reportFailure = (error) => {
        this.liveViewStatus = { at: this.liveViewStatus?.at || 0, error: String(error).slice(0, 160) };
        this.onStateUpdate(this.getState());
        return this.getState();
      };
      try {
        const enabled = new Set(this.tradableMarkets());
        for (const p of (this.ledger.openPositions || [])) enabled.add(p.marketId);
        const symbols = Object.keys(TRADING_MARKETS).filter((m) => enabled.has(m));
        const feeds = {};
        if (this.ledger.executionMode === 'MT5_LOCAL') {
          const auth = (await this.getMt5Auth().catch(() => ({}))) || {};
          if (auth.profileId && auth.profileId !== 'default' && !String(auth.login || '').trim()) return reportFailure('MT5 account is not configured');
          const snap = await getMt5MarketSnapshot(symbols, M5_ONLY_TIMEFRAME, 120, { ...auth, allowLaunch: false, readOnly: true }).catch((e) => ({ ok: false, error: e?.message }));
          if (this.loopActive && this.ledger.autoEnabled) return this.getState();
          if (!snap?.ok) return reportFailure(snap?.error || 'MT5 is not responding');
          this.ledger.mt5Status = {
            ...this.ledger.mt5Status,
            ok: true,
            online: true,
            connected: true,
            tradeAllowed: snap.tradeAllowed,
            login: snap.login,
            server: snap.server,
            balance: snap.balance,
            equity: snap.equity,
            currency: snap.currency,
            isCent: snap.isCent,
            checkedAt: new Date().toISOString()
          };
          if (Array.isArray(snap.positions)) {
            const synced = syncLiveMt5PositionsToLedger({
              openPositions: structuredClone(this.ledger.openPositions || []),
              liveMt5Positions: snap.positions,
              isCent: Boolean(snap.isCent)
            });
            this.liveViewPositions = { at: Date.now(), positions: synced.openPositions };
          }
          for (const m of symbols) {
            const b = snap.markets?.[m];
            if (Array.isArray(b?.candles) && b.candles.length > 0) feeds[m] = { candles: b.candles, price: Number(b.livePrice || 0) };
          }
        } else {
          for (const m of symbols) {
            const y = await fetchYahooCandles(TRADING_MARKETS[m].yahooSymbol, '1m', '2d', false).catch(() => null);
            if (y?.candles?.length) feeds[m] = { candles: y.candles, price: Number(y.livePrice || 0) };
          }
        }
        if (!this.runtimeCandles) this.runtimeCandles = {};
        if (!this.ledger.latestAnalyses) this.ledger.latestAnalyses = {};
        if (symbols.length > 0 && Object.keys(feeds).length === 0) return reportFailure('No price data received');
        for (const m of symbols) {
          if (!feeds[m]) this.markMarketFeedError(m, 'No candles received');
        }
        for (const [m, feed] of Object.entries(feeds)) {
          const recent = feed.candles.slice(-120);
          this.runtimeCandles[m] = recent;
          const prev = this.ledger.latestAnalyses[m] || {};
          this.ledger.latestAnalyses[m] = this.buildPausedAnalysis(m, recent, feed.price || Number(recent[recent.length - 1]?.close || prev.price || 0), prev);
          if (aiDisplay && enabled.has(m)) this.requestAiDisplay(m, buildPausedAiSnapshot(m, recent, this.ledger.latestAnalyses[m].price), { paused: true });
        }
        this.liveViewStatus = { at: Date.now(), error: '' };
        this.onStateUpdate(this.getState());
      } catch (err) {
        this.logError('trading:liveViewRefresh', err);
        return reportFailure(err?.message || err);
      }
      return this.getState();
    })().finally(() => {
      this.lastLiveViewAt = Date.now();
      this.liveViewInFlight = null;
    });
    return this.liveViewInFlight;
  }

  async scanAndTradeOnce() {
    // ด่านแรกสุด: หมวดจัดการ Order = บอทไม่ทำอะไรกับไม้เลย (กันทั้ง Loop ค้าง, ปุ่ม Scan และ Timer ที่ค้างอยู่) (11 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (this.isOrderManagerCategory()) {
      if (this.loopActive || this.timer) this.stopLoop({ preserveAutoEnabled: true });
      return this.getState();
    }
    if (!this.isAuthorizedFn()) {
      const now = Date.now();
      if ((now - Number(this.lastAuthPauseNoticeAt || 0)) >= 20_000) {
        this.lastAuthPauseNoticeAt = now;
        this.pushActivity('AUTH_PAUSED_WAIT', 'SYSTEM', 'รอต่ออายุสิทธิ์ Telment Cloud อัตโนมัติก่อนสแกนเทรด...');
        if (this.onAuthPausedFn) {
          Promise.resolve(this.onAuthPausedFn()).catch(() => {});
        }
      }
      return this.getState();
    }
    // บอท PAUSED = อ่านอย่างเดียว: ปุ่ม Scan / เปิดหน้าเทรด ได้กราฟ ยอดเงิน และไม้สด แต่ห้ามส่ง แก้ หรือปิดออเดอร์ (16 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (!this.loopActive || !this.ledger.autoEnabled) return this.refreshLiveViewReadOnly();
    // บอทในโปรแกรมพักชั่วคราว (ใช้สัญญาณจาก Admin บนเว็บแทน): ดูกราฟได้ แต่ห้ามส่ง แก้ หรือปิดออเดอร์ (20 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
    if (this.isTradingPausedFn?.()) {
      if ((Date.now() - Number(this.lastPauseNoticeAt || 0)) >= 60_000) {
        this.lastPauseNoticeAt = Date.now();
        this.pushActivity('DESKTOP_TRADING_PAUSED', 'SYSTEM', 'พักการเทรดบนโปรแกรมชั่วคราว: ใช้สัญญาณจากบัญชี Admin บนเว็บ');
      }
      return this.refreshLiveViewReadOnly();
    }
    // ผู้ใช้กำลังกดปิดไม้อยู่: รอให้ปิดเสร็จก่อนค่อยสแกนรอบใหม่
    if (this.manualCloseBusy > 0) return this.getState();
    // ห้าม Scan ซ้อนกัน: คำสั่ง MT5 หนึ่งคำสั่งรอได้ถึง 45 วิ จึงปลดล็อกเองเฉพาะเมื่อค้างเกิน 10 นาที (กันออเดอร์ซ้ำ) (16 ธ.ค. 2026 ผู้ใช้สั่ง)
    if (this.scanning && (Date.now() - Number(this.scanningStartedAt || 0)) < 600_000) return this.getState();
    this.scanning = true;
    this.scanAbortRequested = false;
    this.scanningStartedAt = Date.now();
    this.onStateUpdate(this.getState());
    const prevOpenCount = (this.ledger.openPositions || []).length;
    const prevPendingCount = (this.ledger.pendingOrders || []).length;
    const prevClosedCount = (this.ledger.closedTrades || []).length;
    try {
      const lotSize = Math.max(0.01, Number(this.ledger.lotSize || 0.1));
      const minProfitTarget = Number(this.ledger.minProfitTarget || Math.max(10, Math.round((lotSize / 0.1) * 100)));
      let liveMt5Positions = [];
      let liveMt5PendingOrders = [];
      let mt5PositionsSynced = false;
      let mt5Auth = null;
      let mt5BatchMarkets = null;
      const enabledMarketsList = this.tradableMarkets();
      const enabledMarketsSet = new Set(enabledMarketsList);
      const exposureMarkets = new Set([
        ...enabledMarketsList,
        ...(this.ledger.openPositions || []).map((p) => p.marketId),
        ...(this.ledger.pendingOrders || []).map((p) => p.marketId)
      ]);
      const snapshotSymbols = Object.keys(TRADING_MARKETS).filter((m) => exposureMarkets.has(m));
      if (this.ledger.executionMode === 'MT5_LOCAL') {
        mt5Auth = await this.getMt5Auth().catch(() => ({}));
        const needYesterday = (Date.now() - this.lastYesterdayRefreshAt) > 600_000;
        const hasFullHistory = snapshotSymbols.length === 0 || snapshotSymbols.every((m) => (this.historyCandles?.[m]?.length || 0) >= 250);
        // รอบปกติใช้ 60 แท่งมา Merge กับ historyCandles เพื่อความเร็ว (< 0.5s) และดึง 1,800 แท่งทุก 10 นาที (3 ธ.ค. 2026 ผู้ใช้สั่ง)
        const barCount = needYesterday ? 1800 : (hasFullHistory ? 60 : 300);
        const snapRes = snapshotSymbols.length > 0
          ? await getMt5MarketSnapshot(snapshotSymbols, M5_ONLY_TIMEFRAME, barCount, mt5Auth || {}).catch(() => null)
          : await getMt5MarketSnapshot([], M5_ONLY_TIMEFRAME, 10, mt5Auth || {}).catch(() => null);
        if (snapRes?.ok && needYesterday) {
          this.lastYesterdayRefreshAt = Date.now();
        }
        if (snapRes?.ok) {
          liveMt5PendingOrders = Array.isArray(snapRes.pendingOrders) ? snapRes.pendingOrders : [];
          this.ledger.mt5Status = {
            ...this.ledger.mt5Status,
            ok: true,
            online: true,
            connected: true,
            tradeAllowed: snapRes.tradeAllowed,
            login: snapRes.login,
            server: snapRes.server,
            balance: snapRes.balance,
            equity: snapRes.equity,
            currency: snapRes.currency,
            isCent: snapRes.isCent,
            checkedAt: new Date().toISOString()
          };
          if (snapRes.currency === 'USC' || snapRes.currency === 'USD') {
            this.ledger.accountCurrency = snapRes.currency;
          }
          if (Array.isArray(snapRes.positions)) {
            liveMt5Positions = snapRes.positions;
            mt5PositionsSynced = true;
          }
          mt5BatchMarkets = snapRes.markets || null;
        } else {
          // ถ้าขาดการเชื่อมต่อ ให้ลอง Auto-Recover แบบมี Cooldown 30 วินาที เพื่อให้ AI Agent ทำงานต่อเนื่องได้เอง (3 ธ.ค. อัปเกรดความต่อเนื่อง)
          const nowMs = Date.now();
        if (mt5Auth?.profileId && mt5Auth.profileId !== 'default' && !String(mt5Auth.login || '').trim()) {
          this.ledger.mt5Status = {
            ok: false,
            connected: false,
            balance: 0,
            equity: 0,
            ...(await this.describeLocalMt5Install(mt5Auth)),
            error: 'ยังไม่ได้ตั้งค่าบัญชี MT5 (กรุณากรอก Login / Password / Server แล้วกด Save & Connect)',
            checkedAt: new Date().toISOString()
          };
        } else {
          const canRecover = mt5Auth?.autoLaunch !== false && (nowMs - (this.lastMt5AutoRecoverAt || 0)) >= 30_000;
          if (canRecover) this.lastMt5AutoRecoverAt = nowMs;
          const healthRes = await checkMt5Status(mt5Auth, { allowLaunch: canRecover }).catch(() => null);
          if (healthRes) {
            this.ledger.mt5Status = { ...healthRes, checkedAt: new Date().toISOString() };
          }
          // ดึงออเดอร์จริงจาก MT5 เสมอแม้ Local Ledger จะว่าง เพื่อให้ Auto-Adopt ออเดอร์จริง/Pending ที่ Trigger แล้วขึ้น UI ทันที (15 ธ.ค. 2026 ผู้ใช้สั่ง)
          const posRes = await getMt5Positions(mt5Auth).catch(() => ({ ok: false, positions: [] }));
          if (posRes?.ok && Array.isArray(posRes.positions)) {
            liveMt5Positions = posRes.positions;
            mt5PositionsSynced = true;
          }
        }
        }
      }

      // Sync + Auto-Adopt + Auto-Reconcile ออเดอร์จริงจาก MT5 เข้ามาใน this.ledger.openPositions เพื่อให้แสดงบน UI ตรงความจริง 100% (15 ธ.ค. 2026 ผู้ใช้สั่ง)
      if (mt5PositionsSynced && Array.isArray(liveMt5Positions)) {
        const isCentAcc = this.ledger.accountCurrency === 'USC';
        const syncRes = syncLiveMt5PositionsToLedger({
          openPositions: this.ledger.openPositions || [],
          liveMt5Positions,
          isCent: isCentAcc
        });
        // ไม้ที่หายจาก MT5 (โดน SL/TP) ต้องค้างใน ledger ไว้ให้รอบดูแลไม้ดึง Deal จริงมาบันทึกผลก่อน ห้ามทิ้งตรงนี้
        // ไม่งั้นขาดทุนจาก SL จะไม่เข้าประวัติ สมอง AI และตัวหยุดขาดทุนรายวัน (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
        const awaitingSettlement = syncRes.removedPositions.filter((p) => TRADING_MARKETS[p.marketId]);
        this.ledger.openPositions = [...syncRes.openPositions, ...awaitingSettlement];
        if (syncRes.adoptedCount > 0 || syncRes.removedPositions.length > 0) {
          this.ledger.lastScanSummary = `Sync MT5 พอร์ตจริง: +${syncRes.adoptedCount} เข้าพอร์ต / -${syncRes.removedPositions.length} ปิดแล้ว`;
          this.onStateUpdate(this.getState());
        }
      }

      // ใช้กลยุทธ์หลักเดียว M1_ENGULF_BOUNCE (14 ธ.ค. 2026 ผู้ใช้สั่งแทนที่ MTF_4H_1D_FOLLOW ทั้งหมด) [RULE-17]
      const m1EngulfOnly = true;
      const mtfOnly = false;
      const aiVisionOnly = false;
      const m5Last2mOnly = false;
      for (const marketId of Object.keys(TRADING_MARKETS)) {
        if (this.scanAbortRequested) break;
        const isMarketEnabled = enabledMarketsSet.has(marketId);
        // คู่ที่ปิดอยู่: เก็บกวาด Stop Order ของบอทที่ยังค้างบน MT5 (รวมของค้างจากเวอร์ชันก่อน)
        if (!isMarketEnabled && liveMt5PendingOrders.length > 0) {
          await this.cancelStaleStopOrdersForMarket(marketId, 0, mt5Auth, liveMt5PendingOrders);
        }
        const hasExistingExposure = (this.ledger.openPositions || []).some((p) => p.marketId === marketId)
          || (this.ledger.pendingOrders || []).some((p) => p.marketId === marketId);
        if (!isMarketEnabled && !hasExistingExposure) {
          // คู่ที่ปิดแล้วไม่ได้ลองโหลดต่อ จึงไม่ค้างป้ายโหลดไม่ได้ไว้
          const off = this.ledger.latestAnalyses?.[marketId];
          if (off?.feedError && !(Number(off.price) > 0)) {
            delete this.ledger.latestAnalyses[marketId];
          } else if (off) {
            this.ledger.latestAnalyses[marketId] = {
              ...off,
              feedError: null,
              disabledByUser: true,
              signal: 'HOLD',
              confirmedSignal: 'HOLD'
            };
          }
          continue;
        }
        const spec = TRADING_MARKETS[marketId];
        let livePrice = 0;
        let candles = [];
        let feedSource = 'YAHOO_5M';
        const batchM = mt5BatchMarkets?.[marketId];
        let brokerCap = batchM?.brokerCap || null;
        if (batchM && Array.isArray(batchM.candles) && batchM.candles.length >= 25) {
          candles = batchM.candles;
          livePrice = Number(batchM.livePrice || candles[candles.length - 1]?.close || 0);
          feedSource = 'MT5_REALTIME';
        }
        // ดึงปฏิทินข่าวเศรษฐกิจแรงสูงและปานกลางแบบ Non-Blocking ทุก 30 นาที
        this.refreshEconomicCalendarIfNeeded();
        const calendarLock = evaluateEconomicCalendarLock(this.calendarCache?.events || [], Date.now(), marketId);

        // ดึงข่าว Google News แบบ Non-Blocking เบื้องหลัง ไม่ให้ขวางรอบ Scan 3 วินาที (3 ธ.ค. 2026 ผู้ใช้สั่ง)
        const cachedNews = this.newsCache[marketId];
        if (!cachedNews || (Date.now() - cachedNews.at) >= 300_000) {
          if (!this.newsInFlight) this.newsInFlight = {};
          if (!this.newsInFlight[marketId]) {
            this.newsInFlight[marketId] = true;
            fetchGoogleNewsHeadlines(spec.newsQuery)
              .then((hl) => { this.newsCache[marketId] = { at: Date.now(), headlines: hl }; })
              .catch(() => {})
              .finally(() => { this.newsInFlight[marketId] = false; });
          }
        }
        const headlines = Array.isArray(cachedNews?.headlines) ? cachedNews.headlines : [];
        if (candles.length < 25) {
          // ดัก error รายคู่: คู่ที่โหลดไม่ได้ให้ขึ้นเหตุผลบนการ์ด แล้วสแกน/ดูแลไม้ของคู่ถัดไปต่อ (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
          try {
            const yRes = await fetchYahooCandles(spec.yahooSymbol, '1m', '2d', false);
            candles = yRes.candles;
            livePrice = yRes.livePrice;
          } catch (feedErr) {
            this.markMarketFeedError(marketId, feedErr);
            continue;
          }
        }
        if (this.ledger.latestAnalyses?.[marketId]?.feedError) delete this.ledger.latestAnalyses[marketId].feedError;
        // Merge แท่งเทียนล่าสุดเข้ากับประวัติย้อนหลัง 30 ชม. เพื่อให้คำนวณ Session เมื่อวาน & โซนของถูก/แพงได้ตลอด (2 ธ.ค. ผู้ใช้สั่ง)
        if (candles.length > 0) {
          if (!this.historyCandles) this.historyCandles = {};
          let prevHist = Array.isArray(this.historyCandles[marketId]) ? this.historyCandles[marketId] : [];
          const barMs = (c) => Date.parse(c?.openTime || c?.time || '');
          // ชุดใหม่ไม่ซ้อนกับประวัติเดิม = คู่นี้ถูกปิดไว้นาน ต่อกันจะเป็นรู ให้ทิ้งของเก่าและโหลดเต็มใหม่เฉพาะคู่นี้ (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
          if (feedSource === 'MT5_REALTIME' && prevHist.length > 0 && barMs(candles[0]) > barMs(prevHist[prevHist.length - 1])) {
            prevHist = [];
            if (candles.length < 300) {
              const fullRes = await getMt5MarketSnapshot([marketId], M5_ONLY_TIMEFRAME, 300, mt5Auth || {}).catch(() => null);
              const full = fullRes?.ok ? fullRes.markets?.[marketId] : null;
              if (Array.isArray(full?.candles) && full.candles.length > candles.length) {
                candles = full.candles;
                livePrice = Number(full.livePrice || livePrice);
                brokerCap = full.brokerCap || brokerCap;
              }
            }
          }
          if (prevHist.length > 0 && candles.length <= 400) {
            const byKey = new Map();
            for (const c of prevHist) byKey.set(c.openTime || c.time, c);
            for (const c of candles) byKey.set(c.openTime || c.time, c);
            // เรียงตามเวลา: แท่งเก่ากว่าที่ MT5 เพิ่งโหลดเสร็จต้องไม่ไปต่อท้ายแท่งล่าสุด
            candles = Array.from(byKey.values()).sort((a, b) => barMs(a) - barMs(b)).slice(-1800);
          }
          this.historyCandles[marketId] = candles.slice(-1800);
        }
        // รันเฉพาะกลยุทธ์ M1_ENGULF_BOUNCE (2 แท่งก่อนหน้า Body Engulfing + รอเด้งทะลุ High/Low + เลื่อน SL สูตร Order Manager) (14 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
        // ใกล้ตลาดปิด: ปิดไม้และงดเข้าไม้ก่อนกลยุทธ์ใดๆ ทำงาน (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
        if (await this.enforceMarketCloseGuard({
          marketId, price: Number(livePrice) > 0 ? Number(livePrice) : Number(candles[candles.length - 1]?.close || 0),
          mt5Auth, liveMt5Positions, mt5PositionsSynced, isMarketEnabled, candles
        })) continue;
        // ทุกกลยุทธ์ที่เปิดอยู่ทำงานร่วมกัน ใครมีสัญญาณก่อนได้เปิดไม้ (คู่ละ 1 ไม้) และดูแลเฉพาะไม้ของตัวเอง
        // ปิดสวิตช์แล้วแต่ยังถือไม้อยู่ ดูแลต่อจนปิดโดยไม่เปิดใหม่ ไม่เปิดสักปุ่ม = Hold (24 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-17]
        // รัน Shadow Lab เทรดเงาคู่ขนานทุกคู่เงินเพื่อเก็บคะแนนเข้าสมองตลอดเวลา แม้ช่วงที่เงินจริงพัก (No-Edge Hold) (28 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง) [RULE-19, RULE-23]
        try {
          stepShadowLab(this.ledger, {
            marketId,
            candles,
            livePrice: Number(livePrice) > 0 ? Number(livePrice) : Number(candles[candles.length - 1]?.close || 0),
            spread: Number(brokerCap?.spread || 0),
            minStopDist: Number(brokerCap?.minStopDist || 0),
            nowMs: Date.now(),
            peakRetraceEnabled: this.ledger?.peakRetraceEnabled === true || this.ledger?.autoBrainEnabled !== false,
            slTrailEnabled: this.ledger?.slTrailEnabled === true,
            balance: Number(this.ledger?.mt5Status?.balance || 0),
            isCent: (this.ledger?.mt5Status?.currency || this.ledger?.accountCurrency) === 'USC',
            onSettled: ({ marketId: sMarket, planId: sPlan, sessionWindow: sWin, pnlUsd: sPnl, closedMs }) => {
              // บันทึกผลเทรดเงาเข้าสมองถาวร (.telmenty/trading/ai-memory.json) และซิงค์ขึ้นตาราง D1 agent_brain_buckets ใต้ prefix SHADOW: (28 ธ.ค. 2026) [RULE-19, RULE-23, RULE-25]
              this.recordTradeExperience({ marketId: sMarket, planUsed: sPlan, pnlUsd: sPnl, closedAt: new Date(closedMs).toISOString(), sessionWindow: sWin });
            }
          });
          this.ledger.shadowSummary = getShadowSummary(this.ledger, this.aiMemory);
        } catch {
          // ไม่ให้ Shadow Lab ขัดขวางรอบสแกนหลัก
        }
        const strategies = this.strategiesOn(marketId, candles, Date.now());
        const autoDecision = this.ledger?.autoBrainEnabled !== false ? this.ledger?.autoBrainDecisions?.[marketId] : null;
        const held = (this.ledger.openPositions || []).filter((p) => p.marketId === marketId);
        const args = { marketId, spec, candles, livePrice, brokerCap, mt5Auth, liveMt5Positions, mt5PositionsSynced, feedSource };
        const runs = [
          ['aiPlan', AI_PLAN_ID, (a) => this.runAiPlanCycle(a)],
          ['fullBar', FULL_BAR_PLAN_ID, (a) => this.runFullBarCycle(a)],
          ['microSr', MICRO_PLAN_ID, (a) => this.runMicroSrCycle(a)],
          ['wickSweep', SWEEP_PLAN_ID, (a) => this.runWickSweepCycle(a)],
          ['breakout', BREAKOUT_PLAN_ID, (a) => this.runBreakoutCycle(a)],
          ...Object.entries(GLOBAL_STRATEGY_META).map(([gKey, meta]) => [gKey, meta.planId, (a) => this.runGlobalStrategyCycle(meta.planId, a)])
        ].map(([key, plan, run]) => ({ on: strategies[key], holds: held.some((p) => p.planUsed === plan), run }))
          .concat({
            on: strategies.m1Engulf,
            holds: held.some((p) => !OTHER_STRATEGY_PLANS.has(p.planUsed)),
            run: (a) => this.runM1EngulfBounceCycle({ ...a, liveMt5PendingOrders })
          })
          .filter((r) => r.on || r.holds)
          .sort((x, y) => Number(x.holds) - Number(y.holds));
        const shown = this.ledger.latestAnalyses?.[marketId];
        if (shown) { delete shown.botStatus; delete shown.botThinking; }
        for (const r of runs) await r.run({ ...args, isMarketEnabled: isMarketEnabled && r.on });
        if (runs.length === 0) {
          // ยังวาดกราฟและราคาตามปกติ แต่ไม่เปิดไม้
          await this.runM1EngulfBounceCycle({ ...args, liveMt5PendingOrders, isMarketEnabled: false });
        }
        if (autoDecision && this.ledger.latestAnalyses?.[marketId]) {
          const cur = this.ledger.latestAnalyses[marketId];
          cur.autoBrain = autoDecision;
          if (Number.isFinite(Number(cur.currentPrice)) && spec?.decimals >= 0) {
            cur.currentPrice = Number(Number(cur.currentPrice).toFixed(spec.decimals));
          }
          cur.botStatus = cur.botStatus ? `${autoDecision.reasonTh} | ${cur.botStatus}` : autoDecision.reasonTh;
          cur.botThinking = [...(autoDecision.thoughtLines || []), ...(Array.isArray(cur.botThinking) ? cur.botThinking : [])];
        }
        if (!Object.values(strategies).some(Boolean) && this.ledger.latestAnalyses?.[marketId]) {
          // เมื่อเปิด Auto Brain และอยู่ในโหมด Shadow Learning ห้ามทับด้วยข้อความ "ยังไม่ได้เปิดกลยุทธ์ใดเลย" (28 ธ.ค. 2026 รอบที่ 7) [RULE-17]
          const isShadowHold = Boolean(autoDecision?.shadowLearning);
          const holdText = isShadowHold
            ? autoDecision.reasonTh
            : 'Hold: ยังไม่ได้เปิดกลยุทธ์ใดเลย';
          Object.assign(this.ledger.latestAnalyses[marketId], {
            signal: 'HOLD',
            confirmedSignal: 'HOLD',
            zoneStatus: isShadowHold ? 'SHADOW_LEARNING' : 'NO_STRATEGY',
            botStatus: holdText,
            reasons: [holdText]
          });
        }
        if (m1EngulfOnly) continue;
        // รันเฉพาะ Logic 4Hr + 1D Follow (+ 1Hr ยืนยันหลังแพ้) เท่านั้น (10 ธ.ค. 2026 ผู้ใช้สั่งตัด Logic อื่นออกหมด) [RULE-17]
        if (mtfOnly) {
          await this.runMtf4h1dFollowCycle({
            marketId,
            spec,
            candles,
            mtfCandles: batchM?.mtfCandles || null,
            livePrice,
            brokerCap,
            mt5Auth,
            liveMt5Positions,
            mt5PositionsSynced,
            isMarketEnabled
          });
          continue;
        }
        // โหมดทดลองสูตรเดี่ยว M5 Last-2m: ข้าม PlanHunt/แผนอื่นทั้งหมดของคู่นี้ (10 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
        if (m5Last2mOnly) {
          await this.runM5Last2mCycle({
            marketId,
            spec,
            candles,
            livePrice,
            brokerCap,
            mt5Auth,
            liveMt5Positions,
            mt5PositionsSynced,
            isMarketEnabled
          });
          continue;
        }
        const fractalPeriod = Math.max(1, Math.min(5, Math.round(Number(this.ledger.fractalPeriod || 2))));
        const currentSessionWin = get4HourSessionWindow(candles).label;
        const learnedModifiers = this.getLearnedPlanModifiers(marketId, currentSessionWin);
        const todaySim = simulateTodayMarketReadiness(marketId, candles, { fractalPeriod, brokerCap, learnedModifiers });
        const cachedAiPlan = this.aiCache[marketId]?.data?.selectedPlan;
        const aiPlanDisabled = cachedAiPlan && DISABLED_LOSING_PLANS.has(cachedAiPlan);
        const aiPlanFailedSim = cachedAiPlan && todaySim.plans?.[cachedAiPlan]?.passed === false;
        let chosenPlan = (Object.values(TRADING_PLANS).includes(cachedAiPlan) && !aiPlanDisabled && !aiPlanFailedSim)
          ? cachedAiPlan
          : todaySim.recommendedPlan;
        // Dynamic AI Strategy: ไม่ Fix แผนตายตัว 15 นาที ให้ AI ปรับแผนตามตลาดจริงได้ทันที (6 ธ.ค. 2026 ผู้ใช้สั่ง)
        if (!this.planLockByMarket) this.planLockByMarket = {};
        this.planLockByMarket[marketId] = { planId: chosenPlan, lockedAt: Date.now() };
        if (!this.ledger.activePlans || typeof this.ledger.activePlans !== 'object') {
          this.ledger.activePlans = {};
        }
        const analysis = analyzeWithPlanHunt(marketId, candles, headlines, livePrice, {
          fractalPeriod,
          brokerCap,
          preferredPlan: chosenPlan,
          todaySim,
          useWeightBias: false,
          blockInvertOnStrongTrend: true,
          // ปิดการกลับด้านสัญญาณอัตโนมัติ (ไม่กลับทิศ BUY <-> SELL) (3 ธ.ค. 2026 ผู้ใช้สั่ง)
          invertSignal: false
        });
        const prevRegime = this.lastRegimeByMarket[marketId];
        this.lastRegimeByMarket[marketId] = analysis.regime;
        // ล้าง aiCache เฉพาะเมื่อแผนตกเกณฑ์จริง (ไม่ล้างทันทีที่ regime ขยับเล็กน้อย เพื่อลดการสลับแผนรัวๆ) (3 ธ.ค. 2026 ผู้ใช้สั่ง)
        if (aiPlanFailedSim) {
          delete this.aiCache[marketId];
        }
        this.ledger.activePlans[marketId] = analysis.activePlan || chosenPlan;
        analysis.todaySim = todaySim;
        analysis.feedSource = feedSource;
        analysis.marketNews = calendarLock;
        if (analysis.sessionContext?.yesterdayBias && analysis.sessionContext.yesterdayBias !== 'UNKNOWN') {
          this.yesterdayCache[marketId] = {
            yesterdayBias: analysis.sessionContext.yesterdayBias,
            yesterdaySummary: analysis.sessionContext.yesterdaySummary
          };
        } else if (this.yesterdayCache[marketId]) {
          analysis.sessionContext = { ...analysis.sessionContext, ...this.yesterdayCache[marketId] };
        }

        // ใช้ Chromium Visual Chart Scanner + AI Vision อ่านภาพกราฟร่วมวิเคราะห์ (Cache 5 นาทีต่อคู่เงิน เพื่อไม่หน่วงลูป 1 วิ) (5 ธ.ค. 2026)
        if (this.askAiChartVision && isMarketEnabled) {
          const vCached = this.visionCache?.[marketId];
          const vFresh = vCached && (Date.now() - Number(vCached.at || 0)) < 600_000;
          if (vFresh && vCached.data) {
            analysis.visionAnalysis = vCached.data;
            const vb = String(vCached.data.visionBias || 'NEUTRAL').toUpperCase();
            const vc = Number(vCached.data.confidence || 0);
            if (vb === analysis.signal && vc >= 65) {
              analysis.winProbability = Number(Math.min(92, analysis.winProbability + 4).toFixed(1));
              analysis.reasons.unshift(`👁️ Vision (${vCached.data.pattern || 'Chart'}): ยืนยันทิศทาง ${vb}`);
            } else if ((vb === 'BUY' || vb === 'SELL') && vb !== analysis.signal && vc >= 75) {
              analysis.winProbability = Number(Math.max(40, analysis.winProbability - 10).toFixed(1));
              analysis.reasons.unshift(`👁️ Vision เตือน (${vCached.data.pattern || 'Chart'}): ภาพกราฟโน้มไปทาง ${vb}`);
            }
          }
          const vExpired = !vCached || (Date.now() - Number(vCached.at || 0)) >= 300_000;
          if (vExpired && !this.visionInFlight[marketId] && (analysis.signal === 'BUY' || analysis.signal === 'SELL')) {
            this.visionInFlight[marketId] = true;
            this.askAiChartVision({ marketId, analysis, candles }).then((vRes) => {
              if (vRes && vRes.ok) {
                this.visionCache[marketId] = { at: Date.now(), data: vRes };
              }
            }).catch(() => {}).finally(() => {
              this.visionInFlight[marketId] = false;
            });
          }
        }

        // ใช้กลยุทธ์ Scalping โดยตรง ไม่ให้ askAiAnalyst พ่นคำอธิบายยาวเหยียดมาทับเหตุผล (3 ธ.ค. 2026 ผู้ใช้สั่ง)
        if (this.askAiAnalyst && analysis.activePlan !== TRADING_PLANS.M5_CANDLE_PULLBACK) {
          const cached = this.aiCache[marketId];
          if (cached?.data) {
            analysis.aiAnalysis = cached.data;
            analysis.aiNextCheckAt = new Date(cached.nextAt).toISOString();
            analysis.aiTtlSec = cached.ttlSec;
            if (cached.data.reasonTh) {
              analysis.reasons.unshift(`AI (${cached.data.modelUsed || 'LLM'}): ${cached.data.reasonTh}`);
            }
            if (cached.data.aiSignal === analysis.signal && Number(cached.data.aiConfidence) >= 65) {
              analysis.winProbability = Number(Math.min(92, analysis.winProbability + 5).toFixed(1));
            } else if (cached.data.aiSignal && cached.data.aiSignal !== 'HOLD' && cached.data.aiSignal !== analysis.signal && Number(cached.data.aiConfidence) >= 75) {
              analysis.winProbability = Number(Math.max(45, analysis.winProbability - 8).toFixed(1));
            }
          }
          this.requestAiDisplay(marketId, analysis, { enabled: true });
        }
        const sameMarketOpenCount = (this.ledger.openPositions || []).filter((p) => p.marketId === marketId).length;
        const sameMarketPendingCount = (this.ledger.pendingOrders || []).filter((p) => p.marketId === marketId).length;
        const hasMarketExposure = sameMarketOpenCount > 0 || sameMarketPendingCount > 0;
        const isFastImbalance = analysis.zoneStatus === 'M5_BULL_IMBALANCE_BUY' || analysis.zoneStatus === 'M5_BEAR_IMBALANCE_SELL';
        const stability = confirmSignalWithHysteresis(
          this.signalStability,
          marketId,
          analysis.signal,
          analysis.activePlan === TRADING_PLANS.STAND_BY,
          Date.now(),
          isFastImbalance ? 1 : (hasMarketExposure ? 2 : 1),
          isFastImbalance ? 0 : (hasMarketExposure ? 800 : 0)
        );
        let effectiveSignal = stability.confirmedSignal;
        analysis.confirmedSignal = effectiveSignal;
        analysis.signalTransitionPending = stability.isTransitioning ? stability.pendingTarget : null;
        this.ledger.latestAnalyses[marketId] = analysis;
        // อัปเดตหน้าการ์ด UI ทันทีเมื่อวิเคราะห์คู่เงินนี้เสร็จ ไม่ต้องรอครบทุกคู่ (6 ธ.ค. 2026 ผู้ใช้สั่ง)
        this.onStateUpdate(this.getState());

        // 0) ตรวจสอบ Pending Orders (Limit/Stop): หากเกี่ยวเปิดเป็น Position ให้ย้ายเข้า openPositions, หากเลย TP/SL ก่อนเปิด OR ให้ลบออกและคำนวณใหม่ (2 ธ.ค. ผู้ใช้สั่ง)
        const pendingList = Array.isArray(this.ledger.pendingOrders) ? this.ledger.pendingOrders : [];
        const remainingPending = [];
        let forceRecalcPending = false;
        const claimedTickets = new Set(
          (this.ledger.openPositions || []).map((op) => Number(op.mt5Ticket)).filter((t) => Number.isFinite(t) && t > 0)
        );
        for (const pend of pendingList) {
          if (pend.marketId !== marketId) {
            remainingPending.push(pend);
            continue;
          }
          const isBuyPend = pend.side === 'BUY';
          if (pend.executionMode === 'MT5_LOCAL' && pend.mt5Ticket && mt5PositionsSynced) {
            const stillPending = liveMt5PendingOrders.find((mo) => Number(mo.ticket) === Number(pend.mt5Ticket));
            if (!stillPending) {
              // จับคู่เฉพาะ Ticket ตรงกัน หรือ Ticket ใหม่ที่ยังไม่เคยถูก Claim (กันเปิดซ้ำไม้เดิมใน openPositions) (2 ธ.ค. ผู้ใช้สั่ง)
              const filledPos = liveMt5Positions.find(
                (mp) => Number(mp.ticket) === Number(pend.mt5Ticket)
                  || (mp.symbol === pend.brokerSymbol && !claimedTickets.has(Number(mp.ticket)))
              );
              if (filledPos && !claimedTickets.has(Number(filledPos.ticket))) {
                claimedTickets.add(Number(filledPos.ticket));
                const openedPos = {
                  ...pend,
                  mt5Ticket: Number(filledPos.ticket),
                  entryPrice: Number(filledPos.priceOpen || pend.pendingPrice),
                  initialStopLoss: pend.stopLoss,
                  stopLoss: Number(filledPos.sl || pend.stopLoss),
                  takeProfit: Number(filledPos.tp || pend.takeProfit),
                  trailingActivated: false,
                  breakEvenActivated: false,
                  openedAt: new Date().toISOString()
                };
                this.ledger.openPositions.push(openedPos);
                const entrySlip = detectSlippageAnomaly({ kind: 'ENTRY', pos: openedPos });
                if (entrySlip) {
                  this.recordSlippageCase(entrySlip);
                  this.pushActivity('SLIPPAGE_ENTRY_TP', marketId, `Slippage เปิดออเดอร์พ้น TP: ${openedPos.side} #${openedPos.mt5Ticket} เปิด=${openedPos.entryPrice} TP=${openedPos.takeProfit}`);
                }
                this.pushActivity('PENDING_FILLED', marketId, `Pending ${pend.orderType} #${pend.mt5Ticket} เกี่ยวเปิดออเดอร์แล้ว @ ${filledPos.priceOpen}`);
                continue;
              }
            }
          } else {
            const triggered = pend.orderType === 'BUY_LIMIT'
              ? analysis.price <= pend.pendingPrice
              : pend.orderType === 'BUY_STOP'
                ? analysis.price >= pend.pendingPrice
                : pend.orderType === 'SELL_LIMIT'
                  ? analysis.price >= pend.pendingPrice
                  : analysis.price <= pend.pendingPrice;
            if (triggered) {
              this.ledger.openPositions.push({
                ...pend,
                entryPrice: pend.pendingPrice,
                initialStopLoss: pend.stopLoss,
                trailingActivated: false,
                breakEvenActivated: false,
                openedAt: new Date().toISOString()
              });
              this.pushActivity('PENDING_FILLED', marketId, `Pending [PAPER] ${pend.orderType} เกี่ยวเปิดออเดอร์แล้ว @ ${pend.pendingPrice}`);
              continue;
            }
          }

          // ถ้าราคาเลย TP/SL หรือสัญญาณเปลี่ยนไปฝั่งตรงข้าม หรือราคาวิ่งห่างจุดเข้าเกิน 4x ATR (ไม่มั่นใจ) -> ลบ Pending ออกแล้วคำนวณใหม่ (2 ธ.ค. ผู้ใช้สั่ง)
          const passedTP = isBuyPend ? (analysis.price >= pend.takeProfit) : (analysis.price <= pend.takeProfit);
          const passedSL = isBuyPend ? (analysis.price <= pend.stopLoss) : (analysis.price >= pend.stopLoss);
          const holdSignalCancel = effectiveSignal === 'HOLD' || analysis.activePlan === TRADING_PLANS.STAND_BY;
          const oppositeSignal = (effectiveSignal === 'BUY' || effectiveSignal === 'SELL') && analysis.winProbability >= 55 && pend.side !== effectiveSignal;
          const staleTooFar = Math.abs(analysis.price - pend.pendingPrice) > Math.max(Number(analysis.atr14 || 0), 0.0001) * 4.0;
          if (passedTP || passedSL || oppositeSignal || staleTooFar || holdSignalCancel) {
            let mt5StillPending = false;
            if (pend.executionMode === 'MT5_LOCAL' && pend.mt5Ticket) {
              const cancelRes = await cancelMt5PendingOrder(pend.mt5Ticket, mt5Auth || {}).catch(() => null);
              const stillOnMt5 = mt5PositionsSynced && liveMt5PendingOrders.some((mo) => Number(mo.ticket) === Number(pend.mt5Ticket));
              if (stillOnMt5 && !cancelRes?.ok) {
                mt5StillPending = true;
              }
            }
            if (mt5StillPending) {
              remainingPending.push(pend);
              this.pushActivity('MT5_CANCEL_RETRY', marketId, `รอ Retry ยกเลิก Pending #${pend.mt5Ticket} บน MT5`);
              continue;
            }
            if (oppositeSignal) {
              if (!this.lastPendingFlipAt) this.lastPendingFlipAt = {};
              this.lastPendingFlipAt[marketId] = Date.now();
            }
            forceRecalcPending = !holdSignalCancel;
            const cancelCode = holdSignalCancel
              ? 'PENDING_HOLD_CANCEL'
              : (oppositeSignal ? 'PENDING_OPPOSITE_CANCEL' : (staleTooFar ? 'PENDING_STALE_CANCEL' : 'PENDING_CANCEL_RECALC'));
            const cancelDesc = holdSignalCancel
              ? `ลบ Pending ${pend.orderType} (สัญญาณเปลี่ยนเป็น HOLD / STAND_BY เพื่อไม่ให้เกี่ยวเปิดเอง)`
              : (oppositeSignal
                ? `ลบ Pending ${pend.orderType} (เปลี่ยนทางเป็น ${effectiveSignal} เพื่อเลือกทางเดียว)`
                : (staleTooFar
                  ? `ลบ Pending ${pend.orderType} (ราคาห่างจุดเข้าเกิน 4x ATR ไม่มั่นใจ)`
                  : `ลบ Pending ${pend.orderType} (เลย ${passedTP ? 'TP' : 'SL'} @ ${analysis.price} ก่อนเปิด OR) เพื่อคำนวณใหม่`));
            this.pushActivity(cancelCode, marketId, cancelDesc);
            continue;
          }
          remainingPending.push(pend);
        }
        this.ledger.pendingOrders = remainingPending;

        // กวาดลบ Pending จริงบน MT5 ที่ค้างอยู่ของคู่เงินนี้ทันทีเมื่อสัญญาณเป็น HOLD / STAND_BY (กัน Pending ตกค้างนอก Ledger) (2 ธ.ค. ผู้ใช้สั่ง)
        if (this.ledger.executionMode === 'MT5_LOCAL' && mt5PositionsSynced && (effectiveSignal === 'HOLD' || analysis.activePlan === TRADING_PLANS.STAND_BY)) {
          const mappedBrokerSym = String(this.ledger.mt5Status?.symbols?.[marketId] || '').toUpperCase();
          for (const mo of liveMt5PendingOrders) {
            const moSym = String(mo.symbol || '').toUpperCase();
            if (moSym.startsWith(marketId) || (mappedBrokerSym && moSym === mappedBrokerSym)) {
              const swRes = await cancelMt5PendingOrder(mo.ticket, mt5Auth || {}).catch(() => null);
              if (swRes?.ok) {
                this.pushActivity('PENDING_HOLD_MT5_SWEEP', marketId, `กวาดลบ Pending MT5 #${mo.ticket} อัตโนมัติ (สถานะ ${effectiveSignal})`);
              }
            }
          }
        }

        // 1) Auto-Adopt Position จริงทุกไม้จาก MT5 เข้า openPositions เพื่อวิเคราะห์และเลื่อน Trailing Stop SL ครบทุกออเดอร์ (2 ธ.ค. ผู้ใช้สั่ง)
        if (this.ledger.executionMode === 'MT5_LOCAL' && mt5PositionsSynced) {
          const mappedBrokerSym = String(this.ledger.mt5Status?.symbols?.[marketId] || '').toUpperCase();
          for (const mp of liveMt5Positions) {
            const tNum = Number(mp.ticket);
            if (!Number.isFinite(tNum) || tNum <= 0 || claimedTickets.has(tNum)) continue;
            const symUpper = String(mp.symbol || '').toUpperCase();
            if (symUpper.startsWith(marketId) || (mappedBrokerSym && symUpper === mappedBrokerSym)) {
              claimedTickets.add(tNum);
              const entryP = Number(mp.priceOpen || analysis.price);
              const fallbackSlDist = Math.max(Number(analysis.atr14 || 0) * 0.5, Number(analysis.brokerCap?.minStopDist || 0.3), spec.pipSize * 15);
              const mpSl = Number(mp.sl || 0);
              const alreadyBe = mpSl > 0 && (mp.side === 'SELL' ? mpSl <= entryP : mpSl >= entryP);
              // ถ้าออเดอร์ที่ Adopt ข้ามเครื่องมี SL อยู่ที่จุดเท่าทุน/กำไรแล้ว (alreadyBe) ต้องคำนวณ initialStopLoss จาก fallbackSlDist เพื่อไม่ให้ initialRisk = 0 จน Trailing Stop ไม่ทำงาน (4 ธ.ค. แก้ Bug ข้ามเครื่อง)
              const initSl = (mpSl > 0 && !alreadyBe)
                ? mpSl
                : Number((mp.side === 'BUY' ? (entryP - fallbackSlDist) : (entryP + fallbackSlDist)).toFixed(spec.decimals));
              const currentSl = mpSl > 0 ? mpSl : initSl;
              const initTp = Number(mp.tp) > 0
                ? Number(mp.tp)
                : Number((mp.side === 'BUY' ? (entryP + fallbackSlDist * 4.5) : (entryP - fallbackSlDist * 4.5)).toFixed(spec.decimals));
              this.ledger.openPositions.push({
                id: `pos_${marketId}_mt5_${tNum}`,
                marketId,
                brokerSymbol: mp.symbol,
                mt5Ticket: tNum,
                executionMode: 'MT5_LOCAL',
                side: mp.side === 'SELL' ? 'SELL' : 'BUY',
                lot: Number(mp.volume || 0.01),
                entryPrice: entryP,
                initialStopLoss: initSl,
                stopLoss: currentSl,
                takeProfit: initTp,
                mt5Profit: Number.isFinite(Number(mp.profit)) ? Number(mp.profit) : undefined,
                units: computePositionUnits(marketId, Number(mp.volume || 0.01), Boolean(this.ledger.mt5Status?.isCent || this.ledger.accountCurrency === 'USC')),
                trailingActivated: alreadyBe,
                breakEvenActivated: alreadyBe,
                openedAt: new Date().toISOString()
              });
            }
          }
        }

        // จัดการออเดอร์ที่เปิดอยู่ทุกไม้: ใช้ Auto Break-Even + Trailing Stop แยกวิเคราะห์รายไม้ (2 ธ.ค. ผู้ใช้สั่ง)
        const remaining = [];
        const seenActiveTickets = new Set();
        let trailingClosedProfit = 0;
        for (const pos of this.ledger.openPositions) {
          if (pos.marketId !== marketId) {
            remaining.push(pos);
            continue;
          }
          if (pos.mt5Ticket) {
            const tk = Number(pos.mt5Ticket);
            if (seenActiveTickets.has(tk)) continue;
            seenActiveTickets.add(tk);
          }
          const liveMt5 = pos.mt5Ticket ? liveMt5Positions.find((mp) => Number(mp.ticket) === Number(pos.mt5Ticket)) : null;
          // ถ้า Ticket บน MT5 ถูกปิดไปแล้ว ให้ดึง Deal จริงจาก MT5 เพื่อรู้ราคาปิด, PnL จริง และสาเหตุ (TP/SL/Stop-Out) (8 ธ.ค. 2026)
          if (pos.executionMode === 'MT5_LOCAL' && pos.mt5Ticket && mt5PositionsSynced && !liveMt5) {
            const dealInfo = await getMt5ClosedDealInfo(pos.mt5Ticket, mt5Auth || {}).catch(() => null);
            const syncExitPrice = (dealInfo?.ok && Number(dealInfo.closePrice) > 0) ? Number(dealInfo.closePrice) : analysis.price;
            const syncExactPnl = (dealInfo?.ok && Number.isFinite(Number(dealInfo.netProfit))) ? Number(dealInfo.netProfit) : null;
            let syncReason = pos.trailingActivated ? 'TRAILING_STOP_SYNC' : 'MT5_CLOSED_SYNC';
            if (dealInfo?.ok) {
              if (dealInfo.dealReason === 'TP') syncReason = 'MT5_TP_HIT';
              else if (dealInfo.dealReason === 'STOP_OUT') syncReason = 'MT5_STOP_OUT';
              else if (dealInfo.dealReason === 'SL') syncReason = pos.trailingActivated ? 'TRAILING_STOP_SYNC' : 'MT5_SL_HIT';
            }
            const closedRec = this.closePositionRecord(pos, syncExitPrice, syncReason, { exactPnlUsd: syncExactPnl });
            if (syncReason === 'MT5_STOP_OUT') {
              if (!this.lastLossCooldownUntil) this.lastLossCooldownUntil = {};
              this.lastLossCooldownUntil[marketId] = Date.now() + 600_000;
              this.pushActivity('MT5_STOP_OUT', marketId, `MT5 Margin Stop-Out #${pos.mt5Ticket} — พักเทรดคู่นี้ 10 นาที`);
            }
            if ((pos.trailingActivated || syncReason === 'MT5_TP_HIT') && Number(closedRec?.pnlUsd || 0) > 0) {
              trailingClosedProfit += Number(closedRec.pnlUsd || 0);
            }
            if (syncReason === 'MT5_TP_HIT' && Number(closedRec?.pnlUsd || 0) > 0) {
              this._tpCascadeRealizedPnlUsd = Number(this._tpCascadeRealizedPnlUsd || 0) + Number(closedRec.pnlUsd || 0);
              this._tpCascadeTriggerMsg = `${marketId} ชน TP แล้ว (+${closedRec.pnlUsd})`;
            }
            continue;
          }
          if (liveMt5) {
            if (Number(liveMt5.sl) > 0) pos.stopLoss = Number(liveMt5.sl);
            if (Number(liveMt5.tp) > 0) pos.takeProfit = Number(liveMt5.tp);
            if (Number.isFinite(Number(liveMt5.profit))) pos.mt5Profit = Number(liveMt5.profit);
          }

          const hitSL = pos.side === 'BUY' ? analysis.price <= pos.stopLoss : analysis.price >= pos.stopLoss;
          const hitTP = pos.side === 'BUY' ? analysis.price >= pos.takeProfit : analysis.price <= pos.takeProfit;

          if (hitSL) {
            if (pos.executionMode === 'MT5_LOCAL' && pos.mt5Ticket) {
              await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => {});
            }
            const closedRec = this.closePositionRecord(pos, pos.stopLoss, pos.trailingActivated ? 'TRAILING_STOP_CLOSE' : 'STOP_LOSS');
            if (pos.trailingActivated && Number(closedRec?.pnlUsd || 0) > 0) {
              trailingClosedProfit += Number(closedRec.pnlUsd || 0);
            }
          } else if (hitTP) {
            if (pos.executionMode === 'MT5_LOCAL' && pos.mt5Ticket) {
              await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => {});
            }
            const closedTp = this.closePositionRecord(pos, pos.takeProfit, 'TAKE_PROFIT_CAP');
            if (Number(closedTp?.pnlUsd || 0) > 0) {
              this._tpCascadeRealizedPnlUsd = Number(this._tpCascadeRealizedPnlUsd || 0) + Number(closedTp.pnlUsd || 0);
              this._tpCascadeTriggerMsg = `${marketId} ชน TP แล้ว (+${closedTp.pnlUsd})`;
            }
          } else {
            // Soft Pre-SL Early Exit: ชิงปิดก่อนถึง Hard SL เพื่อลดโอกาสเกิด Slippage ทะลุ SL (5 ธ.ค. ผู้ใช้สั่ง)
            const spreadPrice = Number(liveMt5?.spreadPrice || (analysis.spreadPips ? analysis.spreadPips * spec.pipSize : spec.pipSize * 2));
            const preSl = evaluateSoftPreSlExit({ pos, currentPrice: analysis.price, spreadPrice, decimals: spec.decimals, spreadMult: 1.1, riskRatio: 0.05, maxRiskRatio: 0.10 });
            if (preSl.shouldClose) {
              if (pos.executionMode === 'MT5_LOCAL' && pos.mt5Ticket) {
                await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => {});
              }
              const closedRec = this.closePositionRecord(pos, analysis.price, preSl.reason);
              this.recordSlippageCase({
                caseType: 'SOFT_PRE_SL_SAVED',
                marketId: pos.marketId,
                side: pos.side,
                mt5Ticket: pos.mt5Ticket || null,
                stopLoss: pos.stopLoss,
                exitPrice: analysis.price,
                savedDistToSl: preSl.distToSl,
                preSlBuffer: preSl.preSlBuffer,
                pnlUsd: closedRec?.pnlUsd ?? 0
              });
              if (pos.trailingActivated && Number(closedRec?.pnlUsd || 0) > 0) {
                trailingClosedProfit += Number(closedRec.pnlUsd || 0);
              }
              continue;
            }
            // Fast Auto Break-Even (>= 0.35R หรือกำไรค้าง >= 10 วินาที) & Trailing Stop (>= 0.65R) (2 ธ.ค. ผู้ใช้สั่ง)
            let initialRisk = Math.abs(Number(pos.entryPrice) - Number(pos.initialStopLoss || pos.stopLoss));
            if (!Number.isFinite(initialRisk) || initialRisk <= 0) {
              initialRisk = Math.max(Number(analysis.atr14 || 0) * 0.5, Number(analysis.brokerCap?.minStopDist || 0.3), spec.pipSize * 15);
              pos.initialStopLoss = Number((pos.side === 'BUY' ? (Number(pos.entryPrice) - initialRisk) : (Number(pos.entryPrice) + initialRisk)).toFixed(spec.decimals));
            }
            const profitDist = pos.side === 'BUY' ? (analysis.price - pos.entryPrice) : (pos.entryPrice - analysis.price);
            if (profitDist > 0) {
              if (!pos.profitSinceAt) pos.profitSinceAt = new Date().toISOString();
              pos.lossSinceAt = null;
            } else {
              pos.profitSinceAt = null;
              if (profitDist < 0 && !pos.lossSinceAt) pos.lossSinceAt = new Date().toISOString();
              else if (profitDist >= 0) pos.lossSinceAt = null;
            }
            // ปิดวงจร ADVERSE_TIME_CUT_REVERSE ใน Live Scan (จากข้อมูล D1 พบว่าหั่นซ้าย-ขวาเป็นสาเหตุขาดทุนหลัก 100% — ใช้ SL/Trailing จริงแทน) (7 ธ.ค. 2026 ผู้ใช้สั่ง)
            const adverseRev = { shouldReverse: false };
            // ห้ามเปิดไม้สวนทับสัญญาณหลัก (ป้องกันโดน SIGNAL_REVERSAL_CLOSE ปิดใน 1 วิ) และห้ามสวนในตลาด Sideway (7 ธ.ค. 2026 ผู้ใช้สั่ง)
            const reverseMatchesSignal = analysis.signal === 'HOLD' || adverseRev.reverseSide === analysis.signal;
            if (adverseRev.shouldReverse && analysis.regime !== 'RANGING' && reverseMatchesSignal) {
              if (pos.executionMode === 'MT5_LOCAL' && pos.mt5Ticket) {
                await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => {});
              }
              const closedRev = this.closePositionRecord(pos, analysis.price, 'ADVERSE_TIME_CUT_REVERSE');
              const lossToCover = Math.max(Math.abs(Number(closedRev?.pnlUsd || 0)), Number(this.ledger.lossDebtUsd || 0));
              const revSide = adverseRev.reverseSide;
              const revSl = Number((revSide === 'BUY' ? (analysis.price - initialRisk) : (analysis.price + initialRisk)).toFixed(spec.decimals));
              const revTp = computeRecoveryTakeProfit({
                entryPrice: analysis.price,
                side: revSide,
                stopLoss: revSl,
                lossToRecoverUsd: lossToCover,
                units: Number(pos.units || 0),
                decimals: spec.decimals
              });
              let revTicket = null;
              let revEntry = Number(analysis.price.toFixed(spec.decimals));
              let revBrokerSym = pos.brokerSymbol || marketId;
              let revOpened = true;
              if (this.ledger.executionMode === 'MT5_LOCAL') {
                const mt5Rev = await this.sendBotOrder({
                  symbol: marketId,
                  side: revSide,
                  lot: Number(pos.lot || 0.01),
                  sl: revSl,
                  tp: revTp,
                  ...(mt5Auth || {})
                }).catch((e) => ({ ok: false, error: e?.message || 'MT5 reverse failed' }));
                if (mt5Rev?.ok) {
                  revTicket = mt5Rev.ticket || null;
                  revEntry = mt5Rev.price || revEntry;
                  revBrokerSym = mt5Rev.symbol || revBrokerSym;
                } else {
                  revOpened = false;
                  this.pushActivity('MT5_ERROR', marketId, `ออกไม้สวน ${revSide} ไม่สำเร็จ: ${mt5Rev?.error || 'MT5 error'}`);
                }
              }
              if (revOpened) {
                remaining.push({
                  id: `pos_${marketId}_rev_${Date.now()}`,
                  marketId,
                  brokerSymbol: revBrokerSym,
                  mt5Ticket: revTicket,
                  executionMode: this.ledger.executionMode,
                  timeframe: M5_ONLY_TIMEFRAME,
                  planUsed: pos.planUsed || analysis.activePlan,
                  side: revSide,
                  lot: Number(pos.lot || 0.01),
                  entryPrice: revEntry,
                  initialStopLoss: revSl,
                  stopLoss: revSl,
                  takeProfit: revTp,
                  units: Number(pos.units || 0),
                  reverseChainCount: Number(pos.reverseChainCount || 0) + 1,
                  trailingActivated: false,
                  breakEvenActivated: false,
                  openedAt: new Date().toISOString()
                });
                this.pushActivity(
                  'ADVERSE_TIME_CUT_REVERSE',
                  marketId,
                  `ติดลบเกิน ${adverseRev.lossHeldSec}s → ปิด ${pos.side} แล้วออกไม้สวน ${revSide} ทันที @ ${revEntry} (ตั้ง TP Recovery ${revTp} ชดเชย $${lossToCover.toFixed(2)})`
                );
              }
              continue;
            }
            const profitHeldSec = pos.profitSinceAt ? Math.max(0, (Date.now() - Date.parse(pos.profitSinceAt)) / 1000) : 0;
            const rMult = initialRisk > 0 ? (profitDist / initialRisk) : 0;
            if (initialRisk > 0 && profitDist > 0 && rMult >= 0.70) {
              let aiSuggestedSl = null;
              let aiTrailGap = null;
              let aiSlReason = '';
              // ย้าย Break-Even ขั้นแรกทันทีโดยไม่รอ LLM; เรียก AI Advisor เฉพาะช่วง Trailing Lock (>= 0.65R)
              if (this.askAiTrailingSl && pos.breakEvenActivated && rMult >= 0.65) {
                const cachedSl = this.aiSlCache[pos.id];
                if (cachedSl && Date.now() - cachedSl.at < 60_000) {
                  aiSuggestedSl = cachedSl.suggestedSl;
                  aiTrailGap = cachedSl.trailGap || null;
                  aiSlReason = cachedSl.reasonTh || '';
                } else {
                  const aiSlRes = await this.askAiTrailingSl({ pos, analysis }).catch(() => null);
                  if (aiSlRes?.ok && (Number.isFinite(Number(aiSlRes.suggestedSl)) || Number.isFinite(Number(aiSlRes.trailGap)))) {
                    this.aiSlCache[pos.id] = {
                      at: Date.now(),
                      suggestedSl: Number(aiSlRes.suggestedSl || 0),
                      trailGap: Number(aiSlRes.trailGap || 0),
                      reasonTh: aiSlRes.reasonTh || ''
                    };
                    aiSuggestedSl = Number(aiSlRes.suggestedSl || 0);
                    aiTrailGap = Number(aiSlRes.trailGap || 0);
                    aiSlReason = aiSlRes.reasonTh || '';
                  }
                }
              }
              const floatingProfitUsd = profitDist * Number(pos.units || 0);
              const trail = computeTrailingSlTarget({
                pos,
                currentPrice: analysis.price,
                decimals: spec.decimals,
                pipSize: spec.pipSize,
                atr14: analysis.atr14 || 0,
                brokerCap: analysis.brokerCap || null,
                aiSuggestedSl,
                aiTrailGap,
                profitHeldSec,
                lossDebtUsd: 0,
                floatingProfitUsd,
                letWinnersRun: true,
                fastBeMinR: 0.20,
                fastBeSec: 5
              });
              if (trail.shouldMove) {
                let canUpdateSl = true;
                if (pos.executionMode === 'MT5_LOCAL' && pos.mt5Ticket) {
                  const modRes = await modifyMt5Position(pos.mt5Ticket, trail.newSl, pos.takeProfit, mt5Auth || {}).catch(() => null);
                  if (!modRes?.ok) canUpdateSl = false;
                }
                if (canUpdateSl) {
                  pos.stopLoss = trail.newSl;
                  pos.trailingActivated = true;
                  if (trail.mode === 'BREAK_EVEN') pos.breakEvenActivated = true;
                  this.pushActivity(
                    'TRAILING_SL',
                    marketId,
                    `ย้าย SL ${trail.mode === 'BREAK_EVEN' ? 'กันทุนอัตโนมัติ' : 'Trailing Stop'} (${trail.rMultiple}R) → ${trail.newSl}${aiSlReason ? ` (${aiSlReason})` : ''}`
                  );
                }
              }
            }
            remaining.push(pos);
          }
        }
        this.ledger.openPositions = remaining;

        // วิเคราะห์แท่ง M15 ปัจจุบัน + เวลาที่เหลือของแท่ง + เทรนด์ย่อย M5 ก่อนเช็คกลับฝั่ง (แก้ TDZ recoveryFlipSignal) (7 ธ.ค. 2026 ผู้ใช้สั่ง)
        const m15Timing = evaluateM15M5CandleTiming({
          candles,
          price: analysis.price,
          atr14: analysis.atr14 || 0,
          ema20: analysis.ema20 || 0,
          decimals: spec.decimals
        });
        analysis.m15Timing = m15Timing;
        const prevM15State = this.m15SubTrendState?.[marketId] || null;
        const sameM15Window = Boolean(prevM15State && prevM15State.windowStartMs === m15Timing.windowStartMs);
        const suddenM15Flip = sameM15Window
          && prevM15State.subTrend !== 'FLAT'
          && m15Timing.subTrend !== 'FLAT'
          && prevM15State.subTrend !== m15Timing.subTrend;
        if (!this.m15SubTrendState) this.m15SubTrendState = {};
        this.m15SubTrendState[marketId] = { windowStartMs: m15Timing.windowStartMs, subTrend: m15Timing.subTrend };

        const hasOpenMarketPos = (this.ledger.openPositions || []).some((p) => p.marketId === marketId);
        let recoveryFlipSignal = '';
        if (suddenM15Flip && hasOpenMarketPos) {
          recoveryFlipSignal = m15Timing.subTrend === 'UP' ? 'BUY' : 'SELL';
          this.pushActivity(
            'M15_SUBTREND_FLIP_RECOVERY',
            marketId,
            `เทรนด์ย่อยในแท่ง M15 (เหลือ ${m15Timing.m15RemainingSec}s) เปลี่ยนทิศกระทันหันเป็น ${recoveryFlipSignal} — เตรียมออกไม้แก้`
          );
        }

        // ปิด Order เก่าฝั่งตรงข้ามเฉพาะเมื่อสัญญาณกลับฝั่งมั่นใจสูงมาก (>= 82%) และถือครบ 300 วินาที (1 แท่ง M5) เพื่อไม่ให้หั่นไม้ชนะทิ้งกลางทาง (8 ธ.ค. 2026)
        const strongReversalSignal = (effectiveSignal === 'BUY' || effectiveSignal === 'SELL') && Number(analysis.winProbability || 0) >= 82;
        if (strongReversalSignal) {
          const oppositeOpen = this.ledger.openPositions.filter((p) => p.marketId === marketId && p.side !== effectiveSignal);
          if (oppositeOpen.length > 0) {
            const keptAfterRev = [];
            for (const p of this.ledger.openPositions) {
              const pUnrealized = p.side === 'BUY' ? (analysis.price - p.entryPrice) : (p.entryPrice - analysis.price);
              const pAlignedWithTrend = analysis.ema20 > 0 && analysis.ema50 > 0 && (
                p.side === 'BUY' ? (analysis.ema20 > analysis.ema50 && analysis.price > analysis.ema50) : (analysis.ema20 < analysis.ema50 && analysis.price < analysis.ema50)
              );
              const pAgeSec = p.openedAt ? Math.max(0, (Date.now() - Date.parse(p.openedAt)) / 1000) : 999;
              const pInitRisk = Math.max(1e-6, Math.abs(Number(p.entryPrice || 0) - Number(p.initialStopLoss || p.stopLoss || p.entryPrice || 0)));
              const pLossR = pUnrealized < 0 ? (Math.abs(pUnrealized) / pInitRisk) : 0;
              const pAgeReady = pAgeSec >= 180 && ((pAgeSec >= 420 && pUnrealized < 0) || (pAgeSec >= 300 && pUnrealized >= 0) || (pLossR >= 0.85 && Number(analysis.winProbability || 0) >= 86));
              const notMicroLoss = pUnrealized >= 0 || pLossR >= 0.45;
              // ไม้ที่กำลังกำไรอยู่ให้ Break-Even/Trailing/TP จัดการเอง ยกเว้นมั่นใจ >= 85%
              const profitProtected = pUnrealized > 0 && Number(analysis.winProbability || 0) < 85;
              // ปลดล็อกเปิด Hedge 2 ทาง (BUY + SELL) ตามความมั่นใจ: งดปิดฝั่งตรงข้ามที่ขาดทุนด้วย SIGNAL_REVERSAL_CLOSE เพื่อเทรดแก้ไม้จนกว่ากำไร (9 ธ.ค. 2026 ผู้ใช้สั่ง)
              const allowCloseOpposite = false && p.marketId === marketId && p.side !== effectiveSignal
                && pAgeReady
                && notMicroLoss
                && !profitProtected
                && (!(pUnrealized > 0 && pAlignedWithTrend) || Number(analysis.winProbability || 0) >= 85);
              if (allowCloseOpposite) {
                if (p.executionMode === 'MT5_LOCAL' && p.mt5Ticket) {
                  await closeMt5Position(p.mt5Ticket, mt5Auth || {}).catch(() => {});
                }
                this.closePositionRecord(p, analysis.price, 'SIGNAL_REVERSAL_CLOSE');
                this.pushActivity('SIGNAL_REVERSAL_CLOSE', marketId, `ผลวิเคราะห์กลับฝั่งมั่นใจสูงเป็น ${effectiveSignal} (${analysis.winProbability}%) → ปิด ${p.side} เก่าก่อนทันที`);
              } else {
                keptAfterRev.push(p);
              }
            }
            this.ledger.openPositions = keptAfterRev;
          }
        }

        // เมื่อมีไม้โดน Trailing Stop ด้วยกำไร และผลรวมสุทธิของคู่เงินนี้เป็นบวก (+) -> รวบปิดทุกไม้ที่เหลือทันที (ไม่สนว่าไม้ใดขาดทุนอยู่) (3 ธ.ค. 2026 ผู้ใช้สั่ง)
        if (trailingClosedProfit > 0) {
          const marketRest = this.ledger.openPositions.filter((p) => p.marketId === marketId);
          if (marketRest.length > 0) {
            const remUnrealized = marketRest.reduce((sum, p) => {
              const diff = p.side === 'BUY' ? (analysis.price - p.entryPrice) : (p.entryPrice - analysis.price);
              return sum + diff * Number(p.units || 0);
            }, 0);
            const combinedNet = Number((trailingClosedProfit + remUnrealized).toFixed(2));
            if (combinedNet > 0.50) {
              const afterCloseAll = [];
              for (const p of this.ledger.openPositions) {
                if (p.marketId !== marketId) {
                  afterCloseAll.push(p);
                  continue;
                }
                if (p.executionMode === 'MT5_LOCAL' && p.mt5Ticket) {
                  await closeMt5Position(p.mt5Ticket, mt5Auth || {}).catch(() => {});
                }
                this.closePositionRecord(p, analysis.price, 'TRAILING_BASKET_POSITIVE_CLOSE');
              }
              this.ledger.openPositions = afterCloseAll;
              this.pushActivity(
                'TRAILING_BASKET_POSITIVE_CLOSE',
                marketId,
                `โดน Trailing Stop (+${trailingClosedProfit.toFixed(2)}) และผลรวมสุทธิเป็นบวก (+${combinedNet}) → รวบปิดทุกไม้ของ ${marketId} แล้ว`
              );
            }
          }
        }

        const minLotCfg = Math.max(0.01, Number(this.ledger.minLot || 0.01));
        const maxLotCfg = Math.max(minLotCfg, Number(this.ledger.maxLot || 0.5));
        const usedLotForMarket = Number(
          this.ledger.openPositions
            .filter((p) => p.marketId === marketId)
            .reduce((s, p) => s + Math.max(0, Number(p.lot || 0)), 0)
            .toFixed(2)
        );
        const remainingLotForMarket = Number((maxLotCfg - usedLotForMarket).toFixed(2));
        if (remainingLotForMarket < minLotCfg) {
          if (Array.isArray(this.ledger.pendingOrders)) {
            const toCancelCap = this.ledger.pendingOrders.filter((p) => p.marketId === marketId);
            for (const cp of toCancelCap) {
              if (cp.executionMode === 'MT5_LOCAL' && cp.mt5Ticket) {
                await cancelMt5PendingOrder(cp.mt5Ticket, mt5Auth || {}).catch(() => {});
              }
              this.pushActivity('PENDING_CAP_CANCEL', marketId, `สะสม Lot ครบเพดาน (${usedLotForMarket}/${maxLotCfg}) → ลบ Pending ${cp.orderType} ที่ค้างออก`);
            }
            if (toCancelCap.length > 0) {
              this.ledger.pendingOrders = this.ledger.pendingOrders.filter((p) => p.marketId !== marketId);
            }
          }
          // กวาดลบ Pending จริงบน MT5 ทั้งหมดของคู่เงินนี้เมื่อ Lot สะสมเปิดครบ Max Lot แล้ว (3 ธ.ค. 2026 ผู้ใช้สั่ง)
          if (this.ledger.executionMode === 'MT5_LOCAL' && mt5PositionsSynced) {
            const mappedBrokerSym = String(this.ledger.mt5Status?.symbols?.[marketId] || '').toUpperCase();
            for (const mo of liveMt5PendingOrders) {
              const moSym = String(mo.symbol || '').toUpperCase();
              if (moSym.startsWith(marketId) || (mappedBrokerSym && moSym === mappedBrokerSym)) {
                const swRes = await cancelMt5PendingOrder(mo.ticket, mt5Auth || {}).catch(() => null);
                if (swRes?.ok) {
                  this.pushActivity('PENDING_MAX_LOT_SWEEP', marketId, `เปิดครบ Max Lot (${usedLotForMarket}/${maxLotCfg}) → ปิด Pending MT5 #${mo.ticket} แล้ว`);
                }
              }
            }
          }
        }

        // 2) ออกไม้แบบ Stop + Limit ควบคู่กัน + Cumulative Max-Lot MM (ออกจริงเมื่อวิเคราะห์ได้ BUY/SELL ไม่ติดค้าง fractalKey เก่า) (3 ธ.ค. 2026 ผู้ใช้สั่ง)
        const fractalKey = analysis.fractal?.signalKey || '';
        const lastFractalMap = this.ledger.lastFractalSignalKeys || {};
        if (!this.lastMarketMinuteKeys) this.lastMarketMinuteKeys = {};
        const trendFallback = (!recoveryFlipSignal && effectiveSignal === 'HOLD' && m15Timing.signal === 'HOLD')
          ? evaluateTrendFollowEntry({
              price: analysis.price,
              ema20: analysis.ema20,
              ema50: analysis.ema50,
              rsi14: analysis.rsi14,
              activePlan: analysis.activePlan
            })
          : { signal: 'HOLD' };
        effectiveSignal = recoveryFlipSignal
          || (m15Timing.signal !== 'HOLD' && effectiveSignal === 'HOLD' ? m15Timing.signal : effectiveSignal);
        if (effectiveSignal === 'HOLD' && trendFallback.signal !== 'HOLD') {
          effectiveSignal = trendFallback.signal;
          analysis.signal = trendFallback.signal;
          analysis.confirmedSignal = trendFallback.signal;
          analysis.reasons = [`ออกไม้ตามเทรนด์ (${trendFallback.reasonCode})`, ...(analysis.reasons || [])];
          this.pushActivity('TREND_FOLLOW_ENTRY', marketId, `ออกไม้ตามเทรนด์ตลาด (${trendFallback.reasonCode}) @ ${analysis.price}`);
        }
        // ยกเลิกโหมดบังคับสลับฝั่งชั่วคราว (TEMP_LOSS_REVERSE_MODE) เพื่อไม่ให้กลับหัวสัญญาณ AI (9 ธ.ค. 2026 ผู้ใช้สั่ง)
        const marketMinKey = `${analysis.activePlan}_${effectiveSignal}_${Math.floor(Date.now() / 30_000)}`;
        const isMarketPlan = HYBRID_MARKET_PLANS.has(analysis.activePlan);
        const isNewSignal = forceRecalcPending || Boolean(recoveryFlipSignal) || (this.lastMarketMinuteKeys[marketId] !== marketMinKey);
        const marketPendingCount = (this.ledger.pendingOrders || []).filter((p) => p.marketId === marketId).length;
        // ปิดระบบหน่วงเวลาทั้งหมดตามคำสั่งผู้ใช้ (9 ธ.ค. 2026): ไม่พัก Loss Cooldown, ไม่พัก Entry Cooldown, ไม่ล็อก DD 60 นาที, ไม่หน่วงเปิดแท่ง 3s
        const inLossCooldown = false;
        if (!this.lastEntryAtByMarket) this.lastEntryAtByMarket = {};
        const lastEntryMs = Number(this.lastEntryAtByMarket[marketId] || 0);
        const isHighConfidence = Number(analysis.winProbability || 0) >= 72;
        const entryCooldownMs = 0;
        const inMarketEntryCooldown = false;
        const todayDateStr = new Date().toISOString().slice(0, 10);
        if (this.ledger.dailyPnlTracker?.dateStr !== todayDateStr) {
          this.sessionRealizedPnlUsd = 0;
          this.sessionDdLockUntilMs = 0;
        }
        const sessionPnlNow = Number(this.sessionRealizedPnlUsd || 0);
        const refBalForDaily = (this.ledger.executionMode === 'MT5_LOCAL' && Number(this.ledger.mt5Status?.balance) > 0)
          ? Number(this.ledger.mt5Status.balance)
          : Number(this.ledger.balanceUsd || 500);
        this.ledger.sessionDdLock = { locked: false };
        const isDailyDdLocked = false;
        const blockedSameSideAfterLoss = false;
        // คำนวณ instantMarket ล่วงหน้า: หากมั่นใจสูง (>= 75% / M15 Flip / แผน Hybrid) ให้แทนที่ Pending เก่าได้ทันที และไม่ติดล็อก 3 นาทีหลังแพ้ (6 ธ.ค. 2026 ผู้ใช้สั่ง)
        const instantMarket = shouldUseInstantMarket({
          winProbability: analysis.winProbability,
          activePlan: analysis.activePlan,
          m15Pattern: m15Timing.pattern,
          isRecoveryFlip: Boolean(recoveryFlipSignal),
          isVolatilitySpike: Boolean(analysis.isVolatilitySpike)
        });
        const sameDirPendings = (this.ledger.pendingOrders || []).filter((p) => p.marketId === marketId && p.side === effectiveSignal);
        // ยกเลิกเฉพาะ Pending เดิมที่ค้าง >= 15 วินาที ไม่ยกเลิก Companion Limit ที่เพิ่งวางในรอบก่อนหน้า (6 ธ.ค. 2026 ผู้ใช้สั่ง)
        const upgradablePendings = sameDirPendings.filter((p) => (Date.now() - Date.parse(p.createdAt || p.openedAt || 0)) >= 15_000);
        const canUpgradePending = instantMarket && upgradablePendings.length > 0 && upgradablePendings.length === sameDirPendings.length;
        const hasSameDirPending = sameDirPendings.length > 0 && !canUpgradePending;
        const inCandleOpenGuard = false;
        if (calendarLock.locked && (effectiveSignal === 'BUY' || effectiveSignal === 'SELL')) {
          this.pushActivity('NEWS_BLACKOUT_HOLD', marketId, calendarLock.reason);
        }
        const isSidewayMidScore = analysis.regime === 'RANGING' && Math.abs(Number(analysis.compositeScore ?? 50) - 50) < 8;
        // M1 + M5 Alligator + Moving Average + Momentum + Bears/Bulls Power Confluence Gate (8 ธ.ค. 2026 ผู้ใช้สั่ง)
        /*
          ปัญหาเดิม (v2.153.0–v2.157.0): Short-Term Candle Vision อ้างตัวแปร m1CandlesForConfluence ที่ไม่เคยประกาศ
                      → ReferenceError ทุกครั้งที่สัญญาณผ่านทุกด่านจนถึงขั้นเปิดไม้ → scanLoop พังทั้งรอบ ไม่มีออเดอร์ออกเลย
                      (VPS log 9 ธ.ค. 2026: 3,189 ครั้ง ตั้งแต่ 10:19 น.)
          แก้ (v2.158.0, 9 ธ.ค. 2026 ผู้ใช้สั่ง): ประกาศเป็นแท่ง M1 ชุดเดียวกับที่ใช้ทำ Confluence [RULE-17]
        */
        const m1CandlesForConfluence = candles;
        const m5CandlesForConfluence = aggregateM1ToM5Candles(candles);
        const m1m5Confluence = evaluateM1M5Confluence({
          m1Candles: m1CandlesForConfluence,
          m5Candles: m5CandlesForConfluence,
          signal: effectiveSignal,
          price: analysis.price
        });
        analysis.m1m5Confluence = m1m5Confluence;
        // Express Entry: หากมั่นใจ >= 72% อนุญาตให้ผ่าน M1/M5 Confluence Gate ได้ (9 ธ.ค. 2026)
        const confluenceBlocked = !recoveryFlipSignal && !isHighConfidence && (effectiveSignal === 'BUY' || effectiveSignal === 'SELL') && !m1m5Confluence.allowed;
        if (confluenceBlocked) {
          this.pushActivity('M1_M5_CONFLUENCE_SKIP', marketId, m1m5Confluence.reason);
        } else if (m1m5Confluence.alignedBoth) {
          analysis.winProbability = Number(Math.min(92, Number(analysis.winProbability || 65) + 3).toFixed(1));
        }
        const isTrendingMarket = analysis.regime === 'TRENDING_BULL' || analysis.regime === 'TRENDING_BEAR';
        const preBrainKey = `${marketId}__${analysis.activePlan}__${analysis.sessionWindow || ''}`;
        const preBrainBucket = this.aiMemory?.buckets?.[preBrainKey] || null;
        const pairGate = (effectiveSignal === 'BUY' || effectiveSignal === 'SELL')
          ? evaluatePairQualityGate({
              marketId,
              effectiveSignal,
              analysis,
              m15Timing,
              brainBucket: preBrainBucket,
              isRecoveryFlip: Boolean(recoveryFlipSignal)
            })
          : { allowed: true, code: 'OK', reason: '', lotScale: 1 };
        const minEntryProb = isTrendingMarket ? 58 : 65;
        const probPass = pairGate.allowed && (analysis.winProbability >= 65 || (isTrendingMarket && analysis.winProbability >= minEntryProb) || Boolean(recoveryFlipSignal));
        if (!pairGate.allowed && (effectiveSignal === 'BUY' || effectiveSignal === 'SELL') && isMarketEnabled && !calendarLock.locked && !confluenceBlocked && !isDailyDdLocked) {
          this.pushActivity(pairGate.code, marketId, pairGate.reason);
        } else if (!probPass && (effectiveSignal === 'BUY' || effectiveSignal === 'SELL') && isMarketEnabled && !calendarLock.locked && !confluenceBlocked && !isDailyDdLocked) {
          this.pushActivity('LOW_PROB_SKIP', marketId, `รอความมั่นใจ ${effectiveSignal} (${analysis.winProbability}% < ${minEntryProb}% ในตลาด ${analysis.regime})`);
        } else if (probPass && (effectiveSignal === 'BUY' || effectiveSignal === 'SELL') && isMarketEnabled && !calendarLock.locked && !confluenceBlocked && !isDailyDdLocked) {
          if (inMarketEntryCooldown) {
            const waitSec = Math.max(1, Math.ceil((entryCooldownMs - (Date.now() - lastEntryMs)) / 1000));
            this.pushActivity('ENTRY_COOLDOWN_SKIP', marketId, `พัก Cooldown กันเปิดซ้ำ (${effectiveSignal} รออีก ${waitSec}s)`);
          } else if (inLossCooldown) {
            const waitSec = Math.max(1, Math.ceil((Number(this.lastLossCooldownUntil?.[marketId] || 0) - Date.now()) / 1000));
            this.pushActivity('LOSS_COOLDOWN_SKIP', marketId, `พักหลังแพ้ (${effectiveSignal} รออีก ${waitSec}s)`);
          } else if (isSidewayMidScore) {
            this.pushActivity('SIDEWAY_MID_SKIP', marketId, `ตลาด Sideway คะแนนกลาง (${analysis.compositeScore}) — งดเข้า ${effectiveSignal}`);
          }
        }
        if (isMarketEnabled && !calendarLock.locked && !confluenceBlocked && !hasSameDirPending && !inCandleOpenGuard && !inLossCooldown && !inMarketEntryCooldown && !isDailyDdLocked && !isSidewayMidScore && remainingLotForMarket >= minLotCfg && (effectiveSignal === 'BUY' || effectiveSignal === 'SELL') && probPass && (isNewSignal || canUpgradePending)) {
          // ถ้ายกระดับเป็น MARKET ทันที และมี Pending เก่าค้างเกิน 15s -> ยกเลิก Pending เก่าออกก่อนเพื่อไม่ให้ขวางไม้ใหม่ (6 ธ.ค. 2026 ผู้ใช้สั่ง)
          if (canUpgradePending) {
            const mt5AuthPre = this.ledger.executionMode === 'MT5_LOCAL' ? await this.getMt5Auth().catch(() => ({})) : {};
            for (const sp of sameDirPendings) {
              if (sp.executionMode === 'MT5_LOCAL' && sp.mt5Ticket) {
                await cancelMt5PendingOrder(sp.mt5Ticket, mt5AuthPre || {}).catch(() => {});
              }
            }
            this.ledger.pendingOrders = (this.ledger.pendingOrders || []).filter((p) => !(p.marketId === marketId && p.side === effectiveSignal));
            this.pushActivity('PENDING_UPGRADED_TO_MARKET', marketId, `สัญญาณมั่นใจสูง (${analysis.winProbability}%) → ยกเลิก Pending ${effectiveSignal} เดิมเพื่อเปิด MARKET ทันที`);
          }
          // ตรวจแนวรับ-แนวต้านก่อนเปิด Order: ห้าม BUY ชนแนวต้าน และห้าม SELL ชนแนวรับ (ยกเว้นมั่นใจ >= 72%) (9 ธ.ค. 2026)
          const srGuard = evaluateSupportResistanceGuard({
            signal: effectiveSignal,
            price: analysis.price,
            zones: analysis.zones,
            atr14: analysis.atr14 || 0
          });
          if (srGuard.blocked && !isHighConfidence) {
            this.pushActivity('SR_ZONE_BLOCK', marketId, srGuard.reason);
            continue;
          }

          const dualSetup = computeDualStopLimitSetup({
            signal: effectiveSignal,
            price: analysis.price,
            atr14: analysis.atr14 || 0,
            stopLoss: analysis.stopLoss,
            takeProfit: analysis.takeProfit,
            decimals: spec.decimals,
            brokerCap: analysis.brokerCap || null,
            activePlan: analysis.activePlan,
            marketId
          });
          // หากมั่นใจสูง (>= 75%) / ไม้แก้ / Expiry Sweep -> เปิด MARKET ทันที
          // หากไม่มั่นใจเต็มร้อย (52–74%) หรือเพิ่งแพ้ฝั่งเดียวกัน -> วาง Pending LIMIT รอราคาดีแทนการค้างรอ 3 นาที (6 ธ.ค. 2026 ผู้ใช้สั่ง)
          const preferLimitAfterLoss = blockedSameSideAfterLoss && !instantMarket;
          let pendSetup = instantMarket
            ? (dualSetup?.primary?.executionType === 'MARKET' ? dualSetup.primary : (dualSetup?.companionLimit || dualSetup?.primary))
            : ((!preferLimitAfterLoss && analysis.preferredOrderMode === 'PENDING_STOP') ? dualSetup?.primary : (dualSetup?.companionLimit || dualSetup?.primary));
          if (!pendSetup) continue;
          // Short-Term Candle Vision (9 ธ.ค. 2026): กันยิง MARKET ไล่ราคาตอน RSI ตึง/กำลังเด้งสวน → แปลงเป็น LIMIT ดักโซนเด้งกลับ
          const m5Closes = candles.map((c) => Number(c.close || 0));
          const ema9Arr = m5Closes.length >= 9 ? calcEMA(m5Closes, 9) : [];
          const ema9Now = ema9Arr.length > 0 ? Number(ema9Arr[ema9Arr.length - 1] || 0) : 0;
          const shortVision = analyzeShortTermCandleVision({
            candles,
            m1Candles: m1CandlesForConfluence,
            signal: effectiveSignal,
            price: analysis.price,
            atr14: analysis.atr14 || 0,
            ema9: ema9Now,
            ema20: analysis.ema20 || 0,
            rsi14: analysis.rsi14 ?? 50,
            decimals: spec.decimals
          });
          if (shortVision.shouldDeferMarket && !recoveryFlipSignal && !(isHighConfidence && !shortVision.stretched)) {
            const minDistV = Math.max(Number(analysis.brokerCap?.minStopDist || 0), Math.pow(10, -spec.decimals) * 10);
            const slDistV = Math.max(Math.abs(pendSetup.entryPrice - pendSetup.stopLoss), minDistV);
            const tpDistV = Math.max(Math.abs(pendSetup.takeProfit - pendSetup.entryPrice), slDistV * 2.5);
            const limEntry = shortVision.pullbackEntryPrice;
            const limType = effectiveSignal === 'BUY' ? 'BUY_LIMIT' : 'SELL_LIMIT';
            if (pendSetup.executionType === 'MARKET' || pendSetup.orderType !== limType) {
              pendSetup = {
                executionType: 'PENDING',
                orderType: limType,
                entryPrice: limEntry,
                stopLoss: Number((effectiveSignal === 'BUY' ? (limEntry - slDistV) : (limEntry + slDistV)).toFixed(spec.decimals)),
                takeProfit: Number((effectiveSignal === 'BUY' ? (limEntry + tpDistV) : (limEntry - tpDistV)).toFixed(spec.decimals))
              };
              this.pushActivity('VISION_PULLBACK_LIMIT', marketId, shortVision.reason);
            }
          } else if (instantMarket && pendSetup.executionType !== 'MARKET') {
            const slDistMkt = Math.max(Math.abs(pendSetup.entryPrice - pendSetup.stopLoss), Number(analysis.brokerCap?.minStopDist || 0), Math.pow(10, -spec.decimals) * 10);
            const tpDistMkt = Math.max(Math.abs(pendSetup.takeProfit - pendSetup.entryPrice), slDistMkt * 1.85);
            const mktPx = Number(analysis.price.toFixed(spec.decimals));
            pendSetup = {
              executionType: 'MARKET',
              orderType: effectiveSignal,
              entryPrice: mktPx,
              stopLoss: Number((effectiveSignal === 'BUY' ? (mktPx - slDistMkt) : (mktPx + slDistMkt)).toFixed(spec.decimals)),
              takeProfit: Number((effectiveSignal === 'BUY' ? (mktPx + tpDistMkt) : (mktPx - tpDistMkt)).toFixed(spec.decimals))
            };
          }
          const isCent = (this.ledger.mt5Status?.currency || this.ledger.accountCurrency) === 'USC';
          const activeBalance = this.ledger.executionMode === 'MT5_LOCAL' && Number(this.ledger.mt5Status?.balance) > 0
            ? Number(this.ledger.mt5Status.balance)
            : Number(this.ledger.balanceUsd || 500);
          const minLot = Math.max(0.01, Number(this.ledger.minLot || 0.01));
          const maxLot = Math.max(minLot, Number(this.ledger.maxLot || 1.0));
          // ไม่จำกัดจำนวนไม้ ออกได้ทั้ง BUY/SELL ตามความมั่นใจ (9 ธ.ค. 2026 ผู้ใช้สั่ง)
          const capCheck = evaluatePortfolioCap({
            openPositions: this.ledger.openPositions,
            marketId,
            balance: activeBalance,
            isCent,
            winProbability: analysis.winProbability,
            currentPrice: analysis.price,
            unlimitedByConfidence: true
          });
          if (!capCheck.allowed) {
            this.pushActivity(capCheck.code, marketId, capCheck.reason);
            continue;
          }
          // Brain-Gated Lot Cap & Weak-Bucket Skip (7-8 ธ.ค. 2026 ผู้ใช้สั่ง)
          const brainKey = `${marketId}__${analysis.activePlan}__${analysis.sessionWindow || ''}`;
          const brainBucket = this.aiMemory?.buckets?.[brainKey] || null;
          const brainHardBlocked = brainBucket && Number(brainBucket.trades || 0) >= 6 && (
            Number(brainBucket.winRate ?? 50) < 35
            || (brainBucket.quarantinedUntil && Date.now() < Number(brainBucket.quarantinedUntil))
          );
          // ขาดทุนเรื้อรังพักเสมอ High Confidence ข้ามไม่ได้ (17 ธ.ค. 2026 ผู้ใช้สั่ง)
          if (isChronicLosingBucket(brainBucket) || (brainHardBlocked && !isHighConfidence)) {
            this.pushActivity('BRAIN_WEAK_BUCKET_SKIP', marketId, `งดเทรดแผน ${analysis.activePlan} ช่วง ${analysis.sessionWindow || ''} (Win Rate ${brainBucket.winRate}% / Quarantine)`);
            continue;
          }
          const brainWeak = brainBucket && Number(brainBucket.trades || 0) >= 8 && (
            Number(brainBucket.winRate ?? 50) < 45
            || Boolean(brainBucket.probation)
          );
          const brainMaxLot = brainWeak
            ? Math.max(minLot, Number((minLot + (maxLot - minLot) * 0.30).toFixed(2)))
            : maxLot;
          const gatedMaxLot = Math.max(minLot, Number((brainMaxLot * Number(pairGate.lotScale || 1)).toFixed(2)));
          const stopDist = Math.abs(pendSetup.entryPrice - pendSetup.stopLoss);
          const dyn = computeDynamicLotSize({
            balance: activeBalance,
            isCent,
            winProbability: analysis.winProbability,
            stopDist,
            baseLot: lotSize,
            minLot,
            maxLot: gatedMaxLot,
            marketId,
            maxRiskPct: true
          });
          // ใช้ตารางกลาง getValuePerLotPerPoint (v2.158.0): ตารางเดิมลืม AUDUSD → นับเป็น 100 แทน 100,000
          // ทำให้ประเมินความเสี่ยง AUDUSD ต่ำไป 1000 เท่า และออก Lot ใหญ่ถึง 1.0 (เฉลี่ย 0.49 ใน D1) [RULE-17]
          const valuePerLotPerPoint = getValuePerLotPerPoint(marketId);
          const estRiskAmt = Number((stopDist * dyn.lot * valuePerLotPerPoint).toFixed(2));
          if (pendSetup.executionType === 'MARKET' && analysis.isVolatilitySpike) {
            this.pushActivity('VOLATILITY_SPIKE_SKIP', marketId, `งดยิง MARKET ชั่วคราว: แท่ง M1 สวิงแรง (${analysis.latestBarRange}) เกินขอบเขต SL สั้น`);
            continue;
          }
          const rawOrderLot = Math.max(minLot, Math.min(maxLot, Number(dyn.lot.toFixed(2))));
          const riskCheck = evaluatePortfolioRisk({
            openPositions: this.ledger.openPositions,
            balance: activeBalance,
            marketId,
            signal: effectiveSignal,
            nextRiskAmount: estRiskAmt,
            winProbability: analysis.winProbability,
            aiAnalysis: analysis.aiAnalysis,
            entryPrice: pendSetup.entryPrice,
            atr14: analysis.atr14 || 0,
            useMaxLotCap: true,
            minLot,
            maxLot,
            nextLot: rawOrderLot
          });
          if (!riskCheck.allowed) {
            this.pushActivity('RISK_SKIP', marketId, `งดเปิดไม้เพิ่ม: ${riskCheck.reason}`);
            continue;
          }
          // จำกัด Lot ตาม Equity/Balance จริงของ MT5 (ไม่เกิน 3% ต่อไม้ ป้องกันไม้เดียวลากขาดทุนหนัก) (7 ธ.ค. 2026 ผู้ใช้สั่ง)
          const safeEquityMaxLot = (!isCent && this.ledger.executionMode === 'MT5_LOCAL' && activeBalance > 0)
            ? Math.max(0.01, Number(((activeBalance * 0.03) / Math.max(0.01, stopDist * valuePerLotPerPoint)).toFixed(2)))
            : maxLot;
          const effMinLot = Math.min(minLot, safeEquityMaxLot);
          const effMaxLot = Math.min(maxLot, safeEquityMaxLot, brainMaxLot);
          const preBudgetLot = Math.max(effMinLot, Math.min(effMaxLot, Number((Number(riskCheck.cappedLot || rawOrderLot) * riskCheck.lotScale).toFixed(2))));
          // ด่านสุดท้าย v2.158.0: ตัด Lot ให้เสี่ยงไม่เกินเพดานรายคู่ และข้ามไม้หาก minLot ยังเสี่ยงเกิน 2% ของทุน [RULE-17]
          const budget = capLotByRiskBudget({ marketId, balance: activeBalance, stopDist, lot: preBudgetLot, minLot, isCent });
          if (!budget.allowed) {
            this.pushActivity('RISK_BUDGET_SKIP', marketId, budget.reason);
            continue;
          }
          const orderLot = budget.lot;
          const orderTarget = Math.max(isCent ? 15 : 1.5, isCent ? Math.round((orderLot / 0.1) * 100) : Number(((orderLot / 0.1) * 1.0).toFixed(2)));
          const units = computePositionUnits(marketId, orderLot, isCent);
          const riskUsd = Number((stopDist * orderLot * valuePerLotPerPoint).toFixed(2));
          if (units > 0) {
            let mt5Ticket = null;
            let entryPrice = pendSetup.entryPrice;
            let pendingSl = pendSetup.stopLoss;
            let pendingTp = pendSetup.takeProfit;
            let brokerSymbol = marketId;
            let canRecord = true;

            if (pendSetup.executionType === 'MARKET') {
              if (this.ledger.executionMode === 'MT5_LOCAL') {
                const auth = await this.getMt5Auth().catch(() => ({}));
                const mt5Res = await this.sendBotOrder({
                  symbol: marketId,
                  side: effectiveSignal,
                  lot: orderLot,
                  sl: pendingSl,
                  tp: pendingTp,
                  ...auth
                });
                if (mt5Res.ok) {
                  mt5Ticket = mt5Res.ticket;
                  entryPrice = mt5Res.price || entryPrice;
                  pendingSl = mt5Res.sl || pendingSl;
                  pendingTp = mt5Res.tp || pendingTp;
                  brokerSymbol = mt5Res.symbol || marketId;
                  this.pushActivity('OPEN_MT5', marketId, `เปิด ${effectiveSignal} ทันที [Hybrid Market] #${mt5Ticket} @ ${entryPrice} (${orderLot} lot)`);
                } else {
                  canRecord = false;
                  this.ledger.mt5Status = { ...mt5Res, checkedAt: new Date().toISOString() };
                  this.pushActivity('MT5_ERROR', marketId, `MT5 ปฏิเสธ ${effectiveSignal} (${orderLot} lot): ${mt5Res.error || mt5Res.code || 'Unknown error'}`);
                  this.logError('trading:mt5Order', new Error(mt5Res.error || 'MT5 market order failed'), { marketId });
                  if (isBrokerOrderLimitError(mt5Res.error || mt5Res.code || '') && (this.ledger.openPositions || []).length > 0) {
                    await this.executeBrokerLimitLeastDamageReset(auth, marketId, mt5Res.error || mt5Res.code || '');
                  }
                }
              } else {
                this.pushActivity('OPEN_PAPER', marketId, `เปิด ${effectiveSignal} ทันที [PAPER Market] ${orderLot} lot @ ${entryPrice}`);
              }
              if (canRecord) {
                this.lastMarketMinuteKeys[marketId] = marketMinKey;
                this.lastEntryAtByMarket[marketId] = Date.now();
                const openedMarketPos = {
                  id: `pos_${marketId}_${Date.now()}`,
                  marketId,
                  brokerSymbol,
                  mt5Ticket,
                  executionMode: this.ledger.executionMode,
                  timeframe: M5_ONLY_TIMEFRAME,
                  planUsed: analysis.activePlan,
                  side: effectiveSignal,
                  lot: orderLot,
                  minProfitTarget: orderTarget,
                  entryPrice,
                  initialStopLoss: pendingSl,
                  stopLoss: pendingSl,
                  takeProfit: pendingTp,
                  units,
                  riskUsd,
                  score: analysis.compositeScore,
                  trendScore: analysis.trendScore,
                  momentumScore: analysis.momentumScore,
                  newsScore: analysis.newsScore,
                  probability: analysis.winProbability,
                  zoneStatus: analysis.zoneStatus,
                  rsi14: analysis.rsi14,
                  macdHist: analysis.macdHist,
                  ema20: analysis.ema20,
                  ema50: analysis.ema50,
                  strategyPrinciple: `${analysis.activePlan}${analysis.zoneStatus ? ` (${analysis.zoneStatus})` : ''}${analysis.reasons?.[0] ? ` • ${analysis.reasons[0]}` : ''}`,
                  reasons: analysis.reasons,
                  trailingActivated: false,
                  breakEvenActivated: false,
                  openedAt: new Date().toISOString()
                };
                this.ledger.openPositions.push(openedMarketPos);
                const entrySlip = detectSlippageAnomaly({ kind: 'ENTRY', pos: openedMarketPos });
                if (entrySlip) {
                  this.recordSlippageCase(entrySlip);
                  this.pushActivity('SLIPPAGE_ENTRY_TP', marketId, `Slippage เปิดออเดอร์พ้น TP: ${openedMarketPos.side} #${openedMarketPos.mt5Ticket || 'PAPER'} เปิด=${openedMarketPos.entryPrice} TP=${openedMarketPos.takeProfit}`);
                }
              }
            } else {
              if (this.ledger.executionMode === 'MT5_LOCAL') {
                const auth = await this.getMt5Auth().catch(() => ({}));
                const mt5Res = await sendMt5PendingOrder({
                  symbol: marketId,
                  orderType: pendSetup.orderType,
                  lot: orderLot,
                  price: entryPrice,
                  sl: pendingSl,
                  tp: pendingTp,
                  ...auth
                });
                if (mt5Res.ok) {
                  mt5Ticket = mt5Res.ticket;
                  entryPrice = mt5Res.price || entryPrice;
                  pendingSl = mt5Res.sl || pendingSl;
                  pendingTp = mt5Res.tp || pendingTp;
                  brokerSymbol = mt5Res.symbol || marketId;
                  this.pushActivity(
                    'PENDING_MT5',
                    marketId,
                    `วาง Pending ${pendSetup.orderType} เข้า Exness MT5 สำเร็จ #${mt5Ticket} @ ${entryPrice} (${orderLot} lot)`
                  );
                } else {
                  canRecord = false;
                  this.ledger.mt5Status = { ...mt5Res, checkedAt: new Date().toISOString() };
                  this.pushActivity(
                    'MT5_ERROR',
                    marketId,
                    `MT5 ปฏิเสธ Pending ${pendSetup.orderType} (${orderLot} lot): ${mt5Res.error || mt5Res.code || 'Unknown error'}`
                  );
                  this.logError('trading:mt5Order', new Error(mt5Res.error || 'MT5 pending order failed'), { marketId });
                  if (isBrokerOrderLimitError(mt5Res.error || mt5Res.code || '') && (this.ledger.openPositions || []).length > 0) {
                    await this.executeBrokerLimitLeastDamageReset(auth, marketId, mt5Res.error || mt5Res.code || '');
                  }
                }
              } else {
                this.pushActivity(
                  'PENDING_PAPER',
                  marketId,
                  `วาง Pending จำลอง [PAPER] ${pendSetup.orderType} ${orderLot} lot @ ${entryPrice} (SL ${pendingSl} / TP ${pendingTp})`
                );
              }

              if (canRecord) {
                if (fractalKey) {
                  if (!this.ledger.lastFractalSignalKeys || typeof this.ledger.lastFractalSignalKeys !== 'object') {
                    this.ledger.lastFractalSignalKeys = {};
                  }
                  this.ledger.lastFractalSignalKeys[marketId] = fractalKey;
                }
                if (!Array.isArray(this.ledger.pendingOrders)) this.ledger.pendingOrders = [];
                this.lastMarketMinuteKeys[marketId] = marketMinKey;
                this.ledger.pendingOrders.push({
                  id: `pend_${marketId}_${Date.now()}`,
                  marketId,
                  brokerSymbol,
                  mt5Ticket,
                  executionMode: this.ledger.executionMode,
                  timeframe: M5_ONLY_TIMEFRAME,
                  planUsed: analysis.activePlan,
                  orderType: pendSetup.orderType,
                  side: effectiveSignal,
                  lot: orderLot,
                  minProfitTarget: orderTarget,
                  pendingPrice: entryPrice,
                  entryPrice,
                  initialStopLoss: pendingSl,
                  stopLoss: pendingSl,
                  takeProfit: pendingTp,
                  fractalKey,
                  units,
                  riskUsd,
                  score: analysis.compositeScore,
                  trendScore: analysis.trendScore,
                  momentumScore: analysis.momentumScore,
                  newsScore: analysis.newsScore,
                  probability: analysis.winProbability,
                  zoneStatus: analysis.zoneStatus,
                  rsi14: analysis.rsi14,
                  macdHist: analysis.macdHist,
                  ema20: analysis.ema20,
                  ema50: analysis.ema50,
                  strategyPrinciple: `${analysis.activePlan}${analysis.zoneStatus ? ` (${analysis.zoneStatus})` : ''}${analysis.reasons?.[0] ? ` • ${analysis.reasons[0]}` : ''}`,
                  reasons: analysis.reasons,
                  createdAt: new Date().toISOString()
                });
              }
            }

            // วาง Companion LIMIT (ดักย่อ/ดักเด้ง) ควบคู่กับไม้หลักเมื่อยังมีโควตา Lot เหลืออยู่ (3 ธ.ค. 2026 ผู้ใช้สั่ง)
            const compSetup = dualSetup?.companionLimit;
            const lotAfterPrimary = Number((remainingLotForMarket - (canRecord ? orderLot : 0)).toFixed(2));
            // Companion ต้องผ่านงบความเสี่ยงของตัวเองด้วย (ระยะ SL ไม่เท่าไม้หลัก) และรวมกับไม้หลักแล้วไม่เกิน 2% ของทุน (v2.158.0) [RULE-17]
            const compStopDist = compSetup ? Math.abs(Number(compSetup.entryPrice) - Number(compSetup.stopLoss)) : 0;
            const primaryRiskPct = canRecord ? Number(budget.riskPct || 0) : 0;
            const compBudget = compSetup
              ? capLotByRiskBudget({
                  marketId,
                  balance: activeBalance,
                  stopDist: compStopDist,
                  lot: Math.min(lotAfterPrimary, orderLot),
                  minLot,
                  isCent,
                  maxRiskPct: Math.max(0.01, Math.min(PER_TRADE_MAX_RISK_PCT[marketId] || 1.5, 2.0 - primaryRiskPct)),
                  hardSkipPct: Math.max(0, 2.0 - primaryRiskPct)
                })
              : { allowed: false };
            if (compSetup && !compBudget.allowed && compBudget.reason) {
              this.pushActivity('COMPANION_RISK_SKIP', marketId, `งดวาง Companion: ${compBudget.reason}`);
            }
            if (compSetup && compBudget.allowed && lotAfterPrimary >= minLot && marketPendingCount < 4) {
              const compLot = Math.max(minLot, Math.min(lotAfterPrimary, orderLot, compBudget.lot));
              const compUnits = computePositionUnits(marketId, compLot, isCent);
              const compTarget = Math.max(isCent ? 15 : 1.5, isCent ? Math.round((compLot / 0.1) * 100) : Number(((compLot / 0.1) * 1.0).toFixed(2)));
              let compTicket = null;
              let compEntry = compSetup.entryPrice;
              let compSl = compSetup.stopLoss;
              let compTp = compSetup.takeProfit;
              let compBrokerSym = marketId;
              let compRecorded = true;
              if (this.ledger.executionMode === 'MT5_LOCAL') {
                const auth = await this.getMt5Auth().catch(() => ({}));
                const mt5Comp = await sendMt5PendingOrder({
                  symbol: marketId,
                  orderType: compSetup.orderType,
                  lot: compLot,
                  price: compEntry,
                  sl: compSl,
                  tp: compTp,
                  ...auth
                });
                if (mt5Comp.ok) {
                  compTicket = mt5Comp.ticket;
                  compEntry = mt5Comp.price || compEntry;
                  compSl = mt5Comp.sl || compSl;
                  compTp = mt5Comp.tp || compTp;
                  compBrokerSym = mt5Comp.symbol || marketId;
                  this.pushActivity('PENDING_MT5', marketId, `วาง Companion ${compSetup.orderType} ควบคู่ #${compTicket} @ ${compEntry} (${compLot} lot)`);
                } else {
                  compRecorded = false;
                }
              } else {
                this.pushActivity('PENDING_PAPER', marketId, `วาง Companion [PAPER] ${compSetup.orderType} ${compLot} lot @ ${compEntry}`);
              }
              if (compRecorded && compUnits > 0) {
                this.lastMarketMinuteKeys[marketId] = marketMinKey;
                if (!Array.isArray(this.ledger.pendingOrders)) this.ledger.pendingOrders = [];
                this.ledger.pendingOrders.push({
                  id: `pend_comp_${marketId}_${Date.now()}`,
                  marketId,
                  brokerSymbol: compBrokerSym,
                  mt5Ticket: compTicket,
                  executionMode: this.ledger.executionMode,
                  timeframe: M5_ONLY_TIMEFRAME,
                  planUsed: analysis.activePlan,
                  orderType: compSetup.orderType,
                  side: effectiveSignal,
                  lot: compLot,
                  minProfitTarget: compTarget,
                  pendingPrice: compEntry,
                  entryPrice: compEntry,
                  initialStopLoss: compSl,
                  stopLoss: compSl,
                  takeProfit: compTp,
                  fractalKey,
                  units: compUnits,
                  riskUsd: Number((Math.abs(compEntry - compSl) * compLot * valuePerLotPerPoint).toFixed(2)),
                  score: analysis.compositeScore,
                  trendScore: analysis.trendScore,
                  momentumScore: analysis.momentumScore,
                  newsScore: analysis.newsScore,
                  probability: analysis.winProbability,
                  zoneStatus: analysis.zoneStatus,
                  rsi14: analysis.rsi14,
                  macdHist: analysis.macdHist,
                  ema20: analysis.ema20,
                  ema50: analysis.ema50,
                  strategyPrinciple: `${analysis.activePlan}${analysis.zoneStatus ? ` (${analysis.zoneStatus})` : ''}${analysis.reasons?.[0] ? ` • ${analysis.reasons[0]}` : ''}`,
                  reasons: analysis.reasons,
                  createdAt: new Date().toISOString()
                });
              }
            }
          }
        }
      }

      // TP Cascade Close All (9 ธ.ค. 2026 ผู้ใช้สั่ง): หากมีไม้ที่ได้กำไรโดนปิดเพราะถึง TP แม้เพียง 1 ไม้ และผลรวมกำไรสุทธิทั้งพอร์ตเป็น + (> 0) ให้ปิด Order ที่เหลือทั้งหมดทันที
      // โหมด M1_ENGULF_BOUNCE / AI Vision ล้วน / M5 Last-2m ปิด TP Cascade / Basket / Peak Trailing Close ทั้งหมด
      // ป้องกัน XAUUSD พารวบปิด AUDUSD และ USDJPY ทิ้งตั้งแต่ยังติดลบ Spread (14 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17]
      if (!m1EngulfOnly && !mtfOnly && !aiVisionOnly && !m5Last2mOnly && this._tpCascadeTriggerMsg && (this.ledger.openPositions || []).length > 0) {
        const remainingUnrealized = (this.ledger.openPositions || []).reduce((sum, p) => {
          const hasMt5 = p.executionMode === 'MT5_LOCAL' && p.mt5Profit !== undefined && p.mt5Profit !== null && Number.isFinite(Number(p.mt5Profit));
          if (hasMt5) return sum + Number(p.mt5Profit);
          const curP = Number(this.ledger.latestAnalyses?.[p.marketId]?.price || p.entryPrice || 0);
          const diff = p.side === 'BUY' ? (curP - Number(p.entryPrice || 0)) : (Number(p.entryPrice || 0) - curP);
          return sum + diff * Number(p.units || 0);
        }, 0);
        const combinedTpPortfolioPnl = Number((Number(this._tpCascadeRealizedPnlUsd || 0) + remainingUnrealized).toFixed(2));
        if (combinedTpPortfolioPnl > 0) {
          this.pushActivity('TP_CASCADE_CLOSE_ALL', 'SYSTEM', `${this._tpCascadeTriggerMsg} และกำไรรวมทั้งพอร์ตเป็น +${combinedTpPortfolioPnl} → สั่งปิด Order ที่เหลือทั้งหมดทันที`);
          await this.closeAllPositionsAndPending({ reason: 'TP_CASCADE_CLOSE_ALL' });
          this.portfolioPeakPnlUsd = 0;
        } else {
          this.pushActivity('TP_CASCADE_DEFERRED', 'SYSTEM', `${this._tpCascadeTriggerMsg} แต่ผลรวมทั้งพอร์ตยังไม่เป็น + (${combinedTpPortfolioPnl}) → ยังไม่ปิดรวบไม้ที่เหลือ`);
        }
      }
      this._tpCascadeTriggerMsg = '';
      this._tpCascadeRealizedPnlUsd = 0;

      // ยกเลิกการออกไม้สวนทางอัตโนมัติ (executeFivePctLossReverse) ตามคำสั่งผู้ใช้ (9 ธ.ค. 2026) — ใช้ SL ขยายตามสถิติแทน

      // ระบบรวบไม้แบบ Hybrid (Arm ที่ +1% แล้วปิดเมื่อกำไรลดลงเกิน 50% ของ Peak + Per-Pair Net-Profit / Cut-Loss) (9 ธ.ค. 2026 ผู้ใช้สั่ง)
      const activeBalanceForBasket = this.ledger.executionMode === 'MT5_LOCAL' && Number(this.ledger.mt5Status?.balance) > 0
        ? Number(this.ledger.mt5Status.balance)
        : Number(this.ledger.balanceUsd || 500);
      if (!this.basketPeakPnlByMarket) this.basketPeakPnlByMarket = {};
      const basketEval = evaluateBasketRiskAndClose({
        openPositions: (m1EngulfOnly || mtfOnly || aiVisionOnly || m5Last2mOnly) ? [] : (this.ledger.openPositions || []),
        latestAnalyses: this.ledger.latestAnalyses || {},
        balance: activeBalanceForBasket,
        basketPeakPnlByMarket: this.basketPeakPnlByMarket,
        gracePeriodMs: 0,
        pairProfitArmPct: 2.5,
        pairProfitTargetPct: 4.0,
        pairCutLossPct: -8.0,
        portfolioCutLossPct: -12.0,
        portfolioProfitTargetPct: 0,
        portfolioPeakPnlUsd: Number(this.portfolioPeakPnlUsd || 0),
        portfolioProfitArmPct: 1.0,
        portfolioGivebackRatio: 0.50
      });
      this.basketPeakPnlByMarket = basketEval.nextBasketPeakByMarket;
      const prevPortfolioPeak = Number(this.portfolioPeakPnlUsd || 0);
      const nextPortfolioPeak = Number(basketEval.nextPortfolioPeakPnlUsd || 0);
      this.portfolioPeakPnlUsd = nextPortfolioPeak;
      if (nextPortfolioPeak > prevPortfolioPeak && nextPortfolioPeak > 0) {
        this.pushActivity(
          'PORTFOLIO_PEAK_ARMED',
          'SYSTEM',
          `กำไรรวมทำ Peak ใหม่ ${nextPortfolioPeak} → ตั้งจุดปิดกันทุน 50% ที่ ${(nextPortfolioPeak * 0.5).toFixed(2)}`
        );
      }
      if (basketEval.closeItems.length > 0) {
        const closeById = new Map(basketEval.closeItems.map((c) => [c.id, c]));
        const keptPositions = [];
        const basketClosedRecords = [];
        for (const pos of (this.ledger.openPositions || [])) {
          const closeInfo = closeById.get(pos.id);
          if (!closeInfo) {
            keptPositions.push(pos);
            continue;
          }
          if (pos.executionMode === 'MT5_LOCAL' && pos.mt5Ticket) {
            await closeMt5Position(pos.mt5Ticket, mt5Auth || {}).catch(() => {});
          }
          const exactPnl = (pos.executionMode === 'MT5_LOCAL' && Number.isFinite(Number(pos.mt5Profit))) ? Number(pos.mt5Profit) : null;
          const bRec = this.closePositionRecord(pos, closeInfo.exitPrice, closeInfo.reason, { exactPnlUsd: exactPnl });
          if (bRec) basketClosedRecords.push(bRec);
        }
        this.ledger.openPositions = keptPositions;
        // ยกเลิก reenterLosingAfterBasketClose หลังปิดรวบ ตามคำสั่งผู้ใช้ (9 ธ.ค. 2026) — ให้ AI วิเคราะห์รอจังหวะใหม่ปกติ

        const cutLossMarkets = new Set();
        for (const act of basketEval.actions) {
          if (act.reason === 'BASKET_PAIR_CUTLOSS' || act.reason === 'PORTFOLIO_DD_CUTLOSS') {
            cutLossMarkets.add(act.marketId);
          }
          if (act.reason === 'HEDGE_RECOVERY_PROFIT_CLOSE' || act.reason === 'BASKET_NET_PROFIT') {
            // ปิดรวบกำไร Hedge / Basket แล้ว รีเซ็ต Cooldown ทันทีเพื่อออกออเดอร์ใหม่รอบถัดไปได้เลย (9 ธ.ค. 2026 ผู้ใช้สั่ง)
            if (this.lastEntryAtByMarket) this.lastEntryAtByMarket[act.marketId] = 0;
          }
          const msg = act.reason === 'HEDGE_RECOVERY_PROFIT_CLOSE'
            ? `Hedge 2 ทางแก้ไม้สำเร็จ! ปิดรวบกำไรสุทธิ ${act.count} ไม้ (+${act.netPnlUsd} / +${act.netPnlPct}%) → พร้อมออกไม้ใหม่ทันที`
            : act.reason === 'BASKET_NET_PROFIT'
            ? `รวบปิดทำกำไรสุทธิทั้งชุด ${act.count} ไม้ (${act.netPnlUsd >= 0 ? '+' : ''}${act.netPnlUsd} / ${act.netPnlPct >= 0 ? '+' : ''}${act.netPnlPct}%)`
            : act.reason === 'BASKET_PAIR_CUTLOSS'
              ? `รวบตัดขาดทุนรายคู่ ${act.count} ไม้ (${act.netPnlUsd} / ${act.netPnlPct}%)`
              : `เกราะป้องกันพอร์ต: รวบปิดชุดขาดทุน ${act.count} ไม้ (${act.netPnlUsd} / Portfolio ${basketEval.portfolioNetPnlPct}%)`;
          this.pushActivity(act.reason, act.marketId, msg);
        }

        if (cutLossMarkets.size > 0 && Array.isArray(this.ledger.pendingOrders)) {
          const remainingPend = [];
          for (const cp of this.ledger.pendingOrders) {
            if (cutLossMarkets.has(cp.marketId)) {
              if (cp.executionMode === 'MT5_LOCAL' && cp.mt5Ticket) {
                await cancelMt5PendingOrder(cp.mt5Ticket, mt5Auth || {}).catch(() => {});
              }
              this.pushActivity('PENDING_BASKET_CANCEL', cp.marketId, `รวบตัดขาดทุนแล้ว → ลบ Pending ${cp.orderType} ที่ค้างออก`);
              continue;
            }
            remainingPend.push(cp);
          }
          this.ledger.pendingOrders = remainingPend;
        }
      }

      this.ledger.lastScanAt = new Date().toISOString();
      const nowMs = Date.now();
      const scanSummary = Object.values(this.ledger.latestAnalyses || {})
        .map((a) => `${a.marketId}: ${a.signal} (${a.zoneStatus || 'MID_RANGE'} @ ${a.price})`)
        .join(' | ');
      if (scanSummary && (nowMs - (this.lastScanLogAt || 0)) >= 15_000) {
        this.lastScanLogAt = nowMs;
        this.pushActivity('SCAN', 'MARKET', `สแกน (${this.ledger.executionMode}): ${scanSummary}`);
      }
      const hasOrderChange =
        (this.ledger.openPositions || []).length !== prevOpenCount ||
        (this.ledger.pendingOrders || []).length !== prevPendingCount ||
        (this.ledger.closedTrades || []).length !== prevClosedCount;
      if (hasOrderChange || (nowMs - (this.lastLedgerSaveAt || 0)) >= 15_000) {
        this.lastLedgerSaveAt = nowMs;
        await this.saveLedger();
      }
      this.onStateUpdate(this.getState());
    } catch (err) {
      this.logError('trading:scanLoop', err);
    } finally {
      this.scanning = false;
      this.onStateUpdate(this.getState());
    }
    return this.getState();
  }

  /**
   * ทดสอบย้อนหลังหลายช่วงเวลา (7 / 30 / 60 / 90 / 180 / 365 วัน) ด้วย Dynamic Unfixed Scalping (ให้ AI คำนวณเลือกแผน) (2 ธ.ค. ผู้ใช้สั่ง)
   */
  async runSevenDayBacktest({ days = 7, marketId = 'ALL', fractalPeriod = null, minLot = null, maxLot = null, backtestLot = null, backtestBalance = null, backtestLeverage = null, stopOutLevelPct = 20, candlesByMarket = null, aiPreferredPlans = null, onProgress = null } = {}) {
    const cleanDays = Math.max(7, Math.min(365, Math.round(Number(days || 7))));
    const cleanPeriod = Math.max(1, Math.min(5, Math.round(Number(fractalPeriod ?? this.ledger.fractalPeriod ?? 2))));
    const cleanMinLot = Math.max(0.01, Math.min(100, Number(minLot ?? this.ledger.minLot ?? 0.01)));
    const cleanMaxLot = Math.max(cleanMinLot, Math.min(100, Number(maxLot ?? this.ledger.maxLot ?? 1.0)));
    // กำหนด Lot เฉพาะการทดสอบ Backtest โดยไม่กระทบ minLot/maxLot ของการเทรดจริง (15 ธ.ค. 2026 ผู้ใช้สั่ง)
    const rawBtLot = (backtestLot !== null && backtestLot !== undefined && Number(backtestLot) > 0)
      ? Number(backtestLot)
      : Number(this.ledger.backtestLot || cleanMinLot);
    const cleanBacktestLot = Number(Math.max(0.01, Math.min(100, rawBtLot)).toFixed(2));
    this.ledger.backtestLot = cleanBacktestLot;
    // กำหนดเงินทุนตั้งต้นและ Leverage เฉพาะการทดสอบ Backtest เพื่อจำลองสภาพแวดล้อมจริง (15 ธ.ค. 2026 ผู้ใช้สั่ง [RULE-19])
    const isCent = (this.ledger.mt5Status?.currency || this.ledger.accountCurrency) === 'USC';
    const defaultStartBal = this.ledger.executionMode === 'MT5_LOCAL' && Number(this.ledger.mt5Status?.balance) > 0
      ? Number(this.ledger.mt5Status.balance)
      : Number(this.ledger.balanceUsd || 500);
    const rawBtBal = (backtestBalance !== null && backtestBalance !== undefined && Number(backtestBalance) > 0)
      ? Number(backtestBalance)
      : Number(this.ledger.backtestBalance || defaultStartBal);
    const startBal = Number(Math.max(10, Math.min(10_000_000, rawBtBal)).toFixed(2));
    this.ledger.backtestBalance = startBal;
    const rawBtLev = (backtestLeverage !== null && backtestLeverage !== undefined && Number(backtestLeverage) > 0)
      ? Number(backtestLeverage)
      : Number(this.ledger.backtestLeverage || this.ledger.mt5Status?.leverage || 500);
    const cleanLeverage = Math.max(1, Math.min(5000, Math.round(rawBtLev)));
    this.ledger.backtestLeverage = cleanLeverage;
    const cleanStopOutPct = Math.max(0, Math.min(80, Number(stopOutLevelPct ?? 20)));
    // ทดสอบเฉพาะคู่เงินที่เปิดเทรดจริงอยู่ (ledger.enabledMarkets) ให้ผลตรงกับพอร์ตจริง (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
    const targetMarkets = marketId && marketId !== 'ALL' && TRADING_MARKETS[marketId]
      ? [marketId]
      : this.tradableMarkets();
    if (targetMarkets.length === 0) {
      return { ok: false, error: 'ยังไม่ได้เปิดคู่เงินสำหรับเทรด กรุณาเปิดอย่างน้อย 1 คู่ก่อนทดสอบย้อนหลัง / No trading pair is enabled.' };
    }
    const reportProgress = (p) => {
      if (typeof onProgress !== 'function') return;
      try { onProgress(p); } catch { /* หน้าจอปิดไปแล้ว ไม่ให้กระทบการคำนวณ */ }
    };
    let approximate = false;
    let doneBars = 0;
    let gateCounts = { slCooldown: 0, impulse: 0, brainRest: 0, chase: 0, cloud: 0 };
    // บัญชีเดียวใช้ร่วมกันทุกคู่: Free Margin และ Stop-Out ต้องนับไม้ที่เปิดค้างของคู่อื่นด้วย
    const openBook = new Map();
    const readAccount = () => {
      let floating = 0;
      let margin = 0;
      for (const read of openBook.values()) {
        const a = read();
        floating += a.floating;
        margin += a.margin;
      }
      return { floating, margin, equity: simBalance + floating, freeMargin: simBalance + floating - margin };
    };

    const auth = this.ledger.executionMode === 'MT5_LOCAL' ? await this.getMt5Auth().catch(() => ({})) : {};
    let simBalance = startBal;
    let peakBalance = startBal;
    let maxDrawdownPct = 0;
    const closedTrades = [];
    const perMarketStats = {};
    const replayCandlesByMarket = {};
    const tickSourceByMarket = {};
    const equityCurve = [{ idx: 0, balance: Number(startBal.toFixed(2)), at: '' }];
    let earliestBarTime = '';
    let latestBarTime = '';
    let totalBars = 0;
    let totalTicksSimulated = 0;
    let timeframeUsed = M5_ONLY_TIMEFRAME;
    const reqBarsMt5 = Math.min(80000, cleanDays * 1440);

    // ฟังก์ชันรวม Real Broker Ticks เป็นแท่ง M1 พร้อมเก็บ Tick จริง (bid/ask) ภายในแต่ละแท่ง (15 ธ.ค. 2026 ผู้ใช้สั่ง)
    const groupBrokerTicksToM1 = (rawTicks, decimals) => {
      const barMap = new Map();
      for (const tk of rawTicks) {
        const tMs = Number(tk?.t || 0);
        const bid = Number(tk?.bid || 0);
        const ask = Number(tk?.ask || bid);
        if (!Number.isFinite(tMs) || tMs <= 0 || !Number.isFinite(bid) || bid <= 0) continue;
        const minuteKey = Math.floor(tMs / 60_000) * 60_000;
        let b = barMap.get(minuteKey);
        if (!b) {
          b = {
            openTime: new Date(minuteKey).toISOString(),
            open: bid,
            high: bid,
            low: bid,
            close: bid,
            ticks: []
          };
          barMap.set(minuteKey, b);
        } else {
          if (bid > b.high) b.high = bid;
          if (bid < b.low) b.low = bid;
          b.close = bid;
        }
        b.ticks.push({ bid: Number(bid.toFixed(decimals)), ask: Number(Math.max(bid, ask).toFixed(decimals)) });
      }
      return Array.from(barMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, b]) => b);
    };

    // ฟังก์ชันสังเคราะห์ Sub-Bar Ticks แบบละเอียด 8 จุด/แท่ง เมื่อไม่มีข้อมูล Tick จริงจาก Broker (15 ธ.ค. 2026 ผู้ใช้สั่ง)
    const synthesizeDetailedTicks = (bar, spread, decimals) => {
      const o = Number(bar.open);
      const h = Number(bar.high);
      const l = Number(bar.low);
      const c = Number(bar.close);
      const isBull = c >= o;
      const mid1 = isBull ? (o + l) / 2 : (o + h) / 2;
      const mid2 = (l + h) / 2;
      const mid3 = isBull ? (h + c) / 2 : (l + c) / 2;
      const pathPts = isBull
        ? [o, mid1, l, mid2, (mid2 + h) / 2, h, mid3, c]
        : [o, mid1, h, mid2, (mid2 + l) / 2, l, mid3, c];
      return pathPts.map((p) => {
        const bid = Number(p.toFixed(decimals));
        return { bid, ask: Number((bid + spread).toFixed(decimals)) };
      });
    };

    // แต่ละคู่เป็น generator ที่หยุดรอทุกต้นแท่ง เพื่อให้ตัวจัดคิวด้านล่างเดินทุกคู่บนเส้นเวลาเดียวกัน
    // Auto Brain: เลือกกลยุทธ์ใหม่ทุกแท่ง M5 ตามเวลาของแท่งนั้น ไม่ใช่เวลาตอนกด Backtest (28 ธ.ค. 2026) [RULE-28]
    // ข้อจำกัด: ใช้สมองปัจจุบัน และไม่มีข้อมูลข่าว AI ย้อนหลัง ผลจึงเป็นค่าประมาณ
    const autoBrain = this.ledger.autoBrainEnabled !== false;
    const heldByMarket = {};
    const M5_KEYS = ['fullBar', 'microSr', 'wickSweep', 'breakout', ...Object.keys(GLOBAL_STRATEGY_META)];
    const runMarket = async function* runMarket(mId, pass = 'all', countBars = true) {
      const held = heldByMarket[mId] || (heldByMarket[mId] = { m5: false, m1: false });
      let decidedKey = null;
      let decided = null;
      const decideAt = (rows, idx, ms) => {
        const key = Math.floor(ms / BREAKOUT_CONFIG.barMs);
        if (key !== decidedKey) {
          decidedKey = key;
          decided = this.decideAutoBrain(mId, rows.slice(Math.max(0, idx - 60), idx), ms).strategiesMap;
        }
        return decided;
      };
      const addStats = (stats) => {
        const prev = perMarketStats[mId];
        if (!prev) { perMarketStats[mId] = stats; return; }
        for (const k of ['trades', 'wins', 'losses', 'pnlUsd']) stats[k] = Number((Number(stats[k] || 0) + Number(prev[k] || 0)).toFixed(2));
        perMarketStats[mId] = { ...prev, ...stats };
      };
      reportProgress({ phase: 'LOAD', marketId: mId });
      const spec = TRADING_MARKETS[mId];
      const slSettings = await this.loadOrderManagerSlSettings(mId);
      const defaultSpread = BACKTEST_SPREAD[mId] || Math.max(Math.pow(10, -spec.decimals) * 10, (slSettings.pipSize || 0.01) * 1.2);
      let candles = Array.isArray(candlesByMarket?.[mId]) ? candlesByMarket[mId] : [];
      let tickSourceInfo = { source: 'DETAILED_SUBBAR_TICKS', broker: 'Historical Fallback', tickCount: 0 };
      let brokerCap = {
        digits: spec.decimals,
        point: Math.pow(10, -spec.decimals),
        spread: defaultSpread,
        minStopDist: defaultSpread * 1.5
      };

      // 1) ดึงแท่งเทียน OHLC เต็มแท่งจาก MT5 เป็นหลักเสมอ (แก้ปัญหาแท่งแหว่ง/ไม่มีไส้จาก Downsampled Ticks) พร้อมดึงสเปคจริงของโบรคเกอร์ทุกเจ้าอัตโนมัติ (15 ธ.ค. 2026 ผู้ใช้สั่ง [RULE-19, RULE-28])
      let detectedBrokerName = 'MT5 Broker';
      let detectedBrokerSpec = null;
      if (candles.length < 40 && this.ledger.executionMode === 'MT5_LOCAL') {
        // เลือก Timeframe ให้ครอบคลุมเต็มจำนวนวันจริง: <=7D ใช้ M1, 8-60D ใช้ M5 (30D ~8,640 แท่ง), >60D ใช้ H1
        const mt5Tf = cleanDays <= 7 ? 'M1' : (cleanDays <= 60 ? 'M5' : 'H1');
        const barsPerDay = mt5Tf === 'M1' ? 1440 : (mt5Tf === 'M5' ? 288 : 24);
        const mt5ReqBars = Math.min(12_000, Math.max(200, cleanDays * barsPerDay));
        const mt5Res = await getMt5Candles(mId, mt5Tf, mt5ReqBars, auth || {}).catch(() => null);
        if (mt5Res?.brokerSpec && typeof mt5Res.brokerSpec === 'object') {
          detectedBrokerSpec = mt5Res.brokerSpec;
          detectedBrokerName = String(mt5Res.brokerSpec.broker || detectedBrokerName);
          const bsSpread = Number(mt5Res.brokerSpec.spread || 0);
          const bsPoint = Number(mt5Res.brokerSpec.point || brokerCap.point);
          const bsStopsDist = Number(mt5Res.brokerSpec.stopsLevel || 0) * bsPoint;
          brokerCap = {
            ...brokerCap,
            digits: Number(mt5Res.brokerSpec.digits || spec.decimals),
            point: bsPoint,
            spread: bsSpread > 0 ? Number(bsSpread.toFixed(spec.decimals + 1)) : brokerCap.spread,
            minStopDist: Math.max(bsStopsDist, (bsSpread > 0 ? bsSpread : brokerCap.spread) * 1.5),
            contractSize: Number(mt5Res.brokerSpec.contractSize || 0),
            swapLong: Number(mt5Res.brokerSpec.swapLong || 0),
            swapShort: Number(mt5Res.brokerSpec.swapShort || 0)
          };
          // บันทึก Broker Profile ลง ~/.telmenty/broker-profiles.json สำหรับใช้งานข้ามรอบ/Offline [RULE-19]
          saveBrokerProfileCache(detectedBrokerName, mId, mt5Res.brokerSpec);
        }
        if (mt5Res?.ok && Array.isArray(mt5Res.candles) && mt5Res.candles.length >= 40) {
          const mt5FirstMs = Date.parse(mt5Res.candles[0]?.openTime || '');
          const mt5LastMs = Date.parse(mt5Res.candles[mt5Res.candles.length - 1]?.openTime || '');
          const spanDays = Number.isFinite(mt5FirstMs) && Number.isFinite(mt5LastMs)
            ? (mt5LastMs - mt5FirstMs) / 86_400_000
            : 0;
          if (spanDays >= Math.max(0.8, cleanDays * 0.45)) {
            candles = mt5Res.candles;
            timeframeUsed = `${mt5Tf} (${detectedBrokerName})`;
            tickSourceInfo = { source: 'MT5_OHLC_REAL_SPREAD', broker: `${detectedBrokerName} ${mt5Tf} OHLC`, tickCount: candles.length * 8, brokerSpec: detectedBrokerSpec };
          }
        }
        // หากยังไม่ได้ค่า Spread จริงจาก symbol_info ให้วัดจาก Real Broker Ticks ล่าสุดเสริม (ไม่ทับแท่ง OHLC เต็มแท่ง)
        if (!(detectedBrokerSpec?.spread > 0)) {
          const tickRes = await getMt5Ticks(mId, 1, 2_000, auth || {}).catch(() => null);
          if (tickRes?.ok && Array.isArray(tickRes.ticks) && tickRes.ticks.length >= 20) {
            detectedBrokerName = String(tickRes.broker || detectedBrokerName);
            const sampleSpreads = tickRes.ticks.slice(-200).map((t) => Math.max(0, Number(t.ask) - Number(t.bid))).filter((s) => s > 0);
            if (sampleSpreads.length > 0) {
              const avgSpread = sampleSpreads.reduce((a, b) => a + b, 0) / sampleSpreads.length;
              brokerCap = { ...brokerCap, spread: Number(avgSpread.toFixed(spec.decimals + 1)), minStopDist: Number((avgSpread * 1.5).toFixed(spec.decimals + 1)) };
            }
          }
        }
      }
      if (candles.length < 40) {
        if (cleanDays <= 7) {
          const yRes = await fetchYahooCandles(spec.yahooSymbol, '1m', `${cleanDays}d`, false).catch(() => ({ candles: [] }));
          candles = yRes.candles || [];
          if (candles.length >= 40) timeframeUsed = 'M1';
        } else if (cleanDays <= 60) {
          const yRes = await fetchYahooCandles(spec.yahooSymbol, '5m', `${cleanDays}d`, true).catch(() => ({ candles: [] }));
          candles = yRes.candles || [];
          if (candles.length >= 40) timeframeUsed = 'M5 (Yahoo 8-60D)';
        } else {
          const yRange = cleanDays >= 365 ? '1y' : `${cleanDays}d`;
          const yRes = await fetchYahooCandles(spec.yahooSymbol, '60m', yRange, true).catch(() => ({ candles: [] }));
          candles = yRes.candles || [];
          if (candles.length >= 40) timeframeUsed = 'H1 (Yahoo >60D)';
        }
      }
      const rawValid = candles.filter((c) => Number.isFinite(c?.open) && Number.isFinite(c?.close) && Number.isFinite(c?.high) && Number.isFinite(c?.low) && c.open > 0 && c.close > 0 && c.high >= c.low);
      const maxBacktestBars = 12_000;
      const valid = rawValid.length > maxBacktestBars
        ? rawValid.filter((_, i) => i % Math.ceil(rawValid.length / maxBacktestBars) === 0 || i === rawValid.length - 1)
        : rawValid;
      if (valid.length < 30) {
        addStats({ bars: valid.length, trades: 0, wins: 0, losses: 0, pnlUsd: 0 });
        replayCandlesByMarket[mId] = [];
        return;
      }
      // กลยุทธ์จริงเป็น M1 ถ้าได้แท่งใหญ่กว่านั้น ผลเป็นได้แค่ค่าประมาณ
      if (cleanDays > 7) approximate = true;
      const replayOffset = Math.max(0, valid.length - 2000);
      // แนบ Sub-Bar Ticks (bid/ask 8-10 จุดต่อแท่ง) เพื่อให้ Strategy Tester Replay กราฟวิ่งทีละ Tick แบบแท่งเทียนค่อยๆ ขยับจริง (15 ธ.ค. 2026 ผู้ใช้สั่ง)
      replayCandlesByMarket[mId] = valid.slice(replayOffset).map((c) => {
        const rawT = Array.isArray(c.ticks) && c.ticks.length > 0
          ? c.ticks
          : synthesizeDetailedTicks(c, brokerCap.spread, spec.decimals);
        const maxReplayTicksPerBar = 10;
        const sampledTicks = rawT.length <= maxReplayTicksPerBar
          ? rawT
          : Array.from({ length: maxReplayTicksPerBar }, (_, k) => rawT[Math.min(rawT.length - 1, Math.round((k * (rawT.length - 1)) / (maxReplayTicksPerBar - 1)))]);
        return {
          openTime: c.openTime || c.time || '',
          open: Number(c.open),
          high: Number(c.high),
          low: Number(c.low),
          close: Number(c.close),
          ticks: sampledTicks.map((t) => [Number(t.bid), Number(t.ask)])
        };
      });
      if (countBars) totalBars += valid.length;
      const firstT = String(valid[0]?.openTime || '');
      const lastT = String(valid[valid.length - 1]?.openTime || '');
      if (firstT && (!earliestBarTime || firstT < earliestBarTime)) earliestBarTime = firstT;
      if (lastT && (!latestBarTime || lastT > latestBarTime)) latestBarTime = lastT;

      // โหมดเลือกปุ่มเองใช้สวิตช์ชุดเดียวกับเทรดจริง โหมด Auto ตัดสินรายแท่งด้วย decideAt [RULE-28]
      if (autoBrain) approximate = true;
      const btStrategies = autoBrain ? {} : this.strategiesOn(mId, valid, Date.now());
      const btM5 = autoBrain ? pass === 'm5' : M5_KEYS.some((k) => btStrategies[k]);
      // ไม่ได้เปิดกลยุทธ์ที่จำลองได้ = ไม่มีไม้ เหมือนตอนเทรดจริง (AI ไม่มี Backtest) [RULE-28]
      if (!btM5 && !autoBrain && !btStrategies.m1Engulf) return;
      if (btM5) {
        const lot = Math.max(0.01, Number(backtestLot || this.ledger.minLot || 0.01));
        const units = computePositionUnits(mId, lot, false);
        const spread = Number(brokerCap.spread || 0);
        const bars = [];
        const entered = {};
        const cycle = { net: 0, wait: false };
        const m15 = [];
        let sr = null;
        let pos = null;
        let wins = 0;
        let losses = 0;
        let pnl = 0;
        const usedLevels = [];
        const modeOf = (on) => M5_KEYS.find((k) => on[k]) || null;
        const fixedMode = autoBrain ? null : modeOf(btStrategies);
        const PLAN_BY_MODE = {
          fullBar: FULL_BAR_PLAN_ID,
          microSr: MICRO_PLAN_ID,
          wickSweep: SWEEP_PLAN_ID,
          breakout: BREAKOUT_PLAN_ID,
          ...Object.fromEntries(Object.entries(GLOBAL_STRATEGY_META).map(([k, m]) => [k, m.planId]))
        };
        const profitAt = (p) => (pos.side === 'BUY' ? p - pos.entryPrice - spread : pos.entryPrice - p - spread) * units;
        const close = (exitPrice, closeReason, idx, at) => {
          const pnlUsd = Number(profitAt(exitPrice).toFixed(2));
          simBalance = Number((simBalance + pnlUsd).toFixed(2));
          if (simBalance > peakBalance) peakBalance = simBalance;
          const dd = peakBalance > 0 ? ((peakBalance - simBalance) / peakBalance) * 100 : 0;
          if (dd > maxDrawdownPct) maxDrawdownPct = dd;
          pnl = Number((pnl + pnlUsd).toFixed(2));
          if (pnlUsd >= 0) wins += 1; else losses += 1;
          settleCycle(cycle, pnlUsd);
          if (this.ledger.levelWaitEnabled === false) cycle.wait = false;
          closedTrades.push({
            marketId: mId, side: pos.side, planUsed: PLAN_BY_MODE[pos.mode], lot, entryPrice: pos.entryPrice,
            initialStopLoss: pos.initialStopLoss, stopLoss: pos.mode === 'breakout' ? pos.reverseLevel : pos.sl, exitPrice: Number(exitPrice.toFixed(spec.decimals)), pnlUsd,
            closeReason, slTrailCount: 0,
            openBarIdx: pos.openBarIdx >= replayOffset ? pos.openBarIdx - replayOffset : -1,
            closeBarIdx: idx >= replayOffset ? idx - replayOffset : -1,
            openedAt: pos.openedAt, closedAt: at
          });
          equityCurve.push({ idx: closedTrades.length, balance: simBalance, at });
          pos = null;
        };
        openBook.set(mId, () => ({ margin: 0, floating: 0 }));
        for (let idx = 0; idx < valid.length; idx += 1) {
          const bar = valid[idx];
          const at = String(bar.openTime || bar.time || idx);
          const ms = parseCandleTimeMs(at);
          if (!Number.isFinite(ms)) continue;
          const [o, h, l, c] = [bar.open, bar.high, bar.low, bar.close].map(Number);
          const key = Math.floor(ms / BREAKOUT_CONFIG.barMs) * BREAKOUT_CONFIG.barMs;
          let cur = bars[bars.length - 1];
          if (!cur || cur.openTime !== key) {
            cur = { openTime: key, open: o, high: o, low: o, close: c };
            bars.push(cur);
            if (bars.length > Math.max(BREAKOUT_CONFIG.atrBars + 2, WEDGE_CONFIG.bars + 1)) bars.shift();
          }
          const levels = breakoutLevels(bars);
          cur.high = Math.max(cur.high, h);
          cur.low = Math.min(cur.low, l);
          cur.close = c;
          const m5Closed = bars.slice(0, -1);
          // RULE-28: โหมดเทรนด์ชุดเดียวกับเทรดจริง
          const trendDir = this.ledger.trendModeEnabled === true ? trendDirection(m5Closed) : null;
          // RULE-28: เส้นลิ่มชุดเดียวกับเทรดจริง
          const wedge = this.ledger.wedgeWaitEnabled === true ? wedgeLines(m5Closed) : null;
          // RULE-28: เส้นแนวโน้ม M1 ชุดเดียวกับเทรดจริง
          const trend = this.ledger.trendLineEnabled === true && TREND_CONFIG.markets.includes(mId) ? trendState(valid.slice(Math.max(0, idx - 108), idx)) : null;
          const [big] = toM15([{ openTime: ms, high: h, low: l, close: c }]);
          const lastBig = m15[m15.length - 1];
          if (!lastBig || lastBig.openTime !== big.openTime) {
            m15.push(big);
            if (m15.length > 120) m15.shift();
            sr = waitLevels(m15);
          } else {
            lastBig.high = Math.max(lastBig.high, h);
            lastBig.low = Math.min(lastBig.low, l);
            lastBig.close = c;
          }
          // RULE-28: กรองแรง Bear ใช้แท่ง M1 ที่ปิดแล้วชุดเดียวกับเทรดจริง
          const bears = this.ledger.bearSellEnabled === true ? bearsPower(valid.slice(Math.max(0, idx - 60), idx)) : null;
          if (!levels) continue;
          // RULE-28: ใกล้ตลาดปิดให้ปิดไม้และไม่เข้าใหม่ เหมือนเทรดจริง (23 ธ.ค. 2026 Thanaphon Phetsuwan สั่ง)
          const guard = marketCloseGuard(mId, ms);
          if (guard.active && this.ledger.closeGuardEnabled !== false) {
            if (pos) close(o, guard.kind === 'WEEKEND' ? 'WEEKEND_CLOSE_GUARD' : 'DAILY_CLOSE_GUARD', idx, at);
            held.m5 = false;
            continue;
          }
          // ถือไม้อยู่ดูแลด้วยกลยุทธ์ที่เปิดไม้นั้นจนปิด เปิดใหม่ได้เฉพาะกลยุทธ์ที่ถูกเลือก ณ แท่งนี้และคู่นี้ยังว่าง
          const wanted = autoBrain ? modeOf(decideAt(valid, idx, ms)) : fixedMode;
          const mode = pos ? pos.mode : (held.m1 ? null : wanted);
          if (!mode) {
            yield ms;
            doneBars += 1;
            if (doneBars % 150 === 0) await new Promise((resolve) => setImmediate(resolve));
            continue;
          }
          const canEnter = () => mode === wanted && !held.m1;
          // RULE-28: โหมดกลยุทธ์มาตรฐานโลก (Global Strategy Arena) ใน Backtest ใช้ evaluateGlobalStrategy + Auto-BE + Peak-Retrace เดียวกับเทรดจริง 100% (28 ธ.ค. 2026 รอบที่ 9) [RULE-17, RULE-28]
          if (GLOBAL_STRATEGY_META[mode]) {
            const gPlanId = GLOBAL_STRATEGY_META[mode].planId;
            const m1Window = valid.slice(Math.max(0, idx - 80), idx + 1);
            if (pos) {
              const dir = pos.side === 'BUY' ? 1 : -1;
              const bestPx = dir > 0 ? h : l;
              const worstPx = dir > 0 ? l : h;
              const bestMove = (bestPx - pos.entryPrice) * dir;
              pos.peakMove = Math.max(Number(pos.peakMove || 0), bestMove);
              const move = (c - pos.entryPrice) * dir;
              const posAtr = Math.max(Number(pos.atr || levels.atr || 1e-6), 1e-6);
              const beFloor = autoBreakEvenFloor(pos.peakMove, posAtr);
              const beHit = beFloor !== null && move <= beFloor;
              const peakOn = this.ledger.peakRetraceEnabled === true || this.ledger.autoBrainEnabled !== false;
              const peakHit = !beHit && peakOn && isPeakExit(pos.peakMove, move, startMoveFor(mId, posAtr));
              if ((worstPx - pos.sl) * dir <= 0) close(pos.sl, 'GLOBAL_SL_HIT', idx, at);
              else if ((bestPx - pos.tp) * dir >= 0) close(pos.tp, 'GLOBAL_TP_HIT', idx, at);
              else if (beHit) close(c, 'GLOBAL_AUTO_BE', idx, at);
              else if (peakHit) close(c, 'GLOBAL_PEAK_RETRACE', idx, at);
            }
            if (!pos && canEnter() && m1Window.length >= 35) {
              const sig = evaluateGlobalStrategy(gPlanId, { marketId: mId, candles: m1Window, livePrice: c, spread });
              if (sig) {
                pos = { mode, side: sig.side, entryPrice: c, sl: sig.sl, tp: sig.tp, initialStopLoss: sig.sl, peakMove: 0, atr: levels.atr, openBarIdx: idx, openedAt: at };
              }
            }
            held.m5 = Boolean(pos);
            yield ms;
            doneBars += 1;
            if (doneBars % 150 === 0) await new Promise((resolve) => setImmediate(resolve));
            continue;
          }
          // โหมดกวาดไส้: เทรดจริงเข้าระหว่างแท่ง แต่ข้อมูล 1 นาทีไม่บอกลำดับราคาในแท่ง ถ้าจำลองเข้าระหว่างแท่งจะรู้อนาคต
          // จึงจำลองแบบช้ากว่าจริง: รอแท่งสัญญาณปิดแล้วเข้าที่ราคาเปิดแท่งถัดไป (ค่าประมาณ)
          if (mode === 'wickSweep') {
            const signalBar = valid[idx - 1];
            const prior = valid[idx - 2];
            const atr = sweepAtr(valid.slice(Math.max(0, idx - 14), idx));
            const hit = prior && atr > 0 ? sweepSignal(prior, signalBar, Number(signalBar.close)) : null;
            if (pos && hit && hit.side !== pos.side) {
              const btHoldSec = Math.max(0, (Date.parse(at || '') - Date.parse(pos.openedAt || '')) / 1000);
              const btInProfit = (o - Number(pos.entryPrice || 0)) * (pos.side === 'BUY' ? 1 : -1) > 0;
              if (btHoldSec >= 180 || btInProfit) close(o, 'SWEEP_OPPOSITE', idx, at);
            }
            if (!pos && hit && canEnter()) {
              const m1Closed = valid.slice(Math.max(0, idx - 121), idx);
              const g = this.applyIndependentEntryGuards({ marketId: mId, side: hit.side, price: o, closedCandles: m1Closed, bears, trend });
              if (!g.blocked) {
                const sl = o - (g.side === 'BUY' ? 1 : -1) * SWEEP_CONFIG.emergencyAtr * atr;
                pos = { mode, side: g.side, entryPrice: o, sl, initialStopLoss: sl, openBarIdx: idx, openedAt: at };
              }
            }
            if (pos) {
              const dir = pos.side === 'BUY' ? 1 : -1;
              if ((dir > 0 ? l : -h) <= dir * pos.sl) close(dir > 0 ? Math.min(o, pos.sl) : Math.max(o, pos.sl), 'SWEEP_SL', idx, at);
            }
            held.m5 = Boolean(pos);
            yield ms;
            doneBars += 1;
            if (doneBars % 150 === 0) await new Promise((resolve) => setImmediate(resolve));
            continue;
          }
          // RULE-28: โหมดแนวย่อย M1 ใช้แนวจากแท่งที่ปิดแล้วและผสานปุ่มตัวกรองชุดเดียวกับเทรดจริง (26 ธ.ค. 2026 ผู้ใช้สั่ง)
          if (mode === 'microSr') {
            const m1Closed = valid.slice(Math.max(0, idx - 121), idx);
            const micro = microLevels(m1Closed);
            let from = o;
            let closedInBar = false;
            for (const to of (c >= o ? [o, l, h, c] : [o, h, l, c])) {
              const settle = () => {
                const dir = pos.side === 'BUY' ? 1 : -1;
                const move = (to - pos.entryPrice) * dir;
                pos.peakMove = Math.max(Number(pos.peakMove || 0), move);
                const trailOn = this.ledger.slTrailEnabled === true;
                const peakOn = this.ledger.peakRetraceEnabled === true || this.ledger.autoBrainEnabled !== false;
                const floor = trailOn && micro ? trailFloor(pos.peakMove, micro.atr) : null;
                if (trailOn && floor !== null && move <= floor) { close(to, 'MICRO_SL_TRAIL', idx, at); closedInBar = true; return; }
                if (!trailOn && micro && peakOn && isPeakExit(pos.peakMove, move, startMoveFor(mId, micro.atr))) { close(to, 'MICRO_PEAK_RETRACE', idx, at); closedInBar = true; return; }
                if ((to - pos.sl) * dir <= 0) { close(dir > 0 ? Math.min(from, pos.sl) : Math.max(from, pos.sl), 'MICRO_SL', idx, at); closedInBar = true; }
                else if ((to - pos.tp) * dir >= 0) { close(pos.tp, 'MICRO_TP', idx, at); closedInBar = true; }
              };
              if (pos) settle();
              else if (!closedInBar && canEnter()) {
                const hit = microSignal(micro, from, to);
                if (hit && !usedLevels.includes(hit.level)) {
                  const cloudBlocked = this.ledger.cloudGuardEnabled === true && evaluateCloudGuard({ marketId: mId, price: hit.entry, closedCandles: m1Closed })?.blocked;
                  if (!cloudBlocked) {
                    let finalSide = hit.side;
                    if (this.ledger.inverseModeEnabled === true) finalSide = finalSide === 'BUY' ? 'SELL' : 'BUY';
                    if (this.ledger.bearSellEnabled === true && !bearSellAllows(finalSide, bears, mId)) finalSide = 'SELL';
                    const chaseBlocked = this.ledger.chaseGuardEnabled === true && evaluateChaseGuard({ marketId: mId, side: finalSide, price: hit.entry, closedCandles: m1Closed })?.blocked;
                    const trendBlocked = this.ledger.trendLineEnabled === true && !trendAllows(finalSide, trend);
                    if (!chaseBlocked && !trendBlocked) {
                      usedLevels.push(hit.level);
                      if (usedLevels.length > 50) usedLevels.shift();
                      const plan = microPlan(micro, { ...hit, side: finalSide }, spread, undefined, mId);
                      pos = { mode, side: finalSide, entryPrice: hit.entry, sl: plan.sl, tp: plan.tp, peakMove: 0, initialStopLoss: plan.sl, openBarIdx: idx, openedAt: at };
                      // ราคาช่วงเดียวกันวิ่งเลย SL ต่อ นับเป็นแพ้ทันที
                      if ((to - pos.sl) * (pos.side === 'BUY' ? 1 : -1) <= 0) settle();
                    }
                  }
                }
              }
              from = to;
            }
            held.m5 = Boolean(pos);
            yield ms;
            doneBars += 1;
            if (doneBars % 150 === 0) await new Promise((resolve) => setImmediate(resolve));
            continue;
          }
          // RULE-28: โหมดแท่งอิ่ม ใช้กฎชุดเดียวกับเทรดจริง ข้อมูล 1 นาทีไม่มีราคาวินาทีที่ 2 จึงใช้ราคาปิดนาทีแรกของแท่งแทน
          if (mode === 'fullBar') {
            if (pos) {
              const dir = pos.side === 'BUY' ? 1 : -1;
              const exit = fullBarExit(pos.side, cur, m5Closed, pos.entryBar === key);
              let from = o;
              for (const to of (c >= o ? [o, l, h, c] : [o, h, l, c])) {
                const worse = (level) => (dir > 0 ? Math.min(from, level) : Math.max(from, level));
                if ((to - pos.sl) * dir <= 0) { close(worse(pos.sl), 'FULLBAR_SL', idx, at); break; }
                if (fullBarExitHit(pos.side, to, exit)) { close(worse(exit.level), 'FULLBAR_COLOR_FLIP', idx, at); break; }
                if ((to - pos.tp) * dir >= 0) { close(pos.tp, 'FULLBAR_TP', idx, at); break; }
                from = to;
              }
            }
            const previous = valid[idx - 1];
            const firstMinute = !previous || Math.floor(parseCandleTimeMs(String(previous.openTime || previous.time)) / BREAKOUT_CONFIG.barMs) * BREAKOUT_CONFIG.barMs !== key;
            const signalBar = m5Closed[m5Closed.length - 1];
            const rawSide = !pos && canEnter() && firstMinute && entered.FULL !== key ? fullBarEntry(fullBarSide(signalBar, levels.atr), cur.open, c) : null;
            if (rawSide) {
              const m1Closed = valid.slice(Math.max(0, idx - 121), idx);
              const g = this.applyIndependentEntryGuards({ marketId: mId, side: rawSide, price: c, closedCandles: m1Closed, bears, trend });
              if (!g.blocked) {
                const side = g.side;
                const stops = backstopStops({ side, price: c, reverseLevel: side === 'BUY' ? signalBar.low : signalBar.high, atr: levels.atr, digits: spec.decimals });
                entered.FULL = key;
                pos = { mode, side, entryPrice: c, entryBar: key, sl: stops.sl, tp: stops.tp, initialStopLoss: stops.sl, openBarIdx: idx, openedAt: at };
              }
            }
            held.m5 = Boolean(pos);
            yield ms;
            doneBars += 1;
            if (doneBars % 150 === 0) await new Promise((resolve) => setImmediate(resolve));
            continue;
          }
          // ลำดับราคาในแท่ง: แท่งเขียวลงก่อนขึ้น แท่งแดงขึ้นก่อนลง
          let from = o;
          for (const to of (c >= o ? [o, l, h, c] : [o, h, l, c])) {
            let closedByPeak = false;
            if (pos) {
              pos.reverseLevel = followReverseLevel(pos, to, levels);
              const move = profitAt(to) / units;
              pos.peakMove = Math.max(pos.peakMove, move);
              // RULE-28: ย่อ 30% หลังถึงเกณฑ์จับยอด + กันหน้าทุนอัตโนมัติ (Auto BE) และกลับฝั่งตามราคาอย่างเดียว เหมือนเทรดจริง
              const trailOn = this.ledger.slTrailEnabled === true;
              const autoBeOn = this.ledger.autoBrainEnabled !== false;
              const floor = trailOn ? trailFloor(pos.peakMove, levels.atr) : null;
              const autoBe = !trailOn && autoBeOn ? autoBreakEvenFloor(pos.peakMove, levels.atr) : null;
              const reverseOn = this.ledger.reverseFlipEnabled !== false;
              // ปิดกฎกลับฝั่ง: เหลือ SL กันเหนียวระดับเดียวกับที่ตั้งไว้ที่โบรกเกอร์ (จำกัดเพดาน SL ต่อคู่เงินเมื่อเปิด Auto Brain)
              if (!reverseOn) pos.sl = backstopStops({ side: pos.side, price: to, reverseLevel: pos.reverseLevel, atr: levels.atr, sl: pos.sl || 0, digits: spec.decimals, marketId: autoBeOn ? mId : '', capTp: autoBeOn }).sl;
              const btAutoBeHit = autoBe !== null && move <= autoBe;
              if (trailOn ? floor !== null && move <= floor : (this.ledger.peakCloseEnabled !== false && isPeakExit(pos.peakMove, move, startMoveFor(mId, levels.atr))) || btAutoBeHit) {
                const keep = (trailOn ? floor : (btAutoBeHit ? autoBe : pos.peakMove * (1 - BREAKOUT_CONFIG.retrace))) + spread;
                close(pos.side === 'BUY' ? pos.entryPrice + keep : pos.entryPrice - keep, trailOn ? 'BREAKOUT_SL_TRAIL' : (btAutoBeHit ? 'BREAKOUT_AUTO_BE' : 'BREAKOUT_PEAK_RETRACE'), idx, at);
                closedByPeak = true;
                startPeakHold(cycle, key);
              } else if (!reverseOn && isReverseHit(pos.side, to, pos.sl)) {
                close(pos.side === 'BUY' ? Math.min(from, pos.sl) : Math.max(from, pos.sl), 'BREAKOUT_BACKSTOP', idx, at);
                closedByPeak = true;
              } else if (reverseOn && isReverseHit(pos.side, to, pos.reverseLevel)) {
                const exit = pos.side === 'BUY' ? Math.min(from, pos.reverseLevel) : Math.max(from, pos.reverseLevel);
                const side = pos.side === 'BUY' ? 'SELL' : 'BUY';
                close(exit, 'BREAKOUT_REVERSE', idx, at);
                if (!canEnter() || this.ledger.inverseModeEnabled === true || this.ledger.confirmCloseEnabled === true || (cycle.wait && side !== trendDir) || !wedgeAllows(side, exit, wedge) || !trendAllows(side, trend) || !bearSellAllows(side, bears, mId)) closedByPeak = true;
                else {
                  pos = { mode, side, entryPrice: exit, reverseLevel: nextReverseLevel(side, 0, levels), peakMove: 0, openBarIdx: idx, openedAt: at };
                  pos.initialStopLoss = pos.reverseLevel;
                }
              }
            }
            if (!pos && !closedByPeak && canEnter()) {
              const fromLevel = cycle.wait && !trendDir;
              // RULE-28: รอแท่ง 1 นาทีปิด ใช้แท่งก่อนหน้าที่ปิดแล้วในแท่ง M5 เดียวกัน เหมือนเทรดจริง
              const confirmOn = this.ledger.confirmCloseEnabled === true;
              const prev = valid[idx - 1];
              const hit = confirmOn && !fromLevel && prev && parseCandleTimeMs(String(prev.openTime || prev.time)) >= key ? confirmEntry(prev, to, levels) : null;
              let side;
              if (fromLevel) {
                side = sr?.buyAt && Math.min(from, to) <= sr.buyAt ? 'BUY'
                  : (sr?.sellAt && Math.max(from, to) >= sr.sellAt ? 'SELL' : null);
              } else if (confirmOn) {
                side = hit && entered[hit.signal] !== key ? hit.signal : null;
              } else {
                side = Math.max(from, to) >= levels.buyAbove && entered.BUY !== key ? 'BUY'
                  : (Math.min(from, to) <= levels.sellBelow && entered.SELL !== key ? 'SELL' : null);
              }
              // ช่วงหยุดดูหลังปิดเก็บกำไร (เหมือนเทรดจริง)
              if (!peakHoldAllows(cycle, side, key)) side = null;
              if (cycle.wait && trendDir && side !== trendDir) side = null;
              // RULE-28: โหมดตรงข้ามเหมือนเทรดจริง เส้นแนวโน้มกั้นฝั่งที่เปิดจริง
              const inverted = confirmOn ? Boolean(hit?.fade) : this.ledger.inverseModeEnabled === true;
              let openSide = side && inverted ? (side === 'BUY' ? 'SELL' : 'BUY') : side;
              // RULE-28: แรง Bear ยังแรง ไม้ที่จะเป็น Buy เปลี่ยนเป็น Sell เหมือนเทรดจริง
              const toSell = Boolean(side) && !bearSellAllows(openSide, bears, mId);
              if (toSell) openSide = 'SELL';
              if (side && !trendAllows(openSide, trend)) side = null;
              if (side) {
                const buy = side === 'BUY';
                const line = fromLevel ? (buy ? sr.buyAt : sr.sellAt) : (buy ? levels.buyAbove : levels.sellBelow);
                // เข้าจากแนวเป็นการรับสวน: Buy ตอนราคาลงมาถึง, Sell ตอนราคาขึ้นไปถึง
                const entryPrice = hit ? to : (buy === !fromLevel ? Math.max(from, line) : Math.min(from, line));
                // ลิ่มยังไม่หลุดเส้น: ข้ามไม้นี้ (เหมือนเทรดจริง)
                if (!wedgeAllows(side, entryPrice, wedge)) { from = to; continue; }
                // RULE-28: ปุ่มกันเมฆและกันไล่ราคาใน Backtest กฎ 5 นาทีตรงกับเทรดจริง (26 ธ.ค. 2026 ผู้ใช้สั่ง)
                const m1Closed = valid.slice(Math.max(0, idx - 121), idx);
                if (this.ledger.cloudGuardEnabled === true && evaluateCloudGuard({ marketId: mId, price: entryPrice, closedCandles: m1Closed })?.blocked) { from = to; continue; }
                if (this.ledger.chaseGuardEnabled === true && evaluateChaseGuard({ marketId: mId, side: openSide, price: entryPrice, closedCandles: m1Closed })?.blocked) { from = to; continue; }
                entered[side] = key;
                cycle.wait = false;
                cycle.hold = null;
                const reverseLevel = fromLevel || inverted ? levelEntryReverse(openSide, entryPrice, levels) : nextReverseLevel(openSide, 0, levels);
                pos = { mode, side: openSide, inverted: inverted && !toSell, entryPrice, reverseLevel, fromLevel, peakMove: 0, openBarIdx: idx, openedAt: at };
                pos.initialStopLoss = pos.reverseLevel;
              }
            }
            from = to;
          }
          held.m5 = Boolean(pos);
          yield ms;
          doneBars += 1;
          if (doneBars % 150 === 0) await new Promise((resolve) => setImmediate(resolve));
        }
        tickSourceInfo.tickCount = tickSourceInfo.tickCount || valid.length * 4;
        tickSourceByMarket[mId] = tickSourceInfo;
        held.m5 = false;
        addStats({ bars: valid.length, trades: wins + losses, wins, losses, pnlUsd: pnl, tickSource: tickSourceInfo.source, tickCount: tickSourceInfo.tickCount });
        return;
      }

      // จำลองกลยุทธ์หลักจริง M1_ENGULF_BOUNCE + HTF Trend Filter (H4/H1/D1) + SL-Zone Stop-Reverse Recovery (15 ธ.ค. 2026 ผู้ใช้สั่ง)
      let openPos = null;
      let pendingSetup = null;
      let pendingReverseOrder = null;
      const btRecoveryLedger = {};
      let lastTradedSetupKey = 0;
      let mWins = 0;
      let mLosses = 0;
      let mPnl = 0;
      let mRecoveryCloses = 0;
      let mHtfFiltered = 0;
      let mAiVetoBlocked = 0;
      let mMarginRejected = 0;
      let mStopOuts = 0;
      let mMaxMarginUsed = 0;
      let cachedHtfBias = null;
      let cachedHtfIdx = -999;
      let slCooldownUntilMs = 0;
      let lastBid = 0;
      let lastAsk = 0;
      openBook.set(`${mId}|m1`, () => (openPos
        ? {
          margin: Number(openPos.marginUsed || 0),
          floating: (openPos.side === 'BUY' ? lastBid - openPos.entryPrice : openPos.entryPrice - lastAsk) * openPos.units
        }
        : { margin: 0, floating: 0 }));
      const startIdx = 3;

      for (let idx = startIdx; idx < valid.length; idx += 1) {
        const bar = valid[idx];
        const barTime = String(bar.openTime || bar.time || idx);
        const parsedBarMs = Date.parse(barTime);
        const barMs = Number.isFinite(parsedBarMs) ? parsedBarMs : idx * 60_000;
        held.m1 = Boolean(openPos);
        yield barMs;
        if (countBars) doneBars += 1;
        if (doneBars % 150 === 0) {
          reportProgress({ phase: 'RUN', done: doneBars, total: totalBars });
          await new Promise((resolve) => setImmediate(resolve));
        }
        // ATR / RSI / แนวโน้มสั้น คำนวณจากแท่งที่ปิดแล้ว ด้วยสูตรชุดเดียวกับ Live
        const closedBars = valid.slice(Math.max(0, idx - 60), idx);
        const curAtrM1 = calcATR(closedBars.slice(-30), 14);
        // คำนวณแนวโน้ม HTF (H4 / H1 / D1) จากแท่งย้อนหลังทุก 15 แท่ง ให้ตรงกับระบบเทรดจริง v2.184.0 (15 ธ.ค. 2026 ผู้ใช้สั่ง)
        if ((idx - cachedHtfIdx) >= 15 || !cachedHtfBias) {
          const histSlice = valid.slice(Math.max(0, idx - 1440), idx + 1);
          const h4C = aggregateM1ToTimeframeCandles(histSlice, 14_400_000);
          const h1C = aggregateM1ToTimeframeCandles(histSlice, 3_600_000);
          const d1C = aggregateM1ToTimeframeCandles(histSlice, 86_400_000);
          cachedHtfBias = evaluateM1HtfTrendBias({ h4Candles: h4C, h1Candles: h1C, d1Candles: d1C });
          cachedHtfIdx = idx;
        }
        // ใช้ Real Broker Ticks ภายในแท่ง (bid/ask จริง) หากมี; หากไม่มีให้สังเคราะห์ Sub-Bar Ticks 8 จุด/แท่ง (15 ธ.ค. 2026 ผู้ใช้สั่ง)
        const intraTicks = Array.isArray(bar.ticks) && bar.ticks.length > 0
          ? bar.ticks
          : synthesizeDetailedTicks(bar, brokerCap.spread, spec.decimals);
        totalTicksSimulated += intraTicks.length;

        for (let tIdx = 0; tIdx < intraTicks.length; tIdx += 1) {
          const tkObj = intraTicks[tIdx];
          const px = Number(tkObj.bid);
          const askPx = Number(tkObj.ask);
          const curSpread = Math.max(brokerCap.point, Number((askPx - px).toFixed(spec.decimals)));
          const curCap = { ...brokerCap, bid: px, ask: askPx, spread: curSpread };
          lastBid = px;
          lastAsk = askPx;

          // 1) บริหารไม้ที่เปิดอยู่: ตรวจ Recovery Breakeven Close -> ชน SL (พร้อม Trigger Stop-Reverse) -> เลื่อน Trailing SL
          if (openPos) {
            const refClosePx = openPos.side === 'BUY' ? curCap.bid : curCap.ask;
            const floatingDiff = openPos.side === 'BUY' ? (refClosePx - openPos.entryPrice) : (openPos.entryPrice - refClosePx);
            const floatingPnlUsd = Number((floatingDiff * openPos.units).toFixed(2));

            // 1A-0) ตรวจ Margin Stop-Out ทุก Tick ตามสภาพแวดล้อมโบรกเกอร์จริง (Equity <= 0 หรือ Margin Level <= stopOutLevelPct) (15 ธ.ค. 2026 ผู้ใช้สั่ง)
            const acct = readAccount();
            const curEquity = Number(acct.equity.toFixed(2));
            const curMarginUsed = Number(openPos.marginUsed || 0);
            const curMarginLevelPct = acct.margin > 0 ? (curEquity / acct.margin) * 100 : 99999;
            if (curEquity <= 0 || curMarginLevelPct <= cleanStopOutPct) {
              const exitPrice = Number(refClosePx.toFixed(spec.decimals));
              simBalance = Math.max(0, Number((simBalance + floatingPnlUsd).toFixed(2)));
              slCooldownUntilMs = barMs + 180_000;
              if (simBalance > peakBalance) peakBalance = simBalance;
              const dd = peakBalance > 0 ? ((peakBalance - simBalance) / peakBalance) * 100 : 100;
              if (dd > maxDrawdownPct) maxDrawdownPct = dd;
              mLosses += 1;
              mStopOuts += 1;
              mPnl = Number((mPnl + floatingPnlUsd).toFixed(2));
              pendingReverseOrder = null;
              closedTrades.push({
                marketId: mId,
                side: openPos.side,
                planUsed: M1_ENGULF_BOUNCE_PLAN_ID,
                lot: openPos.lot,
                marginUsed: curMarginUsed,
                entryPrice: openPos.entryPrice,
                initialStopLoss: openPos.initialStopLoss,
                stopLoss: openPos.stopLoss,
                exitPrice,
                pnlUsd: floatingPnlUsd,
                closeReason: 'MARGIN_STOP_OUT',
                slTrailCount: openPos.slTrailCount || 0,
                openBarIdx: openPos.openBarIdx >= replayOffset ? openPos.openBarIdx - replayOffset : -1,
                closeBarIdx: idx >= replayOffset ? idx - replayOffset : -1,
                openedAt: openPos.openedAt,
                closedAt: barTime
              });
              equityCurve.push({ idx: closedTrades.length, balance: simBalance, at: barTime });
              openPos = null;
              continue;
            }
            // ซิงค์ Hard TP (3x trailDistance), Peak-Profit Retrace Close (ถอย 30% จากยอด Peak) และ Profit-Protection Guard (เผื่อ Spread 1.5x) ใน Backtest ให้ตรงกับ Live 100% (v2.199.0 / v2.200.0 [RULE-28])
            const btFavDist = openPos.side === 'BUY'
              ? Math.max(0, curCap.bid - openPos.entryPrice)
              : Math.max(0, openPos.entryPrice - curCap.ask);
            openPos.mfePoints = Math.max(Number(openPos.mfePoints || 0), btFavDist);
            const btHardTpHit = Number(openPos.takeProfit || 0) > 0 && (
              openPos.side === 'BUY' ? curCap.bid >= openPos.takeProfit : curCap.ask <= openPos.takeProfit
            );
            const btTrailDist = Number(slSettings?.trailDistance || 0);
            const btPipSize = Number(slSettings?.pipSize || Math.pow(10, -(spec?.decimals || 2)));
            const btSpread = Math.max(0, Number(curCap.ask || 0) - Number(curCap.bid || 0));
            const btGuardSlDist = Math.abs(Number(openPos.entryPrice || 0) - Number(openPos.initialStopLoss || openPos.stopLoss || 0));
            const btCurSlInLoss = openPos.side === 'BUY'
              ? (Number(openPos.stopLoss || 0) < Number(openPos.entryPrice || 0))
              : (Number(openPos.stopLoss || 0) > Number(openPos.entryPrice || 0));
            // ซิงค์ Universal Auto Break-Even (60% ของระยะ SL หรือ MFE >= $1.00 สำหรับทุกกลยุทธ์ไม่เว้น srManaged) ให้ตรง Live 100% (29 ธ.ค. 2026 รอบที่ 17) [RULE-17, RULE-28]
            const btMfeUsd = Number(openPos.mfePoints || 0) * Number(openPos.units || 0);
            if (btCurSlInLoss && ((btGuardSlDist > 0 && openPos.mfePoints >= btGuardSlDist * 0.60) || btMfeUsd >= 1.0)) {
              const btBeBuf = Math.max(btPipSize * 2, btSpread * 1.2);
              openPos.stopLoss = Number((openPos.side === 'BUY'
                ? (Number(openPos.entryPrice) + btBeBuf)
                : (Number(openPos.entryPrice) - btBeBuf)).toFixed(spec?.decimals || 2));
              openPos.breakEvenActivated = true;
              openPos.beReached = true;
            }
            const btGuardFloor = Math.max(btPipSize * 2, btTrailDist * 0.08, btSpread * 1.5, Number(openPos.mfePoints || 0) * 0.35);
            const btGuardTrigger = Math.max(btTrailDist * 0.50, btGuardSlDist * 0.50, btPipSize * 2, btGuardFloor + btPipSize * 2);
            const btStillSlInLoss = openPos.side === 'BUY'
              ? (Number(openPos.stopLoss || 0) < Number(openPos.entryPrice || 0))
              : (Number(openPos.stopLoss || 0) > Number(openPos.entryPrice || 0));
            const btProfitProtectHit = !openPos.srManaged
              && btTrailDist > 0
              && btStillSlInLoss
              && openPos.mfePoints >= btGuardTrigger
              && btFavDist <= btGuardFloor
              && btFavDist >= 0;
            // Sync Peak-Profit Retrace Close ให้ตรง Live 100% (v2.207.0 [RULE-28]): ทั้งสัดส่วน 0.80x trailDistance (ถอยเหลือ 65%) และยอด USD >= $6 (ถอยเหลือ 60%)
            const btPeakPnlUsd = Number((Number(openPos.mfePoints || 0) * Number(openPos.units || 0)).toFixed(2));
            const btCurFavPnlUsd = Number((btFavDist * Number(openPos.units || 0)).toFixed(2));
            const btDistPeakHit = btTrailDist > 0
              && openPos.mfePoints >= (btTrailDist * 0.80)
              && btFavDist > 0
              && btFavDist <= (openPos.mfePoints * 0.65);
            const btUsdPeakHit = btPeakPnlUsd >= 6.0
              && btCurFavPnlUsd > 0
              && btCurFavPnlUsd <= (btPeakPnlUsd * 0.60);
            const btPeakRetraceHit = !openPos.srManaged && this.isPeakRetraceOn(mId) && (btDistPeakHit || btUsdPeakHit);
            if (btHardTpHit || btProfitProtectHit || btPeakRetraceHit) {
              // จำลอง Realistic Slippage (12%-48% ของ Spread จริง) เพื่อให้ยอดกำไร/ขาดทุนสะท้อนตลาดจริงไม่เป็นเลขกลมเป๊ะ (15 ธ.ค. 2026 ผู้ใช้สั่ง)
              const btSlip = calcBacktestSlippage(btSpread, idx + closedTrades.length);
              const rawExitPx = btHardTpHit
                ? openPos.takeProfit
                : (openPos.side === 'BUY' ? curCap.bid : curCap.ask);
              const exitPrice = Number((openPos.side === 'BUY' ? (rawExitPx - btSlip) : (rawExitPx + btSlip)).toFixed(spec.decimals));
              const priceDiff = openPos.side === 'BUY' ? (exitPrice - openPos.entryPrice) : (openPos.entryPrice - exitPrice);
              const pnlUsd = Number((priceDiff * openPos.units).toFixed(2));
              const closeReason = btHardTpHit
                ? 'HARD_TP_HIT'
                : (btProfitProtectHit ? 'PROFIT_PROTECT_GUARD_CLOSE' : 'PEAK_PROFIT_RETRACE_CLOSE');
              simBalance = Number((simBalance + pnlUsd).toFixed(2));
              if (simBalance > peakBalance) peakBalance = simBalance;
              if (pnlUsd >= 0) mWins += 1;
              else mLosses += 1;
              mPnl = Number((mPnl + pnlUsd).toFixed(2));
              updateRecoveryLedgerOnClose(btRecoveryLedger, {
                marketId: mId,
                pnlUsd,
                closeReason,
                isRecoveryOrder: Boolean(openPos.isRecoveryTrade),
                side: openPos.side,
                lot: openPos.lot,
                stopLoss: openPos.stopLoss
              });
              pendingReverseOrder = null;
              closedTrades.push({
                marketId: mId,
                side: openPos.side,
                planUsed: M1_ENGULF_BOUNCE_PLAN_ID,
                lot: openPos.lot,
                entryPrice: openPos.entryPrice,
                initialStopLoss: openPos.initialStopLoss,
                stopLoss: openPos.stopLoss,
                exitPrice,
                pnlUsd,
                closeReason,
                slTrailCount: openPos.slTrailCount || 0,
                openBarIdx: openPos.openBarIdx >= replayOffset ? openPos.openBarIdx - replayOffset : -1,
                closeBarIdx: idx >= replayOffset ? idx - replayOffset : -1,
                openedAt: openPos.openedAt,
                closedAt: barTime
              });
              equityCurve.push({ idx: closedTrades.length, balance: simBalance, at: barTime });
              openPos = null;
              continue;
            }

            // 1A) ถ้าตลาดนี้มียอดขาดทุนสะสม และไม้ปัจจุบันบวกจนครอบคลุมทุนคืนแล้ว -> ปิดเอาทุนคืนทันที (v2.185.0)
            const recCheck = evaluateRecoveryBreakevenClose({
              pos: openPos,
              floatingPnlUsd,
              recoveryState: btRecoveryLedger[mId] || null
            });
            if (recCheck.shouldClose) {
              const exitPrice = Number(refClosePx.toFixed(spec.decimals));
              simBalance = Number((simBalance + floatingPnlUsd).toFixed(2));
              if (simBalance > peakBalance) peakBalance = simBalance;
              if (floatingPnlUsd >= 0) mWins += 1;
              else mLosses += 1;
              mPnl = Number((mPnl + floatingPnlUsd).toFixed(2));
              mRecoveryCloses += 1;
              updateRecoveryLedgerOnClose(btRecoveryLedger, {
                marketId: mId,
                pnlUsd: floatingPnlUsd,
                closeReason: 'RECOVERY_BREAKEVEN_CLOSE',
                isRecoveryOrder: Boolean(openPos.isRecoveryTrade),
                side: openPos.side,
                lot: openPos.lot,
                stopLoss: openPos.stopLoss
              });
              pendingReverseOrder = null;
              closedTrades.push({
                marketId: mId,
                side: openPos.side,
                planUsed: M1_ENGULF_BOUNCE_PLAN_ID,
                lot: openPos.lot,
                entryPrice: openPos.entryPrice,
                initialStopLoss: openPos.initialStopLoss,
                stopLoss: openPos.stopLoss,
                exitPrice,
                pnlUsd: floatingPnlUsd,
                closeReason: 'RECOVERY_BREAKEVEN_CLOSE',
                slTrailCount: openPos.slTrailCount || 0,
                openBarIdx: openPos.openBarIdx >= replayOffset ? openPos.openBarIdx - replayOffset : -1,
                closeBarIdx: idx >= replayOffset ? idx - replayOffset : -1,
                openedAt: openPos.openedAt,
                closedAt: barTime
              });
              equityCurve.push({ idx: closedTrades.length, balance: simBalance, at: barTime });
              openPos = null;
              continue;
            }

            const hitSL = openPos.side === 'BUY' ? refClosePx <= openPos.stopLoss : refClosePx >= openPos.stopLoss;
            if (hitSL) {
              const exitPrice = Number(openPos.stopLoss);
              const diff = openPos.side === 'BUY' ? (exitPrice - openPos.entryPrice) : (openPos.entryPrice - exitPrice);
              const pnlUsd = Number((diff * openPos.units).toFixed(2));
              simBalance = Number((simBalance + pnlUsd).toFixed(2));
              if (simBalance > peakBalance) peakBalance = simBalance;
              const dd = peakBalance > 0 ? ((peakBalance - simBalance) / peakBalance) * 100 : 0;
              if (dd > maxDrawdownPct) maxDrawdownPct = dd;
              if (pnlUsd >= 0) mWins += 1;
              else mLosses += 1;
              mPnl = Number((mPnl + pnlUsd).toFixed(2));
              const closeReason = (openPos.trailingActivated || openPos.breakEvenActivated) ? 'M1_TRAILING_SL_CLOSE' : 'STOP_LOSS';
              if (pnlUsd < 0) slCooldownUntilMs = barMs + 180_000;
              updateRecoveryLedgerOnClose(btRecoveryLedger, {
                marketId: mId,
                pnlUsd,
                closeReason,
                isRecoveryOrder: Boolean(openPos.isRecoveryTrade),
                side: openPos.side,
                lot: openPos.lot,
                stopLoss: openPos.stopLoss
              });
              closedTrades.push({
                marketId: mId,
                side: openPos.side,
                planUsed: M1_ENGULF_BOUNCE_PLAN_ID,
                lot: openPos.lot,
                entryPrice: openPos.entryPrice,
                initialStopLoss: openPos.initialStopLoss,
                stopLoss: openPos.stopLoss,
                exitPrice,
                pnlUsd,
                closeReason,
                slTrailCount: openPos.slTrailCount || 0,
                openBarIdx: openPos.openBarIdx >= replayOffset ? openPos.openBarIdx - replayOffset : -1,
                closeBarIdx: idx >= replayOffset ? idx - replayOffset : -1,
                openedAt: openPos.openedAt,
                closedAt: barTime
              });
              equityCurve.push({ idx: closedTrades.length, balance: simBalance, at: barTime });

              // 1B) หากขาดทุนและมี Pending Stop-Reverse ตรงโซน SL -> Trigger เปิดไม้สวนทันทีเพื่อตามเก็บทุนคืน (v2.185.0)
              const revOrder = pendingReverseOrder;
              pendingReverseOrder = null;
              openPos = null;
              const recStateAfterSl = btRecoveryLedger[mId];
              if (pnlUsd < 0 && revOrder?.ok && recStateAfterSl && !recStateAfterSl.capped && (recStateAfterSl.attempts || 0) <= SL_RECOVERY_CONFIG.maxAttempts) {
                const revEntry = Number(revOrder.triggerPrice);
                const revInitSl = resolveM1InitialSl({
                  marketId: mId,
                  side: revOrder.reverseSide,
                  entryPrice: revEntry,
                  brokerCap: curCap,
                  slSettings,
                  decimals: spec.decimals, atrM1: curAtrM1
                });
                if (revInitSl) {
                  const revLot = cleanBacktestLot;
                  const revMargin = computeRequiredMarginUsd(mId, revLot, revEntry, cleanLeverage, isCent);
                  if (simBalance <= 0 || readAccount().freeMargin < revMargin) {
                    mMarginRejected += 1;
                  } else {
                    if (revMargin > mMaxMarginUsed) mMaxMarginUsed = revMargin;
                    const revUnits = computePositionUnits(mId, revLot, isCent, revEntry);
                    openPos = {
                      marketId: mId,
                      side: revOrder.reverseSide,
                      lot: revLot,
                      marginUsed: revMargin,
                      units: revUnits,
                      entryPrice: Number(revEntry.toFixed(spec.decimals)),
                      initialStopLoss: revInitSl.stopLoss,
                      stopLoss: revInitSl.stopLoss,
                      takeProfit: 0,
                      slTrailCount: 0,
                      trailingActivated: false,
                      breakEvenActivated: false,
                      isRecoveryTrade: true,
                      openBarIdx: idx,
                      openedAt: barTime
                    };
                    pendingReverseOrder = computeSlZoneReverseSetup({
                      side: openPos.side,
                      stopLoss: openPos.stopLoss,
                      lot: openPos.lot,
                      marketId: mId,
                      brokerCap: curCap,
                      slSettings,
                      decimals: spec.decimals, atrM1: curAtrM1
                    });
                  }
                }
              }
              continue;
            }
            const trail = computeM1OrderManagerTrailingSl({
              pos: openPos,
              marketId: mId,
              livePrice: px,
              brokerCap: curCap,
              slSettings,
              decimals: spec.decimals
            });
            if (trail.shouldMove) {
              openPos.stopLoss = trail.newSl;
              openPos.slTrailCount = (openPos.slTrailCount || 0) + 1;
              if (trail.isBreakEven) openPos.breakEvenActivated = true;
              if (trail.isLockProfit) openPos.trailingActivated = true;

              // ซิงค์ Stop Order สวนทางใน Backtest ให้ตรงกับของจริง 100% (15 ธ.ค. 2026 ผู้ใช้สั่ง [RULE-28])
              if (SL_RECOVERY_CONFIG.enabled && pendingReverseOrder?.ok) {
                const btRevSync = evaluateSlZoneReverseSync({
                  pos: { ...openPos, slReversePending: pendingReverseOrder },
                  newSl: openPos.stopLoss,
                  marketId: mId,
                  brokerCap: curCap,
                  slSettings,
                  decimals: spec.decimals
                });
                if (btRevSync.action === 'CANCEL_STOP') {
                  pendingReverseOrder = null;
                } else if (btRevSync.action === 'MOVE_STOP' && btRevSync.revSetup?.ok) {
                  pendingReverseOrder = btRevSync.revSetup;
                }
              }
            }
            continue;
          }

          // 2) ประเมินจังหวะเปิดไม้ M1_ENGULF_BOUNCE บนชุดแท่งล่าสุดถึงแท่ง idx (ปลด Hard DD Lock 20% เพื่อให้ Backtest จำลอง MT5 จริงครบทุกคู่เงินและครบ 7 วัน — หยุดเฉพาะ Free Margin ไม่พอหรือ Stop-Out) (15 ธ.ค. 2026 ผู้ใช้สั่ง)
          const winSlice = valid.slice(Math.max(0, idx - 5), idx + 1);
          const m1Eval = evaluateM1EngulfBounceSignal({
            candles: winSlice,
            livePrice: px,
            brokerCap: curCap,
            pendingSetup,
            lastTradedSetupKey,
            decimals: spec.decimals
          });
          pendingSetup = m1Eval.activeSetup || null;
          if ((m1Eval.signal === 'BUY' || m1Eval.signal === 'SELL') && m1Eval.activeSetup) {
            // Auto Brain: เข้าไม้กินแท่งเฉพาะแท่งที่สมองเลือกและคู่นี้ไม่มีไม้กลยุทธ์อื่นค้าง [RULE-28]
            if (autoBrain && (held.m5 || !decideAt(valid, idx, barMs).m1Engulf)) continue;
            // แก้บัค Backtest 0 Order: evaluateM1HtfTrendBias() คืนค่า allowedSide (ไม่ใช่ allowedDirection) (15 ธ.ค. 2026 ผู้ใช้สั่ง [RULE-28])
            const htfAllowedSide = cachedHtfBias?.allowedSide || 'HOLD';
            // พัก 3 นาทีหลังโดน SL ขาดทุน เหมือน Live (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
            if (barMs < slCooldownUntilMs) {
              gateCounts.slCooldown += 1;
              continue;
            }
            // กรองการสวนเทรนด์แรง (EMA gap + RSI) เหมือน Live [RULE-28]
            const gateCloses = [...closedBars.map((c) => Number(c.close)), px].slice(-60);
            const gateRsi = calcRSI(gateCloses.slice(-30), 14);
            const gateEma20 = gateCloses.length >= 20 ? gateCloses.slice(-20).reduce((a, b) => a + b, 0) / 20 : px;
            const gateEma50 = gateCloses.length >= 50 ? gateCloses.slice(-50).reduce((a, b) => a + b, 0) / 50 : gateEma20;
            const gateGap = curAtrM1 > 0 ? (gateEma20 - gateEma50) / curAtrM1 : 0;
            if ((gateGap >= 0.45 && gateRsi >= 68 && m1Eval.signal === 'SELL') || (gateGap <= -0.45 && gateRsi <= 32 && m1Eval.signal === 'BUY')) {
              gateCounts.impulse += 1;
              continue;
            }
            if (cachedHtfBias?.hasHtfData && htfAllowedSide !== m1Eval.signal) {
              mHtfFiltered += 1;
              continue;
            }
            // ด่านต้นทุน spread เหมือน Live [RULE-28]
            if (evaluateSpreadCost({ marketId: mId, spread: Number(curCap.ask) - Number(curCap.bid), closedCandles: valid.slice(Math.max(0, idx - 300), idx) }).blocked) {
              gateCounts.spread = (gateCounts.spread || 0) + 1;
              continue;
            }
            // กันไล่ราคาเหมือน Live [RULE-28]
            if (this.ledger.chaseGuardEnabled !== false && evaluateChaseGuard({ marketId: mId, side: m1Eval.signal, price: px, closedCandles: closedBars }).blocked) {
              gateCounts.chase += 1;
              continue;
            }
            // กันเมฆ Ichimoku เหมือน Live ใช้ประวัติ 100 แท่งเพราะเมฆต้องการอย่างน้อย 78 แท่ง [RULE-28]
            if (this.ledger.cloudGuardEnabled !== false && evaluateCloudGuard({ marketId: mId, price: px, closedCandles: valid.slice(Math.max(0, idx - 100), idx) }).blocked) {
              gateCounts.cloud += 1;
              continue;
            }
            // ซิงค์ Spike Guard เฉพาะ 5 คู่ที่ไม่ใช่ BTCUSD ใน Backtest ตาม [RULE-28] (17 ธ.ค. 2026 ผู้ใช้สั่ง)
            const btSpikeGuard = evaluateNonBtcSpikeGuard({
              marketId: mId,
              candles: valid.slice(Math.max(0, idx - 2), idx + 1),
              atrM1: curAtrM1
            });
            if (btSpikeGuard.blocked) {
              mHtfFiltered += 1;
              continue;
            }
            // ซิงค์การพักรูปแบบขาดทุนเรื้อรังกับ Live โดยใช้สมอง ณ ปัจจุบัน [RULE-28] (17 ธ.ค. 2026 ผู้ใช้สั่ง)
            const btBucket = this.aiMemory?.buckets?.[`${mId}__${M1_ENGULF_BOUNCE_PLAN_ID}__${get4HourSessionWindow([], new Date(barTime).getTime()).label}`];
            if (isChronicLosingBucket(btBucket)) {
              gateCounts.brainRest += 1;
              continue;
            }
            // AI Veto เรียกแบบเดียวกับ Live: Cloud AI ใช้แสดงผลอย่างเดียว ค่าที่ Veto ได้รับจึงเป็น Local-Quant ซึ่งทิศเดียวกับสัญญาณ M1
            // เดิม Backtest ใช้ตัวจำลอง AI แยกที่บล็อกไม้ซึ่งบอทจริงไม่ได้บล็อก (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17][RULE-28]
            const btAiVeto = evaluateAiDirectionVeto({
              signal: m1Eval.signal,
              aiData: { signal: m1Eval.signal, confidence: Math.max(50, Math.min(85, Math.round(Number(m1Eval.score || 60)))) },
              minConfidence: 70
            });
            if (btAiVeto.blocked) {
              mAiVetoBlocked += 1;
              continue;
            }
            // ราคาเปิดไม้จริงตาม MT5: BUY เข้าที่ Ask (โดนหัก Spread จริง), SELL เข้าที่ Bid (15 ธ.ค. 2026 ผู้ใช้สั่ง)
            const realEntryPx = m1Eval.signal === 'BUY' ? curCap.ask : curCap.bid;
            let initSl = resolveM1InitialSl({
              marketId: mId,
              side: m1Eval.signal,
              entryPrice: realEntryPx,
              brokerCap: curCap,
              slSettings,
              decimals: spec.decimals, atrM1: curAtrM1
            });
            // SL/TP อิงแนวรับ-แนวต้านเหมือน Live [RULE-28] (18 ธ.ค. 2026 ผู้ใช้สั่ง)
            let btSrPlan = null;
            if (initSl && this.isSrStopOn(mId)) {
              btSrPlan = computeSrStopTargets({ side: m1Eval.signal, entryPrice: realEntryPx, candles: valid.slice(Math.max(0, idx - 400), idx + 1), brokerCap: curCap, decimals: spec.decimals });
              if (!btSrPlan.ok) {
                gateCounts.srNoLevel = (gateCounts.srNoLevel || 0) + 1;
                continue;
              }
              initSl = { ...initSl, stopLoss: btSrPlan.stopLoss, stopDist: btSrPlan.stopDist };
            }
            if (initSl) {
              // ลด Lot 50% ช่วงค่ำ NY สำหรับคู่ที่ไม่ใช่ BTCUSD เหมือน Live [RULE-28]
              const lot = mId !== 'BTCUSD' && isNyEveningIct(barMs)
                ? Math.max(0.01, Number((cleanBacktestLot * 0.5).toFixed(2)))
                : cleanBacktestLot;
              // ตรวจ Free Margin ตาม Leverage และเงินทุนจริงก่อนเปิดไม้ (15 ธ.ค. 2026 ผู้ใช้สั่ง)
              const reqMargin = computeRequiredMarginUsd(mId, lot, realEntryPx, cleanLeverage, isCent);
              if (simBalance <= 0 || readAccount().freeMargin < reqMargin) {
                mMarginRejected += 1;
                continue;
              }
              if (reqMargin > mMaxMarginUsed) mMaxMarginUsed = reqMargin;
              const units = computePositionUnits(mId, lot, isCent, realEntryPx);
              lastTradedSetupKey = Number(m1Eval.activeSetup.setupKey || 0);
              pendingSetup = null;
              const btHardTpDist = Number(slSettings?.trailDistance || 0) * getHardTpMultiplier(mId);
              const btTp = btSrPlan?.ok
                ? btSrPlan.takeProfit
                : (btHardTpDist > 0
                  ? Number((m1Eval.signal === 'BUY' ? (realEntryPx + btHardTpDist) : (realEntryPx - btHardTpDist)).toFixed(spec.decimals))
                  : 0);
              openPos = {
                marketId: mId,
                side: m1Eval.signal,
                lot,
                marginUsed: reqMargin,
                units,
                entryPrice: Number(realEntryPx.toFixed(spec.decimals)),
                srManaged: Boolean(btSrPlan?.ok),
                initialStopLoss: initSl.stopLoss,
                stopLoss: initSl.stopLoss,
                takeProfit: btTp,
                mfePoints: 0,
                slTrailCount: 0,
                trailingActivated: false,
                breakEvenActivated: false,
                openBarIdx: idx,
                openedAt: barTime
              };
              // เคลียร์ Stop Order เก่าก่อนสร้างใหม่ทุกครั้งที่เปิดออเดอร์ใหม่ใน Backtest เพื่อซิงค์กับ Live 100% (v2.201.0 [RULE-28])
              pendingReverseOrder = null;
              if (this.isSlReverseOn()) pendingReverseOrder = computeSlZoneReverseSetup({
                side: openPos.side,
                stopLoss: openPos.stopLoss,
                lot: openPos.lot,
                marketId: mId,
                brokerCap: curCap,
                slSettings,
                decimals: spec.decimals, atrM1: curAtrM1
              });
            }
          }
        }
      }
      if (tickSourceInfo.tickCount === 0) {
        tickSourceInfo.tickCount = valid.length * 8;
      }
      tickSourceByMarket[mId] = tickSourceInfo;
      held.m1 = false;
      addStats({ bars: valid.length, trades: mWins + mLosses, wins: mWins, losses: mLosses, pnlUsd: mPnl, recoveryCloses: mRecoveryCloses, htfFiltered: mHtfFiltered, aiVetoBlocked: mAiVetoBlocked, marginRejected: mMarginRejected, stopOuts: mStopOuts, maxMarginUsed: Number(mMaxMarginUsed.toFixed(2)), tickSource: tickSourceInfo.source, tickCount: tickSourceInfo.tickCount });
    };

    // ตัวจัดคิว: โหลดข้อมูลทุกคู่ก่อน แล้วเดินคู่ที่แท่งถัดไปเก่าที่สุดเสมอ (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
    const running = [];
    for (const mId of targetMarkets) {
      // Auto Brain สลับได้ทั้งกลุ่ม M5 และกินแท่ง M1 จึงเดินสองรอบคู่ขนานบนเส้นเวลาเดียวกัน
      const passes = !autoBrain ? ['all'] : (BREAKOUT_CONFIG.markets.includes(mId) ? ['m5', 'm1'] : ['m1']);
      for (const [i, pass] of passes.entries()) {
        const gen = runMarket.call(this, mId, pass, i === 0);
        const first = await gen.next();
        if (!first.done) running.push({ gen, t: first.value });
      }
    }
    if (totalBars === 0) {
      return { ok: false, error: 'ดึงข้อมูลราคาย้อนหลังไม่ได้ กรุณาตรวจการเชื่อมต่อ MT5 หรืออินเทอร์เน็ตแล้วลองใหม่ / Could not load price history.' };
    }
    while (running.length > 0) {
      let at = 0;
      for (let i = 1; i < running.length; i += 1) if (running[i].t < running[at].t) at = i;
      const step = await running[at].gen.next();
      if (step.done) running.splice(at, 1);
      else running[at].t = step.value;
    }
    reportProgress({ phase: 'DONE', done: totalBars, total: totalBars });

    const wins = closedTrades.filter((t) => t.pnlUsd >= 0).length;
    const losses = closedTrades.length - wins;
    const grossWin = closedTrades.filter((t) => t.pnlUsd > 0).reduce((s, t) => s + t.pnlUsd, 0);
    const grossLoss = Math.abs(closedTrades.filter((t) => t.pnlUsd < 0).reduce((s, t) => s + t.pnlUsd, 0));
    const profitFactor = grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : (grossWin > 0 ? 99 : 0);
    const netPnlUsd = Number((simBalance - startBal).toFixed(2));
    const winRate = closedTrades.length > 0 ? Number(((wins / closedTrades.length) * 100).toFixed(1)) : 0;

    const planUsage = closedTrades.reduce((acc, t) => {
      const k = t.planUsed || TRADING_PLANS.PLAN_A_FRACTALS;
      acc[k] = (acc[k] || 0) + 1;
      return acc;
    }, {});

    // เก็บประวัติเทรดแยกตามคู่เงินสำหรับ Replay กราฟทุกคู่ (กัน slice(-500) ทิ้งคู่แรกๆ เช่น XAUUSD) (15 ธ.ค. 2026 max-nakorn)
    const tradesByMarket = {};
    for (const mId of Object.keys(perMarketStats)) {
      tradesByMarket[mId] = closedTrades.filter((t) => t.marketId === mId).slice(-400);
    }
    const perMarketExportQuota = Math.max(80, Math.floor(600 / Math.max(1, Object.keys(tradesByMarket).length)));
    const balancedExportTrades = Object.values(tradesByMarket)
      .flatMap((list) => list.slice(-perMarketExportQuota))
      .sort((a, b) => String(a.closedAt || '').localeCompare(String(b.closedAt || '')));

    const totalRecoveryCloses = Object.values(perMarketStats).reduce((s, m) => s + Number(m.recoveryCloses || 0), 0);
    const totalHtfFiltered = Object.values(perMarketStats).reduce((s, m) => s + Number(m.htfFiltered || 0), 0);
    const totalAiVetoBlocked = Object.values(perMarketStats).reduce((s, m) => s + Number(m.aiVetoBlocked || 0), 0);
    const totalMarginRejected = Object.values(perMarketStats).reduce((s, m) => s + Number(m.marginRejected || 0), 0);
    const totalStopOuts = Object.values(perMarketStats).reduce((s, m) => s + Number(m.stopOuts || 0), 0);
    const maxMarginUsed = Number(Math.max(0, ...Object.values(perMarketStats).map((m) => Number(m.maxMarginUsed || 0))).toFixed(2));

    // คำนวณสถิติความเสี่ยงมาตรฐาน MT5 (Sharpe, Recovery Factor, Expected Payoff, Consecutive W/L, Drawdown Episodes & Stress Tests) (15 ธ.ค. 2026 ผู้ใช้สั่ง)
    const riskMetrics = computeMt5RiskAnalytics({
      closedTrades,
      equityCurve,
      startBalance: startBal,
      endBalance: simBalance,
      netPnlUsd,
      grossWin,
      grossLoss
    });
    const appPkgVersion = (() => {
      try { return require('../package.json').version || '2.205.0'; } catch { return '2.205.0'; }
    })();
    const summary = {
      ok: true,
      strategyMode: STRATEGY_MODE_M1_ENGULF_BOUNCE,
      strategyVersion: `v${appPkgVersion} (OHLC Full Candles + Multi-Broker Specs + Realistic Slippage + Forex 2.1x TP)`,
      adaptiveDailyLogic: true,
      multiPosition: false,
      timeframe: timeframeUsed,
      approximate,
      markets: targetMarkets,
      gateCounts,
      days: cleanDays,
      totalBars,
      totalTicksSimulated,
      tickSourceByMarket,
      dateRange: earliestBarTime && latestBarTime ? `${earliestBarTime.slice(0, 10)} → ${latestBarTime.slice(0, 10)}` : `${cleanDays}D`,
      fractalPeriod: cleanPeriod,
      backtestLot: cleanBacktestLot,
      backtestBalance: startBal,
      backtestLeverage: cleanLeverage,
      stopOutLevelPct: cleanStopOutPct,
      maxMarginUsed,
      marginRejectedCount: totalMarginRejected,
      stopOutCount: totalStopOuts,
      minLot: Number(cleanMinLot.toFixed(2)),
      maxLot: Number(cleanMaxLot.toFixed(2)),
      startBalance: Number(startBal.toFixed(2)),
      endBalance: Number(simBalance.toFixed(2)),
      netPnlUsd,
      totalTrades: closedTrades.length,
      wins,
      losses,
      winRate,
      profitFactor,
      maxDrawdownPct: Number(Math.max(maxDrawdownPct, riskMetrics.maxDrawdownPct).toFixed(2)),
      maxDrawdownUsd: riskMetrics.maxDrawdownUsd,
      riskMetrics,
      recoveryCloses: totalRecoveryCloses,
      htfFiltered: totalHtfFiltered,
      aiVetoBlocked: totalAiVetoBlocked,
      planUsage,
      perMarketStats,
      equityCurve: equityCurve.slice(-500),
      recentTrades: balancedExportTrades.slice(-20).reverse(),
      exportTrades: balancedExportTrades,
      ranAt: new Date().toISOString()
    };
    this.ledger.lastBacktest7d = summary;
    await this.saveLedger();
    // แนบแท่งเทียนและรายการเทรดครบทุกไม้สำหรับ Replay บนกราฟ, Export CSV ครบ 100% และการออก Report กราฟ HTML (15 ธ.ค. 2026 ผู้ใช้สั่ง)
    const fullExportTrades = [...closedTrades].sort((a, b) => String(a.closedAt || '').localeCompare(String(b.closedAt || '')));
    return {
      ...summary,
      exportTrades: fullExportTrades,
      candlesByMarket: replayCandlesByMarket,
      tradesByMarket
    };
  }
}

/**
 * แปลงชื่อ Symbol ของ MT5 จากทุกโบรกเกอร์ (เช่น XAUUSDm, XAUUSDc, GOLD, EURUSD.a) ให้เป็น marketId มาตรฐาน (15 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function normalizeMt5SymbolToMarketId(symbol = '') {
  const raw = String(symbol || '').trim().toUpperCase();
  if (!raw) return 'XAUUSD';
  if (TRADING_MARKETS[raw]) return raw;
  const cleaned = raw.replace(/[^A-Z0-9]/g, '');
  if (cleaned.startsWith('GOLD') || cleaned.startsWith('XAUUSD')) return 'XAUUSD';
  for (const mId of Object.keys(TRADING_MARKETS)) {
    if (cleaned.startsWith(mId)) return mId;
  }
  return raw;
}

/**
 * ประเมิน AI Direction Veto Gate: หาก AI มั่นใจ >= minConfidence ว่าสวนทางกับสัญญาณ M1 ให้บล็อกไม้เพื่อลดโอกาสโดน SL (15 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
/**
 * จำลองการวิเคราะห์ของ AI Direction Veto ใน Backtest ให้ใกล้เคียง Live Trading จริง (v2.202.0 [RULE-28])
 * วิเคราะห์จาก 3 ปัจจัย: RSI-14 Exhaustion, EMA20/EMA50 Momentum Conflict และ AI Brain Memory
 */
/**
 * รูปแบบที่ขาดทุนเรื้อรัง (คู่เงิน + แผน + ช่วงเวลา ICT จากตาราง agent_brain_buckets: trades, win_rate, net_pnl_usd, updated_at) → พัก 7 วัน
 * ปัญหาเดิม: Quarantine ปลดเองใน 60 นาที และด่าน Win Rate ถูกข้ามได้ด้วย High Confidence ทำให้ XAUUSD Session Sweep แพ้ 42 ไม้ (ชนะ 17%) แล้วยังเทรดต่อ
 * ครบ 7 วันโดยไม่มีไม้ใหม่จะได้ลองอีกครั้ง ถ้าแพ้อีก updatedAt จะใหม่และพักต่อ (17 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17, RULE-28]
 */
const CHRONIC_LOSS_RULE = { minTrades: 20, maxWinRate: 35, restMs: 7 * 24 * 60 * 60_000 };
function isChronicLosingBucket(bucket, nowMs = Date.now()) {
  if (!bucket) return false;
  if (Number(bucket.trades || 0) < CHRONIC_LOSS_RULE.minTrades) return false;
  if (!(Number(bucket.winRate ?? 50) < CHRONIC_LOSS_RULE.maxWinRate)) return false;
  if (!(Number(bucket.netPnlUsd || 0) < 0)) return false;
  const raw = bucket.updatedAt;
  const updatedMs = typeof raw === 'number' ? raw : Date.parse(raw || '');
  return !Number.isFinite(updatedMs) || (nowMs - updatedMs) < CHRONIC_LOSS_RULE.restMs;
}

function evaluateAiDirectionVeto({ signal = 'HOLD', aiData = null, minConfidence = 70 } = {}) {
  const sig = String(signal || 'HOLD').toUpperCase();
  if (sig !== 'BUY' && sig !== 'SELL') return { blocked: false, aiAligned: false, reasonTh: '' };
  const aiSig = String(aiData?.aiSignal || 'HOLD').toUpperCase();
  const aiConf = Number(aiData?.aiConfidence || 0);
  if ((aiSig === 'BUY' || aiSig === 'SELL') && aiConf >= minConfidence) {
    if (aiSig !== sig) {
      return {
        blocked: true,
        aiAligned: false,
        reasonTh: `🤖 AI Veto บล็อกไม้ ${sig}: AI มั่นใจ ${aiConf}% ว่าควร ${aiSig}`
      };
    }
    return { blocked: false, aiAligned: true, reasonTh: `🤖 AI เห็นตรงกัน (${aiSig} ${aiConf}%)` };
  }
  return { blocked: false, aiAligned: false, reasonTh: '' };
}

/**
 * บันทึก Shared AI Analysis Cache ลงไฟล์ ~/.telmenty/ai-analysis-cache.json เพื่อใช้ร่วมกันและประหยัด Token [RULE-19] (15 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
AutoTradingEngine.prototype.saveSharedAiAnalysisCacheFile = function saveSharedAiAnalysisCacheFile() {
  try {
    const cacheDir = this.dataDir || path.join(os.homedir(), '.telmenty');
    if (!fsSync.existsSync(cacheDir)) fsSync.mkdirSync(cacheDir, { recursive: true });
    const cachePath = path.join(cacheDir, 'ai-analysis-cache.json');
    const payload = {
      updatedAt: new Date().toISOString(),
      ttlMs: 300_000,
      entries: this.aiDisplay || {}
    };
    fsSync.writeFileSync(cachePath, JSON.stringify(payload, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
};

/**
 * Sync + Auto-Adopt + Closed-Position Auto-Reconcile ออเดอร์จริงจาก MT5 เข้าสู่ Local Ledger เพื่อให้ออเดอร์จริงตรงกับ UI 100% (15 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function syncLiveMt5PositionsToLedger({ openPositions = [], liveMt5Positions = [], isCent = false } = {}) {
  const liveList = Array.isArray(liveMt5Positions) ? liveMt5Positions : [];
  const liveByTicket = new Map(liveList.map((mp) => [Number(mp.ticket), mp]));
  const existingTickets = new Set();
  const kept = [];
  const removedPositions = [];
  let adoptedCount = 0;

  for (const rawPos of (Array.isArray(openPositions) ? openPositions : [])) {
    const pos = { ...rawPos };
    if (pos?.mt5Ticket) {
      const t = Number(pos.mt5Ticket);
      const mp = liveByTicket.get(t);
      if (!mp) {
        // ออเดอร์นี้ถูกปิดไปแล้วใน MT5 (ปิดมือหรือโดน SL/TP) -> ตัดออกจาก openPositions อัตโนมัติไม่ให้ค้างบน UI
        removedPositions.push(pos);
        continue;
      }
      existingTickets.add(t);
      delete pos.mt5MissingSince;
      if (Number.isFinite(Number(mp.profit))) pos.mt5Profit = Number(mp.profit);
      if (Number(mp.sl) > 0) pos.stopLoss = Number(mp.sl);
      if (Number(mp.tp) > 0) pos.takeProfit = Number(mp.tp);
    }
    kept.push(pos);
  }

  for (const mp of liveList) {
    const ticket = Number(mp.ticket);
    if (!Number.isFinite(ticket) || ticket <= 0 || existingTickets.has(ticket)) continue;
    const marketId = normalizeMt5SymbolToMarketId(mp.symbol);
    const lot = Number(mp.volume || 0.01);
    const side = String(mp.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
    const entryPrice = Number(mp.priceOpen || 0);
    const sl = Number(mp.sl || 0);
    const tp = Number(mp.tp || 0);
    kept.push({
      id: `MT5_${ticket}`,
      mt5Ticket: ticket,
      mt5Symbol: String(mp.symbol || marketId),
      marketId,
      side,
      lot,
      units: computePositionUnits(marketId, lot, isCent),
      entryPrice,
      initialStopLoss: sl,
      stopLoss: sl,
      takeProfit: tp,
      mt5Profit: Number(mp.profit || 0),
      planUsed: M1_ENGULF_BOUNCE_PLAN_ID,
      adoptedFromMt5: true,
      slTrailCount: 0,
      trailingActivated: false,
      breakEvenActivated: false,
      openedAt: new Date().toISOString()
    });
    existingTickets.add(ticket);
    adoptedCount += 1;
  }

  return { openPositions: kept, adoptedCount, removedPositions };
}

function escapeBtHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/**
 * สร้างกราฟแท่งเทียน SVG พร้อมจุดเปิด-ปิด Order (BUY/SELL/TRAIL/SL/RECOVERY) แบบ Zero-CDN สำหรับฝังในรายงาน HTML Backtest (15 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function buildBacktestMarketChartSvg(marketId, candles = [], trades = []) {
  if (!Array.isArray(candles) || candles.length < 2) {
    return `<div style="color:var(--muted);padding:14px;">ไม่มีข้อมูลแท่งเทียนสำหรับกราฟ ${escapeBtHtml(marketId)}</div>`;
  }
  const maxBars = 120;
  const startOffset = Math.max(0, candles.length - maxBars);
  const viewCandles = candles.slice(startOffset);
  const svgW = 920;
  const svgH = 260;
  const padL = 16;
  const padR = 68;
  const padT = 18;
  const padB = 22;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of viewCandles) {
    if (Number(c.low) < minP) minP = Number(c.low);
    if (Number(c.high) > maxP) maxP = Number(c.high);
  }
  const span = Math.max(maxP - minP, 1e-6);
  const stepX = plotW / viewCandles.length;
  const bodyW = Math.max(2, Math.min(8, stepX * 0.65));
  const yOf = (p) => padT + ((maxP - Number(p)) / span) * plotH;

  const barsSvg = viewCandles.map((c, i) => {
    const cx = padL + i * stepX + stepX / 2;
    const isUp = Number(c.close) >= Number(c.open);
    const col = isUp ? '#34d399' : '#f87171';
    const yH = yOf(c.high);
    const yL = yOf(c.low);
    const yO = yOf(c.open);
    const yC = yOf(c.close);
    const top = Math.min(yO, yC);
    const h = Math.max(1.2, Math.abs(yC - yO));
    return `<line x1="${cx.toFixed(1)}" y1="${yH.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yL.toFixed(1)}" stroke="${col}" stroke-width="1" />`
      + `<rect x="${(cx - bodyW / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${h.toFixed(1)}" fill="${col}" />`;
  }).join('');

  const markersSvg = (Array.isArray(trades) ? trades : []).map((t) => {
    const oIdx = Number(t.openBarIdx) - startOffset;
    const cIdx = Number(t.closeBarIdx) - startOffset;
    let out = '';
    if (oIdx >= 0 && oIdx < viewCandles.length) {
      const ox = padL + oIdx * stepX + stepX / 2;
      const oy = yOf(t.entryPrice);
      const isBuy = t.side === 'BUY';
      const col = isBuy ? '#38bdf8' : '#fb923c';
      const pts = isBuy
        ? `${ox.toFixed(1)},${(oy - 5).toFixed(1)} ${(ox - 4).toFixed(1)},${(oy + 3).toFixed(1)} ${(ox + 4).toFixed(1)},${(oy + 3).toFixed(1)}`
        : `${ox.toFixed(1)},${(oy + 5).toFixed(1)} ${(ox - 4).toFixed(1)},${(oy - 3).toFixed(1)} ${(ox + 4).toFixed(1)},${(oy - 3).toFixed(1)}`;
      out += `<polygon points="${pts}" fill="${col}"><title>${escapeBtHtml(t.side)} @ ${escapeBtHtml(t.entryPrice)}</title></polygon>`;
    }
    if (cIdx >= 0 && cIdx < viewCandles.length) {
      const cx = padL + cIdx * stepX + stepX / 2;
      const cy = yOf(t.exitPrice);
      const col = t.closeReason === 'RECOVERY_BREAKEVEN_CLOSE' ? '#c084fc' : (Number(t.pnlUsd) >= 0 ? '#34d399' : '#ef4444');
      out += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.5" fill="${col}" stroke="#0b1020" stroke-width="1"><title>${escapeBtHtml(t.closeReason)} (${Number(t.pnlUsd) >= 0 ? '+' : ''}${Number(t.pnlUsd || 0).toFixed(2)})</title></circle>`;
    }
    return out;
  }).join('');

  const dec = (TRADING_MARKETS[marketId]?.decimals ?? 2);
  return `<svg viewBox="0 0 ${svgW} ${svgH}" style="width:100%;max-height:280px;background:var(--alt);border-radius:10px;">
    <line x1="${padL}" y1="${padT}" x2="${svgW - padR}" y2="${padT}" stroke="var(--border)" stroke-dasharray="3 3" />
    <line x1="${padL}" y1="${(padT + plotH / 2).toFixed(1)}" x2="${svgW - padR}" y2="${(padT + plotH / 2).toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3" />
    <line x1="${padL}" y1="${(padT + plotH).toFixed(1)}" x2="${svgW - padR}" y2="${(padT + plotH).toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3" />
    <text x="${svgW - padR + 6}" y="${padT + 4}" fill="var(--muted)" font-size="10">${maxP.toFixed(dec)}</text>
    <text x="${svgW - padR + 6}" y="${(padT + plotH / 2 + 4).toFixed(1)}" fill="var(--muted)" font-size="10">${((maxP + minP) / 2).toFixed(dec)}</text>
    <text x="${svgW - padR + 6}" y="${(padT + plotH + 4).toFixed(1)}" fill="var(--muted)" font-size="10">${minP.toFixed(dec)}</text>
    ${barsSvg}
    ${markersSvg}
  </svg>`;
}

/**
 * สร้างเอกสารรายงาน Backtest ฉบับสมบูรณ์แบบ MT5 Strategy Tester (HTML 2 ภาษา TH/EN, Dark/Light, SVG Equity Curve, Zero CDN)
 * เพื่อให้นำไปแสดงผลหรือส่งต่อให้ผู้ตรวจสอบดูจุดเปิด-ปิด Order ได้ทันที (14 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function formatBacktestToHtml(report = {}) {
  const trades = Array.isArray(report.exportTrades) ? report.exportTrades : (Array.isArray(report.recentTrades) ? report.recentTrades : []);
  const curve = Array.isArray(report.equityCurve) && report.equityCurve.length > 1
    ? report.equityCurve
    : [{ idx: 0, balance: Number(report.startBalance || 10000) }, { idx: 1, balance: Number(report.endBalance || report.startBalance || 10000) }];
  const minB = Math.min(...curve.map((p) => Number(p.balance)));
  const maxB = Math.max(...curve.map((p) => Number(p.balance)));
  const spanB = Math.max(maxB - minB, 1);
  const svgW = 860;
  const svgH = 180;
  // เตรียมข้อมูล MT5 Risk Analytics, Peak/Trough Callouts และ Underwater Drawdown Chart (Zero-CDN SVG) (15 ธ.ค. 2026 ผู้ใช้สั่ง [RULE-9])
  const rm = report.riskMetrics || computeMt5RiskAnalytics({
    closedTrades: trades,
    equityCurve: curve,
    startBalance: Number(report.startBalance || 1000),
    endBalance: Number(report.endBalance || report.startBalance || 1000),
    netPnlUsd: Number(report.netPnlUsd || 0),
    grossWin: trades.filter((t) => Number(t.pnlUsd) > 0).reduce((s, t) => s + Number(t.pnlUsd), 0),
    grossLoss: Math.abs(trades.filter((t) => Number(t.pnlUsd) < 0).reduce((s, t) => s + Number(t.pnlUsd), 0))
  });
  const padL = 62;
  const padR = 16;
  const padT = 18;
  const padB = 22;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const xOf = (i) => curve.length > 1 ? padL + (i / (curve.length - 1)) * plotW : padL;
  const yOf = (b) => padT + ((maxB - Number(b)) / spanB) * plotH;
  const pts = curve.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.balance).toFixed(1)}`).join(' ');
  const eqAreaPts = `${xOf(0).toFixed(1)},${(padT + plotH).toFixed(1)} ${pts} ${xOf(curve.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)}`;
  const eqGridLines = [0, 0.25, 0.5, 0.75, 1].map((r) => {
    const val = maxB - spanB * r;
    const y = padT + plotH * r;
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${svgW - padR}" y2="${y.toFixed(1)}" stroke="rgba(148,163,184,0.16)" stroke-dasharray="3,3" />
      <text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="#93a4c3" font-size="10">$${val.toFixed(2)}</text>`;
  }).join('');
  // คำนวณ Underwater Drawdown (%) ต่อจุดบนกราฟ
  let runPeak = Number(curve[0]?.balance || report.startBalance || 1);
  let maxDdVal = 0;
  let maxDdPeakIdx = 0;
  let maxDdTroughIdx = 0;
  let curPeakIdx = 0;
  const ddSeries = curve.map((p, i) => {
    const b = Number(p.balance);
    if (b >= runPeak) { runPeak = b; curPeakIdx = i; }
    const ddPct = runPeak > 0 ? ((runPeak - b) / runPeak) * 100 : 0;
    if (ddPct > maxDdVal) { maxDdVal = ddPct; maxDdPeakIdx = curPeakIdx; maxDdTroughIdx = i; }
    return { idx: i, ddPct, balance: b, peak: runPeak };
  });
  const maxDdScale = Math.max(5, Math.ceil(maxDdVal * 1.15));
  const ddSvgH = 95;
  const ddPlotH = ddSvgH - 24;
  const ddPts = ddSeries.map((d, i) => `${xOf(i).toFixed(1)},${(10 + (d.ddPct / maxDdScale) * ddPlotH).toFixed(1)}`).join(' ');
  const ddAreaPts = `${xOf(0).toFixed(1)},10 ${ddPts} ${xOf(ddSeries.length - 1).toFixed(1)},10`;
  const ddPeakX = xOf(maxDdPeakIdx);
  const ddPeakY = yOf(curve[maxDdPeakIdx]?.balance ?? maxB);
  const ddTroughX = xOf(maxDdTroughIdx);
  const ddTroughY = yOf(curve[maxDdTroughIdx]?.balance ?? minB);
  const ddZoneHtml = maxDdVal > 0 ? `
    <rect x="${Math.min(ddPeakX, ddTroughX).toFixed(1)}" y="${padT}" width="${Math.max(4, Math.abs(ddTroughX - ddPeakX)).toFixed(1)}" height="${plotH}" fill="rgba(248,113,113,0.14)" />
    <circle cx="${ddPeakX.toFixed(1)}" cy="${ddPeakY.toFixed(1)}" r="4" fill="#34d399" />
    <circle cx="${ddTroughX.toFixed(1)}" cy="${ddTroughY.toFixed(1)}" r="4.5" fill="#f87171" />
    <text x="${Math.min(svgW - 210, Math.max(padL + 6, ddTroughX - 60)).toFixed(1)}" y="${Math.max(padT + 14, ddTroughY - 8).toFixed(1)}" fill="#fca5a5" font-size="10.5" font-weight="700">Max DD: -$${Number(rm.maxDrawdownUsd || 0).toFixed(2)} (-${Number(rm.maxDrawdownPct || maxDdVal).toFixed(2)}%)</text>` : '';
  const ddEpisodeRows = (rm.drawdownEpisodes || []).map((ep, idx) => `
    <tr>
      <td>#${idx + 1}</td>
      <td>$${Number(ep.peakBalance).toFixed(2)}</td>
      <td style="color:#f87171;font-weight:700;">$${Number(ep.troughBalance).toFixed(2)}</td>
      <td style="color:#f87171;font-weight:700;">-$${Number(ep.dropUsd).toFixed(2)} (-${Number(ep.dropPct).toFixed(2)}%)</td>
      <td style="color:${ep.recovered ? '#34d399' : '#fbbf24'};font-weight:600;">${ep.recovered ? `+$${Number(ep.recoveryGainUsd).toFixed(2)} (ฟื้นถึง $${Number(ep.recoveredBalance).toFixed(2)})` : 'ยังไม่ฟื้นเต็มยอด'}</td>
      <td>${ep.durationTrades} ไม้</td>
    </tr>`).join('') || '<tr><td colspan="6" style="color:var(--muted);text-align:center;">ไม่มีช่วง Drawdown ที่มีนัยสำคัญ</td></tr>';
  const stressRows = (rm.stressTests || []).map((st) => `
    <tr>
      <td><strong>${escapeBtHtml(st.label)}</strong></td>
      <td>${escapeBtHtml(st.multiplier)}x</td>
      <td style="color:#fbbf24;">-$${Number(st.extraCostUsd).toFixed(2)}</td>
      <td style="color:${Number(st.projectedNetPnlUsd) >= 0 ? '#34d399' : '#f87171'};font-weight:700;">${Number(st.projectedNetPnlUsd) >= 0 ? '+' : ''}$${Number(st.projectedNetPnlUsd).toFixed(2)}</td>
      <td>${Number(st.projectedProfitFactor).toFixed(2)}</td>
      <td style="color:${st.survived ? '#34d399' : '#f87171'};font-weight:700;">${st.survived ? 'PASS (รอด)' : 'RISK (เสี่ยง)'}</td>
    </tr>`).join('');
  const marketRows = Object.entries(report.perMarketStats || {}).map(([m, s]) => `
    <tr>
      <td><strong>${escapeBtHtml(m)}</strong></td>
      <td>${Number(s.bars || 0)}</td>
      <td>${Number(s.trades || 0)}</td>
      <td>${Number(s.wins || 0)} / ${Number(s.losses || 0)}</td>
      <td style="color:${Number(s.pnlUsd) >= 0 ? '#34d399' : '#f87171'};font-weight:700;">${Number(s.pnlUsd) >= 0 ? '+' : ''}${Number(s.pnlUsd || 0).toFixed(2)}</td>
    </tr>`).join('');
  const tradeRows = trades.map((t, i) => `
    <tr>
      <td>${i + 1}</td>
      <td>${escapeBtHtml(t.marketId)}</td>
      <td style="color:${t.side === 'BUY' ? '#38bdf8' : '#f87171'};font-weight:700;">${escapeBtHtml(t.side)}</td>
      <td>${Number(t.lot || 0).toFixed(2)}</td>
      <td>${escapeBtHtml(t.entryPrice)}</td>
      <td>${escapeBtHtml(t.stopLoss ?? '-')}</td>
      <td>${escapeBtHtml(t.exitPrice)}</td>
      <td style="color:${Number(t.pnlUsd) >= 0 ? '#34d399' : '#f87171'};font-weight:700;">${Number(t.pnlUsd) >= 0 ? '+' : ''}${Number(t.pnlUsd || 0).toFixed(2)}</td>
      <td>${escapeBtHtml(t.closeReason)}</td>
      <td>${escapeBtHtml(String(t.openedAt || '').replace('T', ' ').slice(0, 19))}</td>
      <td>${escapeBtHtml(String(t.closedAt || '').replace('T', ' ').slice(0, 19))}</td>
    </tr>`).join('');

  const chartMarkets = Object.keys(report.candlesByMarket || {});
  const marketChartTabs = chartMarkets.map((m, idx) =>
    `<button type="button" class="tab-btn" onclick="showChartTab('${escapeBtHtml(m)}')" style="${idx === 0 ? 'border-color:var(--acc);color:var(--acc);' : ''}" data-tab="${escapeBtHtml(m)}">${escapeBtHtml(m)}</button>`
  ).join(' ');
  const marketChartPanels = chartMarkets.map((m, idx) => `
    <div class="chart-panel" data-panel="${escapeBtHtml(m)}" style="display:${idx === 0 ? 'block' : 'none'};">
      <div style="font-size:12px;color:var(--muted);margin-bottom:6px;">
        <span class="lang-th">กราฟแท่งเทียน ${escapeBtHtml(m)} (120 แท่งล่าสุด) • ▲ BUY (ฟ้า) • ▼ SELL (ส้ม) • ● ปิดกำไร (เขียว) • ● Recovery (ม่วง) • ● SL (แดง)</span>
        <span class="lang-en">${escapeBtHtml(m)} Candlestick Chart (Last 120 bars) • ▲ BUY • ▼ SELL • ● Profit • ● Recovery • ● SL</span>
      </div>
      ${buildBacktestMarketChartSvg(m, report.candlesByMarket[m], (report.tradesByMarket || {})[m] || [])}
    </div>`).join('');

  return `<!DOCTYPE html>
<html lang="th" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <title>Telmenty Strategy Tester Report (${escapeBtHtml(report.days || 7)}D)</title>
  <style>
    :root { --bg:#0b1020; --card:#121a2f; --alt:#18233f; --text:#e6edf8; --muted:#93a4c3; --border:#243356; --ok:#34d399; --bad:#f87171; --acc:#38bdf8; }
    [data-theme="light"] { --bg:#f4f7fb; --card:#fff; --alt:#eef3fb; --text:#0f172a; --muted:#475569; --border:#cbd5e1; --ok:#059669; --bad:#dc2626; --acc:#0284c7; }
    body { margin:0; font-family:"Segoe UI","Noto Sans Thai",system-ui,sans-serif; background:var(--bg); color:var(--text); }
    .wrap { max-width:1160px; margin:0 auto; padding:24px; }
    header, section, .kpi { background:var(--card); border:1px solid var(--border); border-radius:14px; }
    header { display:flex; justify-content:space-between; align-items:center; padding:20px 24px; margin-bottom:20px; }
    button { cursor:pointer; background:var(--alt); color:var(--text); border:1px solid var(--border); border-radius:8px; padding:7px 12px; font-weight:600; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:12px; margin-bottom:20px; }
    .kpi { padding:14px 16px; }
    .kpi .l { color:var(--muted); font-size:12px; }
    .kpi .v { font-size:20px; font-weight:700; margin-top:4px; }
    section { padding:18px 20px; margin-bottom:18px; overflow-x:auto; }
    table { width:100%; border-collapse:collapse; font-size:12.5px; }
    th, td { padding:8px 10px; border-bottom:1px solid var(--border); text-align:left; white-space:nowrap; }
    th { background:var(--alt); }
    .lang-en { display:none; }
    [data-lang="en"] .lang-th { display:none; }
    [data-lang="en"] .lang-en { display:inline; }
  </style>
</head>
<body data-lang="th">
  <div class="wrap">
    <header>
      <div>
        <h2 style="margin:0;">Telmenty Strategy Tester Report — ${escapeBtHtml(report.strategyMode || 'M1_ENGULF_BOUNCE')}</h2>
        <div style="color:var(--muted);font-size:13px;">${escapeBtHtml(report.strategyVersion || 'v2.186.0')} • ${escapeBtHtml(report.days || 7)}D • ${escapeBtHtml(report.timeframe || 'M1')} • ${escapeBtHtml(report.dateRange || '')}</div>
      </div>
      <div style="display:flex;gap:8px;">
        <button type="button" onclick="document.body.dataset.lang=document.body.dataset.lang==='th'?'en':'th'">TH / EN</button>
        <button type="button" onclick="document.documentElement.dataset.theme=document.documentElement.dataset.theme==='dark'?'light':'dark'">Theme</button>
      </div>
    </header>
    <div class="grid">
      <div class="kpi"><div class="l"><span class="lang-th">ทุนเริ่มต้น / Leverage</span><span class="lang-en">Deposit / Leverage</span></div><div class="v">$${Number(report.startBalance || 0).toFixed(2)} • 1:${Number(report.backtestLeverage || 500)}</div></div>
      <div class="kpi"><div class="l"><span class="lang-th">กำไร/ขาดทุนสุทธิ</span><span class="lang-en">Total Net Profit</span></div><div class="v" style="color:${Number(report.netPnlUsd) >= 0 ? 'var(--ok)' : 'var(--bad)'};">${Number(report.netPnlUsd) >= 0 ? '+' : ''}$${Number(report.netPnlUsd || 0).toFixed(2)}</div></div>
      <div class="kpi"><div class="l">Winrate</div><div class="v">${Number(report.winRate || 0)}% (${Number(report.wins || 0)}W/${Number(report.losses || 0)}L)</div></div>
      <div class="kpi"><div class="l">Profit Factor</div><div class="v">${Number(report.profitFactor || 0)}</div></div>
      <div class="kpi"><div class="l">Max Drawdown</div><div class="v">${Number(report.maxDrawdownPct || 0)}%</div></div>
      <div class="kpi"><div class="l"><span class="lang-th">จำนวนไม้ทั้งหมด</span><span class="lang-en">Total Trades</span></div><div class="v">${Number(report.totalTrades || 0)}</div></div>
      <div class="kpi"><div class="l"><span class="lang-th">Margin สูงสุด / ไม่พอ</span><span class="lang-en">Max Margin / Rejected</span></div><div class="v">$${Number(report.maxMarginUsed || 0).toFixed(2)} / ${Number(report.marginRejectedCount || 0)}</div></div>
      <div class="kpi"><div class="l"><span class="lang-th">ล้างพอร์ต (Stop-Out)</span><span class="lang-en">Margin Stop-Out</span></div><div class="v" style="color:${Number(report.stopOutCount || 0) > 0 ? 'var(--bad)' : 'var(--ok)'};">${Number(report.stopOutCount || 0)}</div></div>
      <div class="kpi"><div class="l"><span class="lang-th">ปิดเอาทุนคืน (Recovery)</span><span class="lang-en">Recovery Closes</span></div><div class="v" style="color:#c084fc;">${Number(report.recoveryCloses || 0)}</div></div>
      <div class="kpi"><div class="l"><span class="lang-th">กรองสวนเทรนด์ (HTF)</span><span class="lang-en">HTF Filtered</span></div><div class="v">${Number(report.htfFiltered || 0)}</div></div>
      <div class="kpi"><div class="l"><span class="lang-th">AI Veto บล็อกสวนทาง</span><span class="lang-en">AI Veto Blocked</span></div><div class="v" style="color:#fb923c;">${Number(report.aiVetoBlocked || 0)}</div></div>
    </div>
    <section>
      <h3 style="margin-top:0;"><span class="lang-th">กราฟกำไร-ขาดทุน &amp; Drawdown แบบ MT5 (Start $${Number(report.startBalance || 0).toFixed(2)} → End $${Number(report.endBalance || 0).toFixed(2)} | Peak $${maxB.toFixed(2)} | Low $${minB.toFixed(2)})</span><span class="lang-en">MT5 Balance/Equity &amp; Underwater Drawdown Curve ($${minB.toFixed(2)} – $${maxB.toFixed(2)})</span></h3>
      <svg viewBox="0 0 ${svgW} ${svgH}" style="width:100%;max-height:220px;background:var(--alt);border-radius:10px;display:block;">
        ${eqGridLines}
        <polygon fill="rgba(56,189,248,0.12)" points="${eqAreaPts}" />
        <polyline fill="none" stroke="var(--acc)" stroke-width="2.4" points="${pts}" />
        ${ddZoneHtml}
      </svg>
      <div style="font-size:11.5px;color:var(--muted);margin:8px 0 4px;"><span class="lang-th">กราฟ Underwater Drawdown (%) — แสดงระดับการย่อตัวจากยอด Peak สูงสุดในแต่ละช่วง</span><span class="lang-en">Underwater Drawdown (%) from Running Peak</span></div>
      <svg viewBox="0 0 ${svgW} ${ddSvgH}" style="width:100%;max-height:105px;background:var(--alt);border-radius:10px;display:block;">
        <line x1="${padL}" y1="10" x2="${svgW - padR}" y2="10" stroke="rgba(148,163,184,0.25)" />
        <text x="${padL - 6}" y="14" text-anchor="end" fill="#93a4c3" font-size="10">0%</text>
        <text x="${padL - 6}" y="${(10 + ddPlotH).toFixed(1)}" text-anchor="end" fill="#f87171" font-size="10">-${maxDdScale.toFixed(0)}%</text>
        <polygon fill="rgba(248,113,113,0.25)" points="${ddAreaPts}" />
        <polyline fill="none" stroke="#f87171" stroke-width="1.8" points="${ddPts}" />
      </svg>
    </section>
    <section>
      <h3 style="margin-top:0;"><span class="lang-th">วิเคราะห์ความเสี่ยงเชิงลึก &amp; Stress Test (มาตรฐาน MT5)</span><span class="lang-en">MT5 Risk Analytics &amp; Stress Test Suite</span></h3>
      <div class="grid" style="margin-bottom:14px;">
        <div class="kpi"><div class="l">Max Drawdown ($ / %)</div><div class="v" style="color:var(--bad);">-$${Number(rm.maxDrawdownUsd || 0).toFixed(2)} (${Number(rm.maxDrawdownPct || report.maxDrawdownPct || 0).toFixed(2)}%)</div></div>
        <div class="kpi"><div class="l">Sharpe Ratio</div><div class="v">${Number(rm.sharpeRatio || 0).toFixed(2)}</div></div>
        <div class="kpi"><div class="l">Recovery Factor</div><div class="v">${Number(rm.recoveryFactor || 0).toFixed(2)}</div></div>
        <div class="kpi"><div class="l">Expected Payoff</div><div class="v" style="color:${Number(rm.expectedPayoff || 0) >= 0 ? 'var(--ok)' : 'var(--bad)'};">$${Number(rm.expectedPayoff || 0).toFixed(2)}/ไม้</div></div>
        <div class="kpi"><div class="l">Avg Win / Avg Loss (R:R)</div><div class="v">+$${Number(rm.avgWinUsd || 0).toFixed(2)} / -$${Number(rm.avgLossUsd || 0).toFixed(2)} (${Number(rm.actualRr || 0).toFixed(2)})</div></div>
        <div class="kpi"><div class="l">Max Consec. Win / Loss</div><div class="v">${Number(rm.maxConsecutiveWins || 0)}W / ${Number(rm.maxConsecutiveLosses || 0)}L</div></div>
      </div>
      <h4 style="margin:10px 0 6px;"><span class="lang-th">Top 5 ช่วง Drawdown หนักสุด (ลงจากยอด Peak เท่าไหร่ → ขึ้นมาเท่าไหร่)</span><span class="lang-en">Top 5 Drawdown Episodes</span></h4>
      <table style="margin-bottom:14px;"><thead><tr><th>#</th><th>ยอดก่อนลง (Peak)</th><th>ต่ำสุด (Trough)</th><th>DD ลงไป ($ / %)</th><th>การฟื้นตัว (Recovery)</th><th>ระยะเวลา</th></tr></thead><tbody>${ddEpisodeRows}</tbody></table>
      <h4 style="margin:10px 0 6px;"><span class="lang-th">Stress Test จำลอง Spread ถ่าง &amp; Slippage หนัก (3 ระดับ)</span><span class="lang-en">Spread &amp; Slippage Stress Test</span></h4>
      <table><thead><tr><th>สภาวะตลาด</th><th>ตัวคูณ Friction</th><th>ต้นทุนเพิ่ม</th><th>กำไรสุทธิคาดการณ์</th><th>Profit Factor</th><th>สถานะความเสี่ยง</th></tr></thead><tbody>${stressRows}</tbody></table>
    </section>
    ${chartMarkets.length > 0 ? `<section>
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
        <h3 style="margin:0;"><span class="lang-th">กราฟแท่งเทียนและจุดเข้า-ออก Order (Zero-CDN SVG)</span><span class="lang-en">Candlestick &amp; Order Entry/Exit Charts (Zero-CDN SVG)</span></h3>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">${marketChartTabs}</div>
      </div>
      ${marketChartPanels}
    </section>` : ''}
    <section>
      <p style="font-size:11.5px;color:var(--muted);"><span class="lang-th">${report.approximate ? '≈ ผลโดยประมาณ: ช่วงนี้ใช้แท่งใหญ่กว่า M1 ซึ่งเป็นแท่งที่ระบบใช้เทรดจริง • ' : ''}ไม่ได้จำลอง: การพักช่วงข่าวแดง, การกักกันชั่วคราวของสมอง AI ณ เวลานั้น และคำตอบของ Cloud AI (ใช้ตัวประเมินในเครื่องแทน)</span><span class="lang-en">${report.approximate ? 'Approximate: this range uses bars larger than the M1 bars used live. ' : ''}Not simulated: news blackout, point-in-time brain quarantine, and Cloud AI replies (a local estimator is used).</span></p>
      <h3 style="margin-top:0;"><span class="lang-th">สรุปผลรายคู่เงิน</span><span class="lang-en">Performance by Market</span></h3>
      <table><thead><tr><th>Market</th><th>Bars</th><th>Trades</th><th>W / L</th><th>Net PnL (USD)</th></tr></thead><tbody>${marketRows}</tbody></table>
    </section>
    <section>
      <h3 style="margin-top:0;"><span class="lang-th">ประวัติเปิด-ปิด Order (${trades.length} ไม้)</span><span class="lang-en">Order History (${trades.length} trades)</span></h3>
      <table><thead><tr><th>#</th><th>Market</th><th>Side</th><th>Lot</th><th>Entry</th><th>Final SL</th><th>Exit</th><th>PnL</th><th>Reason</th><th>Opened</th><th>Closed</th></tr></thead><tbody>${tradeRows}</tbody></table>
    </section>
  </div>
  <script>
    function showChartTab(m) {
      document.querySelectorAll('.chart-panel').forEach(el => { el.style.display = el.dataset.panel === m ? 'block' : 'none'; });
      document.querySelectorAll('.tab-btn').forEach(btn => {
        const active = btn.dataset.tab === m;
        btn.style.borderColor = active ? 'var(--acc)' : 'var(--border)';
        btn.style.color = active ? 'var(--acc)' : 'var(--text)';
      });
    }
  </script>
</body>
</html>`;
}

/**
 * แปลงผล Backtest เป็นสตริง CSV (UTF-8 BOM) พร้อมเปิดใน Excel (2 ธ.ค. ผู้ใช้สั่ง)
 */
function formatBacktestToCsv(report = {}) {
  const lines = [
    `# Telmenty Agent AI Backtest Report (${report.days || 7}D | ${report.timeframe || 'M5'} | ${report.dateRange || '-'})`,
    `# Net P&L,${report.netPnlUsd ?? 0},Winrate,${report.winRate ?? 0}%,PF,${report.profitFactor ?? 0},MaxDD,${report.maxDrawdownPct ?? 0}%`,
    'No,Market,Side,PlanUsed,Lot,EntryPrice,ExitPrice,PnL,CloseReason,OpenedAt,ClosedAt'
  ];
  const trades = Array.isArray(report.exportTrades) ? report.exportTrades : (Array.isArray(report.recentTrades) ? report.recentTrades : []);
  trades.forEach((t, idx) => {
    lines.push([
      idx + 1,
      t.marketId || '',
      t.side || '',
      t.planUsed || '',
      t.lot ?? '',
      t.entryPrice ?? '',
      t.exitPrice ?? '',
      t.pnlUsd ?? '',
      t.closeReason || '',
      t.openedAt || '',
      t.closedAt || ''
    ].join(','));
  });
  return '\uFEFF' + lines.join('\r\n');
}

/**
 * ระบบ SL-Zone Stop-Reverse & Per-Market Loss Recovery Ledger (15 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-17][RULE-19]
 * - วาง SELL_STOP ที่โซน SL ของไม้ BUY (และ BUY_STOP ที่โซน SL ของไม้ SELL) เพื่อเปิดไม้สวนทันทีเมื่อโดน SL
 * - สะสมยอดขาดทุนเฉพาะตลาดนั้นๆ จนกว่าไม้สวนจะได้เงินคืนครบ (รวม spreadBufferUsd) แล้วปิดทันทีเพื่อกันทุน
 * - Safety Cap: จำกัดสูงสุด 3 รอบต่อรอบขาดทุน และใช้ Lot 1.0x เพื่อป้องกันพอร์ตแตก
 */
const SL_RECOVERY_CONFIG = Object.freeze({
  enabled: true,
  maxAttempts: 3,
  lotMultiplier: 1.0,
  spreadBufferUsd: 0.20
});

function computeSlZoneReverseSetup({ side, stopLoss, lot = 0.01, marketId = 'XAUUSD', brokerCap = null, slSettings = null, decimals = 2, atrM1 = 0 } = {}) {
  const slPx = Number(stopLoss || 0);
  if (!(slPx > 0)) return { ok: false, reason: 'INVALID_SL' };
  // โหมด SL อิงแนวรับ-แนวต้าน (ทอง): ไม่เปิดไม้สวนที่ SL เพราะทดสอบแล้วทองแย่ลงเมื่อเปิดสวน (18 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-28]
  if (isSrStopMarket(marketId)) return { ok: false, reason: 'SR_MODE_NO_REVERSE_ON_GOLD' };
  const isBuy = String(side || '').toUpperCase() === 'BUY';
  const reverseSide = isBuy ? 'SELL' : 'BUY';
  const pendingType = isBuy ? 'SELL_STOP' : 'BUY_STOP';
  const cfg = normalizeOrderManagerSlSettings(slSettings || {}, marketId);
  const digits = Math.max(0, Math.min(10, Math.round(Number(brokerCap?.digits ?? decimals ?? 2))));
  const spread = Math.max(0, Number(brokerCap?.spread || 0));
  const pipSize = Math.max(Math.pow(10, -digits), Number(cfg.pipSize || Math.pow(10, -digits)));
  // Breakout Confirmation Buffer (v2.207.0): ขยับ Stop Order ออกไปพ้นแนวรับ/แนวต้านของ SL เพื่อกันไส้เทียนกวาด SL แล้วกลับตัว (Fakeout/Sweep) ทั้ง 6 คู่เงิน (16 ธ.ค. 2026 ผู้ใช้สั่ง)
  const breakoutBuffer = Number(Math.max(Number(atrM1 || 0) * 0.35, spread * 2.5, pipSize * 5).toFixed(digits + 1));
  const triggerPrice = Number((isBuy ? (slPx - breakoutBuffer) : (slPx + breakoutBuffer)).toFixed(digits));
  const revLot = Number(Math.max(0.01, Number(lot || 0.01) * SL_RECOVERY_CONFIG.lotMultiplier).toFixed(2));
  const revSlObj = resolveM1InitialSl({
    marketId,
    side: reverseSide,
    entryPrice: triggerPrice,
    brokerCap,
    slSettings,
    decimals: digits,
    atrM1
  });
  return {
    ok: true,
    reverseSide,
    pendingType,
    triggerPrice,
    breakoutBuffer,
    reverseSl: Number(revSlObj?.stopLoss || 0),
    lot: revLot
  };
}

/**
 * ประเมินการเลื่อนหรือยกเลิก Stop Order (SELL_STOP / BUY_STOP) ตาม SL ใหม่ที่ขยับ (15 ธ.ค. 2026 ผู้ใช้สั่ง)
 * - เผื่อระยะ Slippage + Spread Buffer = Math.max(spread * 1.8, pipSize * 3)
 * - หาก SL ยังติดลบ หรือกันทุนขึ้นนิดหน่อยแต่ยังไม่พ้น Slippage Buffer → สั่ง MOVE_STOP เลื่อน Stop Order ตาม SL ใหม่
 * - หาก SL ล็อกกำไรสุทธิพ้นระยะ Slippage Buffer แล้ว → สั่ง CANCEL_STOP ยกเลิก Stop Order ทันที
 */
function evaluateSlZoneReverseSync({
  pos,
  newSl,
  marketId = 'XAUUSD',
  brokerCap = null,
  slSettings = null,
  decimals = 2,
  atrM1 = 0
} = {}) {
  const slPx = Number(newSl || 0);
  const entryPx = Number(pos?.entryPrice || 0);
  if (!pos || !(slPx > 0) || !(entryPx > 0) || (pos.side !== 'BUY' && pos.side !== 'SELL')) {
    return { action: 'NONE', reason: 'INVALID_INPUT' };
  }
  const cfg = normalizeOrderManagerSlSettings(slSettings || {}, marketId);
  const digits = Math.max(0, Math.min(10, Math.round(Number(brokerCap?.digits ?? decimals ?? 2))));
  const spread = Math.max(0, Number(brokerCap?.spread || 0));
  const pipSize = Math.max(Math.pow(10, -digits), Number(cfg.pipSize || Math.pow(10, -digits)));
  const slippageBuffer = Number(Math.max(spread * 1.8, pipSize * 3).toFixed(digits + 1));

  const isBuy = pos.side === 'BUY';
  const safelyInProfit = isBuy
    ? (slPx >= (entryPx + slippageBuffer))
    : (slPx <= (entryPx - slippageBuffer));

  if (safelyInProfit) {
    return {
      action: 'CANCEL_STOP',
      reason: 'SL_LOCKED_PROFIT_BEYOND_SLIPPAGE',
      slippageBuffer,
      safeThreshold: Number((isBuy ? entryPx + slippageBuffer : entryPx - slippageBuffer).toFixed(digits))
    };
  }

  const revSetup = computeSlZoneReverseSetup({
    side: pos.side,
    stopLoss: slPx,
    lot: pos.lot || 0.01,
    marketId,
    brokerCap,
    slSettings,
    decimals: digits,
    atrM1
  });
  if (!revSetup.ok) {
    return { action: 'NONE', reason: revSetup.reason || 'REV_SETUP_FAILED', slippageBuffer };
  }

  const curPendingTrigger = Number(pos?.slReversePending?.triggerPrice || 0);
  const minMoveStep = Math.max(Math.pow(10, -digits), pipSize * 0.5);
  if (curPendingTrigger > 0 && Math.abs(revSetup.triggerPrice - curPendingTrigger) < minMoveStep) {
    return {
      action: 'KEEP_STOP',
      reason: 'BELOW_MIN_STEP',
      slippageBuffer
    };
  }
  return {
    action: 'MOVE_STOP',
    reason: isBuy ? (slPx < entryPx ? 'SL_IN_LOSS' : 'SL_BE_SLIPPAGE_RISK') : (slPx > entryPx ? 'SL_IN_LOSS' : 'SL_BE_SLIPPAGE_RISK'),
    slippageBuffer,
    revSetup
  };
}

function updateRecoveryLedgerOnClose(ledgerMap, { marketId, pnlUsd = 0, closeReason = '', isRecoveryOrder = false, side = 'BUY', lot = 0.01, stopLoss = 0 } = {}) {
  if (!ledgerMap || typeof ledgerMap !== 'object' || !marketId) return null;
  const prev = ledgerMap[marketId] || {
    accumulatedLossUsd: 0,
    attempts: 0,
    active: false,
    capped: false,
    lastSide: side,
    lastLot: lot,
    lastSl: stopLoss,
    updatedAt: null
  };
  const pnl = Number(pnlUsd || 0);
  const nowIso = new Date().toISOString();
  if (pnl < 0) {
    const acc = Number((Number(prev.accumulatedLossUsd || 0) + Math.abs(pnl)).toFixed(2));
    const attempts = isRecoveryOrder ? (Number(prev.attempts || 0) + 1) : Number(prev.attempts || 0);
    const capped = attempts >= SL_RECOVERY_CONFIG.maxAttempts;
    ledgerMap[marketId] = {
      accumulatedLossUsd: acc,
      attempts,
      active: acc > 0 && !capped,
      capped,
      lastSide: side,
      lastLot: Number(lot || 0.01),
      lastSl: Number(stopLoss || 0),
      updatedAt: nowIso
    };
  } else {
    const prevAcc = Number(prev.accumulatedLossUsd || 0);
    const remaining = closeReason === 'RECOVERY_BREAKEVEN_CLOSE'
      ? 0
      : Math.max(0, Number((prevAcc - pnl).toFixed(2)));
    ledgerMap[marketId] = {
      accumulatedLossUsd: remaining,
      attempts: remaining <= 0 ? 0 : Number(prev.attempts || 0),
      active: remaining > 0 && !prev.capped,
      capped: remaining <= 0 ? false : Boolean(prev.capped),
      lastSide: side,
      lastLot: Number(lot || 0.01),
      lastSl: Number(stopLoss || 0),
      updatedAt: nowIso
    };
  }
  return ledgerMap[marketId];
}

function evaluateRecoveryBreakevenClose({ pos, floatingPnlUsd = 0, recoveryState = null } = {}) {
  const acc = Number(recoveryState?.accumulatedLossUsd || 0);
  if (!(acc > 0)) return { shouldClose: false, targetUsd: 0, floatingPnlUsd: Number(floatingPnlUsd || 0) };
  const targetUsd = Number((acc + SL_RECOVERY_CONFIG.spreadBufferUsd).toFixed(2));
  const curPnl = Number(floatingPnlUsd || 0);
  return {
    shouldClose: curPnl >= targetUsd,
    targetUsd,
    floatingPnlUsd: curPnl,
    reason: curPnl >= targetUsd ? 'RECOVERY_BREAKEVEN_CLOSE' : 'HOLD_RECOVERY'
  };
}

AutoTradingEngine.prototype.prepareForUpdateSnapshot = async function prepareForUpdateSnapshot() {
  // บันทึก Snapshot Order ที่เปิดค้าง, Recovery Ledger และสถานะการรันลง ~/.telmenty เพื่อให้เปิดโปรแกรมใหม่แล้วควบคุมต่อได้ครบ 100% (15 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-19]
  const wasRunning = Boolean(this.running);
  const openCount = Array.isArray(this.ledger?.openPositions) ? this.ledger.openPositions.length : 0;
  this.ledger.resumeTradingAfterUpdate = wasRunning || openCount > 0;
  this.ledger.lastUpdateSnapshotAt = new Date().toISOString();
  if (typeof this.saveLedger === 'function') await this.saveLedger().catch(() => {});
  return {
    ok: true,
    wasRunning,
    openPositionsCount: openCount,
    resumeTradingAfterUpdate: Boolean(this.ledger.resumeTradingAfterUpdate),
    snapshotAt: this.ledger.lastUpdateSnapshotAt
  };
};

/**
 * Reconcile ประวัติไม้จริงจาก MT5 History ↔ Cloud D1 (16 ธ.ค. 2026 ผู้ใช้สั่ง) [RULE-19][RULE-25]
 * ตาราง agent_trade_orders (คอลัมน์ market_id, side, entry_price, lot, pnl_usd, exit_price, closed_at)
 * ปัญหาเดิม: ไม้ที่ MT5 ปิดเอง (SL/TP/Stop Order ในช่วงโปรแกรมไม่ทันเห็น) หลุดจาก D1 และกำไรบางไม้เป็นค่าประมาณ → ยอดใน D1 ไม่ตรง MT5
 * แก้ไข: ดึง Position ที่ปิดแล้วจาก MT5 (รวม swap+commission) → จับคู่กับแถวใน D1 (market+side+entry+lot, เวลาใกล้เคียง 30 นาที)
 *            ไม่พบ = เติมแถวใหม่ (id=mt5pos_<ticket>), พบแต่กำไรต่าง > $0.02 = แก้ pnl_usd/exit_price ให้ตรง MT5
 * จำ ticket ที่จัดการแล้วไว้ใน ~/.telmenty/trading/reconciled-tickets.json กันส่งซ้ำ
 */
/** เวลาเริ่มเก็บประวัติเทรดรอบใหม่ใน D1 (22 ธ.ค. 2026 16:20 น. เวลาไทย) */
const TRADE_HISTORY_START_MS = Date.parse('2026-12-22T09:20:00Z');

AutoTradingEngine.prototype.reconcileMt5HistoryToCloud = async function reconcileMt5HistoryToCloud({ lookbackHours = null } = {}) {
  if (this.reconcileBusy) return { ok: false, skipped: 'BUSY' };
  if (this.ledger?.executionMode !== 'MT5_LOCAL') return { ok: false, skipped: 'NOT_MT5' };
  if (typeof this.fetchCloudTradeOrders !== 'function' || typeof this.pushCloudTradeOrder !== 'function') return { ok: false, skipped: 'NO_CLOUD' };
  this.reconcileBusy = true;
  try {
    const hours = Number(lookbackHours) > 0 ? Number(lookbackHours) : (this.reconcileDoneOnce ? 6 : 120);
    const mt5Auth = await Promise.resolve(this.getMt5Auth?.() || {}).catch(() => ({}));
    // ส่งคิวค้างก่อนเทียบประวัติ ไม่งั้นจะเติมไม้เดียวกันจาก MT5 ซ้ำอีกแถว พร้อมส่งคิวสมองที่ค้างขึ้น agent_brain_buckets
    await this.flushPendingOrders?.();
    await this.flushPendingBrainOutcomes?.();
    const hist = await getMt5HistoryPositions(Math.floor(Date.now() / 1000) - hours * 3600, 0, mt5Auth || {}).catch(() => null);
    if (!hist?.ok || !Array.isArray(hist.positions)) return { ok: false, skipped: 'NO_HISTORY' };
    const cloud = await this.fetchCloudTradeOrders({ marketId: '', limit: 500 }).catch(() => null);
    if (!cloud?.ok || !Array.isArray(cloud.orders)) return { ok: false, skipped: 'NO_CLOUD_LIST' };

    const dir = path.join(os.homedir(), '.telmenty', 'trading');
    const regPath = path.join(dir, 'reconciled-tickets.json');
    let reg = {};
    try { reg = JSON.parse(fsSync.readFileSync(regPath, 'utf8')) || {}; } catch { reg = {}; }

    const marketIds = Object.keys(TRADING_MARKETS);
    const used = new Set();
    let added = 0;
    let fixed = 0;
    let pending = 0;
    let sent = 0;
    let refused = false;
    /*
        ปัญหาเดิม : จำ ticket ว่าส่งแล้วแม้ Server ปฏิเสธ (Rate limit 60 ครั้ง/นาที) ไม้นั้นจึงหายถาวร
        แก้ไข (17 ธ.ค. 2026 ผู้ใช้สั่ง) : ส่งรอบละไม่เกิน 20 ไม้ จำเฉพาะไม้ที่ Server รับจริง ที่เหลือส่งรอบถัดไป [RULE-17]
    */
    const send = async (payload) => {
      if (refused || sent >= 20) { pending += 1; return false; }
      if (sent > 0) await new Promise((r) => setTimeout(r, this.reconcileGapMs ?? 400));
      sent += 1;
      const res = await Promise.resolve(this.pushCloudTradeOrder(payload)).catch(() => null);
      if (res?.ok) return true;
      refused = true;
      pending += 1;
      return false;
    };
    for (const p of hist.positions) {
      const tk = String(p.ticket);
      const symU = String(p.symbol || '').toUpperCase();
      const marketId = marketIds.find((m) => symU.startsWith(m));
      if (!marketId) continue;
      const closeMs = Number(p.closeTime) * 1000;
      // ประวัติเทรดใน D1 ถูกล้างเก็บใหม่เมื่อ 22 ธ.ค. 2026 (ผู้ใช้สั่ง) ไม่เติมไม้ที่เปิดก่อนหน้านั้นกลับเข้ามา [RULE-17]
      if (Number(p.openTime) * 1000 < (this.tradeHistoryStartMs ?? TRADE_HISTORY_START_MS)) continue;
      // จับคู่ด้วย ticket ก่อน แล้วค่อยราคาตรง สุดท้ายราคาใกล้เคียงและปิดห่างกันไม่เกิน 2 นาที (ราคาที่บอทบันทึกอาจไม่ใช่ราคา Fill จริง)
      const fits = (o, priceTol, timeTolMs) => !used.has(o.id)
        && String(o.marketId) === marketId && String(o.side) === p.side
        && Math.abs(Number(o.entryPrice) - Number(p.openPrice)) <= Math.abs(Number(p.openPrice)) * priceTol + 1e-9
        && Math.abs(Number(o.lot) - Number(p.volume)) < 1e-6
        && Math.abs(Date.parse(o.closedAt || '') - closeMs) <= timeTolMs;
      const cand = cloud.orders.find((o) => !used.has(o.id) && (o.id === `MT5_${tk}` || o.id === `mt5pos_${tk}`))
        || cloud.orders.find((o) => fits(o, 1e-6, 1_800_000))
        || cloud.orders.find((o) => !/^(MT5_|mt5pos_)/.test(String(o.id)) && fits(o, 5e-4, 120_000));
      if (cand) {
        used.add(cand.id);
        if (reg[tk] === 'OK') continue;
        if (Math.abs(Number(cand.pnlUsd) - Number(p.netProfit)) > 0.02) {
          if (!(await send({ id: cand.id, reconcile: true, marketId, side: p.side, pnlUsd: Number(p.netProfit), exitPrice: Number(p.closePrice) }))) continue;
          fixed += 1;
        }
        reg[tk] = 'OK';
        continue;
      }
      if (reg[tk]) continue;
      const accepted = await send({
        id: `mt5pos_${tk}`,
        marketId,
        side: p.side,
        executionMode: 'MT5_LOCAL',
        planUsed: 'MT5_HISTORY',
        strategyPrinciple: 'Reconcile จาก MT5 History (ไม้ที่ MT5 ปิดเองและไม่ถูกบันทึก)',
        entryPrice: Number(p.openPrice),
        exitPrice: Number(p.closePrice),
        lot: Number(p.volume),
        pnlUsd: Number(p.netProfit),
        closeReason: 'MT5_RECONCILED',
        openedAt: new Date(Number(p.openTime) * 1000).toISOString(),
        closedAt: new Date(closeMs).toISOString(),
        durationSec: Math.max(0, Number(p.closeTime) - Number(p.openTime))
      });
      if (!accepted) continue;
      reg[tk] = 'ADDED';
      added += 1;
    }
    try {
      if (!fsSync.existsSync(dir)) fsSync.mkdirSync(dir, { recursive: true });
      fsSync.writeFileSync(regPath, JSON.stringify(reg), 'utf8');
    } catch { /* ไม่ให้ไฟล์บันทึกขัดจังหวะเทรด */ }
    this.reconcilePending = pending;
    if (pending === 0) this.reconcileDoneOnce = true;
    if (added || fixed) this.pushActivity('MT5_RECONCILE', 'SYSTEM', `ซิงก์ประวัติ MT5 → D1: เติม ${added} ไม้ / แก้กำไร ${fixed} ไม้`);
    return { ok: true, added, fixed, pending, scanned: hist.positions.length };
  } finally {
    this.reconcileBusy = false;
  }
};

AutoTradingEngine.prototype.resumeOrdersAfterRestart = async function resumeOrdersAfterRestart() {
  // เมื่อเปิดโปรแกรมกลับมาหลังอัปเดต/รีสตาร์ท: หากมี Order ค้างหรือเปิด Auto-Trading ไว้ ให้กลับมาซิงค์ MT5 และควบคุม Order ทันที (15 ธ.ค. 2026 ผู้ใช้สั่ง)
  const shouldResume = Boolean(this.ledger?.resumeTradingAfterUpdate) || (Array.isArray(this.ledger?.openPositions) && this.ledger.openPositions.length > 0);
  if (!shouldResume) return { ok: true, resumed: false, adoptedCount: 0 };
  this.ledger.resumeTradingAfterUpdate = false;
  if (typeof this.saveLedger === 'function') await this.saveLedger().catch(() => {});
  if (!this.running && typeof this.start === 'function') {
    await this.start().catch(() => {});
  }
  return {
    ok: true,
    resumed: true,
    openPositionsCount: Array.isArray(this.ledger?.openPositions) ? this.ledger.openPositions.length : 0
  };
};

/**
 * ตัวคูณ Hard TP แยกตามประเภทสินทรัพย์ (ซิงค์ทั้ง Live & Backtest 100%):
 * - ทองคำ (XAUUSD) และ BTCUSD เคลื่อนไหวแรง → ใช้ 3.0x ของ trailDistance
 * - คู่ Forex (USDJPY, EURUSD, GBPUSD, AUDUSD) วิ่งช้ากว่า → ใช้ 2.1x เพื่อให้ปิดเก็บกำไรได้จริงก่อนราคาย้อน (15 ธ.ค. 2026 ผู้ใช้สั่ง [RULE-28])
 */
function getHardTpMultiplier(marketId = 'XAUUSD') {
  const m = String(marketId || '').toUpperCase();
  if (m === 'XAUUSD' || CRYPTO_MARKETS.includes(m)) return 3.0;
  return 2.1;
}

/**
 * จำลอง Realistic Execution Slippage (12%-48% ของ Spread จริงแบบ Deterministic) เพื่อให้ผล Backtest สะท้อนตลาดจริงไม่เป็นเลขกลมเป๊ะ (15 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function calcBacktestSlippage(spread = 0, seedIdx = 0) {
  const sp = Math.max(0, Number(spread || 0));
  if (!(sp > 0)) return 0;
  const pseudo = Math.abs(Math.sin((Number(seedIdx || 0) + 1) * 12.9898) * 43758.5453) % 1;
  return sp * (0.12 + pseudo * 0.36);
}

/**
 * บันทึกสเปคโบรคเกอร์จริงลง ~/.telmenty/broker-profiles.json (รองรับทุกโบรคเกอร์ MT5 อัตโนมัติ) (15 ธ.ค. 2026 ผู้ใช้สั่ง [RULE-19])
 */
function saveBrokerProfileCache(brokerName = 'MT5 Broker', marketId = 'XAUUSD', specObj = {}) {
  try {
    const dir = path.join(os.homedir(), '.telmenty');
    if (!fsSync.existsSync(dir)) fsSync.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, 'broker-profiles.json');
    let data = {};
    if (fsSync.existsSync(filePath)) {
      try { data = JSON.parse(fsSync.readFileSync(filePath, 'utf8')) || {}; } catch { data = {}; }
    }
    const bKey = String(brokerName || 'MT5 Broker').trim() || 'MT5 Broker';
    if (!data[bKey] || typeof data[bKey] !== 'object') data[bKey] = { updatedAt: '', markets: {} };
    data[bKey].updatedAt = new Date().toISOString();
    data[bKey].markets[String(marketId || 'XAUUSD').toUpperCase()] = { ...specObj, savedAt: data[bKey].updatedAt };
    fsSync.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * คำนวณสถิติความเสี่ยงมาตรฐาน MT5 Strategy Tester + Top 5 Drawdown Episodes + Stress Test 3 ระดับ (15 ธ.ค. 2026 ผู้ใช้สั่ง)
 */
function computeMt5RiskAnalytics({ closedTrades = [], equityCurve = [], startBalance = 1000, endBalance = 1000, netPnlUsd = 0, grossWin = 0, grossLoss = 0 } = {}) {
  const trades = Array.isArray(closedTrades) ? closedTrades : [];
  const curve = Array.isArray(equityCurve) && equityCurve.length > 0 ? equityCurve : [{ idx: 0, balance: startBalance }];
  const winTrades = trades.filter((t) => Number(t.pnlUsd) > 0);
  const lossTrades = trades.filter((t) => Number(t.pnlUsd) < 0);
  const avgWinUsd = winTrades.length > 0 ? winTrades.reduce((s, t) => s + Number(t.pnlUsd), 0) / winTrades.length : 0;
  const avgLossUsd = lossTrades.length > 0 ? Math.abs(lossTrades.reduce((s, t) => s + Number(t.pnlUsd), 0) / lossTrades.length) : 0;
  const actualRr = avgLossUsd > 0 ? avgWinUsd / avgLossUsd : (avgWinUsd > 0 ? 9.99 : 0);
  const expectedPayoff = trades.length > 0 ? netPnlUsd / trades.length : 0;

  let maxConsecutiveWins = 0;
  let maxConsecutiveLosses = 0;
  let curW = 0;
  let curL = 0;
  for (const t of trades) {
    if (Number(t.pnlUsd) >= 0) {
      curW += 1;
      curL = 0;
      if (curW > maxConsecutiveWins) maxConsecutiveWins = curW;
    } else {
      curL += 1;
      curW = 0;
      if (curL > maxConsecutiveLosses) maxConsecutiveLosses = curL;
    }
  }

  // Sharpe Ratio (per-trade returns normalized)
  let sharpeRatio = 0;
  if (trades.length >= 2) {
    const rets = trades.map((t) => Number(t.pnlUsd || 0));
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const variance = rets.reduce((s, r) => s + Math.pow(r - mean, 2), 0) / (rets.length - 1);
    const std = Math.sqrt(variance);
    sharpeRatio = std > 0 ? (mean / std) * Math.sqrt(Math.min(252, rets.length)) : 0;
  }

  // Track Drawdown Episodes (ยอด Peak -> Trough -> ฟื้นตัว Recovery)
  let peakBal = Number(curve[0]?.balance || startBalance);
  let peakIdx = 0;
  let inDd = false;
  let curEp = null;
  const episodes = [];
  let maxDdUsd = 0;
  let maxDdPct = 0;
  for (let i = 0; i < curve.length; i += 1) {
    const b = Number(curve[i]?.balance ?? startBalance);
    if (b >= peakBal) {
      if (inDd && curEp && curEp.dropUsd > 0) {
        curEp.recovered = true;
        curEp.recoveredBalance = Number(b.toFixed(2));
        curEp.recoveryGainUsd = Number((b - curEp.troughBalance).toFixed(2));
        curEp.durationTrades = Math.max(1, i - curEp.peakIdx);
        episodes.push(curEp);
      }
      peakBal = b;
      peakIdx = i;
      inDd = false;
      curEp = null;
    } else {
      const dropUsd = peakBal - b;
      const dropPct = peakBal > 0 ? (dropUsd / peakBal) * 100 : 0;
      if (dropUsd > maxDdUsd) maxDdUsd = dropUsd;
      if (dropPct > maxDdPct) maxDdPct = dropPct;
      if (!inDd) {
        inDd = true;
        curEp = {
          peakIdx,
          peakBalance: Number(peakBal.toFixed(2)),
          troughBalance: Number(b.toFixed(2)),
          dropUsd: Number(dropUsd.toFixed(2)),
          dropPct: Number(dropPct.toFixed(2)),
          recovered: false,
          recoveredBalance: Number(b.toFixed(2)),
          recoveryGainUsd: 0,
          durationTrades: Math.max(1, i - peakIdx)
        };
      } else if (curEp && dropUsd > curEp.dropUsd) {
        curEp.troughBalance = Number(b.toFixed(2));
        curEp.dropUsd = Number(dropUsd.toFixed(2));
        curEp.dropPct = Number(dropPct.toFixed(2));
        curEp.durationTrades = Math.max(1, i - curEp.peakIdx);
      }
    }
  }
  if (inDd && curEp && curEp.dropUsd > 0) episodes.push(curEp);
  const drawdownEpisodes = episodes.sort((a, b) => b.dropPct - a.dropPct).slice(0, 5);
  const recoveryFactor = maxDdUsd > 0 ? netPnlUsd / maxDdUsd : (netPnlUsd > 0 ? 99 : 0);

  // Stress Test 3 ระดับ (Normal 1.0x / High Volatility 1.5x / News Spike 2.0x)
  const avgTradeMag = trades.length > 0 ? (grossWin + grossLoss) / trades.length : 0;
  const baseUnitFriction = Math.max(0.02, avgTradeMag * 0.04);
  const stressTests = [
    { label: 'Normal Market (Spread ปกติ)', multiplier: 1.0, extraFactor: 0 },
    { label: 'High Volatility (Spread 1.5x + Slippage)', multiplier: 1.5, extraFactor: 0.5 },
    { label: 'News Spike (Spread 2.0x + Heavy Slippage)', multiplier: 2.0, extraFactor: 1.0 }
  ].map((s) => {
    const extraCostUsd = Number((trades.length * baseUnitFriction * s.extraFactor).toFixed(2));
    const projectedNetPnlUsd = Number((netPnlUsd - extraCostUsd).toFixed(2));
    const projLoss = grossLoss + extraCostUsd;
    const projectedProfitFactor = projLoss > 0 ? Number((grossWin / projLoss).toFixed(2)) : (grossWin > 0 ? 99 : 0);
    return {
      label: s.label,
      multiplier: s.multiplier,
      extraCostUsd,
      projectedNetPnlUsd,
      projectedProfitFactor,
      survived: (startBalance + projectedNetPnlUsd) > (startBalance * 0.5) && projectedNetPnlUsd >= 0
    };
  });

  return {
    maxDrawdownUsd: Number(maxDdUsd.toFixed(2)),
    maxDrawdownPct: Number(maxDdPct.toFixed(2)),
    sharpeRatio: Number(sharpeRatio.toFixed(2)),
    recoveryFactor: Number(recoveryFactor.toFixed(2)),
    expectedPayoff: Number(expectedPayoff.toFixed(2)),
    avgWinUsd: Number(avgWinUsd.toFixed(2)),
    avgLossUsd: Number(avgLossUsd.toFixed(2)),
    actualRr: Number(actualRr.toFixed(2)),
    maxConsecutiveWins,
    maxConsecutiveLosses,
    drawdownEpisodes,
    stressTests
  };
}

module.exports = {
  isChronicLosingBucket,
  SL_RECOVERY_CONFIG,
  computeSlZoneReverseSetup,
  CHASE_GUARD_CONFIG,
  evaluatePeakStructureGuard,
  evaluateChaseGuard,
  CLOUD_GUARD_CONFIG,
  evaluateSpreadCost,
  resolveEntryFillPrice,
  BACKTEST_SPREAD,
  evaluateCloudGuard,
  evaluateSlZoneReverseSync,
  updateRecoveryLedgerOnClose,
  evaluateRecoveryBreakevenClose,
  M5_ONLY_TIMEFRAME,
  TRADING_PLANS,
  TRADING_MARKETS,
  computePositionUnits,
  computeDynamicLotSize,
  capLotByRiskBudget,
  evaluateSessionDrawdownLock,
  evaluatePairQualityGate,
  analyzeShortTermCandleVision,
  evaluatePortfolioCap,
  isBrokerOrderLimitError,
  sortPositionsLeastDamageFirst,
  computePendingOrderSetup,
  computeDualStopLimitSetup,
  getPairDirectionalMinSlFloor,
  PAIR_DIRECTION_MIN_SL_FLOOR,
  M5_LAST2M_PLAN_ID,
  M5_LAST2M_CONFIG,
  AI_VISION_PLAN_ID,
  AI_VISION_ONLY_CONFIG,
  STRATEGY_MODE_AI_VISION_ONLY,
  PROFITABLE_CORE_PLANS,
  DISABLED_LOSING_PLANS,
  STRATEGY_MODE_M5_LAST2M_ONLY,
  STRATEGY_MODE_LEGACY,
  isAiVisionOnlyMode,
  resolveAiTpSl,
  combineAiVisionAndAnalyst,
  STRATEGY_MODE_M1_ENGULF_BOUNCE,
  M1_ENGULF_BOUNCE_PLAN_ID,
  M1_ENGULF_BOUNCE_CONFIG,
  normalizeM1Candles,
  detectM1TwoCandleEngulfSetup,
  evaluateM1EngulfBounceSignal,
  buildAiComparisonTag,
  isNyEveningIct,
  evaluateNonBtcSpikeGuard,
  resolveM1InitialSl,
  SR_STOP_CONFIG,
  isSrStopMarket,
  computeSrStopTargets,
  findSrPivots,
  buildChartLines,
  buildOrderChartJson,
  computeM1OrderManagerTrailingSl,
  STRATEGY_MODE_MTF_4H_1D_FOLLOW,
  MTF_4H_1D_PLAN_ID,
  MTF_AVG_STATS_TPSL,
  getCandleDirection,
  aggregateM1ToTimeframeCandles,
  resolveMtfAvgTpSl,
  evaluateMtf4h1dSignal,
  evaluateM1HtfTrendBias,
  isM5Last2mOnlyMode,
  getM5CandlePhase,
  getM5CandleColor,
  computeM5WickStopLoss,
  evaluateM5Last2mEntry,
  evaluateM5Last2mExit,
  shouldUseInstantMarket,
  pickRandomAiTtlMs,
  confirmSignalWithHysteresis,
  evaluatePortfolioRisk,
  evaluateBasketRiskAndClose,
  evaluateFivePctLossReverse,
  computeTrailingSlTarget,
  evaluateSoftPreSlExit,
  detectSlippageAnomaly,
  detectBillWilliamsFractals,
  get4HourSessionWindow,
  detectSessionLiquiditySweep,
  computeSessionCostProfile,
  isCounterTrendSignal,
  simulateTodayMarketReadiness,
  detectCandleImbalance,
  evaluateM5PullbackCandle,
  analyzeWithPlanHunt,
  detectMoveExhaustion,
  detectChartPatterns,
  detectMarketSessionContext,
  detectSupportResistanceZones,
  evaluateSupportResistanceGuard,
  evaluateM15M5CandleTiming,
  evaluateTrendFollowEntry,
  evaluateAdverseTimeCutAndReverse,
  computeRecoveryTakeProfit,
  analyzeMarketSnapshot,
  scoreNewsHeadlines,
  getMarketNewsCurrencies,
  evaluateEconomicCalendarLock,
  calcEMA,
  calcSMMA,
  calcAlligator,
  calcBearsBullsPower,
  calcMomentum,
  aggregateM1ToM5Candles,
  evaluateM1M5Confluence,
  calcRSI,
  calcATR,
  calcBollingerBands,
  calcADX,
  calcSuperTrend,
  AutoTradingEngine,
  DEFAULT_ENABLED_MARKETS,
  normalizeEnabledMarkets,
  resolveBrokerPipSize,
  alignPriceToTickSize,
  alignLotToBrokerStep,
  fetchYahooCandles,
  formatBacktestToCsv,
  formatBacktestToHtml,
  normalizeMt5SymbolToMarketId,
  syncLiveMt5PositionsToLedger,
  evaluateAiDirectionVeto,
  buildBacktestMarketChartSvg,
  computeRequiredMarginUsd,
  getHardTpMultiplier,
  calcBacktestSlippage,
  saveBrokerProfileCache,
  computeMt5RiskAnalytics
};
