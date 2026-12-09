/**
 * ============================================================================
 * ตัวแปลงและเรนเดอร์ Flowchart แบบ SVG Local 100% (src/services/flowchartRenderer.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   เมื่อผู้ใช้สั่งให้วางแผนก่อนดำเนินการ (Plan-First), AI จะส่งบล็อก ```flowchart
 *   หรือ ```mermaid มาพร้อมแผนงาน โมดูลนี้แปลงข้อความ Flowchart เป็น SVG
 *   แบบ Local 100% (ไม่ใช้ CDN ตาม RULE-9) เพื่อแสดงผลในหน้า Chat ทันที
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-30 | Thanaphon Phetsuwan | สร้าง Local SVG Flowchart Renderer (v2.23.0)
 */

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseNodeToken(token) {
  const raw = String(token || '').trim();
  // รองรับ A[Label], A{Decision}, A(Rounded), หรือ A เปล่าๆ
  const rect = raw.match(/^([A-Za-z0-9_-]+)\s*\[([^\]]+)\]$/);
  if (rect) return { id: rect[1], label: rect[2].trim(), shape: 'rect' };
  const diamond = raw.match(/^([A-Za-z0-9_-]+)\s*\{([^}]+)\}$/);
  if (diamond) return { id: diamond[1], label: diamond[2].trim(), shape: 'diamond' };
  const round = raw.match(/^([A-Za-z0-9_-]+)\s*\(([^)]+)\)$/);
  if (round) return { id: round[1], label: round[2].trim(), shape: 'round' };
  const idOnly = raw.match(/^([A-Za-z0-9_-]+)$/);
  if (idOnly) return { id: idOnly[1], label: idOnly[1], shape: 'rect' };
  return null;
}

/**
 * แปลงโค้ด flowchart / mermaid เป็นโครงสร้าง nodes และ edges
 * @param {string} source
 */
export function parseFlowchart(source) {
  const lines = String(source || '').split(/\r?\n/);
  const nodeMap = new Map();
  const edges = [];

  const ensureNode = (parsed) => {
    if (!parsed) return;
    const prev = nodeMap.get(parsed.id);
    if (!prev || (prev.label === prev.id && parsed.label !== parsed.id)) {
      nodeMap.set(parsed.id, parsed);
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^(?:flowchart|graph)\s+/i.test(trimmed) || trimmed.startsWith('%%')) continue;
    // แยก chain เช่น A[เริ่ม] --> B{ตรวจ?} -->|ผ่าน| C[จบ]
    const arrowRe = /\s*(?:--+>\s*(?:\|([^|]+)\|)?|->)\s*/g;
    const arrowMatches = [...trimmed.matchAll(arrowRe)];
    if (arrowMatches.length === 0) {
      const single = parseNodeToken(trimmed);
      if (single) ensureNode(single);
      continue;
    }

    const cleanTokens = trimmed.split(/\s*(?:--+>\s*(?:\|[^|]+\|)?|->)\s*/);
    for (let i = 0; i < cleanTokens.length - 1; i++) {
      const fromNode = parseNodeToken(cleanTokens[i]);
      const toNode = parseNodeToken(cleanTokens[i + 1]);
      if (fromNode && toNode) {
        ensureNode(fromNode);
        ensureNode(toNode);
        edges.push({
          from: fromNode.id,
          to: toNode.id,
          label: String(arrowMatches[i]?.[1] || '').trim()
        });
      }
    }
  }

  return {
    nodes: Array.from(nodeMap.values()),
    edges
  };
}

/**
 * สร้าง SVG Flowchart แบบ Top-Down พร้อม Arrowhead (Local 100%, Zero CDN)
 * @param {string} source
 */
export function renderFlowchartSvg(source) {
  const { nodes, edges } = parseFlowchart(source);
  if (nodes.length === 0) return '';

  const nodeW = 240;
  const nodeH = 44;
  const gapY = 34;
  const padX = 32;
  const padY = 24;
  const svgW = nodeW + padX * 2 + 60;
  const svgH = padY * 2 + nodes.length * nodeH + Math.max(0, nodes.length - 1) * gapY;

  const pos = new Map();
  nodes.forEach((n, idx) => {
    pos.set(n.id, {
      x: padX + 30,
      y: padY + idx * (nodeH + gapY),
      cx: padX + 30 + nodeW / 2,
      cy: padY + idx * (nodeH + gapY) + nodeH / 2
    });
  });

  const edgeSvgs = edges.map((e) => {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) return '';
    const x1 = a.cx;
    const y1 = a.y + nodeH;
    const x2 = b.cx;
    const y2 = b.y;
    const midY = (y1 + y2) / 2;
    const pathD = y2 >= y1
      ? `M ${x1} ${y1} L ${x2} ${y2 - 4}`
      : `M ${x1 + nodeW / 2} ${a.cy} C ${x1 + nodeW / 2 + 38} ${a.cy}, ${x2 + nodeW / 2 + 38} ${b.cy}, ${x2 + nodeW / 2 + 4} ${b.cy}`;
    const labelSvg = e.label
      ? `<text x="${x1 + 10}" y="${midY + 3}" fill="#93c5fd" font-size="11" font-family="Noto Sans, Segoe UI, sans-serif">${escapeXml(e.label)}</text>`
      : '';
    return `<path d="${pathD}" fill="none" stroke="#60a5fa" stroke-width="1.8" marker-end="url(#fc-arrow)" />${labelSvg}`;
  }).join('');

  const nodeSvgs = nodes.map((n) => {
    const p = pos.get(n.id);
    const fill = n.shape === 'diamond' ? '#1e293b' : '#13203d';
    const stroke = n.shape === 'diamond' ? '#f59e0b' : '#38bdf8';
    const rx = n.shape === 'round' ? 22 : (n.shape === 'diamond' ? 4 : 10);
    const label = n.label.length > 32 ? `${n.label.slice(0, 31)}…` : n.label;
    return `
      <g>
        <rect x="${p.x}" y="${p.y}" width="${nodeW}" height="${nodeH}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="1.6" />
        <text x="${p.cx}" y="${p.cy + 4}" text-anchor="middle" fill="#e8eefc" font-size="12.5" font-weight="600" font-family="Noto Sans, Noto Sans Thai, Segoe UI, sans-serif">${escapeXml(label)}</text>
      </g>
    `;
  }).join('');

  return `<svg class="flowchart-svg" viewBox="0 0 ${svgW} ${svgH}" width="100%" style="max-width:${svgW}px;height:auto;display:block;background:#0b1224;border:1px solid #24304d;border-radius:10px;" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <marker id="fc-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#60a5fa" />
      </marker>
    </defs>
    ${edgeSvgs}
    ${nodeSvgs}
  </svg>`;
}
