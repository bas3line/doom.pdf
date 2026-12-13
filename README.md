# doom.pdf

DOOM, running inside a PDF file.

Download [doom.pdf](doom.pdf), open it in Google Chrome, click the box under PLAY and use the keyboard.

![doom.pdf open in Chrome](media/screenshot.jpg)

## How it works

Chrome's PDF viewer runs JavaScript that a document carries. That script can't draw pixels and has no WebAssembly. It can set the text of form fields, run a timer and receive keystrokes, and that turns out to be enough.

- **Engine.** id Software's original C source, by way of [doomgeneric](https://github.com/ozkl/doomgeneric), compiled with Emscripten. The six platform functions it needs are left undefined.
- **Platform layer.** Written by hand in WebAssembly text. [`src/driver.wat`](src/driver.wat) provides those six functions: video, keyboard and clock. [`src/wasi.wat`](src/wasi.wat) is a small file system that serves the WAD from memory, and [`src/openat.s`](src/openat.s) points libc's `open()` at it.
- **No WebAssembly at runtime.** Binaryen merges the three modules, optimises the result and converts it to plain JavaScript with `wasm2js`.
- **Picture.** Each 320×200 frame becomes 160×100 characters. Brightness picks a glyph from ` .:;+xX%#@` and hue picks one of six colours. The page holds 600 text fields, one per row per colour, stacked in Courier so their columns line up. Only rows that changed get rewritten.
- **Keyboard.** A text field whose keystroke events feed the driver. A PDF never reports a key being released, so the driver holds each key until the keyboard's auto-repeat stops.

[`src/host.js`](src/host.js) connects the fields and the timer to the driver. [`tools/build_pdf.js`](tools/build_pdf.js) writes the PDF directly, with no PDF library.

Expect about 15 frames per second.

## Controls

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| W S | Move | Space | Fire |
| A D | Turn | Enter | Select |
| Q E | Strafe | X | Menu |
| Shift | Run | Y N | Yes, no |
| F | Use, open | 1–7 | Weapons |
| M | Map | | |

The buttons on the page do the same for Menu, Select, Yes, Fire and Use.

## Build

You need bash, Node 18 or newer, [emsdk](https://emscripten.org/docs/getting_started/downloads.html) (tested with 7.0.5) and the shareware `doom1.wad` v1.9 (SHA-1 `5b2e249b9c5133ec987b3ea77596381dc0d6bc1d`) in `wad/`.

```sh
git clone --recursive https://github.com/bas3line/doom.pdf
cd doom.pdf
mkdir wad && cp /path/to/doom1.wad wad/
EMSDK=/path/to/emsdk tools/build.sh    # writes doom.pdf
```

`node tools/test_node.js` runs the page script in Node against fake form fields. `tools/cdp_test.js` drives the PDF in headless Chrome, and `tools/encode.js` turns its screen capture into a video.

## Limits

- Tested in Chrome only. The current Edge opens PDFs in an Adobe-based viewer that doesn't run document scripts. Firefox, Acrobat and Preview are untested.
- No sound and no mouse.
- Esc closes the keyboard field without telling the script. The game takes the keyboard back within a second.

## License

GPL-2.0, the same as the engine. DOOM is © 1993 id Software. The shareware WAD inside `doom.pdf` is distributed under id's shareware terms.
