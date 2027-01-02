// node setup.mjs   run once: packages, 32-bit ffmpeg, browser check, all 3D shapes.
// Node.js 16.13.2+ / Windows 7 32-bit / 2 GB RAM compatible.
import fs from "fs";
import path from "path";
import os from "os";
import {execFileSync} from "child_process";
import {ffmpeg, browser, browserInfo, WIN7, IA32, NODE_MAJOR, DIR} from "./tools.mjs";

const run = (cmd, args = []) => {
  console.log(">", cmd, args.join(" "));
  execFileSync(cmd, args, {stdio: "inherit", cwd: DIR, windowsHide: true});
};
const runNpm = args => process.platform === "win32"
  ? run("cmd.exe", ["/d", "/s", "/c", "npm", ...args])
  : run("npm", args);

console.log("Aura-Reel setup | Node", process.versions.node, "|", os.platform(), process.arch,
  "| RAM", (os.totalmem() / 1024 ** 3).toFixed(1) + " GB");
if (NODE_MAJOR < 16 || (NODE_MAJOR === 16 && +process.versions.node.split(".")[1] < 13))
  die("Node.js 16.13.2 or newer is needed (this is " + process.versions.node + "). Install Node.js 16 LTS (win-x86) from nodejs.org.");
if (WIN7) console.log("Windows 7 detected: Chrome 109.0.5414.120 (32-bit) is the newest supported browser.");
if (IA32) console.log("32-bit runtime detected: 1 rendering worker will be used to stay within the 2 GB address space.");

function die(msg) { console.error("\nSETUP ERROR: " + msg); process.exit(1); }

// 1. Dependencies from the pinned lockfile (npm ci uses lockfileVersion 2, supported by npm 8 on Node 16)
if (!fs.existsSync(path.join(DIR, "package-lock.json")))
  die("package-lock.json is missing; keep it next to package.json for a reproducible Node 16 install.");
runNpm(["ci", "--no-audit", "--no-fund"]);

// 2. Directories
fs.mkdirSync(path.join(DIR, "out"), {recursive: true});
fs.mkdirSync(path.join(DIR, "bake"), {recursive: true});

// 3. Tools
const FF = ffmpeg();
const SHELL = browser();
console.log("ffmpeg:", FF ?? "MISSING", "| browser:", SHELL ?? "MISSING");
if (!FF) die("ffmpeg not found. Re-run npm ci; @ffmpeg-installer/ffmpeg ships a 32-bit Windows ffmpeg.exe. Or set FFMPEG=<path>.");
// Browser plan: auto | chrome | sandbox (BROWSER_MODE or engine/browser.json). Nothing is guessed.
const BA = await import("./browser-adapter.mjs");
const PLAN = await BA.plan(BA.requestedMode());
console.log(BA.describePlan(PLAN));
if (!PLAN.order.length) {
  console.error("\nBROWSER NOT READY: " + (BA.requestedMode() === "sandbox" ? PLAN.sandbox.reason : BA.requestedMode() === "chrome" ? PLAN.chrome.reason : PLAN.chrome.reason + " | " + PLAN.sandbox.reason));
  console.error(`To fix it on Windows 7 32-bit (local Chrome):
  1) Install Google Chrome 109.0.5414.120 (32-bit offline installer) or 32-bit Chromium 109,
     OR run:  node browser.mjs  (downloads pinned 32-bit Chromium 109 snapshot)
  2) Point Aura-Reel at the executable:
     Git Bash:  export SHELL_EXE="/c/Program Files (x86)/Google/Chrome/Application/chrome.exe"
     PowerShell: $env:SHELL_EXE="C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
     Permanent (PowerShell): [Environment]::SetEnvironmentVariable("SHELL_EXE","C:\\...\\chrome.exe","User")
  3) Run: node setup.mjs
Or use the agent sandbox browser: set SANDBOX_BROWSER_CDP (see references/browsers.md).`);
  process.exit(1);
}
if (PLAN.chrome.ok) console.log("browser version:", PLAN.chrome.version, "| 32-bit:", PLAN.chrome.machine === 0x014c ? "yes (PE i386)" : PLAN.chrome.machine == null ? "n/a" : "no");

// 4. Bake all 3D shapes with memory-aware concurrency (1 worker on 2 GB / 32-bit)
run(process.execPath, ["bake.mjs"]);
const shapes = fs.readdirSync(path.join(DIR, "bake")).filter(f => f.endsWith(".bin")).length;
console.log("\nReady:", shapes, "shapes | ffmpeg:", FF, "| browsers allowed:", PLAN.order.join(" → "));
console.log("Test picture: S=.4 Q=.8 node render.mjs still out/test 1.2 6.9");
