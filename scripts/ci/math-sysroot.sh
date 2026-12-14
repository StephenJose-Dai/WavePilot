#!/usr/bin/env bash
set -euo pipefail
root=$(realpath -e "$1")
multi=$2
[[ "$root" != / && "$multi" == i386-linux-gnu ]]
lib="$root/usr/lib/$multi"
# dpkg-deb extracts absolute symlinks verbatim. ld then skips the broken
# libm.so and pulls glibc's private IFUNC resolvers from libm.a.
for candidate in "$root/lib/$multi/libm.so.6" "$lib/libm.so.6"; do
  [[ -f "$candidate" ]] || continue
  target=$(realpath -e "$candidate")
  [[ "$target" == "$root/"* ]] || exit 1
  readelf -d "$target" | grep -F 'Library soname: [libm.so.6]'
  ln -sfr "$target" "$lib/libm.so"
  exit 0
done
echo 'Missing i386 libm.so.6 in target root' >&2
exit 1
