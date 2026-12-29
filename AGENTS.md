# Building applications with Nicotine

Write applications in Nicotine JavaScript against a published Nicotine release.
Treat its runtime and framework as fixed dependencies. Put the behavior that
makes the application distinct in its own readable JavaScript modules. Use the
framework for behavior applications share. When a feature needs an OS facility
the framework does not expose, call that facility from a JavaScript adapter
using Nicotine’s native bridge.

Define the application class by extending a Nicotine framework class. For
example, Clock declares `class Clock extends BasicWindow` for native drawing,
and desktop Relay declares `class Relay extends WebViewWindow` for its HTML
interface. Both inherit from `Application` through their window classes.
Implement the behavior specific to the app in the subclass.

## What makes an application pure Nicotine

**The fixed Nicotine runtime is the only compiled code a Nicotine application
may distribute.** Write all other executable code in compact, reviewable
JavaScript. This includes the bootstrap, framework, platform adapters,
application, workers, and every direct and transitive dependency.

Use the native bridge to call facilities supplied by the operating system.
When a facility is missing, implement the required behavior in JavaScript or
use a reviewable JavaScript dependency. Keep the runtime small, generic, and
identical across applications for a given platform and runtime release.
Moving a library into the framework or host, or shipping its source alongside
the binary, does not satisfy this requirement.

Verify the developer build before submission. Document executable code added
by a distribution service separately. For example, Google Play may add
protection code after upload. Compare the protected and unprotected variants
of the same version before attributing a difference to Play. Never use this
exception for a dependency bundled by the application or framework.

Import platform services through their shared adapter. Keep each platform
implementation in a separate module. Use a selector with literal dynamic
imports guarded by `nicotine.platform` so the bundler includes only the
target implementation. Static imports are always included, even when the
call is conditional. Preserve runtime choices within a platform, such as
GTK and Qt on Linux. Check the resulting file list for every target.

An independent AI agent should be able to review the entire application
from the downloaded package before installation or execution. Preserve the
source the runtime executes. Keep the implementation small enough to fit in
a single AI context window by limiting dependencies and implementing features
directly from framework and OS primitives.

A pure Nicotine application runs on a fresh installation of each supported
operating system with the published Nicotine runtime and framework.

For example, a JavaScript adapter can use the bridge to call AppKit on macOS.
AppKit ships with macOS, so the application is still pure Nicotine. A feature
that invokes a separately installed utility has an external prerequisite, even
when a framework module starts the utility. Check the fresh-install baseline
for each supported OS version and, on Linux, for the target distribution and
desktop environment. List optional prerequisites with the features that need
them, keep other features usable in their absence, and document build tools
separately from end-user requirements.

## Organize a cross-platform application

- In this repository, place the entry module (normally `app.js`), manifest
  (`resource.json`), assets, adapters, and application documentation under
  `apps/<name>/`. Declare supported platforms and component dependencies in
  the manifest.
- Implement application state, validation, control flow, layout, and drawing
  decisions once. Use the same framework interfaces on Linux, macOS, Windows,
  Android, and iOS wherever the application supports them.
- Give shared application code one interface for each platform operation it
  needs. Reuse a framework implementation when available. For an
  application-specific operation, select the JavaScript adapter once in
  `adapter/adapter.js` using `nicotine.platform`. Keep OS calls in that
  adapter and keep GTK and Qt implementations separate.
- Use relative imports. Keep application-private modules near their callers
  and preserve the relative paths of shared modules in the package. Give the
  application a stable identifier for storage and protocols so a change in its
  display name leaves users’ settings intact.

Keep the entry module platform-neutral. Import a common adapter name so the
same application code works in a platform-specific or universal package.
Include the implementations the package targets. When more than one backend
can serve the same OS, let the adapter select an installed backend with the
capabilities the operation needs. Check the affected behavior on every declared
platform, including when the report came from just one.

Keep one copy of each shared module in the bundle. Load dependencies for an
optional feature when that feature is first used. Include dynamically loaded
modules in the package and exercise that path in a packaged build.

## Use the framework

Choose the base class first. Then look up the behavior the app needs.

| I want to… | Start here |
| --- | --- |
| Build a command, a native-drawn window or an HTML interface | [Application classes and windows](#application-classes-and-windows) |
| Give the user app preferences, updates, themes, logs or an issue reporter | [Settings](#settings) |
| Restore a window, keep a background app running or reload changed code | [Window lifetime](#window-lifetime) |
| Integrate with the desktop, clipboard, input or media | [Files and processes](#files-applications-and-processes) · [Clipboard, input, networking and media](#clipboard-input-networking-and-media) |
| Add Android or iOS device features | [Mobile device services](#mobile-device-services) |
| Add an application menu, header, toolbar or dialog | [Menus and windows](#menus-and-windows) |
| Reuse a command or run a Node package | [BusyBox](#busybox-command-line-utilities) · [NodeBox](#nodebox-and-node-compatible-javascript) |
| Use networking, compression, compute, speech or an app picker | [Other shared modules](#other-shared-modules) |
| Start a worker or give one bundle several process roles | [Multiple processes](#run-several-processes-from-one-application) |

### Application classes and windows

| Application shape | What the base class supplies | What to implement |
| --- | --- | --- |
| Headless tool or service | `Application` provides metadata, argument parsing and launch handling. `ConsoleApplication` adds console I/O, generated help, error reporting and an exit status. | Implement `run()`. Extend `super.argumentDefinitions` for app flags. Read named options from `this.options` and positional arguments from `this.operands`. [Application](js/nicotine/application.js) · [ConsoleApplication](js/nicotine/console-application.js) |
| Native drawing | `BasicWindow` connects drawing, pointer clicks, normalized keys and scheduled ticks to the selected adapter. It requests a redraw after input. | Implement `draw(context, width, height)` and the input handlers the app needs. Use `tickDelay()` to return milliseconds until the next change, or `Infinity` for input only. Clock draws hands, text and controls with one drawing implementation. [BasicWindow](js/nicotine/basic-window.js) · [Clock](apps/clock/app.js) |
| HTML interface | `WebViewWindow` displays app-owned HTML or a URL. It integrates the framework’s theme, menus and window controls with local documents. | Supply the adapter, identity and home URL. For a local interface, assign `documentHTML`, handle application messages in `handleMessage(text)` on a supporting adapter, and send updates back through `evaluate(script)`. Relay shows both directions. [WebViewWindow](js/nicotine/webview-window.js) · [Relay desktop](apps/relay/desktop.js) |

Start the instance from the entry module. Clock ends with
`new Clock(new Adapter()).start()`. Its adapter selector imports the
implementation for the running OS. Leaving startup to the base class preserves
argument handling and, for desktop windows, single-instance activation,
updates and cleanup. [Clock adapter selector](apps/clock/adapter/adapter.js) · [Window startup](js/nicotine/window.js)

**Windows and profiles.** A top-level desktop window defaults to a single
instance. Use `cascade: true` for multiple offset windows, or `cascade: false`
for normal placement. A common `cascadeGroup` lets related windows avoid one
another while each ID retains its own saved geometry. Check
`windowCapabilities` before offering always-on-top or restoring coordinates
on Wayland. For WebViews, omit `profile` for the app default, use a name for a
persistent browser identity, or pass `true` for a private profile. Pass
`parent` to a child WebView to share its parent’s browser profile and update
owner by default. [Window modes](js/nicotine/window.js) · [Geometry](js/nicotine/window-geometry.js) · [BrowserProfile](js/nicotine/browser-profile.js) · [WebView constructor](js/nicotine/webview-window.js)

**Selecting an installed component.** The Linux native-window selector checks
for GTK 3, then the optional Nicotine Qt adapter. WebView adapters target
GTK WebKit or Qt WebEngine on Linux, WKWebView on macOS and WebView2 on
Windows. Select a backend against the needs of the feature. For example,
Relay probes the installed Qt launcher and WebEngine modules before offering
that viewer. If a required Qt component is missing, the Linux adapter uses
`MissingPackageError` to provide package names and a recovery action.
[Native-window selector](js/nicotine/adapter-linux.js) · [GTK WebKit](js/nicotine/webview-gtk.js) · [Qt WebEngine](js/nicotine/webview-qt.js) · [WKWebView](js/nicotine/webview-macos.js) · [WebView2](js/nicotine/webview2/adapter.js) · [Relay’s capability probe](apps/relay/windows/qt-availability.js)

### Settings

Call `this.openSettings()` from a framework window, or pass a section such as
`this.openSettings('updates')`. The framework reuses the open desktop Settings
window. With application-specific rows it opens the app panel by default.
[Window entry points](js/nicotine/window.js) · [Settings sections and scopes](js/nicotine/settings/native-model.js)

| Panel | What belongs there |
| --- | --- |
| Overview | Orientation and navigation. |
| App (shown under the app’s title) | Preferences, actions and status specific to this app. The panel appears when the app supplies rows. |
| Themes | Choose system, light, dark or a named palette. Edit, import or export themes. Settings distinguishes the app’s theme from the shared default. |
| Updates | Check availability and apply an offered update for the owning app. Choose its automatic-check policy or set the shared default and check frequency. |
| Closing apps | Set the shared close policy. Show or quit a registered background app, or quit all listed background apps. |
| Debugging | Set detailed logging for this app or all apps. The app can follow the shared setting and declare its own categories. |
| Report an issue | Review the description and system details before choosing **Submit issue** or **Diagnose with AI**. |

On Android and iOS, Settings opens within the running app. The shared default
applies to apps that share its settings directory. Background-process listing
and control are desktop features. [Mobile presentation](js/nicotine/settings/mobile.js) · [Settings controller](js/nicotine/settings/controller.js) · [Settings storage](js/nicotine/settings/store.js)

Return the current rows from `appSettings()`. Give each a stable `id`, a
`type` and a visible `label`. A `check` takes a Boolean, a `choice` supplies
`options` with `value` and `label`, and a `text` row can set `maxLength`.
Use `button` for an action and `label` for read-only status. Handle changes
in `changeAppSetting(id, value)`. The framework checks the submitted value
against the current row. Apply domain-specific validation, perform the action
and persist any changed preference in the app. [Row validation](js/nicotine/settings/app-options.js) · [WebView row rendering](js/nicotine/settings/webview/settings-view.js)

For example, a WebView app could expose a choice of temperature units.
Its display code can read the same preference when formatting a reading.

```js
appSettings() {
  const unit = this.readText(this.directory + '/unit.txt').trim() || 'C';
  return [{id: 'unit', type: 'choice', label: 'Temperature unit', value: unit,
    options: [{value: 'C', label: 'Celsius'}, {value: 'F', label: 'Fahrenheit'}]}];
}

changeAppSetting(id, value) {
  if (id === 'unit') this.writeText(this.directory + '/unit.txt', value);
}
```

#### Appearance and updates

Read `this.theme` when drawing native content and
use the framework CSS variables such as `--theme-text` and `--theme-surface`
in packaged HTML. For an interactive release build, give the update owner a
stable identifier and configure `update_catalog` when supplying a custom
catalog. Setting it to `false` disables updates. The framework selects the
update mechanism for the installed distribution. Store offers open a listing,
a direct macOS package opens Installer, and eligible direct Android builds
can open a website download. For Play installations, the JavaScript
adapter queries the installed Play Store over Binder. The message format is
version-sensitive. Verify update detection with a Play-installed build and
an eligible account. Never substitute a catalog version for a Play offer.
Exercise the path for the channel you ship.
[Theme roles](js/nicotine/theme/model.js) · [WebView theme variables](js/nicotine/theme/webview/page.js) · [Update policy](js/nicotine/updates/policy.js) · [Update controller](js/nicotine/updates/window/controller.js)

#### Logs and reporting

Use `this.logDiagnostic(event, details)` for essential
GUI events. Declare detailed categories in `resource.json`, for example
`"logging": {"categories": [{"id": "input", "label": "Input"}]}`. For
category-specific detail, check `this.debuggingEnabled('input')` before
collecting it, then include `category: 'input'` in the event details.
`this.openLog()` opens the bounded application log with category filtering,
pause and copy. Copy includes the complete retained text. In an issue report,
an app can include a component’s status with a `label` row marked
`diagnostic: true`. The shared reporter submits issues to `timkay/nicotine`.
Its separate AI action sends the description and displayed system information
to Cloudflare Workers AI through the reporting service. [Application logging](js/nicotine/application-log.js) · [Log viewer](js/nicotine/log-viewer/page.js) · [Issue reporting](js/nicotine/settings/issue-report.js) · [Report destination](js/nicotine/settings/report-destination.js)

For GTK WebKit failure diagnosis, a window can implement `diagnosticState()`
to include a small, non-sensitive app snapshot in its local failure report.
Use `recoverWebView: true` to opt in to the GTK recovery path when the app
can restore its state after a renderer restart. [GTK recovery](js/nicotine/diagnostics/gtk.js) · [Failure report contents](js/nicotine/diagnostics/reports.js)

### Window lifetime

Route window-close requests through `requestClose()`.
Desktop apps that continue working in the background can override
`backgroundOnClose` and declare `hasVisibleChildren` when a visible child
still represents the app. For a single-instance app, use
`activationPayload()` and `receiveActivation(payload)` to pass a newly
opened item to the running owner. A dockable desktop WebView uses the
framework guest adapter where supported. For a window that must stay
standalone, pass `dockable: false`. Preserve app state across relaunch and
keep the framework polling path when overriding it so activation, Settings
and reload continue working. [Close policy](js/nicotine/lifecycle/lifecycle.js) · [Single-instance activation](js/nicotine/window-instance.js) · [Dock guest](js/nicotine/dock/guest.js) · [Reload](js/nicotine/reload/reload.js)

Desktop windows normally watch the entry module and its imported sources during
development, or the containing payload when packaged. The reload monitor
validates a replacement before relaunching. Pass `reload: false` to a window
that should opt out. For an installed update that needs an app-specific
readiness check, override `isLaunchSuccessful({elapsed, exited, exitCode})`.
Return true when the app has actually reached that state, such as when a
worker is accepting requests. [Reload monitor](js/nicotine/reload/reload.js) · [Launch health](js/nicotine/launch-health.js)

### BusyBox command-line utilities

Nicotine’s BusyBox dispatches Unix-style commands written in Nicotine
JavaScript from one executable. Use
`busybox --list` to list the applets in the installed build and
`busybox --help NAME` to check the options that applet implements.
To give your own commands the same invocation behavior, use
[argument parsing](js/command-line/arguments.js) and
[runCommand](js/command-line/command-application.js).
[MultiCallApplication](js/command-line/multicall.js) dispatches to the command
implementations your application supplies. Import a shared operation such as
[gzip compression](js/command-line/lib/gzip-format.js) directly when that is
the only part your application needs.

### NodeBox and Node-compatible JavaScript

An app can import [buffers](js/node/buffer.js) or [streams](js/node/stream.js)
directly. Use the [NodeBox runner](js/node/runner/command.js) in a process
that needs to execute a Node program. Its `run(args, io, {bundleRoot})` entry
point can resolve scripts and
dependencies from the application bundle, including CommonJS and ES modules.
For example, a bundled Express service can use NodeBox’s HTTP implementation.
Check the package version, operation, and tested platforms in the
[compatibility inventory](js/node/runner/resource.json). The
[built-in modules](js/node/runner/modules/) implement selected Node APIs.
Native `.node` add-ons are unsupported, and the npm loader skips installation
scripts.

### Other shared modules

| Need | What to import |
| --- | --- |
| HTTP and sockets | For an HTTP or HTTPS GET or POST, poll [AsyncFetch](js/network/README.md) from the application’s event loop. It runs on desktop, Android, and iOS and enforces a timeout and response size limit. The lower-level [socket loop](js/network/loop.js) supports Linux, macOS, Windows, and iOS. |
| Binary and text I/O | Read incomplete records across buffer boundaries with [ChunkReader](js/chunk-reader.js) or [UTF8Lines](js/utf8-lines.js). Use the shared [UTF-8 codec](js/utf8.js), [Base64 helpers](js/base64.js), or [streaming tar reader](js/command-line/lib/tar-reader.js) for the corresponding format. |
| Hashing, randomness, and signing | Use the [streaming SHA-256 and SHA-512 digests](js/sha2/stream.js) and [system random bytes](js/secure-random/random.js). The bundled [TweetNaCl module](js/tweetnacl/README.md) takes an explicitly configured random source for operations that require one. |
| Compute | To accelerate one workload, give [prepareCompute](js/compute/README.md) the implementations to try in priority order. A desktop app can try installed JavaScriptCore and supply QuickJS as its fallback. Windows requires an explicit JavaScriptCore DLL path. |
| Speech recognition | The existing [Android speech adapter](js/speech/android/README.md) bundles a compiled [Vosk provider](js/vosk/README.md). For pure Nicotine builds, use an OS speech service or a JavaScript implementation. The [iOS adapter](js/speech/ios/README.md) uses Apple’s on-device English recognition. Both deliver recognition events for the app to interpret. |
| Java integration | In a host with a Java VM, use [JNI bindings](js/jni/README.md) for Java classes, methods, fields, arrays, and listener callbacks. |
| App catalogs and pickers | [Catalog functions](js/app-catalog/catalog.js) parse catalog entries and filter for the target platform. [AppPicker](js/app-picker/picker.js) provides a list or grid and saves the chosen view on Linux, macOS, Windows, and iOS. |

## Run several processes from one application

One pure Nicotine application can have several processes. For example, the
window process can run ordinary Nicotine JavaScript, a service can run a
bundled npm module through NodeBox, and a worker can run a command or another
application entry point. Package the source and dependencies for those roles
together. Give each role its own entry point and load its GUI, service, or
command modules when that role starts. Only roles that use Node APIs need
to initialize the Node-compatible environment.

On Linux, a supervisor written in Nicotine JavaScript can start from the
verified, decompressed bundle, build its module index once, and fork the
bundled workers while the supervisor is still single-threaded. Each child
continues in the inherited runtime and selects its entry point directly.
This saves startup time because workers skip bundle decompression and indexing.
It saves physical memory because Linux shares the expanded bundle and other
unchanged pages by copy-on-write. A page becomes private when a process writes
to it. Preload common read-only definitions before the fork and initialize
each child’s event loop, I/O, and IPC afterward. Start GUI toolkits in the
window process after forking.

Use this pattern for workers that continue in the forked process. Launching a
new executable with `exec` replaces the inherited address space. A Node-style
`child_process.fork()` call alone does not establish that the child reuses the
expanded bundle. Keep process launching in the platform adapter so other
systems can launch the appropriate role directly. To measure the Linux
benefit, compare time to service readiness and total proportional set size
(PSS) across the same set of ready processes. PSS apportions shared pages
among the processes that use them.

## Use platform services

### Files, applications and processes

| When the app needs to… | Use |
| --- | --- |
| Read a bundled asset or a user file | Use `File.fromModule(import.meta, './asset')` to resolve an asset beside its owning module in a checkout or package. Use `File.open(path)` for a disk file. Both expose `bytes()` and `text()`. [File](js/nicotine/file.js) |
| Save shared state on disk | Create a `Storage` instance and use its `writeText()` or `write()` method for atomic replacement. Wrap a read–modify–write in `withLock()` when multiple app processes can update the same file. [Storage](js/nicotine/storage.js) |
| Ask the user for a file or folder on Windows | Call the Win32 adapter’s `openFileDialog({owner, title, directory, folder, filters})` for the Explorer picker. The iOS document picker below also manages permission to reopen the selection. [Windows file dialog](js/nicotine/file-dialog-windows.js) |
| Start another role of the application | Use `applicationCommand(args)` to construct an argument vector for the current app under its installed or development runtime. To locate a sibling desktop **development build**, use `findBuildDirectory()` and `localApplicationPath()` with its manifest metadata. [Process commands](js/nicotine/process.js) · [Local builds](js/nicotine/local-apps.js) |
| Open a web link | Pass an HTTP(S) URL and the app to `openURL(url, app)`. It uses the mobile host or the desktop browser handler. The Linux path invokes `xdg-open`. [Browser handoff](js/nicotine/open-url.js) |
| Host a coding-agent session | On desktop, use `detectCodeAgent(io)` to locate installed Codex or Grok CLIs. `AgentTasks` handles streaming output, approvals, cancellation and task state. Supply the workspace, sandbox policy and process transport. [CLI discovery](js/nicotine/code-agent/detect.js) · [Task client](js/nicotine/code-agent/README.md) |

### Clipboard, input, networking and media

- **Desktop clipboard.** Import `Clipboard` from the adapter. Use `read(callback)` and `write(text)` for text, or `readContent()` and `writeImage()` for images. Initialize GTK on Linux. Hyprland Wayland text reads require `wl-paste` from `wl-clipboard`. Release the clipboard with `close()`. [Adapter](js/nicotine/clipboard/adapter.js) · [Formats and callback contract](js/nicotine/clipboard/README.md)
- **Desktop keyboard and screen edges.** For a remote viewer, the macOS and Windows adapters capture keys for a focused window and create native screen-edge activation strips. Pass the owning window and input callbacks. Release keyboard capture when the viewer loses focus. Linux provides a separate X11 keyboard-priority helper. [Input adapters](js/nicotine/input/)
- **Local network discovery.** Use `interfaces()` for active IPv4 LAN interfaces on Linux, macOS and Windows. Android’s `siteLocalAddress()` returns one site-local IPv4 address. On macOS, `BonjourWebViewAdapter` browses the service types declared in the app’s `NSBonjourServices` metadata and resolves instances to hosts and ports. [Desktop interfaces](js/nicotine/lan/adapter.js) · [Android address](js/nicotine/android/lan.js) · [Bonjour](js/nicotine/bonjour-webview-macos.js)
- **WebView-to-native streaming.** Use `WebSocketBridge` with `NativeSockets` when a local web page needs a binary stream to an app-selected endpoint. The app authorizes the destination and supplies the upstream connection. The bridge serves a tokenized loopback URL, handles backpressure and provides run-loop socket adapters for all five platforms. [Integration and cleanup](js/nicotine/websocket/README.md) · [Platform selection](js/nicotine/websocket/adapter.js)
- **Screen capture and decoding.** On Linux, `LinuxScreen` obtains a user-selected monitor through the GTK desktop portal and uses PipeWire and GStreamer for capture. `videoDecoders()` lists installed decoders and `H264Decoder` uses the GStreamer `avdec_h264` plug-in. For an Apple AAC-ELD audio stream, the desktop decoder uses AudioToolbox on macOS and requires an installed FDK AAC library on Linux or Windows. [Screen capture](js/nicotine/media/screen-linux.js) · [GStreamer discovery](js/nicotine/media/gstreamer-linux.js) · [H.264](js/nicotine/media/h264-decoder-linux.js) · [AAC](js/nicotine/media/aac/adapter.js)
- **FreeRDP integration.** Check `platform.supported` and probe `platform.libraries()` before offering this backend. The Linux adapter loads installed FreeRDP 3 client libraries. The macOS adapter searches Homebrew installations. [FreeRDP platform adapter](js/nicotine/freerdp/adapter.js)

### Mobile device services

For a downloadable mobile app, distinguish the JavaScript shipped in its bundle from facilities built into its host. Android notification services and manifest permissions belong in the APK. On iOS, `verifyNativeCapabilities()` checks that the installed host supplies the native providers declared by a bundle. [iOS capability checks](js/nicotine/ios/capabilities.js)

| Feature | Entry point and requirements |
| --- | --- |
| Android preferences, activities and workers | Use `SharedPreferences` for named, app-private preferences. Component helpers start declared Android activities and foreground services. For a bounded background calculation, create a `Worker` with a bundled entry module and poll for its JSON result. UI calls stay on the Activity thread. [Preferences](js/nicotine/android/preferences.js) · [Components](js/nicotine/android/components.js) · [Worker lifecycle](js/nicotine/android/README.md) |
| iOS document access | Use `DocumentPicker.pick(folder)` for a user-selected file or folder. It retains a security-scoped grant, saves a bookmark for reopening and provides coordinated reads. Call `close()` when finished. [Document picker](js/nicotine/ios/document-picker.js) |
| Mobile authentication and secure input | Extend `SecureInputWindow` and supply the app’s input options and event handlers. Android adapters provide device authentication, a Keystore-backed vault, QR scanning, document backup and Bluetooth HID keyboard output. Request the relevant camera or Bluetooth permissions. The Android QR adapter decodes camera frames and saved images in JavaScript. iOS provides a Keychain vault, QR image decoding and clipboard output. Check `device.supportsKeyboard` before offering HID output. [Window interface](js/nicotine/secure-input/window.js) · [Android components](js/nicotine/secure-input/android/) · [iOS components](js/nicotine/secure-input/ios/) |
| Android notifications and push | Use `Notifications` to obtain the device token, show a notification or retrieve the peer selected by a tap. Check the notification component’s compiled dependencies before including it. FCM registration requires Google Play services and a matching Firebase client configuration at build time. Android 13 and later require notification permission. [API](js/nicotine/notifications/android.js) · [Host requirements](js/nicotine/notifications/README.md) |

## Call native APIs from JavaScript

Use the target platform’s native declaration to establish the argument types
and result. On the first call, the bridge resolves the function and uses the
runtime representations of the supplied values to prepare a reusable callable,
or *thunk*. Later calls through that binding use the same signature. Supply
values with the correct representations from the first call onward.

For example, on Linux with glibc, `ldexp` takes a double and an integer and
returns a double.

```js
const math = Native.library('libm.so.6');
math.f64.ldexp(3.0, 2);  // Installs (f64, i32) -> f64 and returns 12.
math.f64.ldexp(1.5, 3);  // Reuses the thunk and returns 12.
```

The `.f64` on the namespace selects the **result**. The spelling `3.0`
supplies a double **argument**. Spelling it `3` on the first call would
prepare an integer argument, which the ABI may pass in a different register.
For a computed double use `Native.f64(x)` when needed. The default result
is `i32`. Select `.ptr` for a pointer result and `.void` for a function
that returns no value.

| Native argument | JavaScript representation |
| --- | --- |
| 32-bit integer | `125` or another int32 value. Booleans also infer `i32`. |
| Double | `125.0`, `1e3`, or `Native.f64(x)` when a computed value may have an integer representation. |
| Single-precision float | `Native.f32(x)`. Decimal literals infer double precision. |
| 64-bit integer | A BigInt such as `125n`. Use `0n` for an empty numeric handle. |
| Unsigned integer | Use ordinary integers or BigInts when width and bits already match. Use `Native.u32(0x80000000)` where the literal would otherwise infer a double. |
| UTF-8 string | A JavaScript string, inferred as `str`. |
| Pointer | A native pointer, an `ArrayBuffer`, or `null` for a null pointer. |

Check every call site, including initialization and error paths. Preserve
decimal and exponent notation during formatting. Forward typed arguments
unchanged through helpers. Avoid redundant type hints and binding tables.

- Use `.u32` or `.u64` for unsigned results that must retain a positive value
  when the high bit is set.
- For variadic functions, specify the number of fixed arguments. For example,
  `open.variadic(2)` identifies the path and flags as fixed arguments.
- Pass `undefined` for an unused notification callback to select the shared
  native no-op. Preserve callbacks whose return values or effects are required.
  Document buffer ownership, pointer validity, and callback lifetimes.
- Test initial and repeated calls with different values. See the
  [native interop tests](tests/test_runtime.py).

## User interface

### Controls and layout

Keep controls, labels, and action icons visible, readable, and comfortably
clickable at rest. Hover may emphasize a visible control. Reserve hover-only
controls for an explicit request. Familiar icons may stand alone. Give ambiguous actionable text a visible
link or button treatment. Reserve space for changing labels and status
messages so adjacent controls remain in place.

Keep compact indicators anchored as details expand. Preserve the last valid
display during transient failures, mark stale data, and make the reason
available. Report a failed action where it occurred. Use the application's
declared title in error dialogs.

### Menus and windows

- For a native-drawn menu, compose `this.standardMenuItems(actions)` and route
  selections through `this.standardMenuAction(item)`. Handle the app’s own
  actions when that returns false. Clock uses this to add stopwatch commands
  alongside Settings, Open log, About and platform-supported window commands.
  [Menu model](js/nicotine/menu-model.js) · [Clock](apps/clock/app.js)
- For an HTML window, place `<!-- nicotine:app-header -->` inside a
  `<header>` and call `appHeaderBarDocument(html, name)` for the icon, name
  and versions. Mark a toolbar with `data-nicotine-toolbar` and give its
  controls normal application handlers. With `chrome: 'custom'`, mark drag
  regions with `data-window-drag` so the framework can distinguish window
  gestures from clicks on controls. [Header](js/nicotine/app-header/header.js) · [Toolbar](js/nicotine/toolbar/document.js) · [Custom window regions](js/nicotine/styled-window/page.js)
- Let the framework handle menu placement and dismissal. Ordinary actions
  dismiss the menu. Checkbox changes keep it open and update the checkmark.
- On Windows, use the native Close command for titled windows. Avoid
  duplicate commands. Declare `backgroundOnClose` for applications that
  remain running after the window closes. The framework supplies a separate
  Quit command that exits the process.
- Use `dialogDocument(html)` with `<dialog class="nicotine-dialog">` for a
  standard modal. Keep validation and saving in the app’s explicit action.
  For a nonmodal pane or popover, use `dismissDocument(html)`,
  `data-nicotine-dismiss` and an opener with `aria-controls`. The pane can
  cancel the `nicotine-dismiss` event. [Modal dialogs](js/nicotine/dialog/page.js) · [Dismissible panes](js/nicotine/dismiss.js)
- Persist window geometry, preferences, and user selections under a stable
  per-user identity. Restore state after relaunch, updates, and executable
  relocation. Apply defaults only when saved values are missing or invalid.

### Input

Support typing, selection, and standard editing shortcuts in all text fields,
including password fields. Test with dummy data and restore the clipboard.

On macOS, support hover in inactive windows. The first click must activate
the window and perform the intended action, including dragging. Implement
`acceptsFirstMouse:` in custom AppKit views and test native child controls
with another application focused. Route Edit actions through the responder
chain. Allow borderless editing windows to become key and main.

## Package and verify the application

Package the application’s JavaScript, selected adapters, assets, and readable
JavaScript dependencies with the release runtime for each target. Preserve
module paths and executable source so a reviewer can follow application
behavior from its entry point through its files, network requests, process
launches, and native calls. Do not minify, obfuscate, or conceal executable
source in encoded payloads. Validate input where it enters the application and
keep credentials out of source, logs, and packages.

Verify the final distribution, including nested packages. Match the runtime
components against trusted hashes for the platform release. Inspect everything
else, including Android DEX classes, native libraries, helpers, WebAssembly,
and embedded scripts. Reject builds containing executable code outside the
verified runtime unless it is readable JavaScript source. Report any component
that cannot be verified. HTML, CSS, images, fonts, and other data are allowed.
Scripts embedded in assets follow the same rule.

Pin the Nicotine revision the product was built against. Relay records it
in `nicotine.lock`. In the app’s `resource.json`, declare its `identifier`,
`title`, `version` and supported `platforms`. The packager follows the
entry module’s imports. Use `assets` for HTML, CSS, icons and other data,
and `modules` for additional JavaScript roots selected at runtime. Test a
packaged build from outside the checkout so missing files surface.
[Clock manifest](apps/clock/resource.json) · [Relay’s version pin](products/relay/nicotine.lock) · [Package inventory](tools/package.py)

Use the
[packaging guide](docs/BUILD.md#packaging) for target-specific tooling and
[verify the built package](tools/verify_build.py) after source or dependency
changes. Ship the release runtime. Reserve development runtimes and emulator
builds for local testing.

Exercise the packaged application on each declared platform using normal
launch, setup, and permission flows. Check first launch on a fresh system,
settings after relaunch and update, and behavior when optional facilities are
absent. Add focused regression tests for fixes. Report which targets were
tested and any known limitations. For a platform-specific release, advance the
affected deployment version and verify its published download or update feed.
