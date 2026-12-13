## openat.s — hand-written WebAssembly (LLVM assembly syntax)
##
## Emscripten's standalone libc ships a *weak* __syscall_openat that can only
## open /dev/stdin, /dev/stdout and /dev/stderr. Doom needs to open doom1.wad,
## so this strong definition replaces it and forwards every open() to
## pdf_open in wasi.wat — a filesystem that contains exactly one file.

	.functype	pdf_open (i32, i32, i32, i32) -> (i32)
	.import_module	pdf_open, wasi_snapshot_preview1
	.import_name	pdf_open, pdf_open

	.text
	.globl	__syscall_openat
	.type	__syscall_openat,@function
__syscall_openat:
	.functype	__syscall_openat (i32, i32, i32, i32) -> (i32)
	local.get	0                    # dirfd
	local.get	1                    # const char *path
	local.get	2                    # flags
	local.get	3                    # varargs (mode)
	call	pdf_open
	end_function
