/* Link-only stand-in for the unit's libdl.so.2 (see build.sh).
 * The library the unit loads uses the HMI's real libdl; this only gives the linker
 * the symbol and version name the unit's glibc has. */
#include <dlfcn.h>

void *dlsym(void *handle, const char *symbol)
{
    (void)handle;
    (void)symbol;
    return 0;
}
