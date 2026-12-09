/**
 * ============================================================================
 * ตัวแยกคำสั่งชุดใหญ่แบบ Antigravity (src/services/directiveDecomposer.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   Reverse-Engineer หลักการของ Antigravity / Claude Code:
 *   เมื่อผู้ใช้ส่งคำสั่งขนาดใหญ่ที่มีหลายหัวข้อ ไม่ควรส่งก้อนเดียวให้ Free API (จะติด TPM Limit และหลุดโฟกัส)
 *   โมดูลนี้จะแยกคำสั่งตามหัวข้อ (# / ## / ###) ออกเป็น:
 *     1) Pinned Rules (กฎเหล็กที่ปักหมุดไว้ใน System Prompt)
 *     2) Context Summary (บริบท/พาธอ้างอิง)
 *     3) Execution Stages (รายการขั้นตอนย่อยที่ส่งให้ AI ทำทีละขั้นแบบประหยัด Token)
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-26 | Thanaphon Phetsuwan | สร้าง DirectiveDecomposer เลียนแบบ Antigravity Task Pipeline
 */

function classifySection(title, body) {
  const t = `${title} ${body.slice(0, 120)}`.toLowerCase();
  if (/rule|strict|security|hardening|กฎเหล็ก|ข้อห้าม|directive/.test(t)) return 'rules';
  if (/context|protocol|tech stack|path|สถาปัตยกรรม|บริบท|อ้างอิง/.test(t)) return 'context';
  if (/post-development|diary|html|mdskill|mdlog|ส่งมอบ|รายงาน/.test(t)) return 'postdev';
  return 'task';
}

function splitLongBody(title, body, maxChunkChars = 1400) {
  if (body.length <= maxChunkChars) {
    return [{ title, body }];
  }
  const lines = body.split(/\r?\n/);
  const chunks = [];
  let buf = [];
  let idx = 1;
  for (const line of lines) {
    buf.push(line);
    if (buf.join('\n').length >= maxChunkChars) {
      chunks.push({ title: `${title} (Part ${idx++})`, body: buf.join('\n') });
      buf = [];
    }
  }
  if (buf.length > 0) {
    chunks.push({ title: chunks.length ? `${title} (Part ${idx})` : title, body: buf.join('\n') });
  }
  return chunks;
}

/**
 * แยกคำสั่งชุดใหญ่ตามหัวข้อ Markdown เป็นชุดย่อยสำหรับส่งให้ AI API ทีละ Stage
 * @param {string} rawText
 */
export function decomposeLargeDirective(rawText) {
  const text = String(rawText || '').trim();
  const headingMatches = [...text.matchAll(/^#{1,3}\s+(.+)$/gm)];

  // ถ้าข้อความสั้นหรือไม่มีหัวข้อหลายส่วน ให้ทำงานแบบ Single-Turn ปกติ
  if (headingMatches.length < 2 && text.length < 900) {
    return {
      isComplex: false,
      pinnedRules: '',
      contextSummary: '',
      stages: [{ id: 1, title: 'Execute User Request', category: 'task', prompt: text, status: 'pending' }]
    };
  }

  const sections = [];
  for (let i = 0; i < headingMatches.length; i++) {
    const start = headingMatches[i].index + headingMatches[i][0].length;
    const end = i + 1 < headingMatches.length ? headingMatches[i + 1].index : text.length;
    const title = headingMatches[i][1].replace(/[*`]/g, '').trim();
    const body = text.slice(start, end).trim();
    if (body) {
      sections.push({ title, body, category: classifySection(title, body) });
    }
  }

  const ruleBlocks = [];
  const contextBlocks = [];
  const stages = [];
  let stepId = 1;

  for (const sec of sections) {
    if (sec.category === 'rules') {
      ruleBlocks.push(`[${sec.title}]\n${sec.body}`);
    } else if (sec.category === 'context') {
      contextBlocks.push(`[${sec.title}]\n${sec.body}`);
    } else {
      const subChunks = splitLongBody(sec.title, sec.body);
      for (const chunk of subChunks) {
        stages.push({
          id: stepId++,
          title: chunk.title.slice(0, 60),
          category: sec.category,
          prompt: `ดำเนินการเฉพาะหัวข้อนี้ให้สมบูรณ์:\n## ${chunk.title}\n${chunk.body}`,
          status: 'pending'
        });
      }
    }
  }

  // กรณีไม่มีหัวข้อ task เลย ให้สร้าง stage จากทุก section
  if (stages.length === 0) {
    stages.push({
      id: 1,
      title: 'Analyze & Execute Directive',
      category: 'task',
      prompt: text.slice(0, 2000),
      status: 'pending'
    });
  }

  return {
    isComplex: true,
    pinnedRules: ruleBlocks.join('\n\n').slice(0, 2500),
    contextSummary: contextBlocks.join('\n\n').slice(0, 2000),
    stages
  };
}

/**
 * สกัดรายการคำสั่งย่อย (Requirement Checklist) จาก Prompt ยาวๆ เพื่อให้ AI ทำครบทุกข้อไม่ตกหล่น (28 พ.ย. ผู้ใช้สั่ง)
 * @param {string} rawText
 * @returns {string[]}
 */
export function extractRequirementChecklist(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const items = [];
  for (const line of lines) {
    const m = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (m) {
      const clean = m[1].replace(/\*\*/g, '').trim();
      if (clean.length >= 6 && !/^http/i.test(clean)) {
        items.push(clean.slice(0, 180));
      }
    }
    if (items.length >= 12) break;
  }
  return items;
}
