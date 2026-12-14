#!/usr/bin/env bash
set -euo pipefail
root=$(realpath -e "$1")
multi=$2
[[ "$root" != / && "$multi" =~ ^[a-z0-9_-]+$ ]]
lib="$root/usr/lib/$multi"
for candidate in "$root/lib/$multi/libdbus-1.so.3" "$lib/libdbus-1.so.3"; do
  [[ -f "$candidate" ]] || continue
  target=$(realpath -e "$candidate")
  [[ "$target" == "$root/"* ]] || exit 1
  ln -sfr "$target" "$lib/libdbus-1.so"
  readelf -d "$lib/libdbus-1.so" | grep -F 'Library soname: [libdbus-1.so.3]'
  exit 0
done
echo "Target libdbus-1.so.3 not found for $multi" >&2
exit 1
