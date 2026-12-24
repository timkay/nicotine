# iOS application components

The reusable `NicotineIOS` executable contains a minimal entry point, the embedded
generic engine, and a separately compiled shared iOS lifecycle adapter.
`host.m` enters that adapter's process-lifetime UIKit loop. `lifecycle.m` owns
stable application/scene delegates and coordinates one disposable app context;
it does not draw application UI. This changes the delivered runtime executable.
UIKit, WebKit, Foundation and libSystem come from iOS; none are bundled libraries.

`objc.js` provides application-owned Objective-C classes, CGRect values and native
blocks. `window.js` owns native windows/controllers, alerts, Quit/reopen,
background suspension and one-shot NSTimer scheduling through the ABI. A stable
CoreFoundation run-loop observer pumps pending JavaScript jobs. Hosted apps get
a Back to Launcher action based on app identity, not window titles or cache paths.
`webview.js` adds WKWebView and top-level script messaging. The initial bundled
navigation is allowed once; subsequent navigation is cancelled and deliberate
HTTP(S) links open externally. Foreign WebViews, subframes, non-string messages
and messages longer than 1 MiB cannot enter the application bridge.

Native blocks are copied into Apple's reference-counted storage. Their descriptor
and final-disposal bookkeeping are native, including final release on another
thread. The host retains the app context until every actual block owner releases
its copy. Generated classes track allocation reservations and instance destruction;
classes are retired only after their instances and subclasses are gone. Native
completion handlers are invoked through `Native.function(pointer)`, which uses
the normal first-call ABI trap and installed thunk.

The generic engine's `n_runtime_load()` preserves an initialized context even on
startup failure so native owners can be cleaned up. `n_runtime_stop()` refuses
disposal during evaluation, jobs or callbacks, and from another thread. These
engine checks do not prove native callback retirement: each adapter still must
cancel event sources and establish final release. Cleanup failures preserve the
old context and block switching instead of freeing callbacks after a timeout.
Callbacks registered outside the UIKit class/block helpers need their own
cancellation evidence before that app's switching path is accepted.

The shared component belongs to application bundles, outside `src/`. Consumers
include its source and native entry-point/build source in their review scope.
The builder compiles one executable per SDK/architecture and reuses it for all
apps; `--runtime` explicitly selects an existing executable. The app identifier,
icon and payload remain app-specific. Preferences/history use the app sandbox's
`Library/Application Support`; iOS owns placement, suspension and process lifetime.
Always on top and start at login are unavailable. Quit closes the session and
presents an Open button without terminating the process.

The lifecycle architecture and release gates are described in
[`docs/IOS-LAUNCHER-LIFECYCLE.md`](../../../docs/IOS-LAUNCHER-LIFECYCLE.md).
Tests include `tests/test_embedded.py`, `tests/test_ios_lifecycle_native.py`
and the Launcher methods in `tests/test_ios_ui.py`. The UI runner stages signed
offline fixtures using `tools/prepare_ios_launcher_test.py`; run it only on a
dedicated simulator. A native ownership test does not substitute for real app
switching, pending operation, background/foreground or physical-device checks.

Linux tests cover ABI blocks/function pointers, adapter lifecycle, message and
navigation isolation, Controls events, and actual source-bundle preparation.
Native compilation, UIKit rendering and device behavior still require the Mac
checks in `docs/HANDOFF-IOS.md`; these unit tests do not establish native parity.

`basic.js` supplies a native UIView canvas for BasicWindow apps. `drawing.js`
implements the existing drawing interface with CoreGraphics and UIKit text, so
app drawing and behavior stay shared. Touch coordinates are delivered in the
view's safe-area coordinates; redraws follow bounds changes and the existing
foreground-only timer scheduler. App adapters can supply named accessibility
actions and a state value without moving app behavior into the runtime. Clock, Ping and Speed Test use this host. Ping supplies public Darwin ICMP
sockets; Speed Test reuses the Darwin network and Apple TLS adapters. The Mac AppKit drawing path is unchanged.
