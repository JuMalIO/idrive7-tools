/*
 * netcap: records the Ethernet frames of one network interface of the head unit into pcap files (open them in
 * Wireshark): a ring of files in RAM, so the eMMC is not written; when the last file is full, the oldest is overwritten.
 * Frames come as the interface sees them, VLAN tags put back (the kernel takes them off).
 *
 *   netcap [options]           records until stopped (SIGTERM / SIGINT), for a shell
 *   netcap -L [options]        the tool's service (mgu-net-capture.socket starts it): an app commands it over a socket,
 *                              one command a line, the answer one line, "ok ..." or "error ...":
 *                                log      record straight onto the USB stick: mgu-captures/<time>-XXXXXX/log-NNNN.pcap, a new
 *                                         file at each file size; the stick is made writable and each second's frames
 *                                         are flushed and fsynced (a power cut loses a second at most)
 *                                stop     stop recording, the stick put back read-only
 *                                status   "logging" or "not recording", frames, bytes, seconds, why a log ended
 *                              a log also ends at SIGTERM (the unit's shutdown), when the stick is gone or has less than
 *                              MIN_FREE_MB free. The service ends itself after a minute without work (the socket
 *                              starts it again; a log keeps it busy).
 *   options: -i interface  -d folder  -n files  -m megabytes per file  -s snapshot bytes
 *            -S socket path (a socket of its own instead of systemd's, for tests)
 *            -P mounts file (instead of /proc/mounts: tests; no remount then)  -M media folder (/media)
 *
 * It only receives frames: no frame is sent, nothing of the network changes. The stick is written the way the App
 * manager's log export does it: the car mounts sticks read-only, so the stick is made writable for the log and put back
 * read-only after it, synced first.
 */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/if_ether.h>
#include <linux/if_packet.h>
#include <net/if.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define DEFAULT_INTERFACE "socnet0"
#define DEFAULT_FOLDER "/tmp/mgu-net-capture"
#define DEFAULT_FILES 8
#define DEFAULT_FILE_MB 8
#define DEFAULT_SNAPLEN 2048
#define DEFAULT_MEDIA "/media"
#define DEFAULT_MOUNTS "/proc/mounts"
#define STICK_FOLDER "mgu-captures"
#define RECOVERY_FILE "/run/mgu-net-capture.remount"
#define FLUSH_EVERY_MS 1000
#define LOG_EVERY_S 60
#define IDLE_EXIT_S 60
#define COMMAND_TIMEOUT_MS 1000
#define MIN_FREE_MB 100
#define MAX_COMMAND_BYTES 256
#define VLAN_TAG_BYTES 4
#define ETHERNET_HEADER_BYTES 12 /* the two addresses; the type follows */
#define SYSTEMD_FIRST_FD 3

#define PCAP_MAGIC 0xa1b2c3d4u
#define PCAP_LINKTYPE_ETHERNET 1

struct pcap_file_header {
    uint32_t magic;
    uint16_t version_major, version_minor;
    int32_t thiszone;
    uint32_t sigfigs, snaplen, linktype;
};
struct pcap_record_header {
    uint32_t sec, usec, caplen, len;
};

struct options {
    const char *interface;
    const char *folder;
    int files;
    long max_bytes;
    uint32_t snaplen;
    const char *socket_path;
    const char *mounts_file;
    const char *media;
};

struct capture {
    struct options o;
    int sock;       /* the packet socket, -1 when not recording */
    int lock;       /* the folder's lock while recording */
    int current;    /* the ring's file being written */
    long written;
    FILE *out;
    unsigned long frames, bytes_seen;
    time_t started;
    int to_stick;            /* logging onto the stick, not into the RAM ring */
    char stick_mount[512];   /* the stick's mount point while logging */
    dev_t stick_dev;         /* the mount's filesystem id */
    char stick_source[512];  /* the device /proc/mounts names for it */
    char stick_folder[1200]; /* mgu-captures/<time>-XXXXXX/ on it */
    int remounted;           /* the stick was read-only and is put back at the end */
    char note[200];          /* why a log ended, for status */
};

static volatile sig_atomic_t stop_requested;

static void on_signal(int sig) {
    (void)sig;
    stop_requested = 1;
}

static int recording(const struct capture *c) {
    return c->sock >= 0;
}

/* ---------- the ring of files ---------- */

static void file_name(const struct capture *c, int index, char *name, size_t size) {
    if (c->to_stick) snprintf(name, size, "%s/log-%04d.pcap", c->stick_folder, index);
    else snprintf(name, size, "%s/capture-%02d.pcap", c->o.folder, index);
}

/* the file written so far, flushed (and on the stick fsynced: a power cut loses only the last second); -1 if it failed */
static int flush_file(struct capture *c) {
    if (!c->out) return 0;
    if (fflush(c->out) != 0) return -1;
    if (c->to_stick && fsync(fileno(c->out)) < 0) return -1;
    return 0;
}

static int open_file(struct capture *c) {
    char name[1300];
    file_name(c, c->current, name, sizeof name);
    if (c->out) {
        flush_file(c);
        fclose(c->out);
    }
    c->out = fopen(name, "wb"); /* truncates what the ring held there */
    if (!c->out) {
        fprintf(stderr, "netcap: cannot write %s: %s\n", name, strerror(errno));
        return -1;
    }
    struct pcap_file_header h = {PCAP_MAGIC, 2, 4, 0, 0, c->o.snaplen, PCAP_LINKTYPE_ETHERNET};
    fwrite(&h, sizeof h, 1, c->out);
    c->written = (long)sizeof h;
    return 0;
}

static void remove_old_files(const struct capture *c) {
    for (int i = 0; i < c->o.files; i++) {
        char name[1300];
        file_name(c, i, name, sizeof name);
        unlink(name);
    }
}

static int write_frame(struct capture *c, const struct timespec *at, const uint8_t *frame, uint32_t len, int tagged,
                       uint16_t tci) {
    uint8_t whole[65536 + VLAN_TAG_BYTES];
    uint32_t n = len;
    if (tagged && len >= ETHERNET_HEADER_BYTES) {
        /* the kernel took the VLAN tag off: put it back after the addresses (type 0x8100, then the tag) */
        memcpy(whole, frame, ETHERNET_HEADER_BYTES);
        whole[12] = 0x81;
        whole[13] = 0x00;
        whole[14] = (uint8_t)(tci >> 8);
        whole[15] = (uint8_t)(tci & 0xff);
        memcpy(whole + 16, frame + ETHERNET_HEADER_BYTES, len - ETHERNET_HEADER_BYTES);
        n = len + VLAN_TAG_BYTES;
    } else {
        memcpy(whole, frame, len);
    }
    uint32_t cap = n < c->o.snaplen ? n : c->o.snaplen;
    struct pcap_record_header h = {(uint32_t)at->tv_sec, (uint32_t)(at->tv_nsec / 1000), cap, n};

    if (c->written + (long)sizeof h + (long)cap > c->o.max_bytes) {
        c->current = c->to_stick ? c->current + 1 : (c->current + 1) % c->o.files;
        if (open_file(c) < 0) return -1;
    }
    fwrite(&h, sizeof h, 1, c->out);
    fwrite(whole, cap, 1, c->out);
    c->written += (long)sizeof h + (long)cap;
    c->frames++;
    c->bytes_seen += n;
    return 0;
}

/* ---------- recording ---------- */

static int stick_open_log(struct capture *c, char *why, size_t why_size);
static void stick_close_log(struct capture *c);

/* starts recording, into the RAM ring or (to_stick) straight onto the USB stick; 0, or -1 with the reason in why */
static int capture_start(struct capture *c, int to_stick, char *why, size_t why_size) {
    if (recording(c)) return 0;

    unsigned ifindex = if_nametoindex(c->o.interface);
    if (!ifindex) {
        snprintf(why, why_size, "no interface %s", c->o.interface);
        return -1;
    }
    mkdir(c->o.folder, 0755);

    /* one writer to the folder: two (a shell's and the service's) tore the files once */
    char lock_name[512];
    snprintf(lock_name, sizeof lock_name, "%s/.lock", c->o.folder);
    int lock = open(lock_name, O_CREAT | O_RDWR, 0644);
    if (lock < 0 || flock(lock, LOCK_EX | LOCK_NB) < 0) {
        snprintf(why, why_size, "another netcap is recording into %s", c->o.folder);
        if (lock >= 0) close(lock);
        return -1;
    }

    int sock = socket(AF_PACKET, SOCK_RAW, htons(ETH_P_ALL));
    if (sock < 0) {
        snprintf(why, why_size, "raw socket: %s (needs root)", strerror(errno));
        close(lock);
        return -1;
    }
    struct sockaddr_ll bind_to = {0};
    bind_to.sll_family = AF_PACKET;
    bind_to.sll_protocol = htons(ETH_P_ALL);
    bind_to.sll_ifindex = (int)ifindex;
    if (bind(sock, (struct sockaddr *)&bind_to, sizeof bind_to) < 0) {
        snprintf(why, why_size, "bind %s: %s", c->o.interface, strerror(errno));
        close(sock);
        close(lock);
        return -1;
    }
    int on = 1; /* the VLAN tag the kernel took off comes as ancillary data */
    setsockopt(sock, SOL_PACKET, PACKET_AUXDATA, &on, sizeof on);

    c->to_stick = to_stick;
    c->note[0] = 0;
    if (to_stick) {
        if (stick_open_log(c, why, why_size) < 0) {
            c->to_stick = 0;
            close(sock);
            close(lock);
            return -1;
        }
    } else {
        remove_old_files(c);
    }
    c->current = 0;
    c->frames = 0;
    c->bytes_seen = 0;
    c->started = time(NULL);
    if (open_file(c) < 0) {
        snprintf(why, why_size, "cannot write %s", to_stick ? c->stick_folder : c->o.folder);
        if (to_stick) stick_close_log(c);
        c->to_stick = 0;
        close(sock);
        close(lock);
        return -1;
    }
    c->sock = sock;
    c->lock = lock;
    return 0;
}

static void capture_stop(struct capture *c) {
    if (!recording(c)) return;
    if (c->out) {
        flush_file(c);
        fclose(c->out);
        c->out = NULL;
    }
    if (c->to_stick) {
        stick_close_log(c);
        c->to_stick = 0;
    }
    close(c->sock);
    close(c->lock);
    c->sock = -1;
    c->lock = -1;
}

/* one frame from the packet socket into the ring */
static void capture_read_one(struct capture *c) {
    static uint8_t buffer[65536];
    struct iovec iov = {buffer, sizeof buffer};
    char control[CMSG_SPACE(sizeof(struct tpacket_auxdata))];
    struct msghdr msg = {0};
    msg.msg_iov = &iov;
    msg.msg_iovlen = 1;
    msg.msg_control = control;
    msg.msg_controllen = sizeof control;
    ssize_t got = recvmsg(c->sock, &msg, MSG_DONTWAIT);
    if (got <= 0) return;

    int tagged = 0;
    uint16_t tci = 0;
    for (struct cmsghdr *m = CMSG_FIRSTHDR(&msg); m; m = CMSG_NXTHDR(&msg, m)) {
        if (m->cmsg_level == SOL_PACKET && m->cmsg_type == PACKET_AUXDATA) {
            struct tpacket_auxdata *aux = (struct tpacket_auxdata *)CMSG_DATA(m);
            if (aux->tp_status & TP_STATUS_VLAN_VALID) {
                tagged = 1;
                tci = aux->tp_vlan_tci;
            }
        }
    }
    struct timespec at;
    clock_gettime(CLOCK_REALTIME, &at);
    if (write_frame(c, &at, buffer, (uint32_t)got, tagged, tci) < 0) {
        snprintf(c->note, sizeof c->note, "a file could not be written");
        capture_stop(c);
    }
}

/* ---------- the USB stick ---------- */

/* a mount point as /proc/mounts writes it: spaces are \040 */
static void unescape(char *s) {
    char *out = s;
    while (*s) {
        if (s[0] == '\\' && s[1] == '0' && s[2] == '4' && s[3] == '0') {
            *out++ = ' ';
            s += 4;
        } else {
            *out++ = *s++;
        }
    }
    *out = 0;
}

/* the first mount point under the media folder: 0 found (read_only, source device), -1 none */
static int find_stick(const struct options *o, char *mount, size_t size, int *read_only, char *source, size_t source_size) {
    FILE *f = fopen(o->mounts_file, "r");
    if (!f) return -1;
    char line[1024], prefix[256];
    snprintf(prefix, sizeof prefix, "%s/", o->media);
    int found = -1;
    while (found < 0 && fgets(line, sizeof line, f)) {
        char device[512], point[512], type[64], opts[256];
        if (sscanf(line, "%511s %511s %63s %255s", device, point, type, opts) != 4) continue;
        unescape(point);
        if (strncmp(point, prefix, strlen(prefix)) != 0) continue;
        snprintf(mount, size, "%s", point);
        snprintf(source, source_size, "%s", device);
        char padded[260];
        snprintf(padded, sizeof padded, ",%s,", opts);
        *read_only = strstr(padded, ",ro,") != NULL;
        found = 0;
    }
    fclose(f);
    return found;
}

/* the stick at the recorded mount point is still the same filesystem and source device */
static int stick_still_there(const struct capture *c) {
    struct stat st;
    if (stat(c->stick_mount, &st) < 0 || st.st_dev != c->stick_dev) return 0;
    FILE *f = fopen(c->o.mounts_file, "r");
    if (!f) return 0;
    char line[1024], device[512], point[512], type[64], opts[256];
    int same = 0;
    while (fgets(line, sizeof line, f)) {
        if (sscanf(line, "%511s %511s %63s %255s", device, point, type, opts) != 4) continue;
        unescape(point);
        if (strcmp(point, c->stick_mount) == 0) {
            same = strcmp(device, c->stick_source) == 0;
            break;
        }
    }
    fclose(f);
    return same;
}

static int run_mount(const char *options, const char *mount) {
    pid_t pid = fork();
    if (pid < 0) return -1;
    if (pid == 0) {
        execlp("mount", "mount", "-o", options, mount, (char *)NULL);
        _exit(127);
    }
    int status = 0;
    pid_t waited;
    do {
        waited = waitpid(pid, &status, 0);
    } while (waited < 0 && errno == EINTR);
    if (waited != pid) return -1;
    return WIFEXITED(status) && WEXITSTATUS(status) == 0 ? 0 : -1;
}

/* a marker while the stick is writable: a killed service's ExecStopPost can put it back read-only */
static void write_recovery_file(const struct capture *c) {
    FILE *f = fopen(RECOVERY_FILE, "w");
    if (!f) {
        fprintf(stderr, "netcap: cannot write %s: %s\n", RECOVERY_FILE, strerror(errno));
        return;
    }
    fprintf(f, "%llu %s\n", (unsigned long long)c->stick_dev, c->stick_mount);
    if (fclose(f) != 0) fprintf(stderr, "netcap: cannot write %s: %s\n", RECOVERY_FILE, strerror(errno));
}

/* undo a writable mount left by a killed capture, only when the same filesystem is still there */
static int recover_stick(void) {
    FILE *f = fopen(RECOVERY_FILE, "r");
    if (!f) return 0;
    unsigned long long dev = 0;
    char mount[512] = "";
    int ok = fscanf(f, "%llu %511[^\n]", &dev, mount) == 2;
    fclose(f);
    if (!ok || !mount[0]) {
        remove(RECOVERY_FILE);
        return 0;
    }
    struct stat st;
    if (stat(mount, &st) < 0 || (unsigned long long)st.st_dev != dev) {
        fprintf(stderr, "netcap: %s is no longer the same mount; not remounting it read-only\n", mount);
        remove(RECOVERY_FILE);
        return 0;
    }
    if (run_mount("remount,ro", mount) < 0) {
        fprintf(stderr, "netcap: could not put %s back read-only\n", mount);
        return 1;
    }
    remove(RECOVERY_FILE);
    return 0;
}

/* a log onto the stick: the stick writable, mgu-captures/<time>-XXXXXX/ made, its name in c->stick_folder; 0, or -1 with the reason */
static int stick_open_log(struct capture *c, char *why, size_t why_size) {
    int read_only = 0;
    if (find_stick(&c->o, c->stick_mount, sizeof c->stick_mount, &read_only, c->stick_source, sizeof c->stick_source) < 0) {
        snprintf(why, why_size, "no USB stick found under %s", c->o.media);
        return -1;
    }
    struct stat st;
    if (stat(c->stick_mount, &st) < 0) {
        snprintf(why, why_size, "the stick %s cannot be inspected: %s", c->stick_mount, strerror(errno));
        return -1;
    }
    c->stick_dev = st.st_dev;
    c->remounted = 0;
    if (read_only) {
        if (!stick_still_there(c)) {
            snprintf(why, why_size, "the stick %s changed before it could be made writable", c->stick_mount);
            return -1;
        }
        if (run_mount("remount,rw", c->stick_mount) < 0) {
            snprintf(why, why_size, "the stick %s is mounted read-only and could not be made writable", c->stick_mount);
            return -1;
        }
        c->remounted = 1;
        if (!stick_still_there(c)) {
            run_mount("remount,ro", c->stick_mount);
            c->remounted = 0;
            snprintf(why, why_size, "the stick %s changed while it was being made writable", c->stick_mount);
            return -1;
        }
        write_recovery_file(c);
    }

    char stamp[64], root[1100];
    time_t now = time(NULL);
    struct tm utc;
    gmtime_r(&now, &utc);
    strftime(stamp, sizeof stamp, "%Y%m%d-%H%M%S", &utc);
    snprintf(root, sizeof root, "%s/%s", c->stick_mount, STICK_FOLDER);
    if (mkdir(root, 0755) < 0 && errno != EEXIST) {
        snprintf(why, why_size, "cannot make %s: %s", root, strerror(errno));
        stick_close_log(c);
        return -1;
    }
    char pattern[1200];
    snprintf(pattern, sizeof pattern, "%s/%s-XXXXXX", root, stamp);
    char *made = mkdtemp(pattern);
    if (!made) {
        snprintf(why, why_size, "cannot make a log folder in %s: %s", root, strerror(errno));
        stick_close_log(c);
        return -1;
    }
    snprintf(c->stick_folder, sizeof c->stick_folder, "%s", made);
    chmod(c->stick_folder, 0755);
    return 0;
}

/* the log is over: everything on the stick, the stick read-only again if it was before */
static void stick_close_log(struct capture *c) {
    sync();
    if (c->remounted) {
        if (!stick_still_there(c)) {
            fprintf(stderr, "netcap: %s is no longer the same mount; not remounting it read-only\n", c->stick_mount);
            remove(RECOVERY_FILE);
        } else if (run_mount("remount,ro", c->stick_mount) < 0) {
            fprintf(stderr, "netcap: %s not put back read-only\n", c->stick_mount);
        } else {
            remove(RECOVERY_FILE);
        }
    }
    c->remounted = 0;
}

/* whether the stick still has room; a note says why not */
static int stick_has_room(struct capture *c) {
    struct statvfs fs;
    if (statvfs(c->stick_mount, &fs) < 0) {
        snprintf(c->note, sizeof c->note, "the stick is gone");
        return 0;
    }
    if ((unsigned long long)fs.f_bavail * fs.f_frsize < (unsigned long long)MIN_FREE_MB * 1024 * 1024) {
        snprintf(c->note, sizeof c->note, "the stick is full (less than %d MB free)", MIN_FREE_MB);
        return 0;
    }
    return 1;
}

/* ---------- the control socket ---------- */

static int listen_on(const char *path) {
    int s = socket(AF_UNIX, SOCK_STREAM, 0);
    if (s < 0) return -1;
    struct sockaddr_un addr = {0};
    addr.sun_family = AF_UNIX;
    if (strlen(path) >= sizeof addr.sun_path) {
        close(s);
        return -1;
    }
    snprintf(addr.sun_path, sizeof addr.sun_path, "%s", path);
    unlink(path);
    if (bind(s, (struct sockaddr *)&addr, sizeof addr) < 0 || listen(s, 4) < 0) {
        close(s);
        return -1;
    }
    chmod(path, 0666);
    return s;
}

/* systemd's socket (the unit's), or -1 */
static int systemd_socket(void) {
    const char *pid = getenv("LISTEN_PID");
    const char *fds = getenv("LISTEN_FDS");
    if (!pid || !fds || atoi(pid) != (int)getpid() || atoi(fds) < 1) return -1;
    return SYSTEMD_FIRST_FD;
}

static long monotonic_ms(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return now.tv_sec * 1000L + now.tv_nsec / 1000000L;
}

static int read_line(int fd, char *line, size_t size) {
    size_t n = 0;
    long deadline = monotonic_ms() + COMMAND_TIMEOUT_MS;
    for (;;) {
        long remaining = deadline - monotonic_ms();
        if (remaining <= 0) return -1;
        struct pollfd p = {fd, POLLIN, 0};
        int ready = poll(&p, 1, (int)remaining);
        if (ready <= 0) return -1;
        char ch;
        ssize_t got = read(fd, &ch, 1);
        if (got != 1) return -1;
        if (ch == '\n') break;
        if (n + 1 >= size) return -1;
        line[n++] = ch;
    }
    line[n] = 0;
    return 0;
}

static void answer_client(struct capture *c, int client) {
    char line[MAX_COMMAND_BYTES], why[2048];
    if (read_line(client, line, sizeof line) < 0) return;

    if (strcmp(line, "log") == 0) {
        if (recording(c)) dprintf(client, "error already recording\n");
        else if (capture_start(c, 1, why, sizeof why) < 0) dprintf(client, "error %s\n", why);
        else dprintf(client, "ok logging to %s\n", c->stick_folder + strlen(c->stick_mount) + 1);
    } else if (strcmp(line, "stop") == 0) {
        unsigned long frames = c->frames;
        int files = c->current + 1;
        capture_stop(c);
        dprintf(client, "ok stopped, %lu frames, %d files on the stick\n", frames, files);
    } else if (strcmp(line, "status") == 0) {
        dprintf(client, "ok %s, %lu frames, %lu bytes, %d s%s%s\n", recording(c) ? "logging" : "not recording",
                c->frames, c->bytes_seen,
                recording(c) ? (int)(time(NULL) - c->started) : 0, c->note[0] ? ", ended: " : "", c->note);
    } else {
        dprintf(client, "error unknown command\n");
    }
}

/* what a recording needs once a second: the frames flushed (on the stick: fsynced), the stick's room */
static void once_a_second(struct capture *c) {
    if (flush_file(c) < 0) {
        snprintf(c->note, sizeof c->note, "the stick stopped taking writes");
        printf("netcap: %s\n", c->note);
        capture_stop(c);
    } else if (c->to_stick && !stick_has_room(c)) {
        printf("netcap: log ended: %s\n", c->note);
        capture_stop(c);
    }
}

/* ---------- main ---------- */

static void usage(void) {
    fprintf(stderr, "usage: netcap [-L] [-i interface] [-d folder] [-n files] [-m MB per file] [-s snapshot bytes]\n");
}

int main(int argc, char **argv) {
    struct capture c = {
        .o = {DEFAULT_INTERFACE, DEFAULT_FOLDER, DEFAULT_FILES, DEFAULT_FILE_MB * 1024L * 1024L,
              DEFAULT_SNAPLEN, NULL, DEFAULT_MOUNTS, DEFAULT_MEDIA},
        .sock = -1,
        .lock = -1,
        .stick_source = "",
        .note = "",
    };
    int control = 0, recover = 0, opt;
    while ((opt = getopt(argc, argv, "Li:d:n:m:s:S:P:M:R")) != -1) {
        switch (opt) {
        case 'L': control = 1; break;
        case 'i': c.o.interface = optarg; break;
        case 'd': c.o.folder = optarg; break;
        case 'n': c.o.files = atoi(optarg); break;
        case 'm': c.o.max_bytes = atol(optarg) * 1024L * 1024L; break;
        case 's': c.o.snaplen = (uint32_t)atol(optarg); break;
        case 'S': c.o.socket_path = optarg; control = 1; break;
        case 'P': c.o.mounts_file = optarg; break;
        case 'M': c.o.media = optarg; break;
        case 'R': recover = 1; break;
        default: usage(); return 2;
        }
    }
    if (recover) return recover_stick();
    if (c.o.files < 1 || c.o.max_bytes < 65536 || c.o.snaplen < 64 || c.o.snaplen > 65535) {
        fprintf(stderr, "netcap: bad numbers (files >= 1, file >= 1 MB, snapshot 64..65535)\n");
        return 2;
    }

    struct sigaction sa = {0};
    sa.sa_handler = on_signal;
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
    signal(SIGPIPE, SIG_IGN);

    char why[2048];
    if (!control) { /* a shell's recording */
        if (capture_start(&c, 0, why, sizeof why) < 0) {
            fprintf(stderr, "netcap: %s\n", why);
            return 1;
        }
        printf("netcap: %s, %d files of %ld MB in %s, snapshot %u\n", c.o.interface, c.o.files,
               c.o.max_bytes / (1024 * 1024), c.o.folder, c.o.snaplen);
        fflush(stdout);
    }

    int listener = -1;
    if (control) {
        listener = c.o.socket_path ? listen_on(c.o.socket_path) : systemd_socket();
        if (listener < 0) {
            fprintf(stderr, "netcap: no control socket (start it through mgu-net-capture.socket)\n");
            return 1;
        }
        printf("netcap: waiting for commands (%s, %d files of %ld MB in %s)\n", c.o.interface, c.o.files,
               c.o.max_bytes / (1024 * 1024), c.o.folder);
        fflush(stdout);
    }

    time_t last_log = time(NULL), last_work = time(NULL), last_flush = 0;
    while (!stop_requested) {
        struct pollfd p[2] = {{listener, POLLIN, 0}, {c.sock, POLLIN, 0}};
        int ready = poll(p, 2, FLUSH_EVERY_MS);
        if (ready < 0 && errno != EINTR) break;

        if (ready > 0 && listener >= 0 && (p[0].revents & POLLIN)) {
            int client = accept(listener, NULL, NULL);
            if (client >= 0) {
                answer_client(&c, client);
                close(client);
            }
            last_work = time(NULL);
        }
        if (ready > 0 && recording(&c) && (p[1].revents & POLLIN)) capture_read_one(&c);

        if (recording(&c)) {
            last_work = time(NULL);
            if (time(NULL) != last_flush) {
                last_flush = time(NULL);
                once_a_second(&c);
            }
            if (time(NULL) - last_log >= LOG_EVERY_S) {
                printf("netcap: %lu frames, %lu bytes so far\n", c.frames, c.bytes_seen);
                fflush(stdout);
                last_log = time(NULL);
            }
        } else if (!control) {
            break; /* a shell's recording that failed on the way */
        } else if (time(NULL) - last_work >= IDLE_EXIT_S) {
            break; /* nothing to do: the socket starts the service again */
        }
    }
    printf("netcap: ending after %lu frames, %lu bytes\n", c.frames, c.bytes_seen);
    capture_stop(&c);
    return 0;
}
