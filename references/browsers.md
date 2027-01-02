# Browsers: local Chrome, agent sandbox browser, and auto

Aura-Reel draws each frame in a browser (WebGL, Three.js) and sends the pixels to FFmpeg. Two browsers can do this job:

| Mode | Which browser | Switches by itself? |
|---|---|---|
| `auto` (default) | The local Google Chrome if it is ready; otherwise the agent sandbox browser if it is ready | Yes, only when the first browser cannot be used, and it says so |
| `chrome` | Only the local Google Chrome on this computer | Never |
| `sandbox` | Only the AI agent's own sandbox browser, through its DevTools endpoint | Never |

Everything else is the same in all modes: 1080×1920 (`S=1`), 24 fps, the same scene code, the same cinematic camera, lighting, shadows, VFX, slow motion, sound, and FFmpeg H.264/AAC encoding. Browser mode changes only which browser draws the frames.

## 1. Choosing the mode

Priority: environment variable, then `engine/browser.json`, then `auto`.

```
BROWSER_MODE=chrome node render.mjs video out/film.mp4 1          # Git Bash / Linux
$env:BROWSER_MODE="sandbox"; node render.mjs video out/film.mp4 1  # PowerShell
```

`engine/browser.json` (optional, plain JSON):

```json
{
  "mode": "auto",
  "sandboxEndpoint": "http://127.0.0.1:9222"
}
```

Any other value than `auto`, `chrome` or `sandbox` stops the render with `Unknown browser mode`. A `browser.json` that is not valid JSON also stops it, with a message telling you which file to fix.

Check what is used now, without starting a browser:

```
node browser.mjs status
```

It prints the mode, the local Chrome (path and version, or why it is not usable), the sandbox (endpoint and browser, or why it is not available), and what will be used. Every render prints the plan at the start (`Browser (planned): …` in the progress header). Once a browser has actually opened, it prints `Browser in use: …`, and after a switch it also prints the `BROWSER FALLBACK` line.

## 2. Detection (nothing is guessed)

- **Local Chrome:** the path comes from `SHELL_EXE`, then the bundled `engine/chrome/`, then the standard install paths on Windows, then `PATH`. The browser must exist, run `--version`, match the computer (a 64-bit browser is refused on 32-bit Windows), and on Windows 7 be Chrome 109 or older.
- **Agent sandbox browser:** the endpoint comes only from `SANDBOX_BROWSER_CDP` or `sandboxEndpoint` in `browser.json`. Aura-Reel never scans for ports and never assumes a path. For `http://host:port` it reads `/json/version` (the standard DevTools HTTP endpoint) and requires `webSocketDebuggerUrl`. For `ws://` or `wss://` it connects directly.
- **Version of the sandbox browser:** reported by the browser itself. The real check is the scene itself: the film page must load, WebGL must start, and every frame must arrive at FFmpeg.

## 3. Local Chrome mode

- Aura-Reel starts its **own** Chrome process with its **own temporary profile** (`aura-chrome-*`). Your own Chrome profile, bookmarks and windows are never used or changed.
- Headless rendering, WebGL (ANGLE), software fallback (SwiftShader) on a WebGL failure, and frame capture are the same as before.
- At the end Aura-Reel closes that process and deletes its temporary profile.
- Windows 7 target: Chrome 109.0.5414.120, 32-bit (see `setup-windows7.md`). Chrome 110 and newer cannot run on Windows 7.
- Puppeteer compatibility: `puppeteer-core@21.11.0` (`engines.node >= 16.13.2`) is pinned, because newer Puppeteer needs Node 18 or newer.

## 4. Agent sandbox browser mode

What it is: the browser that the AI agent's own sandbox provides for its work. Aura-Reel does not start it and does not bring it in from your computer. Aura-Reel **attaches** to it through its DevTools endpoint, which is the standard Chrome DevTools Protocol (CDP).

What Aura-Reel does in this mode:

1. Connects to the endpoint from configuration (`SANDBOX_BROWSER_CDP`). Nothing is guessed.
2. Opens **its own new tab**, loads the film page there, waits for WebGL and the scene, renders the frames, and sends them to FFmpeg.
3. At the end closes **only its own tabs** and **disconnects**. It never calls "close browser" on a browser it did not start, so the agent's browser and its other tabs keep running.
4. On Ctrl+C or a stop request it closes its own tabs first (time-limited), then disconnects.

What it needs from the agent platform: a DevTools endpoint URL (`http://…` or `ws://…`) that can be reached from the machine that runs the render. If the platform gives no such endpoint, the sandbox mode is **unavailable**, and Aura-Reel says so and stops. It does not fall back to a fake browser and it does not use your local Chrome under the name "sandbox".

Current status in this development environment: **no agent sandbox DevTools endpoint was offered or reachable** (the standard DevTools port 9222 answers nothing, and no browser endpoint is listed in the session environment). Therefore the real agent sandbox browser could not be tested here. See `testing.md` for the exact tests that were run with a stand-in endpoint, and which results are UNVERIFIED for the real agent browser.

## 5. Auto mode and fallback

Plan first: `auto` lists the browsers that are ready, local Chrome first. It then tries them in that order.

- If local Chrome is not ready (not installed, wrong version, wrong architecture), auto uses the sandbox at once.
- If local Chrome is ready but fails when it starts or when WebGL starts, auto prints `Browser chrome failed: …` and tries the sandbox. When it works it prints:
  `BROWSER FALLBACK: chrome did not work (…). Now using sandbox: agent sandbox browser …`
- If a browser fails in the middle of a long render (crash, frame timeout), the same rule applies: the next render window tries the browser that worked last first, then the other one. Every switch is printed.
- `chrome` and `sandbox` modes **never** switch. If the chosen browser fails, the render stops with a clear message that names that browser and the reason.
- If no browser is ready in `auto`, the message lists both reasons.

## 6. Safety rules (both modes)

- Aura-Reel controls only the browser sessions it created.
- Never closes another Chrome window, another task's browser, or another tab.
- Never changes your Chrome profile or the agent's profile.
- Two renders of the same output file are refused: a lock file `<output>.render.lock` holds the pid of the running render. A stale lock from a crash is removed automatically when its process is gone.
- Each render has its own frame session, so two renders into different files do not share a page.

## 7. Troubleshooting

| Message | Meaning | What to do |
|---|---|---|
| `Local Chrome not found. Set SHELL_EXE ...` | No Chrome path | Install Chrome 109 (Windows 7) or set `SHELL_EXE`; or use `sandbox` |
| `Agent sandbox browser not available: no endpoint configured` | No `SANDBOX_BROWSER_CDP` | Give the endpoint from the agent platform, or use `chrome` |
| `sandbox DevTools endpoint not reachable at …` | Endpoint down or wrong | Start or reconnect the sandbox browser; check the address |
| `endpoint answers but is not a DevTools endpoint` | Wrong port or service | Use the DevTools address, not a web page |
| `Could not connect to the agent sandbox browser` | Connection refused while attaching | Check the endpoint and that nothing blocks it |
| `Could not launch local Chrome` | Chrome will not start | Check `SHELL_EXE`, 32-bit Chrome 109 on Windows 7, see `setup-windows7.md` |
| `BROWSER FALLBACK: …` | Auto switched browsers | Informational. To force one browser, set `BROWSER_MODE` |
| `Another render is already writing …` | Same output is being rendered | Wait, or stop the other render |
| `Removing stale lock …` | Earlier render crashed | Informational |

## 8. Known limits

- The agent sandbox browser could only be tested with a **stand-in** DevTools endpoint (a separate Chromium with remote debugging on 127.0.0.1). That proves the attach, frame and cleanup code, not the agent platform's own browser.
- Two different browsers can differ by a few pixel levels in anti-aliasing or colour (GPU and ANGLE differences). A video whose chunks were drawn by two browsers (after a fallback) may show small differences between those chunks. The log says which browser was in use.
- If the Node process is killed hard (not Ctrl+C), tabs it opened in a sandbox browser may stay open until closed manually. Its own Chrome process and temporary profile are removed as before when the process exits normally.
