// host.js — the PDF side of the bridge.
//
// A PDF viewer gives a script exactly three useful things: form fields it can
// write text into, a timer, and keystroke events. This file wires those to the
// WebAssembly driver. All of the actual logic (rendering, input, the
// filesystem) lives in the hand-written driver.wat / wasi.wat.
//
// instantiateDoom() is the whole engine + driver, lowered to JS by wasm2js.

var DOOM_COLS = 160, DOOM_LINES = 600;
var DOOM = null, DOOM_HEAP = null, DOOM_HEAP32 = null, DOOM_TIMER = null;
var DOOM_FIELDS = [], DOOM_LOGF = [], DOOM_STATUS = null;
var DOOM_T0 = Date.now(), DOOM_LOG = [];
var DOOM_FRAMES = 0, DOOM_BUSY = 0, DOOM_FPS_AT = Date.now(), DOOM_LASTKEY = "";

function doom_print(text) {
  var lines = text.split("\n");
  for (var i = 0; i < lines.length; i++) if (lines[i].length) DOOM_LOG.push(lines[i]);
  while (DOOM_LOG.length > DOOM_LOGF.length) DOOM_LOG.shift();
  for (var j = 0; j < DOOM_LOGF.length; j++) DOOM_LOGF[j].value = DOOM_LOG[j] || "";
}

var DOOM_HOST = {
  now: function () { return (Date.now() - DOOM_T0) | 0; },

  // driver.wat hands over a list of (field, length) pairs that changed
  present: function (list, count, base) {
    var h = DOOM_HEAP, w = DOOM_HEAP32, at = list >> 2;
    for (var i = 0; i < count; i++, at += 2) {
      var line = w[at], len = w[at + 1], p = base + line * DOOM_COLS;
      DOOM_FIELDS[line].value = len ? String.fromCharCode.apply(null, h.subarray(p, p + len)) : "";
    }
  },

  log: function (ptr, len) {
    doom_print(String.fromCharCode.apply(null, DOOM_HEAP.subarray(ptr, ptr + len)));
  },

  exit: function (code) { throw new Error("Doom exited with code " + code); }
};

// base64 -> linear memory, without atob (PDF JavaScript doesn't have it)
function doom_unpack(b64, heap, at) {
  var map = new Uint8Array(128), abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (var i = 0; i < 64; i++) map[abc.charCodeAt(i)] = i;
  var n = b64.length, j = at;
  for (var k = 0; k < n; k += 4) {
    var a = map[b64.charCodeAt(k)], b = map[b64.charCodeAt(k + 1)];
    var c = map[b64.charCodeAt(k + 2)], d = map[b64.charCodeAt(k + 3)];
    heap[j++] = (a << 2) | (b >> 4);
    if (b64.charCodeAt(k + 2) !== 61) heap[j++] = ((b & 15) << 4) | (c >> 2);
    if (b64.charCodeAt(k + 3) !== 61) heap[j++] = ((c & 3) << 6) | d;
  }
  return j - at;
}

function doom_wad_size(b64) {
  var n = b64.length;
  return (n / 4) * 3 - (b64.charCodeAt(n - 1) === 61) - (b64.charCodeAt(n - 2) === 61);
}

function doom_main() {
  if (DOOM) return;                         // page-open can fire more than once
  try {
    DOOM = instantiateDoom(DOOM_HOST);
    DOOM_HEAP = new Uint8Array(DOOM.memory.buffer);
    DOOM_HEAP32 = new Int32Array(DOOM.memory.buffer);
    for (var i = 0; i < DOOM_LINES; i++) DOOM_FIELDS.push(globalThis.getField("px" + i));
    for (var j = 0; globalThis.getField("log" + j); j++) DOOM_LOGF.push(globalThis.getField("log" + j));
    DOOM_STATUS = globalThis.getField("status");
    DOOM_KEYS = globalThis.getField("keys");
    DOOM_SINK = globalThis.getField("sink");

    var size = doom_wad_size(DOOM_WAD);
    doom_unpack(DOOM_WAD, DOOM_HEAP, DOOM.pdf_boot(size));
    DOOM.pdf_start();
    DOOM_TIMER = app.setInterval("doom_frame()", 1);
    doom_refocus();                         // so you can just start typing
  } catch (e) {
    app.alert("Doom failed to boot:\n" + (e.stack || e));
  }
}

function doom_frame() {
  try {
    var t = Date.now();
    DOOM.pdf_tick();
    DOOM_FRAMES++;
    DOOM_BUSY += Date.now() - t;
    if (t - DOOM_FPS_AT >= 1000) {
      var fps = DOOM_FRAMES * 1000 / (t - DOOM_FPS_AT);
      DOOM_STATUS.value = fps.toFixed(1) + " fps, " +
        (DOOM_BUSY / Math.max(1, DOOM_FRAMES)).toFixed(0) + " ms per frame" +
        (typeof DOOM_DEBUG != "undefined" && DOOM_LASTKEY ? ", key " + DOOM_LASTKEY : "");
      DOOM_FRAMES = 0; DOOM_BUSY = 0; DOOM_FPS_AT = t;
    }
    // Esc ends editing without telling the script. When nothing has been
    // typed for a second, quietly hop focus back so the next key still lands.
    if (t - DOOM_KEY_AT > 1000 && t - DOOM_HOP_AT > 1000 && typeof DOOM_NOWATCH == "undefined") doom_refocus();
  } catch (e) {
    app.clearInterval(DOOM_TIMER);
    app.alert("Doom crashed:\n" + (e.stack || e));
  }
}

// ---------------------------------------------------------------------------
// keyboard
//
// The keyboard is the "keys" text field. Viewers stop editing a field on Enter,
// Esc or a click somewhere else, and calling setFocus() on the field that
// still holds focus does nothing. So focus hops to a 1pt "sink" field and
// back, which makes the viewer rebuild the editor.
//
// The field's stored value is a lone newline, which the one-line editor
// drops. So the editor text never equals the value, Enter always fires a
// commit event, and that is how Enter gets caught and used as "select".
// Typed letters do land in the field (in invisible 0.1pt text); every hop
// throws them away and puts the newline back.
// ---------------------------------------------------------------------------
var DOOM_KEYS = null, DOOM_SINK = null;
var DOOM_KEY_AT = 0, DOOM_HOP_AT = 0, DOOM_HOPPING = false, DOOM_BLURRED = false, DOOM_HOP_DUE = false;

function doom_key(ev) {
  if (!DOOM) return;
  if (typeof DOOM_DEBUG != "undefined")
    doom_print("key [" + (ev.change || "").split("").map(function (c) { return c.charCodeAt(0); }).join(",") +
               "] commit=" + ev.willCommit + (DOOM_HOPPING ? " hop" : "") + " t=" + DOOM_HOST.now());
  DOOM_KEY_AT = Date.now();
  if (ev.willCommit) {
    if (DOOM_HOPPING) return;               // our own focus hop
    // Enter or a click elsewhere. A click also fires the blur action right
    // after this one; wait a moment to see which it was.
    DOOM_BLURRED = false;
    app.setTimeOut("doom_committed()", 1);
    return;
  }
  var s = ev.change || "";
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c === 10 || c === 13) continue;     // multi-line paste noise
    DOOM.pdf_key(c);
  }
  if (s.length) DOOM_LASTKEY = s === " " ? "space" : s;
  if (String(ev.value || "").length > 40 && !DOOM_HOP_DUE) {   // keep the invisible text short
    DOOM_HOP_DUE = true;
    app.setTimeOut("doom_refocus()", 1);
  }
  ev.rc = false;                            // some viewers honour this; this Chrome doesn't
}

// /Bl of the key box: a click went somewhere else in the document
function doom_blur() {
  if (!DOOM || DOOM_HOPPING) return;
  DOOM_BLURRED = true;
  app.setTimeOut("doom_refocus()", 1);
}

// Enter = space (select / fire), as a discrete press and release, so two
// Enters that queue up while the page is busy still count as two presses
function doom_committed() {
  if (!DOOM_BLURRED) {
    DOOM.pdf_button(32, 1);
    app.setTimeOut("DOOM.pdf_button(32, 0)", 150);
    DOOM_LASTKEY = "enter";
  }
  doom_refocus();
}

function doom_refocus() {
  DOOM_HOPPING = true;
  try {
    DOOM_SINK.setFocus();                   // ends editing (and commits the junk)
    if (DOOM_KEYS.valueAsString !== "\n") DOOM_KEYS.value = "\n";   // put the newline back
    DOOM_KEYS.setFocus();                   // fresh editor, which drops it again
  } catch (e) {}
  if (typeof DOOM_DEBUG != "undefined") doom_print("hop v=" + JSON.stringify(DOOM_KEYS.valueAsString) + " t=" + DOOM_HOST.now());
  DOOM_HOPPING = false;
  DOOM_HOP_DUE = false;
  DOOM_HOP_AT = Date.now();
}

// on-screen buttons: real press and release, then hand focus back to the box
function doom_button(code, down) {
  if (typeof DOOM_DEBUG != "undefined") doom_print("button " + code + " " + down + " t=" + DOOM_HOST.now());
  if (!DOOM) return;
  DOOM.pdf_button(code, down);
  if (!down) app.setTimeOut("doom_refocus()", 1);
}
