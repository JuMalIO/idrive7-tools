#!/bin/sh
# home-button.so for the head unit (x86-64, its glibc 2.27): built on the PC with its gcc.
#
# The PC's glibc is newer, and since 2.34 libdl and libpthread are merged into libc. Linking against the PC's libraries
# would record dlsym and pthread_create as needing libc.so.6 instead of the unit's libdl.so.2 and libpthread.so.0, so
# the unit's loader refuses the library ("symbol dlsym version GLIBC_2.2.5 not defined in file libc.so.6"). The small
# stubs in compat/ give the linker the unit's library names and GLIBC_2.2.5 version; they are never shipped or loaded,
# the unit's own libraries satisfy the symbols at run time. The .symver lines in home-button.c pin the old versions.
#   build.sh <out file>
set -e
here=$(dirname "$0")
out=${1:?usage: build.sh <out file>}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$(dirname "$out")"

gcc -std=gnu99 -O2 -Wall -Wextra -fPIC -shared \
    -Wl,-soname,libdl.so.2 -Wl,--version-script="$here/compat/libdl.map" \
    -o "$work/libdl.so.2" "$here/compat/libdl.c"
ln -s libdl.so.2 "$work/libdl.so"
gcc -std=gnu99 -O2 -Wall -Wextra -fPIC -shared \
    -Wl,-soname,libpthread.so.0 -Wl,--version-script="$here/compat/libpthread.map" \
    -o "$work/libpthread.so.0" "$here/compat/libpthread.c"
ln -s libpthread.so.0 "$work/libpthread.so"

gcc -std=gnu99 -O2 -Wall -Wextra -fPIC -shared -L"$work" -o "$out" "$here/home-button.c" -ldl -lpthread

# The symbols must need the unit's libraries, not the PC's merged libc.
if objdump -T "$out" | grep -q ' dlsym$' && ! readelf -V "$out" | grep -q 'File: libdl.so.2'; then
    echo "build.sh: $out needs dlsym from libc.so.6, not the unit's libdl.so.2" >&2
    exit 1
fi
if objdump -T "$out" | grep -q ' pthread_create$' && ! readelf -V "$out" | grep -q 'File: libpthread.so.0'; then
    echo "build.sh: $out needs pthread_create from libc.so.6, not the unit's libpthread.so.0" >&2
    exit 1
fi

# what it needs of glibc: nothing newer than the unit's (2.27; clock_gettime is GLIBC_2.17)
newest=$(objdump -T "$out" | grep -o 'GLIBC_[0-9.]*' | sort -t. -k2,2n -k3,3n | tail -1)
version=${newest#GLIBC_}
major=${version%%.*}
rest=${version#*.}
minor=${rest%%.*}
if [ -z "$newest" ] || [ "$major" -gt 2 ] || { [ "$major" -eq 2 ] && [ "$minor" -gt 27 ]; }; then
    echo "build.sh: $out needs $newest, newer than the unit's GLIBC_2.27" >&2
    exit 1
fi
echo "build.sh: $out ($(wc -c < "$out") bytes, needs $newest at most)"
