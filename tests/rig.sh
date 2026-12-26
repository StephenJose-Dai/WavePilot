#!/usr/bin/env bash
# Runs the handheld gateway against virtual ALSA devices. Needs libasound2-dev.
set -euo pipefail
cd "$(dirname "$0")/../src-tauri"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
python3 -I - "$tmp/in.raw" <<'PY'
import math,struct,sys
open(sys.argv[1],'wb').write(b''.join(struct.pack('<h',int(9000*math.sin(i/12))) for i in range(48000*60)))
PY
cat > "$tmp/asound.conf" <<CONF
<confdir:alsa.conf>
pcm.wpradio {
  type plug
  slave.pcm { type file slave.pcm { type null } file "$tmp/out.raw" infile "$tmp/in.raw" format raw }
  hint { show on description "wpradio" }
}
CONF
ALSA_CONFIG_PATH="$tmp/asound.conf" cargo test --lib audio_devices_carry -- --ignored --nocapture
