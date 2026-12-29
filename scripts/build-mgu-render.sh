#!/bin/bash
# The renderer (mgu-store's native/mgu-render) built from its source here, as its release builds it: in Ubuntu
# 18.04 (glibc 2.27, gcc 7.5: the head unit's), with the Makefile's own target build and target check. mgu-store
# builds it in Docker (docker/target); this PC has none, so the same packages run in a sandbox (bubblewrap), no root
# needed: Ubuntu's archive, signatures checked with the system's Ubuntu keyring, unpacked once into
# ~/.cache/idrive7-apps/ubuntu-18.04 (~410 MB).
# Built so (2026-11-14): the published 0.6.21's source gave the same code as the release (same .text, same strings;
# make 4.1 orders the sources by directory, so the layout differs: bytes too).
#
#   scripts/build-mgu-render.sh [mgu-store folder]      (default ~/Apps/mgu-store)
#   -> <mgu-store>/native/mgu-render/build/target/mgu-render  (for trying unreleased changes; point tool.json's replace at it to package it)
set -euo pipefail
STORE=${1:-$HOME/Apps/mgu-store}
SRC=$STORE/native/mgu-render
CACHE=$HOME/.cache/idrive7-apps/ubuntu-18.04
ROOT=$CACHE/root
APT=$CACHE/apt
# the packages of mgu-store's docker/target and the kit's docker image, and what a shell needs to run make
PACKAGES="gcc g++ make libc6-dev binutils libwayland-dev libegl1-mesa-dev libgles2-mesa-dev pkg-config file
          bash coreutils dash sed grep findutils mawk diffutils libc-bin"

[ -d "$SRC" ] || { echo "no $SRC" >&2; exit 1; }
command -v bwrap > /dev/null || { echo "needs bubblewrap (bwrap)" >&2; exit 1; }

if [ ! -x "$ROOT/usr/bin/gcc" ]; then
    echo "== Ubuntu 18.04 build environment into $CACHE (once)"
    mkdir -p "$APT"/etc/apt/apt.conf.d "$APT"/etc/apt/preferences.d "$APT"/var/lib/apt/lists/partial \
        "$APT"/var/cache/apt/archives/partial "$APT"/var/lib/dpkg "$ROOT"
    touch "$APT/var/lib/dpkg/status"
    cat > "$APT/etc/apt/sources.list" << 'EOF'
deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] http://archive.ubuntu.com/ubuntu bionic main universe
deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] http://archive.ubuntu.com/ubuntu bionic-updates main universe
EOF
    opts=(-o "Dir=$APT" -o "Dir::State::status=$APT/var/lib/dpkg/status" -o "Dir::Etc::sourcelist=$APT/etc/apt/sources.list"
        -o Dir::Etc::sourceparts=- -o "Dir::Etc::parts=$APT/etc/apt/apt.conf.d"
        -o "Dir::Etc::preferencesparts=$APT/etc/apt/preferences.d" -o APT::Architecture=amd64
        -o APT::Architectures::=amd64 -o Debug::NoLocking=1 -o "APT::Sandbox::User=$(id -un)")
    apt-get "${opts[@]}" update
    # shellcheck disable=SC2086 # one package per word
    apt-get "${opts[@]}" install --download-only -y --no-install-recommends $PACKAGES
    for deb in "$APT"/var/cache/apt/archives/*.deb; do dpkg -x "$deb" "$ROOT"; done
    # what the packages' install scripts would have made (dpkg -x runs none): cc, c++, awk; the loader's cache
    mkdir -p "$ROOT/etc/alternatives" "$ROOT/tmp" "$ROOT/src" "$ROOT/proc" "$ROOT/dev"
    ln -sfn /usr/bin/gcc "$ROOT/etc/alternatives/cc"
    ln -sfn /etc/alternatives/cc "$ROOT/usr/bin/cc"
    ln -sfn /usr/bin/g++ "$ROOT/etc/alternatives/c++"
    ln -sfn /etc/alternatives/c++ "$ROOT/usr/bin/c++"
    ln -sfn /usr/bin/mawk "$ROOT/usr/bin/awk"
    bwrap --bind "$ROOT" / --dev /dev --proc /proc --tmpfs /tmp --unshare-all --die-with-parent /sbin/ldconfig
fi

in_1804() {
    bwrap --bind "$ROOT" / --dev /dev --proc /proc --tmpfs /tmp --unshare-all --die-with-parent \
        --bind "$SRC" /src --chdir /src /bin/sh -c "$1"
}

echo "== mgu-render from $SRC ($(git -C "$STORE" rev-parse --abbrev-ref HEAD 2> /dev/null || echo '?'))"
in_1804 'gcc --version | head -1'
# the Makefile's target build and check (as its "target" and "check-target" run them in Docker)
in_1804 'rm -rf build/target && make -s in-build OUT=target LDFLAGS=-Wl,--dynamic-linker=/lib/ld-linux-x86-64.so.2'
in_1804 'sh tools/check_target.sh build/target/mgu-render'
sha256sum "$SRC/build/target/mgu-render"
