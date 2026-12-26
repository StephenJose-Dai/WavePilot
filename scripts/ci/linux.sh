#!/usr/bin/env bash
set -euo pipefail
: "${WP_VERSION:?Set WP_VERSION}"
cpu=$1
case "$cpu" in
  x64)   deb=amd64; rpm=x86_64; trip=x86_64-linux-gnu; target=x86_64-unknown-linux-gnu; machine=62;;
  x86)   deb=i386; rpm=i686; trip=i686-linux-gnu; target=i686-unknown-linux-gnu; machine=3;;
  arm64) deb=arm64; rpm=aarch64; trip=aarch64-linux-gnu; target=aarch64-unknown-linux-gnu; machine=183;;
  armv7) deb=armhf; rpm=armv7hl; trip=arm-linux-gnueabihf; target=armv7-unknown-linux-gnueabihf; machine=40;;
  *) exit 2;;
esac
export DEBIAN_FRONTEND=noninteractive
# Resolve target packages independently. The host Python and gobject-introspection
# cannot be co-installed with their foreign-architecture counterparts.
native=$(dpkg --print-architecture)
libs=(libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libdbus-1-dev libxdo-dev libasound2-dev)
host=(ca-certificates curl build-essential pkg-config rpm perl python3 file)
apt-get -o Acquire::Retries=4 update -qq
if [[ "$native" == "$deb" ]]; then
  apt-get -o Acquire::Retries=4 install --no-install-recommends -y "${host[@]}" "${libs[@]}"
else
  apt-get -o Acquire::Retries=4 install --no-install-recommends -y "${host[@]}" "gcc-$trip" "g++-$trip"
  root=/opt/target-root
  mkdir -p "$root" /tmp/target-debs/partial /tmp/target-lists/partial
  touch /tmp/target-status
  aptargs=(-o "APT::Architecture=$deb" -o "APT::Architectures::=$deb" -o Acquire::Retries=4
    -o Dir::State::lists=/tmp/target-lists -o Dir::State::status=/tmp/target-status
    -o Dir::Cache::archives=/tmp/target-debs)
  apt-get "${aptargs[@]}" update -qq
  apt-get "${aptargs[@]}" install --download-only --no-install-recommends -y "${libs[@]}" libc6-dev
  for file in /tmp/target-debs/*.deb; do dpkg-deb -x "$file" "$root"; done
  rm -rf /tmp/target-debs
fi
curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --target "$target"
source "$HOME/.cargo/env"
multi=$("$trip-gcc" -print-multiarch)
key=${target//-/_}
export "CARGO_TARGET_${key^^}_LINKER=$trip-gcc" "CC_$key=$trip-gcc" "CXX_$key=$trip-g++" "AR_$key=$trip-ar"
root=${root:-}
export "PKG_CONFIG_LIBDIR_$key=$root/usr/lib/$multi/pkgconfig:$root/usr/share/pkgconfig" PKG_CONFIG_ALLOW_CROSS=1
if [[ -n "$root" ]]; then
  # Debian's libdbus-1-dev points to /lib/<multiarch>/... on the host.
  # Give the linker a target-local shared object instead of falling back to .a.
  bash scripts/ci/dbus-sysroot.sh "$root" "$multi"
  printf 'extern int dbus_threads_init_default(void); int main(void){return !dbus_threads_init_default();}\n' |
    "$trip-gcc" --sysroot="$root" -L"$root/usr/lib/$multi" -Wl,-rpath-link,"$root/lib/$multi:$root/usr/lib/$multi" -x c - -ldbus-1 -o /tmp/dbus-probe
  readelf -d /tmp/dbus-probe | grep -F 'Shared library: [libdbus-1.so.3]'
  if [[ "$deb" == i386 ]]; then
    bash scripts/ci/math-sysroot.sh "$root" "$multi"
    printf 'extern float expf(float); extern float powf(float,float); volatile float x=1; int main(void){return expf(x)==powf(x,x);}\n' |
      "$trip-gcc" --sysroot="$root" -fno-builtin -L"$root/usr/lib/$multi" -x c - -lm -o /tmp/math-probe
    readelf -d /tmp/math-probe | grep -F 'Shared library: [libm.so.6]'
  fi
  # Check that absolute paths in glibc linker scripts resolve inside the sysroot.
  printf 'int main(void){return 0;}\n' | "$trip-gcc" --sysroot="$root" -L"$root/usr/lib/$multi" -x c - -o /tmp/target-probe
  file /tmp/target-probe
  export "PKG_CONFIG_SYSROOT_DIR_$key=$root"
  export "CARGO_TARGET_${key^^}_RUSTFLAGS=-C link-arg=--sysroot=$root -L native=$root/usr/lib/$multi -L native=$root/lib/$multi -C link-arg=-Wl,-rpath-link,$root/usr/lib/$multi:$root/lib/$multi"
fi
PKG_CONFIG_LIBDIR="$root/usr/lib/$multi/pkgconfig:$root/usr/share/pkgconfig" pkg-config --modversion webkit2gtk-4.1 gtk+-3.0
export CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=symbols CARGO_INCREMENTAL=0
cargo build --manifest-path src-tauri/Cargo.toml --locked --release -j 2 --target "$target" --features tauri/custom-protocol --bin wavepilot
bin=src-tauri/target/$target/release/wavepilot
python3 - "$bin" "$machine" <<'PY'
import sys
with open(sys.argv[1],'rb') as f: header=f.read(20)
assert header[:4]==b'\x7fELF' and int.from_bytes(header[18:20],'little')==int(sys.argv[2])
PY
version=$(python3 -c 'import json;print(json.load(open("src-tauri/tauri.conf.json"))["version"])')
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
stage=$tmp/pkg
mkdir -p out "$stage/DEBIAN" "$stage/usr/share/applications"
base="out/WavePilot-Linux-$cpu-$WP_VERSION"
install -Dm755 "$bin" "$stage/usr/bin/wavepilot"
install -Dm644 LICENSE "$stage/usr/share/doc/wavepilot/copyright"
install -Dm644 NOTICE.md "$stage/usr/share/doc/wavepilot/NOTICE.md"
for size in 48 96 256 512; do
  install -Dm644 "ui/assets/app-icon-$size.png" "$stage/usr/share/icons/hicolor/${size}x${size}/apps/wavepilot.png"
done
cat > "$stage/usr/share/applications/wavepilot.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=频航WavePilot
Name[zh_CN]=频航WavePilot
Exec=/usr/bin/wavepilot
Icon=wavepilot
Categories=Network;HamRadio;
Terminal=false
StartupNotify=true
DESKTOP
cat > "$stage/DEBIAN/control" <<EOF
Package: wavepilot
Version: $version
Architecture: $deb
Maintainer: WavePilot <StephenJose-Dai@users.noreply.github.com>
Depends: libc6 (>= 2.36), libwebkit2gtk-4.1-0, libgtk-3-0, libayatana-appindicator3-1, libdbus-1-3, libxdo3, libsecret-1-0, libasound2t64 | libasound2, default-dbus-session-bus | dbus-session-bus
Recommends: gnome-keyring
Description: WavePilot digital amateur radio client
EOF
dpkg-deb -Zxz --build --root-owner-group "$stage" "$base.deb"
test "$(dpkg-deb -f "$base.deb" Architecture)" = "$deb"
mkdir -p "$stage/usr/share/wavepilot"
touch "$stage/usr/share/wavepilot/rpm-package"
cat > "$tmp/wavepilot.spec" <<EOF
%global debug_package %{nil}
%global __os_install_post %{nil}
Name: wavepilot
Version: $version
Release: 1
Summary: WavePilot digital amateur radio client
License: LicenseRef-WavePilot
Requires: libayatana-appindicator3.so.1()(64bit)
%description
WavePilot digital amateur radio client with encrypted local storage.
%install
mkdir -p %{buildroot}
cp -a $stage/usr %{buildroot}/
%files
/usr/bin/wavepilot
/usr/share/wavepilot
/usr/share/doc/wavepilot
/usr/share/applications/wavepilot.desktop
/usr/share/icons/hicolor/*/apps/wavepilot.png
EOF
if [[ "$deb" == i386 || "$deb" == armhf ]]; then sed -i 's/()(64bit)//' "$tmp/wavepilot.spec"; fi
rpmbuild -bb --target "$rpm" --define "_topdir $tmp/rpmbuild" --define "_binary_payload w6.xzdio" "$tmp/wavepilot.spec"
cp "$tmp"/rpmbuild/RPMS/*/wavepilot-*.rpm "$base.rpm"
test "$(rpm -qp --qf '%{ARCH}' "$base.rpm")" = "$rpm"
rpm -qpR "$base.rpm"
