// Writes doom.pdf: one 16:9 page with the 600 framebuffer fields, the
// keyboard field, a few buttons and the page-open script from assemble.js.
//   node tools/build_pdf.js [out.pdf]
// KEYDEBUG=1 adds an on-page event log (see host.js).
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { pageScript } = require("./assemble");

const ROOT = path.resolve(__dirname, "..");
const OUT = process.argv[2] || path.join(ROOT, "doom.pdf");
const REPO = "github.com/bas3line/doom.pdf";

// ---- must match driver.wat / host.js ----
const COLS = 160, ROWS = 100, PLANES = 6;
const PLANE_RGB = [
  [0.90, 0.89, 0.84],  // 0 white
  [1.00, 0.20, 0.16],  // 1 red
  [1.00, 0.62, 0.30],  // 2 amber
  [1.00, 0.87, 0.32],  // 3 yellow
  [0.36, 0.96, 0.36],  // 4 green
  [0.42, 0.62, 1.00],  // 5 blue
];

// ---- page geometry (points) ----
const W = 1000, H = 562, M = 21;     // page, outer margin
const FS = 7.0;                      // Courier Bold size for the picture
const CW = 0.6 * FS, RH = 0.72 * FS; // cell 4.2 x 5.04, so the grid is 4:3
const GW = COLS * CW, GH = ROWS * RH;
const PAD = 8;                       // black margin around the picture
const BOX = { x: M, y: M, w: GW + 2 * PAD, h: GH + 2 * PAD };
const GX = BOX.x + PAD, GTOP = BOX.y + BOX.h - PAD;
const CX = BOX.x + BOX.w + 30, CR = W - 22, CWID = CR - CX;  // text column

// ---------------------------------------------------------------------------
// tiny PDF object writer
// ---------------------------------------------------------------------------
const objs = [];
const alloc = () => (objs.push(null), objs.length);
const set = (n, body) => (objs[n - 1] = Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"));
const R = (n) => `${n} 0 R`;
// PDF string in WinAnsi: map the few typographic characters we use
const WINANSI = { "–": "\x96", "—": "\x97", "’": "\x92", "“": "\x93", "”": "\x94", "•": "\x95" };
const ansi = (t) => String(t).replace(/[–—’“”•]/g, (c) => WINANSI[c]);
const str = (t) => "(" + ansi(t).replace(/[\\()]/g, "\\$&").replace(/\r/g, "\\r").replace(/\n/g, "\\n") + ")";
const num = (x) => (Math.round(x * 1000) / 1000).toString();
const rgb = (c) => c.map(num).join(" ");
function stream(data, flate) {
  let buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "latin1");
  if (flate) buf = zlib.deflateSync(buf, { level: 9 });
  return Buffer.concat([
    Buffer.from(`<< /Length ${buf.length}${flate ? " /Filter /FlateDecode" : ""} >>\nstream\n`, "latin1"),
    buf, Buffer.from("\nendstream", "latin1"),
  ]);
}

const CATALOG = alloc(), PAGES = alloc(), PAGE = alloc(), ACROFORM = alloc();
const CONTENT = alloc(), SCRIPT = alloc(), INFO = alloc();
const F = {};
for (const [k, base] of [["Helv", "Helvetica"], ["HeBo", "Helvetica-Bold"], ["Cour", "Courier"], ["CoBo", "Courier-Bold"]]) {
  F[k] = alloc();
  set(F[k], `<< /Type /Font /Subtype /Type1 /BaseFont /${base} /Encoding /WinAnsiEncoding >>`);
}
const FONTS = `<< ${Object.keys(F).map((k) => `/${k} ${R(F[k])}`).join(" ")} >>`;

const fields = [];
function field(dict) {
  const n = alloc();
  set(n, `<< /Type /Annot /Subtype /Widget /F 4 /P ${R(PAGE)} ${dict} >>`);
  fields.push(R(n));
}
const rect = (x, y, w, h) => `/Rect [${num(x)} ${num(y)} ${num(x + w)} ${num(y + h)}]`;
const js = (code) => `<< /S /JavaScript /JS ${str(code)} >>`;
const DBG = (what) => process.env.KEYDEBUG ? ` doom_print("${what} t=" + DOOM_HOST.now());` : "";

// ---------------------------------------------------------------------------
// type: Helvetica widths (1/1000 em) for measuring, wrapping, right-aligning
// ---------------------------------------------------------------------------
const AFM = {
  Helv: " 278!278\"355#556$556%889&667'191(333)333*389+584,278-333.278/278:278;278<584=584>584?556@1015" +
        "A667B667C722D722E667F611G778H722I278J500K667L556M833N722O778P667Q778R722S667T611U722V667W944X667Y667Z611" +
        "[278]278a556b556c500d556e556f278g556h556i222j222k500l222m833n556o556p556q556r333s500t278u556v500w722x500y500z500",
  HeBo: " 278!333\"474#556$556%889&722'238(333)333*389+584,278-333.278/278:333;333<584=584>584?611@975" +
        "A722B722C722D722E667F611G778H722I278J556K722L611M833N722O778P667Q778R722S667T611U722V667W944X667Y667Z611" +
        "[333]333a556b611c556d611e556f333g611h611i278j278k556l278m889n611o611p611q611r389s556t333u611v556w778x556y556z500",
};
const WID = {};
for (const f of Object.keys(AFM)) {
  WID[f] = {};
  for (const m of AFM[f].matchAll(/(.)(\d+)/g)) WID[f][m[1]] = +m[2];
  for (let d = 0; d < 10; d++) WID[f][d] = 556;
}
const widthOf = (font, size, t) => {
  if (font === "Cour" || font === "CoBo") return t.length * 0.6 * size;
  let w = 0;
  for (const c of t) w += WID[font][c] || ({ "–": 556, "—": 1000, "·": 278, "©": 737, "’": 222 }[c] || 556);
  return (w * size) / 1000;
};
function wrap(font, size, t, maxw) {
  const lines = [];
  let line = "";
  for (const word of t.split(" ")) {
    const next = line ? line + " " + word : word;
    if (line && widthOf(font, size, next) > maxw) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

// ---------------------------------------------------------------------------
// page content
// ---------------------------------------------------------------------------
const draw = [];
const INK = [0.07, 0.07, 0.07], BODY = [0.25, 0.25, 0.25], MUTED = [0.47, 0.47, 0.47];
const RULE = [0.84, 0.84, 0.84];
const text = (font, size, color, x, y, t, tracking = 0) =>
  draw.push(`BT /${font} ${size} Tf ${num(tracking)} Tc ${rgb(color)} rg ${num(x)} ${num(y)} Td ${str(t)} Tj ET`);
const textR = (font, size, color, xr, y, t) => text(font, size, color, xr - widthOf(font, size, t), y, t);
const hline = (x0, x1, y, color = RULE, w = 0.5) =>
  draw.push(`${rgb(color)} RG ${num(w)} w ${num(x0)} ${num(y)} m ${num(x1)} ${num(y)} l S`);
const label = (x, y, t) => text("HeBo", 6.6, MUTED, x, y, t.toUpperCase(), 0.9);

draw.push(`1 1 1 rg 0 0 ${W} ${H} re f`);
draw.push(`0 0 0 rg ${num(BOX.x)} ${num(BOX.y)} ${num(BOX.w)} ${num(BOX.h)} re f`);

// the picture: field px{plane*100+row}, read-only (Ff 1) so the viewer
// doesn't paint its "fillable form" tint over it
for (let p = 0; p < PLANES; p++)
  for (let r = 0; r < ROWS; r++) {
    const y = GTOP - (r + 1) * RH;
    field(`/FT /Tx /Ff 1 /T ${str("px" + (p * ROWS + r))} /V () /Q 0 ` +
      `/DA ${str(`/CoBo ${FS} Tf ${rgb(PLANE_RGB[p])} rg`)} ` +
      `${rect(GX - 2, y, GW + 8, RH)} /BS << /W 0 >> /MK << >>`);
  }

// title and the explanation
const TOP = BOX.y + BOX.h;
let y = TOP - 17;
text("HeBo", 23, INK, CX, y, "doom.pdf", -0.3);
y -= 21;
for (const l of ["DOOM (id Software, 1993),", "running inside this document."]) {
  text("Helv", 11, INK, CX, y, l); y -= 14.5;
}
y -= 7;
const ABOUT =
  "The engine is id’s original C source, compiled to WebAssembly and then to JavaScript, " +
  "which PDF viewers can run. The code that connects it to the document (screen, keyboard and " +
  "file system) is written by hand in WebAssembly text. Each frame is typed into 600 form " +
  "fields: 100 rows of Courier in each of six colours.";
for (const l of wrap("Helv", 8.8, ABOUT, CWID)) { text("Helv", 8.8, BODY, CX, y, l); y -= 12.4; }

// keyboard: a text field whose own text is invisible (0.1pt) over a box and
// label drawn here. This Chrome types every letter into the field whatever the
// script says, so host.js lets it and throws the text away now and then.
// /K sees each key; /Bl tells a click elsewhere from Enter.
// (the play block sits on the bottom of the column, above the frame rate)
const STATUS_Y = BOX.y + 1 + 3 * 9.2 + 7;
y = STATUS_Y + 12 + 34 + 186;
label(CX, y, "Play");
y -= 8 + 28;
const KEYBOX = { x: CX, y, w: CWID, h: 28 };
draw.push(`1 1 1 rg ${rgb(INK)} RG 0.8 w ${num(KEYBOX.x)} ${num(KEYBOX.y)} ${num(KEYBOX.w)} ${num(KEYBOX.h)} re B`);
text("Helv", 9, BODY, CX + 10, y + 10.5, "Click here, then use the keyboard");
field(`/FT /Tx /T (keys) /V ${str("\n")} /Q 0 ` +
  `/DA ${str("/Helv 0.1 Tf 1 1 1 rg")} ${rect(KEYBOX.x, KEYBOX.y, KEYBOX.w, KEYBOX.h)} /BS << /W 0 >> /MK << >> ` +
  `/AA << /K ${js("doom_key(event);")} /Bl ${js("doom_blur();" + DBG("blur"))}` +
  `${process.env.KEYDEBUG ? ` /Fo ${js(DBG("focus"))}` : ""} >>`);
// focus hops here and straight back (see host.js). 1pt, tucked into the key
// box's corner, so a zoomed-in viewer doesn't scroll anywhere else for it.
field(`/FT /Tx /T (sink) /V () /DA ${str("/Helv 1 Tf 1 1 1 rg")} ${rect(CX + 1, y + 1, 1, 1)} ` +
  `/BS << /W 0 >> /MK << >>` +
  `${process.env.KEYDEBUG ? ` /AA << /Fo ${js(DBG("sink focus"))} >>` : ""}`);

// controls, two columns of key / action with hairlines between rows
y -= 20;
const CONTROLS = [
  [["W  S", "Move"], ["Space", "Fire"]],
  [["A  D", "Turn"], ["Enter", "Select"]],
  [["Q  E", "Strafe"], ["X", "Menu"]],
  [["Shift", "Run"], ["Y  N", "Yes, no"]],
  [["F", "Use, open"], ["1–7", "Weapons"]],
];
const COL2 = CX + CWID / 2 + 6;
hline(CX, CR, y + 10);
for (const row of CONTROLS) {
  row.forEach(([key, what], i) => {
    const x = i ? COL2 : CX;
    text("CoBo", 8.6, INK, x, y, key);
    text("Helv", 8.6, BODY, x + 42, y, what);
  });
  hline(CX, CR, y - 5);
  y -= 15.5;
}
text("CoBo", 8.6, INK, CX, y, "M");
text("Helv", 8.6, BODY, CX + 42, y, "Map");
hline(CX, CR, y - 5);

// buttons for the mouse
y -= 26;
label(CX, y, "Or click");
y -= 8 + 20;
const BUTTONS = [["Menu", 27], ["Select", 32], ["Yes", 121], ["Fire", 32], ["Use", 102]];
const GAP = 5, BW = (CWID - GAP * (BUTTONS.length - 1)) / BUTTONS.length;
BUTTONS.forEach(([name, code], i) => {
  const bx = CX + i * (BW + GAP);
  draw.push(`${rgb(INK)} RG 0.8 w ${num(bx)} ${num(y)} ${num(BW)} 20 re S`);
  field(`/FT /Btn /Ff 65536 /T ${str("btn_" + name.toLowerCase())} ` +
    `/DA ${str(`/HeBo 7.5 Tf ${rgb(INK)} rg`)} ${rect(bx, y, BW, 20)} ` +
    `/BS << /W 0 >> /MK << /CA ${str(name)} >> ` +
    `/AA << /D ${js(`doom_button(${code}, 1)`)} /U ${js(`doom_button(${code}, 0)`)} >>`);
});

// on-page event log, debug builds only
if (process.env.KEYDEBUG) {
  y -= 6;
  for (let i = 0; i < 11; i++) {
    y -= 9;
    field(`/FT /Tx /Ff 1 /T ${str("log" + i)} /V () /DA ${str(`/Cour 5.6 Tf ${rgb(MUTED)} rg`)} ` +
      `${rect(CX, y, CWID, 9)} /BS << /W 0 >> /MK << >>`);
  }
}

// bottom: frame rate, then the credits, aligned to the bottom of the picture
const NOTES = [
  "DOOM © 1993 id Software. Shareware episode, doom1.wad.",
  "Engine: doomgeneric, GPL-2.0. Runs in Google Chrome.",
  "Source: " + REPO,
];
let fy = BOX.y + 1;
for (let i = NOTES.length - 1; i >= 0; i--) { text("Helv", 6.6, MUTED, CX, fy, NOTES[i]); fy += 9.2; }
hline(CX, CR, fy + 3);
field(`/FT /Tx /Ff 1 /T (status) /V (Loading...) /Q 0 /DA ${str(`/Cour 7.6 Tf ${rgb(BODY)} rg`)} ` +
  `${rect(CX - 2, STATUS_Y, CWID + 4, 12)} /BS << /W 0 >> /MK << >>`);

// ---------------------------------------------------------------------------
// assemble
// ---------------------------------------------------------------------------
set(CONTENT, stream(draw.join("\n"), true));
set(SCRIPT, stream(pageScript(), true));
set(PAGE,
  `<< /Type /Page /Parent ${R(PAGES)} /MediaBox [0 0 ${W} ${H}] ` +
  `/Resources << /Font ${FONTS} >> /Contents ${R(CONTENT)} ` +
  `/AA << /O << /S /JavaScript /JS ${R(SCRIPT)} >> >> /Annots [${fields.join(" ")}] >>`);
set(PAGES, `<< /Type /Pages /Kids [${R(PAGE)}] /Count 1 >>`);
set(ACROFORM, `<< /Fields [${fields.join(" ")}] /NeedAppearances true ` +
  `/DA (/Helv 0 Tf 0 g) /DR << /Font ${FONTS} >> >>`);
set(CATALOG, `<< /Type /Catalog /Pages ${R(PAGES)} /AcroForm ${R(ACROFORM)} ` +
  `/OpenAction [${R(PAGE)} /Fit] /PageMode /UseNone >>`);
set(INFO, `<< /Title (doom.pdf) /Subject ${str("DOOM running inside a PDF")} /Creator ${str(REPO)} >>`);

const parts = [Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1")];
let off = parts[0].length;
const xref = [];
objs.forEach((body, i) => {
  const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from("\nendobj\n")]);
  xref.push(off); parts.push(chunk); off += chunk.length;
});
let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
for (const o of xref) tail += `${String(o).padStart(10, "0")} 00000 n \n`;
tail += `trailer\n<< /Size ${objs.length + 1} /Root ${R(CATALOG)} /Info ${R(INFO)} >>\nstartxref\n${off}\n%%EOF\n`;
parts.push(Buffer.from(tail, "latin1"));

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, Buffer.concat(parts));
console.log(`${OUT}: ${(off / 1e6).toFixed(2)} MB, ${fields.length} fields, ${objs.length} objects`);
