#ifndef NICOTINE_PLATFORM_H
#define NICOTINE_PLATFORM_H
#include <stddef.h>
#include <stdio.h>
#ifdef _WIN32
#include <windows.h>
typedef DWORD NThreadId;
#define N_PLATFORM "windows"
#else
#include <pthread.h>
typedef pthread_t NThreadId;
#if defined(__ANDROID__)
#define N_PLATFORM "android"
#elif defined(__APPLE__)
#include <TargetConditionals.h>
#if TARGET_OS_IPHONE
#define N_PLATFORM "ios"
#else
#define N_PLATFORM "macos"
#endif
#else
#define N_PLATFORM "linux"
#endif
#endif
void *n_library_open(const char *path);
void *n_library_symbol(void *library,const char *name);
void n_library_close(void *library);
const char *n_library_error(void);
NThreadId n_thread_self(void);
int n_thread_equal(NThreadId a,NThreadId b);
int n_executable(char *path,size_t capacity);
FILE *n_file_open(const char *path,const char *mode);
char *n_absolute_path(const char *path);
#ifdef _WIN32
int n_utf8_arguments(int *argc,char ***argv);
#endif
#endif
