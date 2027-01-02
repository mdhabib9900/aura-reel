// node finish.mjs out/film.mp4 out/sound.wav ../my-reel_v1.mp4    picture + sound, ready for upload. Never overwrites
import fs from "fs";
import path from "path";
import {spawn} from "child_process";
import {ffmpeg} from "./tools.mjs";

const [,, v, a, o] = process.argv;
const FF = ffmpeg();
if (!FF) { console.error("ffmpeg missing: run node setup.mjs"); process.exit(1); }
if (!v || !a || !o) { console.error("Usage: node finish.mjs <video.mp4> <sound.wav> <output.mp4>"); process.exit(1); }
for (const f of [v, a]) if (!fs.existsSync(f)) { console.error("Input missing:", f); process.exit(1); }
if (fs.existsSync(o)) { console.log("exists already, use the next number:", o); process.exit(1); }
fs.mkdirSync(path.dirname(path.resolve(o)), {recursive: true});
const tmp = path.resolve(o + ".building.mp4");
const args = ["-v", "error", "-y", "-i", v, "-i", a, "-map", "0:v", "-map", "1:a",
  "-c:v", "libx264", "-preset", "fast", "-crf", "17", "-profile:v", "high", "-pix_fmt", "yuv420p",
  "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
  "-c:a", "aac", "-b:a", "256k", "-shortest", "-movflags", "+faststart", tmp];
console.log(">", FF, args.join(" "));
const p = spawn(FF, args, {stdio: ["ignore", "inherit", "inherit"], windowsHide: true});
let interrupted = false;
const kill = () => { interrupted = true; try { p.kill("SIGKILL"); } catch {} };
process.on("SIGINT", kill);
process.on("SIGTERM", kill);
const code = await new Promise((res, rej) => { p.on("error", rej); p.on("close", res); });
if (code !== 0 || interrupted) {
  try { fs.unlinkSync(tmp); } catch {}
  console.error("FFmpeg failed with code " + code + "; incomplete output removed.");
  process.exit(1);
}
// Integrity check: decode the whole output (video + audio) before publishing.
const check = spawn(FF, ["-v", "error", "-i", tmp, "-f", "null", "-"], {stdio: ["ignore", "ignore", "pipe"], windowsHide: true});
let err = "";
check.stderr.on("data", d => err += d.toString());
const cc = await new Promise((res, rej) => { check.on("error", rej); check.on("close", res); });
if (cc !== 0 || fs.statSync(tmp).size === 0) {
  try { fs.unlinkSync(tmp); } catch {}
  console.error("Final MP4 failed integrity check:", err.slice(0, 600));
  process.exit(1);
}
fs.renameSync(tmp, o);
console.log(o, (fs.statSync(o).size / 1e6).toFixed(1) + " MB", "integrity OK");
