# Desktop clipboard

`adapter.js` selects GTK on Linux, NSPasteboard on macOS, or Win32 on Windows.
The Linux parent must initialize GTK. A separate Qt viewer can use the
parent's clipboard bridge. No extra libraries are bundled or added to the runtime.

On Hyprland with a Wayland session, text reads use the installed `wl-paste`
command from `wl-clipboard`. This avoids relying on keyboard focus in the GTK
main process while a separate Qt remote viewer is active. Reads are asynchronous,
limited to the existing text size, and cancelled after two seconds or on close.
Empty text and a missing text offer remain distinct. No shell, temporary text
file or clipboard-bearing command argument is used. GTK writes and image access,
other Linux desktops, macOS and Windows retain their existing paths.

`node tests/test_relay_wayland_clipboard.cjs` tests bounded reads and cleanup.
`python3 tools/test_relay_wayland_clipboard.py DEVELOPMENT_LAUNCH` checks a real
unfocused Unicode text read on Hyprland and conditionally restores prior text.
This validates local reads; remote paste and remote-to-local writes require
separate live validation.

```js
const clipboard = new Clipboard();
clipboard.read((error, text) => {
  // null means unchanged/non-text; the empty string is valid plain text.
}, true); // force a snapshot when the active remote changes
clipboard.write('Remote plain text');
clipboard.close();
```

`read(callback, force = false)` may finish immediately on macOS and Windows;
GTK requests text asynchronously. Only one GTK request is outstanding at a
time. A concurrent read returns `null`; the caller retains any pending forced
snapshot until its previous request settles. `close()` disconnects signals,
releases owned native objects, and suppresses in-flight GTK completion.

`readContent(callback, force, encoded = false)` additionally returns a bounded image object when
an image is available; `writeImage(image)` writes it through the selected native
adapter. The ordinary `read` and `write` methods retain their text-only contract.
The coordinator uses image-aware access only for a compatible remote protocol.
Apple sessions request encoded images: GTK produces PNG, and macOS preserves
PNG/TIFF pasteboard bytes. Windows reads DIB pixels, which the viewer converts
to PNG. Incoming encoded images use GTK's pixbuf loader, NSPasteboard, or
Windows Imaging Component; these are installed OS libraries, not bundled codecs.
The caller handles any protocol-specific framing after the local read.

Owner changes, pasteboard change counts, and Windows clipboard sequence numbers
avoid repeated transfers. Successful writes suppress their own echo, while a
forced read still returns the current text. Text is limited to 1 MiB minus 64
bytes of UTF-8, leaving room for protocol framing. NULs and oversized writes
are rejected before replacing the clipboard. No clipboard text is logged,
stored in files or transmitted by this component. The calling application
controls remote transport and enablement.

Linux validation uses an isolated X server and synthetic text:

```sh
XVFB_PATH=/path/to/Xvfb python3 tests/test_relay_clipboard.py
# Win32 ABI and ownership checks, with a temporary Wine prefix on private Xvfb:
XVFB_PATH=/path/to/Xvfb python3 tests/test_relay_clipboard.py --wine
```

This exercises Unicode, empty text, owner notifications, unchanged/forced
snapshots, self-write suppression, maximum-size text, oversized external text,
invalid writes, and cleanup without accessing the user's clipboard.
Win32 clipboard calls also pass under Wine, including the hidden HWND owner,
Unicode surrogate pairs, clipboard sequence changes and transferred memory
ownership. Native macOS and actual Windows desktop validation remain pending.
