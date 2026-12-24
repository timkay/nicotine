#ifndef NICOTINE_JNI_H
#define NICOTINE_JNI_H
#include <jni.h>
#include "quickjs.h"
#include "embedded.h"

/* Each installed JNI context belongs to its calling thread. The embedded
 * application entry point still owns one main engine. */
int n_jni_install(JSContext *ctx, JNIEnv *env, jobject host);
void n_jni_close(JSContext *ctx);
JSValue n_jni_object(JSContext *ctx, JNIEnv *env, jobject object);
JSValue n_jni_reference(JSContext *ctx, JNIEnv *env, jobject object);
jobject n_jni_unwrap(JSContext *ctx, JSValueConst value);
JavaVM *n_jni_vm(void);
jobject n_jni_loader(void);
void n_jni_inherit_loader(JNIEnv *env, jobject loader);
int n_jni_active(void);
void n_worker_install(JSContext *ctx, JSValue api);
void n_worker_close(void);
int n_runtime_start(const char *bundle, JNIEnv *env, jobject host);
#endif
