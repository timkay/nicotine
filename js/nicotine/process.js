import { routedArguments } from './application-context.js';
import { encodeText } from './encode-text.js';
import { bundleIdentity } from './bundle-identity.js';

const executableIdentities = new Map();

export function executableApplication(runtime = nicotine) {
  let identifier = executableIdentities.get(runtime.executable);
  if (!identifier) {
    for (const path of [runtime.executable, runtime.executable + '.nic']) {
      try { identifier = bundleIdentity(path)?.identifier; } catch (_) {}
      if (identifier) break;
    }
    if (!identifier) throw Error('Cannot identify the executable\'s startup application');
    executableIdentities.set(runtime.executable,identifier);
  }
  return identifier;
}

// An external bundle may be an update of this executable's own app, or an app
// opened by Launch. Only the latter needs a positional bundle argument.
export function applicationCommand(args = [], runtime = nicotine) {
  let source = !runtime.packaged;
  if (runtime.packaged && runtime.externalBundle) {
    const identifier = executableApplication(runtime);
    source = identifier === 'com.thingcontrol.launch';
    if (!source) {
      const directory = runtime.directory();
      const app = directory.components?.[directory.entry.replace(/[^/]+$/, 'resource.json')];
      if (identifier !== app?.identifier) throw Error('Selected bundle does not match the executable\'s startup application');
    }
  }
  return [runtime.executable, ...(source ? [runtime.entry] : []), ...(runtime === nicotine ? routedArguments(args) : args)];
}

// Arguments for a fresh instance, retaining the selected source and app options.
export function restartArguments() {
  return applicationCommand(nicotine.args);
}

export function nativeArguments(values) {
  const strings = values.map(value => encodeText(value + '\0'));
  return {strings, pointers: new BigUint64Array([...strings.map(value => Native.address(value)), 0n])};
}
