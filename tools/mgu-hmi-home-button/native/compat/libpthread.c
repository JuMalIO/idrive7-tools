/* Link-only stand-in for the unit's libpthread.so.0 (see build.sh).
 * The library the unit loads uses the HMI's real libpthread; this only gives the
 * linker the symbols and version name the unit's glibc has. */
#include <pthread.h>

int pthread_create(pthread_t *thread, const pthread_attr_t *attr, void *(*start_routine)(void *), void *arg)
{
    (void)thread;
    (void)attr;
    (void)start_routine;
    (void)arg;
    return 1;
}

int pthread_detach(pthread_t thread)
{
    (void)thread;
    return 1;
}

int pthread_mutex_lock(pthread_mutex_t *mutex)
{
    (void)mutex;
    return 0;
}

pthread_t pthread_self(void)
{
    return 0;
}
