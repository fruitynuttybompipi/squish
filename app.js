import * as E from './engines.js';

const $ = (s, el = document) => el.querySelector(s);
const OUTS = { raster: ['jpg', 'png', 'webp'], svg: ['svg', 'png', 'jpg', 'webp'], gif: ['gif', 'webm'], video: ['webm', 'gif'], pdf: ['pdf'] };
const LABEL = { jpg: 'JPG', png: 'PNG', webp: 'WebP', gif: 'GIF', svg: 'SVG', webm: 'WebM', pdf: 'PDF' };
const MAX_JOBS = 3;
const THUMB = 176; // px, 2× the largest thumb box

const global = { format: 'keep', mode: 'quality', quality: 75, targetKB: 60, lossless: false, colors: 256 };
const items = [];
let seq = 0;

/* ---------- helpers ---------- */
const ic = (name, cls = '') => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 ** 2).toFixed(2)} MB`;
}
function kindOf(f) {
  const t = f.type, n = f.name.toLowerCase();
  if (t === 'image/gif' || n.endsWith('.gif')) return 'gif';
  if (t === 'image/svg+xml' || n.endsWith('.svg')) return 'svg';
  if (t === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
  if (t.startsWith('video/') || n.endsWith('.webm')) return 'video';
  if (/^image\/(jpeg|png|webp)$/.test(t) || /\.(jpe?g|png|webp)$/.test(n)) return 'raster';
  return null;
}
function nativeOf(f, kind) {
  if (kind !== 'raster') return { svg: 'svg', gif: 'gif', video: 'webm', pdf: 'pdf' }[kind];
  const n = f.name.toLowerCase();
  return f.type === 'image/png' || n.endsWith('.png') ? 'png' : f.type === 'image/webp' || n.endsWith('.webp') ? 'webp' : 'jpg';
}
const eff = it => it.settings ?? global;
const outOf = (it, s = eff(it)) => (s.format !== 'keep' && OUTS[it.kind].includes(s.format) ? s.format : it.native);
const baseName = n => n.replace(/\.[^.]+$/, '');
const pctText = (a, b) => `${b <= a ? '−' : '+'}${Math.abs(Math.round((1 - b / a) * 100))}%`;

/* ---------- toast + screen reader ---------- */
const toastEl = $('#toast'), toastAct = $('.toast-act', toastEl);
let toastTimer;
function toast(msg, action, ms = 4000) {
  clearTimeout(toastTimer);
  toastEl.hidden = !msg;
  $('span', toastEl).textContent = msg;
  toastAct.hidden = !action;
  if (action) { $('b', toastAct).textContent = action.label; toastAct.onclick = () => { toastEl.hidden = true; action.fn(); }; }
  if (msg && !msg.endsWith('…')) toastTimer = setTimeout(() => { toastEl.hidden = true; action?.expire?.(); }, ms);
}
const status = msg => toast(msg);
const announce = msg => { $('#sr').textContent = ''; setTimeout(() => ($('#sr').textContent = msg), 50); };

/* ---------- controls (shared by global bar and per-file panels) ---------- */
function buildControls(root, kind, native) {
  const formats = kind
    ? `<option value="keep">Keep ${LABEL[native]}</option>` + OUTS[kind].filter(f => f !== native).map(f => `<option value="${f}">Convert to ${LABEL[f]}</option>`).join('')
    : `<option value="keep">Keep format</option>` + ['jpg', 'png', 'webp', 'gif', 'webm'].map(f => `<option value="${f}">Convert to ${LABEL[f]}</option>`).join('');
  root.innerHTML = `
    <label class="field"><span class="lbl">Output</span><select data-k="format">${formats}</select></label>
    <div class="field"><span class="lbl" id="m${++seq}">Mode</span>
      <div class="seg" role="radiogroup" aria-labelledby="m${seq}">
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
  for (const b of root.querySelectorAll('[data-mode]')) {
    const on = b.dataset.mode === s.mode;
    b.setAttribute('aria-checked', on);
    b.tabIndex = on ? 0 : -1; // roving tabindex: one stop for the radiogroup
  }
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
  root.addEventListener('keydown', e => {
    const b = e.target.closest('button[data-mode]');
    if (!b || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const next = b.dataset.mode === 'quality' ? 'target' : 'quality';
    set({ ...get(), mode: next });
    root.querySelector(`[data-mode="${next}"]`).focus();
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
  finalizeClear();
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
  if (skipped.length) toast(`Skipped, not a supported format: ${skipped.join(', ')}`, null, 6000);
  document.body.classList.toggle('has-files', items.length > 0);
  totals();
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
function media(url, kindOrExt, cls = '', opts = '') {
  return kindOrExt === 'video' || kindOrExt === 'webm'
    ? `<video class="${cls}" src="${url}" muted playsinline ${opts}></video>`
    : `<img class="${cls}" src="${url}" alt="" decoding="async">`;
}

// Small bitmap thumbnail so a batch of 12 MP photos doesn't keep every full image decoded on screen.
async function makeThumb(it) {
  const box = $('.thumb', it.el);
  if (it.kind === 'video') { box.innerHTML = media(`${it.url}#t=0.1`, 'video', '', 'preload="metadata"'); return; }
  if (it.kind === 'pdf') { box.innerHTML = `<span class="doc">${ic('file')}<b>PDF</b></span>`; return; } // page 1 replaces this after compressing
  if (it.kind !== 'raster') { box.innerHTML = `<img src="${it.url}" alt="" decoding="async" loading="lazy">`; return; }
  try {
    const bmp = await createImageBitmap(it.file);
    const k = Math.min(1, THUMB / Math.max(bmp.width, bmp.height));
    const c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(bmp.width * k)), height: Math.max(1, Math.round(bmp.height * k)) });
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    const blob = await new Promise(r => c.toBlob(r, 'image/webp', 0.8));
    it.thumbUrl = URL.createObjectURL(blob);
    box.innerHTML = `<img src="${it.thumbUrl}" alt="" decoding="async">`;
  } catch { box.innerHTML = `<img src="${it.url}" alt="" decoding="async" loading="lazy">`; }
}

async function pdfThumb(it) {
  try {
    it.thumbUrl = URL.createObjectURL(await E.pdfPage(it.file, 24, status));
    $('.thumb', it.el).innerHTML = `<img src="${it.thumbUrl}" alt="" decoding="async">`;
  } catch { /* keep the PDF icon */ }
}

function makeCard(it) {
  const el = document.createElement('article');
  el.className = 'card';
  el.setAttribute('aria-label', it.file.name);
  const name = esc(it.file.name);
  el.innerHTML = `
    <div class="thumb checker"></div>
    <div class="meta">
      <div class="name" title="${name}">${name}</div>
      <div class="sizes"><span class="orig">${fmtBytes(it.file.size)}</span>${ic('arrow')}<span class="new">…</span><span class="pct"></span></div>
      <div class="info">${ic('dots', 'st')}<span></span></div>
    </div>
    <button type="button" class="btn icon remove" data-a="remove" aria-label="Remove ${name}">${ic('x')}</button>
    <div class="actions">
      <button type="button" class="btn ghost" data-a="tune" aria-expanded="false">${ic('tune')}Tune</button>
      <button type="button" class="btn ghost" data-a="compare" disabled>${ic('compare')}Compare</button>
      <a class="btn dl" data-a="dl" aria-disabled="true">${ic('download')}Download</a>
    </div>
    <div class="tune" hidden>
      <div class="controls"></div>
      <div class="tune-foot"><span class="custom-tag">Custom settings for this file</span><button type="button" class="link" data-a="reset">Use global settings</button></div>
    </div>
    <div class="bar"><i></i></div>`;
  it.el = el;
  makeThumb(it);
  const ctl = $('.controls', el);
  buildControls(ctl, it.kind, it.native);
  wireControls(ctl, () => eff(it), (s, slow) => {
    it.settings = s;
    it.announce = true;
    renderCard(it);
    clearTimeout(it.deb);
    it.deb = setTimeout(() => schedule(it), slow ? 350 : 0);
  });
  el.addEventListener('click', e => {
    const btn = e.target.closest('[data-a]'), a = btn?.dataset.a;
    if (a === 'tune') {
      const t = $('.tune', el);
      t.hidden = !t.hidden;
      btn.setAttribute('aria-expanded', !t.hidden);
    } else if (a === 'reset') { it.settings = null; it.announce = true; schedule(it); }
    else if (a === 'compare') openCompare(it);
    else if (a === 'remove') remove(it);
  });
  return el;
}

function renderCard(it) {
  const el = it.el, r = it.result, s = eff(it), out = outOf(it);
  el.dataset.state = it.state;
  el.setAttribute('aria-busy', it.state === 'working' || it.state === 'queued');
  el.classList.toggle('custom', !!it.settings);
  syncControls($('.controls', el), s, out, it.native);
  const nw = $('.new', el), pct = $('.pct', el), info = $('.info', el), txt = $('.info span', el), st = $('.info use', el), dl = $('[data-a="dl"]', el);
  $('[data-a="compare"]', el).disabled = !r;
  info.classList.remove('warn');
  if (it.state === 'error') {
    nw.textContent = 'Failed'; pct.textContent = ''; pct.className = 'pct'; txt.textContent = it.error; st.setAttribute('href', '#i-alert');
  } else if (r) {
    const save = 1 - r.blob.size / it.file.size;
    nw.textContent = fmtBytes(r.blob.size);
    pct.textContent = pctText(it.file.size, r.blob.size);
    pct.className = 'pct ' + (save > 0.005 ? 'good' : 'bad');
    txt.textContent = [
      it.native === r.ext ? LABEL[r.ext] : `${LABEL[it.native]} → ${LABEL[r.ext]}`,
      r.kept ? 'already optimal, original kept' : r.note ?? (r.q != null ? `quality ${r.q}` : ''),
      r.dims, r.missed ? `can't reach ${s.targetKB} KB, smallest shown` : '',
    ].filter(Boolean).join(' · ');
    info.classList.toggle('warn', !!r.missed);
    st.setAttribute('href', r.missed ? '#i-alert' : '#i-check');
    dl.href = r.url;
    dl.download = `${baseName(it.file.name)}.${r.ext}`;
    dl.removeAttribute('aria-disabled');
    dl.setAttribute('aria-label', `Download ${dl.download}, ${fmtBytes(r.blob.size)}`);
  } else {
    nw.textContent = '…';
  }
  if (it.state === 'working' || it.state === 'queued') {
    txt.textContent = it.state === 'working' ? 'Compressing…' : 'Waiting…';
    st.setAttribute('href', '#i-dots');
  }
}

function revoke(it) {
  URL.revokeObjectURL(it.url);
  if (it.thumbUrl) URL.revokeObjectURL(it.thumbUrl);
  if (it.result) URL.revokeObjectURL(it.result.url);
}

function remove(it) {
  items.splice(items.indexOf(it), 1);
  it.ver = -1; // drop any in-flight result
  queue.delete(it);
  revoke(it);
  it.el.remove();
  document.body.classList.toggle('has-files', items.length > 0);
  totals();
  (items.length ? $('#add-more') : drop).focus();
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
    else if (it.kind === 'pdf') r = await E.pdf(f, s, status);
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
    if (it.kind === 'pdf' && !it.thumbUrl) pdfThumb(it);
    if (it.announce) announce(`${it.file.name}: ${fmtBytes(r.blob.size)}, ${pctText(f.size, r.blob.size)}${r.missed ? ', target not reached' : ''}`);
  } catch (e) {
    if (ver !== it.ver) return;
    console.error(e);
    it.state = 'error';
    it.error = String(e?.message ?? e).slice(0, 200);
    if (it.announce) announce(`${it.file.name} failed: ${it.error}`);
  }
  it.announce = false;
  renderCard(it);
  totals();
}

function totals() {
  const done = items.filter(it => it.result && it.state === 'done');
  const a = done.reduce((n, it) => n + it.file.size, 0), b = done.reduce((n, it) => n + it.result.blob.size, 0);
  $('#totals').innerHTML = done.length
    ? `<b>${done.length}</b>/${items.length} done · ${fmtBytes(a)} → <b>${fmtBytes(b)}</b> <span class="pct ${b < a ? 'good' : 'bad'}">${pctText(a, b)}</span>`
    : items.length ? 'Compressing…' : '';
  $('#dl-all').disabled = !done.length;
}

/* ---------- download all / clear ---------- */
$('#dl-all').onclick = async () => {
  const done = items.filter(it => it.result && it.state === 'done');
  if (done.length === 1) return $('[data-a="dl"]', done[0].el).click();
  const { zipSync } = await import('./vendor/fflate.js');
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

let cleared = null;
function finalizeClear() { if (cleared) { cleared.forEach(revoke); cleared = null; } }
$('#clear').onclick = () => {
  finalizeClear();
  cleared = items.splice(0);
  for (const it of cleared) { queue.delete(it); it.ver++; it.el.remove(); } // ver++ discards in-flight results
  document.body.classList.remove('has-files');
  totals();
  drop.focus();
  const n = cleared.length;
  toast(`Cleared ${n} file${n === 1 ? '' : 's'}`, {
    label: 'Undo',
    expire: finalizeClear,
    fn: () => {
      const back = cleared;
      cleared = null;
      for (const it of back) { items.push(it); $('#list').append(it.el); if (it.state !== 'done' && it.state !== 'error') schedule(it); }
      document.body.classList.toggle('has-files', items.length > 0);
      totals();
      $('#dl-all').focus();
    },
  }, 8000);
};

/* ---------- compare ---------- */
const dlg = $('#compare');
function openCompare(it) {
  const r = it.result, ext = r.ext;
  const video = it.kind === 'video' || ext === 'webm';
  $('#cmp-title').textContent = it.file.name;
  $('#cmp-sizes').textContent = `${fmtBytes(it.file.size)} → ${fmtBytes(r.blob.size)} (${pctText(it.file.size, r.blob.size)})`;
  const stage = $('#cmp-stage');
  stage.className = 'stage checker ' + (video ? 'side' : 'slide');
  stage.innerHTML = video
    ? `<figure>${media(it.url, it.kind, '', 'controls loop autoplay')}<figcaption>Original</figcaption></figure><figure>${media(r.url, ext, '', 'controls loop autoplay')}<figcaption>Compressed</figcaption></figure>`
    : `<div class="pair">${media(it.kind === 'pdf' ? '' : it.url, 'img', 'before')}${media(it.kind === 'pdf' ? '' : r.url, 'img', 'after')}<div class="handle"></div>
       <span class="ptag l">Original</span><span class="ptag r">Compressed</span></div>
       <input type="range" class="split" min="0" max="100" value="50" aria-label="Before and after split">`;
  if (it.kind === 'pdf') {
    const pair = $('.pair', stage);
    pair.hidden = true;
    stage.insertAdjacentHTML('afterbegin', '<p class="rendering">Rendering page 1…</p>');
    Promise.all([E.pdfPage(it.file, 110, status), E.pdfPage(r.blob, 110, status)]).then(([a, b]) => {
      if (!dlg.open || !pair.isConnected) return;
      const [ua, ub] = [URL.createObjectURL(a), URL.createObjectURL(b)];
      $('.before', pair).src = ua; $('.after', pair).src = ub;
      dlg.addEventListener('close', () => { URL.revokeObjectURL(ua); URL.revokeObjectURL(ub); }, { once: true });
      $('.rendering', stage).textContent = 'Page 1';
      pair.hidden = false;
    }).catch(e => { $('.rendering', stage).textContent = e.message; });
  }
  if (!video) {
    const pair = $('.pair', stage), split = $('.split', stage);
    const set = v => { pair.style.setProperty('--x', v + '%'); split.value = v; };
    const at = e => { const b = pair.getBoundingClientRect(); set(Math.max(0, Math.min(100, (e.clientX - b.left) / b.width * 100))); };
    let drag = false;
    set(50);
    split.oninput = () => set(split.value);
    // Touch in "actual pixels" pans the image; the range below still moves the split.
    pair.onpointerdown = e => { if (e.pointerType !== 'mouse' && stage.classList.contains('actual')) return; drag = true; pair.setPointerCapture(e.pointerId); at(e); };
    pair.onpointermove = e => { if (drag || e.pointerType === 'mouse') at(e); };
    pair.onpointerup = pair.onpointercancel = pair.onlostpointercapture = () => { drag = false; };
  }
  $('#cmp-zoom').checked = false;
  dlg.showModal();
}
$('#cmp-zoom').onchange = e => $('#cmp-stage').classList.toggle('actual', e.target.checked);
$('#cmp-close').onclick = () => dlg.close();
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
dlg.addEventListener('close', () => { $('#cmp-stage').innerHTML = ''; });
