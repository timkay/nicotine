#include "platform.h"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static char loader_error[128];
static wchar_t *wide(const char *text){
    int n=MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,text,-1,NULL,0);
    if(!n)return NULL;
    wchar_t *s=malloc(n*sizeof(*s));if(s)MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,text,-1,s,n);return s;
}
static char *utf8(const wchar_t *text){
    int count=WideCharToMultiByte(CP_UTF8,0,text,-1,NULL,0,NULL,NULL);
    if(!count)return NULL;
    char *result=malloc(count);
    if(result && !WideCharToMultiByte(CP_UTF8,0,text,-1,result,count,NULL,NULL)){
        free(result);return NULL;
    }
    return result;
}
FILE *n_file_open(const char *path,const char *mode){
    wchar_t *name=wide(path),*flags=wide(mode);
    FILE *file=name && flags?_wfopen(name,flags):NULL;
    free(name);free(flags);return file;
}
char *n_absolute_path(const char *path){
    wchar_t *name=wide(path);
    if(!name)return NULL;
    DWORD count=GetFullPathNameW(name,0,NULL,NULL);
    wchar_t *absolute=count?malloc(count*sizeof(wchar_t)):NULL;
    char *result=NULL;
    if(absolute){
        DWORD length=GetFullPathNameW(name,count,absolute,NULL);
        if(length && length<count)result=utf8(absolute);
    }
    free(name);free(absolute);return result;
}
static char **argument_storage;
static void free_arguments(void){
    if(!argument_storage)return;
    for(char **item=argument_storage;*item;item++)free(*item);
    free(argument_storage);argument_storage=NULL;
}
int n_utf8_arguments(int *argc,char ***argv){
    /* The narrow Windows CRT entry point loses characters outside its code page.
       Read the OS's original UTF-16 command line and retain UTF-8 for QuickJS. */
    HMODULE shell=LoadLibraryW(L"shell32.dll");
    if(!shell)return -1;
    typedef LPWSTR *(WINAPI *ParseArguments)(LPCWSTR,int *);
    ParseArguments parse=(ParseArguments)GetProcAddress(shell,"CommandLineToArgvW");
    int count=0;
    wchar_t **values=parse?parse(GetCommandLineW(),&count):NULL;
    if(!values || count<1){if(values)LocalFree(values);FreeLibrary(shell);return -1;}
    argument_storage=calloc((size_t)count+1,sizeof(char *));
    int complete=argument_storage!=NULL;
    for(int index=0;complete && index<count;index++){
        argument_storage[index]=utf8(values[index]);
        if(!argument_storage[index])complete=0;
    }
    LocalFree(values);FreeLibrary(shell);
    if(!complete){free_arguments();return -1;}
    *argc=count;*argv=argument_storage;
    atexit(free_arguments);return 0;
}
void *n_library_open(const char *path){if(!path)return GetModuleHandleW(NULL);wchar_t *s=wide(path);if(!s)return NULL;HMODULE h=LoadLibraryW(s);free(s);return h;}
void *n_library_symbol(void *h,const char *name){return (void*)GetProcAddress((HMODULE)h,name);}
void n_library_close(void *h){FreeLibrary((HMODULE)h);}
const char *n_library_error(void){snprintf(loader_error,sizeof(loader_error),"Windows error %lu",GetLastError());return loader_error;}
NThreadId n_thread_self(void){return GetCurrentThreadId();}
int n_thread_equal(NThreadId a,NThreadId b){return a==b;}
int n_executable(char *path,size_t capacity){
    wchar_t w[32768];DWORD n=GetModuleFileNameW(NULL,w,32768);
    if(!n || n>=32768)return -1;
    return WideCharToMultiByte(CP_UTF8,0,w,-1,path,(int)capacity,NULL,NULL)?0:-1;
}
