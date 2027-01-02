// Unified browser adapter for Aura-Reel.
//  - "chrome":  the local Google Chrome (or Chromium) on this computer. Aura-Reel launches its own
//               process with its own temporary profile and owns it: closing it closes the process.
//  - "sandbox": the browser of the AI agent's sandbox, reached through its DevTools (CDP) endpoint.
//               Aura-Reel only attaches. It opens and closes only its own tabs and then disconnects.
//               It never closes the browser, never touches other tabs, and never uses a local Chrome.
// No browser path, port or API is guessed: the sandbox endpoint must be given explicitly
// (SANDBOX_BROWSER_CDP or "sandboxEndpoint" in engine/browser.json). Without it, sandbox is reported unavailable.
// Node 16 only: no global fetch; HTTP is done with the "http" module.
import fs from "fs";
import path from "path";
import http from "http";
import {DIR, browser, browserInfo} from "./tools.mjs";
import pp from "puppeteer-core";

export const MODES = ["auto", "chrome", "sandbox"];

// ---- configuration: environment wins over engine/browser.json ----
export function readConfig() {
  const f = path.join(DIR, "browser.json");
  if (!fs.existsSync(f)) return {};
  try { return JSON.parse(fs.readFileSync(f, "utf8")) || {}; }
  catch (e) { throw Error(`engine/browser.json is not valid JSON (${e.message}). Fix it or delete it.`); }
}
export function requestedMode() {
  const m = String(process.env.BROWSER_MODE || readConfig().mode || "auto").trim().toLowerCase();
  if (!MODES.includes(m)) throw Error(`Unknown browser mode "${m}". Use auto, chrome or sandbox.`);
  return m;
}
export function sandboxEndpoint() {
  return String(process.env.SANDBOX_BROWSER_CDP || readConfig().sandboxEndpoint || "").trim() || null;
}

// ---- detection ----
export function detectChrome() {
  const exe = browser();
  if (!exe) return {ok: false, path: null, reason: "Local Chrome not found. Set SHELL_EXE to chrome.exe (Windows 7: Chrome 109, 32-bit)."};
  const info = browserInfo(exe);
  return {ok: !!info.ok, path: exe, version: info.version, machine: info.machine, reason: info.ok ? null : info.reason};
}

function getJson(url, timeout) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, {timeout}, res => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", c => { data += c; });
      res.on("end", () => {
        if (res.statusCode !== 200) return reject(Error("HTTP " + res.statusCode));
        try { resolve(JSON.parse(data)); } catch { reject(Error("answer is not JSON")); }
      });
    });
    req.on("timeout", () => req.destroy(Error("timeout")));
    req.on("error", reject);
  });
}

// Probe the sandbox DevTools endpoint: GET /json/version (standard DevTools HTTP endpoint).
export async function probeSandbox(endpoint = sandboxEndpoint(), timeout = 5000) {
  if (!endpoint) return {ok: false, reason: "Agent sandbox browser not available: no endpoint configured (set SANDBOX_BROWSER_CDP or engine/browser.json sandboxEndpoint)."};
  let u;
  try { u = new URL(endpoint); } catch { return {ok: false, reason: "sandbox endpoint is not a valid URL: " + endpoint}; }
  if (u.protocol === "ws:" || u.protocol === "wss:") return {ok: true, kind: "ws", endpoint, version: "unknown (checked on connect)"};
  if (u.protocol !== "http:" && u.protocol !== "https:") return {ok: false, reason: "unsupported sandbox endpoint protocol: " + u.protocol};
  try {
    const j = await getJson(new URL("/json/version", u.origin).href, timeout);
    if (!j.webSocketDebuggerUrl) return {ok: false, reason: "endpoint answers but is not a DevTools endpoint (no webSocketDebuggerUrl)"};
    return {ok: true, kind: "http", endpoint: u.origin, version: j.Browser || "unknown", userAgent: j["User-Agent"] || null};
  } catch (e) {
    return {ok: false, reason: `sandbox DevTools endpoint not reachable at ${u.origin} (${e.message}). Start or reconnect the agent sandbox browser.`};
  }
}

// ---- sessions ----
// A session exposes: kind, browser, newPage(), close(). close() closes only pages this session created.
// chrome: then closes the process it launched and removes its temporary profile.
// sandbox: then disconnects. The remote browser keeps running, untouched.
function makeSession(kind, b, extra = {}) {
  const own = new Set();
  let closed = false;
  const s = {
    kind, browser: b, ...extra,
    async newPage() {
      const p = await b.newPage();
      own.add(p);
      p.once("close", () => own.delete(p));
      return p;
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const p of [...own]) { try { await p.close(); } catch {} }
      own.clear();
      if (kind === "chrome") {
        try { await b.close(); } catch {}
        if (extra.profile) { try { fs.rmSync(extra.profile, {recursive: true, force: true}); } catch {} }
      } else {
        try { await b.disconnect(); } catch {}
      }
      if (extra.onClose) extra.onClose(s);
    },
    ownPageCount: () => own.size,
  };
  return s;
}

export async function launchChrome({exe, args, profile, isShell, protocolTimeout, onProcess, onClose}) {
  let b;
  try {
    b = await pp.launch({
      executablePath: exe,
      headless: isShell ? "shell" : false,
      pipe: process.platform !== "win32", // Win7: use local websocket, not pipe transport
      args,
      protocolTimeout,
      timeout: 120000,
      env: {...process.env},
      dumpio: false,
    });
  } catch (e) {
    throw Error("Could not launch local Chrome (" + exe + "): " + e.message);
  }
  if (b.process()) onProcess?.(b.process());
  return makeSession("chrome", b, {profile, onClose});
}

export async function attachSandbox({endpoint, protocolTimeout, onClose}) {
  const probe = await probeSandbox(endpoint);
  if (!probe.ok) throw Error(probe.reason);
  let b;
  try {
    const opts = {defaultViewport: null, protocolTimeout, timeout: 30000};
    if (probe.kind === "ws") opts.browserWSEndpoint = probe.endpoint;
    else opts.browserURL = probe.endpoint;
    b = await pp.connect(opts);
  } catch (e) {
    throw Error("Could not connect to the agent sandbox browser (" + probe.endpoint + "): " + e.message);
  }
  let version = probe.version;
  try { version = await b.version(); } catch {}
  return makeSession("sandbox", b, {endpoint: probe.endpoint, version, onClose});
}

// ---- planning (which browsers may be used, in which order) ----
// Returns {mode, chrome, sandbox, order}. order = browsers allowed to be used, preferred first.
// manual modes never fall back to the other browser.
export async function plan(mode = requestedMode()) {
  const chrome = mode === "sandbox" ? {ok: false, reason: "not requested (mode sandbox)"} : detectChrome();
  const sandbox = mode === "chrome" ? {ok: false, reason: "not requested (mode chrome)"} : await probeSandbox();
  let order;
  if (mode === "chrome") order = chrome.ok ? ["chrome"] : [];
  else if (mode === "sandbox") order = sandbox.ok ? ["sandbox"] : [];
  else order = [chrome.ok && "chrome", sandbox.ok && "sandbox"].filter(Boolean);
  return {mode, chrome, sandbox, order};
}

export function describePlan(p) {
  const lines = [`Browser mode: ${p.mode}`];
  lines.push(`  local Chrome : ${p.chrome.ok ? `ready (${p.chrome.version}) ${p.chrome.path}` : "not used — " + p.chrome.reason}`);
  lines.push(`  sandbox      : ${p.sandbox.ok ? `ready (${p.sandbox.version}) ${p.sandbox.endpoint}` : "not used — " + p.sandbox.reason}`);
  lines.push(`  will use     : ${p.order.length ? p.order.join(" → ") + (p.order.length > 1 ? "  (auto: the second only if the first fails)" : "") : "NOTHING AVAILABLE"}`);
  return lines.join("\n");
}
