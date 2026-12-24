# Android host

HostActivity loads the generic JNI engine and a readable app bundle from APK
assets. The Nicotine launcher can also switch to downloaded `.nic` files;
Android Back first forwards a `back` lifecycle event to the app adapter.
Results from Android activities started for a result are forwarded to the
adapter's `activityResult(request, result, intent)` method on the main thread.
The intent reference is valid for that call; retain the data needed by later
work before returning.
An adapter returns true when it handles navigation; otherwise Back returns to
the launcher. Back does not change Activity pause/resume state. JavaScript owns WebView construction and Android method calls through
`js/jni/java.js`. Activity lifecycle, WebViewClient subclassing and JavaScript
interface annotations require small Java forwarding classes included as assets.

QuickJS runs on Android's main thread. WebView messages arrive on a worker and
are posted to the main Handler before entering QuickJS. Timers pause with the
Activity; destruction cancels callbacks, destroys the WebView and frees the
engine. Activity recreation starts a fresh engine and reloads saved app data.
The main-thread host tracks the engine's owning Activity. When Android creates a
replacement before destroying the old Activity, the replacement first releases
the old adapter and engine and finishes the old Activity. Late lifecycle events
and queued bundle switches from that old owner cannot affect the new engine.
Ownership is per application process; different apps do not share an engine.
CanvasView forwards drawing and touch events for native graph apps such as Ping.

`Java.subclass(parent, handlers, ...constructorArguments)` reflects an Android
parent class and creates a forwarding instance whose named methods call the
provided JavaScript handlers. Compatible instances reuse the generated class.
Callbacks must run on the engine's owner thread; choose a platform executor
accordingly. After unregistering an instance, `Java.release(instance)` retires
its handlers. A later invocation on that released instance returns the Java
default for its result type without entering the stopped engine.

A Java service with its own background thread can call
`Bridge.callWorker(modules, entry, references...)` synchronously. Supply a UTF-8
JSON map of module paths to source from the APK, including all static imports.
The entry's default function receives `(null, references)` and returns a Java
object or null. Errors reach Java as IllegalStateException. Each call owns a
fresh engine on the caller's thread, independent of any Activity. Calling on
a thread already running an engine is rejected. The service must arrange
cancellation of blocking operations, for example by closing a socket.
Never use downloaded or peer-supplied source as the module map.

Android apps can start a one-shot JavaScript worker with
`js/nicotine/android/worker.js`. It creates a separate QuickJS runtime on an
attached JVM thread, loads bundled modules, calls the entry module's default
function with a JSON value, and returns its JSON result through `poll()`.
An optional third argument to `new Worker(entry, input, references)` supplies
Java object references; the worker receives them as a second argument. Each
runtime owns its own JNI reference, so the caller can release its wrapper
without invalidating a running worker. These references are released when the
worker is collected with `poll()` or when its owning engine closes. The app
must follow the referenced object's platform-specific threading rules.
An optional fourth argument lists the bundled JavaScript modules needed by the
worker, including its entry and all transitive imports. Omitting it retains the
default of providing every bundled JavaScript module.
The worker has its own JNI bindings and can call Android APIs; UI APIs must
remain on Android's main thread. `cancel()` interrupts JavaScript execution;
a synchronous platform call finishes before cancellation can take effect.
Closing the engine cancels and joins its workers. Workers currently require a
packaged app, and this API is implemented for Android, not iOS or Windows.
Run `python3 tests/test_jni.py` for the JVM integration tests.
After building the ARM64 Android runtime, run
`ANDROID_SERIAL=<device> python3 tools/test_android_workers.py` to exercise a
synthetic worker and cryptography round trip without installing an app.

The local WebView blocks navigation and subresource requests and disables file
and content access. It needs no Internet permission. External links use an
Android VIEW Intent. APK updates replace code; desktop process detaching,
window positioning, always-on-top and start-at-login are unavailable.

This initial build is debuggable and enables WebView inspection for validation.
Do not treat it as a production signing or Play Store release pipeline.

Build separate APKs with `make android-arm64 ANDROID_APP=checklist` and
`make android-x86_64 ANDROID_APP=checklist` (or `ping`). The minimum Android
version is 8/API 26. ARM64 has been run on the connected Android 15 phone;
x86-64 has been built but not run on an Android device or emulator.
