# Windows WebView adapter

`loader.js` discovers the stable Evergreen runtime in the 32-bit registry view:
HKLM, then HKCU, `Software/Microsoft/EdgeUpdate/ClientState/{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}`,
value `EBWebView`. It selects the process architecture with GetSystemInfo and
loads `EBWebView/<architecture>/EmbeddedBrowserWebView.dll`. The existing native
bridge forwards to `CreateWebViewEnvironmentWithOptionsInternal`; existing COM
callbacks create the browser. Libraries remain loaded until process exit.

The browser runtime is installed by Windows/Microsoft, not bundled here.
`WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` explicitly selects a fixed runtime, and
`WEBVIEW2_USER_DATA_FOLDER` overrides profile storage. No automatic downloads,
registry writes, channel selection, or SDK policy overrides are performed.
`NICOTINE_WEBVIEW2_LOADER` is no longer used.

The public webview project's loader demonstrates this internal entry point and
registry layout: https://github.com/webview/webview/blob/master/core/include/webview/detail/platform/windows/webview2/loader.hh
Our implementation uses Nicotine's native calls; it is not copied C++ code.

Run `python3 tests/test_webview2_loader_wine.py` for real Win64 registry, DLL and
COM callback tests against a test DLL. This is not a browser-rendering test.
Run the WebView lifecycle tests and AIM on actual Windows for acceptance.
