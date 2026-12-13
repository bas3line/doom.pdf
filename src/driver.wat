;; driver.wat — hand-written WebAssembly
;;
;; Doom's platform layer for a PDF. id Software's engine (C, GPLv2) calls six
;; DG_* functions; this module implements all of them:
;;
;;   DG_Init          allocate buffers, build the tone table, bind WASD
;;   DG_DrawFrame     320x200 XRGB  ->  160x100 colored ASCII, 6 color planes
;;   DG_GetKey        drain the input queue (with synthetic key-up timers)
;;   DG_GetTicksMs    the clock
;;   DG_SleepMs       a PDF cannot sleep, so neither can we
;;   DG_SetWindowTitle  there is no window
;;
;; How the picture works: the PDF page holds 6 x 100 read-only text fields,
;; one per (color plane, text row), stacked on top of each other in Courier
;; Bold. Monospace means column N of every plane lands in the same spot, so
;; writing a glyph into exactly one plane per cell gives a color image:
;; the plane picks the hue, the glyph's ink density picks the brightness.
;;
;; Merged into the engine under the module name "env".

(module
  ;; ---- from the engine -------------------------------------------------
  (import "engine" "memory"             (memory 1024 1024))
  (import "engine" "malloc"             (func $malloc (param i32) (result i32)))
  (import "engine" "_initialize"        (func $libc_init))
  (import "engine" "doomgeneric_Create" (func $doom_create (param i32 i32)))
  (import "engine" "doomgeneric_Tick"   (func $doom_tick))
  ;; data symbols arrive as the *address* of the C variable
  (import "engine" "DG_ScreenBuffer"    (global $screen_ptr i32))
  (import "engine" "key_up"             (global $key_up i32))
  (import "engine" "key_down"           (global $key_down i32))
  (import "engine" "key_left"           (global $key_left i32))
  (import "engine" "key_right"          (global $key_right i32))
  (import "engine" "key_strafeleft"     (global $key_strafeleft i32))
  (import "engine" "key_straferight"    (global $key_straferight i32))
  (import "engine" "key_fire"           (global $key_fire i32))
  (import "engine" "key_use"            (global $key_use i32))
  (import "engine" "key_map_toggle"     (global $key_map_toggle i32))
  (import "engine" "key_menu_up"        (global $key_menu_up i32))
  (import "engine" "key_menu_down"      (global $key_menu_down i32))
  (import "engine" "key_menu_left"      (global $key_menu_left i32))
  (import "engine" "key_menu_right"     (global $key_menu_right i32))
  (import "engine" "key_menu_forward"   (global $key_menu_forward i32))

  ;; ---- from wasi.wat ---------------------------------------------------
  (import "wasi_snapshot_preview1" "fs_mount" (func $fs_mount (param i32 i32)))

  ;; ---- from the PDF (host.js) -----------------------------------------
  (import "host" "now"     (func $now (result i32)))
  (import "host" "present" (func $present (param i32 i32 i32)))

  ;; ---- geometry ---------------------------------------------------------
  ;; 160 columns x 100 rows: every text cell is exactly 2 x 2 Doom pixels.
  ;; Courier is 0.6em wide and rows are 0.72em tall, so the grid comes out 4:3
  ;; (the aspect Doom was drawn for on 1993 CRTs).
  (global $COLS   i32 (i32.const 160))
  (global $ROWS   i32 (i32.const 100))
  (global $PLANES i32 (i32.const 6))
  (global $LINES  i32 (i32.const 600))       ;; PLANES * ROWS text fields
  (global $GRID   i32 (i32.const 96000))     ;; LINES * COLS bytes

  ;; ---- KEY codes from doomkeys.h --------------------------------------
  (global $KEY_ESCAPE i32 (i32.const 27))
  (global $KEY_RSHIFT i32 (i32.const 0xb6))

  ;; ---- state (all buffers come from the engine's malloc) ---------------
  (global $cur      (mut i32) (i32.const 0))   ;; u8[GRID]  this frame's glyphs
  (global $prev     (mut i32) (i32.const 0))   ;; u8[GRID]  what the PDF shows
  (global $lens     (mut i32) (i32.const 0))   ;; i32[LINES] trimmed line length
  (global $dirty    (mut i32) (i32.const 0))   ;; (line, len) pairs for host
  (global $ramp     (mut i32) (i32.const 0))   ;; u8[10]   glyphs, dark->bright
  (global $tone     (mut i32) (i32.const 0))   ;; f32[256] value -> glyph level
  (global $flags    (mut i32) (i32.const 0))   ;; u8[256]  per key: 1 down, 2 repeating, 4 button
  (global $deadline (mut i32) (i32.const 0))   ;; i32[256] when to release
  (global $last     (mut i32) (i32.const 0))   ;; i32[256] last keystroke time
  (global $queue    (mut i32) (i32.const 0))   ;; u16[64]  (pressed<<8 | key)
  (global $qhead    (mut i32) (i32.const 0))
  (global $qtail    (mut i32) (i32.const 0))

  ;; ======================================================================
  ;; boot — called by host.js
  ;; ======================================================================

  ;; Bring up libc, reserve room for the WAD, return where to write it.
  (func (export "pdf_boot") (param $len i32) (result i32)
    (local $wad i32)
    (call $libc_init)
    (local.set $wad (call $malloc (local.get $len)))
    (call $fs_mount (local.get $wad) (local.get $len))
    (local.get $wad))

  ;; argv = { "doom", "-iwad", "doom1.wad", NULL }, spelled out in i64s.
  (func (export "pdf_start")
    (local $argv i32)
    (local.set $argv (call $malloc (i32.const 48)))
    (i32.store   offset=16 (local.get $argv) (i32.const 0x6d6f6f64))          ;; "doom"
    (i32.store8  offset=20 (local.get $argv) (i32.const 0))
    (i32.store   offset=24 (local.get $argv) (i32.const 0x6177692d))          ;; "-iwa"
    (i32.store16 offset=28 (local.get $argv) (i32.const 0x0064))              ;; "d\0"
    (i64.store   offset=32 (local.get $argv) (i64.const 0x61772e316d6f6f64))  ;; "doom1.wa"
    (i32.store16 offset=40 (local.get $argv) (i32.const 0x0064))              ;; "d\0"
    (i32.store   offset=0  (local.get $argv) (i32.add (local.get $argv) (i32.const 16)))
    (i32.store   offset=4  (local.get $argv) (i32.add (local.get $argv) (i32.const 24)))
    (i32.store   offset=8  (local.get $argv) (i32.add (local.get $argv) (i32.const 32)))
    (i32.store   offset=12 (local.get $argv) (i32.const 0))
    (call $doom_create (i32.const 3) (local.get $argv)))

  ;; One game loop iteration; host.js calls this from app.setInterval.
  (func (export "pdf_tick")
    (call $doom_tick))

  ;; ======================================================================
  ;; DG_Init
  ;; ======================================================================
  (func (export "DG_Init")
    (local $i i32) (local $v i32) (local $x f32)
    (global.set $cur      (call $malloc (global.get $GRID)))
    (global.set $prev     (call $malloc (global.get $GRID)))
    (global.set $lens     (call $malloc (i32.const 2400)))   ;; LINES * 4
    (global.set $dirty    (call $malloc (i32.const 4800)))   ;; LINES * 8
    (global.set $ramp     (call $malloc (i32.const 16)))
    (global.set $tone     (call $malloc (i32.const 1024)))
    (global.set $flags    (call $malloc (i32.const 256)))
    (global.set $deadline (call $malloc (i32.const 1024)))
    (global.set $last     (call $malloc (i32.const 1024)))
    (global.set $queue    (call $malloc (i32.const 128)))

    ;; 0xff never matches a glyph, so the first frame repaints every line
    (memory.fill (global.get $prev)  (i32.const 0xff) (global.get $GRID))
    (memory.fill (global.get $flags) (i32.const 0)    (i32.const 256))

    ;; glyph ramp by ink coverage:  " .:;+xX%#@"
    ;; (no '-' or '=': flat glyphs stack into horizontal stripes)
    (i64.store             (global.get $ramp) (i64.const 0x2558782b3b3a2e20))
    (i32.store16 offset=8  (global.get $ramp) (i32.const 0x4023))

    ;; tone curve: level = 9.49 * (0.4 sqrt(x) + 0.6 x),  x = (v - 10) / 245
    ;; Doom is a dark game; the square-root term lifts shadows into visible
    ;; glyphs, the linear term keeps contrast in the midtones.
    (loop $build
      (local.set $v (i32.sub (local.get $i) (i32.const 10)))
      (if (i32.lt_s (local.get $v) (i32.const 0)) (then (local.set $v (i32.const 0))))
      (local.set $x (f32.div (f32.convert_i32_s (local.get $v)) (f32.const 245)))
      (f32.store
        (i32.add (global.get $tone) (i32.shl (local.get $i) (i32.const 2)))
        (f32.mul
          (f32.add (f32.mul (f32.sqrt (local.get $x)) (f32.const 0.4))
                   (f32.mul (local.get $x) (f32.const 0.6)))
          (f32.const 9.49)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $build (i32.lt_u (local.get $i) (i32.const 256))))

    ;; Rebind the engine's controls to letters, because a PDF text field only
    ;; ever sees characters (no arrow keys, no Ctrl). Writing straight into
    ;; the engine's globals means cheat codes still see real letters.
    (i32.store (global.get $key_up)          (i32.const 119))   ;; w
    (i32.store (global.get $key_down)        (i32.const 115))   ;; s
    (i32.store (global.get $key_left)        (i32.const 97))    ;; a
    (i32.store (global.get $key_right)       (i32.const 100))   ;; d
    (i32.store (global.get $key_strafeleft)  (i32.const 113))   ;; q
    (i32.store (global.get $key_straferight) (i32.const 101))   ;; e
    (i32.store (global.get $key_fire)        (i32.const 32))    ;; space
    (i32.store (global.get $key_use)         (i32.const 102))   ;; f
    (i32.store (global.get $key_map_toggle)  (i32.const 109))   ;; m
    (i32.store (global.get $key_menu_up)     (i32.const 119))   ;; w
    (i32.store (global.get $key_menu_down)   (i32.const 115))   ;; s
    (i32.store (global.get $key_menu_left)   (i32.const 97))    ;; a
    (i32.store (global.get $key_menu_right)  (i32.const 100))   ;; d
    ;; Enter makes a PDF text field commit and give up focus, so menus
    ;; select with space; host.js also turns Enter into space.
    (i32.store (global.get $key_menu_forward) (i32.const 32)))  ;; space

  ;; ======================================================================
  ;; DG_DrawFrame — the renderer
  ;; ======================================================================

  ;; Which color plane a pixel belongs to:
  ;;   0 white  1 red  2 orange  3 yellow  4 green  5 blue
  (func $plane (param $r i32) (param $g i32) (param $b i32)
               (param $mx i32) (param $c i32) (result i32)
    (local $h i32)
    ;; low saturation (chroma <= 36% of value) is grey. Doom's olive/tan
    ;; walls live around 30%; keeping them grey lets real color pop.
    (if (i32.le_u (i32.mul (local.get $c) (i32.const 100))
                  (i32.mul (local.get $mx) (i32.const 36)))
      (then (return (i32.const 0))))
    ;; integer hue in degrees
    (if (i32.eq (local.get $mx) (local.get $r))
      (then (local.set $h
        (i32.div_s (i32.mul (i32.sub (local.get $g) (local.get $b)) (i32.const 60))
                   (local.get $c))))
      (else (if (i32.eq (local.get $mx) (local.get $g))
        (then (local.set $h (i32.add (i32.const 120)
          (i32.div_s (i32.mul (i32.sub (local.get $b) (local.get $r)) (i32.const 60))
                     (local.get $c)))))
        (else (local.set $h (i32.add (i32.const 240)
          (i32.div_s (i32.mul (i32.sub (local.get $r) (local.get $g)) (i32.const 60))
                     (local.get $c))))))))
    (if (i32.lt_s (local.get $h) (i32.const 0))
      (then (local.set $h (i32.add (local.get $h) (i32.const 360)))))
    (if (i32.lt_u (local.get $h) (i32.const 14))  (then (return (i32.const 1))))  ;; blood
    (if (i32.lt_u (local.get $h) (i32.const 46))  (then (return (i32.const 2))))  ;; brown, tan, skin, fire
    (if (i32.lt_u (local.get $h) (i32.const 70))  (then (return (i32.const 3))))  ;; gold, light
    (if (i32.lt_u (local.get $h) (i32.const 165)) (then (return (i32.const 4))))  ;; nukage, armor
    (if (i32.lt_u (local.get $h) (i32.const 300)) (then (return (i32.const 5))))  ;; sky, blue keys
    (i32.const 1))

  ;; 160-byte line compare, 8 bytes at a time
  (func $changed (param $a i32) (param $b i32) (result i32)
    (local $end i32)
    (local.set $end (i32.add (local.get $a) (global.get $COLS)))
    (loop $cmp
      (if (i64.ne (i64.load (local.get $a)) (i64.load (local.get $b)))
        (then (return (i32.const 1))))
      (local.set $a (i32.add (local.get $a) (i32.const 8)))
      (local.set $b (i32.add (local.get $b) (i32.const 8)))
      (br_if $cmp (i32.lt_u (local.get $a) (local.get $end))))
    (i32.const 0))

  (func (export "DG_DrawFrame")
    (local $scr i32) (local $row i32) (local $col i32)
    (local $y0 i32) (local $p i32)
    (local $r i32) (local $g i32) (local $b i32) (local $mx i32) (local $mn i32)
    (local $q i32) (local $t f32) (local $carry f32)
    (local $line i32) (local $at i32) (local $count i32)

    (local.set $scr (i32.load (global.get $screen_ptr)))
    (memory.fill (global.get $cur)  (i32.const 32) (global.get $GRID))   ;; spaces
    (memory.fill (global.get $lens) (i32.const 0)  (i32.const 2400))

    (loop $rows
      ;; text row N samples pixel rows 2N and 2N+1
      (local.set $y0 (i32.shl (local.get $row) (i32.const 1)))
      (local.set $carry (f32.const 0))
      (local.set $col (i32.const 0))

      (loop $cols
        ;; ---- box-filter a 2 x 2 block (bytes are b, g, r, x) ----
        (local.set $p (i32.add (local.get $scr)
          (i32.shl (i32.add (i32.mul (local.get $y0) (i32.const 320))
                            (i32.shl (local.get $col) (i32.const 1)))
                   (i32.const 2))))
        (local.set $b (i32.shr_u
          (i32.add (i32.add (i32.load8_u offset=0 (local.get $p)) (i32.load8_u offset=4 (local.get $p)))
                   (i32.add (i32.load8_u offset=1280 (local.get $p)) (i32.load8_u offset=1284 (local.get $p))))
          (i32.const 2)))
        (local.set $g (i32.shr_u
          (i32.add (i32.add (i32.load8_u offset=1 (local.get $p)) (i32.load8_u offset=5 (local.get $p)))
                   (i32.add (i32.load8_u offset=1281 (local.get $p)) (i32.load8_u offset=1285 (local.get $p))))
          (i32.const 2)))
        (local.set $r (i32.shr_u
          (i32.add (i32.add (i32.load8_u offset=2 (local.get $p)) (i32.load8_u offset=6 (local.get $p)))
                   (i32.add (i32.load8_u offset=1282 (local.get $p)) (i32.load8_u offset=1286 (local.get $p))))
          (i32.const 2)))

        ;; ---- HSV value and chroma ----
        (local.set $mx (local.get $r))
        (if (i32.gt_u (local.get $g) (local.get $mx)) (then (local.set $mx (local.get $g))))
        (if (i32.gt_u (local.get $b) (local.get $mx)) (then (local.set $mx (local.get $b))))
        (local.set $mn (local.get $r))
        (if (i32.lt_u (local.get $g) (local.get $mn)) (then (local.set $mn (local.get $g))))
        (if (i32.lt_u (local.get $b) (local.get $mn)) (then (local.set $mn (local.get $b))))

        ;; ---- brightness -> glyph, error-diffused along the row ----
        (local.set $t (f32.add
          (f32.load (i32.add (global.get $tone) (i32.shl (local.get $mx) (i32.const 2))))
          (local.get $carry)))
        (local.set $q (i32.trunc_sat_f32_s (f32.add (local.get $t) (f32.const 0.5))))
        (if (i32.lt_s (local.get $q) (i32.const 0)) (then (local.set $q (i32.const 0))))
        (if (i32.gt_s (local.get $q) (i32.const 9)) (then (local.set $q (i32.const 9))))
        (local.set $carry (f32.mul
          (f32.sub (local.get $t) (f32.convert_i32_s (local.get $q)))
          (f32.const 0.55)))

        ;; ---- write the glyph into exactly one color plane ----
        (if (local.get $q)
          (then
            (local.set $line (i32.add
              (i32.mul
                (call $plane (local.get $r) (local.get $g) (local.get $b)
                             (local.get $mx) (i32.sub (local.get $mx) (local.get $mn)))
                (global.get $ROWS))
              (local.get $row)))
            (i32.store8
              (i32.add (i32.add (global.get $cur)
                                (i32.mul (local.get $line) (global.get $COLS)))
                       (local.get $col))
              (i32.load8_u (i32.add (global.get $ramp) (local.get $q))))
            (i32.store
              (i32.add (global.get $lens) (i32.shl (local.get $line) (i32.const 2)))
              (i32.add (local.get $col) (i32.const 1)))))

        (local.set $col (i32.add (local.get $col) (i32.const 1)))
        (br_if $cols (i32.lt_u (local.get $col) (global.get $COLS))))

      (local.set $row (i32.add (local.get $row) (i32.const 1)))
      (br_if $rows (i32.lt_u (local.get $row) (global.get $ROWS))))

    ;; ---- diff against what the page already shows; ship only changes ----
    (local.set $line (i32.const 0))
    (loop $diff
      (local.set $at (i32.mul (local.get $line) (global.get $COLS)))
      (if (call $changed (i32.add (global.get $cur)  (local.get $at))
                         (i32.add (global.get $prev) (local.get $at)))
        (then
          (memory.copy (i32.add (global.get $prev) (local.get $at))
                       (i32.add (global.get $cur)  (local.get $at))
                       (global.get $COLS))
          (local.set $p (i32.add (global.get $dirty) (i32.shl (local.get $count) (i32.const 3))))
          (i32.store offset=0 (local.get $p) (local.get $line))
          (i32.store offset=4 (local.get $p)
            (i32.load (i32.add (global.get $lens) (i32.shl (local.get $line) (i32.const 2)))))
          (local.set $count (i32.add (local.get $count) (i32.const 1)))))
      (local.set $line (i32.add (local.get $line) (i32.const 1)))
      (br_if $diff (i32.lt_u (local.get $line) (global.get $LINES))))

    (if (local.get $count)
      (then (call $present (global.get $dirty) (local.get $count) (global.get $cur)))))

  ;; ======================================================================
  ;; input
  ;;
  ;; A PDF text field reports characters, never key releases. So a key goes
  ;; down on its first character and is released when the characters stop:
  ;; 540 ms after the first one (outlasting the OS auto-repeat delay), then
  ;; 110 ms after each auto-repeat. A second press 70-450 ms after the last
  ;; one is a deliberate double-tap (think "iddqd"), so it becomes up + down.
  ;; Anything faster than 70 ms is a machine: an auto-repeat, keep holding.
  ;; ======================================================================

  (func $push (param $pressed i32) (param $key i32)
    (local $next i32)
    (local.set $next (i32.and (i32.add (global.get $qtail) (i32.const 1)) (i32.const 63)))
    (if (i32.eq (local.get $next) (global.get $qhead)) (then (return)))   ;; full: drop
    (i32.store16
      (i32.add (global.get $queue) (i32.shl (global.get $qtail) (i32.const 1)))
      (i32.or (i32.shl (local.get $pressed) (i32.const 8)) (local.get $key)))
    (global.set $qtail (local.get $next)))

  (func $stroke (param $key i32)
    (local $now i32) (local $f i32) (local $fa i32) (local $da i32) (local $la i32) (local $dt i32)
    (local.set $now (call $now))
    (local.set $fa (i32.add (global.get $flags) (local.get $key)))
    (local.set $da (i32.add (global.get $deadline) (i32.shl (local.get $key) (i32.const 2))))
    (local.set $la (i32.add (global.get $last) (i32.shl (local.get $key) (i32.const 2))))
    (local.set $f (i32.load8_u (local.get $fa)))
    (block $done
      ;; up -> down
      (if (i32.eqz (i32.and (local.get $f) (i32.const 1)))
        (then
          (call $push (i32.const 1) (local.get $key))
          (i32.store8 (local.get $fa) (i32.const 1))
          (i32.store (local.get $da) (i32.add (local.get $now) (i32.const 540)))
          (br $done)))
      ;; down, not yet auto-repeating, pressed again quickly, but not
      ;; inhumanly quickly: double-tap
      (local.set $dt (i32.sub (local.get $now) (i32.load (local.get $la))))
      (if (i32.and
            (i32.eqz (i32.and (local.get $f) (i32.const 2)))
            (i32.and (i32.ge_s (local.get $dt) (i32.const 70))
                     (i32.lt_s (local.get $dt) (i32.const 450))))
        (then
          (call $push (i32.const 0) (local.get $key))
          (call $push (i32.const 1) (local.get $key))
          (i32.store (local.get $da) (i32.add (local.get $now) (i32.const 540)))
          (br $done)))
      ;; auto-repeat: keep holding
      (i32.store8 (local.get $fa) (i32.or (local.get $f) (i32.const 2)))
      (i32.store (local.get $da) (i32.add (local.get $now) (i32.const 110))))
    (i32.store (local.get $la) (local.get $now)))

  ;; Characters from the PDF's keystroke event. Enter arrives as 13.
  (func (export "pdf_key") (param $c i32)
    ;; Escape can't be typed into a PDF field: 'x' opens the menu instead
    (if (i32.eq (local.get $c) (i32.const 120))
      (then (local.set $c (global.get $KEY_ESCAPE))))
    ;; capitals mean shift is held, and shift means run
    (if (i32.and (i32.ge_u (local.get $c) (i32.const 65))
                 (i32.le_u (local.get $c) (i32.const 90)))
      (then
        (call $stroke (global.get $KEY_RSHIFT))
        (local.set $c (i32.add (local.get $c) (i32.const 32)))))
    (if (i32.and (i32.gt_u (local.get $c) (i32.const 0))
                 (i32.lt_u (local.get $c) (i32.const 256)))
      (then (call $stroke (local.get $c)))))

  ;; On-screen buttons get real press/release events from the PDF.
  (func (export "pdf_button") (param $key i32) (param $down i32)
    (call $push (local.get $down) (i32.and (local.get $key) (i32.const 255)))
    (i32.store8 (i32.add (global.get $flags) (i32.and (local.get $key) (i32.const 255)))
                (select (i32.const 5) (i32.const 0) (local.get $down))))

  ;; release keys whose characters stopped arriving
  (func $expire
    (local $k i32) (local $now i32)
    (local.set $now (call $now))
    (loop $scan
      (if (i32.eq (i32.and (i32.load8_u (i32.add (global.get $flags) (local.get $k)))
                           (i32.const 5))
                  (i32.const 1))   ;; down, and not held by an on-screen button
        (then
          (if (i32.gt_s
                (i32.sub (local.get $now)
                         (i32.load (i32.add (global.get $deadline)
                                            (i32.shl (local.get $k) (i32.const 2)))))
                (i32.const 0))
            (then
              (call $push (i32.const 0) (local.get $k))
              (i32.store8 (i32.add (global.get $flags) (local.get $k)) (i32.const 0))))))
      (local.set $k (i32.add (local.get $k) (i32.const 1)))
      (br_if $scan (i32.lt_u (local.get $k) (i32.const 256)))))

  (func (export "DG_GetKey") (param $pressed i32) (param $key i32) (result i32)
    (local $e i32)
    (if (i32.eq (global.get $qhead) (global.get $qtail)) (then (call $expire)))
    (if (i32.eq (global.get $qhead) (global.get $qtail)) (then (return (i32.const 0))))
    (local.set $e (i32.load16_u
      (i32.add (global.get $queue) (i32.shl (global.get $qhead) (i32.const 1)))))
    (global.set $qhead (i32.and (i32.add (global.get $qhead) (i32.const 1)) (i32.const 63)))
    (i32.store  (local.get $pressed) (i32.shr_u (local.get $e) (i32.const 8)))
    (i32.store8 (local.get $key)     (i32.and   (local.get $e) (i32.const 255)))
    (i32.const 1))

  ;; ======================================================================
  ;; the rest of the platform
  ;; ======================================================================
  (func (export "DG_GetTicksMs") (result i32) (call $now))
  (func (export "DG_SleepMs") (param $ms i32))           ;; can't block a PDF
  (func (export "DG_SetWindowTitle") (param $title i32))  ;; there is no window

  ;; libc wants these; a PDF has no directories and no shell
  (func (export "__syscall_unlinkat")  (param i32 i32 i32)     (result i32) (i32.const -52))
  (func (export "__syscall_rmdir")     (param i32)             (result i32) (i32.const -52))
  (func (export "__syscall_renameat")  (param i32 i32 i32 i32) (result i32) (i32.const -52))
  (func (export "_emscripten_system")  (param i32)             (result i32) (i32.const -52))
)
