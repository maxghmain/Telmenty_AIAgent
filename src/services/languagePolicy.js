/**
 * ============================================================================
 * นโยบายบังคับภาษาตาม Session การสนทนา (src/services/languagePolicy.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   เมื่อผู้ใช้สื่อสารด้วยภาษาไทย ต้องบังคับให้ทุก API ตอบกลับเป็น "ภาษาไทย"
 *   หรือ "ภาษาไทยผสมศัพท์เทคนิค/โค้ดภาษาอังกฤษ" เท่านั้น ห้ามตอบเป็นอังกฤษล้วน
 *   หรือภาษาอื่นล้วน; คำสั่งสั้นเฉพาะทาง (เช่น Proceed, Continue, OK, Go)
 *   จะไม่ถูกนับว่าเปลี่ยนภาษา แต่ให้ยึดภาษาหลักที่สนทนามาตลอด Session (5 ธ.ค. ผู้ใช้สั่ง)
 */

const THAI_CHAR_RE = /[\u0E00-\u0E7F]/;
const CJK_CHAR_RE = /[\u4E00-\u9FFF]/;
const JA_CHAR_RE = /[\u3040-\u30FF]/;
const KO_CHAR_RE = /[\uAC00-\uD7AF]/;
const LATIN_WORD_RE = /[A-Za-z]{2,}/;

/**
 * คำสั่งสั้นเฉพาะทาง / คำอนุมัติที่ไม่ให้นับเป็นภาษาอังกฤษเพื่อสลับภาษา Session
 */
const SHORT_COMMAND_ONLY_RE = /^(?:proceed|continue|ok|okay|go|yes|no|y|n|retry|stop|run|start|next|done|skip|cancel|abort|approve|approved|confirm|execute(?:\s+plan)?|ship\s+it|lgtm|fix|test|build|[1-9]\d?)(?:[\s.,!?:;-]+(?:proceed|continue|ok|okay|go|yes|no|retry|stop|run|start|next|done|fix|test|build))*[\s.,!?:;-]*$/i;

/**
 * ตัดบล็อกโค้ด โค้ดอินไลน์ และ URL ออกก่อนตรวจภาษาเนื้อหาจริง
 * @param {string} text
 * @returns {string}
 */
export function stripCodeAndUrls(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[A-Za-z]:\\[^\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * ตรวจจับภาษาของข้อความเดี่ยว (คืน 'neutral' หากเป็นคำสั่งสั้นเฉพาะทาง เช่น Proceed, Continue)
 * @param {string} text
 * @returns {'th'|'en'|'zh'|'ja'|'ko'|'neutral'}
 */
export function detectTextLanguage(text) {
  const raw = String(text || '').trim();
  if (!raw || SHORT_COMMAND_ONLY_RE.test(raw)) {
    return 'neutral';
  }
  const prose = stripCodeAndUrls(raw);
  if (!prose || SHORT_COMMAND_ONLY_RE.test(prose)) {
    return 'neutral';
  }
  if (THAI_CHAR_RE.test(prose)) return 'th';
  if (CJK_CHAR_RE.test(prose)) return 'zh';
  if (JA_CHAR_RE.test(prose)) return 'ja';
  if (KO_CHAR_RE.test(prose)) return 'ko';
  if (LATIN_WORD_RE.test(prose)) return 'en';
  return 'neutral';
}

/**
 * หาภาษาหลักของ Session จากข้อความล่าสุดและประวัติการคุยที่ผ่านมา
 * (หากผู้ใช้พิมพ์คำสั่งสั้นอย่าง Proceed / Continue จะยึดภาษาหลักเดิมของ Session)
 * @param {Array<{role?: string, content?: string, hiddenInChat?: boolean}>} messages
 * @param {string} currentUserText
 * @param {string} fallbackLang
 * @returns {'th'|'en'|'zh'|'ja'|'ko'}
 */
export function resolveSessionLanguage(messages = [], currentUserText = '', fallbackLang = 'th') {
  const currentLang = detectTextLanguage(currentUserText);
  if (currentLang !== 'neutral') {
    return currentLang;
  }

  if (Array.isArray(messages)) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (!msg || msg.role !== 'user' || msg.hiddenInChat) continue;
      const lang = detectTextLanguage(msg.content);
      if (lang !== 'neutral') {
        return lang;
      }
    }
  }

  const fb = String(fallbackLang || 'th').trim().toLowerCase();
  return ['th', 'en', 'zh', 'ja', 'ko'].includes(fb) ? fb : 'th';
}

/**
 * สร้างคำสั่งบังคับภาษาสำหรับ System Prompt
 * @param {string} sessionLang
 * @returns {string}
 */
export function buildSessionLanguageDirective(sessionLang) {
  if (sessionLang === 'th') {
    return [
      '[SESSION_LANGUAGE_ENFORCEMENT — บังคับเด็ดขาด]:',
      'การสนทนาใน Session นี้ใช้ **ภาษาไทย** — ทุก API และทุกโมเดลต้องตอบเป็น **ภาษาไทย** (หรือ **ภาษาไทยผสมศัพท์เทคนิค/โค้ดภาษาอังกฤษ**) เท่านั้น!',
      'ห้ามตอบเป็นภาษาอังกฤษล้วน หรือภาษาอื่นล้วน (เช่น จีน/ญี่ปุ่น/เกาหลี) เด็ดขาด แม้ว่าคำสั่งล่าสุดจะเป็นคำสั้นๆ อย่าง "Proceed" หรือ "Continue" ก็ตาม'
    ].join('\n');
  }
  if (sessionLang === 'en') {
    return [
      '[SESSION_LANGUAGE_ENFORCEMENT]:',
      'The user is communicating in English in this session. Reply in English only (you may include code or technical identifiers).'
    ].join('\n');
  }
  const langLabelMap = { zh: 'Chinese', ja: 'Japanese', ko: 'Korean' };
  const label = langLabelMap[sessionLang] || 'the same language as the user';
  return `[SESSION_LANGUAGE_ENFORCEMENT]: Reply in ${label}, matching the user's session language.`;
}

/**
 * ตรวจว่าคำตอบของ AI ปฏิบัติตามภาษาของ Session หรือไม่
 * - กรณี 'th': เนื้อหาคำอธิบาย (นอกบล็อกโค้ด) ต้องมีอักขระภาษาไทยจริง (อนุญาตไทยผสมอังกฤษได้) ห้ามอังกฤษล้วนหรือภาษาอื่นล้วน
 * - กรณี 'en': ต้องมีอักขระอังกฤษและไม่ตอบเป็นภาษาอื่นล้วน
 * @param {string} responseText
 * @param {string} sessionLang
 * @returns {boolean}
 */
export function isResponseLanguageCompliant(responseText, sessionLang = 'th') {
  const prose = stripCodeAndUrls(responseText);
  if (!prose || prose.length < 4) return true;
  if (!/[A-Za-z\u0E00-\u0E7F\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/.test(prose)) {
    return true;
  }

  if (sessionLang === 'th') {
    return THAI_CHAR_RE.test(prose);
  }
  if (sessionLang === 'en') {
    return LATIN_WORD_RE.test(prose) && !THAI_CHAR_RE.test(prose) && !CJK_CHAR_RE.test(prose);
  }
  if (sessionLang === 'zh') return CJK_CHAR_RE.test(prose);
  if (sessionLang === 'ja') return JA_CHAR_RE.test(prose) || CJK_CHAR_RE.test(prose);
  if (sessionLang === 'ko') return KO_CHAR_RE.test(prose);
  return true;
}

/**
 * สร้างคำสั่งให้ API แปล/เรียบเรียงคำตอบที่ผิดภาษาให้กลับเป็นภาษาที่ถูกต้อง
 * @param {string} wrongLanguageResponse
 * @param {string} sessionLang
 * @returns {string}
 */
export function buildLanguageCorrectionPrompt(wrongLanguageResponse, sessionLang = 'th') {
  if (sessionLang === 'th') {
    return [
      '[LANGUAGE_CORRECTION_REQUIRED — ผิดกฎภาษาของ Session]:',
      'คำตอบล่าสุดของคุณเป็นภาษาอังกฤษล้วนหรือภาษาอื่นล้วน ซึ่งผิดกฎ!',
      'จงเรียบเรียงคำตอบด้านล่างนี้ใหม่เป็น **ภาษาไทย** (สามารถผสมศัพท์เทคนิค ชื่อไฟล์ หรือโค้ดภาษาอังกฤษได้ตามความเหมาะสม) ให้ครบถ้วนทันที โดยไม่ต้องขอโทษหรือเกริ่นนำ:',
      '',
      String(wrongLanguageResponse || '').slice(0, 3500)
    ].join('\n');
  }
  return `[LANGUAGE_CORRECTION_REQUIRED]: Rewrite the following response strictly in the session language (${sessionLang}):\n\n${String(wrongLanguageResponse || '').slice(0, 3500)}`;
}
