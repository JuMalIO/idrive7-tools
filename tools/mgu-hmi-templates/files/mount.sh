#!/bin/sh
# mgu-hmi-templates' boot guard: puts the page templates our apps ask for into the HMI's widgets before the HMI starts.
#   boot    (mgu-hmi-templates.service, after mgu-render's own mount, before the HMI) a copy of the HMI's widgets (with
#           whatever is mounted over them already: mgu-render's templates) plus the pages the helper made, mounted over
#           them for this start; nothing on /mnt/dataro is written. Left out when the HMI did not come up healthy with
#           them twice in a row, so a page that crashes the HMI cannot make a restart loop.
#   check   (mgu-hmi-templates-check.service, after the HMI) 2 minutes later: the HMI is up and the pages are mounted,
#           the count goes back to 0; then it waits for ever (the head unit reboots when a service stops)
#   stop    (the check service stopped: a normal shutdown, before the HMI) the HMI the check saw with the pages still
#           runs: the count goes back to 0 as well, so short power-ons are not taken for failed starts
# The pages are made by js/build.js through js/boot.js before this script mounts them; the App manager may also
# prebuild them after an install. The HMI reads them at its start only.
D=/var/opt/mgu-hmi-templates
PAGES=$D/pages
# mountinfo names a mount point by its real path (/mnt/dataro/data can be a link to dataro1)
WIDGETS=$(readlink -f /mnt/dataro/data/hmi/bmw/widget 2> /dev/null)
[ -n "$WIDGETS" ] || WIDGETS=/mnt/dataro/data/hmi/bmw/widget
RUN=/run/mgu-hmi-templates
COPY=$RUN/widget
PID=$RUN/hmi.pid
N=$D/hmi.strikes
MAX=2

# whether our copy is mounted over the HMI's widgets (mountinfo names a bind mount's source by its path on /run's file
# system: /mgu-hmi-templates/widget)
mounted() { grep -q " /mgu-hmi-templates/widget $WIDGETS " /proc/self/mountinfo 2> /dev/null; }

case "${1:-}" in
    boot)
        [ -d "$WIDGETS" ] || exit 0
        # build the pages from the apps on this unit, whatever installed them
        if [ -f "$D/current/js/boot.js" ] && [ -x /usr/bin/node ]; then
            /usr/bin/node "$D/current/js/boot.js" || true
        fi
        n=$(cat "$N" 2> /dev/null)
        case "$n" in '' | *[!0-9]*) n=0 ;; esac
        found=
        for f in "$PAGES"/*.pbw; do
            [ -s "$f" ] && found=1
        done
        [ -n "$found" ] || exit 0
        if [ "$n" -ge $MAX ]; then
            echo "HMI pages of our apps left out: the HMI did not come up healthy with them $n times in a row (install again to retry)"
            exit 0
        fi
        mounted && exit 0
        rm -rf "$COPY" || { echo "HMI pages of our apps: the copy could not be cleared"; exit 0; }
        mkdir -p "$COPY" || { echo "HMI pages of our apps: the copy folder could not be made"; exit 0; }
        cp -a "$WIDGETS"/. "$COPY"/ || { echo "HMI pages of our apps: the HMI's widgets could not be copied"; exit 0; }
        for f in "$PAGES"/*.pbw; do
            [ -s "$f" ] || continue
            name=$(basename "$f")
            if [ -e "$COPY/$name" ]; then
                echo "HMI page $name left out: the HMI's widgets have a file of that name"
                continue
            fi
            cp "$f" "$COPY/$name" || { echo "HMI page $name could not be copied"; exit 0; }
            chmod 0644 "$COPY/$name" || { echo "HMI page $name could not be made readable"; exit 0; }
        done
        chmod 0755 "$COPY" || { echo "HMI pages of our apps: the copy folder could not be made readable"; exit 0; }
        mount --bind "$COPY" "$WIDGETS" || { echo "HMI pages of our apps: the mount failed"; exit 0; }
        echo $((n + 1)) > "$N" || true
        sync
        echo "HMI pages of our apps mounted: $(cd "$PAGES" && echo *.pbw)"
        ;;
    check)
        rm -f "$PID"
        t=0
        while [ $t -lt 120 ]; do
            p=$(pidof HmiMain3D 2> /dev/null | cut -d' ' -f1)
            if [ -n "$p" ] && mounted; then
                echo "$p" > "$PID"
                break
            fi
            sleep 5
            t=$((t + 5))
        done
        [ $t -lt 120 ] && sleep $((120 - t))
        p=$(pidof HmiMain3D 2> /dev/null | cut -d' ' -f1)
        if [ -n "$p" ] && mounted && systemctl is-active -q hmi.service; then
            up=$(cut -d. -f1 /proc/uptime)
            st=$(cut -d')' -f2 "/proc/$p/stat" | awk '{print $20}')
            if [ $((up - st / 100)) -ge 60 ]; then
                echo 0 > "$N"
                sync
                echo "HMI pages of our apps: the HMI is healthy with them"
            fi
        fi
        while :; do sleep 86400; done
        ;;
    stop)
        p=$(cat "$PID" 2> /dev/null)
        if [ -n "$p" ] && [ -d "/proc/$p" ] && mounted && systemctl is-active -q hmi.service; then
            echo 0 > "$N"
            sync
            echo "HMI pages of our apps: the HMI ran with them until the shutdown"
        fi
        ;;
esac
exit 0
