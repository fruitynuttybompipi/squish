# Squish

Batch image / GIF / video compressor that runs fully in the browser. Nothing is uploaded or stored.

- **JPG** – MozJPEG · **WebP** – libwebp · **PNG** – libimagequant + oxipng (like compresspng / TinyPNG)
- **GIF** – gifsicle `--lossy` + colour reduction (like ezgif optimize)
- **SVG** – SVGO (quality slider = decimal precision)
- **WebM** – ffmpeg.wasm, VP8 (31 MB engine, loaded only when a video is added)
- **PDF** – Ghostscript (15 MB engine, loaded only when a PDF is added)

Resolution never changes. Each file can use the global settings or its own (Tune).
"Target size" searches for the highest quality that fits under the size you set.

Conversions: JPG/PNG/WebP/SVG → JPG/PNG/WebP · GIF → WebM · WebM → GIF.

## Run locally
Any static server works, e.g. `python3 -m http.server`, then open http://localhost:8000.
(Opening `index.html` straight from disk won't work: browsers block WASM/modules on `file://`.)

## Deploy
GitHub Pages: Settings → Pages → Deploy from branch → `main` / root. No build step.

## Updating the codecs
`vendor/` holds unmodified copies of the npm packages (`@jsquash/jpeg|webp|oxipng`, `imagequant`,
`gifsicle-wasm-browser`, `svgo`, `@ffmpeg/ffmpeg`, `@ffmpeg/core`, `fflate`). The only edit is
`from 'wasm-feature-detect'` → `from '../wasm-feature-detect.js'` in `jsquash/webp/encode.js`
and `jsquash/oxipng/optimise.js`, so it runs without a bundler.

`imagequant` is GPL-3.0, so this repo should stay public/open source.

Fonts (Bricolage Grotesque, JetBrains Mono) are self-hosted in `fonts/` under the SIL Open Font License.

PDF uses Ghostscript (`vendor/ghostscript`, from `@okathira/ghostpdl-wasm`, AGPL-3.0): images are re-sampled
to 50–300 dpi depending on quality; page size and text stay as they are.
