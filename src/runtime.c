/* QuickJS + libffi host. GUI modules remain outside the runtime. */
#include "quickjs.h"
#include "runtime-assets.h"
#include "platform.h"
#ifdef NICOTINE_EMBEDDED
#include "embedded.h"
#endif
#include "bundle_signature.h"
#ifdef NICOTINE_JNI
#include "jni.h"
#endif
#include "tinf.h"
#include <ffi.h>
#include <stdatomic.h>
#include <stdint.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef __ANDROID__
#include <android/log.h>
#endif

#ifdef VOID
#undef VOID
#endif

#define MAX_ARGS 32
#define NICOTINE_RUNTIME_VERSION "0.1.10"
#define MAX_STRUCT_BYTES 256
#define MAX_STRUCT_NODES 64
typedef enum { VOID, I32, U32, I64, U64, PTR, STR, F32, F64, I8, U8, STRUCT } Type;
typedef struct StructType {
    ffi_type type;
    ffi_type *fields[MAX_ARGS + 1];
    struct StructType *next;
} StructType;
typedef union { int8_t i8; unsigned char structure[MAX_STRUCT_BYTES]; uint8_t u8; int32_t i32; uint32_t u32; int64_t i64; uint64_t u64; void *ptr; float f32; double f64; ffi_arg word; } Slot;
typedef struct Binding {
    ffi_cif cif; ffi_type *types[MAX_ARGS]; Type args[MAX_ARGS], result;
    StructType *structures; unsigned structure_count;
    unsigned count; void *address; struct Binding *next;
} Binding;
typedef struct Callback {
    Binding binding; ffi_closure *closure; void *code; JSValue fn;
    struct Callback *next;
} Callback;
typedef struct Library { void *handle; struct Library *next; } Library;
static JSClassID pointer_class, number_class;
static JSContext *context;
static NThreadId owner;
static Binding *bindings;
static Callback *callbacks;
static Library *libraries;
static JSValue callback_error;
static _Atomic int foreign_callback;
/* Owner-thread nesting, including native calls that run a nested event loop. */
static unsigned execution_depth;

static JSValue host_async_context_get(JSContext *ctx, JSValueConst this_val,
                                      int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_GetAsyncContext(ctx);
}
static JSValue host_async_context_set(JSContext *ctx, JSValueConst this_val,
                                      int argc, JSValueConst *argv) {
    (void)this_val;
    JS_SetAsyncContext(ctx, argc ? argv[0] : JS_UNDEFINED);
    return JS_UNDEFINED;
}

/* For callbacks whose arguments and return value are ignored. */
static void noop_callback(void) {}

static JSValue pointer(JSContext *ctx, void *p) {
    if (!p) return JS_NULL;
    JSValue obj = JS_NewObjectClass(ctx,pointer_class);
    if (!JS_IsException(obj)) JS_SetOpaque(obj,p);
    return obj;
}
static Type parse_type(JSContext *ctx, JSValueConst v) {
    if (JS_IsArray(ctx,v)) return STRUCT;
    const char *s = JS_ToCString(ctx,v);
    static const char *names[] = {"void","i32","u32","i64","u64","ptr","str","f32","f64","i8","u8"};
    int found = -1;
    if (s) { for (int i=0;i<11;i++) if (!strcmp(names[i],s)) found=i; JS_FreeCString(ctx,s); }
    return (Type)found;
}
static ffi_type *ffi_for(Type type) {
    switch(type) {
      case VOID:return &ffi_type_void; case I32:return &ffi_type_sint32;
      case U32:return &ffi_type_uint32; case I64:return &ffi_type_sint64;
      case U64:return &ffi_type_uint64; case PTR:case STR:return &ffi_type_pointer;
      case I8:return &ffi_type_sint8; case U8:return &ffi_type_uint8;
      case F32:return &ffi_type_float; case F64:return &ffi_type_double;
      default:return NULL;
    }
}
static void free_structures(Binding *binding) {
    while (binding->structures) {
        StructType *node = binding->structures;
        binding->structures = node->next;
        free(node);
    }
}
/* libffi owns ABI layout decisions; descriptors contain fields, never offsets.
 * Bound depth/node/byte counts also reject cyclic or pathological descriptors. */
static ffi_type *descriptor(JSContext *ctx, Binding *binding, JSValueConst value, unsigned depth) {
    Type type = parse_type(ctx,value);
    if (type != STRUCT) return ffi_for(type);
    if (depth >= 8 || binding->structure_count >= MAX_STRUCT_NODES) return NULL;
    JSValue length = JS_GetPropertyStr(ctx,value,"length");
    uint32_t count;
    int rc = JS_ToUint32(ctx,&count,length);
    JS_FreeValue(ctx,length);
    if (rc || !count || count > MAX_ARGS) return NULL;
    StructType *node = calloc(1,sizeof(*node));
    if (!node) return NULL;
    node->next = binding->structures;
    binding->structures = node;
    binding->structure_count++;
    node->type.type = FFI_TYPE_STRUCT;
    node->type.elements = node->fields;
    for (unsigned i=0;i<count;i++) {
        JSValue field = JS_GetPropertyUint32(ctx,value,i);
        Type field_type = parse_type(ctx,field);
        node->fields[i] = descriptor(ctx,binding,field,depth+1);
        JS_FreeValue(ctx,field);
        if (!node->fields[i] || field_type == VOID || field_type == STR) return NULL;
    }
    if (ffi_get_struct_offsets(FFI_DEFAULT_ABI,&node->type,NULL) != FFI_OK ||
        node->type.size > MAX_STRUCT_BYTES) return NULL;
    return &node->type;
}
static int signature(JSContext *ctx, Binding *b, JSValueConst ret, JSValueConst types, int fixed) {
    b->result = parse_type(ctx,ret);
    ffi_type *result = descriptor(ctx,b,ret,0);
    if (!result || !JS_IsArray(ctx,types)) goto bad;
    JSValue length=JS_GetPropertyStr(ctx,types,"length");
    uint32_t n; int rc=JS_ToUint32(ctx,&n,length); JS_FreeValue(ctx,length);
    if (rc || n>MAX_ARGS) goto bad;
    b->count=n;
    for (unsigned i=0;i<n;i++) {
        JSValue v=JS_GetPropertyUint32(ctx,types,i);
        b->args[i]=parse_type(ctx,v);
        b->types[i]=descriptor(ctx,b,v,0);
        JS_FreeValue(ctx,v);
        if (!b->types[i] || b->args[i]==VOID) goto bad;
    }
    if (fixed > (int)n) goto bad;
    ffi_status status = fixed < 0 ? ffi_prep_cif(&b->cif,FFI_DEFAULT_ABI,n,result,b->types)
        : ffi_prep_cif_var(&b->cif,FFI_DEFAULT_ABI,(unsigned)fixed,n,result,b->types);
    if (status != FFI_OK) goto bad;
    return 0;
bad:
    free_structures(b);
    JS_ThrowTypeError(ctx,"Invalid native signature (32 arguments, 256-byte structures, depth 8)");
    return -1;
}
static int to_slot(JSContext *ctx, Type type, ffi_type *layout, JSValueConst v, Slot *out, const char **string) {
    switch(type) {
      case VOID:return 0;
      case I8:case U8: {
        int32_t value;
        if (JS_ToInt32(ctx,&value,v)) return -1;
        out->u8=(uint8_t)value;
        return 0;
      }
      case STRUCT: {
        size_t size;
        uint8_t *bytes=JS_GetArrayBuffer(ctx,&size,v);
        if (!bytes) return -1;
        if (size != layout->size) {
            JS_ThrowTypeError(ctx,"Structure buffer must match native layout size (%zu)",layout->size);
            return -1;
        }
        memcpy(out->structure,bytes,size);
        return 0;
      }
      case I32:return JS_ToInt32(ctx,&out->i32,v);
      case U32:return JS_ToUint32(ctx,&out->u32,v);
      case I64:case U64:return JS_ToBigInt64(ctx,&out->i64,v);
      case F64:return JS_ToFloat64(ctx,&out->f64,v);
      case F32: { double d; if (JS_ToFloat64(ctx,&d,v)) return -1; out->f32=(float)d; return 0; }
      case STR:
        if (JS_IsNull(v)) { out->ptr=NULL; return 0; }
        *string=JS_ToCString(ctx,v); out->ptr=(void*)*string; return *string?0:-1;
      case PTR:
        if (JS_IsUndefined(v)) { out->ptr=(void *)noop_callback; return 0; }
        if (JS_IsNull(v)) { out->ptr=NULL; return 0; }
        if ((out->ptr=JS_GetOpaque(v,pointer_class))) return 0;
        { size_t n; out->ptr=JS_GetArrayBuffer(ctx,&n,v); if (out->ptr) return 0; }
        return -1;
      default:return -1;
    }
}
static void number_finalizer(JSRuntime *rt, JSValue value) {
    js_free_rt(rt, JS_GetOpaque(value, number_class));
}
/* Explicit numeric casts own native storage before a thunk sees them. */
static JSValue host_prepare(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    if (argc != 2) return JS_ThrowTypeError(ctx, "prepare requires a numeric type and value");
    Type type = parse_type(ctx, argv[0]);
    switch (type) {
      case I8: case U8: case I32: case U32: case I64: case U64: case F32: case F64: break;
      default: return JS_ThrowTypeError(ctx, "Expected a native numeric type");
    }
    Slot converted = {0}; const char *unused = NULL;
    if (to_slot(ctx, type, ffi_for(type), argv[1], &converted, &unused)) return JS_EXCEPTION;
    JSValue object = JS_NewObjectClass(ctx, number_class);
    if (JS_IsException(object)) return object;
    /* Scalars occupy at most eight bytes; keep alignment and upper bytes valid
     * for libffi backends that load a whole machine word for small integers. */
    uint64_t *storage = js_malloc(ctx, sizeof(*storage));
    if (!storage) { JS_FreeValue(ctx, object); return JS_EXCEPTION; }
    memcpy(storage, &converted, sizeof(*storage));
    JS_SetOpaque(object, storage);
    return object;
}
static JSValue from_slot(JSContext *ctx, Type type, ffi_type *layout, const void *p) {
    switch(type) {
      case VOID:return JS_UNDEFINED;
      case I8:return JS_NewInt32(ctx,*(const int8_t*)p);
      case U8:return JS_NewUint32(ctx,*(const uint8_t*)p);
      case STRUCT:return JS_NewArrayBufferCopy(ctx,p,layout->size);
      case I32:return JS_NewInt32(ctx,*(const int32_t*)p);
      case U32:return JS_NewUint32(ctx,*(const uint32_t*)p);
      case I64:return JS_NewBigInt64(ctx,*(const int64_t*)p);
      case U64:return JS_NewBigUint64(ctx,*(const uint64_t*)p);
      case F32:return __JS_NewFloat64(ctx,*(const float*)p);
      case F64:return __JS_NewFloat64(ctx,*(const double*)p);
      case PTR:return pointer(ctx,*(void*const*)p);
      case STR:{ const char *s=*(char*const*)p; return s?JS_NewString(ctx,s):JS_NULL; }
      default:return JS_UNDEFINED;
    }
}
static JSValue invoke(JSContext *ctx, JSValueConst self,int argc,JSValueConst *argv,int magic,JSValue *data) {
    Binding *b=JS_GetOpaque(data[0],pointer_class);
    if (!b || argc!=(int)b->count) return JS_ThrowTypeError(ctx,"Native argument count mismatch");
    Slot slots[MAX_ARGS]={{0}}, result={0}; void *values[MAX_ARGS]; const char *strings[MAX_ARGS]={0};
    int failed=0;
    for(unsigned i=0;i<b->count;i++) {
        void *prepared = JS_GetOpaque(argv[i], number_class);
        if (prepared) { values[i] = prepared; continue; }
        values[i]=&slots[i];
        if(to_slot(ctx,b->args[i],b->types[i],argv[i],&slots[i],&strings[i])) { failed=1; break; }
    }
    if(!failed) ffi_call(&b->cif,FFI_FN(b->address),&result,values);
    for(unsigned i=0;i<b->count;i++) if(strings[i]) JS_FreeCString(ctx,strings[i]);
    if(failed) return JS_EXCEPTION;
    if(!JS_IsUndefined(callback_error)) { JSValue e=callback_error;callback_error=JS_UNDEFINED;return JS_Throw(ctx,e); }
    if(atomic_exchange(&foreign_callback,0)) return JS_ThrowInternalError(ctx,"Native callback arrived on a foreign thread");
    return from_slot(ctx,b->result,b->cif.rtype,&result);
}
static JSValue host_open(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv) {
    if(argc!=1) return JS_ThrowTypeError(ctx,"library(path) requires a path");
    const char *path = JS_IsNull(argv[0]) ? NULL : JS_ToCString(ctx, argv[0]);
    if (!path && !JS_IsNull(argv[0])) return JS_EXCEPTION;
    void *handle=n_library_open(path); if (path) JS_FreeCString(ctx,path);
    if(!handle) return JS_ThrowReferenceError(ctx,"Cannot load library: %s",n_library_error());
    Library *l=calloc(1,sizeof(*l)); if(!l) { n_library_close(handle);return JS_ThrowOutOfMemory(ctx); }
    l->handle=handle;l->next=libraries;libraries=l; return pointer(ctx,handle);
}
static JSValue host_symbol(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv) {
    if(argc!=2) return JS_ThrowTypeError(ctx,"symbol requires library and name");
    void *handle=JS_GetOpaque2(ctx,argv[0],pointer_class);if(!handle) return JS_EXCEPTION;
    const char *name=JS_ToCString(ctx,argv[1]);if(!name) return JS_EXCEPTION;
    void *address=n_library_symbol(handle,name);const char *error=address?NULL:n_library_error();
    JS_FreeCString(ctx,name);
    if(error) return JS_ThrowReferenceError(ctx,"Cannot resolve symbol: %s",error);
    return pointer(ctx,address);
}
static JSValue host_bind(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv) {
    if(argc!=3 && argc!=4) return JS_ThrowTypeError(ctx,"bind requires address and signature");
    int32_t fixed = -1;
    if(argc==4 && !JS_IsNull(argv[3]) && JS_ToInt32(ctx,&fixed,argv[3])) return JS_EXCEPTION;
    Binding *b=calloc(1,sizeof(*b)); if(!b) return JS_ThrowOutOfMemory(ctx);
    b->address=JS_GetOpaque2(ctx,argv[0],pointer_class);
    if(!b->address || signature(ctx,b,argv[1],argv[2],fixed)) { free(b);return JS_EXCEPTION; }
    b->next=bindings;bindings=b;
    JSValue data=pointer(ctx,b), fn=JS_NewCFunctionData(ctx,invoke,b->count,0,1,&data);
    JS_FreeValue(ctx,data);return fn;
}
static void dispatch_callback(ffi_cif *cif,void *result,void **args,void *opaque) {
    Callback *cb=opaque; Binding *b=&cb->binding;
    if(b->result!=VOID) memset(result,0,cif->rtype->size<sizeof(ffi_arg)?sizeof(ffi_arg):cif->rtype->size);
    if(!n_thread_equal(n_thread_self(),owner)) { atomic_store(&foreign_callback,1);return; }
    execution_depth++;
    JSValue values[MAX_ARGS];
    for(unsigned i=0;i<b->count;i++) values[i]=from_slot(context,b->args[i],b->types[i],args[i]);
    JSValue value=JS_Call(context,cb->fn,JS_UNDEFINED,b->count,values);
    for(unsigned i=0;i<b->count;i++) JS_FreeValue(context,values[i]);
    if(!JS_IsException(value) && b->result!=VOID) {
        Slot slot={0};const char *s=NULL;
        if(to_slot(context,b->result,b->cif.rtype,value,&slot,&s)) { JS_FreeValue(context,value);value=JS_EXCEPTION; }
        else {
            if(b->result==I8) *(ffi_sarg*)result=slot.i8;
            else if(b->result==U8) *(ffi_arg*)result=slot.u8;
            else if(b->result==I32) *(ffi_sarg*)result=slot.i32;
            else if(b->result==U32) *(ffi_arg*)result=slot.u32;
            else memcpy(result,&slot,cif->rtype->size);
        }
    }
    if(JS_IsException(value)) {
        JSValue e=JS_GetException(context);
        if(JS_IsUndefined(callback_error)) callback_error=e; else JS_FreeValue(context,e);
    }
    JS_FreeValue(context,value);
    execution_depth--;
}
static JSValue host_callback(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv) {
    if(!argc) return pointer(ctx,(void *)noop_callback);
    if(argc!=3 || !JS_IsFunction(ctx,argv[2])) return JS_ThrowTypeError(ctx,"callback(result, types, function)");
    Callback *cb=calloc(1,sizeof(*cb)); if(!cb) return JS_ThrowOutOfMemory(ctx);
    if(signature(ctx,&cb->binding,argv[0],argv[1],-1)) {free(cb);return JS_EXCEPTION;}
    if(cb->binding.result==STR) {free_structures(&cb->binding);free(cb);return JS_ThrowTypeError(ctx,"String callback results need explicit native storage");}
    cb->closure=ffi_closure_alloc(sizeof(ffi_closure),&cb->code);
    if(!cb->closure) {free_structures(&cb->binding);free(cb);return JS_ThrowOutOfMemory(ctx);}
    if(ffi_prep_closure_loc(cb->closure,&cb->binding.cif,dispatch_callback,cb,cb->code)!=FFI_OK) {
        ffi_closure_free(cb->closure);free_structures(&cb->binding);free(cb);return JS_ThrowInternalError(ctx,"Cannot create native callback");
    }
    cb->fn=JS_DupValue(ctx,argv[2]);cb->next=callbacks;callbacks=cb;return pointer(ctx,cb->code);
}
/* Addresses are explicit ABI values, not ownership transfers. The app must
 * keep backing buffers alive while native code retains their addresses. */
static JSValue host_address(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv) {
    Slot slot={0}; const char *unused=NULL;
    if (argc!=1) return JS_ThrowTypeError(ctx,"address requires a pointer or buffer");
    if (to_slot(ctx,PTR,&ffi_type_pointer,argv[0],&slot,&unused)) return JS_EXCEPTION;
    return JS_NewBigUint64(ctx,(uintptr_t)slot.ptr);
}
static JSValue host_pointer(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv) {
    int64_t address;
    if (argc!=1 || !JS_IsBigInt(ctx,argv[0])) return JS_ThrowTypeError(ctx,"pointer requires a BigInt address");
    if (JS_ToBigInt64(ctx,&address,argv[0])) return JS_EXCEPTION;
    if (sizeof(void*)<8 && (uint64_t)address>UINTPTR_MAX)
        return JS_ThrowRangeError(ctx,"Address exceeds native pointer width");
    return pointer(ctx,(void*)(uintptr_t)address);
}
static JSValue host_is_pointer(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv) {
    return JS_NewBool(ctx,argc && JS_GetOpaque(argv[0],pointer_class)!=NULL);
}
static JSValue host_is_null(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv) {
    return JS_NewBool(ctx,argc && JS_IsNull(argv[0]));
}
static JSValue host_is_float64(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv) {
    return JS_NewBool(ctx,argc && JS_VALUE_GET_NORM_TAG(argv[0])==JS_TAG_FLOAT64);
}
static int pump(JSContext *ctx) {
    JSContext *jobctx;int rc;
    execution_depth++;
    while((rc=JS_ExecutePendingJob(JS_GetRuntime(ctx),&jobctx))>0) {}
    execution_depth--;
    return rc;
}
static JSValue host_pump(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv) {
    return pump(ctx)<0?JS_EXCEPTION:JS_UNDEFINED;
}
static void report_error(JSContext *ctx,JSValueConst e) {
    const char *s=JS_ToCString(ctx,e);
#ifdef __ANDROID__
    __android_log_write(ANDROID_LOG_ERROR, "Nicotine", s ? s : "exception");
#endif
    fprintf(stderr,"nicotine: %s\n",s?s:"exception");JS_FreeCString(ctx,s);
    JSValue stack=JS_GetPropertyStr(ctx,e,"stack");
    if(!JS_IsUndefined(stack)) {
        s=JS_ToCString(ctx,stack);
        if(s) {
            fprintf(stderr,"%s\n",s);
#ifdef __ANDROID__
            __android_log_write(ANDROID_LOG_ERROR, "Nicotine", s);
#endif
        }
        JS_FreeCString(ctx,s);
    }
    JS_FreeValue(ctx,stack);
}
static uint64_t little64(const unsigned char *p) {
    uint64_t v=0;for(int i=7;i>=0;i--)v=(v<<8)|p[i];return v;
}
static unsigned int little32(const unsigned char *p) {
    return (unsigned int)p[0] | (unsigned int)p[1] << 8 | (unsigned int)p[2] << 16 | (unsigned int)p[3] << 24;
}
typedef struct {
    unsigned char *bytes;
    size_t length, boot_offset, boot_length;
    char digest[65];
} Archive;

/* tinf uses unsigned int lengths. A DEFLATE match emits at most 258 bytes
 * from two or more bits, so one compressed byte cannot expand beyond 1032. */
static int valid_inflate_lengths(uint64_t stored, uint64_t expanded) {
    return stored >= 6 && stored <= UINT_MAX && expanded <= UINT_MAX &&
        expanded < SIZE_MAX && expanded <= stored * UINT64_C(1032);
}

/* The only native bundle policy: inflate the stream and execute its first file.
 * contentLength includes the JSON metadata and file bytes, excluding the header. */
static int read_archive(const char *path, Archive *archive) {
    FILE *file = n_file_open(path, "rb");
    if (!file) return 0;
    unsigned char footer[56];
    int failed = fseek(file, 0, SEEK_END);
    long end = failed ? -1 : ftell(file);
    if (end < 56 || fseek(file, end - 56, SEEK_SET) || fread(footer, 1, 56, file) != 56 ||
        memcmp(footer + 48, "NICOPK05", 8)) { fclose(file); return 0; }
    uint64_t stored = little64(footer), expanded = little64(footer + 8);
    if (!valid_inflate_lengths(stored, expanded) || expanded < 8 ||
        stored > SIZE_MAX - 56 || stored >= (uint64_t)end - 56) {
        fclose(file); return -1;
    }
    unsigned char block[N_BUNDLE_SIGNATURE_SIZE];
    int signed_bundle = stored + 56 + sizeof(block) <= (uint64_t)end &&
        !fseek(file, end - 56 - (long)stored - sizeof(block), SEEK_SET) &&
        fread(block, 1, sizeof(block), file) == sizeof(block) && !memcmp(block, "NICSIG01", 8);
    unsigned char *packed = malloc((size_t)stored + 56), *bytes = NULL;
    failed = !packed || fseek(file, end - 56 - (long)stored, SEEK_SET) ||
        fread(packed, 1, stored, file) != stored;
    fclose(file);
    if (!failed) {
        memcpy(packed + stored, footer, 56);
#ifdef NICOTINE_DEVELOPMENT
        if (signed_bundle) failed = !n_bundle_verify(packed, stored + 56, block);
#else
        failed = !signed_bundle || !n_bundle_verify(packed, stored + 56, block);
#endif
        if (failed) fprintf(stderr, "nicotine: Bundle signature verification failed: %s\n", path);
    }
    if (!failed) {
        bytes = malloc((size_t)expanded + 1);
        failed = !bytes;
    }
    unsigned int actual = (unsigned int)expanded;
    if (!failed) failed = tinf_zlib_uncompress(bytes, &actual, packed, stored) != TINF_OK || actual != expanded;
    free(packed);
    if (failed) { free(bytes); return -1; }
    uint32_t content = little32(bytes), metadata = little32(bytes + 4);
    if (content > expanded - 8 || metadata >= content) { free(bytes); return -1; }
    archive->bytes = bytes; archive->length = expanded;
    archive->boot_offset = (size_t)metadata + 8; archive->boot_length = content - metadata;
    for (int i = 0; i < 32; i++) snprintf(archive->digest + i * 2, 3, "%02x", footer[16 + i]);
    return 1;
}
static void free_archive(JSRuntime *rt, void *opaque, void *pointer) { free(pointer); }

static JSValue host_verify_bundle(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    size_t length = 0;
    unsigned char *bytes = argc ? JS_GetArrayBuffer(ctx, &length, argv[0]) : NULL;
    if (!bytes) return JS_ThrowTypeError(ctx, "Bundle verification requires an ArrayBuffer");
    return JS_NewBool(ctx, n_bundle_verify_image(bytes, length));
}

typedef struct {
    JSContext *owner;
    JSValue factory, loader, modules;
    uint32_t module_count;
} ModuleStore;

static void init_store(ModuleStore *store, JSContext *owner) {
    *store = (ModuleStore){.owner = owner, .factory = JS_UNDEFINED,
                          .loader = JS_UNDEFINED, .modules = JS_UNDEFINED};
}
static void copy_exception(JSContext *target, JSContext *source) {
    if (target == source) return;
    JSValue error = JS_GetException(source);
    const char *message = JS_ToCString(source, error);
    JS_ThrowReferenceError(target, "%s", message ? message : "Module loading failed");
    JS_FreeCString(source, message); JS_FreeValue(source, error);
}
static JSValue store_call(JSContext *ctx, ModuleStore *store, const char *method, int argc, JSValue *args) {
    JSValue function = JS_GetPropertyStr(store->owner, store->loader, method);
    JSValue result = JS_Call(store->owner, function, store->loader, argc, args);
    JS_FreeValue(store->owner, function);
    if (JS_IsException(result)) copy_exception(ctx, store->owner);
    return result;
}
static char *module_name(JSContext *ctx, const char *base, const char *name, void *opaque) {
    ModuleStore *store = opaque;
    JSValue args[] = {JS_NewString(store->owner, base), JS_NewString(store->owner, name)};
    JSValue result = store_call(ctx, store, "resolve", 2, args);
    JS_FreeValue(store->owner, args[0]); JS_FreeValue(store->owner, args[1]);
    const char *text = JS_IsException(result) ? NULL : JS_ToCString(store->owner, result);
    if (!text && !JS_IsException(result)) copy_exception(ctx, store->owner);
    char *copy = text ? js_strdup(ctx, text) : NULL;
    JS_FreeCString(store->owner, text); JS_FreeValue(store->owner, result);
    return copy;
}
static JSValue evaluate_source(JSContext *ctx, ModuleStore *store, const char *name, int flags) {
    JSValue argument = JS_NewString(store->owner, name);
    JSValue value = store_call(ctx, store, "source", 1, &argument);
    JS_FreeValue(store->owner, argument);
    size_t length;
    const char *source = JS_IsException(value) ? NULL : JS_ToCStringLen(store->owner, &length, value);
    if (!source && !JS_IsException(value)) copy_exception(ctx, store->owner);
    JSValue result = JS_EXCEPTION;
    if (source) {
        if (flags == JS_EVAL_TYPE_GLOBAL && JS_DetectModule(source, length)) flags = JS_EVAL_TYPE_MODULE;
        result = JS_Eval(ctx, source, length, name, flags);
    }
    JS_FreeCString(store->owner, source); JS_FreeValue(store->owner, value);
    return result;
}
/* Fill import.meta before the module body runs. A missing decorate method is
 * normal for existing bundles. The module scanner compiles in another context;
 * values cannot cross it, and that scan never evaluates module bodies. */
static int decorate_module(JSContext *ctx, ModuleStore *store, JSModuleDef *module, const char *name) {
    if (ctx != store->owner) return 0;
    JSValue decorator = JS_GetPropertyStr(ctx, store->loader, "decorate");
    if (JS_IsException(decorator)) return -1;
    if (!JS_IsFunction(ctx, decorator)) {
        JS_FreeValue(ctx, decorator);
        return 0;
    }
    JSValue meta = JS_GetImportMeta(ctx, module);
    if (JS_IsException(meta)) {
        JS_FreeValue(ctx, decorator);
        return -1;
    }
    JSValue module_name = JS_NewString(ctx, name);
    if (JS_IsException(module_name)) {
        JS_FreeValue(ctx, meta);
        JS_FreeValue(ctx, decorator);
        return -1;
    }
    JSValue args[2] = {meta, module_name};
    JSValue result = JS_Call(ctx, decorator, store->loader, 2, args);
    JS_FreeValue(ctx, meta);
    JS_FreeValue(ctx, module_name);
    JS_FreeValue(ctx, decorator);
    if (JS_IsException(result)) return -1;
    JS_FreeValue(ctx, result);
    return 0;
}
static JSModuleDef *load_module(JSContext *ctx, const char *name, void *opaque) {
    ModuleStore *store = opaque;
    if (!JS_IsUndefined(store->modules))
        JS_SetPropertyUint32(ctx, store->modules, store->module_count++, JS_NewString(ctx, name));
    JSValue compiled = evaluate_source(ctx, store, name, JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(compiled)) return NULL;
    JSModuleDef *module = JS_VALUE_GET_PTR(compiled);
    if (decorate_module(ctx, store, module, name) < 0) {
        JS_FreeValue(ctx, compiled);
        return NULL;
    }
    JS_FreeValue(ctx, compiled);
    return module;
}
static JSValue host_text(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    size_t length;
    int64_t offset, count;
    const unsigned char *bytes = argc == 3 ? JS_GetArrayBuffer(ctx, &length, argv[0]) : NULL;
    if (!bytes || JS_ToInt64(ctx, &offset, argv[1]) || JS_ToInt64(ctx, &count, argv[2]) ||
        offset < 0 || count < 0 || (uint64_t)offset > length || (uint64_t)count > length - offset)
        return JS_ThrowRangeError(ctx, "Invalid text byte range");
    return JS_NewStringLen(ctx, (const char *)bytes + offset, count);
}
static JSValue host_absolute(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    const char *path = argc ? JS_ToCString(ctx, argv[0]) : NULL;
    char *absolute = path ? n_absolute_path(path) : NULL;
    JSValue result = absolute ? JS_NewString(ctx, absolute) : JS_ThrowReferenceError(ctx, "Cannot resolve source path");
    free(absolute); JS_FreeCString(ctx, path); return result;
}

/* The engine already needs inflate for modules. Assets use the same decoder. */
static JSValue inflate_buffer(JSContext *ctx, const void *data, size_t length, int64_t expanded) {
    if (expanded < 0 || !valid_inflate_lengths(length, (uint64_t)expanded))
        return JS_ThrowRangeError(ctx, "Invalid expanded file size");
    unsigned char *bytes = malloc((size_t)expanded + 1);
    if (!bytes) return JS_ThrowOutOfMemory(ctx);
    unsigned int actual = (unsigned int)expanded;
    if (tinf_zlib_uncompress(bytes, &actual, data, length) != TINF_OK || actual != expanded) {
        free(bytes); return JS_ThrowTypeError(ctx, "Invalid compressed file");
    }
    JSValue result = JS_NewArrayBufferCopy(ctx, bytes, actual);
    free(bytes);
    return result;
}
static JSValue host_inflate(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    size_t length;
    int64_t expanded;
    if (argc != 2 || !JS_IsNumber(argv[1]) || JS_ToInt64(ctx, &expanded, argv[1]))
        return JS_ThrowTypeError(ctx, "inflate requires a buffer and expanded size");
    const unsigned char *data = JS_GetArrayBuffer(ctx, &length, argv[0]);
    if (!data) return JS_EXCEPTION;
    return inflate_buffer(ctx, data, length, expanded);
}
/* Runtime assets are ordinary named bytes, independent of application bundles.
 * Each record has a discoverable header, lengths, SHA-256, name and zlib data. */
static JSValue runtime_file_names(JSContext *ctx) {
    JSValue names = JS_NewArray(ctx);
    size_t at = 0;
    unsigned int index = 0;
    while (at + 52 <= sizeof(runtime_assets) - 1) {
        const unsigned char *record = runtime_assets + at;
        unsigned int name_length = little32(record + 8), stored = little32(record + 12);
        JS_SetPropertyUint32(ctx, names, index++, JS_NewStringLen(ctx, (const char *)record + 52, name_length));
        at += 52 + name_length + stored;
    }
    return names;
}
static JSValue host_runtime_file(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    if (argc != 1) return JS_ThrowTypeError(ctx, "runtimeFile requires a name");
    size_t name_length;
    const char *name = JS_ToCStringLen(ctx, &name_length, argv[0]);
    if (!name) return JS_EXCEPTION;
    JSValue result = JS_UNDEFINED;
    size_t at = 0;
    while (at + 52 <= sizeof(runtime_assets) - 1) {
        const unsigned char *record = runtime_assets + at;
        unsigned int names = little32(record + 8), stored = little32(record + 12), expanded = little32(record + 16);
        if (names == name_length && !memcmp(record + 52, name, names)) {
            result = inflate_buffer(ctx, record + 52 + names, stored, expanded);
            break;
        }
        at += 52 + names + stored;
    }
    JS_FreeCString(ctx, name);
    if (JS_IsUndefined(result)) return JS_ThrowReferenceError(ctx, "Missing runtime asset");
    return result;
}

typedef struct {
    char *path, *invocation;
    int count;
    char **arguments;
} Execution;
static Execution next_execution;

static void free_execution(Execution *execution) {
    for (int i = 0; i < execution->count; i++) free(execution->arguments[i]);
    free(execution->arguments); free(execution->path); free(execution->invocation);
    memset(execution, 0, sizeof(*execution));
}
static char *copy_string(JSContext *ctx, JSValueConst value) {
    if (!JS_IsString(value)) { JS_ThrowTypeError(ctx, "Expected a string"); return NULL; }
    size_t length;
    const char *text = JS_ToCStringLen(ctx, &length, value);
    if (!text) return NULL;
    char *copy = strlen(text) == length ? strdup(text) : NULL;
    if (strlen(text) != length) JS_ThrowTypeError(ctx, "Embedded NUL in path or argument");
    else if (!copy) JS_ThrowOutOfMemory(ctx);
    JS_FreeCString(ctx, text);
    return copy;
}
static JSValue host_run(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    if (argc != 2 || !JS_IsArray(ctx, argv[1])) return JS_ThrowTypeError(ctx, "run requires a path and argument array");
    if (next_execution.path) return JS_ThrowTypeError(ctx, "An app is already scheduled");
    Execution request = {0};
    request.path = copy_string(ctx, argv[0]);
    if (!request.path) goto failed;
    if (!*request.path) { JS_ThrowTypeError(ctx, "Empty application path"); goto failed; }
    request.invocation = strdup(request.path);
    JSValue length = JS_GetPropertyStr(ctx, argv[1], "length");
    int64_t count = 0;
    int invalid = JS_ToInt64(ctx, &count, length);
    JS_FreeValue(ctx, length);
    if (invalid) goto failed;
    if (count < 0 || count > INT32_MAX) { JS_ThrowRangeError(ctx, "Too many arguments"); goto failed; }
    request.arguments = calloc((size_t)count + 1, sizeof(char *));
    if (!request.invocation || !request.arguments) { JS_ThrowOutOfMemory(ctx); goto failed; }
    for (int64_t i = 0; i < count; i++) {
        JSValue value = JS_GetPropertyUint32(ctx, argv[1], i);
        char *argument = copy_string(ctx, value);
        JS_FreeValue(ctx, value);
        if (!argument) goto failed;
        request.arguments[request.count++] = argument;
    }
    /* Transfer only after this app and its pending jobs finish. The target gets
     * a fresh engine/context; no launch globals or module instances leak across. */
    next_execution = request;
    return JS_UNDEFINED;
failed:
    free_execution(&request);
    return JS_EXCEPTION;
}
static JSValue host_modules(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    if (argc != 2 || !JS_IsString(argv[0]) || !JS_IsString(argv[1]))
        return JS_ThrowTypeError(ctx, "modules requires a path and platform");
    ModuleStore *current = JS_GetContextOpaque(ctx), store;
    init_store(&store, ctx);
    /* Only the scanner's own bootstrap runs. The inspected bootstrap and app
     * are data; the separate context only compiles and resolves their modules. */
    JSValue args[] = {argv[0], JS_NULL, JS_NULL, argv[1], JS_FALSE};
    store.loader = JS_Call(ctx, current->factory, JS_UNDEFINED, 5, args);
    if (JS_IsException(store.loader)) return JS_EXCEPTION;
    JSRuntime *rt = JS_NewRuntime();
    JSContext *scan = rt ? JS_NewContext(rt) : NULL;
    if (!scan) {
        if (rt) JS_FreeRuntime(rt);
        JS_FreeValue(ctx, store.loader); return JS_ThrowOutOfMemory(ctx);
    }
    JS_SetModuleLoaderFunc(rt, module_name, load_module, &store);
    JSValue entry_value = JS_GetPropertyStr(ctx, store.loader, "entry");
    const char *entry = JS_ToCString(ctx, entry_value);
    if (!entry) {
        JS_FreeValue(ctx, entry_value); JS_FreeValue(ctx, store.loader);
        JS_FreeContext(scan); JS_FreeRuntime(rt);
        return JS_EXCEPTION;
    }
    store.modules = JS_NewArray(scan);
    JS_SetPropertyUint32(scan, store.modules, store.module_count++, JS_NewString(scan, entry));
    JSValue compiled = evaluate_source(scan, &store, entry, JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    int failed = JS_IsException(compiled) || JS_ResolveModule(scan, compiled) < 0;
    JSValue result = JS_EXCEPTION;
    if (failed) copy_exception(ctx, scan);
    else {
        result = JS_NewArray(ctx);
        for (uint32_t i = 0; i < store.module_count; i++) {
            JSValue value = JS_GetPropertyUint32(scan, store.modules, i);
            const char *name = JS_ToCString(scan, value);
            if (name) JS_SetPropertyUint32(ctx, result, i, JS_NewString(ctx, name));
            JS_FreeCString(scan, name); JS_FreeValue(scan, value);
        }
    }
    JS_FreeCString(ctx, entry); JS_FreeValue(ctx, entry_value);
    JS_FreeValue(scan, compiled); JS_FreeValue(scan, store.modules);
    JS_FreeContext(scan); JS_FreeRuntime(rt); JS_FreeValue(ctx, store.loader);
    return result;
}

static void finish_execution(JSRuntime *rt, ModuleStore *store, Archive *archive, JSValue boot, JSValue result) {
#ifdef NICOTINE_JNI
    n_jni_close(context);
#endif
    JS_FreeValue(context, result); JS_FreeValue(context, boot); JS_FreeValue(context, callback_error);
    while (callbacks) { Callback *c = callbacks; callbacks = c->next; JS_FreeValue(context, c->fn); ffi_closure_free(c->closure); free_structures(&c->binding); free(c); }
    free(archive->bytes);
    JS_FreeValue(context, store->loader); JS_FreeValue(context, store->factory);
    JS_FreeContext(context); JS_FreeRuntime(rt); context = NULL;
    while (bindings) { Binding *b = bindings; bindings = b->next; free_structures(b); free(b); }
    /* OS libraries can retain workers and exit destructors. Do not unload them. */
    while (libraries) { Library *l = libraries; libraries = l->next; free(l); }
}
#ifdef NICOTINE_JNI
static JNIEnv *embedded_env;
static jobject embedded_host;
#endif
#ifdef NICOTINE_EMBEDDED
/* Foreign stop callers inspect only this atomic identity, never owner-thread
 * engine state. A TLS address identifies a thread without sharing mutable IDs. */
static _Thread_local char embedded_thread_marker;
static _Atomic(void *) embedded_owner;
static struct {
    JSRuntime *runtime;
    ModuleStore store;
    Archive archive;
    JSValue boot, result;
} embedded;
#endif

static int execute_inner(const Execution *request, const char *executable, const char *argv0, int external, int retain_failure) {
#ifdef NICOTINE_DEVELOPMENT
    fprintf(stderr, "nicotine: NICOTINE_DEVELOPMENT_RUNTIME allows unsigned source; do not distribute\n");
#endif
    JSRuntime *rt = JS_NewRuntime();
    context = rt ? JS_NewContext(rt) : NULL;
    if (!context) { if (rt) JS_FreeRuntime(rt); fprintf(stderr, "nicotine: Cannot create JavaScript context\n"); return 2; }
    ModuleStore local_store, *store = &local_store;
#ifdef NICOTINE_EMBEDDED
    store = &embedded.store;
#endif
    init_store(store, context);
    JS_SetContextOpaque(context, store);
    JS_SetModuleLoaderFunc(rt, module_name, load_module, store);
    callback_error = JS_UNDEFINED;
    atomic_store(&foreign_callback, 0);
    JSValue boot = JS_UNDEFINED, result = JS_UNDEFINED;
    Archive archive = {0};
    const char *path = request->path;
    char companion[32772];
    snprintf(companion, sizeof(companion), "%s.nic", executable);
    int input = read_archive(path, &archive), status = 0;
    if (!input && !strcmp(path, executable)) {
        input = read_archive(companion, &archive);
        if (input) path = companion;
    }
    int bootstrap = input;
#ifndef NICOTINE_DEVELOPMENT
    if (!input && strcmp(path, executable)) {
        JS_ThrowReferenceError(context, "Unsigned source execution requires a development runtime");
        status = 1; goto report;
    }
#endif
    if (!bootstrap) {
        bootstrap = read_archive(executable, &archive);
        if (!bootstrap) bootstrap = read_archive(companion, &archive);
    }
    if (bootstrap != 1) {
        JS_ThrowReferenceError(context, "Invalid application bundle or missing bootstrap");
        status = 1; goto report;
    }
    JSClassDef def = {.class_name = "NativePointer"};
    JS_NewClass(rt, pointer_class, &def);
    JSClassDef number_def = {.class_name = "NativeNumber", .finalizer = number_finalizer};
    JS_NewClass(rt, number_class, &number_def);
    JSValue global = JS_GetGlobalObject(context), host = JS_NewObject(context), args = JS_NewArray(context);
    for (int i = 0; i < request->count; i++) JS_SetPropertyUint32(context, args, i, JS_NewString(context, request->arguments[i]));
    JS_SetPropertyStr(context, host, "args", args);
    JS_SetPropertyStr(context, host, "argv0", JS_NewString(context, argv0));
    JS_SetPropertyStr(context, host, "invocation", JS_NewString(context,
        path == companion ? companion : request->invocation));
    JS_SetPropertyStr(context, host, "platform", JS_NewString(context, N_PLATFORM));
    JS_SetPropertyStr(context, host, "engineVersion", JS_NewString(context, CONFIG_VERSION));
    JS_SetPropertyStr(context, host, "runtimeVersion", JS_NewString(context, NICOTINE_RUNTIME_VERSION));
    JS_SetPropertyStr(context, host, "executable", JS_NewString(context, executable));
    JS_SetPropertyStr(context, host, "external", JS_NewBool(context, external));
#define ADD(name,fn,n) JS_SetPropertyStr(context,host,name,JS_NewCFunction(context,fn,name,n))
    ADD("open",host_open,1);ADD("symbol",host_symbol,2);ADD("bind",host_bind,3);
    ADD("prepare",host_prepare,2);
    ADD("address",host_address,1);ADD("pointer",host_pointer,1);
    JS_SetPropertyStr(context,host,"pointerSize",JS_NewInt32(context,sizeof(void*)));
    ADD("callback",host_callback,3);ADD("isPointer",host_is_pointer,1);ADD("isNull",host_is_null,1);
    ADD("isFloat64",host_is_float64,1);
    ADD("inflate",host_inflate,2);ADD("runtimeFile",host_runtime_file,1);
    ADD("verifyBundle",host_verify_bundle,1);
    ADD("run",host_run,2);ADD("modules",host_modules,2);
    ADD("asyncContextGet",host_async_context_get,0);ADD("asyncContextSet",host_async_context_set,1);
    JS_SetPropertyStr(context,host,"runtimeFiles",runtime_file_names(context));
    ADD("pump",host_pump,0);ADD("text",host_text,3);ADD("absolute",host_absolute,1);
#undef ADD
    JS_SetPropertyStr(context, global, "__host", host); JS_FreeValue(context, global);
#ifdef NICOTINE_JNI
    if (embedded_env && n_jni_install(context, embedded_env, embedded_host)) { status = 1; goto report; }
#endif
    char *bootstrap_source = malloc(archive.boot_length + 1);
    if (!bootstrap_source) { JS_ThrowOutOfMemory(context); status = 1; goto report; }
    memcpy(bootstrap_source, archive.bytes + archive.boot_offset, archive.boot_length);
    bootstrap_source[archive.boot_length] = 0;
    boot = JS_Eval(context, bootstrap_source, archive.boot_length, "@nicotine/bootstrap.js", JS_EVAL_TYPE_GLOBAL);
    free(bootstrap_source);
    if (JS_IsException(boot)) { status = 1; goto report; }
    store->factory = JS_DupValue(context, boot);
    JSValue buffer = input ? JS_NewArrayBuffer(context, archive.bytes, archive.length, free_archive, NULL, 0) : JS_NULL;
    if (input) archive.bytes = NULL;
    JSValue open_args[] = {JS_NewString(context, path), buffer,
        JS_NewString(context, archive.digest), JS_NewString(context, N_PLATFORM), JS_TRUE};
    store->loader = JS_Call(context, store->factory, JS_UNDEFINED, 5, open_args);
    for (int i = 0; i < 5; i++) JS_FreeValue(context, open_args[i]);
    if (JS_IsException(store->loader)) { status = 1; goto report; }
    JSValue entry_value = JS_GetPropertyStr(context, store->loader, "entry");
    JSValue module_value = JS_GetPropertyStr(context, store->loader, "module");
    const char *entry = JS_ToCString(context, entry_value);
    if (entry) result = evaluate_source(context, store, entry,
        JS_ToBool(context, module_value) ? JS_EVAL_TYPE_MODULE : JS_EVAL_TYPE_GLOBAL);
    else result = JS_EXCEPTION;
    JS_FreeCString(context, entry); JS_FreeValue(context, entry_value); JS_FreeValue(context, module_value);
    status = JS_IsException(result);
report:
    if (status) { JSValue error = JS_GetException(context); report_error(context, error); JS_FreeValue(context, error); }
    if (!status && pump(context) < 0) { JSValue error = JS_GetException(context); report_error(context, error); JS_FreeValue(context, error); status = 1; }
    if (!status && JS_PromiseState(context, result) == JS_PROMISE_REJECTED) {
        JSValue error = JS_PromiseResult(context, result); report_error(context, error); JS_FreeValue(context, error); status = 1;
    }
    if (!status && !JS_IsUndefined(callback_error)) { report_error(context, callback_error); status = 1; }
#ifdef NICOTINE_EMBEDDED
    if (!status || retain_failure) {
        embedded.runtime = rt;
        embedded.archive = archive;
        embedded.boot = boot;
        embedded.result = result;
        return status;
    }
#endif
    finish_execution(rt, store, &archive, boot, result);
    return status;
}
static int execute(const Execution *request, const char *executable, const char *argv0, int external, int retain_failure) {
    execution_depth++;
    int status = execute_inner(request, executable, argv0, external, retain_failure);
    execution_depth--;
    return status;
}
#ifndef NICOTINE_EMBEDDED
int main(int argc, char **argv) {
#ifdef _WIN32
    if (n_utf8_arguments(&argc, &argv)) { fprintf(stderr, "nicotine: Cannot read command-line arguments\n"); return 2; }
#endif
    char executable[32768];
    if (n_executable(executable, sizeof(executable))) { fprintf(stderr, "nicotine: Cannot locate executable\n"); return 2; }
    owner = n_thread_self();
    JS_NewClassID(&pointer_class);
    JS_NewClassID(&number_class);
    Execution current = {.path = strdup(executable), .invocation = strdup(argv[0]), .count = argc - 1};
    current.arguments = calloc((size_t)argc, sizeof(char *));
    if (!current.path || !current.invocation || !current.arguments) return 2;
    for (int i = 1; i < argc; i++) {
        current.arguments[i - 1] = strdup(argv[i]);
        if (!current.arguments[i - 1]) { free_execution(&current); return 2; }
    }
    int status = 0, external = 0;
    while (current.path) {
        status = execute(&current, executable, argv[0], external, 0);
        free_execution(&current);
        if (status) { free_execution(&next_execution); break; }
        current = next_execution;
        memset(&next_execution, 0, sizeof(next_execution));
        external = 1;
    }
    return status;
}

#else
static int start_embedded(const char *bundle, int retain_failure) {
    if (context || embedded.runtime || execution_depth) return 2;
    atomic_store(&embedded_owner, &embedded_thread_marker);
    owner = n_thread_self();
    if (!pointer_class) JS_NewClassID(&pointer_class);
    if (!number_class) JS_NewClassID(&number_class);
    char *arguments[] = {"--fg", "--window-mode=normal"};
    Execution request = {.path = (char *)bundle, .invocation = (char *)bundle,
                         .arguments = arguments, .count = 2};
    int status = execute(&request, bundle, bundle, 1, retain_failure);
    if (!context) atomic_store(&embedded_owner, NULL);
    return status;
}
int n_runtime_load(const char *bundle) {
    return start_embedded(bundle, 1);
}
int n_runtime_open(const char *bundle) {
    if (context || embedded.runtime || execution_depth) return 2;
    int status = start_embedded(bundle, 0);
    if (status) { free_execution(&next_execution); return status; }
    // A startup module may select another payload before creating native UI.
    // Honor the same generic run handoff as desktop, in a fresh JS context.
    while (!status && next_execution.path) {
        Execution next = next_execution;
        memset(&next_execution, 0, sizeof(next_execution));
        n_runtime_stop();
        atomic_store(&embedded_owner, &embedded_thread_marker);
        status = execute(&next, bundle, bundle, 1, 0);
        if (!context) atomic_store(&embedded_owner, NULL);
        free_execution(&next);
    }
    if (status) free_execution(&next_execution);
    return status;
}
#ifdef NICOTINE_JNI
int n_runtime_start(const char *bundle, JNIEnv *env, jobject host) {
#ifdef __ANDROID__
    n_bundle_java_environment(env);
#endif
    embedded_env = env;
    embedded_host = host;
    int status = n_runtime_open(bundle);
    embedded_env = NULL;
    embedded_host = NULL;
    return status;
}
#endif
int n_runtime_busy(void) { return execution_depth != 0; }
int n_runtime_stop(void) {
    void *current_owner = atomic_load(&embedded_owner);
    if (!current_owner) return 0;
    if (current_owner != &embedded_thread_marker) return 2;
    if (execution_depth) return 2;
    if (!embedded.runtime) return 0;
    execution_depth++;
    finish_execution(embedded.runtime, &embedded.store, &embedded.archive, embedded.boot, embedded.result);
    memset(&embedded, 0, sizeof(embedded));
    free_execution(&next_execution);
    execution_depth--;
    atomic_store(&embedded_owner, NULL);
    return 0;
}
int n_runtime_jobs(void) {
    if (!context) return 0;
    if (!n_thread_equal(n_thread_self(), owner)) return -1;
    execution_depth++;
    int failed = pump(context) < 0;
    if (!failed && JS_IsUndefined(callback_error)) { execution_depth--; return 0; }
    JSValue error;
    if (failed) error = JS_GetException(context);
    else { error = callback_error; callback_error = JS_UNDEFINED; }
    report_error(context, error);
    JS_FreeValue(context, error);
    execution_depth--;
    return -1;
}
#endif
