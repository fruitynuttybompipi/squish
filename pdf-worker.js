// PDF worker: Ghostscript (pdfwrite) re-encodes images at a lower dpi; pages keep their size.
// Also renders page 1 to PNG for the card thumbnail and the compare view.
import Module from './vendor/ghostscript/gs.js';

let compiled;
const compile = () => compiled ??= WebAssembly.compileStreaming(fetch(new URL('./vendor/ghostscript/gs.wasm', import.meta.url)));

// Fresh instance per run: Ghostscript exits after each job, the compiled wasm is reused.
async function gs(input, args, outName) {
  const log = [];
  const wasm = await compile(); // fetch/compile errors surface here instead of hanging Module()
  const mod = await Module({
    noInitialRun: true, // otherwise gs starts in interactive mode waiting on stdin
    instantiateWasm(imports, ok) { WebAssembly.instantiate(wasm, imports).then(inst => ok(inst, wasm)); return {}; },
    print: () => {},
    printErr: s => log.push(s),
  });
  mod.FS.writeFile('in.pdf', input);
  try { mod.callMain([...args, `-sOutputFile=${outName}`, 'in.pdf']); } catch (e) { if (e?.name !== 'ExitStatus') log.push(String(e)); }
  try { return mod.FS.readFile(outName); } catch { throw new Error(log.slice(-3).join(' ') || 'no output'); }
}

const presetOf = q => (q < 34 ? 'screen' : q < 67 ? 'ebook' : 'printer');
const dpiOf = q => // keep in sync with pdfNote in engines.js
   Math.round(50 + q * 2.5); // 50–300 dpi for embedded images

function compressArgs(q) {
  const dpi = dpiOf(q);
  return ['-sDEVICE=pdfwrite', '-dCompatibilityLevel=1.5', `-dPDFSETTINGS=/${presetOf(q)}`,
    '-dNOPAUSE', '-dBATCH', '-dQUIET', '-dSAFER',
    '-dDetectDuplicateImages=true', '-dCompressFonts=true', '-dSubsetFonts=true',
    '-dDownsampleColorImages=true', '-dDownsampleGrayImages=true', '-dDownsampleMonoImages=true',
    '-dColorImageDownsampleThreshold=1.0', '-dGrayImageDownsampleThreshold=1.0',
    `-dColorImageResolution=${dpi}`, `-dGrayImageResolution=${dpi}`, `-dMonoImageResolution=${Math.max(150, dpi * 2)}`];
}
const renderArgs = dpi => ['-sDEVICE=png16m', `-r${dpi}`, '-dFirstPage=1', '-dLastPage=1',
  '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4', '-dNOPAUSE', '-dBATCH', '-dQUIET', '-dSAFER'];

self.onmessage = async ({ data: job }) => {
  try {
    const input = new Uint8Array(job.buf);
    const out = job.render
      ? await gs(input, renderArgs(job.render), 'p.png')
      : await gs(input, compressArgs(job.q), 'out.pdf');
    self.postMessage({ id: job.id, buf: out.buffer }, [out.buffer]);
  } catch (e) {
    self.postMessage({ id: job.id, error: String(e?.message ?? e) });
  }
};
