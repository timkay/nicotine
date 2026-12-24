/* One-shot JavaScript workers. Each thread owns its QuickJS runtime and JNI state. */
#include "jni.h"
#ifdef _WIN32
static JSValue worker_unavailable(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    (void)self; (void)argc; (void)argv;
    return JS_ThrowInternalError(ctx, "JNI workers are not supported on this platform");
}
void n_worker_install(JSContext *ctx, JSValue api) {
    JS_SetPropertyStr(ctx, api, "workerStart", JS_NewCFunction(ctx, worker_unavailable, "workerStart", 3));
    JS_SetPropertyStr(ctx, api, "workerPoll", JS_NewCFunction(ctx, worker_unavailable, "workerPoll", 1));
    JS_SetPropertyStr(ctx, api, "workerCancel", JS_NewCFunction(ctx, worker_unavailable, "workerCancel", 1));
}
void n_worker_close(void) {}
#else
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define WORKER_LIMIT 8
#define WORKER_INPUT_LIMIT (16u * 1024u * 1024u)
#define WORKER_REFERENCE_LIMIT 1024

typedef struct Worker {
    pthread_t thread;
    _Atomic int done, cancelled;
    int64_t id;
    char *modules, *entry, *input, *output, *error;
    jobject loader;
    jobject *references;
    uint32_t reference_count;
    struct Worker *next;
} Worker;

/* Each engine owns and shuts down the workers it started. */
static _Thread_local Worker *workers;
static _Atomic int64_t next_worker = 1;

static void clear_string(char *value) {
    if (!value) return;
    volatile char *bytes = value;
    size_t length = strlen(value);
    while (length--) *bytes++ = 0;
    free(value);
}

static char *copy_value(JSContext *ctx, JSValueConst value) {
    size_t size;
    const char *text = JS_ToCStringLen(ctx, &size, value);
    if (!text) return NULL;
    char *copy = NULL;
    if (size <= WORKER_INPUT_LIMIT && strlen(text) == size) copy = strdup(text);
    else JS_ThrowRangeError(ctx, "Invalid or oversized worker input");
    if (!copy && size <= WORKER_INPUT_LIMIT && strlen(text) == size) JS_ThrowOutOfMemory(ctx);
    JS_FreeCString(ctx, text);
    return copy;
}

static JSModuleDef *worker_module(JSContext *ctx, const char *name, void *opaque) {
    JSValue modules = *(JSValue *)opaque;
    JSValue source = JS_GetPropertyStr(ctx, modules, name);
    if (!JS_IsString(source)) {
        JS_FreeValue(ctx, source);
        JS_ThrowReferenceError(ctx, "Worker module not found: %s", name);
        return NULL;
    }
    size_t length;
    const char *text = JS_ToCStringLen(ctx, &length, source);
    JSValue compiled = text ? JS_Eval(ctx, text, length, name,
        JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY) : JS_EXCEPTION;
    JS_FreeCString(ctx, text);
    JS_FreeValue(ctx, source);
    if (JS_IsException(compiled)) return NULL;
    JSModuleDef *module = JS_VALUE_GET_PTR(compiled);
    JS_FreeValue(ctx, compiled);
    return module;
}

static int interrupt_worker(JSRuntime *runtime, void *opaque) {
    (void)runtime;
    return atomic_load(&((Worker *)opaque)->cancelled);
}

static void capture_error(JSContext *ctx, Worker *worker) {
    JSValue error = JS_GetException(ctx);
    const char *message = JS_ToCString(ctx, error);
    worker->error = strdup(message ? message : "Worker failed");
    JS_FreeCString(ctx, message);
    JS_FreeValue(ctx, error);
}

static void execute_worker(Worker *worker, JNIEnv *env, jobject *java_result) {
    JSRuntime *runtime = NULL;
    JSContext *ctx = NULL;
    JSValue modules = JS_UNDEFINED, compiled = JS_UNDEFINED, result = JS_UNDEFINED;
    int installed = 0;
    runtime = JS_NewRuntime();
    ctx = runtime ? JS_NewContext(runtime) : NULL;
    if (!ctx) { worker->error = strdup("Could not create worker runtime"); goto done; }
    JS_SetInterruptHandler(runtime, interrupt_worker, worker);
    n_jni_inherit_loader(env, worker->loader);
    installed = 1;
    if (n_jni_install(ctx, env, NULL)) { worker->error = strdup("Could not install worker JNI bridge"); goto done; }
    modules = JS_ParseJSON(ctx, worker->modules, strlen(worker->modules), "worker-modules");
    if (JS_IsException(modules)) { capture_error(ctx, worker); goto done; }
    JS_SetModuleLoaderFunc(runtime, NULL, worker_module, &modules);
    JSValue source = JS_GetPropertyStr(ctx, modules, worker->entry);
    if (!JS_IsString(source)) {
        JS_FreeValue(ctx, source);
        worker->error = strdup("Worker entry module not found");
        goto done;
    }
    size_t length;
    const char *text = JS_ToCStringLen(ctx, &length, source);
    compiled = text ? JS_Eval(ctx, text, length, worker->entry,
        JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY) : JS_EXCEPTION;
    JS_FreeCString(ctx, text);
    JS_FreeValue(ctx, source);
    if (JS_IsException(compiled)) { capture_error(ctx, worker); goto done; }
    JSModuleDef *module = JS_VALUE_GET_PTR(compiled);
    result = JS_EvalFunction(ctx, compiled);
    compiled = JS_UNDEFINED; /* JS_EvalFunction consumes it. */
    if (JS_IsException(result)) { capture_error(ctx, worker); goto done; }
    JS_FreeValue(ctx, result); result = JS_UNDEFINED;
    JSValue namespace = JS_GetModuleNamespace(ctx, module);
    JSValue function = JS_GetPropertyStr(ctx, namespace, "default");
    JS_FreeValue(ctx, namespace);
    if (!JS_IsFunction(ctx, function)) {
        JS_FreeValue(ctx, function);
        worker->error = strdup("Worker module must export a default function");
        goto done;
    }
    JSValue argument = JS_ParseJSON(ctx, worker->input, strlen(worker->input), "worker-input");
    if (JS_IsException(argument)) { JS_FreeValue(ctx, function); capture_error(ctx, worker); goto done; }
    JSValue arguments[2] = {argument, JS_NewArray(ctx)};
    if (JS_IsException(arguments[1])) {
        JS_FreeValue(ctx, argument); JS_FreeValue(ctx, function); capture_error(ctx, worker); goto done;
    }
    for (uint32_t i = 0; i < worker->reference_count; i++) {
        JSValue reference = n_jni_reference(ctx, env, worker->references[i]);
        if (JS_IsException(reference) || JS_SetPropertyUint32(ctx, arguments[1], i, reference) < 0) {
            JS_FreeValue(ctx, arguments[1]); JS_FreeValue(ctx, argument);
            JS_FreeValue(ctx, function); capture_error(ctx, worker); goto done;
        }
    }
    result = JS_Call(ctx, function, JS_UNDEFINED, 2, arguments);
    JS_FreeValue(ctx, arguments[1]);
    JS_FreeValue(ctx, argument);
    JS_FreeValue(ctx, function);
    if (JS_IsException(result)) { capture_error(ctx, worker); goto done; }
    int promise_state = (int)JS_PromiseState(ctx, result);
    if (promise_state >= 0) {
        JSContext *job_context;
        while (JS_PromiseState(ctx, result) == JS_PROMISE_PENDING && JS_IsJobPending(runtime)) {
            if (JS_ExecutePendingJob(runtime, &job_context) < 0) { capture_error(job_context, worker); goto done; }
        }
        if (JS_PromiseState(ctx, result) == JS_PROMISE_PENDING) {
            worker->error = strdup("Worker promise did not settle"); goto done;
        }
        JSValue settled = JS_PromiseResult(ctx, result);
        if (JS_PromiseState(ctx, result) == JS_PROMISE_REJECTED) {
            JS_Throw(ctx, settled); capture_error(ctx, worker); goto done;
        }
        JS_FreeValue(ctx, result); result = settled;
    }
    if (java_result) {
        if (!JS_IsNull(result) && !JS_IsUndefined(result)) {
            jobject reference = n_jni_unwrap(ctx, result);
            if (reference) *java_result = (*env)->NewLocalRef(env, reference);
            else capture_error(ctx, worker);
        }
        goto done;
    }
    JSValue json = JS_JSONStringify(ctx, result, JS_UNDEFINED, JS_UNDEFINED);
    if (JS_IsException(json)) { capture_error(ctx, worker); goto done; }
    if (JS_IsUndefined(json)) worker->output = strdup("null");
    else {
        const char *encoded = JS_ToCString(ctx, json);
        worker->output = encoded ? strdup(encoded) : NULL;
        JS_FreeCString(ctx, encoded);
    }
    JS_FreeValue(ctx, json);
    if (!worker->output) worker->error = strdup("Could not encode worker result");
done:
    if (ctx) {
        JS_FreeValue(ctx, result); JS_FreeValue(ctx, compiled); JS_FreeValue(ctx, modules);
        if (installed) n_jni_close(ctx);
        JS_FreeContext(ctx);
    }
    if (runtime) JS_FreeRuntime(runtime);
}

static void *run_worker(void *opaque) {
    Worker *worker = opaque;
    JavaVM *vm = n_jni_vm();
    JNIEnv *env = NULL;
    if (!vm || (*vm)->AttachCurrentThread(vm,
#ifdef __ANDROID__
        &env,
#else
        (void **)&env,
#endif
        NULL) != JNI_OK) {
        worker->error = strdup("Could not attach worker to Java VM");
        goto done;
    }
    execute_worker(worker, env, NULL);
    (*vm)->DetachCurrentThread(vm);
done:
    clear_string(worker->modules); worker->modules = NULL;
    clear_string(worker->input); worker->input = NULL;
    atomic_store(&worker->done, 1);
    return NULL;
}

/* A Java caller already owns its thread. Its local references stay valid
 * for this whole call, including teardown of the isolated engine. */
JNIEXPORT jobject JNICALL Java_org_nicotine_runtime_Bridge_callWorker(
        JNIEnv *env, jclass type, jbyteArray modules, jstring entry, jobjectArray refs) {
    (void)type;
    Worker worker = {0};
    jobject result = NULL;
    const char *failure = NULL;
    if (n_jni_active()) failure = "Cannot nest engines on the same thread";
    else if (!modules || !entry || !refs) failure = "Missing worker arguments";
    if (failure) goto done;
    jsize size = (*env)->GetArrayLength(env, modules);
    worker.reference_count = (*env)->GetArrayLength(env, refs);
    if (size > (jsize)WORKER_INPUT_LIMIT || worker.reference_count > WORKER_REFERENCE_LIMIT) {
        failure = "Worker input too large";
        goto done;
    }
    worker.modules = malloc((size_t)size + 1);
    worker.references = calloc(worker.reference_count + 1, sizeof(jobject));
    if (!worker.modules || !worker.references) { failure = "Worker allocation failed"; goto done; }
    (*env)->GetByteArrayRegion(env, modules, 0, size, (jbyte *)worker.modules);
    worker.modules[size] = 0;
    if ((*env)->ExceptionCheck(env)) goto done;
    if (memchr(worker.modules, 0, size)) { failure = "Invalid worker module map"; goto done; }
    if ((*env)->EnsureLocalCapacity(env, worker.reference_count + 32) < 0) goto done;
    for (uint32_t i = 0; i < worker.reference_count; ++i) {
        worker.references[i] = (*env)->GetObjectArrayElement(env, refs, i);
        if ((*env)->ExceptionCheck(env)) goto done;
    }
    worker.entry = (char *)(*env)->GetStringUTFChars(env, entry, NULL);
    if (!worker.entry) goto done;
    worker.input = "null";
    execute_worker(&worker, env, &result);
    (*env)->ReleaseStringUTFChars(env, entry, worker.entry);
    failure = worker.error;
done:
    if (failure && !(*env)->ExceptionCheck(env)) {
        jclass error = (*env)->FindClass(env, "java/lang/IllegalStateException");
        if (error) (*env)->ThrowNew(env, error, failure);
    }
    free(worker.modules);
    free(worker.references);
    clear_string(worker.error);
    return result;
}

static void free_worker(Worker *worker) {
    JNIEnv *env = NULL;
    JavaVM *vm = n_jni_vm();
    if (vm) (*vm)->GetEnv(vm, (void **)&env, JNI_VERSION_1_6);
    if (env) for (uint32_t i = 0; i < worker->reference_count; i++)
        if (worker->references[i]) (*env)->DeleteGlobalRef(env, worker->references[i]);
    free(worker->references);
    clear_string(worker->modules); clear_string(worker->entry); clear_string(worker->input);
    clear_string(worker->output); clear_string(worker->error); free(worker);
}

static JSValue start_worker(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    (void)self;
    if ((argc != 3 && argc != 4) || !JS_IsString(argv[0]) || !JS_IsString(argv[1]) || !JS_IsString(argv[2]) ||
        (argc == 4 && !JS_IsArray(ctx, argv[3])))
        return JS_ThrowTypeError(ctx, "Worker requires module map, entry, input, and optional Java references");
    unsigned count = 0;
    for (Worker *w = workers; w; w = w->next) count++;
    if (count >= WORKER_LIMIT) return JS_ThrowRangeError(ctx, "Too many workers");
    Worker *worker = calloc(1, sizeof(*worker));
    if (!worker) return JS_ThrowOutOfMemory(ctx);
    worker->modules = copy_value(ctx, argv[0]);
    worker->entry = worker->modules ? copy_value(ctx, argv[1]) : NULL;
    worker->input = worker->entry ? copy_value(ctx, argv[2]) : NULL;
    if (!worker->input) { free_worker(worker); return JS_EXCEPTION; }
    if (argc == 4) {
        JSValue length = JS_GetPropertyStr(ctx, argv[3], "length");
        uint32_t count;
        int invalid = JS_ToUint32(ctx, &count, length);
        JS_FreeValue(ctx, length);
        if (invalid) { free_worker(worker); return JS_EXCEPTION; }
        if (count > WORKER_REFERENCE_LIMIT) { free_worker(worker); return JS_ThrowRangeError(ctx, "Too many Java references"); }
        worker->references = calloc(count ? count : 1, sizeof(jobject));
        if (!worker->references) { free_worker(worker); return JS_ThrowOutOfMemory(ctx); }
        JNIEnv *env = NULL;
        JavaVM *vm = n_jni_vm();
        if (!vm || (*vm)->GetEnv(vm, (void **)&env, JNI_VERSION_1_6) != JNI_OK) {
            free_worker(worker); return JS_ThrowInternalError(ctx, "Worker thread is not attached to Java VM");
        }
        for (uint32_t i = 0; i < count; i++) {
            JSValue value = JS_GetPropertyUint32(ctx, argv[3], i);
            if (JS_IsException(value)) { free_worker(worker); return JS_EXCEPTION; }
            int is_null = JS_IsNull(value);
            jobject object = n_jni_unwrap(ctx, value);
            JS_FreeValue(ctx, value);
            if (!object && !is_null) { free_worker(worker); return JS_EXCEPTION; }
            if (object) {
                worker->references[i] = (*env)->NewGlobalRef(env, object);
                if (!worker->references[i]) {
                    if ((*env)->ExceptionCheck(env)) (*env)->ExceptionClear(env);
                    free_worker(worker); return JS_ThrowOutOfMemory(ctx);
                }
            }
            worker->reference_count++;
        }
    }
    worker->loader = n_jni_loader();
    worker->id = atomic_fetch_add(&next_worker, 1);
    if (pthread_create(&worker->thread, NULL, run_worker, worker)) {
        free_worker(worker); return JS_ThrowInternalError(ctx, "Could not start worker thread");
    }
    worker->next = workers; workers = worker;
    return JS_NewBigInt64(ctx, worker->id);
}

static JSValue poll_worker(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    (void)self;
    int64_t id;
    if (argc != 1 || JS_ToBigInt64(ctx, &id, argv[0])) return JS_EXCEPTION;
    Worker **link = &workers;
    while (*link && (*link)->id != id) link = &(*link)->next;
    if (!*link) return JS_ThrowReferenceError(ctx, "Unknown worker");
    Worker *worker = *link;
    if (!atomic_load(&worker->done)) return JS_UNDEFINED;
    pthread_join(worker->thread, NULL);
    *link = worker->next;
    JSValue result;
    if (worker->error) result = JS_ThrowInternalError(ctx, "%s", worker->error);
    else if (worker->output) result = JS_ParseJSON(ctx, worker->output, strlen(worker->output), "worker-result");
    else result = JS_ThrowOutOfMemory(ctx);
    free_worker(worker);
    return result;
}

static JSValue cancel_worker(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    (void)self;
    int64_t id;
    if (argc != 1 || JS_ToBigInt64(ctx, &id, argv[0])) return JS_EXCEPTION;
    for (Worker *worker = workers; worker; worker = worker->next)
        if (worker->id == id) { atomic_store(&worker->cancelled, 1); return JS_UNDEFINED; }
    return JS_ThrowReferenceError(ctx, "Unknown worker");
}

void n_worker_install(JSContext *ctx, JSValue api) {
    JS_SetPropertyStr(ctx, api, "workerStart", JS_NewCFunction(ctx, start_worker, "workerStart", 4));
    JS_SetPropertyStr(ctx, api, "workerPoll", JS_NewCFunction(ctx, poll_worker, "workerPoll", 1));
    JS_SetPropertyStr(ctx, api, "workerCancel", JS_NewCFunction(ctx, cancel_worker, "workerCancel", 1));
}

void n_worker_close(void) {
    for (Worker *worker = workers; worker; worker = worker->next) atomic_store(&worker->cancelled, 1);
    while (workers) {
        Worker *worker = workers; workers = worker->next;
        pthread_join(worker->thread, NULL);
        free_worker(worker);
    }
}
#endif
