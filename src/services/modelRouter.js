/**
 * ============================================================================
 * ตัวจัดเส้นทางโมเดลตามความยาก-ง่ายและแบ่งงานขนาน (src/services/modelRouter.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   โมเดลฟรีหรือโควตาฟรีมีขีดจำกัดด้าน RPM/TPM/RPD ต่างกัน การโยนทุกงานให้โมเดลใหญ่
 *   ทำให้โควตาหมดไวและช้า โมดูลนี้จึงจำแนกความยาก-ง่ายของงาน (light / medium / heavy)
 *   เพื่อ Route งานเบาไปโมเดลเร็ว-ฟรี และเก็บโมเดลใหญ่ไว้ใช้งานซับซ้อน (30 พ.ย. ผู้ใช้สั่ง)
 */

const HEAVY_MODEL_RE = /(?:gpt-oss-120b|gemini-4|gemini-3\.8|gemini-3\.6|gemini-2\.5-pro|qwen3\.8|qwen3|nemotron-3-ultra|550b|405b|70b|72b|deepseek-r1|deepseek-v3|command-a|command-r-plus|mistral-large|reasoning)/i;
const LIGHT_MODEL_RE = /(?:flash-lite|gpt-oss-20b|llama-3\.1-8b|llama3\.1-8b|\b8b\b|\b7b\b|\b3b\b|\b1\.7b\b|\bnano\b|\bmini\b|\btiny\b|lightning|small|gemma-4-26b|cerebras)/i;

const HEAVY_TASK_RE = /(?:สถาปัตยกรรม|architecture|refactor|debug|แก้บั๊ก|ทั้งระบบ|หลายไฟล์|multi-file|security|sql|migration|optimize|pipeline|orchestrat|ออกแบบระบบ|สร้างเว็บ|สร้างแอป)/i;
const LIGHT_TASK_RE = /(?:สรุป|แปล|อธิบาย|คืออะไร|ตัวอย่าง|สั้นๆ|เช็คชื่อ|summarize|translate|explain|what is|list files|hello|สวัสดี)/i;

/**
 * จัดชั้นความสามารถของโมเดลใน Pool (light / medium / heavy)
 * @param {string} provider
 * @param {string} modelId
 * @returns {'light' | 'medium' | 'heavy'}
 */
export function classifyModelTier(provider = '', modelId = '') {
  const id = String(modelId || '').toLowerCase();
  const prov = String(provider || '').toLowerCase();
  if (HEAVY_MODEL_RE.test(id)) return 'heavy';
  if (LIGHT_MODEL_RE.test(id) || prov === 'cerebras' || prov === 'llm7') return 'light';
  return 'medium';
}

/**
 * จำแนกความยาก-ง่ายของงานในระดับคำสั่งและระดับ Step (2-Level Task Classifier)
 * @param {string} userText
 * @param {object} stepContext
 * @returns {{ tier: 'light' | 'medium' | 'heavy', reason: string, score: number }}
 */
export function classifyTaskComplexity(userText = '', stepContext = {}) {
  const text = String(userText || '').trim();
  const len = text.length;
  const stepIndex = Number(stepContext.stepIndex || 0);
  const consecutiveErrors = Number(stepContext.consecutiveErrors || 0);
  const lastTool = String(stepContext.lastTool || '');
  const isComplexPlan = Boolean(stepContext.isComplexPlan);

  // 1) Escalation: หากเพิ่งเกิด Error หรือติด Stall ให้ยกระดับเป็น heavy ทันทีเพื่อแก้ปัญหาให้แม่น
  if (consecutiveErrors > 0 || stepContext.lastToolFailed) {
    return { tier: 'heavy', reason: 'ยกระดับเป็นโมเดลหนักเพื่อวิเคราะห์และกู้คืน Error', score: 90 };
  }

  // 2) Step-Level Optimization: รอบอ่าน/ค้นหาข้อมูลทั่วไปใช้โมเดลเบาเร็ว (light)
  // งานสร้างเว็บ: รอบหลังอ่านไฟล์คือรอบเขียนโค้ด ใช้โมเดลเบาแล้ว CSS/หน้าตาออกมาแย่ (28 ธ.ค. 2026)
  if (stepIndex > 0 && /^(?:read_file|list_files|search_text|web_search|web_read)$/.test(lastTool) && !isComplexPlan && !stepContext.isWebBuild) {
    return { tier: 'light', reason: 'รอบประมวลผลผลอ่าน/ค้นหา — ใช้โมเดลเบาเพื่อความรวดเร็ว', score: 25 };
  }

  // 3) Prompt-Level Classification
  const isHeavyKeyword = HEAVY_TASK_RE.test(text);
  const isLightKeyword = LIGHT_TASK_RE.test(text) && !isHeavyKeyword;
  let score = 40;
  if (len > 1200 || isComplexPlan) score += 35;
  else if (len > 350) score += 15;
  else if (len < 120 && !isHeavyKeyword) score -= 15;

  if (isHeavyKeyword) score += 30;
  if (isLightKeyword) score -= 25;

  if (score >= 65) {
    return { tier: 'heavy', reason: 'งานซับซ้อน/หลายไฟล์ — เลือกโมเดลหนักเพื่อความแม่นยำ', score };
  }
  if (score <= 30 && !stepContext.isWebBuild) {
    return { tier: 'light', reason: 'งานเบา/ตอบไว — ใช้โมเดลเล็กประหยัดโควตาและเร็ว', score };
  }
  return { tier: 'medium', reason: 'งานมาตรฐาน — ใช้โมเดลระดับกลางที่สมดุล', score };
}

/**
 * ให้คะแนนความเหมาะสมของโมเดลเทียบกับ Tier ของงาน
 * เพื่อจัดลำดับ Candidate ใน Pool โดยไม่ทำลายระบบ Sticky/Trust เดิม
 * @param {'light'|'medium'|'heavy'} modelTier
 * @param {'light'|'medium'|'heavy'} taskTier
 * @returns {number}
 */
export function scoreModelForTaskTier(modelTier = 'medium', taskTier = 'medium') {
  if (modelTier === taskTier) return 35;
  if (taskTier === 'light') {
    return modelTier === 'medium' ? 10 : -15; // งานเบาหลีกเลี่ยงการใช้โมเดลหนักโดยไม่จำเป็น
  }
  if (taskTier === 'heavy') {
    return modelTier === 'medium' ? 8 : -25; // งานหนักหลีกเลี่ยงโมเดลเล็กเกินไป
  }
  return 10;
}

/**
 * แตกหัวข้องานอิสระออกจาก Prompt เพื่อส่งให้หลาย Model รันขนานกัน (Parallel Sub-Workers)
 * @param {string} rawPrompt
 * @returns {string[]}
 */
export function splitIndependentSubtasks(rawPrompt = '') {
  const lines = String(rawPrompt || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const items = [];
  for (const line of lines) {
    const m = line.match(/^(?:\d+[.)]|[-*•])\s+(.{8,})$/);
    if (m) items.push(m[1].trim());
  }
  return items.slice(0, 6);
}
