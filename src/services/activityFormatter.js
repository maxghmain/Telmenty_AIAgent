/**
 * ============================================================================
 * Activity Feed Formatter (src/services/activityFormatter.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   แปลงข้อมูล Tool Call ของ AI Agent ให้เป็นแถวสถานะแบบอ่านง่ายพร้อม Icon 2D,
 *   เลขบรรทัดที่อ่าน (#L1-150), และสรุปจำนวนบรรทัดที่เพิ่ม/ลบชัดเจน (28 พ.ย. ผู้ใช้สั่ง)
 */

function getBaseName(filePath) {
  const clean = String(filePath || '').trim();
  if (!clean) return '';
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean;
}

function pickFileIcon(filePath, fallback = 'fileRead') {
  const p = String(filePath || '').toLowerCase();
  if (/\.json$/i.test(p) || /\.jsonl$/i.test(p)) return 'fileJson';
  if (/\.(js|cjs|mjs|ts|tsx|jsx|py|html|css|sql|php)$/i.test(p)) return 'fileCode';
  return fallback;
}

/**
 * จัดรูปแบบรายการ Tool Activity สำหรับแสดงผลใน Chat Feed (MVVM Service Layer)
 * @param {object} msg
 */
export function formatToolActivity(msg = {}) {
  const tool = String(msg.tool || 'tool');
  const args = msg.args && typeof msg.args === 'object' ? msg.args : {};
  const diff = msg.diff && typeof msg.diff === 'object' ? msg.diff : null;
  const meta = msg.meta && typeof msg.meta === 'object' ? msg.meta : {};

  if (tool === 'read_file') {
    const fp = args.filePath || meta.path || '';
    const startLine = Number(args.startLine || meta.startLine || 1);
    const endLine = Number(args.endLine || meta.endLine || meta.totalLines || 0);
    const lineBadge = endLine > 0 ? `#L${startLine}-${endLine}` : `#L${startLine}+`;
    return {
      iconName: pickFileIcon(fp, 'fileRead'),
      verb: 'Analyzed',
      target: getBaseName(fp) || fp,
      fullTarget: fp,
      lineBadge,
      diffBadge: '',
      addedCount: 0,
      removedCount: 0,
      hasDeleted: false,
      tooltip: `อ่านไฟล์ ${fp} ช่วงบรรทัด ${lineBadge}`
    };
  }

  if (tool === 'edit_file' || tool === 'write_file') {
    const fp = diff?.path || args.filePath || '';
    const addedCount = Number(diff?.addedCount || 0);
    const removedCount = Number(diff?.removedCount || 0);
    const hasDeleted = removedCount > 0;
    const isNew = Boolean(diff?.isNewFile);
    const verb = isNew ? 'Created' : 'Edited';
    const diffBadge = hasDeleted
      ? `+${addedCount} / -${removedCount} (ลบ ${removedCount} บรรทัด)`
      : `+${addedCount} / -0 (ไม่มีการลบ)`;
    return {
      iconName: pickFileIcon(fp, 'fileEdit'),
      verb,
      target: getBaseName(fp) || fp,
      fullTarget: fp,
      lineBadge: '',
      diffBadge,
      addedCount,
      removedCount,
      hasDeleted,
      tooltip: `${verb}: ${fp} | เพิ่ม ${addedCount} บรรทัด, ลบ ${removedCount} บรรทัด`
    };
  }

  if (tool === 'run_command') {
    const cmd = String(args.command || '');
    return {
      iconName: 'terminal',
      verb: 'Ran',
      target: cmd.length > 68 ? `${cmd.slice(0, 68)}...` : cmd,
      fullTarget: cmd,
      lineBadge: '',
      diffBadge: '',
      addedCount: 0,
      removedCount: 0,
      hasDeleted: false,
      tooltip: `รันคำสั่ง: ${cmd}`
    };
  }

  if (tool === 'search_text' || tool === 'web_search') {
    const q = String(args.query || '');
    return {
      iconName: 'search',
      verb: 'Searched',
      target: q.length > 60 ? `${q.slice(0, 60)}...` : q,
      fullTarget: q,
      lineBadge: '',
      diffBadge: '',
      addedCount: 0,
      removedCount: 0,
      hasDeleted: false,
      tooltip: `ค้นหา: ${q}`
    };
  }

  if (tool === 'list_files') {
    const sub = String(args.subPath || '.');
    return {
      iconName: 'fileRead',
      verb: 'Listed',
      target: sub,
      fullTarget: sub,
      lineBadge: '',
      diffBadge: '',
      addedCount: 0,
      removedCount: 0,
      hasDeleted: false,
      tooltip: `สำรวจโฟลเดอร์: ${sub}`
    };
  }

  if (tool === 'web_visit' || tool === 'web_read') {
    const url = String(args.url || '');
    return {
      iconName: 'globe',
      verb: 'Visited',
      target: url.length > 60 ? `${url.slice(0, 60)}...` : url,
      fullTarget: url,
      lineBadge: '',
      diffBadge: '',
      addedCount: 0,
      removedCount: 0,
      hasDeleted: false,
      tooltip: `เปิดเว็บ: ${url}`
    };
  }

  if (tool === 'python_exec') {
    const purpose = String(args.purpose || '').trim() || 'Bulk Python Task';
    const lineCount = String(args.script || '').split(/\r?\n/).filter(Boolean).length;
    return {
      iconName: 'fileCode',
      verb: 'Python',
      target: purpose.length > 60 ? `${purpose.slice(0, 60)}...` : purpose,
      fullTarget: purpose,
      lineBadge: `${lineCount}L`,
      diffBadge: '',
      addedCount: 0,
      removedCount: 0,
      hasDeleted: false,
      tooltip: `รันสคริปต์ Python (${lineCount} บรรทัด): ${purpose}`
    };
  }

  if (tool === 'dispatch_subtasks') {
    const count = Array.isArray(args.subtasks) ? args.subtasks.length : 0;
    return {
      iconName: 'bolt',
      verb: 'Parallel',
      target: `แบ่งงานขนาน ${count} Sub-workers ข้ามโมเดล`,
      fullTarget: JSON.stringify(args.subtasks || []),
      lineBadge: `${count} tasks`,
      diffBadge: '',
      addedCount: 0,
      removedCount: 0,
      hasDeleted: false,
      tooltip: `รันงานย่อย ${count} รายการพร้อมกันบนหลายโมเดลใน Pool`
    };
  }

  return {
    iconName: 'tool',
    verb: tool,
    target: JSON.stringify(args).slice(0, 60),
    fullTarget: JSON.stringify(args),
    lineBadge: '',
    diffBadge: '',
    addedCount: 0,
    removedCount: 0,
    hasDeleted: false,
    tooltip: `${tool}: ${JSON.stringify(args)}`
  };
}

/**
 * แปลงเวลา milliseconds เป็นรูปแบบสั้นแบบ Antigravity เช่น "4.2s" หรือ "1m 46s" (30 พ.ย. ปรับปรุง UI)
 * @param {number} ms
 */
export function formatElapsedMs(ms) {
  const totalSec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (totalSec < 60) return `${(Math.max(0, Number(ms || 0)) / 1000).toFixed(1)}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${secs}s`;
}

/**
 * สกัดรายละเอียดผลลัพธ์ของ Tool แต่ละประเภทอย่างปลอดภัยและจำกัดขนาด (MVVM Service Layer)
 * เพื่อให้แถบสถานะ UI กดเปิดดูได้ว่า Agent ทำอะไรไป อ่านอะไร หรือได้ผลลัพธ์อะไร (30 พ.ย. ผู้ใช้สั่ง)
 * @param {string} tool
 * @param {object} args
 * @param {any} result
 */
export function buildToolDetailPayload(tool, args = {}, result = {}) {
  const safeArgs = args && typeof args === 'object' ? args : {};
  const res = result && typeof result === 'object' ? result : { raw: String(result ?? '') };
  const clip = (val, max = 3500) => {
    const s = String(val ?? '');
    return s.length > max ? `${s.slice(0, max)}\n... [แสดงผล ${max}/${s.length} ตัวอักษร]` : s;
  };

  if (res.error && !res.stdout && !res.content) {
    return { summaryType: 'error', body: clip(res.error, 2000) };
  }

  if (tool === 'read_file') {
    const start = Number(safeArgs.startLine || res.startLine || 1);
    const end = Number(safeArgs.endLine || res.endLine || res.totalLines || 0);
    const content = res.content ?? res.text ?? res.preview ?? '';
    return {
      summaryType: 'read',
      path: safeArgs.filePath || res.path || '',
      range: end > 0 ? `L${start}-${end}` : `L${start}+`,
      totalLines: Number(res.totalLines || 0),
      body: clip(content)
    };
  }

  if (tool === 'run_command' || tool === 'python_exec') {
    const parts = [];
    if (safeArgs.command) parts.push(`$ ${safeArgs.command}`);
    if (safeArgs.purpose) parts.push(`# ${safeArgs.purpose}`);
    if (typeof res.exitCode === 'number') parts.push(`exitCode: ${res.exitCode}`);
    if (res.stdout) parts.push(String(res.stdout).trimEnd());
    if (res.stderr) parts.push(`[stderr]\n${String(res.stderr).trimEnd()}`);
    if (res.error) parts.push(`[error] ${res.error}`);
    return {
      summaryType: 'command',
      command: safeArgs.command || safeArgs.purpose || '',
      exitCode: typeof res.exitCode === 'number' ? res.exitCode : null,
      body: clip(parts.join('\n'))
    };
  }

  if (tool === 'list_files') {
    const items = Array.isArray(res.files) ? res.files : (Array.isArray(res.entries) ? res.entries : []);
    const body = items.length > 0
      ? items.map((f) => (typeof f === 'string' ? f : (f.path || f.name || JSON.stringify(f)))).join('\n')
      : JSON.stringify(res, null, 2);
    return {
      summaryType: 'list',
      subPath: safeArgs.subPath || '.',
      count: items.length,
      body: clip(body)
    };
  }

  if (tool === 'search_text' || tool === 'web_search') {
    const matches = Array.isArray(res.matches) ? res.matches : (Array.isArray(res.results) ? res.results : []);
    const body = matches.length > 0
      ? matches.map((m) => (typeof m === 'string' ? m : `${m.file || m.url || ''}${m.line ? `:${m.line}` : ''} ${m.text || m.title || m.snippet || ''}`).trim()).join('\n')
      : JSON.stringify(res, null, 2);
    return {
      summaryType: 'search',
      query: safeArgs.query || '',
      count: matches.length,
      body: clip(body)
    };
  }

  if (tool === 'edit_file' || tool === 'write_file') {
    return {
      summaryType: 'diff',
      path: res.path || safeArgs.filePath || '',
      body: clip(res.diffPreview || res.message || `บันทึกไฟล์ ${safeArgs.filePath || ''} สำเร็จ`)
    };
  }

  if (tool === 'web_visit' || tool === 'web_read' || tool === 'web_action') {
    const body = res.text || res.content || res.markdown || JSON.stringify(res, null, 2);
    return {
      summaryType: 'web',
      url: safeArgs.url || res.url || '',
      body: clip(body)
    };
  }

  return {
    summaryType: 'generic',
    body: clip(JSON.stringify(res, null, 2), 2500)
  };
}

/**
 * สร้างข้อความอธิบาย Action ย่อยแบบละเอียดเหมือน Antigravity Activity Feed (30 พ.ย. ผู้ใช้สั่ง)
 * @param {object} event - { kind, tool, args, diff, meta, ok, elapsedMs, message, detail }
 */
export function formatDetailedActivityEvent(event = {}) {
  const kind = String(event.kind || '');
  if (kind === 'thinking') {
    return {
      iconName: 'sparkles',
      verb: 'Thinking',
      target: event.message || 'กำลังวิเคราะห์บริบทและวางแผนขั้นถัดไป...',
      badge: event.model ? String(event.model) : '',
      detailText: String(event.detailText || event.thoughtPreview || '').trim(),
      isFileEditable: false,
      filePath: ''
    };
  }
  if (kind === 'handoff') {
    return {
      iconName: 'refresh',
      verb: 'Handoff',
      target: event.message || 'สลับโมเดลสำรองอัตโนมัติพร้อมส่งต่อบริบท',
      badge: event.model ? String(event.model) : '',
      detailText: String(event.detailText || event.message || '').trim(),
      isFileEditable: false,
      filePath: ''
    };
  }
  if (kind === 'continue') {
    return {
      iconName: 'bolt',
      verb: 'Continuing',
      target: event.message || 'สานต่อภารกิจให้เสร็จสมบูรณ์...',
      badge: '',
      detailText: String(event.detailText || event.message || '').trim(),
      isFileEditable: false,
      filePath: ''
    };
  }

  const formatted = formatToolActivity(event);
  const isFileEdit = event.tool === 'edit_file' || event.tool === 'write_file';
  const badge = isFileEdit && event.diff
    ? `+${Number(event.diff.addedCount || 0)} -${Number(event.diff.removedCount || 0)}`
    : (formatted.lineBadge || '');
  const detailText = String(event.detail?.body || event.preview || '').trim();

  return {
    iconName: formatted.iconName,
    verb: event.phase === 'start' ? `${formatted.verb}...` : formatted.verb,
    target: formatted.target || formatted.fullTarget || event.tool || '',
    badge,
    addedCount: Number(event.diff?.addedCount || 0),
    removedCount: Number(event.diff?.removedCount || 0),
    isFileEditable: isFileEdit && Boolean(event.diff?.path || event.args?.filePath),
    filePath: event.diff?.path || event.args?.filePath || '',
    diff: event.diff || null,
    detailText,
    elapsedBadge: event.elapsedMs ? formatElapsedMs(event.elapsedMs) : '',
    tooltip: formatted.tooltip
  };
}
