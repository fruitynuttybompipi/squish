// Main-thread engines: GIF (gifsicle), SVG (SVGO), video (ffmpeg.wasm), plus the raster worker pool.
// Codecs load on first use, so the page renders before ~1 MB of SVGO/gifsicle is parsed.
import { searchTarget } from './search.js';

const abs = p => new URL(p, import.meta.url).href;
const MB = 1024 * 1024;
// shortcut: fixed caps for wasm memory (ffmpeg.wasm tops out ~2 GB), raise if real files need it.
export const LIMIT = { video: 300 * MB, gif: 150 * MB, pdf: 200 * MB };
function guard(blob, max, what) {
  if (blob.size > max) throw new Error(`Too big for in-browser ${what} (max ${max / MB} MB). Try a shorter or smaller file.`);
}
const friendly = e => /memory|RangeError|OOM|abort/i.test(String(e?.message ?? e))
  ? new Error('Ran out of browser memory. Try a smaller file, or fewer at once.') : e;

/* ---------- raster (worker pool) ---------- */
const POOL = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
const workers = [];
const pending = new Map();
let jobId = 0;

function idleWorker() {
  let w = workers.find(w => !w.busy);
  if (!w && workers.length < POOL) {
    w = new Worker(abs('./img-worker.js'), { type: 'module' });
    w.onmessage = ({ data }) => { w.busy = false; pending.get(data.id)?.(data); pending.delete(data.id); };
    w.onerror = e => { w.busy = false; for (const [id, cb] of pending) if (cb.w === w) { cb({ error: e.message || 'worker crashed' }); pending.delete(id); } };
    workers.push(w);
  }
  return w;
}

const rasterQueue = [];
function pumpRaster() {
  while (rasterQueue.length) {
    const w = idleWorker();
    if (!w) return;
    const { job, resolve } = rasterQueue.shift();
    w.busy = true;
    const cb = data => { resolve(data); pumpRaster(); };
    cb.w = w;
    pending.set(job.id, cb);
    w.postMessage(job, [job.buf]);
  }
}

export async function raster(blob, out, s) {
  const job = { id: ++jobId, buf: await blob.arrayBuffer(), type: blob.type, out, mode: s.mode, quality: s.quality, target: s.targetKB * 1024, lossless: s.lossless };
  const res = await new Promise(resolve => { rasterQueue.push({ job, resolve }); pumpRaster(); });
  if (res.error) {
    console.error(res.error);
    throw /decod|InvalidState|source image/i.test(res.error) ? new Error("Couldn't read this image. It may be damaged or use an unusual variant.") : friendly(new Error(res.error));
  }
  const lossless = s.lossless && (out === 'png' || out === 'webp');
  return { blob: new Blob([res.buf], { type: MIME[out] }), q: res.q, missed: !lossless && res.missed, dims: `${res.w}×${res.h}`, note: lossless ? 'lossless' : undefined };
}

export const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', webm: 'video/webm', pdf: 'application/pdf' };

/* ---------- SVG ---------- */
const precisionOf = q => Math.round(q / 25); // 0..4 decimal places

export async function svg(blob, s) {
  const { optimize } = await import('./vendor/svgo.browser.js');
  const text = await blob.text();
  const enc = q => new Blob([optimize(text, { multipass: true, floatPrecision: precisionOf(q), plugins: ['preset-default'] }).data], { type: MIME.svg });
  if (s.mode === 'target') {
    const r = await searchTarget(enc, s.targetKB * 1024);
    return { blob: r.buf, q: r.q, missed: r.missed, note: `${precisionOf(r.q)} decimals` };
  }
  return { blob: enc(s.quality), q: s.quality, note: `${precisionOf(s.quality)} decimals` };
}

// Rasterise SVG at its intrinsic size (viewBox, else 1024px) for PNG/JPG/WebP output.
export async function svgToPng(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let w = img.naturalWidth, h = img.naturalHeight;
    const root = (await blob.text()).match(/<svg\b[^>]*>/)?.[0] ?? '';
    const vb = root.match(/viewBox=["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/);
    // No explicit width: browsers fall back to 300×150, so use the viewBox size instead.
    if (vb && !/\swidth=/.test(root)) [w, h] = [Math.round(+vb[1]), Math.round(+vb[2])];
    if (!w || !h) [w, h] = [1024, 1024];
    const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    return await new Promise(r => c.toBlob(r, 'image/png'));
  } finally { URL.revokeObjectURL(url); }
}

/* ---------- GIF ---------- */
const lossyOf = q => Math.round((100 - q) * 2); // gifsicle --lossy 0..200, like ezgif

export async function gif(blob, s) {
  guard(blob, LIMIT.gif, 'GIF compression');
  const gifsicle = (await import('./vendor/gifsicle.min.js')).default;
  const enc = async (q, _fast, colors = +s.colors) => {
    const out = await gifsicle.run({ input: [{ file: blob, name: 'in.gif' }], command: [`-O3 --lossy=${lossyOf(q)} ${colors < 256 ? `--colors ${colors}` : ''} in.gif -o /out/out.gif`] });
    if (!out?.[0]) throw new Error('gifsicle could not read this GIF');
    return out[0];
  };
  const note = (q, colors = +s.colors) => `lossy ${lossyOf(q)}${colors < 256 ? ` · ${colors} colours` : ''}`;
  if (s.mode === 'target') {
    const target = s.targetKB * 1024;
    const r = await searchTarget(enc, target);
    // Max lossy still too big: fall back to fewer colours, like ezgif's colour reduction.
    for (const c of [128, 64, 32, 16]) {
      if (!r.missed || c >= +s.colors) continue;
      const b = await enc(0, false, c);
      if (b.size < r.buf.size) Object.assign(r, { buf: b, q: 0, colors: c, missed: b.size > target });
    }
    return { blob: r.buf, q: r.q, missed: r.missed, note: note(r.q, r.colors) };
  }
  return { blob: await enc(s.quality), q: s.quality, note: note(s.quality) };
}

/* ---------- video (ffmpeg.wasm, one instance, jobs run one at a time) ---------- */
let ffP, lock = Promise.resolve();
const serial = fn => { const p = lock.then(fn).catch(e => { throw friendly(e); }); lock = p.catch(() => {}); return p; };

function getFF(status) {
  return ffP ??= (async () => {
    status('Loading video engine (31 MB, first time only)…');
    const { FFmpeg } = await import('./vendor/ffmpeg/index.js');
    const ff = new FFmpeg();
    await ff.load({ coreURL: abs('./vendor/ffmpeg-core/ffmpeg-core.js'), wasmURL: abs('./vendor/ffmpeg-core/ffmpeg-core.wasm') });
    status('');
    return ff;
  })().catch(e => { ffP = null; throw e; });
}

async function run(ff, args) {
  let log = '';
  const onLog = ({ message }) => { log += message + '\n'; };
  ff.on('log', onLog);
  const code = await ff.exec(args);
  ff.off('log', onLog);
  return { code, log };
}

async function probe(ff, name) {
  const { log } = await run(ff, ['-hide_banner', '-i', name]);
  const d = log.match(/Duration: (\d+):(\d+):([\d.]+)/);
  return { duration: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0, audio: /Stream #.*Audio:/.test(log) };
}

const crfOf = q => Math.round(63 - q * 0.55); // VP8 crf: q100→8, q75→22, q0→63

// GIF or video in → WebM (VP8) out.
export function toWebm(blob, s, isGif, status) {
  guard(blob, LIMIT.video, 'video');
  return serial(async () => {
    const ff = await getFF(status);
    const inName = isGif ? 'in.gif' : 'in.webm';
    await ff.writeFile(inName, new Uint8Array(await blob.arrayBuffer()));
    try {
      const { duration, audio } = await probe(ff, inName);
      const base = ['-hide_banner', '-y', '-i', inName, '-c:v', 'libvpx', '-deadline', 'good', '-cpu-used', '4'];
      if (isGif) base.push('-pix_fmt', 'yuva420p', '-auto-alt-ref', '0'); // keep GIF transparency
      const enc = async rate => {
        const a = !audio || isGif ? ['-an'] : rate ? ['-c:a', 'libopus', '-b:a', '64k'] : ['-c:a', 'copy'];
        const v = rate ? ['-b:v', `${rate}k`, '-maxrate', `${Math.round(rate * 1.3)}k`, '-bufsize', `${rate * 2}k`]
                       : ['-crf', String(crfOf(s.quality)), '-b:v', '50M'];
        const { code, log } = await run(ff, [...base, ...v, ...a, 'out.webm']);
        if (code !== 0) throw new Error(log.split('\n').filter(Boolean).slice(-2).join(' ') || 'ffmpeg failed');
        const data = await ff.readFile('out.webm');
        await ff.deleteFile('out.webm');
        return new Blob([data.buffer], { type: MIME.webm });
      };
      if (s.mode === 'target' && duration) {
        const target = s.targetKB * 1024;
        let rate = Math.max(20, Math.floor(target * 8 / duration / 1000 * 0.92) - (audio && !isGif ? 64 : 0));
        let out;
        for (let i = 0; i < 3; i++) { // bitrate is approximate; step down if it overshoots
          out = await enc(rate);
          if (out.size <= target || rate <= 20) break;
          rate = Math.max(20, Math.floor(rate * target / out.size * 0.9));
        }
        return { blob: out, q: null, missed: out.size > target, note: `${rate} kbps` };
      }
      const out = await enc(0);
      return { blob: out, q: s.quality, note: `crf ${crfOf(s.quality)}${s.mode === 'target' ? ' · length unknown, used quality' : ''}` };
    } finally { await ff.deleteFile(inName).catch(() => {}); }
  });
}

// Video in → GIF out: ffmpeg makes a palette GIF at 15 fps, then gifsicle compresses it.
export async function videoToGif(blob, s, status) {
  guard(blob, LIMIT.video, 'video');
  const raw = await serial(async () => {
    const ff = await getFF(status);
    await ff.writeFile('in.vid', new Uint8Array(await blob.arrayBuffer()));
    try {
      const { code, log } = await run(ff, ['-hide_banner', '-y', '-i', 'in.vid', '-vf',
        'fps=15,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle',
        '-loop', '0', 'out.gif']);
      if (code !== 0) throw new Error(log.split('\n').filter(Boolean).slice(-2).join(' ') || 'ffmpeg failed');
      const data = await ff.readFile('out.gif');
      await ff.deleteFile('out.gif');
      return new Blob([data.buffer], { type: MIME.gif });
    } finally { await ff.deleteFile('in.vid').catch(() => {}); }
  });
  const r = await gif(raw, s);
  return { ...r, note: `15 fps · ${r.note}` };
}

/* ---------- PDF (Ghostscript in its own worker, one job at a time) ---------- */
let pdfW, pdfLoaded = false;
const pdfPending = new Map();
let pdfLock = Promise.resolve();

function pdfRun(buf, extra, status) {
  const p = pdfLock.then(() => new Promise((resolve, reject) => {
    if (!pdfW) {
      pdfW = new Worker(abs('./pdf-worker.js'), { type: 'module' });
      pdfW.onmessage = ({ data }) => { const cb = pdfPending.get(data.id); pdfPending.delete(data.id); cb?.(data); };
      pdfW.onerror = e => { for (const cb of pdfPending.values()) cb({ error: e.message || 'PDF engine crashed' }); pdfPending.clear(); pdfW.terminate(); pdfW = null; };
    }
    if (!pdfLoaded) status('Loading PDF engine (15 MB, first time only)…');
    const id = ++jobId;
    pdfPending.set(id, data => {
      if (!pdfLoaded) { pdfLoaded = true; status(''); }
      data.error ? reject(new Error(data.error)) : resolve(data);
    });
    pdfW.postMessage({ id, buf: buf.slice(0), ...extra });
  }));
  pdfLock = p.catch(() => {});
  return p.catch(e => {
    console.error(e);
    throw /memory|RangeError|OOM|abort/i.test(e.message) ? friendly(e)
      : new Error("Couldn't process this PDF. It may be password-protected or damaged.");
  });
}

export async function pdf(blob, s, status) {
  guard(blob, LIMIT.pdf, 'PDF compression');
  const buf = await blob.arrayBuffer();
  const enc = async q => new Blob([(await pdfRun(buf, { q }, status)).buf], { type: MIME.pdf });
  let q = s.quality, out;
  if (s.mode === 'target') {
    const r = await searchTarget(enc, s.targetKB * 1024);
    q = r.q;
    out = { blob: r.buf, missed: r.missed };
  } else out = { blob: await enc(q) };
  return { ...out, q, note: pdfNote(q) };
}

// Mirrors presetOf/dpiOf in pdf-worker.js.
const pdfNote = q => `${q < 34 ? 'screen' : q < 67 ? 'ebook' : 'printer'} preset · images ${Math.round(50 + q * 2.5)} dpi`;

// Page 1 as PNG at `dpi`, for thumbnails and compare.
export async function pdfPage(blob, dpi, status) {
  const { buf } = await pdfRun(await blob.arrayBuffer(), { render: dpi }, status);
  return new Blob([buf], { type: 'image/png' });
}
