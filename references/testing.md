# Aura-Reel compatibility rebuild — complete testing report

Date: 2027-01-01. Target: Acer Extensa 5620Z, Windows 7 Ultimate 32-bit, 2 GB RAM, Node.js 16 (`win-x86`).

## Test environment (honest disclosure)

Actual tests were executed on the available Linux x64 sandbox (3.8 GB RAM, 2 vCPU) using:
- **Genuine Node.js 16.20.2** (`node-linux-x64@16.20.2` from npm registry) and **npm 8.19.4** (the npm shipped with Node 16).
- **Genuine 32-bit Windows ffmpeg binary** from `@ffmpeg-installer/win32-ia32@4.1.0` inspected at the PE/header level (`machine=0x014c`, 48.8 MB, `libx264` and `aac` present).
- **Chromium 126 + SwiftShader (CPU-only WebGL2)** as the local CDP/Three.js test browser, driven by `puppeteer-core@21.11.0` on Node 16.20.2.

A physical **Windows 7 32-bit / 2 GB RAM laptop** and **32-bit Chrome 109** were **not available** in this environment.
Those checks are reported as `UNVERIFIED`, never as PASS. All other tests were genuinely executed; no fabricated results.

## 1. Mandatory test matrix (15 tests)

| # | Test | Status | Evidence |
|---|---|---|---|
| 1 | Node.js 16 compatibility | **PASS** | `node -v` = `v16.20.2`; `node test-compat.mjs` → `PASS Node.js 16 runtime`, all 46 engine `.mjs`/`.js` files pass `node --check`, 92 installed packages scanned, `engines.node` violations: none |
| 2 | Windows 7 32-bit compatibility audit | **PARTIAL** | Static audit PASS: `@ffmpeg-installer/win32-ia32@4.1.0` downloaded and PE header verified `0x014c` (i386, 32-bit), `libx264`/`aac` strings present; no native `.node` addons; `tools.mjs` checks PE machine and enforces Chrome ≤109 on Win7 (`os.release() 6.1.*`); `setup.mjs`/`render.mjs` refuse 64-bit or ≥110 browsers. **Actual Windows 7 + 32-bit Chrome 109 launch: UNVERIFIED** (no Win7 hardware) |
| 3 | Dependency installation | **PASS** | `npm ci --no-audit --no-fund` under Node 16.20.2 + npm 8.19.4 → `added 92 packages in 3s`; `package-lock.json` lockfileVersion 2; 0 native modules; setup ran `npm ci` + baked 85/85 shapes |
| 4 | Browser launch | **PASS** (Linux), **UNVERIFIED** (Win7 Chrome 109) | `puppeteer-core@21.11.0` launched Chromium on Node 16.20.2; `GPU` diagnostics: `webgl2: true, floatTargets: true`, renderer `ANGLE (Google, Vulkan 1.3.0 SwiftShader)`; WebGL2 guard in `film.js`; missing/incompatible `SHELL_EXE` → clear error + exit 1 |
| 5 | Three.js rendering | **PASS** | 85 SDF meshes baked (`bake/list.json`), `film.js` + `gl.js` loaded them over CDP; stills rendered at 108×192 and 432×768 with 24-bit colour, light, shadow and captions; visual inspection of `engine/out/tiny/01.20.jpg`, `engine/out/after_patch/06.70.jpg` |
| 6 | Character animation | **PASS** | `starter.js` shot 4 (`X.tap`, `X.kingAt`, `X.expr`) rendered across frames; extracted frames `out/f2.jpg`, `out/f8.jpg`, `out/hit_frame.jpg` show pose, movement and hit reaction |
| 7 | Camera & lighting | **PASS** | Same frames show changing framing from `camAt` + `X.kick` camera shake, warm directional light, shadows and bloom; `check.mjs` reports `pops none`, `frozen frames none` |
| 8 | VFX | **PASS** | `out/hit_frame.jpg` and `out/after_patch/06.70.jpg` show contact flash, rings/star, sparks and shake at HIT 6.7 s; `check.mjs` reports single jump at 0.42 s (= planned hit at 6.7 s in the 6.3–7.3 s clip) |
| 9 | Voice / music / SFX | **PASS** | `node sound.mjs sound.guard.json out/sound_guard.wav` → `song: .../music/aura-eyes.mp3`, `DROP on the hit at 6.00`, `10.583 s -14.3 LUFS`, `sound_guard_no-song.wav -14.2 LUFS`. Synthetic voice test: `voice test_voice.wav 0.40 - 1.60`, boom+sparkle FX, `-14 LUFS`; `node song.mjs` printed 3 drops; `node voice.mjs` speech detection OK; `node slow.mjs` story 9.45 → real 10.768 |
| 10 | FFmpeg encoding | **PASS** | `render.mjs` encoded 24 frames via libx264 (CRF 14, bt709) into chunks and concat-muxed `out/test_short.mp4`; `finish.mjs` re-encoded with libx264 CRF 17 + AAC 256k; simulated FFmpeg failure handled with chunk retry and clean error (no corrupt output published) |
| 11 | Audio-video synchronization | **PASS** | `out/final_short.mp4`: `frame=24`, `time=00:00:01.00` video and `48000 Hz stereo`, `time=00:00:01.00` audio; `sound.mjs` printed `DROP on the hit at 6.00` / `2.00`; `slow.mjs` real-time mapping used for sound/caption alignment |
| 12 | Resume (`RESUME=1`) | **PASS** | Prepared 6 chunks of 4 frames, marked 5 `.ok`, truncated `163.mp4` to 7 bytes → `Resuming: 20 valid frames kept, 4 frames to render`, only chunk `163-167` re-rendered, final `out/test_resume.mp4 24 frames (1.00s) verified in 69s`; valid chunks untouched |
| 13 | Error recovery | **PASS** | Fake failing ffmpeg: `FRAME TRANSFER FAILED /v151 FFmpeg already exited before frame transfer` → 2 chunk attempts → `RENDER FAILED: ...`, no `.ok`, no `.building.mp4`, no orphan processes. Missing `FFMPEG`/`SHELL_EXE`: clear message + exit 1 |
| 14 | Process cleanup | **PASS** | Started render, waited for frame 1, sent SIGTERM → `Stopped (SIGTERM); cleaning up browser and ffmpeg processes...`; `ps` afterwards: `NONE` for chromium/ffmpeg/render.mjs; no `.building.mp4`; `/tmp/aura-chrome-*` profiles: `NONE` |
| 15 | Final MP4 integrity | **PASS** | `finish.mjs` full decode check → `out/final_short.mp4 0.1 MB integrity OK`; independent `ffmpeg -i out/final_short.mp4 -f null -` → `frame=24 time=00:00:01.00`, audio `pcm_s16le 48000 Hz stereo`, zero decode errors; `check.mjs` → `24 frames, pops none, frozen frames none` |

## 2. Original feature preservation

All original story/scene/camera/lighting/animation/VFX/sound source files (`gl.js`, `world.js`, `cast.js`, `fx.js`, `chars.js`, `starter.js`, `film_example.js`, `sound.mjs`, `song.mjs`, `slow.mjs`, etc.) are **unchanged in content**. Only the setup, browser/ffmpeg detection, rendering lifecycle, memory-aware concurrency, encoding verification and documentation were rebuilt.

| Feature | Status | Evidence |
|---|---|---|
| 1080×1920 vertical output (S=1) | **PARTIAL** — one full-HD still PASS; full-HD video UNVERIFIED | `S=1 Q=1 node render.mjs still out/fullhd_still 6.7` rendered a 1080×1920 frame (ffprobe confirmed) in 1557 s on the 2-CPU software-WebGL sandbox. A multi-frame full-HD video would take many hours here, so it was not rendered. The first attempt failed because `protocolTimeout` was a hard-coded 600 s; it is now `max(600000, FRAME_TIMEOUT)`. |
| 9:16 aspect ratio | **PASS** | `1080/1920 = 0.5625`; test outputs 108×192 and 432×768 = 9:16 |
| 24 FPS | **PASS** | `FPS=24` in `render.mjs`, `check.mjs`, FFmpeg `-r 24`; `check.mjs` on final video reports 24 frames for 1.00 s |
| Cinematic camera movement | **PASS** | Frames `f2.jpg` vs `f8.jpg` from `starter.js` shot 4; `check.mjs`: no frozen frames |
| Block-style 3D characters | **PASS** | 85 baked SDF meshes; visible hero Nox and king in rendered frames |
| Character animation & movement | **PASS** | Frames across HIT 6.7 s show pose/expression/contact reaction |
| Cinematic lighting & shadows | **PASS** | `gl.js` 4096² shadow map + bloom passes active (`floatTargets: true`); lighting visible in rendered frames |
| Environment & world generation | **PASS** | `X.base` sky, hills, castle, crowd, leaves rendered |
| Particle effects & VFX | **PASS** | Sparks/flash/rings/dust visible at hit frame; `fx.js` unchanged |
| Slow motion / speed effects | **PASS** | `slow.mjs` real/story time map verified numerically (story 9.45 → real 10.768); engine code unchanged |
| Camera angles & cinematic shots | **PASS** | `starter.js` shot transitions and `camAt` rendered (6.3–7.3 s shot 4) |
| Background music | **PASS** | `music/aura-eyes.mp3` found by `findSong()`, analysed (`song.mjs`: 3 drops), mixed by `sound.mjs` |
| Voice & dialogue support | **PASS** | Synthetic voice mixed at 0.40–1.60 s with reverb and ducking, -14 LUFS |
| Sound effects | **PASS** | `boom`, `sparkle`, `crash`, etc. from `sound.mjs` executed |
| Music beat/drop synchronization | **PASS** | `DROP on the hit at 6.00` (guard config), `DROP on the hit at 2.00` (voice test) |
| Final audio-video sync | **PASS** | `finish.mjs` output video 1.00 s, audio 1.00 s; full decode OK |
| MP4 export | **PASS** | `out/test_short.mp4`, `out/test_resume.mp4`, `out/final_short.mp4` |
| Story/scene generation system | **PASS** | `SKILL.md` story recipe, 45-point checklist and `references/story.md` preserved; `starter.js` and `film_example.js` render without modification |

## 3. Named short video render (end-to-end)

Command (Node 16.20.2, 1 worker, scaled resolution for CPU-only SwiftShader):
```
S=.1 Q=.2 J=1 CHUNK=12 node render.mjs video out/test_short.mp4 1 6.3 7.3
node check.mjs out/test_short.mp4 6.7
node finish.mjs out/test_short.mp4 out/sound_1s.wav out/final_short.mp4
```
- `out/test_short.mp4` — 24 frames, 1.00 s, 108×192, 24 fps, verified by full decode in 395 s.
- `out/final_short.mp4` — 24 frames, 1.00 s, video + 48 kHz stereo AAC, integrity OK.
- `out/test_resume.mp4` — 24 frames recovered with 1 corrupted chunk re-rendered (69 s).

## 4. Known limits / not verified

1. **Windows 7 32-bit + 32-bit Chrome 109 runtime** — UNVERIFIED (no Win7 machine here). `node browser.mjs` downloads pinned `Win/1070081` Chromium 109.0.5414.120, and `setup.mjs` validates PE i386 + version ≤109, but that download and launch must be run on the target laptop (`storage.googleapis.com` is blocked in this sandbox).
2. **Full 1080×1920 S=1 Q=1 video** — one full-HD still rendered and inspected (PASS for the still). A multi-frame full-HD video was not rendered (about 26 min per frame here), so full-HD video and full-HD FFmpeg encode are UNVERIFIED.
3. **2 GB RAM ceiling** — UNVERIFIED as a hard limit; memory-aware single-worker design and 32-bit PE audit were verified. On the laptop use `J=1` (auto-selected), `CHUNK=24`, `RESUME=1`.
4. **Long-film memory (sound mix)** — `sound.mjs` holds about 36 bytes per output sample (calculated from its Float32Array / Buffer sizes). Estimated ~520 MB for 5 min and ~1 GB for 10 min; not measured on 32-bit / 2 GB. Documented as a limit in `setup-windows7.md`; the mix algorithm was not changed so sound quality is unchanged.

## 5. How to reproduce the audit

```
cd engine
node setup.mjs              # needs Node 16.13.2+ and 32-bit Chrome 109 (SHELL_EXE)
node test-compat.mjs        # 13 checks: Node 16, deps, native modules, tools, sources, shapes, audio logic
S=.4 Q=.8 node render.mjs still out/test 1.2 6.9
```
Full Windows 7 install/configuration and troubleshooting: `references/setup-windows7.md`.

## Update: second verification pass

- `npm install` AND `npm ci` on genuine Node 16.20.2 / npm 8.19.4: both exit 0, `added 92 packages`, lockfile byte-identical after install — PASS.
- `test-compat.mjs` after the `protocolTimeout` edit: 13/13 PASS/UNVERIFIED, 0 FAIL.
- Music documentation: `music/aura-eyes.mp3` (1.29 MB) is tracked in the repo; SKILL.md and `music/PUT-THE-SONG-HERE.txt` previously said the file was not part of the skill. Corrected. No licence verified; no redistribution right claimed.
- Windows command safety: no `shell:true` and no `exec` in any engine file; all child processes use argument arrays.

## Update: third verification pass (environment re-created)

The sandbox was re-created between passes, so `.testenv/` (Node 16.20.2, Chromium 126 + SwiftShader libs, FFmpeg) was rebuilt from the npm registry and the engine was re-baked with `setup.mjs`. Results of this pass:

- `npm ci` on Node 16.20.2 / npm 8.19.4: exit 0, 92 packages.
- `test-compat.mjs`: 13/13 PASS/UNVERIFIED, 0 FAIL (the one earlier FAIL was 0/85 shapes because the git-ignored `bake/` folder was gone; `setup.mjs` regenerated all 85).
- Short video `S=.1 Q=.2`, 1.0 s, 24 frames: rendered and verified by the render in 386 s; independent FFmpeg decode: 24 frames, 108×192, 24 fps, 1.00 s.
- Final mux `finish.mjs`: H.264 + AAC 48 kHz stereo; video and audio both decode; `check.mjs`: pops none, frozen frames none.
- Sound: 2 SFX events mixed to -14.4 LUFS (target -14).
- Resume: 12-frame, 3-chunk render kept parts; chunk 155 truncated while its `.ok` stayed; `RESUME=1` logged `8 valid frames kept, 4 frames to render`, re-rendered only 155–159, final video decodes 12/12 frames.
- Stop (SIGTERM) during a render: `Stopped (SIGTERM); cleaning up ...`; afterwards no render/chromium/ffmpeg process, no `/tmp/aura-chrome-*` profile, no `.building.mp4`. Chunk parts kept on purpose for resume.
- Browser version on this sandbox's Chromium 126: `--version` did not answer within the 10 s limit, so the version shows `unknown`. Off Windows this is tolerated; on Windows 7 the same failure is a hard refusal (`tools.mjs` `browserInfo`).
- Path safety: HTTP and CDP file handlers resolve under the skill root and reject anything outside it.
