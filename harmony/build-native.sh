#!/usr/bin/env bash
# Use the DevEco NDK. Do not link a glibc, Android or desktop library.
set -euo pipefail
cd "$(dirname "$0")"
ndk=${OHOS_NDK_HOME:-${DEVECO_SDK_HOME:?Set DEVECO_SDK_HOME}/default/openharmony/native}
target=aarch64-unknown-linux-ohos
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/radio/target}"
cargo build --manifest-path radio/Cargo.toml --release --locked --target "$target"
out=entry/libs/arm64-v8a
mkdir -p "$out"
"$ndk/llvm/bin/clang" --target=aarch64-linux-ohos --sysroot="$ndk/sysroot" -O2 -fPIC -shared \
  -fuse-ld=lld -Wl,-z,defs,-z,max-page-size=16384,-soname,libwavepilot.so,--exclude-libs,ALL,--gc-sections \
  radio/bridge.c "$CARGO_TARGET_DIR/$target/release/libwavepilot_radio.a" \
  -lace_napi.z -ldl -lpthread -lm -o "$out/libwavepilot.so"
"$ndk/llvm/bin/llvm-strip" --strip-unneeded "$out/libwavepilot.so"
