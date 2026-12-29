#!/bin/sh
# netcap for the head unit (x86-64): linked statically on the PC with its gcc, so the unit's own libc does not matter.
#   build.sh <out file>
set -e
here=$(dirname "$0")
out=${1:?usage: build.sh <out file>}
mkdir -p "$(dirname "$out")"
gcc -std=gnu99 -O2 -Wall -Wextra -static -o "$out" "$here/netcap.c"
echo "build.sh: $out ($(wc -c < "$out") bytes, static)"
