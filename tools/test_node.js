// Runs the exact page script from doom.pdf in Node, with fake form fields,
// then writes HTML snapshots of what the PDF page would show.
//   node tools/test_node.js [seconds] [keys...]
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { pageScript } = require("./assemble");

const ROOT = path.resolve(__dirname, "..");
const SECONDS = Number(process.argv[2] || 8);
const KEYS = process.argv.slice(3);  // e.g. "2000:x" "2600:13" -> char at ms

const fields = {};
// the fields doom.pdf really has (getField returns null for anything else)
const getField = (name) => /^(px\d+|keys|sink|status)$/.test(name) ?
  (fields[name] ||= { name, value: "", setFocus() {}, get valueAsString() { return String(this.value); } }) : null;
let timerCode = null;
const ctx = {
  getField,
  app: {
    setInterval: (code) => (timerCode = code),
    setTimeOut: () => {},
    clearInterval: () => (timerCode = null),
    alert: (m) => { console.error("ALERT:", m); process.exitCode = 1; },
  },
  Date, Math, String, Uint8Array, Int32Array, Error,
};
ctx.globalThis = ctx;
vm.createContext(ctx);

const t0 = Date.now();
vm.runInContext(pageScript(), ctx, { filename: "doom.pdf.js" });
console.log("boot:", Date.now() - t0, "ms; timer:", timerCode);

const COLORS = ["#e0e0d8", "#ff3a2e", "#ff9438", "#ffe05a", "#5af25a", "#6699ff"];
function snapshot(file) {
  let html = `<html><body style="margin:0;background:#000">` +
    `<div style="position:relative;width:1000px;height:520px;font:bold 10px/6.5px 'Courier New',monospace">`;
  for (let L = 0; L < 6; L++)
    for (let r = 0; r < 100; r++) {
      const v = getField("px" + (L * 100 + r)).value;
      if (!v) continue;
      html += `<pre style="position:absolute;margin:0;top:${r * 6.5}px;left:0;color:${COLORS[L]}">` +
        v.replace(/&/g, "&amp;").replace(/</g, "&lt;") + `</pre>`;
    }
  fs.writeFileSync(file, html + "</div></body></html>");
}

let frames = 0, busy = 0;
const keyq = KEYS.map((k) => { const [ms, c] = k.split(":"); return { ms: +ms, c }; });
const shots = [];
while (Date.now() - t0 < SECONDS * 1000) {
  const el = Date.now() - t0;
  while (keyq.length && keyq[0].ms <= el) {
    const { c } = keyq.shift();
    const ev = c === "13" ? { willCommit: true, commitKey: 2, change: "" } : { change: c };
    vm.runInContext("doom_key(ev)", Object.assign(ctx, { ev }));
  }
  const s = Date.now();
  vm.runInContext(timerCode, ctx);
  busy += Date.now() - s; frames++;
  const sec = Math.floor(el / 1000);
  if (sec > 0 && sec % 2 === 0 && !shots.includes(sec)) {
    shots.push(sec);
    snapshot(path.join(ROOT, "build", `frame_${sec}s.html`));
  }
}
console.log(`ticks: ${frames}, avg ${(busy / frames).toFixed(2)} ms/tick`);
console.log("status:", getField("status").value);
console.log("snapshots:", shots.map((s) => `build/frame_${s}s.html`).join(", "));
