// node test-compat.mjs   Node 16 / Windows 7 32-bit compatibility audit (read-only, no render)
import fs from "fs";
import path from "path";
import os from "os";
import {spawnSync} from "child_process";
import {fileURLToPath} from "url";
import P from "./parts.mjs";
import {slowMap} from "./slow.js";
import {analyse, plan, hitsOf} from "./song.mjs";
import {ffmpeg, browser, browserInfo, peMachine, workerLimit, WIN7, IA32, NODE_MAJOR, DIR} from "./tools.mjs";

const results = [];
const check = (name, ok, evidence) => { results.push({name, status: ok ? "PASS" : "FAIL", evidence}); console.log(`${ok ? "PASS" : "FAIL"}  ${name}  — ${evidence}`); };
const unverified = (name, evidence) => { results.push({name, status: "UNVERIFIED", evidence}); console.log(`UNVERIFIED  ${name}  — ${evidence}`); };

console.log(`Aura-Reel compatibility audit | node ${process.versions.node} | ${os.platform()} ${process.arch} | RAM ${(os.totalmem() / 1024 ** 3).toFixed(1)} GB`);
check("Node.js 16 runtime", NODE_MAJOR === 16 && +process.versions.node.split(".")[1] >= 13,
  `${process.versions.node} (requires >=16.13.2; Node 20+ not required)`);
check("Memory-aware worker limit", workerLimit(3) === (IA32 || os.totalmem() < 3 * 1024 ** 3 ? 1 : os.totalmem() < 6 * 1024 ** 3 ? 2 : 3),
  `workerLimit(3)=${workerLimit(3)} on ${(os.totalmem() / 1024 ** 3).toFixed(1)} GB / ${process.arch}`);

// Dependency engines + native module audit (recursive through node_modules)
const pkgDirs = [];
const walkDeps = d => {
  if (!fs.existsSync(d)) return;
  for (const e of fs.readdirSync(d, {withFileTypes: true})) {
    if (!e.isDirectory()) continue;
    const full = path.join(d, e.name);
    if (e.name.startsWith("@")) { walkDeps(full); continue; }
    const pj = path.join(full, "package.json");
    if (fs.existsSync(pj)) { pkgDirs.push(full); walkDeps(path.join(full, "node_modules")); }
  }
};
walkDeps(path.join(DIR, "node_modules"));
const parseEngine = s => {
  const m = String(s || "").match(/(?:>=|\^|~)?\s*(\d+)\.(\d+)/);
  return m ? [+m[1], +m[2]] : null;
};
const badEngine = [], native = [];
for (const d of pkgDirs) {
  const p = JSON.parse(fs.readFileSync(path.join(d, "package.json"), "utf8"));
  const need = parseEngine(p.engines?.node);
  const cur = process.versions.node.split(".").map(Number);
  if (need && (need[0] > cur[0] || (need[0] === cur[0] && need[1] > cur[1]))) badEngine.push(`${p.name}@${p.version} needs ${p.engines.node}`);
  if (fs.existsSync(path.join(d, "binding.gyp"))) native.push(`${p.name}@${p.version}`);
  const scan = dd => {
    for (const e of fs.readdirSync(dd, {withFileTypes: true})) {
      if (e.isDirectory()) scan(path.join(dd, e.name));
      else if (e.name.endsWith(".node")) native.push(`${p.name}@${p.version} (${e.name})`);
    }
  };
  scan(d);
}
check("Dependency Node 16 engine compatibility", badEngine.length === 0,
  `${pkgDirs.length} packages checked; violations: ${badEngine.join(", ") || "none"}`);
check("No native Node addons", native.length === 0, `native modules: ${native.join(", ") || "none"}`);
check("Lockfile present (lockfileVersion 2)", fs.existsSync(path.join(DIR, "package-lock.json")) &&
  JSON.parse(fs.readFileSync(path.join(DIR, "package-lock.json"), "utf8")).lockfileVersion === 2,
  JSON.parse(fs.readFileSync(path.join(DIR, "package-lock.json"), "utf8")).lockfileVersion + "");

// FFmpeg
const FF = ffmpeg();
let encOK = false, ffInfo = "missing";
if (FF) {
  const v = spawnSync(FF, ["-version"], {encoding: "utf8", timeout: 15000});
  const e = spawnSync(FF, ["-hide_banner", "-encoders"], {encoding: "utf8", timeout: 15000});
  encOK = /libx264/.test(e.stdout) && /\baac\b/.test(e.stdout);
  ffInfo = (v.stdout || "").split("\n")[0] + ` | libx264+aac=${encOK}` +
    (os.platform() === "win32" ? ` | PE machine=0x${(peMachine(FF) || 0).toString(16)}` : "");
}
check("FFmpeg 32-bit + libx264 + aac", !!FF && encOK && (!IA32 || peMachine(FF) === 0x014c), ffInfo);

// Browser
const SH = browser(), BI = browserInfo(SH);
// A browser is required: local Chrome OR the agent sandbox browser (its endpoint must be configured and answer).
const SBX = await (await import("./browser-adapter.mjs")).probeSandbox();
check("A browser is ready (local Chrome or agent sandbox)", (!!SH && BI.ok) || SBX.ok,
  (!!SH && BI.ok ? `local Chrome: ${SH} | ${BI.version}` : `local Chrome: ${BI.reason || "not found"}`) +
  (SBX.ok ? ` | sandbox: ${SBX.version}` : ` | sandbox: ${SBX.reason.slice(0, 70)}`));
if (WIN7) check("Windows 7 browser <= 109", BI.ok && BI.major <= 109, BI.version || "UNVERIFIED on this OS");
else unverified("Windows 7 Chrome 109 launch", "actual Windows 7 32-bit hardware not available in this test environment");

// Source syntax: every source file parses on this Node version
const src = fs.readdirSync(DIR).filter(f => /\.(mjs|js)$/.test(f));
const syntaxBad = [];
for (const f of src) {
  const p = spawnSync(process.execPath, ["--check", path.join(DIR, f)], {encoding: "utf8"});
  if (p.status !== 0) syntaxBad.push(f + ": " + (p.stderr || "").split("\n")[0]);
}
check("All engine source files parse on Node 16", syntaxBad.length === 0, `${src.length} files; errors: ${syntaxBad.join("; ") || "none"}`);

// Baked SDF shapes
const want = Object.keys(P), have = fs.existsSync(path.join(DIR, "bake", "list.json"))
  ? JSON.parse(fs.readFileSync(path.join(DIR, "bake", "list.json"), "utf8")) : [];
const missing = want.filter(n => !have.includes(n));
check("All 3D shapes baked", missing.length === 0 && want.length > 0, `${have.length}/${want.length} shapes; missing: ${missing.join(",") || "none"}`);

// Slow motion time map + beat planning (story / sound design logic)
const M = slowMap([[8.3, 1.15], [8.72, 1.1], [8.95, .13], [10.35, .13], [10.55, 1.1]], 8, 11.6);
check("Slow motion real/story time map", Math.abs(M.inv(9.45) - 10.768) < .02, `story 9.45 -> real ${M.inv(9.45).toFixed(3)}`);
const C = {length: 10.6, music: {hits: [6.0]}, fx: []};
const songPath = path.resolve(DIR, "..", "music", "aura-eyes.mp3");
let A = null;
if (FF && fs.existsSync(songPath)) {
  const p = spawnSync(FF, ["-v", "error", "-i", songPath, "-ac", "2", "-ar", "48000", "-f", "f32le", "-"], {maxBuffer: 1 << 28});
  if (p.status === 0 && p.stdout) {
    const x = new Float32Array(p.stdout.buffer, p.stdout.byteOffset, p.stdout.length >> 2);
    const L = new Float32Array(x.length >> 1), R = new Float32Array(x.length >> 1);
    for (let i = 0; i < L.length; i++) { L[i] = x[2 * i]; R[i] = x[2 * i + 1]; }
    A = analyse([L, R], 48000);
  }
}
const PL = A ? plan(C, A) : [];
check("Music drop lands on big hit", PL.some(c => c.what.includes("DROP on the hit at 6.00")),
  PL.filter(c => c.what.includes("DROP")).map(c => c.what).join("; ") || "none");
check("Hits parser", JSON.stringify(hitsOf(C)) === "[6]", JSON.stringify(hitsOf(C)));

// Browser selection (auto | chrome | sandbox): pure logic, no browser is started here
const BA = await import("./browser-adapter.mjs");
const saved = {m: process.env.BROWSER_MODE, e: process.env.SANDBOX_BROWSER_CDP, s: process.env.SHELL_EXE};
try {
  delete process.env.BROWSER_MODE; delete process.env.SANDBOX_BROWSER_CDP;
  check("Browser mode default is auto", BA.requestedMode() === "auto", BA.requestedMode());
  process.env.BROWSER_MODE = "bogus";
  let rejected = false; try { BA.requestedMode(); } catch { rejected = true; }
  check("Unknown browser mode is rejected", rejected, "BROWSER_MODE=bogus -> error");
  process.env.BROWSER_MODE = "SANDBOX";
  check("Browser mode is case-insensitive", BA.requestedMode() === "sandbox", "SANDBOX -> sandbox");
  const noEp = await BA.probeSandbox(null);
  check("Sandbox: no endpoint means unavailable, nothing guessed", !noEp.ok && /no endpoint/.test(noEp.reason), noEp.reason.slice(0, 90));
  const down = await BA.probeSandbox("http://127.0.0.1:9", 2000);
  check("Sandbox: unreachable endpoint gives a clear reason", !down.ok && /not reachable/.test(down.reason), down.reason.slice(0, 90));
  process.env.SHELL_EXE = process.execPath; // structure test only: the Node binary stands in for a browser path
  const pc = await BA.plan("chrome"), ps = await BA.plan("sandbox"), pa = await BA.plan("auto");
  check("Manual chrome never uses the sandbox", JSON.stringify(pc.order) === '["chrome"]' && !pc.order.includes("sandbox"), JSON.stringify(pc.order));
  check("Manual sandbox never uses local Chrome", !ps.order.includes("chrome") && ps.order.length === 0, JSON.stringify(ps.order) + " (no endpoint set)");
  check("Auto without any browser says so", pa.order.length === 1 && pa.order[0] === "chrome", "auto with only a local browser -> chrome");
} finally {
  for (const [k, v] of [["BROWSER_MODE", saved.m], ["SANDBOX_BROWSER_CDP", saved.e], ["SHELL_EXE", saved.s]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

const fails = results.filter(r => r.status === "FAIL").length;
console.log(`\nSummary: ${results.length - fails}/${results.length} PASS/UNVERIFIED, ${fails} FAIL`);
process.exit(fails ? 1 : 0);
