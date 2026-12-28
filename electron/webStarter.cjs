/**
 * โครงเว็บตั้งต้นของ Telmenty (เครื่องมือ scaffold_web)
 * บริบทธุรกิจ: เดิม Agent เขียน CSS ใหม่ทุกงาน ช้า หน้าตาไม่คงที่ และบางครั้งลืมผูกไฟล์สไตล์
 * จึงฝังระบบดีไซน์ของเราเอง (ไม่ลอกแบรนด์ใด) แบบ offline ไม่ใช้ CDN [RULE-9, RULE-14, RULE-20]
 * ห้ามเขียนทับโปรเจกต์ที่มีอยู่ [RULE-21] (28 ธ.ค. 2026 Thanaphon Phetsuwan อนุมัติ)
 */
'use strict';

const KINDS = ['landing', 'dashboard', 'store'];

const STYLES = `/* ระบบดีไซน์: ปรับสีแบรนด์ที่ --brand จุดเดียว */
:root {
  --brand: #2f5bea;
  --brand-ink: #ffffff;
  --bg: #f7f8fb;
  --surface: #ffffff;
  --text: #171a22;
  --muted: #565d6d;
  --line: #e2e5ec;
  --radius: 14px;
  --shadow: 0 1px 2px rgb(16 24 40 / 6%), 0 8px 24px rgb(16 24 40 / 8%);
  --space-1: 0.5rem;
  --space-2: 1rem;
  --space-3: 1.5rem;
  --space-4: 3rem;
  color-scheme: light;
}
:root[data-theme="dark"] {
  --brand: #8aa4ff;
  --brand-ink: #0d1020;
  --bg: #0f1218;
  --surface: #181c25;
  --text: #eef0f6;
  --muted: #a9b0c0;
  --line: #2b313e;
  color-scheme: dark;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font: 1rem/1.6 "Noto Sans Thai", "Noto Sans", system-ui, "Leelawadee UI", "Segoe UI", sans-serif;
}
h1, h2, h3 { line-height: 1.25; margin: 0 0 var(--space-2); }
h1 { font-size: clamp(2rem, 5vw, 3.25rem); }
h2 { font-size: clamp(1.4rem, 3vw, 2rem); }
p { margin: 0 0 var(--space-2); }
a { color: var(--brand); }
img, svg { max-width: 100%; }
:focus-visible { outline: 3px solid var(--brand); outline-offset: 2px; }
.container { width: min(1120px, 100% - 2rem); margin-inline: auto; }
.topbar { position: sticky; top: 0; z-index: 10; background: var(--surface); border-bottom: 1px solid var(--line); }
.topbar .container { display: flex; align-items: center; gap: var(--space-2); min-height: 64px; }
.topbar nav { display: flex; gap: var(--space-2); margin-left: auto; overflow-x: auto; }
.topbar nav a { color: var(--muted); text-decoration: none; white-space: nowrap; }
.topbar nav a:hover { color: var(--text); }
.brand { font-weight: 700; white-space: nowrap; }
.section { padding-block: var(--space-4); }
.hero { text-align: center; }
.hero p { max-width: 60ch; margin-inline: auto; color: var(--muted); }
.grid { display: grid; gap: var(--space-3); grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow); padding: var(--space-3); }
.card p { color: var(--muted); }
.thumb { aspect-ratio: 4 / 3; border-radius: 10px; background: linear-gradient(135deg, var(--brand), var(--line)); margin-bottom: var(--space-2); }
.stat { font-size: 2rem; font-weight: 700; }
.btn { display: inline-flex; align-items: center; justify-content: center; gap: var(--space-1); min-height: 44px; padding: 0 1.25rem; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; text-decoration: none; cursor: pointer; }
.btn-primary { background: var(--brand); border-color: var(--brand); color: var(--brand-ink); }
.icon-btn { width: 44px; padding: 0; }
.field { display: grid; gap: var(--space-1); margin-bottom: var(--space-2); }
.field input, .field textarea, .field select { min-height: 44px; padding: 0.5rem 0.75rem; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); color: var(--text); font: inherit; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 0.75rem; text-align: left; border-bottom: 1px solid var(--line); }
footer { border-top: 1px solid var(--line); color: var(--muted); padding-block: var(--space-3); }
@media (max-width: 600px) { .section { padding-block: var(--space-3); } }
@media (prefers-reduced-motion: no-preference) { .card, .btn { transition: transform 0.15s ease; } .card:hover, .btn:hover { transform: translateY(-2px); } }
`;

const MAIN_JS = `import './styles.css';

const root = document.documentElement;
const toggle = document.querySelector('[data-theme-toggle]');
const preferred = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
root.dataset.theme = localStorage.getItem('theme') || preferred;
toggle?.addEventListener('click', () => {
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('theme', root.dataset.theme);
});
`;

// Security Headers ของเซิร์ฟเวอร์ทดสอบ เครื่อง Production ต้องตั้ง CSP/HSTS ที่ตัว Host อีกครั้ง [RULE-5]
const VITE_CONFIG = `const headers = { 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' };

export default { server: { headers }, preview: { headers } };
`;

const TEXT = {
  th: { features: 'จุดเด่น', contact: 'ติดต่อเรา', start: 'เริ่มใช้งาน', theme: 'สลับธีมสว่าง/มืด', name: 'ชื่อ', message: 'ข้อความ', send: 'ส่ง', overview: 'ภาพรวม', list: 'รายการล่าสุด', item: 'รายการ', status: 'สถานะ', done: 'สำเร็จ', products: 'สินค้า', add: 'ใส่ตะกร้า', lead: 'ข้อความแนะนำสั้นๆ ที่บอกว่าเว็บนี้ช่วยอะไร' },
  en: { features: 'Features', contact: 'Contact', start: 'Get started', theme: 'Toggle light/dark theme', name: 'Name', message: 'Message', send: 'Send', overview: 'Overview', list: 'Recent items', item: 'Item', status: 'Status', done: 'Done', products: 'Products', add: 'Add to cart', lead: 'A short line that says what this site does for you' }
};

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function body(kind, t, name) {
  const cards = (inner) => [1, 2, 3].map(inner).join('\n');
  const contact = `      <section class="section container" id="contact">
        <h2>${t.contact}</h2>
        <form class="card">
          <div class="field"><label for="name">${t.name}</label><input id="name" name="name" autocomplete="name" required></div>
          <div class="field"><label for="message">${t.message}</label><textarea id="message" name="message" rows="4" required></textarea></div>
          <button class="btn btn-primary" type="submit">${t.send}</button>
        </form>
      </section>`;
  if (kind === 'dashboard') {
    return `      <section class="section container" id="features">
        <h1>${t.overview}</h1>
        <div class="grid">
${cards((n) => `          <article class="card"><p>${t.item} ${n}</p><p class="stat">${n * 128}</p></article>`)}
        </div>
      </section>
      <section class="section container" id="contact">
        <h2>${t.list}</h2>
        <div class="card table-wrap">
          <table>
            <thead><tr><th scope="col">${t.item}</th><th scope="col">${t.status}</th></tr></thead>
            <tbody>
${cards((n) => `              <tr><td>${t.item} ${n}</td><td>${t.done}</td></tr>`)}
            </tbody>
          </table>
        </div>
      </section>`;
  }
  if (kind === 'store') {
    return `      <section class="section container" id="features">
        <h1>${t.products}</h1>
        <div class="grid">
${cards((n) => `          <article class="card"><div class="thumb" role="img" aria-label="${t.item} ${n}"></div><h3>${t.item} ${n}</h3><p>฿${n * 290}</p><button class="btn btn-primary" type="button">${t.add}</button></article>`)}
        </div>
      </section>
${contact}`;
  }
  return `      <section class="section container hero">
        <h1>${name}</h1>
        <p>${t.lead}</p>
        <a class="btn btn-primary" href="#contact">${t.start}</a>
      </section>
      <section class="section container" id="features">
        <h2>${t.features}</h2>
        <div class="grid">
${cards((n) => `          <article class="card"><h3>${t.features} ${n}</h3><p>${t.lead}</p></article>`)}
        </div>
      </section>
${contact}`;
}

// สเปกที่ระบุ framework ต้องมาก่อนโครงตั้งต้น เคยเกิดเคสสั่ง React Router แต่ได้ Vite ธรรมดา
const FRAMEWORK_RE = /React Router|Next\.js|Nuxt|SvelteKit|Angular|Vue(?:\.js)?\b|Laravel|\bReact\b|Tailwind/i;

/** คืนชื่อ framework ที่เอกสารสเปกระบุไว้ หรือค่าว่าง */
function findRequiredFramework(texts = []) {
  for (const text of texts) {
    const hit = String(text || '').match(FRAMEWORK_RE);
    if (hit) return hit[0];
  }
  return '';
}

/** คืนรายการไฟล์ของโครงตั้งต้น ยังไม่เขียนลงดิสก์ */
function buildStarterFiles({ kind = 'landing', name = 'My Website', lang = 'th' } = {}) {
  const type = KINDS.includes(kind) ? kind : 'landing';
  const code = lang === 'en' ? 'en' : 'th';
  const t = TEXT[code];
  const title = escapeHtml(String(name).trim().slice(0, 60) || 'My Website');
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'web-app';
  const html = `<!doctype html>
<html lang="${code}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws:">
    <title>${title}</title>
    <link rel="icon" href="data:,">
    <link rel="stylesheet" href="/src/styles.css">
  </head>
  <body>
    <header class="topbar">
      <div class="container">
        <span class="brand">${title}</span>
        <nav aria-label="main"><a href="#features">${t.features}</a><a href="#contact">${t.contact}</a></nav>
        <button class="btn icon-btn" type="button" data-theme-toggle aria-label="${t.theme}" title="${t.theme}">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10z"/></svg>
        </button>
      </div>
    </header>
    <main>
${body(type, t, title)}
    </main>
    <footer><div class="container">© ${title}</div></footer>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
`;
  const pkg = {
    name: slug,
    private: true,
    version: '0.1.0',
    type: 'module',
    scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' },
    devDependencies: { vite: '^6.0.0' }
  };
  return [
    { path: 'package.json', content: `${JSON.stringify(pkg, null, 2)}\n` },
    { path: 'vite.config.js', content: VITE_CONFIG },
    { path: 'index.html', content: html },
    { path: 'src/styles.css', content: STYLES },
    { path: 'src/main.js', content: MAIN_JS }
  ];
}

module.exports = { buildStarterFiles, findRequiredFramework, KINDS };
