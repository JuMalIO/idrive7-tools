#!/bin/sh
# mgu-inputgate's boot guard (the kit's, idrive7-apps mgu-app-install.sh, moved to /var/opt/mgu-inputgate):
#   boot    (mgu-inputgate-guard.service, before the HMI) composes the HMI's LD_PRELOAD line from the unit's own
#           settings and every installed tool's component.json hmiPreload, and puts it in /run, unless the HMI failed to
#           come up healthy with the gate twice in a row
#   check   (mgu-inputgate-check.service, after the HMI) 2 minutes later: the HMI is up with the gate, the count
#           goes back to 0; then it waits for ever (the head unit reboots when a service stops)
#   stop    (mgu-inputgate-check.service stopped: a normal shutdown, before the HMI) the HMI the check saw with the
#           gate still runs with it: the count goes back to 0 as well, so short power-ons (the car unlocked, a quick
#           stop) are not taken for failed starts (the kit's guard, mgu-idrive7-apps-orig)
# The gate itself: mgu-inputgate.so, which the renderer opens and closes for an app that asks for the controller.
# No App-manager hook is needed: the guard recomposes the line from the installed files at every start.
D=/var/opt/mgu-inputgate
SO=$D/current/mgu-inputgate.so
RUN=/run/mgu-inputgate.env
PID=/run/mgu-inputgate.pid
N=$D/inputgate.strikes
V=$D/inputgate.strikes.version
MAX=2

n=$(cat "$N" 2> /dev/null)
case "$n" in '' | *[!0-9]*) n=0 ;; esac

# a version installed since the count was kept starts it again
version=$(readlink "$D/current" 2> /dev/null)
if [ "$(cat "$V" 2> /dev/null)" != "$version" ]; then
    n=0
    echo 0 > "$N" 2> /dev/null || true
    printf '%s\n' "$version" > "$V" 2> /dev/null || true
fi

# the HMI's LD_PRELOAD libraries that are not this gate or the tools' own hmiPreload entries: the unit's Environment=
# lines and the files its other drop-ins read (EnvironmentFile=), so a preload shim from the emulator or the kit stays
other_preloads() {
    printf '%s\n' "$UNIT_TEXT" | awk '
        /^# \// { ours = index($0, "mgu-inputgate") > 0 || index($0, "mgu-hmi-home-button") > 0; next }
        ours { next }
        /^[ \t]*Environment=/ && index($0, "LD_PRELOAD=") {
            value = substr($0, index($0, "LD_PRELOAD=") + 11)
            quote = index(value, "\""); if (quote) value = substr(value, 1, quote - 1)
            print "lib " value
        }
        /^[ \t]*EnvironmentFile=/ {
            file = substr($0, index($0, "=") + 1)
            sub(/^-/, "", file)
            print "file " file
        }' |
    while read -r kind value; do
        if [ "$kind" = file ]; then
            [ -f "$value" ] && sed -n 's/^[ \t]*LD_PRELOAD=//p' "$value" | tr -d '"'
        else
            printf '%s\n' "$value"
        fi
    done
}

# every installed tool that names a library in its component.json hmiPreload
component_preloads() {
    for component in /var/opt/*/current/component.json; do
        [ -f "$component" ] || continue
        id=${component#/var/opt/}
        id=${id%/current/component.json}
        library=$(sed -n 's/.*"hmiPreload"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$component" | head -1)
        [ -n "$library" ] && printf '/var/opt/%s/current/%s\n' "$id" "$library"
    done
}

case "${1:-}" in
    boot)
        rm -f "$RUN"
        [ -f "$SO" ] || exit 0
        if ! UNIT_TEXT=$(systemctl cat hmi.service --no-pager 2> /dev/null); then
            echo "controller gate: hmi.service could not be read; the HMI starts without the gate"
            exit 0
        fi
        if [ "$n" -ge $MAX ]; then
            echo "controller gate left out: the HMI did not come up healthy with it $n times in a row (install again to retry)"
            exit 0
        fi
        preload=$(
            {
                other_preloads
                printf '%s\n' "$SO"
                component_preloads
            } | tr ':' '\n' | tr ' ' '\n' | tr '\t' '\n' |
            grep -v '^$' | awk '!seen[$0]++' | tr '\n' ' ' | sed 's/ $//'
        )
        tmp=$RUN.new
        if ! printf 'LD_PRELOAD=%s\n' "$preload" > "$tmp" || ! mv "$tmp" "$RUN"; then
            echo "controller gate: the preload file could not be written; the HMI starts without it"
            exit 0
        fi
        echo $((n + 1)) > "$N"
        sync
        echo "controller gate loads: $preload"
        ;;
    check)
        # the first HMI seen with the gate, for the stop (one that crashed and came back is another process)
        rm -f "$PID"
        t=0
        while [ $t -lt 120 ]; do
            p=$(pidof HmiMain3D 2> /dev/null | cut -d' ' -f1)
            if [ -n "$p" ] && grep -q mgu-inputgate "/proc/$p/maps" 2> /dev/null; then
                echo "$p" > "$PID"
                break
            fi
            sleep 5
            t=$((t + 5))
        done
        [ $t -lt 120 ] && sleep $((120 - t))
        p=$(pidof HmiMain3D 2> /dev/null | cut -d' ' -f1)
        if [ -n "$p" ] && grep -q mgu-inputgate "/proc/$p/maps" 2> /dev/null && systemctl is-active -q hmi.service; then
            up=$(cut -d. -f1 /proc/uptime)
            st=$(cut -d')' -f2 "/proc/$p/stat" | awk '{print $20}')
            if [ $((up - st / 100)) -ge 60 ]; then
                echo "$p" > "$PID"
                echo 0 > "$N"
                sync
                echo "controller gate: HMI healthy with it"
            fi
        fi
        while :; do sleep 86400; done
        ;;
    stop)
        p=$(cat "$PID" 2> /dev/null)
        if [ -n "$p" ] && grep -q mgu-inputgate "/proc/$p/maps" 2> /dev/null && systemctl is-active -q hmi.service; then
            echo 0 > "$N"
            sync
            echo "controller gate: the HMI ran with it until the shutdown"
        fi
        ;;
esac
exit 0
