// stills:  S=.5 Q=.8 M=./film_x.js node render.mjs still out/s 0.6 2.4 7.1
// film:    S=1 Q=1 M=./film_x.js LEN=12 node render.mjs video out/film.mp4 1 [from] [to]
// S = size (1 = 1080x1920), Q = quality (.3 draft, 1 final, 1.8 close check), M = film file, LEN = seconds.
// RESUME=1 keeps valid rendered chunks and only redraws missing/corrupt ones.
// Node 16 / Windows 7 32-bit / 2 GB RAM: one browser at a time by default, frame-by-frame streaming,
// strict FFmpeg exit checks, frame timeouts, browser restart on failure, clean process shutdown.
import http from "http";
import fs from "fs";
import path from "path";
import os from "os";
import {spawn, spawnSync} from "child_process";
import pp from "puppeteer-core";
import {ffmpeg, browser, browserInfo, gpuArgs, workerLimit, SW} from "./tools.mjs";
import * as BA from "./browser-adapter.mjs";

const [,, mode, out, ...r] = process.argv;
const FPS = 24;
const SC = Number(process.env.S ?? 1);
const W = Math.round(1080 * SC / 2) * 2;
const H = Math.round(1920 * SC / 2) * 2;
const CHUNK = Math.max(1, Math.min(96, Number(process.env.CHUNK ?? 24)));
const FRAME_TIMEOUT = Math.max(10000, Number(process.env.FRAME_TIMEOUT ?? 180000));
const root = process.cwd();
const MT = {".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".bin": "application/octet-stream"};
const FF = ffmpeg();
const SHELL = browser();

// ---- process lifecycle: no orphan browser / ffmpeg / node processes ----
const children = new Set();
const profiles = new Set();
const activeSessions = new Set(); // browser sessions Aura-Reel opened (own process, or own tabs)
let lockFile = null, lockHeld = false;
let srv = null;
let exiting = false;

const cleanup = () => {
  for (const c of children) {
    try {
      if (process.platform === "win32") {
        if (c.pid) spawnSync("taskkill", ["/T", "/F", "/PID", String(c.pid)], {stdio: "ignore", timeout: 5000});
      } else if (c.pid) {
        process.kill(-c.pid, "SIGKILL");
      }
    } catch {}
    try { c.kill("SIGKILL"); } catch {}
  }
  children.clear();
  for (const d of profiles) { try { fs.rmSync(d, {recursive: true, force: true}); } catch {} }
  profiles.clear();
  try { if (srv) srv.close(); } catch {}
  if (lockHeld) { try { fs.unlinkSync(lockFile); } catch {} lockHeld = false; }
};
process.on("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    if (exiting) return;
    exiting = true;
    console.error(`\nStopped (${sig}); cleaning up browser and ffmpeg processes...`);
    // Own tabs of a sandbox browser are closed and then disconnected; a local Chrome process is closed. Bounded in time.
    const closing = Promise.all([...activeSessions].map(x => x.close().catch(() => {})));
    Promise.race([closing, new Promise(r => setTimeout(r, 4000))]).then(() => {
      cleanup();
      process.exit(sig === "SIGINT" ? 130 : 143);
    });
  });
}
process.on("uncaughtException", e => { console.error("FATAL", e.stack || e); cleanup(); process.exit(1); });
process.on("unhandledRejection", e => { console.error("FATAL", e && e.stack || e); cleanup(); process.exit(1); });

const die = msg => { console.error(msg); cleanup(); process.exit(1); };
if (!FF) die("ffmpeg missing: run  node setup.mjs  (or set FFMPEG=<path to 32-bit ffmpeg.exe>)");
// ---- browser selection: auto | chrome | sandbox (engine/browser.json or BROWSER_MODE) ----
let BMODE = "auto";
try { BMODE = BA.requestedMode(); } catch (e) { die(e.message); }
const PLAN = await BA.plan(BMODE);
console.log(BA.describePlan(PLAN));
if (!PLAN.order.length) {
  die(`No browser is available for mode "${BMODE}".\n` +
    (BMODE !== "sandbox" ? `  local Chrome: ${PLAN.chrome.reason}\n` : "") +
    (BMODE !== "chrome" ? `  sandbox: ${PLAN.sandbox.reason}\n` : "") +
    "See references/browsers.md and references/setup-windows7.md.");
}
let ACTIVE = PLAN.order[0];
const labelOf = k => k === "chrome"
  ? `local Chrome ${PLAN.chrome.version} (${PLAN.chrome.path})`
  : `agent sandbox browser ${PLAN.sandbox.version} (${PLAN.sandbox.endpoint})`;
let BROWSER_LABEL = labelOf(ACTIVE);

// ---- output lock: one render per output file at a time (two tasks must not write the same parts or MP4) ----
const acquireLock = () => {
  lockFile = path.resolve(out) + ".render.lock";
  if (fs.existsSync(lockFile)) {
    let pid = 0;
    try { pid = JSON.parse(fs.readFileSync(lockFile, "utf8")).pid | 0; } catch {}
    let alive = false;
    if (pid && pid !== process.pid) { try { process.kill(pid, 0); alive = true; } catch (e) { alive = e.code === "EPERM"; } }
    if (alive) die(`Another render is already writing ${out} (pid ${pid}). Wait for it to finish, or stop it, before rendering the same file again.`);
    console.log("Removing stale lock from an earlier render that did not finish:", lockFile);
    try { fs.unlinkSync(lockFile); } catch {}
  }
  fs.writeFileSync(lockFile, JSON.stringify({pid: process.pid, started: new Date().toISOString(), mode}));
  lockHeld = true;
};

if (mode !== "still" && mode !== "video") die("Usage: node render.mjs still <out> <t...> | node render.mjs video <out.mp4> <workers> [from] [to]");
if (!fs.existsSync(path.join(root, "bake", "list.json"))) die("The 3D shapes are not baked yet (bake/list.json is missing). Run:  node setup.mjs   (or node bake.mjs), then render again.");
if (!(W >= 2 && H >= 2)) die("Invalid S size: " + process.env.S);
if (mode === "still" || mode === "video") acquireLock();

// ---- FFmpeg process wrapper with strict exit status ----
function enc(outPath, extra = []) {
  const args = ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-r", String(FPS), "-i", "-", ...extra, outPath];
  const c = spawn(FF, args, {stdio: ["pipe", "ignore", "pipe"], windowsHide: true, detached: process.platform !== "win32"});
  children.add(c);
  let stderr = "";
  c.stderr?.on("data", d => {
    const s = d.toString();
    process.stderr.write(s);
    stderr += s;
    if (stderr.length > 8000) stderr = stderr.slice(-8000);
  });
  c.stdin?.on("error", e => { if (!c.__error) c.__error = e; }); // EPIPE must not crash Node
  const done = new Promise((res, rej) => {
    c.on("error", e => { children.delete(c); rej(Error("FFmpeg could not start: " + e.message)); });
    c.on("close", code => {
      children.delete(c);
      if (code === 0 && !c.__error) res();
      else rej(Error(`FFmpeg exited with code ${code} for ${outPath}: ${stderr || c.__error?.message || "no details"}`));
    });
  });
  done.catch(() => {}); // handled at await/close site; prevents premature unhandledRejection while frames are still rendering
  c.done = done;
  return c;
}

// Decode a video completely and count its frames; returns -1 on error.
function frameCount(file) {
  if (!fs.existsSync(file) || fs.statSync(file).size === 0) return -1;
  const p = spawnSync(FF, ["-v", "info", "-i", file, "-map", "0:v:0", "-f", "null", "-"], {encoding: "utf8", maxBuffer: 1 << 24, timeout: 300000});
  if (p.status !== 0) return -1;
  const m = [...String(p.stderr).matchAll(/frame=\s*(\d+)/g)];
  return m.length ? +m[m.length - 1][1] : -1;
}

const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, rej) => {
    const t = setTimeout(() => rej(Error(`${label} timed out after ${ms} ms`)), ms);
    const clear = () => clearTimeout(t);
    promise.then(clear, clear);
  }),
]);

// ---- local HTTP sink: browser POSTs raw RGBA frames here; nothing else touches the network ----
const sinks = new Map();
let lastSinkError = null;
srv = http.createServer(async (q, s) => {
  const u = decodeURIComponent(q.url.split("?")[0]);
  if (q.method === "POST") {
    const chunks = [];
    try {
      for await (const c of q) chunks.push(c);
      const sink = sinks.get(u);
      if (!sink) throw Error("no render sink registered for " + u);
      await sink(Buffer.concat(chunks));
      s.writeHead(200); s.end("ok");
    } catch (e) {
      lastSinkError = e;
      console.error("FRAME TRANSFER FAILED", u, e.message.slice(0, 400));
      s.writeHead(500); s.end("error");
    }
    return;
  }
  const f = path.resolve(root, "." + u);
  const ok = f.startsWith(root + path.sep) && fs.existsSync(f) && !fs.statSync(f).isDirectory() && fs.statSync(f).size < 20 * 1024 * 1024;
  if (!ok) { s.writeHead(404); s.end(); return; }
  s.writeHead(200, {"content-type": MT[path.extname(f)] ?? "application/octet-stream"});
  fs.createReadStream(f).pipe(s);
});
srv.on("error", e => die("Local render server failed: " + e.message));
await new Promise(k => srv.listen(0, "127.0.0.1", k));
const base = `http://127.0.0.1:${srv.address().port}`;

// Files are handed to Chromium through the DevTools channel; no external download.
const files = async p => {
  const c = await p.createCDPSession();
  c.on("Fetch.requestPaused", async e => {
    const u = decodeURIComponent(new URL(e.request.url).pathname);
    try {
      if (u === "/favicon.ico") return await c.send("Fetch.fulfillRequest", {requestId: e.requestId, responseCode: 204});
      const f = path.resolve(root, u.startsWith("/mesh/") ? "." + u.replace("/mesh/", "/bake/") + ".bin" : "." + u);
      const ok = f.startsWith(root + path.sep) && fs.existsSync(f) && fs.statSync(f).isDirectory() === false;
      if (!ok) { console.log("404", u); return await c.send("Fetch.fulfillRequest", {requestId: e.requestId, responseCode: 404}); }
      await c.send("Fetch.fulfillRequest", {
        requestId: e.requestId, responseCode: 200,
        responseHeaders: [{name: "content-type", value: MT[path.extname(f)] ?? "text/plain"}],
        body: fs.readFileSync(f).toString("base64"),
      });
    } catch (err) {
      try { await c.send("Fetch.failRequest", {requestId: e.requestId, errorReason: "Failed"}); } catch {}
      console.log("FETCH ERR", u, String(err.message).slice(0, 200));
    }
  });
  await c.send("Fetch.enable", {patterns: ["*/film.html*", "*.js*", "*.json*", "*/mesh/*", "*/img/*", "*/favicon.ico"].map(urlPattern => ({urlPattern}))});
};

// Open one browser session of the given kind and load the film page in it. The page setup is the same for both kinds.
const openKind = async (kind, forceSoftware = false) => {
  let sess;
  if (kind === "chrome") {
    const isShell = /headless[-_]?shell/i.test(path.basename(SHELL));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "aura-chrome-")); // own temporary profile, never the user's
    profiles.add(profile);
    const args = [
      ...gpuArgs(),
      ...(isShell ? [] : ["--headless"]), // Chrome 109 has old headless only; puppeteer's headless:"new" would fail on Win7
      "--window-size=1200,2000", "--no-first-run", "--no-default-browser-check",
      "--disable-extensions", "--disable-background-networking", "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding", "--mute-audio", `--user-data-dir=${profile}`,
      ...(process.env.BROWSER_ARGS ? process.env.BROWSER_ARGS.split(/\s+/).filter(Boolean) : []),
    ];
    if (forceSoftware) {
      const i = args.findIndex(a => a.startsWith("--use-angle="));
      if (i >= 0) args[i] = "--use-angle=swiftshader";
      else args.push("--use-angle=swiftshader");
      if (!args.includes("--enable-unsafe-swiftshader")) args.push("--enable-unsafe-swiftshader");
    }
    try {
      sess = await BA.launchChrome({
        exe: SHELL, args, profile, isShell, protocolTimeout: Math.max(600000, FRAME_TIMEOUT),
        onProcess: pr => { children.add(pr); pr.on("exit", () => children.delete(pr)); },
        onClose: () => profiles.delete(profile),
      });
    } catch (e) {
      try { fs.rmSync(profile, {recursive: true, force: true}); } catch {}
      profiles.delete(profile);
      throw e;
    }
  } else {
    sess = await BA.attachSandbox({endpoint: BA.sandboxEndpoint(), protocolTimeout: Math.max(600000, FRAME_TIMEOUT)});
  }
  activeSessions.add(sess);
  try {
    const p = await sess.newPage();
    let errs = 0;
    p.on("pageerror", e => console.log("ERR", String(e.stack ?? e).slice(0, 900)));
    p.on("console", m => (m.type() === "error" || m.text().startsWith("!")) && errs++ < 4 && console.log("LOG", m.text().slice(0, 1800)));
    await files(p);
    const qs = `w=${W}&h=${H}&q=${process.env.Q ?? 1}&m=${encodeURIComponent(process.env.M ?? "")}`;
    await p.goto(`${base}/film.html?${qs}`, {timeout: 120000});
    await p.waitForFunction("window.ready === true || window.glError", {timeout: 180000});
    const glError = await p.evaluate("window.glError || null");
    if (glError) throw Error("WebGL error: " + glError);
    if (process.env.GPU) {
      const info = await p.evaluate("window.glInfo || null");
      console.log("GPU", info);
    }
    return {kind, s: sess, p};
  } catch (e) {
    await closeSession({kind, s: sess});
    throw e;
  }
};

const closeSession = async sess => {
  if (!sess) return;
  try { await sess.s.close(); } catch {}
  activeSessions.delete(sess.s);
};

let softwareRetried = false;
// Opens a browser for rendering. Manual modes (chrome / sandbox) use only their own browser.
// auto: the browser that worked last is tried first, then the other available one; any switch is announced.
const openWithFallback = async () => {
  const order = [ACTIVE, ...PLAN.order.filter(k => k !== ACTIVE)];
  let failed = null, lastErr = null;
  for (const kind of order) {
    try {
      let sess;
      try { sess = await openKind(kind, false); }
      catch (e) {
        if (kind === "chrome" && e.message.includes("WebGL") && !softwareRetried && !SW()) {
          softwareRetried = true;
          console.log("GPU WebGL failed, retrying local Chrome with SwiftShader software WebGL...");
          sess = await openKind("chrome", true);
        } else throw e;
      }
      if (failed) console.log(`BROWSER FALLBACK: ${failed} did not work (${String(lastErr.message).slice(0, 240)}). Now using ${kind}: ${labelOf(kind)}.`);
      console.log("Browser in use: " + labelOf(kind));
      ACTIVE = kind; BROWSER_LABEL = labelOf(kind);
      return sess;
    } catch (e) {
      lastErr = e;
      if (BMODE !== "auto") throw e; // the user chose this browser: never switch without permission
      failed = kind;
      console.log(`Browser ${kind} failed: ${String(e.message).slice(0, 300)}`);
    }
  }
  throw lastErr || Error("no browser available");
};

const renderFrame = async (sess, t, url, label) => {
  lastSinkError = null;
  const res = await withTimeout(
    sess.p.evaluate((time, u) => window.shot(time, u), t, url),
    FRAME_TIMEOUT, `frame ${label} at ${t.toFixed(3)}s`);
  if (res === false) throw Error("frame script returned false: " + (lastSinkError?.message || "unknown"));
  if (lastSinkError) throw lastSinkError;
};

const progress = (done, total, t0, extra = "") => {
  const pct = (100 * done / Math.max(1, total)).toFixed(1);
  const el = (Date.now() - t0) / 1000;
  const eta = done > 0 ? ((el / done) * (total - done)).toFixed(0) : "?";
  process.stdout.write(`\r${done}/${total} frames (${pct}%) ${el.toFixed(0)}s elapsed, ETA ${eta}s ${extra}   `);
};

if (mode === "still") {
  const T = r.map(Number).filter(x => Number.isFinite(x));
  if (!T.length) die("No timestamps given for still render");
  const n = Math.min(workerLimit(process.env.J ? Number(process.env.J) : undefined), T.length);
  fs.mkdirSync(out, {recursive: true});
  const q = [...T], t0 = Date.now();
  console.log(`Browser (planned): ${BROWSER_LABEL} | stills: ${T.length} | workers: ${n} | ${W}x${H}`);
  let failed = null;
  await Promise.all(Array.from({length: n}, async () => {
    let sess = null;
    try {
      sess = await openWithFallback();
      while (q.length && !failed) {
        const t = q.shift(), k = Date.now(), u = `/s${t}`;
        const f = enc(path.join(out, t.toFixed(2).padStart(5, "0") + ".jpg"), ["-frames:v", "1", "-q:v", "2", "-pix_fmt", "yuvj420p"]);
        sinks.set(u, async d => {
          if (f.exitCode !== null || f.signalCode) throw Error("FFmpeg already exited before frame transfer");
          if (!f.stdin.write(d)) await Promise.race([
            new Promise((res, rej) => {
              const onDrain = () => { f.stdin.removeListener("error", onErr); res(); };
              const onErr = e => { f.stdin.removeListener("drain", onDrain); rej(e); };
              f.stdin.once("drain", onDrain); f.stdin.once("error", onErr);
            }),
            f.done,
          ]);
          f.stdin.end();
          await f.done;
        });
        try {
          await renderFrame(sess, t, u, "still " + t);
          console.log(t, Date.now() - k + "ms");
        } catch (e) {
          console.error("STILL FAILED", t, e.message);
          try { f.stdin.destroy(); } catch {}
          try { await f.done; } catch {}
          failed = Error(`Still render failed at ${t}s: ${e.message}`);
        } finally { sinks.delete(u); }
      }
    } catch (e) { failed = e; }
    finally { await closeSession(sess); }
  }));
  if (failed) die(failed.message);
  console.log("stills done", ((Date.now() - t0) / 1000).toFixed(0) + "s");
} else {
  const n = workerLimit(r[0] == null ? undefined : Number(r[0]));
  const A = Math.max(0, Math.round((Number(r[1]) || 0) * FPS));
  const Z = Math.round(Number(r[2] ?? process.env.LEN ?? 12) * FPS);
  if (Z <= A) die("Nothing to render: from " + (A / FPS) + "s to " + (Z / FPS) + "s");
  const RESUME = /^(1|true|yes)$/i.test(process.env.RESUME || "");
  const t0 = Date.now();
  const tmp = out + "_parts";
  fs.mkdirSync(path.dirname(path.resolve(out)), {recursive: true});
  fs.mkdirSync(tmp, {recursive: true});
  const jobs = [];
  for (let a = A; a < Z; a += CHUNK) jobs.push([a, Math.min(Z, a + CHUNK)]);
  const names = jobs.map(j => `${j[0]}.mp4`);
  // Fresh run: discard only chunks in the requested range; RESUME keeps unrelated data intact.
  for (const [a, z] of jobs) {
    const mp4 = path.join(tmp, `${a}.mp4`), ok = path.join(tmp, `${a}.ok`);
    if (RESUME) {
      if (fs.existsSync(ok) && frameCount(mp4) === z - a) continue;
    }
    for (const f of [mp4, ok]) { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {} }
  }
  const todo = jobs.filter(([a, z]) => !fs.existsSync(path.join(tmp, `${a}.ok`)));
  const total = Z - A;
  const done0 = total - todo.reduce((s, [a, z]) => s + (z - a), 0);
  let done = done0;
  console.log(`Browser (planned): ${BROWSER_LABEL} | ${W}x${H} @ ${FPS} fps | ${(A / FPS).toFixed(2)}-${(Z / FPS).toFixed(2)}s (${total} frames) | workers: ${n} | chunk: ${CHUNK} | RESUME=${RESUME ? 1 : 0}`);
  if (done0) console.log(`Resuming: ${done0} valid frames kept, ${total - done0} frames to render`);
  progress(done, total, t0);

  let fail = null;
  let sess = null;
  try {
    if (todo.length) sess = await openWithFallback();
    for (const [a, z] of todo) {
      if (fail || exiting) break;
      const mp4 = path.join(tmp, `${a}.mp4`), ok = path.join(tmp, `${a}.ok`), u = `/v${a}`;
      let attempt = 0;
      while (attempt++ < 2 && !fail && !exiting) {
        try {
          if (!sess) sess = await openWithFallback();
          const f = enc(mp4, ["-c:v", "libx264", "-crf", "14", "-preset", "fast", "-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]);
          sinks.set(u, async d => {
            if (f.exitCode !== null || f.signalCode) throw Error("FFmpeg already exited before frame transfer");
            if (!f.stdin.write(d)) await Promise.race([
              new Promise((res, rej) => {
                const onDrain = () => { f.stdin.removeListener("error", onErr); res(); };
                const onErr = e => { f.stdin.removeListener("drain", onDrain); rej(e); };
                f.stdin.once("drain", onDrain); f.stdin.once("error", onErr);
              }),
              f.done,
            ]);
          });
          for (let i = a; i < z; i++) {
            await renderFrame(sess, i / FPS, u, `chunk ${a}-${z} frame ${i}`);
            done++;
            if ((i - a) % 4 === 0 || i === z - 1) progress(done, total, t0, `chunk ${a}-${z}`);
          }
          f.stdin.end();
          await f.done;
          const nFrames = frameCount(mp4);
          if (nFrames !== z - a) throw Error(`Incomplete chunk ${mp4}: expected ${z - a} frames, decoded ${nFrames}`);
          fs.writeFileSync(ok, "");
          if (attempt > 1) console.log(`\nChunk ${a}-${z} recovered on retry ${attempt}`);
          break;
        } catch (e) {
          console.error(`\nChunk ${a}-${z} failed (attempt ${attempt}): ${e.message}`);
          try { sinks.delete(u); } catch {}
          for (const p of [mp4, ok]) { try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {} }
          done = done0 + jobs.filter(([s, e]) => fs.existsSync(path.join(tmp, `${s}.ok`))).reduce((s, [x, y]) => s + (y - x), 0);
          await closeSession(sess); sess = null;
          if (attempt >= 2) fail = e;
        } finally { sinks.delete(u); }
      }
    }
    await closeSession(sess); sess = null;
    if (fail) throw fail;
    if (exiting) die("Render stopped by signal");

    // Concatenate verified chunks into a temporary file, validate, then publish atomically.
    const list = path.join(tmp, "l.txt");
    fs.writeFileSync(list, names.map(x => `file '${x}'`).join("\n"));
    const finalTmp = path.resolve(out + ".building.mp4");
    const cat = spawn(FF, ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", finalTmp],
      {stdio: ["ignore", "inherit", "inherit"], windowsHide: true, detached: process.platform !== "win32"});
    children.add(cat);
    const code = await new Promise((res, rej) => {
      cat.on("error", rej);
      cat.on("close", res);
    });
    children.delete(cat);
    if (code !== 0) { try { fs.unlinkSync(finalTmp); } catch {} die("FFmpeg concat failed with code " + code + " (incomplete video not published)"); }
    const nFinal = frameCount(finalTmp);
    if (nFinal !== total) {
      try { fs.unlinkSync(finalTmp); } catch {}
      die("Final video frame check failed: expected " + total + ", decoded " + nFinal);
    }
    try { fs.unlinkSync(path.resolve(out)); } catch {}
    fs.renameSync(finalTmp, path.resolve(out));
    if (!/^(1|true|yes)$/i.test(process.env.KEEP_PARTS || "")) {
      for (const f of fs.readdirSync(tmp)) { try { fs.unlinkSync(path.join(tmp, f)); } catch {} }
      try { fs.rmdirSync(tmp); } catch {}
    }
    console.log(`\n${out} ${total} frames (${(total / FPS).toFixed(2)}s) verified in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  } catch (e) {
    console.error("\nRENDER FAILED:", e.message);
    try { fs.unlinkSync(path.resolve(out + ".building.mp4")); } catch {}
    cleanup();
    process.exit(1);
  }
}
srv.close();
process.exit(0);
