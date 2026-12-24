#include "platform.h"
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#endif
void *n_library_open(const char *path){return dlopen(path,RTLD_NOW|RTLD_LOCAL);}
void *n_library_symbol(void *lib,const char *name){return dlsym(lib,name);}
void n_library_close(void *lib){dlclose(lib);}
FILE *n_file_open(const char *path,const char *mode){return fopen(path,mode);}
char *n_absolute_path(const char *path){return realpath(path,NULL);}
const char *n_library_error(void){const char *e=dlerror();return e?e:"Unknown loader error";}
NThreadId n_thread_self(void){return pthread_self();}
int n_thread_equal(NThreadId a,NThreadId b){return pthread_equal(a,b);}
int n_executable(char *path,size_t capacity){
#ifdef __APPLE__
    uint32_t size = (uint32_t)capacity;
    if (_NSGetExecutablePath(path, &size)) return -1;
    /* Match source paths resolved through aliases such as /var -> /private/var. */
    char *absolute = realpath(path, NULL);
    if (!absolute) return -1;
    size_t length = strlen(absolute);
    if (length >= capacity) { free(absolute); return -1; }
    memcpy(path, absolute, length + 1);
    free(absolute);
    return 0;
#else
    ssize_t n=readlink("/proc/self/exe",path,capacity-1);
    if(n<0 || (size_t)n>=capacity-1)return -1;
    path[n]=0;return 0;
#endif
}
