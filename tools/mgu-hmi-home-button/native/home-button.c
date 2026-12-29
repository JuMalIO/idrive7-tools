/* home-button.so (the App manager's tool mgu-hmi-home-button): LD_PRELOAD into HmiMain3D (MGU_ID7_2311). Takes the long shadow of
 * the HMI's home button out of the header's render group, so it can no longer darken an app's picture, and takes the home
 * button's short tab and its shadow out while an app asks for it (below).
 *
 * What the HMI does (found in the emulator with mgu-emulator-kit/guest/passhook, 2026-12-19..20): the header (home icon, its
 * short tab, the shadows) is one RAMSES render group. Each time the HMI builds that group it adds the meshes in the order
 * long shadow, shadow, tab, icon. Once the HMI has switched the long shadow on (the first BACK into an app page), the long
 * shadow stays on every page after it, until BMW's main menu opens the Apps list. It is a long dark gradient to the right of
 * the icon, which sits on the top rows of an app's own picture. The HMI has no setting for it: no template feeds it.
 *
 * How: the shadow mesh is the only one in the group whose effect has the uniform "u_ExtendX_minus" (the HMI looks that name
 * up when it makes the shadow). The mesh added just before it, to the same group, in the same build, is the long shadow.
 * This library wraps three RAMSES calls: Effect::findUniformInput (learns which effects have that uniform),
 * RenderGroup::addMeshNode (after the real add: when the added mesh uses such an effect and the mesh before it went into the
 * same group a moment ago, RenderGroup::removeMeshNode takes that one out again) and RenderGroup::removeAllRenderables (the
 * group is empty: forget the previous mesh). Nothing on disk is changed, nothing is logged, no other mesh is touched.
 * It does nothing when a call it needs is missing in this HMI.
 *
 * The home tab (the short grey underline of the home button, the mesh added right after the shadow mesh in the same build)
 * and the shadow mesh itself (the soft shadow of the home button, which darkens the top-left corner of an app's picture):
 * an app that draws over the top-left corner asks for both to go by connecting to the unix socket /run/mgu-home-tab/tab.sock
 * (its folder is made by the tool's hmi.service drop-in) and sending '1' (hide) or '0' (show); the library answers each byte
 * with 'H' (the tab is known and can be hidden) or 'N'.
 * They stay out while any connection last sent '1': a connection that closes (the app stops or dies) counts as '0'.
 * A thread keeps the socket; the render group is changed only from the thread that built it (the HMI's scene thread,
 * tHMI_App, which does all its scene work there), in the HMI's own calls: whenever it adds meshes, flushes a scene or changes
 * a node's visibility or a uniform. The HMI makes none of them while the screen stands still, so a request that comes
 * then shows with the next change on the screen (a page change, a focus move), a moment after the app asked. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <poll.h>
#include <pthread.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

/* the unit's glibc is older than the build host's: use the old symbol versions (the threads moved into libc in 2.34) */
__asm__(".symver dlsym,dlsym@GLIBC_2.2.5");
__asm__(".symver pthread_create,pthread_create@GLIBC_2.2.5");
__asm__(".symver pthread_detach,pthread_detach@GLIBC_2.2.5");

#define SHADOW_UNIFORM "u_ExtendX_minus"
#define MAX_SHADOW_EFFECTS 16
/* a group's meshes are added one after the other in the same moment: an earlier mesh is never "the one before" */
#define SAME_BUILD_MS 20

#define HOME_TAB_SOCKET "/run/mgu-home-tab/tab.sock"
#define HOME_TAB_SOCKET_MODE 0666 /* the folder lets only the apps' group in */
#define MAX_CLIENTS 8
#define HIDE_BYTE '1'
#define SHOW_BYTE '0'
#define ANSWER_CAN_HIDE 'H'
#define ANSWER_CANNOT_HIDE 'N'
#define HMI_PROGRAM "HmiMain3D"
#define LISTEN_RETRY_MS 2000

typedef unsigned status_t;
typedef void *(*getter_fn)(const void *);
typedef status_t (*find_fn)(const void *, const char *, void *);
typedef status_t (*add_mesh_fn)(void *, void *, int);
typedef status_t (*remove_mesh_fn)(void *, void *);
typedef status_t (*plain_fn)(void *);
typedef status_t (*int_fn)(void *, int);
typedef status_t (*float_fn)(void *, const void *, float);
typedef status_t (*vec4_fn)(void *, const void *, float, float, float, float);
typedef status_t (*flush_fn)(void *, int, unsigned long);
typedef status_t (*destroy_fn)(void *, void *);

static find_fn real_find_uniform;
static add_mesh_fn real_add_mesh;
static remove_mesh_fn real_remove_mesh;
static getter_fn real_get_appearance;
static getter_fn real_get_effect;
static plain_fn real_remove_all;
static flush_fn real_flush;
static destroy_fn real_destroy;
static int_fn real_set_visibility;
static float_fn real_set_input_float;
static vec4_fn real_set_input_vec4;

static void resolve_real_functions(void)
{
    real_find_uniform = (find_fn)dlsym(RTLD_NEXT, "_ZNK6ramses6Effect16findUniformInputEPKcRNS_12UniformInputE");
    real_add_mesh = (add_mesh_fn)dlsym(RTLD_NEXT, "_ZN6ramses11RenderGroup11addMeshNodeERKNS_8MeshNodeEi");
    real_remove_mesh = (remove_mesh_fn)dlsym(RTLD_NEXT, "_ZN6ramses11RenderGroup14removeMeshNodeERKNS_8MeshNodeE");
    real_get_appearance = (getter_fn)dlsym(RTLD_NEXT, "_ZNK6ramses8MeshNode13getAppearanceEv");
    real_get_effect = (getter_fn)dlsym(RTLD_NEXT, "_ZNK6ramses10Appearance9getEffectEv");
    real_remove_all = (plain_fn)dlsym(RTLD_NEXT, "_ZN6ramses11RenderGroup20removeAllRenderablesEv");
    real_flush = (flush_fn)dlsym(RTLD_NEXT, "_ZN6ramses5Scene5flushENS_15ESceneFlushModeEm");
    real_destroy = (destroy_fn)dlsym(RTLD_NEXT, "_ZN6ramses5Scene7destroyERNS_11SceneObjectE");
    real_set_visibility = (int_fn)dlsym(RTLD_NEXT, "_ZN6ramses4Node13setVisibilityEb");
    real_set_input_float = (float_fn)dlsym(RTLD_NEXT, "_ZN6ramses10Appearance18setInputValueFloatERKNS_12UniformInputEf");
    real_set_input_vec4 = (vec4_fn)dlsym(RTLD_NEXT, "_ZN6ramses10Appearance21setInputValueVector4fERKNS_12UniformInputEffff");
}

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static void *shadow_effect[MAX_SHADOW_EFFECTS];
static int shadow_effect_count;
static void *previous_group, *previous_mesh;
static long previous_ms;

/* the home button's tab and its shadow: the header's group they are in, where each went in, whether each is in the group now */
typedef struct {
    void *mesh;
    int order;
    int in_group;
} header_part;

static void *shadow_group_seen;
static long shadow_seen_ms;
static void *tab_group;
static header_part shadow_part, tab_part;
static pthread_t tab_thread;
static int tab_hide_wanted;

static long now_ms(void)
{
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return now.tv_sec * 1000L + now.tv_nsec / 1000000L;
}

static int is_shadow_effect(const void *effect)
{
    for (int i = 0; i < shadow_effect_count; i++)
        if (shadow_effect[i] == effect) return 1;
    return 0;
}

/* status 0 (ramses::StatusOK): the effect has that uniform */
status_t _ZNK6ramses6Effect16findUniformInputEPKcRNS_12UniformInputE(const void *effect, const char *name, void *input)
{
    if (!real_find_uniform) return 1;
    status_t status = real_find_uniform(effect, name, input);
    if (status == 0 && name && strcmp(name, SHADOW_UNIFORM) == 0) {
        pthread_mutex_lock(&lock);
        if (!is_shadow_effect(effect) && shadow_effect_count < MAX_SHADOW_EFFECTS) shadow_effect[shadow_effect_count++] = (void *)effect;
        pthread_mutex_unlock(&lock);
    }
    return status;
}

/* what has to happen to a part so it matches the request: -1 take it out of the group, 1 put it back, 0 nothing (lock held) */
static int change_for(const header_part *part)
{
    if (!part->mesh) return 0;
    if (tab_hide_wanted && part->in_group) return -1;
    if (!tab_hide_wanted && !part->in_group) return 1;
    return 0;
}

/* the HMI's call succeeded: remember that the part is now in or out of its group */
static void set_part_in_group(void *mesh, int in_group)
{
    pthread_mutex_lock(&lock);
    if (shadow_part.mesh == mesh) shadow_part.in_group = in_group;
    if (tab_part.mesh == mesh) tab_part.in_group = in_group;
    pthread_mutex_unlock(&lock);
}

/* Puts the tab and its shadow in or out of their group so they match what the apps asked for. Only on the thread that
 * built the group: the HMI's scene work all runs on that one thread (tHMI_App), and only when something on the screen
 * changes. */
static void match_tab_to_request(void)
{
    void *group = 0;
    header_part parts[2];
    int changes[2] = { 0, 0 };

    pthread_mutex_lock(&lock);
    if (tab_part.mesh && pthread_equal(tab_thread, pthread_self())) {
        group = tab_group;
        parts[0] = shadow_part;
        parts[1] = tab_part;
        changes[0] = change_for(&shadow_part);
        changes[1] = change_for(&tab_part);
    }
    pthread_mutex_unlock(&lock);

    for (int i = 0; i < 2; i++) {
        if (changes[i] < 0 && real_remove_mesh && real_remove_mesh(group, parts[i].mesh) == 0)
            set_part_in_group(parts[i].mesh, 0);
        if (changes[i] > 0 && real_add_mesh && real_add_mesh(group, parts[i].mesh, parts[i].order) == 0)
            set_part_in_group(parts[i].mesh, 1);
    }
}

status_t _ZN6ramses11RenderGroup11addMeshNodeERKNS_8MeshNodeEi(void *group, void *mesh, int order)
{
    if (!real_add_mesh) return 1;
    status_t status = real_add_mesh(group, mesh, order);
    if (status != 0 || !real_get_appearance || !real_get_effect || !real_remove_mesh) return status;

    void *appearance = real_get_appearance(mesh);
    void *effect = appearance ? real_get_effect(appearance) : 0;
    long now = now_ms();
    void *long_shadow = 0;
    int is_tab = 0;
    int is_shadow = effect && is_shadow_effect(effect);

    pthread_mutex_lock(&lock);
    if (shadow_group_seen == group && now - shadow_seen_ms <= SAME_BUILD_MS) {
        /* the mesh right after the shadow mesh */
        tab_group = group;
        tab_part = (header_part){ mesh, order, 1 };
        tab_thread = pthread_self();
        is_tab = 1;
    }
    shadow_group_seen = 0;
    if (is_shadow) {
        shadow_group_seen = group;
        shadow_seen_ms = now;
        shadow_part = (header_part){ mesh, order, 1 };
        if (previous_group == group && now - previous_ms <= SAME_BUILD_MS) long_shadow = previous_mesh;
    }
    previous_group = group;
    previous_mesh = mesh;
    previous_ms = now;
    pthread_mutex_unlock(&lock);

    if (long_shadow) real_remove_mesh(group, long_shadow);
    if (is_tab) match_tab_to_request();
    return status;
}

status_t _ZN6ramses11RenderGroup20removeAllRenderablesEv(void *group)
{
    pthread_mutex_lock(&lock);
    if (previous_group == group) previous_group = 0;
    if (shadow_group_seen == group) shadow_group_seen = 0;
    if (tab_group == group) {
        tab_part.mesh = shadow_part.mesh = 0;
        tab_group = 0;
    }
    pthread_mutex_unlock(&lock);
    if (!real_remove_all) return 1;
    return real_remove_all(group);
}

/* the HMI flushes a scene whenever it has changed it */
status_t _ZN6ramses5Scene5flushENS_15ESceneFlushModeEm(void *scene, int mode, unsigned long version_tag)
{
    match_tab_to_request();
    if (!real_flush) return 1;
    return real_flush(scene, mode, version_tag);
}

/* an object the HMI destroys is forgotten, so the library never touches a freed mesh or group */
status_t _ZN6ramses5Scene7destroyERNS_11SceneObjectE(void *scene, void *object)
{
    pthread_mutex_lock(&lock);
    if (object == tab_part.mesh || object == shadow_part.mesh || object == tab_group) {
        tab_part.mesh = shadow_part.mesh = 0;
        tab_group = 0;
    }
    if (object == shadow_group_seen) shadow_group_seen = 0;
    if (object == previous_mesh || object == previous_group) previous_group = 0;
    pthread_mutex_unlock(&lock);
    if (!real_destroy) return 1;
    return real_destroy(scene, object);
}

/* ---- the apps' socket ---- */

static int tab_can_be_hidden(void)
{
    pthread_mutex_lock(&lock);
    int known = tab_part.mesh != 0;
    pthread_mutex_unlock(&lock);
    return known;
}

static int open_listener(void)
{
    struct sockaddr_un address;
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return -1;

    memset(&address, 0, sizeof address);
    address.sun_family = AF_UNIX;
    strncpy(address.sun_path, HOME_TAB_SOCKET, sizeof address.sun_path - 1);
    unlink(HOME_TAB_SOCKET);
    if (bind(fd, (struct sockaddr *)&address, sizeof address) != 0 || chmod(HOME_TAB_SOCKET, HOME_TAB_SOCKET_MODE) != 0 || listen(fd, MAX_CLIENTS) != 0) {
        close(fd);
        return -1;
    }
    return fd;
}

static void drop_client(int *fds, char *wants_hide, int *count, int index)
{
    close(fds[index]);
    (*count)--;
    fds[index] = fds[*count];
    wants_hide[index] = wants_hide[*count];
}

/* a byte from a client: the tab is wanted out while any client last sent HIDE_BYTE; the client gets the answer back */
static int read_client(int fd, char *wants_hide)
{
    char byte;
    if (read(fd, &byte, 1) != 1) return 0;

    if (byte == HIDE_BYTE) *wants_hide = 1;
    if (byte == SHOW_BYTE) *wants_hide = 0;
    byte = tab_can_be_hidden() ? ANSWER_CAN_HIDE : ANSWER_CANNOT_HIDE;
    (void)!send(fd, &byte, 1, MSG_DONTWAIT);
    return 1;
}

static void *socket_thread(void *unused)
{
    int client_fd[MAX_CLIENTS];
    char wants_hide[MAX_CLIENTS];
    int clients = 0;
    int listener = -1;
    (void)unused;

    for (;;) {
        struct pollfd polled[1 + MAX_CLIENTS];

        if (listener < 0) {
            listener = open_listener();
            if (listener < 0) {
                struct timespec pause = { LISTEN_RETRY_MS / 1000, 0 };
                nanosleep(&pause, 0);
                continue;
            }
        }

        polled[0].fd = listener;
        polled[0].events = POLLIN;
        for (int i = 0; i < clients; i++) {
            polled[1 + i].fd = client_fd[i];
            polled[1 + i].events = POLLIN;
        }
        if (poll(polled, 1 + clients, -1) < 0) continue;

        for (int i = clients - 1; i >= 0; i--)
            if (polled[1 + i].revents && !read_client(client_fd[i], &wants_hide[i])) drop_client(client_fd, wants_hide, &clients, i);

        if (polled[0].revents & POLLIN) {
            int fd = accept(listener, 0, 0);
            if (fd >= 0 && clients < MAX_CLIENTS) {
                client_fd[clients] = fd;
                wants_hide[clients] = 0;
                clients++;
            } else if (fd >= 0) {
                close(fd);
            }
        }

        int any = 0;
        for (int i = 0; i < clients; i++)
            if (wants_hide[i]) any = 1;
        pthread_mutex_lock(&lock);
        tab_hide_wanted = any;
        pthread_mutex_unlock(&lock);
    }
    return 0;
}

static int runs_in_the_hmi(void)
{
    char path[256];
    ssize_t length = readlink("/proc/self/exe", path, sizeof path - 1);
    if (length <= 0) return 0;
    path[length] = 0;
    const char *name = strrchr(path, '/');
    return strcmp(name ? name + 1 : path, HMI_PROGRAM) == 0;
}

__attribute__((constructor)) static void start_socket_thread(void)
{
    resolve_real_functions();
    pthread_t thread;
    if (runs_in_the_hmi() && pthread_create(&thread, 0, socket_thread, 0) == 0) pthread_detach(thread);
}

/* more calls the HMI makes on that thread whenever it changes the screen: the apps' request is carried out there too */
status_t _ZN6ramses4Node13setVisibilityEb(void *node, int on)
{
    match_tab_to_request();
    if (!real_set_visibility) return 1;
    return real_set_visibility(node, on);
}

status_t _ZN6ramses10Appearance18setInputValueFloatERKNS_12UniformInputEf(void *appearance, const void *input, float value)
{
    match_tab_to_request();
    if (!real_set_input_float) return 1;
    return real_set_input_float(appearance, input, value);
}

status_t _ZN6ramses10Appearance21setInputValueVector4fERKNS_12UniformInputEffff(void *appearance, const void *input, float x, float y, float z, float w)
{
    match_tab_to_request();
    if (!real_set_input_vec4) return 1;
    return real_set_input_vec4(appearance, input, x, y, z, w);
}
