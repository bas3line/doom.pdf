#!/bin/bash
# Full build: id's C engine + hand-written WebAssembly -> one JS blob -> doom.pdf
#   EMSDK=/path/to/emsdk tools/build.sh
# Needs emsdk (default ./emsdk), node, and the shareware wad/doom1.wad.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export EMSDK="${EMSDK:-$ROOT/emsdk}"
BIN="$EMSDK/upstream/bin"
B="$ROOT/build"; mkdir -p "$B"
[ -f "$ROOT/wad/doom1.wad" ] || { echo "missing wad/doom1.wad (shareware v1.9)"; exit 1; }

echo "== 1. engine (id Software's C, via emcc)"
"$ROOT/tools/engine.sh"

echo "== 2. assemble the hand-written WebAssembly"
"$BIN/wasm-as" --enable-bulk-memory --enable-nontrapping-float-to-int "$ROOT/src/driver.wat" -o "$B/driver.wasm"
"$BIN/wasm-as" --enable-bulk-memory "$ROOT/src/wasi.wat" -o "$B/wasi.wasm"

echo "== 3. merge engine + driver + wasi into one module"
"$BIN/wasm-merge" --all-features \
  "$B/engine.wasm" engine \
  "$B/driver.wasm" env \
  "$B/wasi.wasm"   wasi_snapshot_preview1 \
  -o "$B/doom.wasm"

echo "== 4. optimize, then lower to plain JavaScript (PDF viewers have no WebAssembly)"
"$BIN/wasm-opt" --all-features -O3 "$B/doom.wasm" -o "$B/doom.opt.wasm"
"$BIN/wasm2js" --all-features -O3 "$B/doom.opt.wasm" -o "$B/doom.wasm.js"

echo "== 5. write the PDF"
node "$ROOT/tools/build_pdf.js"
