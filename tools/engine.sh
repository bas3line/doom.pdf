#!/bin/bash
# Compile id Software's Doom (doomgeneric core, GPLv2) to a standalone engine.wasm.
# The six DG_* platform functions are deliberately left undefined: they become
# imports that the hand-written WebAssembly driver (src/driver.wat) satisfies.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
EMSDK="${EMSDK:-$ROOT/emsdk}"
PY="$(ls "$EMSDK"/python/*/python.exe 2>/dev/null | head -1)"
if [ -n "$PY" ]; then EMCC=("$PY" "$EMSDK/upstream/emscripten/emcc.py")   # emsdk on Windows
else EMCC=("$EMSDK/upstream/emscripten/emcc"); fi
SRC="$ROOT/engine/doomgeneric"
OBJ="$ROOT/build/obj"; mkdir -p "$OBJ"
[ -f "$SRC/doomgeneric.c" ] || { echo "engine/ is empty: git submodule update --init"; exit 1; }

FILES="dummy am_map doomdef doomstat dstrings d_event d_items d_iwad d_loop d_main d_mode d_net f_finale f_wipe g_game hu_lib hu_stuff info i_cdmus i_endoom i_joystick i_scale i_sound i_system i_timer memio m_argv m_bbox m_cheat m_config m_controls m_fixed m_menu m_misc m_random p_ceilng p_doors p_enemy p_floor p_inter p_lights p_map p_maputl p_mobj p_plats p_pspr p_saveg p_setup p_sight p_spec p_switch p_telept p_tick p_user r_bsp r_data r_draw r_main r_plane r_segs r_sky r_things sha1 sounds statdump st_lib st_stuff s_sound tables v_video wi_stuff w_checksum w_file w_main w_wad z_zone w_file_stdc i_input i_video doomgeneric"
CFLAGS="-O2 -DDOOMGENERIC_RESX=320 -DDOOMGENERIC_RESY=200 -DNORMALUNIX -DLINUX -D_DEFAULT_SOURCE -Wno-error=implicit-function-declaration -Wno-error=int-conversion -Wno-everything"

OBJS=()
for f in $FILES; do
  if [ ! -f "$OBJ/$f.o" ] || [ "$SRC/$f.c" -nt "$OBJ/$f.o" ]; then
    "${EMCC[@]}" $CFLAGS -c "$SRC/$f.c" -o "$OBJ/$f.o" &
  fi
  OBJS+=("$OBJ/$f.o")
  while [ "$(jobs -rp | wc -l)" -ge 8 ]; do wait -n; done   # at most 8 at once
done
wait

DATA_EXPORTS="DG_ScreenBuffer key_up key_down key_left key_right key_strafeleft key_straferight key_fire key_use key_speed key_map_toggle key_menu_up key_menu_down key_menu_left key_menu_right key_menu_forward"
LDEXP=""; for s in $DATA_EXPORTS; do LDEXP="$LDEXP,--export=$s"; done

"${EMCC[@]}" -c "$ROOT/src/openat.s" -o "$OBJ/openat.o"
OBJS+=("$OBJ/openat.o")

"${EMCC[@]}" -O2 "${OBJS[@]}" -o "$ROOT/build/engine.wasm" \
  -sSTANDALONE_WASM --no-entry \
  -sINITIAL_MEMORY=64MB -sALLOW_MEMORY_GROWTH=0 -sSTACK_SIZE=1MB \
  -sERROR_ON_UNDEFINED_SYMBOLS=0 -sWARN_ON_UNDEFINED_SYMBOLS=0 \
  -sEXPORTED_FUNCTIONS=_doomgeneric_Create,_doomgeneric_Tick,_malloc \
  "-Wl${LDEXP}"
