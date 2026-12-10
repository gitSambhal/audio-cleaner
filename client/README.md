# LectureClean (browser version)

A static site. All audio work runs in the visitor's browser. No server code, no upload.

## What it does
- Decodes the file in the browser (Web Audio).
- Removes noise with DeepFilterNet3 compiled to WebAssembly, inside a Web Worker.
- Works offline after the first visit (service worker) and installs as an app (PWA).
- Optional speech-masked blend, pause shortening, loudness target (BS.1770), peak limiter.
- Encodes MP3 (LAME V0, 48 kHz mono) with a Xing header so players show the right length.

## What it does not do
- No Quality or Studio mode. Those models are too large and slow for a browser. Use the desktop app.
- Files over 120 minutes are refused. A 45 minute file needs about 2 GB of free memory.

## Use offline and install as an app
1. Open the site once with internet. Wait until the top bar says **Ready for offline use** (the 12 MB engine is saved).
2. After that the page works with no network and no server. Your files never leave the device.
3. Install it: in Chrome or Edge click **Install app** in the top bar (or the install icon in the address bar). On iPhone and iPad use Share, then Add to Home Screen.
4. The first visit needs internet for the fonts. Offline without that visit, the page uses system fonts.
5. A new version loads the next time you open the page. Change `VERSION` in `sw.js` when you edit files, so every device refreshes.

Service workers need `https://` or `http://localhost`. Cloudflare Pages gives you https. Opening `index.html` from a folder (`file://`) does not work offline.

## Run locally
```bash
cd client
python3 -m http.server 8790
```
Open `http://127.0.0.1:8790`.

## Deploy to Cloudflare Pages (free)
1. Open Cloudflare dashboard, Workers & Pages, Create, Pages, Upload assets.
2. Upload the `client` folder (drag and drop).
3. The `_headers` file sets the security headers and caching.

Or with Wrangler: `npx wrangler pages deploy client --project-name lectureclean`.

Size limits on the free plan: 25 MiB per file, 20,000 files. The WASM is stored gzipped
(`vendor/df/df_bg.wasm.gz`, 12.6 MB) for this reason. The worker unzips it with `DecompressionStream`.

## Third-party parts (in `vendor/`)
- `wasm-media-encoders` 0.7.0 (MIT): LAME MP3 encoder in WASM.
- `@lofcz/deepfilternet-web` 0.1.0 (MIT or Apache-2.0): DeepFilterNet3 WASM build with the model inside. This is a fork of the official DeepFilterNet source (Rikorose/DeepFilterNet). The WASM is the fork author's build, not one made here.

## Tests done
- Offline: a headless Chrome loaded the site once, then the web server was stopped and the network turned off. The page loaded and cleaned a 12 s file.
- `engine/dsp.js` loudness matches ffmpeg (-28.53 LUFS on the test clip).
- The WASM output matches the Python DeepFilterNet output within 24 dB of the signal. Algorithm delay is 1440 samples.
