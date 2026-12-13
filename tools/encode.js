// Turns a SCREENCAST capture from cdp_test.js into an MP4 for X / the README.
//   FFMPEG=path/to/ffmpeg node tools/encode.js <capture dir> <out.mp4> [from_s] [to_s]
// Frames arrive whenever the page repaints, so each one is held until the
// next; the result is resampled to a constant 30 fps in real time (no speed-up).
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const [dir, out, from = "0", to = "1e9"] = process.argv.slice(2);
const frames = JSON.parse(fs.readFileSync(path.join(dir, "frames.json"), "utf8"));
const t0 = frames[0][1] + Number(from), t1 = frames[0][1] + Number(to);

const list = [];
let last = null;
for (let i = 0; i < frames.length; i++) {
  const [name, t] = frames[i];
  const next = i + 1 < frames.length ? frames[i + 1][1] : t + 1 / 30;
  if (next <= t0 || t >= t1) continue;
  const start = Math.max(t, t0), end = Math.min(next, t1);
  list.push(`file '${name}'`, `duration ${(end - start).toFixed(4)}`);
  last = name;
}
list.push(`file '${last}'`);              // concat demuxer quirk: repeat the last frame
fs.writeFileSync(path.join(dir, "list.txt"), list.join("\n") + "\n");

execFileSync(process.env.FFMPEG || "ffmpeg", [
  "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", path.join(dir, "list.txt"),
  // screencast JPEGs are full-range; players expect limited-range BT.709
  "-vf", "fps=30,scale=in_range=full:out_range=limited:out_color_matrix=bt709,format=yuv420p",
  "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
  "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-profile:v", "high",
  "-movflags", "+faststart", path.resolve(out),
], { stdio: "inherit" });
console.log(`${out}: ${((Math.min(t1, frames[frames.length - 1][1]) - t0)).toFixed(1)} s, ` +
  `${(fs.statSync(out).size / 1e6).toFixed(1)} MB`);
