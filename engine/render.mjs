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
};
process.on("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    if (exiting) return;
    exiting = true;
    console.error(`\nStopped (${sig}); cleaning up browser and ffmpeg processes...`);
    cleanup();
    process.exit(sig === "SIGINT" ? 130 : 143);
  });
}
process.on("uncaughtException", e => { console.error("FATAL", e.stack || e); cleanup(); process.exit(1); });
process.on("unhandledRejection", e => { console.error("FATAL", e && e.stack || e); cleanup(); process.exit(1); });

const die = msg => { console.error(msg); cleanup(); process.exit(1); };
if (!FF) die("ffmpeg missing: run  node setup.mjs  (or set FFMPEG=<path to 32-bit ffmpeg.exe>)");
if (!SHELL) die("Browser missing: run  node setup.mjs  and configure SHELL_EXE to 32-bit Chrome 109 (see references/setup-windows7.md)");
const BI = browserInfo(SHELL);
if (!BI.ok) die((!fs.existsSync(SHELL) ? "Browser missing" : "Incompatible browser") + ": " + BI.reason +
  "\nBrowser path: " + SHELL + "\nSet SHELL_EXE to 32-bit Chrome 109 (see references/setup-windows7.md).");
if (mode !== "still" && mode !== "video") die("Usage: node render.mjs still <out> <t...> | node render.mjs video <out.mp4> <workers> [from] [to]");
if (!(W >= 2 && H >= 2)) die("Invalid S size: " + process.env.S);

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

const open = async (forceSoftware = false) => {
  const isShell = /headless[-_]?shell/i.test(path.basename(SHELL));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "aura-chrome-"));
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
  let b;
  try {
    b = await pp.launch({
      executablePath: SHELL,
      headless: isShell ? "shell" : false,
      pipe: process.platform !== "win32", // Win7: use local websocket, not pipe transport
      args,
      protocolTimeout: Math.max(600000, FRAME_TIMEOUT), // CDP calls may wait as long as one frame is allowed to take
      timeout: 120000,
      env: {...process.env},
      dumpio: false,
    });
  } catch (e) {
    fs.rmSync(profile, {recursive: true, force: true}); profiles.delete(profile);
    throw Error("Could not launch browser (" + SHELL + "): " + e.message);
  }
  if (b.process()) { children.add(b.process()); b.process().on("exit", () => children.delete(b.process())); }
  let p;
  try {
    p = await b.newPage();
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
    return {b, p, profile};
  } catch (e) {
    try { await b.close(); } catch {}
    fs.rmSync(profile, {recursive: true, force: true}); profiles.delete(profile);
    throw e;
  }
};

const closeSession = async sess => {
  if (!sess) return;
  try { await sess.b.close(); } catch {}
  children.delete(sess.b.process?.());
  try { fs.rmSync(sess.profile, {recursive: true, force: true}); } catch {}
  profiles.delete(sess.profile);
};

let softwareRetried = false;
const openWithFallback = async () => {
  try { return await open(false); }
  catch (e) {
    if (e.message.includes("WebGL") && !softwareRetried && !SW()) {
      softwareRetried = true;
      console.log("GPU WebGL failed, retrying with SwiftShader software WebGL...");
      return await open(true);
    }
    throw e;
  }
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
  console.log(`Browser: ${BI.version || SHELL} | stills: ${T.length} | workers: ${n} | ${W}x${H}`);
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
  console.log(`Browser: ${BI.version || SHELL} | ${W}x${H} @ ${FPS} fps | ${(A / FPS).toFixed(2)}-${(Z / FPS).toFixed(2)}s (${total} frames) | workers: ${n} | chunk: ${CHUNK} | RESUME=${RESUME ? 1 : 0}`);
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
