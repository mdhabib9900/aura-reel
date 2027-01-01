// node bake.mjs            missing shapes
// node bake.mjs nBody gHair  these again (after a change in parts.mjs or parts_cast.mjs)
// On 2 GB / 32-bit machines only 1 worker runs to avoid exhausting RAM or the 32-bit address space.
import {Worker, isMainThread, parentPort} from "worker_threads";
import fs from "fs";
import os from "os";
import path from "path";
import {fileURLToPath} from "url";
import {mesh} from "./sdf.mjs";
import P from "./parts.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
if (isMainThread) {
  const want = process.argv.slice(2);
  fs.mkdirSync(path.join(DIR, "bake"), {recursive: true});
  const q = Object.keys(P).filter(n => want.length ? want.some(w => n.startsWith(w)) : !fs.existsSync(path.join(DIR, "bake", n + ".bin")));
  const low = os.totalmem() < 3 * 1024 ** 3 || process.arch === "ia32";
  const count = low ? 1 : Math.min(2, Math.max(1, os.cpus().length - 2), Math.max(1, q.length));
  const k = Date.now();
  console.log(`bake: ${q.length} shape(s), ${count} worker(s)${low ? " (low-RAM / 32-bit)" : ""}`);
  await Promise.all(Array.from({length: count}, () => new Promise(res => {
    if (!q.length) return res();
    const w = new Worker(new URL(import.meta.url));
    let done = false;
    const nx = () => {
      if (q.length) w.postMessage(q.shift());
      else { done = true; w.terminate().then(res, res); }
    };
    w.on("message", m => { console.log(m); nx(); });
    w.on("error", e => { console.log("ERR", e.message); done = true; w.terminate().then(res, res); });
    w.on("exit", c => { if (!done && c !== 0) { console.log("bake worker exited unexpectedly", c); q.length = 0; } res(); });
    nx();
  })));
  fs.writeFileSync(path.join(DIR, "bake", "list.json"),
    JSON.stringify(fs.readdirSync(path.join(DIR, "bake")).filter(f => f.endsWith(".bin")).map(f => f.slice(0, -4))));
  console.log("shapes done", Date.now() - k, "ms");
} else parentPort.on("message", n => {
  const p = P[n], k = Date.now(), m = mesh(p.f, p.lo, p.hi, p.h, p.col), v = m.V.length / 3;
  const b = Buffer.concat([Buffer.from(new Uint32Array([v, m.T.length, p.col ? 1 : 0, 0]).buffer),
    ...[m.V, m.N, ...(p.col ? [m.C] : []), m.T].map(a => Buffer.from(a.buffer))]);
  fs.writeFileSync(path.join(DIR, "bake", n + ".bin"), b);
  parentPort.postMessage(`${n} v${v} t${m.T.length / 3} ${Date.now() - k}ms`);
});
