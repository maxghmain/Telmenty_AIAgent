/**
 * ============================================================================
 * Zero-Token Thai-to-English Prompt Translator (electron/translator.cjs)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   แปลคำสั่งภาษาไทยเป็นภาษาอังกฤษที่กระชับและตรงประเด็นก่อนส่งให้ LLM
 *   โดยใช้ Free Public Endpoint (ไม่เปลือง LLM API Token แม้แต่ 1 Token)
 *   พร้อมระบบ Masking ป้องกันชื่อไฟล์ โค้ด กฎ [RULE-X] และ Path เพี้ยน (28 พ.ย. ผู้ใช้สั่ง)
 */

const THAI_CHAR_RE = /[\u0E00-\u0E7F]/;

function containsThai(text) {
  return THAI_CHAR_RE.test(String(text || ''));
}

/**
 * ซ่อนบล็อกโค้ด, Path, URL, [RULE-X] และตัวแปรไว้ชั่วคราวก่อนส่งแปล
 * @param {string} input
 * @returns {{ masked: string, tokens: string[] }}
 */
function maskTechnicalTokens(input) {
  const tokens = [];
  const stash = (match) => {
    const idx = tokens.length;
    tokens.push(match);
    return `__TEL_TOK_${idx}__`;
  };

  let masked = String(input || '');
  // 1. Fenced code blocks & inline code
  masked = masked.replace(/```[\s\S]*?```/g, stash);
  masked = masked.replace(/`[^`\n]+`/g, stash);
  // 2. URLs and Windows/POSIX file paths
  masked = masked.replace(/https?:\/\/[^\s)]+/gi, stash);
  masked = masked.replace(/[A-Za-z]:\\[^\s"'`<>|]+/g, stash);
  masked = masked.replace(/(?:^|\s)((?:\.{1,2}\/|src\/|electron\/|tests\/|data\/)[^\s"'`<>|]+)/gm, (full, p1) => {
    return full.replace(p1, stash(p1));
  });
  // 3. [RULE-X] tags and #L10-20 references
  masked = masked.replace(/\[[A-Z0-9_-]{3,40}\]/g, stash);
  masked = masked.replace(/#L\d+(?:-\d+)?/g, stash);

  return { masked, tokens };
}

/**
 * คืนค่า Token เทคนิคกลับเข้าตำแหน่งเดิมหลังแปลเสร็จ
 */
function unmaskTechnicalTokens(translated, tokens = []) {
  let out = String(translated || '');
  tokens.forEach((orig, idx) => {
    const re = new RegExp(`__\\s*TEL_TOK_${idx}\\s*__`, 'g');
    out = out.replace(re, orig);
  });
  return out;
}

/**
 * แปลข้อความภาษาไทยเป็นภาษาอังกฤษฟรี (0 LLM Tokens)
 * @param {string} text
 * @param {{ timeoutMs?: number, fetchImpl?: Function }} options
 */
async function translateThaiToEnglish(text, { timeoutMs = 4500, fetchImpl = fetch } = {}) {
  const raw = String(text || '');
  if (!raw.trim() || !containsThai(raw)) {
    return { ok: true, translatedText: raw, originalText: raw, skipped: true, source: 'none' };
  }

  const { masked, tokens } = maskTechnicalTokens(raw);
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=th&tl=en&dt=t&q=${encodeURIComponent(masked)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchImpl(url, { method: 'GET', signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    const segments = Array.isArray(data?.[0]) ? data[0] : [];
    const joined = segments.map((seg) => (Array.isArray(seg) ? String(seg[0] || '') : '')).join('');
    if (!joined.trim()) {
      throw new Error('Empty translation result');
    }
    const finalEn = unmaskTechnicalTokens(joined, tokens).trim();
    return {
      ok: true,
      translatedText: finalEn,
      originalText: raw,
      skipped: false,
      source: 'google-gtx-free',
      maskedCount: tokens.length
    };
  } catch (err) {
    return {
      ok: false,
      translatedText: raw,
      originalText: raw,
      skipped: false,
      source: 'fallback-original',
      error: String(err?.message || err)
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  containsThai,
  maskTechnicalTokens,
  unmaskTechnicalTokens,
  translateThaiToEnglish
};
