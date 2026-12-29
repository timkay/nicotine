# Generic JNI

`java.js` provides cached class, constructor, method and field bindings for an
engine embedded in a Java VM. Methods take explicit JVM descriptors; instance
methods take the receiver as their first argument. A field binding reads with
no value argument and writes when supplied a value. Java long values are BigInts.

The C implementation is `src/jni.c`. Java references are JNI global references,
released by QuickJS finalizers or explicitly by `Java.release(reference)`.
Strings use UTF-16 conversion, including embedded NULs and supplementary characters.
Primitive and reference arrays use `Java.array(descriptor, values)` and
`Java.elements(descriptor, reference)`; arrays of objects retain independent refs.
Primitive arrays cross JNI using region copies of up to 1,024 elements per call,
in both directions. Each chunk uses at most 8 KiB of temporary native storage;
Java memory is not pinned while QuickJS allocates values. The public API still
returns ordinary JS arrays, with longs represented as BigInts. Reference and
nested arrays retain their per-object handling. Conversion and getter failures
propagate without returning partially built arrays.

Run `python3 tests/test_jni.py` for strict-JNI checks of all primitive types,
chunk boundaries, exceptions, references and callbacks. Rebuild only Android
libraries with `python3 tools/build_android_runtime.py --abis arm64-v8a`;
this reuses the standard engine compiler without packaging or restarting apps.


`Java.proxy(interfaceNames, handler)` returns `{object, close}`. The handler
receives the Java method name followed by arguments, with boxed primitives
converted to JS values. Close only after unregistering the listener from Java.
The generic Java InvocationHandler converts primitive callback return values.
`Java.subclass(parent, handlers, ...constructorArguments)` generates a subclass
and dispatches callbacks synchronously on the engine's owner thread.
`Java.subclassAsync(parent, executor, handlers, ...constructorArguments)`
accepts only void-returning callbacks and queues each event using the supplied
Java `Executor`. The caller must supply an executor that runs on that engine's
owner thread; on an Android UI engine, the Activity's main executor does so.
Both methods accept a Java interface in place of a parent class. Supply a
handler for each abstract method, including inherited methods, and no constructor
arguments. The bridge reflects the signatures and implements the interface.
Java arguments remain strongly referenced until delivery. Releasing the subclass
unregisters it and drops queued events that have not begun running.

For a one-way Binder reply containing a single Bundle, use
`bundleReply(descriptor, transaction, uid)` from `binder.js`. Pass the returned
`object` as the callback binder. A generated adapter checks the caller UID,
transaction and interface token, and saves the first Bundle before Android
recycles the Parcel. The engine thread calls `poll()` to obtain the Bundle.
Release the returned Java reference and call `close()` on completion or
cancellation. No JavaScript executes on the Binder thread.

All QuickJS calls belong to the engine's owner thread. A callback arriving on
another thread raises IllegalStateException before entering QuickJS. Platform
adapters can use the asynchronous subclass form for void callbacks from such
threads, or queue callbacks to the owner themselves, as PageBridge does.
Synchronous cross-thread callbacks are deliberately unsupported; blocking the
UI thread awaiting itself would deadlock. Tokens are not reused across engine
restarts. Released callbacks fail even if Java still holds their proxy.

The bridge trusts caller-owned Java signatures and receiver/argument types,
as the C FFI trusts caller-owned ABI types. It does not infer overloads. Use
Android CheckJNI or the JVM's `-Xcheck:jni` during adapter development.

Validation: `python3 tests/test_jni.py` builds the actual shared engine, tests
Unicode, primitive/reference/nested arrays, fields, exceptions, synchronous
interface returns, released callbacks, foreign threads, reference stress and
three engine start/stop cycles under `-Xcheck:jni`.
