// Builds the single script that a PDF page runs when it opens:
//   instantiateDoom()  (engine + driver, lowered to JS by wasm2js)
// + host.js            (field / timer / keystroke glue)
// + the shareware WAD as base64
// + doom_main()
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

function coreModule() {
  let s = fs.readFileSync(path.join(ROOT, "build", "doom.wasm.js"), "utf8");
  s = s.replace(/^import \* as host from 'host';\s*$/m, "");
  const cut = s.indexOf("var retasmFunc = asmFunc(");
  if (cut < 0) throw new Error("wasm2js output changed shape: no retasmFunc");
  s = s.slice(0, cut);
  if (/^\s*(import|export)\s/m.test(s)) throw new Error("module syntax left in wasm2js output");
  return "function instantiateDoom(host) {\n" + s + "\nreturn asmFunc({ host: host });\n}\n";
}

function pageScript() {
  const host = fs.readFileSync(path.join(ROOT, "src", "host.js"), "utf8");
  const wad = fs.readFileSync(path.join(ROOT, "wad", "doom1.wad")).toString("base64");
  const dbg = (process.env.KEYDEBUG ? "var DOOM_DEBUG = 1;\n" : "") +
    (process.env.NOWATCH ? "var DOOM_NOWATCH = 1;\n" : "");
  // EXTRA_JS=file appends a script after host.js (test harnesses only)
  const extra = process.env.EXTRA_JS ? fs.readFileSync(process.env.EXTRA_JS, "utf8") + "\n" : "";
  return dbg + coreModule() + "\n" + host + "\n" + extra + 'var DOOM_WAD = "' + wad + '";\ndoom_main();\n';
}

module.exports = { pageScript };
