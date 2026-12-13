// Drives doom.pdf in a headless Chromium over the DevTools protocol: no window,
// nothing on screen. Screenshots only ever capture this page.
//   BROWSER=path/to/chrome node tools/cdp_test.js <outdir> '<json action list>'
// actions: {at, shot}  {at, click:[x,y]}  {at, key:"w"}  {at, enter:1}  {at, esc:1}
//          {at, hold:"w", ms}  {at, keys:"wd", ms} (several held together)  {at, end:1}
// env: PDF (default doom.pdf), VIEW=1920x1080, SCREENCAST=<dir> records
//      every painted frame as JPEG plus frames.json (see tools/encode.js)
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const BROWSER = process.env.BROWSER || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const OUTDIR = process.argv[2];
const ACTIONS = JSON.parse(process.argv[3] || '[{"at":12000,"shot":"boot"}]');
const PORT = 9300 + Math.floor(Math.random() * 500);
const PROFILE = path.join(OUTDIR, "profile");
const PDF = "file:///" + (process.env.PDF || path.join(ROOT, "doom.pdf")).replace(/\\/g, "/");
const [VW, VH] = (process.env.VIEW || "1600x900").split("x").map(Number);
const CAST = process.env.SCREENCAST;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  fs.mkdirSync(OUTDIR, { recursive: true });
  const browser = spawn(BROWSER, [
    "--headless=new", `--remote-debugging-port=${PORT}`, "--remote-allow-origins=*",
    `--user-data-dir=${PROFILE}`, `--window-size=${VW},${VH}`, "--no-first-run",
    "--no-default-browser-check", "--hide-scrollbars",
    "about:blank",
  ], { stdio: ["ignore", "ignore", process.env.BROWSER_LOG ? "inherit" : "ignore"] });

  let targets;
  for (let i = 0; i < 200; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); break; }
    catch { await sleep(200); }
  }
  const page = targets.find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  let id = 0;
  const frames = [];
  const pending = new Map();
  const send = (method, params = {}) => new Promise((res) => {
    const n = ++id; pending.set(n, res);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result || msg); pending.delete(msg.id); }
    if (msg.method === "Page.screencastFrame") {
      const p = msg.params, name = `f${String(frames.length).padStart(5, "0")}.jpg`;
      fs.writeFileSync(path.join(CAST, name), Buffer.from(p.data, "base64"));
      frames.push([name, p.metadata.timestamp]);
      send("Page.screencastFrameAck", { sessionId: p.sessionId });
    }
    if (msg.method === "Page.javascriptDialogOpening") {
      console.log("DIALOG:", msg.params.message);
      send("Page.handleJavaScriptDialog", { accept: true });
    }
  });

  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: VW, height: VH, deviceScaleFactor: 1, mobile: false });
  const t0 = Date.now();
  if (CAST) {
    fs.mkdirSync(CAST, { recursive: true });
    await send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: VW, maxHeight: VH, everyNthFrame: 1 });
  }
  await send("Page.navigate", { url: PDF });

  const key = async (text) => {
    const vk = text === " " ? 32 : text.toUpperCase().charCodeAt(0);
    const code = text === " " ? "Space" : /[a-z]/i.test(text) ? "Key" + text.toUpperCase() : "Digit" + text;
    await send("Input.dispatchKeyEvent", { type: "keyDown", text, key: text, code, unmodifiedText: text, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: text, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  };
  for (const a of ACTIONS.sort((x, y) => x.at - y.at)) {
    const wait = a.at - (Date.now() - t0);
    if (wait > 0) await sleep(wait);
    if (a.shot) {
      const clip = a.clip ? { x: a.clip[0], y: a.clip[1], width: a.clip[2], height: a.clip[3], scale: a.scale || 2 } : undefined;
      const { data } = await send("Page.captureScreenshot", { format: "png", clip });
      fs.writeFileSync(path.join(OUTDIR, a.shot + ".png"), Buffer.from(data, "base64"));
      console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s shot ${a.shot}`);
    } else if (a.click) {
      const [x, y] = a.click;
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    } else if (a.enter) {
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await send("Input.dispatchKeyEvent", { type: "char", key: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    } else if (a.esc) {
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await send("Input.dispatchKeyEvent", { type: "char", key: "Escape", text: "\u001b", windowsVirtualKeyCode: 27 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    } else if (a.key) {
      await key(a.key);
    } else if (a.hold || a.keys) {
      const ks = (a.hold || a.keys).split(""), end = Date.now() + a.ms;
      while (Date.now() < end) {               // emulate OS auto-repeat at ~30 Hz
        for (const k of ks) await key(k);
        await sleep(33);
      }
    }
  }
  if (CAST) {
    await send("Page.stopScreencast");
    fs.writeFileSync(path.join(CAST, "frames.json"), JSON.stringify(frames));
    console.log(`${frames.length} frames`);
  }
  ws.close();
  browser.kill();
}
main().catch((e) => { console.error(e); process.exit(1); });
