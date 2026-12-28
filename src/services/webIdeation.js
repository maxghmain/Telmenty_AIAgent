/**
 * ============================================================================
 * บริการวิเคราะห์โจทย์สร้างเว็บปลายเปิดและถอดแบบอ้างอิง (src/services/webIdeation.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   เมื่อผู้ใช้สั่งงานแบบปลายเปิดหรืออ้างอิงเว็บไซต์จริง (เช่น "พัฒนาเว็บขายของออนไลน์แบบ Shopee
 *   คิดไปเองได้เลย และไปดูตัวอย่างในเน็ตแล้วถอดแบบมา") ระบบต้องไม่หยุดถามรายละเอียดซ้ำ
 *   แต่ต้องแตกโจทย์เป็นสเปกผลิตภัณฑ์อัตโนมัติ พร้อมบังคับให้ค้นคว้าโครงสร้าง/ดีไซน์จริงจากเน็ต
 *   และสร้างโค้ดให้สมบูรณ์รันได้จริงบน Localhost ตั้งแต่ต้นจนจบ
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-28 | Thanaphon Phetsuwan | สร้าง WebIdeationService (v2.16.0) ตามคำสั่งผู้ใช้
 */

const KNOWN_REFERENCE_SITES = [
  'shopee', 'lazada', 'amazon', 'ebay', 'alibaba', 'temu', 'shein',
  'airbnb', 'agoda', 'booking', 'traveloka', 'grab', 'lineman',
  'netflix', 'youtube', 'spotify', 'tiktok', 'instagram', 'facebook', 'twitter', 'x.com',
  'notion', 'trello', 'linear', 'figma', 'shopify', 'stripe', 'claude', 'chatgpt'
];

const WEB_BUILD_INTENT_RE = /(?:เว็บ|เว็บไซต์|เว็บแอป|แพลตฟอร์ม|ระบบขายของ|ร้านค้าออนไลน์|อีคอมเมิร์ซ|หน้าเว็บ|web\s*app|website|web\s*page|landing\s*page|dashboard|e-?commerce|storefront|marketplace|clone|ถอดแบบ)/i;
const OPEN_ENDED_HINT_RE = /(?:คิดไปเอง|คิดเองได้เลย|ไม่มีขอบเขต|ตามใจ|อัตโนมัติ|เหมือน|คล้าย|เช่น|แนว|แบบ|ตัวอย่างในเน็ต|ดูตัวอย่าง|ถอดแบบ|inspiration|like\s+[a-z0-9]+|similar\s+to)/i;

/**
 * ตรวจจับว่าคำสั่งผู้ใช้เป็นงานสร้างเว็บ/แอปแบบปลายเปิดหรืออ้างอิงเว็บไซต์ตัวอย่างหรือไม่
 * @param {string} userText
 */
export function detectOpenEndedWebBuild(userText) {
  const text = String(userText || '').trim();
  const isWebBuild = WEB_BUILD_INTENT_RE.test(text);
  const isOpenEnded = isWebBuild && OPEN_ENDED_HINT_RE.test(text);

  let referenceSite = '';
  const lower = text.toLowerCase();
  for (const site of KNOWN_REFERENCE_SITES) {
    if (lower.includes(site)) {
      referenceSite = site === 'x.com' ? 'X' : site.charAt(0).toUpperCase() + site.slice(1);
      break;
    }
  }

  // Fallback จับรูปแบบ "เหมือน <ชื่อเว็บ>" หรือ "like <Site>"
  if (!referenceSite && isWebBuild) {
    const m = text.match(/(?:เหมือน|คล้าย|เช่น|แบบ|like|similar\s+to)\s+([A-Za-z0-9.-]{3,28})/i);
    if (m?.[1] && !/^(?:นี้|นั้น|เดิม|ทั่วไป|ปกติ|this|that)$/i.test(m[1])) {
      referenceSite = m[1];
    }
  }

  let domainCategory = 'general';
  if (/ขายของ|ร้านค้า|อีคอมเมิร์ซ|shop|commerce|marketplace|shopee|lazada|amazon|temu/i.test(text)) {
    domainCategory = 'ecommerce';
  } else if (/จอง|โรงแรม|ที่พัก|booking|agoda|airbnb|traveloka/i.test(text)) {
    domainCategory = 'booking';
  } else if (/dashboard|admin|analytics|crm|erp/i.test(text)) {
    domainCategory = 'dashboard';
  } else if (/ดูหนัง|สตรีม|วิดีโอ|เพลง|netflix|youtube|spotify|social/i.test(text)) {
    domainCategory = 'media';
  }

  return {
    isWebBuild,
    isOpenEnded,
    referenceSite,
    domainCategory
  };
}

/**
 * สร้าง System Directive สำหรับงานสร้างเว็บอัตโนมัติ + ถอดแบบจากเว็บอ้างอิงจริง
 * @param {string} userText
 */
export function buildWebIdeationDirective(userText) {
  const info = detectOpenEndedWebBuild(userText);
  if (!info.isWebBuild) return '';

  const refTarget = info.referenceSite || (info.domainCategory === 'ecommerce' ? 'Shopee / modern e-commerce' : 'modern web app');
  const lines = [
    '[AUTONOMOUS_WEB_IDEATION_AND_CLONE_PROTOCOL]',
    `ตรวจพบงานพัฒนาเว็บ (${info.domainCategory}${info.referenceSite ? ` • Reference: ${info.referenceSite}` : ''}) — จงปฏิบัติตามขั้นตอนต่อไปนี้จนโปรเจกต์รันใช้งานได้จริง 100%:`,
    '1) ห้ามหยุดถามผู้ใช้: หากโจทย์ปลายเปิดหรือไม่ได้ระบุรายละเอียดย่อย จงคิดสเปกทั้งหมดเองทันที (ชื่อแบรนด์, ชุดสี, โครงสร้างหน้า, ฟีเจอร์หลัก, และ Mock/Seed Data ภาษาไทย/อังกฤษที่สมจริง)',
    // ค้นเว็บตัวอย่างเฉพาะเมื่อผู้ใช้อ้างอิงเว็บจริง การบังคับค้นทุกงานทำให้ช้า (28 ธ.ค. 2026)
    info.referenceSite
      ? `2) ศึกษาโครงหน้าของ ${refTarget} ไม่เกิน 2 หน้าด้วย web_search / web_read แล้วออกแบบของเราเอง ห้ามคัดลอกโลโก้ ชื่อแบรนด์ หรือหน้าตาทั้งหมด (ห้ามบายพาส CAPTCHA)`
      : '2) ไม่ต้องค้นเว็บตัวอย่าง ให้เริ่มจากโครงตั้งต้นทันที',
    '2.0) อ่านเอกสารคำสั่ง/สเปกใน Workspace ก่อนเลือกเครื่องมือ หากระบุ framework (เช่น React Router, Next.js, Tailwind) ต้องใช้ตามนั้นและห้ามเรียก scaffold_web',
    '2.1) โปรเจกต์ใหม่ที่ไม่ได้กำหนด framework (ยังไม่มี package.json / index.html) ให้เรียก scaffold_web ก่อน แล้วแก้เนื้อหาและเพิ่มส่วนที่โจทย์ต้องการ ใช้ตัวแปรสีและคลาสใน src/styles.css ห้ามลบระบบดีไซน์ ถ้ามีโปรเจกต์อยู่แล้วให้ใช้เครื่องมือและสไตล์เดิมของโปรเจกต์ ใช้ React หรือเครื่องมืออื่นเมื่อผู้ใช้ระบุ',
    '2.2) เกณฑ์คุณภาพก่อนส่ง: ใช้งานได้ที่กว้าง 375 / 768 / 1440px, contrast ระดับ WCAG AA, ใช้ HTML ถูกความหมาย (header/nav/main/footer, label คู่ input, alt), กดด้วยคีย์บอร์ดได้',
    '3) เขียนโค้ดให้ครบทั้งโปรเจกต์ (ห้ามสร้างไฟล์ Stub/ไม่กี่บรรทัดแล้วหยุด!): สร้างโครงสร้างโปรเจกต์ให้ครบทุกไฟล์ที่ต้องใช้ (package.json, หน้าหลัก, Components ย่อย, State/Cart/Filter Logic, CSS Local 100%, Security Headers) และห้ามใส่ TODO / placeholder / โค้ดย่อเด็ดขาด; ห้ามใช้ CDN ภายนอก (ใช้ 2D SVG/CSS Icons และไฟล์ Local เท่านั้น)',
    '4) รันจริงและตรวจหน้าเว็บด้วยตัวเอง: หลังเขียนไฟล์ครบ จงรัน npm install (ถ้ามี package.json), รัน build/test ให้ผ่าน, เปิด Dev Server แบบ background: true แล้วเรียก web_visit ไปที่ http://localhost:<PORT> เพื่อตรวจ Console/Network Errors ให้เป็น 0 ก่อนสรุปส่งงานผู้ใช้'
  ];

  return lines.join('\n');
}
