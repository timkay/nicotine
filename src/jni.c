/* Generic JNI dispatch. Android UI and application policy live in JS adapters. */
#include "jni.h"
#include "platform.h"
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define JNI_ARGUMENT_LIMIT 32

typedef struct { jobject reference; } JavaObject;
typedef struct {
    jclass type;
    jmethodID method;
    jfieldID field;
    char arguments[JNI_ARGUMENT_LIMIT], result;
    unsigned count;
    int is_static, constructor, is_field;
} JavaBinding;
typedef struct JavaCallback {
    int64_t id;
    JSValue function;
    struct JavaCallback *next;
} JavaCallback;

static _Atomic(JavaVM *) vm;
static _Thread_local JSContext *java_context;
static _Thread_local NThreadId java_owner;
static JSClassID object_class, binding_class;
static _Thread_local JavaCallback *java_callbacks;
/* Never reuse tokens: a retained Java proxy from an old engine must stay stale. */
static _Atomic int64_t next_callback = 1;
static _Atomic int main_engine_active;
static _Thread_local jobject app_loader;
static _Thread_local jmethodID load_class;
static _Thread_local int owns_app_loader;
static _Thread_local jclass string_type, boolean_type, long_type, number_type, character_type;
static _Thread_local jmethodID boolean_value, long_value, number_value, character_value;
static _Thread_local jmethodID box_boolean, box_long, box_double;
static _Thread_local jclass double_type;

static JNIEnv *environment(void) {
    JNIEnv *env = NULL;
    JavaVM *machine = atomic_load(&vm);
    if (machine) (*machine)->GetEnv(machine, (void **)&env, JNI_VERSION_1_6);
    return env;
}
JavaVM *n_jni_vm(void) { return atomic_load(&vm); }

static void object_finalizer(JSRuntime *runtime, JSValue value) {
    JavaObject *object = JS_GetOpaque(value, object_class);
    JNIEnv *env = environment();
    if (object) {
        if (env && object->reference) (*env)->DeleteGlobalRef(env, object->reference);
        free(object);
    }
}

static void binding_finalizer(JSRuntime *runtime, JSValue value) {
    JavaBinding *binding = JS_GetOpaque(value, binding_class);
    JNIEnv *env = environment();
    if (binding) {
        if (env && binding->type) (*env)->DeleteGlobalRef(env, binding->type);
        free(binding);
    }
}

/* JNI's modified UTF-8 has different NUL/surrogate rules. Convert through UTF-16. */
static jstring java_string(JSContext *ctx, JNIEnv *env, JSValueConst value) {
    size_t length;
    const unsigned char *text = (const unsigned char *)JS_ToCStringLen2(ctx, &length, value, 1);
    if (!text) return NULL;
    jchar *units = malloc((length + 1) * sizeof(jchar));
    if (!units) { JS_FreeCString(ctx, (const char *)text); JS_ThrowOutOfMemory(ctx); return NULL; }
    size_t count = 0;
    for (size_t at = 0; at < length;) {
        unsigned c = text[at++];
        if (c >= 0xe0) { c = ((c & 15) << 12) | ((text[at] & 63) << 6) | (text[at + 1] & 63); at += 2; }
        else if (c >= 0xc0) c = ((c & 31) << 6) | (text[at++] & 63);
        units[count++] = (jchar)c;
    }
    jstring result = (*env)->NewString(env, units, (jsize)count);
    free(units);
    JS_FreeCString(ctx, (const char *)text);
    return result;
}

static JSValue js_string(JSContext *ctx, JNIEnv *env, jstring value) {
    jsize length = (*env)->GetStringLength(env, value);
    const jchar *units = (*env)->GetStringChars(env, value, NULL);
    if (!units) return JS_ThrowOutOfMemory(ctx);
    char *bytes = malloc((size_t)length * 3 + 1);
    if (!bytes) { (*env)->ReleaseStringChars(env, value, units); return JS_ThrowOutOfMemory(ctx); }
    size_t count = 0;
    for (jsize i = 0; i < length; i++) {
        unsigned c = units[i];
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < length && units[i + 1] >= 0xdc00 && units[i + 1] <= 0xdfff) {
            c = 0x10000 + ((c - 0xd800) << 10) + units[++i] - 0xdc00;
            bytes[count++] = 0xf0 | (c >> 18);
            bytes[count++] = 0x80 | ((c >> 12) & 63);
            bytes[count++] = 0x80 | ((c >> 6) & 63);
            bytes[count++] = 0x80 | (c & 63);
        } else if (c < 0x80) bytes[count++] = c;
        else if (c < 0x800) {
            bytes[count++] = 0xc0 | (c >> 6);
            bytes[count++] = 0x80 | (c & 63);
        } else {
            bytes[count++] = 0xe0 | (c >> 12);
            bytes[count++] = 0x80 | ((c >> 6) & 63);
            bytes[count++] = 0x80 | (c & 63);
        }
    }
    (*env)->ReleaseStringChars(env, value, units);
    JSValue result = JS_NewStringLen(ctx, bytes, count);
    free(bytes);
    return result;
}

static int exception(JSContext *ctx, JNIEnv *env) {
    jthrowable error = (*env)->ExceptionOccurred(env);
    if (!error) return 0;
    (*env)->ExceptionClear(env);
    jclass type = (*env)->GetObjectClass(env, error);
    jmethodID method = (*env)->GetMethodID(env, type, "toString", "()Ljava/lang/String;");
    jstring message = method ? (*env)->CallObjectMethod(env, error, method) : NULL;
    if ((*env)->ExceptionCheck(env)) { (*env)->ExceptionClear(env); message = NULL; }
    JSValue text = message ? js_string(ctx, env, message) : JS_NewString(ctx, "Java exception");
    const char *description = JS_ToCString(ctx, text);
    JS_ThrowInternalError(ctx, "%s", description ? description : "Java exception");
    JS_FreeCString(ctx, description);
    JS_FreeValue(ctx, text);
    if (message) (*env)->DeleteLocalRef(env, message);
    if (type) (*env)->DeleteLocalRef(env, type);
    (*env)->DeleteLocalRef(env, error);
    return -1;
}

JSValue n_jni_object(JSContext *ctx, JNIEnv *env, jobject value) {
    if (!value) return JS_NULL;
    if (string_type && (*env)->IsInstanceOf(env, value, string_type)) return js_string(ctx, env, value);
    return n_jni_reference(ctx, env, value);
}

JSValue n_jni_reference(JSContext *ctx, JNIEnv *env, jobject value) {
    if (!value) return JS_NULL;
    JavaObject *object = calloc(1, sizeof(*object));
    if (!object) return JS_ThrowOutOfMemory(ctx);
    object->reference = (*env)->NewGlobalRef(env, value);
    if (!object->reference) { free(object); exception(ctx, env); return JS_EXCEPTION; }
    JSValue result = JS_NewObjectClass(ctx, object_class);
    if (JS_IsException(result)) { (*env)->DeleteGlobalRef(env, object->reference); free(object); }
    else JS_SetOpaque(result, object);
    return result;
}

jobject n_jni_unwrap(JSContext *ctx, JSValueConst value) {
    if (JS_IsNull(value)) return NULL;
    JavaObject *object = JS_GetOpaque2(ctx, value, object_class);
    if (!object) return NULL;
    if (!object->reference) { JS_ThrowTypeError(ctx, "Java reference has been released"); return NULL; }
    return object->reference;
}

static int argument(JSContext *ctx, JNIEnv *env, char type, JSValueConst value, jvalue *out) {
    int32_t integer;
    int64_t wide;
    double real;
    memset(out, 0, sizeof(*out));
    switch (type) {
        case 'Z': out->z = JS_ToBool(ctx, value); return 0;
        case 'B': case 'C': case 'S': case 'I':
            if (JS_ToInt32(ctx, &integer, value)) return -1;
            if (type == 'B') out->b = integer;
            else if (type == 'C') out->c = integer;
            else if (type == 'S') out->s = integer;
            else out->i = integer;
            return 0;
        case 'J':
            if (JS_ToBigInt64(ctx, &wide, value)) return -1;
            out->j = wide; return 0;
        case 'F': case 'D':
            if (JS_ToFloat64(ctx, &real, value)) return -1;
            if (type == 'F') out->f = real; else out->d = real;
            return 0;
        case 'L': case '[':
            if (JS_IsNull(value)) return 0;
            if (JS_IsString(value)) out->l = java_string(ctx, env, value);
            else out->l = n_jni_unwrap(ctx, value);
            return out->l ? 0 : -1;
        default: JS_ThrowTypeError(ctx, "Invalid JNI type"); return -1;
    }
}

static char descriptor(const char **cursor, int allow_void) {
    const char *at = *cursor;
    char type = *at++;
    if (strchr("ZBCSIJFD", type) && type) { *cursor = at; return type; }
    if (type == 'V' && allow_void) { *cursor = at; return type; }
    if (type == 'L') {
        const char *end = strchr(at, ';');
        if (!end || end == at) return 0;
        *cursor = end + 1; return 'L';
    }
    if (type == '[') {
        unsigned dimensions = 1;
        while (*at == '[') { if (++dimensions > 255) return 0; at++; }
        if (!descriptor(&at, 0)) return 0;
        *cursor = at; return '[';
    }
    return 0;
}

static JSValue invoke_binding(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv, int magic, JSValue *data) {
    JavaBinding *binding = JS_GetOpaque(data[0], binding_class);
    JNIEnv *env = environment();
    int receiver = !binding->is_static && !binding->constructor;
    int setting = binding->is_field && argc == receiver + 1;
    int expected = receiver + (binding->is_field ? setting : binding->count);
    if (argc != expected) return JS_ThrowTypeError(ctx, "Incorrect JNI argument count");
    if ((*env)->PushLocalFrame(env, 64) < 0) { exception(ctx, env); return JS_EXCEPTION; }
    jobject target = receiver ? n_jni_unwrap(ctx, argv[0]) : binding->type;
    JSValue result = JS_EXCEPTION;
    jvalue args[JNI_ARGUMENT_LIMIT] = {{0}};
    if (receiver && !target) goto finished;
    if (binding->is_field && setting) {
        if (argument(ctx, env, binding->result, argv[receiver], &args[0])) goto finished;
    } else for (unsigned i = 0; i < binding->count; i++) {
        if (argument(ctx, env, binding->arguments[i], argv[i + receiver], &args[i])) goto finished;
    }
    jvalue value = {0};
    if (binding->constructor) value.l = (*env)->NewObjectA(env, binding->type, binding->method, args);
    else {
#define CALL(letter, Name, member) \
        case letter: \
            if (binding->is_field) { \
                if (setting) { \
                    if (binding->is_static) (*env)->SetStatic##Name##Field(env, binding->type, binding->field, args[0].member); \
                    else (*env)->Set##Name##Field(env, target, binding->field, args[0].member); \
                } else value.member = binding->is_static ? (*env)->GetStatic##Name##Field(env, binding->type, binding->field) \
                    : (*env)->Get##Name##Field(env, target, binding->field); \
            } else value.member = binding->is_static ? (*env)->CallStatic##Name##MethodA(env, binding->type, binding->method, args) \
                : (*env)->Call##Name##MethodA(env, target, binding->method, args); \
            break
        switch (binding->result) {
            CALL('Z', Boolean, z); CALL('B', Byte, b); CALL('C', Char, c);
            CALL('S', Short, s); CALL('I', Int, i); CALL('J', Long, j);
            CALL('F', Float, f); CALL('D', Double, d);
            case '[':
            CALL('L', Object, l);
            case 'V':
                if (binding->is_static) (*env)->CallStaticVoidMethodA(env, binding->type, binding->method, args);
                else (*env)->CallVoidMethodA(env, target, binding->method, args);
                break;
        }
#undef CALL
    }
    if (exception(ctx, env)) goto finished;
    if (setting) result = JS_UNDEFINED;
    else switch (binding->constructor ? 'L' : binding->result) {
        case 'V': result = JS_UNDEFINED; break;
        case 'Z': result = JS_NewBool(ctx, value.z); break;
        case 'B': result = JS_NewInt32(ctx, value.b); break;
        case 'C': result = JS_NewInt32(ctx, value.c); break;
        case 'S': result = JS_NewInt32(ctx, value.s); break;
        case 'I': result = JS_NewInt32(ctx, value.i); break;
        case 'J': result = JS_NewBigInt64(ctx, value.j); break;
        case 'F': result = JS_NewFloat64(ctx, value.f); break;
        case 'D': result = JS_NewFloat64(ctx, value.d); break;
        default: result = n_jni_object(ctx, env, value.l); break;
    }
finished:
    if ((*env)->ExceptionCheck(env)) exception(ctx, env);
    (*env)->PopLocalFrame(env, NULL);
    return result;
}

static JSValue find_class(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    const char *name = argc ? JS_ToCString(ctx, argv[0]) : NULL;
    if (!name) return JS_ThrowTypeError(ctx, "findClass requires a JVM class name");
    JNIEnv *env = environment();
    jclass type = (*env)->FindClass(env, name);
    if (!type && app_loader && name[0] != '[') {
        (*env)->ExceptionClear(env);
        char *binary_name = strdup(name);
        if (!binary_name) { JS_FreeCString(ctx, name); return JS_ThrowOutOfMemory(ctx); }
        for (char *p = binary_name; *p; p++) if (*p == '/') *p = '.';
        jstring argument = (*env)->NewStringUTF(env, binary_name);
        free(binary_name);
        if (argument) {
            type = (jclass)(*env)->CallObjectMethod(env, app_loader, load_class, argument);
            (*env)->ExceptionCheck(env);
            (*env)->DeleteLocalRef(env, argument);
        }
    }
    JS_FreeCString(ctx, name);
    if (exception(ctx, env)) return JS_EXCEPTION;
    JSValue result = n_jni_object(ctx, env, type);
    (*env)->DeleteLocalRef(env, type);
    return result;
}

static JSValue bind_member(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    if (argc != 5) return JS_ThrowTypeError(ctx, "bind requires class, name, descriptor, kind, static");
    jclass type = n_jni_unwrap(ctx, argv[0]);
    if (!type) return JS_EXCEPTION;
    const char *name = JS_ToCString(ctx, argv[1]);
    const char *signature = JS_ToCString(ctx, argv[2]);
    const char *kind = JS_ToCString(ctx, argv[3]);
    JavaBinding *binding = calloc(1, sizeof(*binding));
    JSValue result = JS_EXCEPTION;
    JNIEnv *env = environment();
    if (!name || !signature || !kind) goto done;
    if (!binding) { JS_ThrowOutOfMemory(ctx); goto done; }
    binding->is_static = JS_ToBool(ctx, argv[4]);
    binding->is_field = !strcmp(kind, "field");
    binding->constructor = !strcmp(kind, "constructor");
    const char *at = signature;
    if (binding->is_field) binding->result = descriptor(&at, 0);
    else {
        if (strcmp(kind, "method") && !binding->constructor) goto invalid;
        if (*at++ != '(') goto invalid;
        while (*at && *at != ')') {
            if (binding->count == JNI_ARGUMENT_LIMIT) goto invalid;
            char argument_type = descriptor(&at, 0);
            if (!argument_type) goto invalid;
            binding->arguments[binding->count++] = argument_type;
        }
        if (*at++ != ')') goto invalid;
        binding->result = descriptor(&at, 1);
    }
    if (!binding->result || *at || (binding->constructor && (binding->result != 'V' || binding->is_static))) goto invalid;
    binding->type = (*env)->NewGlobalRef(env, type);
    if (exception(ctx, env)) goto done;
    if (binding->is_field) binding->field = binding->is_static ? (*env)->GetStaticFieldID(env, type, name, signature)
        : (*env)->GetFieldID(env, type, name, signature);
    else binding->method = binding->is_static ? (*env)->GetStaticMethodID(env, type, name, signature)
        : (*env)->GetMethodID(env, type, name, signature);
    if (exception(ctx, env)) goto done;
    JSValue holder = JS_NewObjectClass(ctx, binding_class);
    if (JS_IsException(holder)) goto done;
    JS_SetOpaque(holder, binding);
    binding = NULL;
    result = JS_NewCFunctionData(ctx, invoke_binding, 0, 0, 1, &holder);
    JS_FreeValue(ctx, holder);
    goto done;
invalid:
    JS_ThrowTypeError(ctx, "Invalid JVM member descriptor");
done:
    if (binding) { if (binding->type) (*env)->DeleteGlobalRef(env, binding->type); free(binding); }
    JS_FreeCString(ctx, name); JS_FreeCString(ctx, signature); JS_FreeCString(ctx, kind);
    return result;
}

static JSValue release_object(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    JavaObject *object = argc ? JS_GetOpaque2(ctx, argv[0], object_class) : NULL;
    if (!object) return JS_EXCEPTION;
    JNIEnv *env = environment();
    if (object->reference) (*env)->DeleteGlobalRef(env, object->reference);
    object->reference = NULL;
    return JS_UNDEFINED;
}

static JSValue collect(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    JS_RunGC(JS_GetRuntime(ctx));
    return JS_UNDEFINED;
}

/* These copies may contain keys. Volatile stores survive dead-store elimination. */
static void wipe_scratch(void *memory, size_t size) {
    volatile unsigned char *bytes = memory;
    while (size--) *bytes++ = 0;
}

/* Primitive regions cross JNI in bounded chunks. JS values are still converted
 * individually, preserving the public array API and its numeric semantics.
 * Region copies avoid pinning Java storage while JavaScript allocation may GC. */
static int primitive_array(JSContext *ctx, JNIEnv *env, jarray array,
                           JSValueConst source, JSValue result, uint32_t count,
                           char type, int reading) {
    enum { CHUNK = 1024 };
    switch (type) {
#define PRIMITIVE(letter, Name, ctype, member, make) \
        case letter: { \
            int status = -1; \
            jvalue value; \
            ctype buffer[CHUNK]; \
            for (uint32_t offset = 0; offset < count; offset += CHUNK) { \
                uint32_t size = count - offset < CHUNK ? count - offset : CHUNK; \
                if (reading) { \
                    (*env)->Get##Name##ArrayRegion(env, array, offset, size, buffer); \
                    if (exception(ctx, env)) goto cleanup##Name; \
                    for (uint32_t i = 0; i < size; i++) { \
                        JSValue item = make(ctx, buffer[i]); \
                        if (JS_IsException(item)) goto cleanup##Name; \
                        if (JS_SetPropertyUint32(ctx, result, offset + i, item) < 0) goto cleanup##Name; \
                    } \
                } else { \
                    for (uint32_t i = 0; i < size; i++) { \
                        JSValue item = JS_GetPropertyUint32(ctx, source, offset + i); \
                        if (JS_IsException(item)) goto cleanup##Name; \
                        int invalid = argument(ctx, env, type, item, &value); \
                        JS_FreeValue(ctx, item); \
                        if (invalid) goto cleanup##Name; \
                        buffer[i] = value.member; \
                    } \
                    (*env)->Set##Name##ArrayRegion(env, array, offset, size, buffer); \
                    if (exception(ctx, env)) goto cleanup##Name; \
                } \
            } \
            status = 1; \
        cleanup##Name: \
            wipe_scratch(buffer, (count < CHUNK ? count : CHUNK) * sizeof(ctype)); \
            if (!reading) wipe_scratch(&value, sizeof(value)); \
            return status; \
        }
        PRIMITIVE('Z', Boolean, jboolean, z, JS_NewBool)
        PRIMITIVE('B', Byte, jbyte, b, JS_NewInt32)
        PRIMITIVE('C', Char, jchar, c, JS_NewInt32)
        PRIMITIVE('S', Short, jshort, s, JS_NewInt32)
        PRIMITIVE('I', Int, jint, i, JS_NewInt32)
        PRIMITIVE('J', Long, jlong, j, JS_NewBigInt64)
        PRIMITIVE('F', Float, jfloat, f, JS_NewFloat64)
        PRIMITIVE('D', Double, jdouble, d, JS_NewFloat64)
#undef PRIMITIVE
        default: return 0;
    }
}

/* Arrays cross JNI as real Java arrays, including primitive and nested arrays. */
static JSValue array_operation(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv, int reading) {
    if (argc != 2) return JS_ThrowTypeError(ctx, "array/elements requires descriptor and value");
    const char *signature = JS_ToCString(ctx, argv[0]);
    if (!signature) return JS_EXCEPTION;
    const char *end = signature;
    if (descriptor(&end, 0) != '[' || *end) {
        JS_FreeCString(ctx, signature); return JS_ThrowTypeError(ctx, "Invalid array descriptor");
    }
    JNIEnv *env = environment();
    if ((*env)->PushLocalFrame(env, 32) < 0) { JS_FreeCString(ctx, signature); exception(ctx, env); return JS_EXCEPTION; }
    char type = signature[1];
    jarray array = NULL;
    JSValue result = JS_EXCEPTION;
    uint32_t count = 0;
    if (reading) {
        array = n_jni_unwrap(ctx, argv[1]);
        if (!array) goto done;
        jclass expected = (*env)->FindClass(env, signature);
        if (exception(ctx, env)) goto done;
        if (!(*env)->IsInstanceOf(env, array, expected)) { JS_ThrowTypeError(ctx, "Array descriptor does not match Java array"); goto done; }
        count = (*env)->GetArrayLength(env, array);
        result = JS_NewArray(ctx);
        if (JS_IsException(result)) goto done;
    } else {
        if (!JS_IsArray(ctx, argv[1])) { JS_ThrowTypeError(ctx, "Expected JavaScript array"); goto done; }
        JSValue size = JS_GetPropertyStr(ctx, argv[1], "length");
        int invalid = JS_ToUint32(ctx, &count, size);
        JS_FreeValue(ctx, size);
        if (invalid) goto done;
        if (count > 16777216) { JS_ThrowRangeError(ctx, "Java array is too large"); goto done; }
        switch (type) {
#define NEW(letter, Name) case letter: array = (*env)->New##Name##Array(env, count); break
            NEW('Z', Boolean); NEW('B', Byte); NEW('C', Char); NEW('S', Short);
            NEW('I', Int); NEW('J', Long); NEW('F', Float); NEW('D', Double);
#undef NEW
            default: {
                char *name = strdup(signature + (type == 'L' ? 2 : 1));
                if (!name) { JS_ThrowOutOfMemory(ctx); goto done; }
                if (type == 'L') name[strlen(name) - 1] = 0;
                jclass component = (*env)->FindClass(env, name);
                free(name);
                if (exception(ctx, env)) goto done;
                array = (*env)->NewObjectArray(env, count, component, NULL);
            }
        }
        if (exception(ctx, env)) goto done;
    }
    int primitive = primitive_array(ctx, env, array, argv[1], result, count, type, reading);
    if (primitive < 0) goto failed;
    if (!primitive) for (uint32_t i = 0; i < count; i++) {
        jvalue value = {0};
        JSValue item = reading ? JS_UNDEFINED : JS_GetPropertyUint32(ctx, argv[1], i);
        if (JS_IsException(item)) goto failed;
        if (!reading && argument(ctx, env, type, item, &value)) { JS_FreeValue(ctx, item); goto failed; }
        if (reading) {
            jobject object = (*env)->GetObjectArrayElement(env, array, i);
            item = n_jni_object(ctx, env, object);
            if (object) (*env)->DeleteLocalRef(env, object);
        } else {
            (*env)->SetObjectArrayElement(env, array, i, value.l);
            if (JS_IsString(item) && value.l) (*env)->DeleteLocalRef(env, value.l);
        }
        if (exception(ctx, env) || JS_IsException(item)) { JS_FreeValue(ctx, item); goto failed; }
        if (reading) {
            if (JS_SetPropertyUint32(ctx, result, i, item) < 0) goto failed;
        } else JS_FreeValue(ctx, item);
    }
    if (!reading) result = n_jni_object(ctx, env, array);
    goto done;
failed:
    JS_FreeValue(ctx, result); result = JS_EXCEPTION;
done:
    (*env)->PopLocalFrame(env, NULL);
    JS_FreeCString(ctx, signature);
    return result;
}

static JSValue add_callback(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    if (argc != 1 || !JS_IsFunction(ctx, argv[0])) return JS_ThrowTypeError(ctx, "callback requires a function");
    JavaCallback *callback = calloc(1, sizeof(*callback));
    if (!callback) return JS_ThrowOutOfMemory(ctx);
    callback->id = atomic_fetch_add(&next_callback, 1);
    callback->function = JS_DupValue(ctx, argv[0]);
    callback->next = java_callbacks;
    java_callbacks = callback;
    return JS_NewBigInt64(ctx, callback->id);
}

static JSValue release_callback(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    int64_t id;
    if (argc != 1 || JS_ToBigInt64(ctx, &id, argv[0])) return JS_EXCEPTION;
    for (JavaCallback **at = &java_callbacks; *at; at = &(*at)->next) {
        if ((*at)->id != id) continue;
        JavaCallback *found = *at;
        *at = found->next;
        JS_FreeValue(ctx, found->function);
        free(found);
        break;
    }
    return JS_UNDEFINED;
}

static void throw_java(JNIEnv *env, const char *message) {
    jclass error = (*env)->FindClass(env, "java/lang/IllegalStateException");
    if (error) { (*env)->ThrowNew(env, error, message); (*env)->DeleteLocalRef(env, error); }
}

static JSValue callback_argument(JSContext *ctx, JNIEnv *env, jobject object) {
    if (!object) return JS_NULL;
    JSValue value;
    if ((*env)->IsInstanceOf(env, object, boolean_type)) value = JS_NewBool(ctx, (*env)->CallBooleanMethod(env, object, boolean_value));
    else if ((*env)->IsInstanceOf(env, object, long_type)) value = JS_NewBigInt64(ctx, (*env)->CallLongMethod(env, object, long_value));
    else if ((*env)->IsInstanceOf(env, object, character_type)) value = JS_NewInt32(ctx, (*env)->CallCharMethod(env, object, character_value));
    else if ((*env)->IsInstanceOf(env, object, number_type)) value = JS_NewFloat64(ctx, (*env)->CallDoubleMethod(env, object, number_value));
    else return n_jni_object(ctx, env, object);
    if (exception(ctx, env)) { JS_FreeValue(ctx, value); return JS_EXCEPTION; }
    return value;
}

JNIEXPORT jobject JNICALL Java_org_nicotine_runtime_Bridge_dispatch(JNIEnv *env, jclass type, jlong id, jstring name, jobjectArray arguments) {
    /* Check thread ownership before reading any QuickJS state or callback list. */
    if (!n_thread_equal(n_thread_self(), java_owner)) { throw_java(env, "JNI callback must run on the engine owner thread"); return NULL; }
    if (!java_context) { throw_java(env, "Nicotine engine is closed"); return NULL; }
    JavaCallback *callback = java_callbacks;
    while (callback && callback->id != id) callback = callback->next;
    if (!callback) { throw_java(env, "JNI callback has been released"); return NULL; }
    JSContext *ctx = java_context;
    jsize count = arguments ? (*env)->GetArrayLength(env, arguments) : 0;
    if (count > JNI_ARGUMENT_LIMIT) { throw_java(env, "Too many callback arguments"); return NULL; }
    JSValue values[JNI_ARGUMENT_LIMIT + 1];
    values[0] = name ? js_string(ctx, env, name) : JS_NULL;
    for (jsize i = 0; i < count; i++) {
        jobject object = (*env)->GetObjectArrayElement(env, arguments, i);
        values[i + 1] = callback_argument(ctx, env, object);
        if (object) (*env)->DeleteLocalRef(env, object);
    }
    JSValue function = JS_DupValue(ctx, callback->function);
    JSValue result = JS_Call(ctx, function, JS_UNDEFINED, count + 1, values);
    JS_FreeValue(ctx, function);
    for (jsize i = 0; i <= count; i++) JS_FreeValue(ctx, values[i]);
    jobject answer = NULL;
    if (JS_IsException(result)) {
        JSValue error = JS_GetException(ctx);
        const char *message = JS_ToCString(ctx, error);
        throw_java(env, message ? message : "JavaScript callback failed");
        JS_FreeCString(ctx, message); JS_FreeValue(ctx, error);
    } else if (JS_IsString(result)) answer = java_string(ctx, env, result);
    else if (JS_IsBool(result)) answer = (*env)->CallStaticObjectMethod(env, boolean_type, box_boolean, JS_ToBool(ctx, result));
    else if (JS_IsBigInt(ctx, result)) {
        int64_t value; JS_ToBigInt64(ctx, &value, result);
        answer = (*env)->CallStaticObjectMethod(env, long_type, box_long, (jlong)value);
    } else if (JS_IsNumber(result)) {
        double value; JS_ToFloat64(ctx, &value, result);
        answer = (*env)->CallStaticObjectMethod(env, double_type, box_double, value);
    } else if (!JS_IsNull(result) && !JS_IsUndefined(result)) {
        jobject object = n_jni_unwrap(ctx, result);
        if (object) answer = (*env)->NewLocalRef(env, object);
        else { JSValue error = JS_GetException(ctx); JS_FreeValue(ctx, error); throw_java(env, "Callback returned an unsupported Java value"); }
    }
    JS_FreeValue(ctx, result);
    return answer;
}

static jclass retain_class(JNIEnv *env, const char *name) {
    jclass local = (*env)->FindClass(env, name);
    if (!local) return NULL;
    jclass result = (*env)->NewGlobalRef(env, local);
    (*env)->DeleteLocalRef(env, local);
    return result;
}

int n_jni_active(void) { return java_context != NULL; }
jobject n_jni_loader(void) { return app_loader; }

/* The parent joins its children before releasing this global reference. */
void n_jni_inherit_loader(JNIEnv *env, jobject loader) {
    if (!loader) return;
    jclass type = (*env)->GetObjectClass(env, loader);
    if (!type) return;
    load_class = (*env)->GetMethodID(env, type, "loadClass", "(Ljava/lang/String;)Ljava/lang/Class;");
    if (load_class) app_loader = loader;
    (*env)->DeleteLocalRef(env, type);
}

int n_jni_install(JSContext *ctx, JNIEnv *env, jobject host) {
    JavaVM *machine = NULL;
    if ((*env)->GetJavaVM(env, &machine) != JNI_OK) return -1;
    atomic_store(&vm, machine);
    java_context = ctx;
    java_owner = n_thread_self();
    if (host && !app_loader) {
        jclass host_type = (*env)->GetObjectClass(env, host);
        jclass class_type = (*env)->FindClass(env, "java/lang/Class");
        jmethodID get_loader = class_type ? (*env)->GetMethodID(env, class_type, "getClassLoader", "()Ljava/lang/ClassLoader;") : NULL;
        jobject loader = get_loader ? (*env)->CallObjectMethod(env, host_type, get_loader) : NULL;
        int loader_error = (*env)->ExceptionCheck(env);
        if (loader && !loader_error) {
            jclass loader_type = (*env)->FindClass(env, "java/lang/ClassLoader");
            load_class = loader_type ? (*env)->GetMethodID(env, loader_type, "loadClass", "(Ljava/lang/String;)Ljava/lang/Class;") : NULL;
            if (load_class) { app_loader = (*env)->NewGlobalRef(env, loader); owns_app_loader = 1; }
            if (loader_type) (*env)->DeleteLocalRef(env, loader_type);
            (*env)->DeleteLocalRef(env, loader);
        }
        if (class_type) (*env)->DeleteLocalRef(env, class_type);
        if (host_type) (*env)->DeleteLocalRef(env, host_type);
        if (exception(ctx, env)) return -1;
    }
    JS_NewClassID(&object_class);
    JS_NewClassID(&binding_class);
    JSClassDef object_definition = {.class_name = "JavaObject", .finalizer = object_finalizer};
    JSClassDef binding_definition = {.class_name = "JavaBinding", .finalizer = binding_finalizer};
    if (JS_NewClass(JS_GetRuntime(ctx), object_class, &object_definition) < 0 ||
        JS_NewClass(JS_GetRuntime(ctx), binding_class, &binding_definition) < 0) return -1;
    string_type = retain_class(env, "java/lang/String");
    boolean_type = retain_class(env, "java/lang/Boolean");
    long_type = retain_class(env, "java/lang/Long");
    double_type = retain_class(env, "java/lang/Double");
    number_type = retain_class(env, "java/lang/Number");
    character_type = retain_class(env, "java/lang/Character");
    if (exception(ctx, env)) return -1;
    boolean_value = (*env)->GetMethodID(env, boolean_type, "booleanValue", "()Z");
    long_value = (*env)->GetMethodID(env, long_type, "longValue", "()J");
    number_value = (*env)->GetMethodID(env, number_type, "doubleValue", "()D");
    character_value = (*env)->GetMethodID(env, character_type, "charValue", "()C");
    box_boolean = (*env)->GetStaticMethodID(env, boolean_type, "valueOf", "(Z)Ljava/lang/Boolean;");
    box_long = (*env)->GetStaticMethodID(env, long_type, "valueOf", "(J)Ljava/lang/Long;");
    box_double = (*env)->GetStaticMethodID(env, double_type, "valueOf", "(D)Ljava/lang/Double;");
    if (exception(ctx, env)) return -1;
    JSValue api = JS_NewObject(ctx);
#define ADD(name, function, count) JS_SetPropertyStr(ctx, api, name, JS_NewCFunction(ctx, function, name, count))
    ADD("findClass", find_class, 1); ADD("bind", bind_member, 5);
    ADD("release", release_object, 1); ADD("collect", collect, 0);
    ADD("callback", add_callback, 1); ADD("releaseCallback", release_callback, 1);
#undef ADD
    n_worker_install(ctx, api);
    JS_SetPropertyStr(ctx, api, "array", JS_NewCFunctionMagic(ctx, array_operation, "array", 2, JS_CFUNC_generic_magic, 0));
    JS_SetPropertyStr(ctx, api, "elements", JS_NewCFunctionMagic(ctx, array_operation, "elements", 2, JS_CFUNC_generic_magic, 1));
    JS_SetPropertyStr(ctx, api, "host", n_jni_object(ctx, env, host));
    JSValue global = JS_GetGlobalObject(ctx);
    JS_SetPropertyStr(ctx, global, "__jni", api);
    JS_FreeValue(ctx, global);
    return 0;
}

void n_jni_close(JSContext *ctx) {
    n_worker_close();
    JNIEnv *env = environment();
    /* Retire async Java registrations before callback tokens become invalid.
       Executor tasks already posted to the owner will then become no-ops. */
    jclass bridge = env ? (*env)->FindClass(env, "org/nicotine/runtime/Bridge") : NULL;
    jmethodID unregister_async = bridge ? (*env)->GetStaticMethodID(env, bridge, "unregisterAsync", "(J)V") : NULL;
    if (env && (*env)->ExceptionCheck(env)) { (*env)->ExceptionDescribe(env); (*env)->ExceptionClear(env); }
    while (java_callbacks) {
        JavaCallback *callback = java_callbacks;
        java_callbacks = callback->next;
        if (unregister_async) {
            (*env)->CallStaticVoidMethod(env, bridge, unregister_async, (jlong)callback->id);
            if ((*env)->ExceptionCheck(env)) {
                (*env)->ExceptionDescribe(env); (*env)->ExceptionClear(env); unregister_async = NULL;
            }
        }
        JS_FreeValue(ctx, callback->function); free(callback);
    }
    if (bridge) (*env)->DeleteLocalRef(env, bridge);
    jclass *classes[] = {&string_type, &boolean_type, &long_type, &double_type, &number_type, &character_type};
    for (unsigned i = 0; i < sizeof(classes) / sizeof(classes[0]); i++) {
        if (*classes[i]) (*env)->DeleteGlobalRef(env, *classes[i]);
        *classes[i] = NULL;
    }
    if (owns_app_loader) {
        if (app_loader) (*env)->DeleteGlobalRef(env, app_loader);
    }
    app_loader = NULL; load_class = NULL; owns_app_loader = 0;
    java_context = NULL;
}

JNIEXPORT void JNICALL Java_org_nicotine_runtime_Bridge_start(JNIEnv *env, jclass type, jstring bundle, jobject host) {
    int inactive = 0;
    if (!atomic_compare_exchange_strong(&main_engine_active, &inactive, 1)) {
        throw_java(env, "A Nicotine engine is already running"); return;
    }
    const char *path = (*env)->GetStringUTFChars(env, bundle, NULL);
    if (!path) { atomic_store(&main_engine_active, 0); return; }
    int status = n_runtime_start(path, env, host);
    (*env)->ReleaseStringUTFChars(env, bundle, path);
    if (status) { atomic_store(&main_engine_active, 0); throw_java(env, "Nicotine startup failed; see runtime diagnostics"); }
}

JNIEXPORT void JNICALL Java_org_nicotine_runtime_Bridge_stop(JNIEnv *env, jclass type) {
    if (!n_thread_equal(n_thread_self(), java_owner)) { throw_java(env, "Engine shutdown must run on its owner thread"); return; }
    if (!n_runtime_stop()) atomic_store(&main_engine_active, 0);
}

JNIEXPORT void JNICALL Java_org_nicotine_runtime_Bridge_pump(JNIEnv *env, jclass type) {
    if (!n_thread_equal(n_thread_self(), java_owner)) { throw_java(env, "Engine jobs must run on its owner thread"); return; }
    if (n_runtime_jobs()) throw_java(env, "JavaScript job failed; see runtime diagnostics");
}
