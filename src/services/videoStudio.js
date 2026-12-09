/**
 * ============================================================================
 * บริการสร้างวิดีโออย่างง่ายพร้อม Subtitle และเสียง (src/services/videoStudio.js)
 * ============================================================================
 * บริบททางธุรกิจ:
 *   รองรับการสร้างวิดีโอสั้นจากข้อความ/ซีน พร้อมฝังคำบรรยาย (Subtitle) และเสียงประกอบ
 *   ทำงานได้ 100% แบบ Local ผ่าน HTML5 Canvas + MediaRecorder (WebM) + Web Audio API
 *   แม้ในเครื่องที่ยังไม่ได้ติดตั้ง ffmpeg และรองรับการสร้างไฟล์ .srt สำหรับ ffmpeg
 *
 * ประวัติการพัฒนา (Change Log):
 *   - 2026-11-30 | Thanaphon Phetsuwan | สร้าง Local Video Studio Service (v2.23.0)
 */

/**
 * แปลงรายการซีนและคำบรรยายให้เป็นมาตรฐานเดียวกัน
 * @param {object} spec
 */
export function normalizeVideoSpec(spec = {}) {
  const title = String(spec.title || 'Telmenty Video').trim();
  const rawScenes = Array.isArray(spec.scenes) && spec.scenes.length > 0
    ? spec.scenes
    : (Array.isArray(spec.subtitles) && spec.subtitles.length > 0
      ? spec.subtitles.map((s, idx) => ({ text: String(s), subtitle: String(s), durationSec: 3, bg: idx % 2 === 0 ? '#0f172a' : '#1e1b4b' }))
      : [{ text: title, subtitle: String(spec.subtitle || title), durationSec: Number(spec.durationSec) || 4, bg: '#0f172a' }]);

  const scenes = rawScenes.map((sc, idx) => {
    if (typeof sc === 'string') {
      return { text: sc, subtitle: sc, durationSec: 3, bg: idx % 2 === 0 ? '#0f172a' : '#1e1b4b' };
    }
    return {
      text: String(sc.text || sc.heading || title),
      subtitle: String(sc.subtitle || (Array.isArray(spec.subtitles) ? spec.subtitles[idx] : '') || sc.text || ''),
      durationSec: Math.min(Math.max(Number(sc.durationSec) || 3, 1), 15),
      bg: String(sc.bg || (idx % 2 === 0 ? '#0f172a' : '#1e1b4b'))
    };
  });

  return {
    title,
    scenes,
    audioMode: String(spec.audioMode || 'ambient'),
    outputPath: String(spec.outputPath || '').trim()
  };
}

/**
 * สร้างเนื้อหาไฟล์คำบรรยาย .srt มาตรฐาน UTF-8
 * @param {Array} scenes
 */
export function buildSrtContent(scenes = []) {
  const fmt = (sec) => {
    const h = String(Math.floor(sec / 3600)).padStart(2, '0');
    const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
    const s = String(Math.floor(sec % 60)).padStart(2, '0');
    const ms = String(Math.round((sec % 1) * 1000)).padStart(3, '0');
    return `${h}:${m}:${s},${ms}`;
  };
  let cursor = 0;
  return scenes.map((sc, idx) => {
    const start = cursor;
    const end = cursor + (Number(sc.durationSec) || 3);
    cursor = end;
    return `${idx + 1}\n${fmt(start)} --> ${fmt(end)}\n${sc.subtitle || sc.text || ''}\n`;
  }).join('\n');
}

/**
 * สร้างวิดีโอ WebM จริงบน Browser/Electron Renderer ด้วย Canvas + MediaRecorder + Web Audio
 * @param {object} rawSpec
 */
export async function renderLocalWebmVideo(rawSpec = {}) {
  const spec = normalizeVideoSpec(rawSpec);
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 540;
  const ctx = canvas.getContext('2d');
  const stream = canvas.captureStream(24);

  // สร้างเสียงประกอบ Ambient นุ่มๆ ด้วย Web Audio API (ถ้า audioMode !== 'none')
  let audioCtx = null;
  let osc = null;
  if (spec.audioMode !== 'none' && typeof AudioContext !== 'undefined') {
    try {
      audioCtx = new AudioContext();
      const dest = audioCtx.createMediaStreamDestination();
      osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 220;
      gain.gain.value = 0.04;
      osc.connect(gain);
      gain.connect(dest);
      osc.start();
      dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    } catch {
      // ข้ามหากระบบไม่มี AudioContext
    }
  }

  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
    ? 'video/webm;codecs=vp9,opus'
    : 'video/webm';
  const recorder = new MediaRecorder(stream, { mimeType });
  const chunks = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const totalSec = spec.scenes.reduce((s, sc) => s + sc.durationSec, 0);
  const startTime = performance.now();

  recorder.start(200);

  await new Promise((resolve) => {
    const drawFrame = () => {
      const elapsed = (performance.now() - startTime) / 1000;
      if (elapsed >= totalSec) {
        resolve();
        return;
      }
      let acc = 0;
      let activeScene = spec.scenes[spec.scenes.length - 1];
      for (const sc of spec.scenes) {
        if (elapsed <= acc + sc.durationSec) {
          activeScene = sc;
          break;
        }
        acc += sc.durationSec;
      }

      // พื้นหลัง + Title + Subtitle Bar
      ctx.fillStyle = activeScene.bg || '#0f172a';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.fillStyle = '#38bdf8';
      ctx.font = 'bold 20px "Noto Sans", "Segoe UI", sans-serif';
      ctx.fillText(spec.title, 44, 52);

      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 34px "Noto Sans", "Noto Sans Thai", "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(activeScene.text.slice(0, 48), canvas.width / 2, canvas.height / 2 - 12);

      if (activeScene.subtitle) {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
        ctx.fillRect(60, canvas.height - 96, canvas.width - 120, 58);
        ctx.fillStyle = '#fde047';
        ctx.font = '600 22px "Noto Sans", "Noto Sans Thai", "Segoe UI", sans-serif';
        ctx.fillText(activeScene.subtitle.slice(0, 64), canvas.width / 2, canvas.height - 60);
      }
      ctx.textAlign = 'left';

      requestAnimationFrame(drawFrame);
    };
    requestAnimationFrame(drawFrame);
  });

  await new Promise((resolve) => {
    recorder.onstop = resolve;
    recorder.stop();
  });
  if (osc) { try { osc.stop(); } catch {} }
  if (audioCtx) { try { await audioCtx.close(); } catch {} }

  const blob = new Blob(chunks, { type: 'video/webm' });
  const dataUrl = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(blob);
  });

  return {
    ok: true,
    title: spec.title,
    durationSec: totalSec,
    srt: buildSrtContent(spec.scenes),
    dataUrl,
    outputPath: spec.outputPath
  };
}
