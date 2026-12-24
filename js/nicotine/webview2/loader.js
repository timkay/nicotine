import { wide, wideText } from '../text.js';

// The installed WebView2 runtime owns the browser and COM implementation.
// This adapter replaces only the SDK loader: discover its location and call
// its environment entry point. No browser or loader DLL is shipped by the app.
export function createWebViewEnvironment(app, completed) {
  const kernel = Native.library('kernel32.dll');
  const registry = Native.library('advapi32.dll');
  const system = new ArrayBuffer(48);
  kernel.void.GetSystemInfo(system);
  const architecture = {0:'x86', 9:'x64', 12:'arm64'}[new DataView(system).getUint16(0, true)];
  if (!architecture) throw Error('Unsupported WebView2 process architecture');
  const fixed = app.environment('WEBVIEW2_BROWSER_EXECUTABLE_FOLDER');
  const candidates = fixed ? [fixed] : [];
  if (!fixed) {
    const key = wide('SOFTWARE\\Microsoft\\EdgeUpdate\\ClientState\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}');
    for (const root of [-2147483646n, -2147483647n]) { // HKLM, then HKCU; 32-bit registry view.
      const buffer = new ArrayBuffer(65536), size = new Uint32Array([buffer.byteLength]);
      const result = registry.RegGetValueW(root, key, wide('EBWebView'), 0x20002, null, buffer, size.buffer);
      if (result === 2 || result === 3) continue;
      if (result) throw Error(`Cannot read installed WebView2 location (Windows error ${result})`);
      const directory = wideText(buffer);
      if (directory) candidates.push(directory);
    }
  }
  for (const directory of candidates) {
    const path = directory.replace(/[\\/]+$/, '') + '/EBWebView/' + architecture + '/EmbeddedBrowserWebView.dll';
    if (kernel.GetFileAttributesW(wide(path)) === -1) continue;
    // Native.library retains the module for the lifetime of the runtime. The
    // asynchronous completion handler is retained by the WebView adapter.
    const browser = Native.library(path);
    const profile = app.environment('WEBVIEW2_USER_DATA_FOLDER') || app.browserProfile.directory;
    return browser.CreateWebViewEnvironmentWithOptionsInternal(Native.u8(1), fixed ? 1 : 0, wide(profile), null, completed);
  }
  throw Error('Microsoft Edge WebView2 Runtime was not found. Install the Evergreen WebView2 Runtime, then reopen this app.');
}
