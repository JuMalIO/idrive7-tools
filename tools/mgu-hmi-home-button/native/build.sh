#!/bin/sh
# home-button.so for the head unit (x86-64, its glibc): built on the PC with its gcc. The .symver line in home-button.c binds
# dlsym to its GLIBC_2.2.5 version, so the library loads on the unit's older glibc.
#   build.sh <out file>
set -e
here=$(dirname "$0")
out=${1:?usage: build.sh <out file>}
mkdir -p "$(dirname "$out")"
gcc -std=gnu99 -O2 -Wall -Wextra -fPIC -shared -o "$out" "$here/home-button.c" -ldl -lpthread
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
