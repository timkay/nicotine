# Windows Dock adapter

The Windows app-owned adapters use installed user32.dll, kernel32.dll and Edge
WebView2. No runtime, src/, bootstrap, native host, signing, or deployment changes
are required. The shared protocol and Dock application remain the policy owners.

`dock/windows.js` verifies the live host PID before parenting the separate guest
HWND into a host-owned STATIC container. It preserves standalone geometry,
styles, owner and hidden state. Protocol-2 startup uses the shared
`DockGuest.startupPending` getter and `open()` rendezvous. The host watches the
registration directory with FindFirstChangeNotificationW and a nonblocking wait;
there is no browser scan timer.

Before destroying containers, the host sends WINDOWS_DOCK_EJECT synchronously:
wParam 1 invokes closeWindow/requestClose; 0 detaches for eject or reload.
SendMessageTimeoutW retains a container if its guest cannot acknowledge.
Ejected children have already unparented and are untouched by native Close.
The shared onDockShutdown hook sets closeDockGuests before this native handshake.

## Abrupt host termination

On the tested Windows desktop, TerminateProcess destroys the foreign child HWND
without dispatching the guest's WM_DESTROY procedure. Its HWND timer disappears,
although the guest process remains alive. Waiting only in GetMessageW therefore
cannot run the shared recovery poll.

The WebView2 adapter keeps dockable guests' message pumps independent of that
HWND with MsgWaitForMultipleObjectsEx/PeekMessageW. It detects a lost docked HWND,
releases the dead controller without calling its geometry/chrome hooks, and
recreates the native view in the same process. The existing app object and saved
standalone geometry/preferences survive. A background guest stays hidden.
The rebuilt page reloads: unsaved DOM-only state is not preserved. Non-dockable
windows retain the existing GetMessageW path. The recovery wait does not scan
files or call into the page while idle.

The Windows WebView2 adapter also maps Dock's windowAction bridge before document
execution. Dock selects the shared desktop adapter, so its unused Windows adapter
re-export is not relied upon.

## Repeatable source validation

Use an existing explicitly marked development engine only for isolated tests:

```powershell
python tools/test_dock_windows_app.py --source-runtime PATH --output NEW_DIRECTORY
python tools/test_dock_windows_app.py --source-runtime PATH --output NEW_DIRECTORY --case crash
python tools/test_dock_windows.py --source-runtime PATH --output NEW_DIRECTORY --crash-probe
```

The first runner executes the unchanged actual Dock entry through
`apps/dock/windows-test.js`. The observer only exposes state and routes test
commands through Dock's existing handler. It tests native Close, ordinary versus
background policy, startup restore, real source-monitor reload, crash recovery,
and subsequent attach/eject. The fixture subclasses WM_SHOWWINDOW synchronously
to detect an unwanted standalone show, and requires a fresh browser reply.
It never writes startupPending. It uses separate processes and isolated
LOCALAPPDATA/APPDATA profiles. The fixture's background policy exercises the
shared AppLifecycle policy used by Mesh/Relay; the full network apps themselves
are not launched. The second runner retains the native menu, checkbox, viewport,
resize and exact eject-geometry tests.

A full app run reports shared_findings and exits nonzero if the current shared
Dock policy redocks an ejected live app on startup. windows_passed distinguishes
that finding from Windows adapter failures. The focused crash case can pass
independently. No public publication occurs.

Production data locations are %LOCALAPPDATA%/Nicotine/dock for host/guest records
and %LOCALAPPDATA%/nicotine/<app-id>/window.json for saved standalone state. On
Windows those differently cased Nicotine directory names refer to one directory.
Dock preferences are in %LOCALAPPDATA%/nicotine/dock/dock.json.

Native drawing guests (including Controls/Ping) are not wired to this WebView2
adapter. Their Windows adapters need equivalent install, poll, startup-show,
message, geometry and crash-recovery integration before claiming all-app
support. Linux/macOS and other Windows/DPI configurations are untested here.

## Patch reconciliation, October 28, 2026

Restored the host-crash recovery and Dock windowAction bridge from the October
20 follow-up while retaining the current caption-menu and fixture keyboard checks.
Windows source tests passed with the existing marked development runtime:

```powershell
python tools/test_dock_windows.py --source-runtime .cache/development-windows/nicotine.exe --case crash --output .cache/dock-patch-reconciliation-crash-20261028
python tools/test_dock_windows_app.py --source-runtime .cache/development-windows/nicotine.exe --output .cache/dock-patch-reconciliation-app-20261028
```

The actual-app test covers startup without a standalone flash, tab activation,
Close/background/eject policy, roster restoration, automatic reload, host-crash
recovery with exact saved bounds, hidden background policy, and reattachment.
These are Windows source results. Other platforms and signed release packages
were not exercised by this reconciliation. No runtime source was changed.
