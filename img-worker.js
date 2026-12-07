// Raster encoder worker: decodes JPG/PNG/WebP (or a pre-rasterised SVG) and re-encodes
// with MozJPEG, libwebp, libimagequant + oxipng. Pixel dimensions never change.
import encodeJpeg from './vendor/jsquash/jpeg/encode.js';
import encodeWebp from './vendor/jsquash/webp/encode.js';
import optimisePng from './vendor/jsquash/oxipng/optimise.js';
import * as iq from './vendor/imagequant/imagequant_bg.js';
import { searchTarget } from './search.js';

let iqReady;
const initIQ = () => iqReady ??= WebAssembly.instantiateStreaming(
  fetch(new URL('./vendor/imagequant/imagequant_bg.wasm', import.meta.url)),
  { './imagequant_bg.js': iq },
).then(({ instance }) => iq.__wbg_set_wasm(instance.exports));

async function decode(buf, type, flatten) {
  const bmp = await createImageBitmap(new Blob([buf], { type }));
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d');
  if (flatten) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); } // JPG has no alpha
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  return ctx.getImageData(0, 0, c.width, c.height);
}

async function quantize(img, q) {
  await initIQ();
  const quant = new iq.Imagequant();
  quant.set_quality(0, q);
  const image = new iq.ImagequantImage(new Uint8Array(img.data.buffer), img.width, img.height, 0);
  return quant.process(image); // PNG bytes; wasm-bindgen frees inputs on consume
}

// Returns an encoder q(0-100) -> ArrayBuffer. `fast` skips oxipng during target-size search.
function encoder(img, out, lossless) {
  if (out === 'jpg') return q => encodeJpeg(img, { quality: q });
  if (out === 'webp') return q => encodeWebp(img, lossless ? { lossless: 1, quality: 100, method: 4 } : { quality: q, method: 4 });
  if (lossless) return () => optimisePng(img, { level: 2, optimiseAlpha: true });
  return async (q, fast) => {
    const png = await quantize(img, q);
    return fast ? png.buffer : optimisePng(png.buffer, { level: 2, optimiseAlpha: true });
  };
}

self.onmessage = async ({ data: job }) => {
  try {
    const img = await decode(job.buf, job.type, job.out === 'jpg');
    const enc = encoder(img, job.out, job.lossless);
    let res;
    if (job.mode === 'target' && !job.lossless) {
      res = await searchTarget(enc, job.target);
      if (job.out === 'png') res.buf = await enc(res.q, false); // final pass with oxipng
    } else {
      res = { buf: await enc(job.quality, false), q: job.quality };
    }
    self.postMessage({ id: job.id, buf: res.buf, q: res.q, missed: !!res.missed, w: img.width, h: img.height }, [res.buf]);
  } catch (e) {
    self.postMessage({ id: job.id, error: String(e?.message ?? e) });
  }
};
