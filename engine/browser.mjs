// node browser.mjs status   (see below)
// node browser.mjs   optional: download the pinned 32-bit Chromium 109 snapshot for Windows 7
// Revision 1070081 (Win/ = 32-bit) corresponds to 109.0.5414.120, the last Chrome branch for Win7.
// Requires internet access to storage.googleapis.com; if blocked, install Chrome 109 32-bit manually
// and set SHELL_EXE (see references/setup-windows7.md).
import fs from "fs";
import path from "path";
import {install, Browser, BrowserPlatform} from "@puppeteer/browsers";
import {browser, browserInfo, peMachine, DIR} from "./tools.mjs";

// node browser.mjs status   shows the browser mode and what is available now (starts no browser)
if (process.argv[2] === "status") {
  const BA = await import("./browser-adapter.mjs");
  const PLAN = await BA.plan(BA.requestedMode());
  console.log(BA.describePlan(PLAN));
  process.exit(PLAN.order.length ? 0 : 1);
}
const BUILD = process.env.CHROMIUM_BUILD || "1070081";
const existing = browser();
if (existing && browserInfo(existing).ok) {
  console.log("Browser already configured:", existing, browserInfo(existing).version);
  process.exit(0);
}
if (process.platform !== "win32" || process.arch !== "ia32") {
  console.log("This helper downloads the 32-bit Windows 7 browser; on other systems configure SHELL_EXE manually.");
  process.exit(1);
}
console.log("Downloading pinned 32-bit Chromium 109 (build " + BUILD + ") into engine/chrome/ ...");
try {
  const b = await install({
    browser: Browser.CHROMIUM,
    buildId: BUILD,
    platform: BrowserPlatform.WIN32,
    cacheDir: path.join(DIR, "chrome"),
    downloadProgressCallback: (pct, total) => {
      if (Number.isFinite(pct)) process.stdout.write(`\r${pct.toFixed(0)}% of ${(total / 1e6).toFixed(0)} MB   `);
    },
  });
  const exe = b.executablePath;
  console.log("\nInstalled:", exe);
  const machine = peMachine(exe);
  const info = browserInfo(exe);
  if (machine !== 0x014c || !info.ok) {
    console.error("Downloaded browser failed 32-bit Win7 validation:", info.reason, "machine:", machine);
    process.exit(1);
  }
  console.log("Validated:", info.version, "| PE i386 (32-bit)");
  console.log("Set it permanently, for example in PowerShell:\n" +
    `  [Environment]::SetEnvironmentVariable("SHELL_EXE","${exe}","User")\n` +
    "Then run: node setup.mjs");
} catch (e) {
  console.error("\nDownload failed:", e.message);
  console.error("Install 32-bit Google Chrome 109.0.5414.120 manually and set SHELL_EXE (see references/setup-windows7.md).");
  process.exit(1);
}
