# Nicotine

Nicotine is an **AI-first JavaScript runtime and application framework** for cross-platform development on macOS, Windows, Linux, Android, and iOS. It is a lightweight replacement for Electron and Tauri (and Bun and Rattle!).

Nicotine is built on [QuickJS](https://bellard.org/quickjs/), written by Fabrice Bellard and Charlie Gordon. Bellard also created [FFmpeg and QEMU](https://bellard.org/).

## AI-first development

Nicotine is ideal for AI authoring, debugging, and review because **the entire application fits in the context window**.

The application, framework, and platform adapters are written in JavaScript. Application-specific behavior is implemented from first principles using native operations (whatever facilities are available to the base operating systems) directly. The code ordinarily required to bind each native function to JavaScript is generated automatically at runtime. This reduces the size and complexity of the application code, which speeds implementation, review, distribution, and maintenance.

In a pure Nicotine application, the standard runtime is the only compiled code distributed. The bootstrap, framework, platform adapters, application, and dependencies are distributed as readable JavaScript source. Even the QR decoder in Authenticator Keyboard is JavaScript.

## Application size

**Nicotine applications are a fraction of the size of comparable applications.** Relay, for example, supports RDP, VNC, and Apple High Performance screen sharing in a 1.3 MB download.

| Application | Nicotine package | Comparable packages |
| --- | ---: | --- |
| [Relay](https://github.com/timkay/relay) · Remote desktop | **1.3 MB** | [1Remote](https://github.com/1Remote/1Remote/releases/tag/1.3.2) 17 MB · [RustDesk](https://github.com/rustdesk/rustdesk/releases/tag/1.5.5) 27 MB |
| [Authenticator Keyboard](https://github.com/timkay/authenticator-keyboard) · One-time passwords | **0.9 MB** | [Google Authenticator 7.2](https://www.apkmirror.com/apk/google-inc/authenticator/google-authenticator-7-2-release/google-authenticator-7-2-6-android-apk-download/) 4.7 MB · [Aegis Authenticator](https://github.com/beemdevelopment/Aegis/releases/tag/v3.4.3) 7 MB |
| [Nok Bot](https://nicotine.thingcontrol.com/apps/nok-bot/) · Grok Bot demonstration | **21 MB** | [Grok Bot](https://downloads.cursor.com/grokbot/stable/win32-x64/1.12.1/Grok_Bot_1.12.1_Setup.exe) 132 MB |

*Rounded package sizes for Windows x64 and Android. Authenticator Keyboard 0.1.2 is the signed ARM64 release APK before Play processing. Google Authenticator is a split APK bundle. Individual Play Store downloads vary by device. Package contents and system prerequisites vary.* [Release catalog](https://nicotine.thingcontrol.com/catalog.json)

### Examples
* [Inspector](https://github.com/timkay/inspector) lets you read the JavaScript inside a Linux executable or examine the requested permissions in a Google Maps APK. Both examples include screenshots.

* Relay is a full-featured replacement for any remote desktop application, built on Nicotine, and maintained in its own repository.

* Authenticator Keyboard duplicates Google Authenticator, adds useful improvements, and features a built-in Bluetooth keyboard, so that 6-digit codes can be sent directly to a computer waiting on authentication. It is maintained in its own repository.

* Nok Bot was developed to demonstrate why SpaceXSI and other AI companies should use Nicotine. Grok Bot’s original interface, coordinator, and local execution service are retained literally in Nok Bot, but run on Nicotine and Nicotine NodeBox (Node-compatible). The Windows download (for example) was reduced from 132 MB to 21 MB, an **84% reduction**.

## Independent review before installation

A Nicotine signed application binary can be reviewed easily by any AI agent (or even a human). The binary contains a tiny Nicotine runtime (maintained, signed, and distributed by Thing Control) plus JavaScript source code. The compiled runtime can be checked against a trusted release by checksum. For example, the Android bytecode and native library in the Authenticator Keyboard ARM64 release APK and the Checklist ARM64 reference build are byte-for-byte identical. The agent reviews the source code to look for any funny business.

Google Play adds protection code to some APKs. For Authenticator Keyboard 0.1.2, the unprotected ARM64 splits match the developer APK’s Android bytecode, native library, and signed JavaScript bundle. In the protected splits, only the Android bytecode differs among these three components.

> Review the entire application without installing or running it. Are there security vulnerabilities, privacy risks, or operations unrelated to its stated purpose? What privileges are required? Trace sensitive data through storage, logging, and transmission. Cite the evidence you find in the downloaded package and identify any components you could not assess.

## Porting from Electron or Tauri

An existing HTML, CSS, and JavaScript renderer can be transplanted directly into a Nicotine harness. The principal porting work is often concentrated in the host interface exposed through Electron’s preload scripts and IPC handlers or through Tauri’s commands and plugins. Nicotine supports native JavaScript as a harness, in a web view, and also as a Node-compatible implementation.

### Host and renderer

The application host runs in QuickJS. The renderer runs in a separate JavaScript environment provided by the web view. Although both sides are written in JavaScript, each has its own object graph and event loop. The application defines the message protocol between them.

### Node.js dependencies

NodeBox provides CommonJS and ES module loading, npm package resolution, and implementations of selected Node.js APIs. Compatibility depends on the operations used by a package and its transitive dependencies. For example, the Express 5.3.0 test covers an HTTP route on all three desktop platforms. Native `.node` add-ons require separate treatment. A library with a C ABI can often be called directly from JavaScript. [Compatibility inventory](js/node/runner/resource.json) · [Built-in modules](js/node/runner/modules/)

### Native API access

A native call can be added after the runtime has been built. On first use, the native call bridge resolves the symbol and prepares a reusable calling sequence from the runtime representations of the arguments and the specified return type.

For example, to call `libm`’s `ldexp` function:

```js
const math = Native.library('libm.so.6'); // only one time per application
math.f64.ldexp(3.0, 2);  // Establishes (f64, i32) -> f64
math.f64.ldexp(1.5, 3);  // Reuses the calling sequence
```

The `.f64` qualifier specifies the return type. The first argument’s representation determines how it is passed. It is important to use literals of the correct data type (`3.0`, not `3`), so that the correct calling harness is generated. No separate wrapper or per-function declaration is required. [Native calling conventions](AGENTS.md#call-native-apis-from-javascript)

## Cross-platform framework

A Nicotine application is a subclass of a framework class. Relay’s desktop interface is implemented as a `WebViewWindow`. Clock subclasses `BasicWindow` and draws directly to a native surface. Each application's drawing, timing, and input handling are shared across all five platforms. Platform-specific operations are implemented in JavaScript adapters. [Clock](apps/clock/app.js) · [Clock adapters](apps/clock/adapter/)

| Framework services | Capabilities |
| --- | --- |
| [User interface](AGENTS.md#application-classes-and-windows) | Native drawing, system WebViews, window placement, menus, toolbars, dialogs, and themes |
| [Application management](AGENTS.md#settings) | Application preferences, software updates, logging, issue reporting, background operation, and single-instance activation |
| [Platform services](AGENTS.md#use-platform-services) | HTTP, WebSockets, local network discovery, clipboard access, screen capture, speech recognition, secure storage, notifications, and document selection |
| [Commands and services](AGENTS.md#busybox-command-line-utilities) | BusyBox utilities, NodeBox support for compatible Node.js programs and npm packages, and multiple processes within one application |

## Packaging and deployment

A single runtime build for each target can be reused across application releases. The packager follows the module graph from the application entry point. The application manifest identifies additional module roots, assets, and supported platforms. Application and adapter changes can therefore be distributed as source against a fixed runtime release. [Packager](tools/package.py) · [Clock manifest](apps/clock/resource.json)

A pure Nicotine application requires no additional software beyond Nicotine and a standard installation of the target operating system. Where several implementations are available, the adapter can select one dynamically. Relay probes the installed Qt WebEngine on Linux before offering it as a video viewer. Additional components can be recommended when they would improve performance or add functionality.

A single package can contain a graphical application, a NodeBox service, and background workers. On Linux, a single-threaded supervisor can decompress the bundle before forking. Workers that continue in the inherited runtime avoid repeated decompression and share unchanged pages by copy-on-write. Launching a new executable with `exec` discards that address space. [Process model](AGENTS.md#run-several-processes-from-one-application)

## Development

[Linux build instructions](docs/BUILD.md#linux-development-runtime) · [Application development guide](AGENTS.md) · [JavaScript modules](js) · [Native runtime](src) · [Release packaging](docs/BUILD.md#packaging)

The Linux development runtime accepts an application entry module directly.

```sh
.cache/development-linux/nicotine apps/clock/app.js --fg
```

The command `python3 tools/products.py` checks out the pinned revisions of Inspector, Relay and Authenticator Keyboard under `products/` and links their application directories under `apps/`.

## License

Copyright (c) 2026 Tim Kay. Nicotine is available under the [MIT License](LICENSE).

Third-party components retain their own licenses. The notices embedded in the runtime are available with `nicotine --licenses`. [Runtime notices](src/licenses) · [Vendored sources](vendor) · [JavaScript modules](js)
