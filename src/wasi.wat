;; wasi.wat — hand-written WebAssembly
;;
;; The operating system Doom thinks it is running on. A PDF has no files and
;; no terminal, so this module fakes the five WASI calls the engine makes:
;;
;;   * a read-only filesystem holding exactly one file, doom1.wad, which the
;;     JS shim unpacks from the PDF into linear memory at boot
;;   * stdout/stderr, forwarded to a log field on the page
;;
;; Merged into the engine under the module name "wasi_snapshot_preview1".

(module
  (import "engine" "memory" (memory 1024 1024))
  (import "host" "log"  (func $log  (param i32 i32)))
  (import "host" "exit" (func $exit (param i32)))

  (global $wad_ptr (mut i32) (i32.const 0))
  (global $wad_len (mut i32) (i32.const 0))
  (global $pos     (mut i32) (i32.const 0))

  ;; fd 3 is the WAD. 0/1/2 are the usual suspects.
  (global $WAD_FD i32 (i32.const 3))

  ;; ------------------------------------------------------------------
  ;; mounting: the driver hands us the buffer the WAD was decoded into
  ;; ------------------------------------------------------------------
  (func (export "fs_mount") (param $ptr i32) (param $len i32)
    (global.set $wad_ptr (local.get $ptr))
    (global.set $wad_len (local.get $len))
    (global.set $pos (i32.const 0)))

  ;; ------------------------------------------------------------------
  ;; open(dirfd, path, flags, mode) — called from openat.s
  ;; "doom1.wad" is compared as one i64 ("doom1.wa") plus one i16 ("d\0").
  ;; ------------------------------------------------------------------
  (func (export "pdf_open")
        (param $dirfd i32) (param $path i32) (param $flags i32) (param $mode i32)
        (result i32)
    (if (i32.and
          (i64.eq (i64.load align=1 (local.get $path))
                  (i64.const 0x61772e316d6f6f64))          ;; "doom1.wa"
          (i32.eq (i32.load16_u offset=8 align=1 (local.get $path))
                  (i32.const 0x0064)))                     ;; "d\0"
      (then
        (global.set $pos (i32.const 0))
        (return (global.get $WAD_FD))))
    (i32.const -44))                                       ;; -ENOENT

  ;; ------------------------------------------------------------------
  ;; fd_read(fd, iovs, iovs_len, *nread) — scatter-copy out of the WAD
  ;; ------------------------------------------------------------------
  (func (export "fd_read")
        (param $fd i32) (param $iovs i32) (param $n i32) (param $out i32)
        (result i32)
    (local $total i32) (local $len i32) (local $avail i32)
    (if (i32.ne (local.get $fd) (global.get $WAD_FD))
      (then
        (i32.store (local.get $out) (i32.const 0))         ;; stdin: always EOF
        (return (i32.const 0))))
    (block $done
      (loop $each
        (br_if $done (i32.eqz (local.get $n)))
        (local.set $len   (i32.load offset=4 (local.get $iovs)))
        (local.set $avail (i32.sub (global.get $wad_len) (global.get $pos)))
        (if (i32.lt_u (local.get $avail) (local.get $len))
          (then (local.set $len (local.get $avail))))
        (memory.copy
          (i32.load (local.get $iovs))
          (i32.add (global.get $wad_ptr) (global.get $pos))
          (local.get $len))
        (global.set $pos   (i32.add (global.get $pos) (local.get $len)))
        (local.set $total  (i32.add (local.get $total) (local.get $len)))
        (br_if $done (i32.eqz (local.get $avail)))
        (local.set $iovs (i32.add (local.get $iovs) (i32.const 8)))
        (local.set $n    (i32.sub (local.get $n) (i32.const 1)))
        (br $each)))
    (i32.store (local.get $out) (local.get $total))
    (i32.const 0))

  ;; ------------------------------------------------------------------
  ;; fd_seek(fd, offset, whence, *newoffset)   whence: 0 SET, 1 CUR, 2 END
  ;; ------------------------------------------------------------------
  (func (export "fd_seek")
        (param $fd i32) (param $off i64) (param $whence i32) (param $out i32)
        (result i32)
    (local $p i64)
    (if (i32.ne (local.get $fd) (global.get $WAD_FD))
      (then (return (i32.const 70))))                      ;; ESPIPE
    (local.set $p
      (i64.add
        (i64.extend_i32_u
          (select
            (i32.const 0)
            (select (global.get $pos) (global.get $wad_len)
                    (i32.eq (local.get $whence) (i32.const 1)))
            (i32.eqz (local.get $whence))))
        (local.get $off)))
    (if (i64.lt_s (local.get $p) (i64.const 0))
      (then (return (i32.const 28))))                      ;; EINVAL
    (if (i64.gt_s (local.get $p) (i64.extend_i32_u (global.get $wad_len)))
      (then (local.set $p (i64.extend_i32_u (global.get $wad_len)))))
    (global.set $pos (i32.wrap_i64 (local.get $p)))
    (i64.store (local.get $out) (local.get $p))
    (i32.const 0))

  ;; ------------------------------------------------------------------
  ;; fd_write(fd, iovs, iovs_len, *nwritten) — printf goes to the page
  ;; ------------------------------------------------------------------
  (func (export "fd_write")
        (param $fd i32) (param $iovs i32) (param $n i32) (param $out i32)
        (result i32)
    (local $total i32) (local $len i32)
    (block $done
      (loop $each
        (br_if $done (i32.eqz (local.get $n)))
        (local.set $len (i32.load offset=4 (local.get $iovs)))
        (if (local.get $len)
          (then (call $log (i32.load (local.get $iovs)) (local.get $len))))
        (local.set $total (i32.add (local.get $total) (local.get $len)))
        (local.set $iovs  (i32.add (local.get $iovs) (i32.const 8)))
        (local.set $n     (i32.sub (local.get $n) (i32.const 1)))
        (br $each)))
    (i32.store (local.get $out) (local.get $total))
    (i32.const 0))

  (func (export "fd_close") (param $fd i32) (result i32)
    (i32.const 0))

  (func (export "proc_exit") (param $code i32)
    (call $exit (local.get $code))
    (unreachable))
)
