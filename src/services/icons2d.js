/**
 * ============================================================================
 * 2D Flat Vector Icon Registry (src/services/icons2d.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   ศูนย์รวมไอคอนภาพ 2D แบบ Flat Vector SVG สำหรับใช้ทั่วทั้งโปรแกรม Telmenty Agent AI
 *   แทนที่การใช้ Emoji เพื่อให้ดีไซน์คมชัด ทันสมัย และสื่อความหมายทันทีเมื่อ Hover (RULE-20)
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-27 | Thanaphon Phetsuwan | สร้างโมดูล 2D Flat Vector SVG Icons สำหรับ Chat, Tool Cards, Steps และ Settings
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICON_PATHS = {
  agent: '<rect x="3" y="4" width="10" height="8.5" rx="2.5"/><path d="M8 2v2M5.8 8h.01M10.2 8h.01M5.5 10.5h5" stroke-linecap="round"/>',
  user: '<circle cx="8" cy="5.5" r="2.5"/><path d="M3.2 13.5c.8-2.3 2.7-3.5 4.8-3.5s4 1.2 4.8 3.5" stroke-linecap="round"/>',
  brain: '<path d="M6 3.5a2.2 2.2 0 0 0-2.2 2.2c0 .4.1.8.3 1.1A2.3 2.3 0 0 0 3 8.8c0 1.2.9 2.2 2.1 2.3a2 2 0 0 0 2.9 1.4V3.5A2 2 0 0 0 6 3.5Z"/><path d="M10 3.5a2.2 2.2 0 0 1 2.2 2.2c0 .4-.1.8-.3 1.1A2.3 2.3 0 0 1 13 8.8c0 1.2-.9 2.2-2.1 2.3A2 2 0 0 1 8 12.5V3.5a2 2 0 0 1 2 0Z"/>',
  tool: '<path d="M10.2 2.5a3.2 3.2 0 0 0-3 4.3L3 11l2 2 4.2-4.2a3.2 3.2 0 0 0 4.3-3l-1.9 1.9-1.5-1.5 1.9-1.9Z" stroke-linejoin="round"/>',
  fileEdit: '<path d="M9.5 2.5H4.5A1.5 1.5 0 0 0 3 4v8a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 13 12V6L9.5 2.5Z"/><path d="M9.5 2.5V6H13M5.5 9.5h5M5.5 11.5h3" stroke-linecap="round"/>',
  check: '<circle cx="8" cy="8" r="5.8"/><path d="M5.4 8.2 7.2 10l3.5-3.8" stroke-linecap="round" stroke-linejoin="round"/>',
  error: '<circle cx="8" cy="8" r="5.8"/><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" stroke-linecap="round"/>',
  warn: '<path d="M8 2.4 14 13H2L8 2.4Z" stroke-linejoin="round"/><path d="M8 6.4v3.2M8 11.4h.01" stroke-linecap="round"/>',
  pending: '<circle cx="8" cy="8" r="5.8"/><path d="M8 4.8V8l2.2 1.4" stroke-linecap="round"/>',
  sync: '<path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.67M13.5 2.5v2.7h-2.7" stroke-linecap="round" stroke-linejoin="round"/>',
  link: '<path d="M6.5 9.5 9.5 6.5M7 4.5l1.3-1.3a2.5 2.5 0 0 1 3.5 3.5L10.5 8M5.5 8 4.2 9.3a2.5 2.5 0 0 0 3.5 3.5L9 11.5" stroke-linecap="round"/>',
  trash: '<path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" stroke-linecap="round" stroke-linejoin="round"/>',
  edit: '<path d="M11.2 2.8a1.5 1.5 0 0 1 2.1 2.1L6 12.2l-2.8.7.7-2.8 7.3-7.3Z" stroke-linejoin="round"/>',
  pin: '<path d="M9.5 2.5 13.5 6.5 11.5 8.5l-.8-.8-2.6 2.6.5 1.7-1.4 1.4-2.1-2.1-2.6 2.6-.7-.7 2.6-2.6-2.1-2.1 1.4-1.4 1.7.5 2.6-2.6-.8-.8 2-2Z" stroke-linejoin="round"/>',
  stop: '<rect x="3.5" y="3.5" width="9" height="9" rx="1.6"/>',
  image: '<rect x="2.5" y="3" width="11" height="10" rx="1.8"/><circle cx="6" cy="6.5" r="1"/><path d="M3.5 11.5 6.8 8.3l2.3 2.2 1.8-1.7 1.8 2.7" stroke-linecap="round" stroke-linejoin="round"/>',
  sparkles: '<path d="M8 2.2 9.2 5.8 12.8 7 9.2 8.2 8 11.8 6.8 8.2 3.2 7 6.8 5.8 8 2.2Z" stroke-linejoin="round"/>',
  fileRead: '<path d="M9.5 2.5H4.5A1.5 1.5 0 0 0 3 4v8a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 13 12V6L9.5 2.5Z"/><path d="M9.5 2.5V6H13M5.5 8h5M5.5 10.5h4" stroke-linecap="round"/>',
  fileJson: '<path d="M5.5 3.5c-1 0-1.5.5-1.5 1.5v1.8c0 .7-.4 1.2-1 1.2.6 0 1 .5 1 1.2V11c0 1 .5 1.5 1.5 1.5M10.5 3.5c1 0 1.5.5 1.5 1.5v1.8c0 .7.4 1.2 1 1.2-.6 0-1 .5-1 1.2V11c0 1-.5 1.5-1.5 1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  fileCode: '<path d="M5.5 5.2 2.8 8l2.7 2.8M10.5 5.2 13.2 8l-2.7 2.8M8.8 4 7.2 12" stroke-linecap="round" stroke-linejoin="round"/>',
  terminal: '<rect x="2.5" y="3" width="11" height="10" rx="1.8"/><path d="M5 6.5 7 8.2 5 10M8.2 10h2.8" stroke-linecap="round" stroke-linejoin="round"/>',
  search: '<circle cx="7.2" cy="7.2" r="4.2"/><path d="M10.4 10.4 13.5 13.5" stroke-linecap="round"/>',
  globe: '<circle cx="8" cy="8" r="5.5"/><path d="M2.8 8h10.4M8 2.5c1.8 1.6 1.8 9.4 0 11M8 2.5c-1.8 1.6-1.8 9.4 0 11" stroke-linecap="round"/>',
  plan: '<rect x="3" y="2.8" width="10" height="10.4" rx="1.6"/><path d="M5.5 6h5M5.5 8.5h5M5.5 11h3" stroke-linecap="round"/>',
  translate: '<path d="M2.8 4.5h6.4M6 3v1.5M4 4.5c.3 2.2 1.6 4 3.4 5.2M7.6 4.5c-.4 1.8-1.5 3.4-3.1 4.6M9.2 13l2-5.5 2 5.5M9.8 11.4h2.8" stroke-linecap="round" stroke-linejoin="round"/>'
};

/**
 * สร้าง Element <svg> ภาพ 2D Flat Vector ตามชื่อไอคอน
 * @param {string} name ชื่อไอคอนใน ICON_PATHS
 * @param {number} size ขนาดความกว้าง/สูง (px)
 * @param {string} className คลาส CSS เพิ่มเติม
 * @returns {SVGSVGElement}
 */
export function createIcon2D(name, size = 15, className = 'icon-2d') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add(...String(className).split(/\s+/).filter(Boolean));
  svg.innerHTML = ICON_PATHS[name] || ICON_PATHS.sparkles;
  return svg;
}
