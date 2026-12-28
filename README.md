# Nicotine

**Build cross-platform apps that humans and AI can read before they run.**

Nicotine is an AI-first JavaScript platform for Linux, macOS, Windows, Android, and iOS. Build for five operating systems from one codebase. Keep the downloads small and the source easy to review. For new application projects, Nicotine is a lightweight replacement for Electron and Tauri **(and Bun and Rattle!)**.

Nicotine builds on **QuickJS**, the JavaScript engine by Fabrice Bellard and Charlie Gordon. Bellard also created FFmpeg and QEMU. [QuickJS](https://bellard.org/quickjs/) · [Fabrice Bellard’s projects](https://bellard.org/)

## What AI-first means

Imagine asking an AI agent to change how a remote desktop handles the clipboard. To make a good change, it needs to see which computer has focus, who receives a paste, what happens when you switch desktops, and how each operating system handles the clipboard.

Nicotine is designed for **AI authoring, inspection, reasoning, and revision**. Keeping the implementation compact lets more of that related behavior fit in one AI context window. You and your agent can follow the whole path, make a change, and review its consequences together. The app can run entirely on the device without an AI service.

## What fits in a Nicotine app?

| Application | What it does | Package size |
| --- | --- | ---: |
| [Relay](https://github.com/timkay/relay) | Move between remote desktops at a screen edge, keep one live region in a window, or use Apple High Performance screen sharing from Windows or Linux. | **1.10 MB** Linux · **1.30 MB** Windows · **1.84 MB** macOS |
| [Authenticator Keyboard](https://github.com/timkay/authenticator-keyboard) | Generate one-time codes on a phone and type them on a paired computer over Bluetooth. | **1.80 MB** Android ARM64 development APK |
| [Nok Bot](https://nicotine.thingcontrol.com/apps/nok-bot/) | Run the Grok Bot interface and its local services on Nicotine and NodeBox. This independent demo makes the case for SpaceXSI to adopt Nicotine. | **20.62 MB** Linux · **20.88 MB** Windows · **20.69 MB** macOS |

Relay and Authenticator Keyboard have separate source repositories. Each pins the Nicotine revision it uses in `nicotine.lock`. Package sizes are decimal MB. The desktop figures are published downloads. Authenticator Keyboard’s figure is from a local Android 0.1.0 debug build. [Release catalog](https://nicotine.thingcontrol.com/catalog.json)

### How small is a full remote desktop client?

The Windows x64 installer for Relay is **1.30 MB**. For comparison, the 1Remote 1.3.2 .NET 10 x64 installer is **16.86 MB**, and RustDesk 1.5.5 for Windows x64 is **26.87 MB**. Relay includes RDP, VNC, and Apple High Performance screen sharing. [Relay MSIX](https://nicotine.thingcontrol.com/downloads/relay/relay_1.1.617.0_x64.msix) · [1Remote installers](https://github.com/1Remote/1Remote/releases/tag/1.3.2) · [RustDesk installers](https://github.com/rustdesk/rustdesk/releases/tag/1.5.5)

### The same Grok Bot interface in a smaller download

Nok Bot runs Grok Bot’s original interface, coordinator, and local execution service. The demonstration uses Grok Bot 1.12.1 on all three desktop platforms. Its largest download is under 21 MB.

| Platform | Grok Bot 1.12.1 | Nok Bot 1.12.1.71 | Download reduction |
| --- | ---: | ---: | ---: |
| Linux x64 | [123.57 MB](https://downloads.cursor.com/grokbot/stable/b7c6a05d82b157970fbf2382ac471b2de739bf00/linux/x64/grok-bot_1.12.1_amd64.deb) | 20.62 MB | **83.3%** |
| Windows x64 | [131.80 MB](https://downloads.cursor.com/grokbot/stable/win32-x64/1.12.1/Grok_Bot_1.12.1_Setup.exe) | 20.88 MB | **84.2%** |
| macOS on Apple silicon | [170.78 MB](https://downloads.cursor.com/grokbot/stable/darwin-arm64/1.12.1/Grok_Bot_1.12.1.dmg) | 20.69 MB | **87.9%** |

These figures measure each product’s complete download for that platform. Packaging formats and system dependencies differ. [Nok Bot downloads](https://nicotine.thingcontrol.com/apps/nok-bot/)

## Review an app before you install it

A remote desktop app can see your screen, handle passwords, and exchange clipboard contents. Before you install it, you might want to know whether a computer in the background can read a password you just copied. A publisher signature identifies who signed a release. Answering the clipboard question takes a look at the code that actually ships.

Nicotine packages executable JavaScript as readable source. With a Nicotine source bundle, you can inspect the application, its platform adapters, and the framework code it includes before you launch anything. You can give an AI agent that exact bundle and ask it to investigate a specific risk.

### Try a pre-install review with Relay

From a checkout of this repository, download the example bundle and extract it to a new directory. The package tool reads the files without starting Relay.

```sh
curl -fL https://nicotine.thingcontrol.com/bundles/relay-v0.1.620.nic -o relay.nic
python3 tools/package.py extract relay.nic relay-review > relay-inventory.json
```

Open the extracted directory in your coding assistant and try this prompt.

> Review these files without executing the app. Start at `apps/relay/app.js`. When I copy a password, which remote computers can receive it? Trace the active connection, what happens when I change desktops, and what gets logged. Show me the files and lines that support each finding. Flag anything you cannot determine from this bundle.

You can ask the same questions about file access, network destinations, background processes, or native calls. For updates, compare the old and new bundles and ask what changed. Review the exact version you plan to run. If you trust a particular runtime release, you can check its hash against a trusted copy and focus your review on the application and the native libraries it calls. AI review can miss problems. [Package inspection tools](tools/package.py)

## Build for five operating systems

A Nicotine app can share its state, validation, layout, drawing, and control flow across desktop and mobile. Choose the targets you support. The framework supplies shared behavior and selects platform implementations. Add a JavaScript adapter when a particular device needs something special.

[Clock](apps/clock/app.js) is a small working example. One application class draws the face, handles clicks and keys, and runs the stopwatch and split timer on all five platforms. Change the hands in `draw()` or the timing rules in `startOrSplit()`. The OS-specific code lives in the [adapters](apps/clock/adapter/).

| What you’re building | What you can reuse |
| --- | --- |
| A desktop or mobile interface | Native drawing, HTML in system WebViews, window placement, menus, toolbars, dialogs, and themes. [Application classes](AGENTS.md#application-classes-and-windows) |
| An app people use every day | A Settings panel for your own preferences, update delivery, logs, issue reporting, background operation, and single-instance activation. [Settings](AGENTS.md#settings) · [Window lifetime](AGENTS.md#window-lifetime) |
| A networked or device-aware app | HTTP, WebSockets, LAN discovery, clipboard access, screen capture, speech, secure storage, notifications, and document pickers. [Platform support](AGENTS.md#use-platform-services) |
| A command or service | BusyBox utilities, NodeBox support for compatible Node.js programs and npm packages, and multiple process roles in one app. [Commands and NodeBox](AGENTS.md#busybox-command-line-utilities) |

## How Nicotine keeps apps small

**Start from first principles.** Express application behavior directly in high-level JavaScript. Build a feature from the few framework and operating-system operations it needs. A pure Nicotine app uses the published runtime and framework plus facilities already present on its target system.

**Call native APIs directly.** Nicotine’s native call bridge uses the runtime representations of your arguments to prepare reusable code for calling a native function. Application code and platform adapters can reach new functions without a separately compiled wrapper or a separate parameter description for each one. [Native call example](AGENTS.md#call-native-apis-from-javascript)

**Use what’s installed.** Adapters can detect available components, choose a compatible implementation, and suggest installations that improve the experience. For example, Relay checks whether the installed Qt WebEngine works before offering it as a video viewer on Linux.

**Share work between processes.** A single package can contain a window, a NodeBox service, and background workers. On Linux, a supervisor can decompress the bundle once before forking workers. Each child starts with the expanded bundle already available, and Linux shares unchanged memory pages. [Multiple processes](AGENTS.md#run-several-processes-from-one-application)

## Try it

Build the [Linux development runtime](docs/BUILD.md#linux-development-runtime), then run Clock from the repository root.

```sh
.cache/development-linux/nicotine apps/clock/app.js --fg
```

To render the clock face to a PNG for visual review, append `--render clock.png`. Run `python3 tools/products.py` to check out Relay and Authenticator Keyboard and link them under `apps/`.

[Application authoring guide](AGENTS.md) · [JavaScript modules](js) · [Native runtime](src) · [Package a release](docs/BUILD.md#packaging)

## License

Copyright (c) 2026 Tim Kay. Nicotine is available under the [MIT License](LICENSE).

Third-party components retain their own licenses. Run `nicotine --licenses` for the notices embedded in your runtime. [Runtime notices](src/licenses) · [Vendored sources](vendor) · [JavaScript modules](js)
