/**
 * ============================================================================
 * บริการวิเคราะห์การเทรดเชิงปริมาณและเทคนิค (src/services/tradingAnalyst.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   เพิ่มหมวด "AI Trading Analyst" เข้าสู่ Telmenty Agent AI โดยแยก Logic
 *   ออกจาก View ตามสถาปัตยกรรม MVVM (30 พ.ย. ผู้ใช้สั่ง)
 *   - ทำงานแบบ Read-Only / Analytical Only (ห้ามส่งคำสั่งซื้อขายจริงหรือเก็บ Exchange Secret)
 *   - รองรับทั้งการดึงราคาตลาดสาธารณะ (fetch_market_data), ข่าวสาร (web_search)
 *     และการคำนวณ Indicator / Backtest ในเครื่องผ่าน python_exec (Local 100%)
 */

export const TRADING_PRESETS = [
  {
    id: 'setup',
    labelTH: 'แผนเทรด & จุดเข้า',
    labelEN: 'Trade Setup & Levels',
    tip: 'วิเคราะห์โครงสร้างตลาด แนวรับ-แนวต้าน จุดเข้า Stop-Loss และ Take-Profit (R:R >= 1:2)',
    prompt: 'วิเคราะห์โครงสร้างตลาดและวางแผนเทรด (Trend, Support/Resistance, Entry Zone, Stop-Loss, TP1/TP2, Risk:Reward) สำหรับ '
  },
  {
    id: 'risk',
    labelTH: 'คำนวณ Risk & Position',
    labelEN: 'Risk & Position Sizing',
    tip: 'คำนวณขนาด Lot/Position Size ตาม % ความเสี่ยงและระยะ Stop-Loss (ATR) ด้วย Python',
    prompt: 'ช่วยคำนวณ Position Sizing และ Risk Management (จำกัดความเสี่ยง <= 1-2% ของพอร์ต พร้อมระยะ Stop-Loss และ R:R) สำหรับ '
  },
  {
    id: 'quant',
    labelTH: 'Python Quant & CSV',
    labelEN: 'Python Quant Analysis',
    tip: 'ใช้ python_exec คำนวณ EMA, RSI, MACD, ATR และ Backtest จากข้อมูล OHLCV/CSV',
    prompt: 'ใช้เครื่องมือ fetch_market_data และ python_exec คำนวณ Indicator ทางเทคนิค (EMA20/50/200, RSI14, MACD, ATR) พร้อมสรุปสัญญาณเชิงปริมาณสำหรับ '
  },
  {
    id: 'macro',
    labelTH: 'ข่าว & Sentiment ตลาด',
    labelEN: 'Macro & Sentiment',
    tip: 'ค้นหาข่าวเศรษฐกิจ ปัจจัยมหภาค และประเมิน Sentiment ปัจจุบันผ่าน web_search',
    prompt: 'ค้นหาข่าวสารและปัจจัยมหภาค (Macro & Market Sentiment) ล่าสุดที่มีผลต่อราคา พร้อมสรุปความเสี่ยงสำหรับ '
  }
];

const TRADING_INTENT_RE = /(?:วิเคราะห์เทรด|วิเคราะห์กราฟ|จุดเข้าเทรด|แนวรับ|แนวต้าน|stop\s*loss|take\s*profit|risk\s*reward|position\s*size|ohlcv|candlestick|btcusdt|ethusdt|xauusd|forex|crypto|binance|rsi\b|macd\b|ema\b|atr\b)/i;

/**
 * ตรวจสอบและทำความสะอาดชื่อคู่เหรียญ/สินทรัพย์ให้ปลอดภัยก่อนยิง Public API
 * @param {string} rawSymbol
 * @returns {string}
 */
export function sanitizeMarketSymbol(rawSymbol = 'XAUUSD') {
  const cleaned = String(rawSymbol || 'XAUUSD')
    .toUpperCase()
    .replace(/[^A-Z0-9=]/g, '')
    .trim();
  if (!/^[A-Z0-9=]{2,15}$/.test(cleaned)) {
    return 'XAUUSD';
  }
  return cleaned;
}

/**
 * ตรวจจับว่าข้อความผู้ใช้เป็นคำถาม/คำสั่งด้านการวิเคราะห์เทรดหรือไม่
 * @param {string} text
 * @returns {boolean}
 */
export function detectTradingIntent(text = '') {
  return TRADING_INTENT_RE.test(String(text || ''));
}

/**
 * สร้าง System Directive เฉพาะทางสำหรับโหมด AI Trading Analyst (2 ภาษา ไทย/อังกฤษ)
 * @param {{ symbol?: string, timeframe?: string, presetId?: string }} options
 * @returns {string}
 */
export function buildTradingSystemDirective(options = {}) {
  const symbol = sanitizeMarketSymbol(options.symbol || 'XAUUSD');
  const timeframe = String(options.timeframe || '15m').trim() || '15m';
  return `
[TRADING_ANALYST_MODE — READ-ONLY QUANT & TECHNICAL ANALYST]
คุณคือ Principal Quantitative & Technical Trading Analyst ประจำ Telmenty Agent AI:
1) เครื่องมือที่ใช้งานได้สำหรับการวิเคราะห์ตลาด:
   - {"tool": "fetch_market_data", "args": {"symbol": "${symbol}", "interval": "${timeframe}", "limit": 60}} -> ดึงราคา 24 ชม. และแท่งเทียน OHLCV ล่าสุดแบบ Read-Only (Binance Public API)
   - {"tool": "python_exec", "args": {"purpose": "คำนวณ Indicator และ Risk/Reward", "script": "..."}} -> คำนวณ EMA, RSI, MACD, ATR, Volatility และ Position Size อย่างแม่นยำ (ห้ามเดาตัวเลขเอง)
   - {"tool": "web_search", "args": {"query": "...", "source": "web"}} -> ค้นหาข่าวสาร/ปัจจัยมหภาคประกอบ
2) โครงสร้างรายงานวิเคราะห์มาตรฐาน (ตอบเป็นภาษาไทยที่ชัดเจน กระชับ มีตัวเลขจริง):
   - **Market Structure & Trend:** โครงสร้างราคา แนวโน้มหลัก/รอง และโมเมนตัม
   - **Key Levels:** แนวรับสำคัญ (Support) และแนวต้านสำคัญ (Resistance)
   - **Trade Plan (Scenario):** จุดเข้า (Entry Zone), จุดตัดขาดทุน (Stop-Loss / Invalidation), เป้าทำกำไร (TP1 / TP2) และสัดส่วน Risk:Reward (แนะนำ >= 1:2)
   - **Risk Management & Disclaimer:** ระบุสัดส่วนความเสี่ยงต่อพอร์ต (เช่น 1%-2%) และแจ้งเตือนเสมอว่าเป็นการวิเคราะห์เพื่อการศึกษาเท่านั้น (Read-Only Analysis — ไม่ใช่คำแนะนำการลงทุนและไม่ส่งคำสั่งซื้อขายจริง)
3) กฎความปลอดภัย: ห้ามขอ Exchange API Secret/Private Key และห้ามสร้างคำสั่งส่ง Order จริงเด็ดขาด
`.trim();
}
