import { windowsCommandLine } from './windows-arguments.js';
import { wide } from './text.js';
import { startupArguments } from './startup-command.js';

// Per-user registration, shared by native and webview windows.
export function loginStartup(app, getArguments = startupArguments, valueName = app.title) {
  const registry = Native.library('advapi32.dll');
  const currentUser = -2147483647n;
  const key = wide('Software\\Microsoft\\Windows\\CurrentVersion\\Run');
  const name = wide(valueName);
  // Windows command-line quoting also handles trailing backslashes and quotes.
  return {
    enabled() {
      const size = new Uint32Array([65536]).buffer;
      return registry.RegGetValueW(currentUser, key, name, 2, null, new ArrayBuffer(65536), size) === 0;
    },
    set(enabled) {
      if (app.selfTest) return true;
      if (enabled) {
        const command = wide(windowsCommandLine(getArguments()));
        app.check(registry.RegSetKeyValueW(currentUser, key, name, 1, command, command.byteLength) === 0,
          'Cannot enable Start at login');
      } else {
        const result = registry.RegDeleteKeyValueW(currentUser, key, name);
        app.check(result === 0 || result === 2, 'Cannot disable Start at login');
      }
      return true;
    }
  };
}

export { startupArguments };
export function windowLogin(app, {getArguments, valueName = app.title} = {}) {
  return loginStartup(app, getArguments, valueName);
}
