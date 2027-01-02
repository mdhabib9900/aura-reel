# Windows 7 32-bit / 2 GB RAM / Node.js 16 setup and troubleshooting

Target machine: **Acer Extensa 5620Z — Windows 7 Ultimate 32-bit, 2 GB RAM, 64-bit-capable CPU, Node.js 16**.
Everything in the skill runs on **Node.js 16.13.2+ (32-bit `win-x86`)**. No Node 20+, no 64-bit binaries,
no Chrome 110+, no native C++ addons.

## 1. Quick start (Bengali / সংক্ষেপ)

1. **Node.js 16 ইনস্টল করুন:** https://nodejs.org/dist/v16.20.2/node-v16.20.2-win-x86.msi (32-bit)।
   `node -v` → `v16.20.2` দেখাবে।
2. **Browser:** Windows 7-এ সবচেয়ে নতুন যে Chrome চলে তা **Chrome 109 (32-bit)**।
   32-bit Chrome 109.0.5414.120 ইনস্টল করুন অথবা `engine/` ফোল্ডারে `node browser.mjs` চালান
   (এটি পিন করা 32-bit Chromium 109 snapshot ডাউনলোড করে)।
3. **Path সেট করুন** (PowerShell):
   ```powershell
   $env:SHELL_EXE="C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
   ```
   স্থায়ীভাবে: `[Environment]::SetEnvironmentVariable("SHELL_EXE","C:\Program Files (x86)\Google\Chrome\Application\chrome.exe","User")`
4. **`reel/engine/` ফোল্ডারে** চালুন: `node setup.mjs` (প্যাকেজ + 32-bit ffmpeg + 85টি 3D shape)।
5. টেস্ট ছবি: `S=.4 Q=.8 node render.mjs still out/test 1.2 6.9`
6. ভিডিও: `S=1 Q=1 M=./film_x.js LEN=12 node render.mjs video out/film.mp4 1`

> 2 GB RAM-এ সবসময় শেষের সংখ্যা `1` (একটি browser worker) রাখুন। এতে ভিডিওর মান কমে না,
> শুধু একসঙ্গে একাধিক browser RAM খায় না।

## 2. Exact pinned dependencies (Node 16 verified)

| Package | Version | Why |
|---|---|---|
| `puppeteer-core` | `21.11.0` | Last line with `engines.node >=16.13.2`; 22+ needs Node 18, 25+ needs Node 22 |
| `three` | `0.160.1` | WebGL2 ES module; all shaders/materials used by `gl.js` work on Chromium 109 |
| `@ffmpeg-installer/ffmpeg` | `1.1.0` | Ships `@ffmpeg-installer/win32-ia32@4.1.0` — a genuine 32-bit i386 `ffmpeg.exe` with `libx264` + `aac` |
| `npm` | 8.x (bundled with Node 16) | Reads `lockfileVersion: 2` |

`engine/package-lock.json` pins every transitive dependency. Install with `npm ci --no-audit --no-fund`.

**Why not the old setup?**
- `puppeteer-core@26.3.0` requires Node ≥ 22.12 and launches `chrome-headless-shell@stable` (Win10+/64-bit only).
- `ffmpeg-static` does not ship a `win32-ia32` binary.
- Chrome 110+ cannot start on Windows 7 and is 64-bit on modern builds. Chrome **109.0.5414.120** is the last Windows 7 branch and has a 32-bit build.

## 3. Browser installation (choose one)

### A) Official Google Chrome 109, 32-bit (recommended)
Download the pinned **109.0.5414.120 32-bit offline installer** (hosted on `dl.google.com`) and install it.
Set `SHELL_EXE` to `C:\Program Files (x86)\Google\Chrome\Application\chrome.exe`.

### B) Pinned 32-bit Chromium 109 snapshot (automatic)
In `engine/` run:
```
node browser.mjs
```
This downloads `https://storage.googleapis.com/chromium-browser-snapshots/Win/1070081/chrome-win.zip`
(revision 1070081 = 109.0.5414.120, `Win/` = 32-bit) into `engine/chrome/`, verifies the PE header is
i386 (32-bit), and prints the exact `SHELL_EXE` command. Requires access to `storage.googleapis.com`.

### Configure SHELL_EXE
```powershell
# current PowerShell session only
$env:SHELL_EXE="C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
# permanent for this Windows user (then reopen PowerShell)
[Environment]::SetEnvironmentVariable("SHELL_EXE","C:\Program Files (x86)\Google\Chrome\Application\chrome.exe","User")
```
Git Bash:
```bash
export SHELL_EXE="/c/Program Files (x86)/Google/Chrome/Application/chrome.exe"
```
`setup.mjs` and `render.mjs` also auto-detect `engine/chrome/` and the standard `Program Files (x86)` paths.
If no suitable browser is found they **stop with a clear error** instead of silently failing.

Use `SHELL_EXE` for *any* compatible 32-bit Chromium/Chrome executable (e.g. portable Chromium 109).

### Browser modes (auto / chrome / sandbox)

`BROWSER_MODE` or `engine/browser.json` chooses the browser: `auto` (default: local Chrome if ready, otherwise the agent sandbox browser, announced), `chrome` (local Chrome only), or `sandbox` (agent sandbox browser only, needs `SANDBOX_BROWSER_CDP`). Check what is available now with `node browser.mjs status`. Full details and what is and is not verified: `references/browsers.md`.

## 4. Setup and generation workflow

Work inside a copy of the skill's `engine/` (e.g. `C:\reels\reel\engine\`), never inside `.claude\skills\aura-reel\`:

```powershell
node setup.mjs                                          # once: npm ci, check tools, bake shapes
S=.4; Q=.8; node render.mjs still out/test 1.2 6.9      # test pictures
$env:M="./film_x.js"; $env:LEN="12"
S=1; Q=1; node render.mjs video out/film.mp4 1         # 1 browser = safe on 2 GB
node check.mjs out/film.mp4 2,4.2,6                     # jump check
node sound.mjs sound.json out/sound.wav                 # voices + effects + song (-14 LUFS)
node finish.mjs out/film.mp4 out/sound.wav ../my-reel_v1.mp4
node finish.mjs out/film.mp4 out/sound_no-song.wav ../my-reel_v1_no-song.mp4
```
If a render stops: `RESUME=1; node render.mjs video out/film.mp4 1` — only missing or corrupt chunks are re-rendered.

### Memory / reliability environment variables

| Variable | Default | Meaning |
|---|---|---|
| `J` / last argument | auto (1 on 2 GB / 32-bit) | Browser workers; never raise above 1 on 2 GB |
| `CHUNK` | `24` | Frames per FFmpeg chunk (1 s). Smaller = finer resume, less RAM |
| `RESUME=1` | off | Keep valid chunks, decode-verify each, re-render only broken ones |
| `KEEP_PARTS=1` | off | Keep `_parts` chunks after successful concat |
| `FRAME_TIMEOUT` | `180000` | ms before a stuck frame triggers a browser restart + retry |
| `ANGLE` | `d3d11` on Win7, `swiftshader` elsewhere | GPU backend (`SW=1` forces SwiftShader software WebGL) |
| `GPU=1` | off | Print WebGL2 renderer info at startup |
| `FFMPEG` | auto | Override ffmpeg path (must be 32-bit on 32-bit Windows) |
| `SHELL_EXE` | auto | Override browser path |
| `BROWSER_ARGS` | empty | Extra Chromium flags (space separated) |

**Visual quality is never reduced automatically.** `S`, `Q`, `CRF 14` (chunk) / `CRF 17` (final) stay as in the
original engine; `-preset fast` in `finish.mjs` only reduces encode CPU time, not visual quality.

## 5. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `Node.js 16.13.2 or newer is needed` | Node 12/14 or a 64-bit Node in PATH | Install `node-v16.20.2-win-x86.msi`, check `where node` |
| `Chrome/Chromium <version> needs Windows 10+; Windows 7 needs version 109` | Chrome 110+ installed | Install 32-bit Chrome 109; set `SHELL_EXE` |
| `64-bit browser cannot run on 32-bit Windows` | 64-bit `chrome.exe` / ffmpeg | Use 32-bit Chrome 109; bundled `@ffmpeg-installer/win32-ia32` |
| `Browser missing: ...` | No browser found | Run `node browser.mjs` or install Chrome 109 and set `SHELL_EXE` |
| `out of memory` / sound mix stops on a long film | `sound.mjs` keeps the whole mix in memory: about 36 bytes per sample, so roughly 100 MB for 1 min, 520 MB for 5 min, 1 GB for 10 min | Keep one film under about 5 minutes on 2 GB, or render it as parts and join them with ffmpeg concat (`finish.mjs` only muxes one video with one sound file). Estimate from the code, not measured on the laptop |
| `ffmpeg missing` | `npm ci` skipped | Re-run `node setup.mjs`; or set `FFMPEG` |
| `WebGL2 is not available` | GPU driver / browser flags | Try `SW=1` (SwiftShader); enable hardware acceleration in Chrome |
| `ERR... frame timed out` | Stalled WebGL call or driver | Automatic browser restart + retry twice; check `FRAME_TIMEOUT` |
| `memory allocation failed` / browser crash | 2 GB RAM exhausted | Keep workers at `1`, close other programs, `CHUNK=12`, `RESUME=1` |
| `FFmpeg exited with code ...` / incomplete MP4 | Broken chunk or disk full | Chunk is deleted automatically; `RESUME=1` re-renders it; check free disk |
| `pageerror` / black frames | Bad `M=` film file or missing bake shape | Re-run `node bake.mjs`, check the logged error and film file |
| Orphan `chrome.exe` / `ffmpeg.exe` after Ctrl+C | Interrupted process | `render.mjs` kills its whole process tree on SIGINT/SIGTERM; if power was lost, run `taskkill /T /F /IM chrome.exe` and delete `out\*_parts\*.building.mp4` |
| `exists already, use the next number` | `finish.mjs` never overwrites | Use `my-reel_v2.mp4` |

`setup.mjs` validates the Node version, browser version and PE architecture; `render.mjs` refuses incompatible
binaries before starting, verifies every encoded chunk and the final MP4 by full decode, and cleans up
browser/ffmpeg child processes on exit or signals.
