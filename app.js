import * as E from './engines.js';
import { zipSync } from './vendor/fflate.js';

const $ = (s, el = document) => el.querySelector(s);
const OUTS = { raster: ['jpg', 'png', 'webp'], svg: ['svg', 'png', 'jpg', 'webp'], gif: ['gif', 'webm'], video: ['webm', 'gif'] };
const LABEL = { jpg: 'JPG', png: 'PNG', webp: 'WebP', gif: 'GIF', svg: 'SVG', webm: 'WebM' };
const MAX_JOBS = 3;

const global = { format: 'keep', mode: 'quality', quality: 75, targetKB: 200, lossless: false, colors: 256 };
const items = [];
let seq = 0;

/* ---------- helpers ---------- */
function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 ** 2).toFixed(2)} MB`;
}
function kindOf(f) {
  const t = f.type, n = f.name.toLowerCase();
  if (t === 'image/gif' || n.endsWith('.gif')) return 'gif';
  if (t === 'image/svg+xml' || n.endsWith('.svg')) return 'svg';
  if (t.startsWith('video/') || n.endsWith('.webm')) return 'video';
  if (/^image\/(jpeg|png|webp)$/.test(t) || /\.(jpe?g|png|webp)$/.test(n)) return 'raster';
  return null;
}
function nativeOf(f, kind) {
  if (kind !== 'raster') return { svg: 'svg', gif: 'gif', video: 'webm' }[kind];
  const n = f.name.toLowerCase();
  return f.type === 'image/png' || n.endsWith('.png') ? 'png' : f.type === 'image/webp' || n.endsWith('.webp') ? 'webp' : 'jpg';
}
const eff = it => it.settings ?? global;
const outOf = (it, s = eff(it)) => (s.format !== 'keep' && OUTS[it.kind].includes(s.format) ? s.format : it.native);
const baseName = n => n.replace(/\.[^.]+$/, '');
let toastTimer;
function status(msg) {
  const el = $('#status');
  el.textContent = msg;
  el.hidden = !msg;
  clearTimeout(toastTimer);
  if (msg && !msg.endsWith('…')) toastTimer = setTimeout(() => (el.hidden = true), 4000);
}

/* ---------- controls (shared by global bar and per-file panels) ---------- */
function buildControls(root, kind, native) {
  const formats = kind
    ? `<option value="keep">Keep ${LABEL[native]}</option>` + OUTS[kind].filter(f => f !== native).map(f => `<option value="${f}">Convert to ${LABEL[f]}</option>`).join('')
    : `<option value="keep">Keep format</option>` + ['jpg', 'png', 'webp', 'gif', 'webm'].map(f => `<option value="${f}">Convert to ${LABEL[f]}</option>`).join('');
  root.innerHTML = `
    <label class="field"><span class="lbl">Output</span><select data-k="format">${formats}</select></label>
    <div class="field"><span class="lbl">Mode</span>
      <div class="seg" role="radiogroup" aria-label="Compression mode">
        <button type="button" role="radio" data-mode="quality">Quality</button>
        <button type="button" role="radio" data-mode="target">Target size</button>
      </div></div>
    <label class="field grow when-q"><span class="lbl">Quality <output data-o="quality"></output></span>
      <input type="range" min="0" max="100" step="1" data-k="quality"></label>
    <label class="field when-t"><span class="lbl">Max size per file</span>
      <span class="kb"><input type="number" min="1" step="1" inputmode="numeric" data-k="targetKB"><i>KB</i></span></label>
    <label class="chk when-lossless"><input type="checkbox" data-k="lossless"><span>Lossless${kind ? '' : ' <small>PNG / WebP</small>'}</span></label>
    <label class="field when-gif"><span class="lbl">Colours${kind ? '' : ' <small>GIF</small>'}</span>
      <select data-k="colors">${[256, 128, 64, 32, 16].map(c => `<option>${c}</option>`).join('')}</select></label>`;
}

function syncControls(root, s, out, native) {
  for (const el of root.querySelectorAll('[data-k]')) {
    const v = el.dataset.k === 'format' && native ? (out === native ? 'keep' : out) : s[el.dataset.k];
    if (el.type === 'checkbox') el.checked = v; else if (document.activeElement !== el) el.value = v;
  }
  root.querySelector('[data-o="quality"]').textContent = s.quality;
  for (const b of root.querySelectorAll('[data-mode]')) b.setAttribute('aria-checked', b.dataset.mode === s.mode);
  root.dataset.mode = s.lossless && (out === 'png' || out === 'webp') ? 'lossless' : s.mode;
  if (out) root.dataset.out = out;
}

function wireControls(root, get, set) {
  root.addEventListener('input', e => {
    const k = e.target.dataset.k;
    if (!k) return;
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'range' || e.target.type === 'number' ? +e.target.value : e.target.value;
    if (k === 'targetKB' && !(v > 0)) return;
    set({ ...get(), [k]: k === 'colors' ? +v : v }, e.target.type === 'range' || e.target.type === 'number');
  });
  root.addEventListener('click', e => {
    const m = e.target.closest('button[data-mode]')?.dataset.mode;
    if (m) set({ ...get(), mode: m });
  });
}

/* ---------- global bar ---------- */
const gc = $('#global-controls');
buildControls(gc, null);
syncControls(gc, global);
let debounce;
wireControls(gc, () => global, (s, slow) => {
  Object.assign(global, s);
  syncControls(gc, global);
  clearTimeout(debounce);
  debounce = setTimeout(() => items.filter(it => !it.settings).forEach(schedule), slow ? 350 : 0);
});
$('#apply-all').onclick = () => items.forEach(it => { it.settings = null; schedule(it); });

/* ---------- adding files ---------- */
function addFiles(files) {
  const skipped = [];
  for (const file of files) {
    const kind = kindOf(file);
    if (!kind) { skipped.push(file.name); continue; }
    const it = { id: ++seq, file, kind, native: nativeOf(file, kind), settings: null, ver: 0, result: null, url: URL.createObjectURL(file) };
    items.push(it);
    it.el = makeCard(it);
    $('#list').append(it.el);
    schedule(it);
  }
  if (skipped.length) status(`Skipped (unsupported): ${skipped.join(', ')}`);
  document.body.classList.toggle('has-files', items.length > 0);
}

const drop = $('#drop'), picker = $('#picker');
picker.onchange = () => { addFiles(picker.files); picker.value = ''; };
for (const t of [drop, $('#add-more')]) t.addEventListener('click', () => picker.click());
drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picker.click(); } });
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('dragging'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('dragging'); addFiles(e.dataTransfer.files); });
addEventListener('paste', e => { const f = [...e.clipboardData.files]; if (f.length) addFiles(f); });

/* ---------- card ---------- */
function media(url, kindOrExt, cls = '') {
  return kindOrExt === 'video' || kindOrExt === 'webm'
    ? `<video class="${cls}" src="${url}" muted loop autoplay playsinline></video>`
    : `<img class="${cls}" src="${url}" alt="" decoding="async">`;
}

function makeCard(it) {
  const el = document.createElement('article');
  el.className = 'card';
  el.innerHTML = `
    <div class="thumb checker">${media(it.url, it.kind)}</div>
    <div class="meta">
      <div class="name" title="${it.file.name.replace(/"/g, '&quot;')}"></div>
      <div class="sizes"><span class="orig">${fmtBytes(it.file.size)}</span><span class="arrow" aria-hidden="true">→</span><span class="new">…</span><span class="pct"></span></div>
      <div class="info"></div>
      <div class="actions">
        <button type="button" class="btn ghost" data-a="tune" aria-expanded="false">Tune</button>
        <button type="button" class="btn ghost" data-a="compare" disabled>Compare</button>
        <a class="btn" data-a="dl" aria-disabled="true">Download</a>
        <button type="button" class="btn icon" data-a="remove" aria-label="Remove ${it.file.name.replace(/"/g, '&quot;')}">✕</button>
      </div>
    </div>
    <div class="tune" hidden>
      <div class="controls"></div>
      <div class="tune-foot"><span class="custom-tag">Custom settings for this file</span><button type="button" class="link" data-a="reset">Use global settings</button></div>
    </div>
    <div class="bar"><i></i></div>`;
  $('.name', el).textContent = it.file.name;
  const ctl = $('.controls', el);
  buildControls(ctl, it.kind, it.native);
  wireControls(ctl, () => eff(it), (s, slow) => {
    it.settings = s;
    renderCard(it);
    clearTimeout(it.deb);
    it.deb = setTimeout(() => schedule(it), slow ? 350 : 0);
  });
  el.addEventListener('click', e => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'tune') {
      const t = $('.tune', el);
      t.hidden = !t.hidden;
      e.target.setAttribute('aria-expanded', !t.hidden);
    } else if (a === 'reset') { it.settings = null; schedule(it); }
    else if (a === 'compare') openCompare(it);
    else if (a === 'remove') remove(it);
  });
  return el;
}

function renderCard(it) {
  const el = it.el, r = it.result, s = eff(it), out = outOf(it);
  el.dataset.state = it.state;
  el.classList.toggle('custom', !!it.settings);
  syncControls($('.controls', el), s, out, it.native);
  const nw = $('.new', el), pct = $('.pct', el), info = $('.info', el), dl = $('[data-a="dl"]', el);
  $('[data-a="compare"]', el).disabled = !r;
  if (it.state === 'error') {
    nw.textContent = 'Failed'; pct.textContent = ''; info.textContent = it.error;
  } else if (r) {
    const save = 1 - r.blob.size / it.file.size;
    nw.textContent = fmtBytes(r.blob.size);
    pct.textContent = `${save >= 0 ? '−' : '+'}${Math.abs(Math.round(save * 100))}%`;
    pct.className = 'pct ' + (save > 0.005 ? 'good' : 'bad');
    info.textContent = [
      it.native === r.ext ? LABEL[r.ext] : `${LABEL[it.native]} → ${LABEL[r.ext]}`,
      r.kept ? 'already optimal, original kept' : r.note ?? (r.q != null ? `quality ${r.q}` : ''),
      r.dims, r.missed ? `can't reach ${s.targetKB} KB, smallest shown` : '',
    ].filter(Boolean).join(' · ');
    info.classList.toggle('warn', !!r.missed);
    dl.href = r.url;
    dl.download = `${baseName(it.file.name)}.${r.ext}`;
    dl.removeAttribute('aria-disabled');
  } else {
    nw.textContent = '…';
  }
  if (it.state === 'working' || it.state === 'queued') info.textContent = it.state === 'working' ? 'Compressing…' : 'Waiting…';
}

function remove(it) {
  items.splice(items.indexOf(it), 1);
  it.ver = -1; // drop any in-flight result
  queue.delete(it);
  URL.revokeObjectURL(it.url);
  if (it.result) URL.revokeObjectURL(it.result.url);
  it.el.remove();
  document.body.classList.toggle('has-files', items.length > 0);
  totals();
}

/* ---------- queue ---------- */
const queue = new Set();
let running = 0;

function schedule(it) {
  it.ver++;
  it.state = 'queued';
  queue.add(it);
  renderCard(it);
  pump();
}

function pump() {
  while (running < MAX_JOBS && queue.size) {
    const it = queue.values().next().value;
    queue.delete(it);
    running++;
    process(it).finally(() => { running--; pump(); });
  }
}

async function process(it) {
  const ver = it.ver, s = { ...eff(it) }, out = outOf(it, s);
  it.state = 'working';
  renderCard(it);
  try {
    const f = it.file;
    let r;
    if (it.kind === 'raster') r = await E.raster(f, out, s);
    else if (it.kind === 'svg') r = out === 'svg' ? await E.svg(f, s) : await E.raster(await E.svgToPng(f), out, s);
    else if (it.kind === 'gif') r = out === 'gif' ? await E.gif(f, s) : await E.toWebm(f, s, true, status);
    else r = out === 'gif' ? await E.videoToGif(f, s, status) : await E.toWebm(f, s, false, status);
    if (ver !== it.ver) return;
    r.ext = out;
    // Same format but no smaller? Keep the original bytes.
    if (out === it.native && r.blob.size >= f.size) { r.blob = f; r.kept = true; r.missed = s.mode === 'target' && f.size > s.targetKB * 1024; }
    if (it.result) URL.revokeObjectURL(it.result.url);
    r.url = URL.createObjectURL(r.blob);
    it.result = r;
    it.state = 'done';
  } catch (e) {
    if (ver !== it.ver) return;
    console.error(e);
    it.state = 'error';
    it.error = String(e?.message ?? e).slice(0, 200);
  }
  renderCard(it);
  totals();
}

function totals() {
  const done = items.filter(it => it.result && it.state === 'done');
  const a = done.reduce((n, it) => n + it.file.size, 0), b = done.reduce((n, it) => n + it.result.blob.size, 0);
  $('#totals').innerHTML = done.length
    ? `<b>${done.length}</b>/${items.length} done · ${fmtBytes(a)} → <b>${fmtBytes(b)}</b> <span class="pct ${b < a ? 'good' : 'bad'}">${b < a ? '−' : '+'}${Math.abs(Math.round((1 - b / a) * 100))}%</span>`
    : items.length ? 'Compressing…' : '';
  $('#dl-all').disabled = !done.length;
}

/* ---------- download all ---------- */
$('#dl-all').onclick = async () => {
  const done = items.filter(it => it.result && it.state === 'done');
  if (done.length === 1) return $('[data-a="dl"]', done[0].el).click();
  const files = {}, used = new Set();
  for (const it of done) {
    let name = `${baseName(it.file.name)}.${it.result.ext}`, n = 1;
    while (used.has(name)) name = `${baseName(it.file.name)}-${++n}.${it.result.ext}`;
    used.add(name);
    files[name] = [new Uint8Array(await it.result.blob.arrayBuffer()), { level: 0 }]; // already compressed
  }
  const url = URL.createObjectURL(new Blob([zipSync(files)], { type: 'application/zip' }));
  Object.assign(document.createElement('a'), { href: url, download: 'squish.zip' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
$('#clear').onclick = () => [...items].forEach(remove);

/* ---------- compare ---------- */
const dlg = $('#compare');
function openCompare(it) {
  const r = it.result, ext = r.ext;
  const video = it.kind === 'video' || ext === 'webm';
  $('#cmp-title').textContent = it.file.name;
  $('#cmp-sizes').textContent = `${fmtBytes(it.file.size)} → ${fmtBytes(r.blob.size)}`;
  const stage = $('#cmp-stage');
  stage.className = 'stage checker ' + (video ? 'side' : 'slide');
  stage.innerHTML = video
    ? `<figure>${media(it.url, it.kind)}<figcaption>Original</figcaption></figure><figure>${media(r.url, ext)}<figcaption>Compressed</figcaption></figure>`
    : `<div class="pair">${media(it.url, 'img', 'before')}${media(r.url, 'img', 'after')}<div class="handle"></div>
       <span class="ptag l">Original</span><span class="ptag r">Compressed</span></div>
       <input type="range" class="split" min="0" max="100" value="50" aria-label="Before / after split">`;
  if (!video) {
    const pair = $('.pair', stage), split = $('.split', stage);
    const set = v => pair.style.setProperty('--x', v + '%');
    set(50);
    split.oninput = () => set(split.value);
    pair.onpointermove = e => { if (e.buttons || e.pointerType === 'mouse') { const b = pair.getBoundingClientRect(); const v = Math.max(0, Math.min(100, (e.clientX - b.left) / b.width * 100)); split.value = v; set(v); } };
  }
  $('#cmp-zoom').checked = false;
  stage.classList.remove('actual');
  dlg.showModal();
}
$('#cmp-zoom').onchange = e => $('#cmp-stage').classList.toggle('actual', e.target.checked);
$('#cmp-close').onclick = () => dlg.close();
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
dlg.addEventListener('close', () => { $('#cmp-stage').innerHTML = ''; });
