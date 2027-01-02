// Locates and validates ffmpeg and the headless browser on this computer.
// Node 16 / Windows 7 32-bit / 2 GB RAM compatible. No 64-bit-only binaries.
import fs from "fs";
import path from "path";
import os from "os";
import {execFileSync} from "child_process";
import {createRequire} from "module";
import {fileURLToPath} from "url";

export const DIR = path.dirname(fileURLToPath(import.meta.url));
const rq = createRequire(import.meta.url);

// Windows 7 is OS version 6.1. Chrome 110+ requires Windows 10 (10.0).
export const WIN7 = os.platform() === "win32" && /^6\.1\./.test(os.release());
export const IA32 = process.arch === "ia32" || os.arch() === "ia32";
export const NODE_MAJOR = +process.versions.node.split(".")[0];

// Read the PE header machine field without any native dependency.
// 0x014c = i386 (32-bit), 0x8664 = AMD64 (64-bit), 0xaa64 = ARM64.
export function peMachine(exe) {
  try {
    const fd = fs.openSync(exe, "r");
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    if (n < 64 || buf[0] !== 0x4d || buf[1] !== 0x5a) return null; // not a PE exe
    const pe = buf.readUInt32LE(0x3c);
    if (pe + 6 > n || buf.readUInt32LE(pe) !== 0x00004550) return null;
    return buf.readUInt16LE(pe + 4);
  } catch { return null; }
}

export const is32BitPE = exe => peMachine(exe) === 0x014c;

const works = x => {
  if (!x) return false;
  try { execFileSync(x, ["-version"], {stdio: "ignore", timeout: 15000}); return true; }
  catch { return false; }
};

// ffmpeg order: explicit override, then the npm-bundled binary (win32-ia32 on 32-bit Windows),
// then PATH. Never pick an incompatible 64-bit executable on a 32-bit OS.
export function ffmpeg() {
  const candidates = [];
  if (process.env.FFMPEG) candidates.push(process.env.FFMPEG);
  try {
    const f = rq("@ffmpeg-installer/ffmpeg");
    if (f && typeof f.path === "string") candidates.push(f.path);
  } catch {}
  candidates.push(os.platform() === "win32" ? "ffmpeg.exe" : "ffmpeg");
  for (const c of candidates) {
    if (!works(c)) continue;
    if (os.platform() === "win32" && IA32) {
      const full = path.isAbsolute(c) ? c : null;
      if (full && peMachine(full) !== 0x014c) continue; // 64-bit exe cannot run here
    }
    return c;
  }
  return null;
}

const walk = (d, n = 5, names = ["chrome.exe", "chromium.exe", "chrome-headless-shell.exe", "chrome", "chromium", "chrome-headless-shell"]) => {
  if (n < 0 || !fs.existsSync(d)) return null;
  let entries;
  try { entries = fs.readdirSync(d, {withFileTypes: true}); } catch { return null; }
  for (const e of entries) {
    if (names.includes(e.name)) return path.join(d, e.name);
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const r = walk(path.join(d, e.name), n - 1, names);
    if (r) return r;
  }
  return null;
};

// Chrome 109 (32-bit) standard install locations on Windows 7
const winChromePaths = () => {
  const pf = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const la = process.env.LOCALAPPDATA || "";
  return [
    path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(pf, "Chromium", "Application", "chrome.exe"),
    la && path.join(la, "Google", "Chrome", "Application", "chrome.exe"),
    la && path.join(la, "Chromium", "Application", "chrome.exe"),
  ].filter(Boolean);
};

// Returns the configured browser path without validating version (setup prints a clear reason if invalid)
export function browser() {
  if (process.env.SHELL_EXE) return process.env.SHELL_EXE;
  const local = walk(path.join(DIR, "chrome"));
  if (local) return local;
  if (os.platform() === "win32") {
    for (const p of winChromePaths()) if (fs.existsSync(p)) return p;
    // PATH lookup for chrome/chromium
    for (const p of (process.env.PATH || "").split(path.delimiter)) {
      for (const n of ["chrome.exe", "chromium.exe"]) {
        const f = path.join(p, n);
        if (fs.existsSync(f)) return f;
      }
    }
  } else {
    for (const p of (process.env.PATH || "").split(path.delimiter)) {
      for (const n of ["chrome-headless-shell", "chromium", "chrome", "google-chrome"]) {
        const f = path.join(p, n);
        try { if (fs.statSync(f).isFile()) return f; } catch {}
      }
    }
  }
  return null;
}

// Validate a browser binary for Windows 7 32-bit; used by setup.mjs and render.mjs.
export function browserInfo(exe) {
  if (!exe) return {ok: false, reason: "not found"};
  if (!fs.existsSync(exe)) return {ok: false, reason: "file does not exist: " + exe};
  let version = "unknown", major = 0;
  try {
    const out = execFileSync(exe, ["--version"], {encoding: "utf8", timeout: 10000});
    const m = String(out).match(/(\d+)\.(\d+)\.(\d+)\.(\d+)/);
    if (m) { version = m[0]; major = +m[1]; }
    else version = "unknown";
  } catch (e) {
    // Some custom headless shells do not implement --version; on Win7 we still require
    // a verified version <= 109, so refuse there.
    if (WIN7) return {ok: false, reason: "cannot verify browser version (--version failed): " + String(e.message).slice(0, 160)};
    version = "unknown";
  }
  const machine = os.platform() === "win32" ? peMachine(exe) : null;
  if (machine === 0x8664 || machine === 0xaa64)
    return {ok: false, version, machine, reason: "64-bit browser cannot run on 32-bit Windows; use 32-bit Chrome 109"};
  if (WIN7 && major > 109)
    return {ok: false, version, machine, reason: "Chrome/Chromium " + version + " needs Windows 10+; Windows 7 needs version 109 (109.0.5414.120)"};
  if (IA32 && machine && machine !== 0x014c)
    return {ok: false, version, machine, reason: "browser architecture does not match 32-bit Node/Windows"};
  return {ok: true, version, major, machine};
}

// GPU / software rendering flags. Win7 has D3D11 but no Vulkan by default.
// ANGLE=swiftshader|d3d11|gl overrides the default; SW=1 forces software WebGL.
export function gpuArgs() {
  let angle = process.env.ANGLE;
  if (!angle) angle = SW() ? "swiftshader" : os.platform() === "win32" ? "d3d11" : "swiftshader";
  const a = [`--use-angle=${angle}`, "--enable-gpu", "--ignore-gpu-blocklist", "--no-sandbox", "--disable-gpu-sandbox"];
  if (os.platform() === "win32") a.push("--disable-d3d11-flip-mode");
  else a.push("--disable-dev-shm-usage");
  if (SW()) a.push("--enable-unsafe-swiftshader");
  if (process.env.GPU_ARGS) a.push(...process.env.GPU_ARGS.split(/\s+/).filter(Boolean));
  return a;
}
export const SW = () => /^(1|true|yes)$/i.test(process.env.SW || "") || /^(1|true|yes)$/i.test(process.env.SOFTWARE || "");

// Memory-aware worker count for a 2 GB / 32-bit machine.
export function workerLimit(requested) {
  const ram = os.totalmem();
  let max = ram < 3 * 1024 ** 3 ? 1 : ram < 6 * 1024 ** 3 ? 2 : 3;
  if (IA32) max = 1; // 32-bit Chromium has a ~2 GB virtual address space
  const n = requested == null ? max : Math.max(1, Math.min(3, Math.floor(Number(requested) || 1)));
  return Math.min(n, max);
}
