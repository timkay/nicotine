import { File } from './file.js';
import { Storage, runtimeBytes } from './storage.js';
import { executableApplication } from './process.js';

function writeChanged(storage, path, bytes, executable = false) {
  try {
    const previous = new Uint8Array(File.open(path).bytes());
    const current = new Uint8Array(bytes);
    if (previous.length === current.length && previous.every((byte, index) => byte === current[index])) return;
  } catch (_) { /* First extraction or missing support file. */ }
  storage.write(path, bytes, executable);
}

function copySupport(storage, executable, root) {
  const directory = executable.replace(/[\\/][^\\/]+$/, '');
  for (const name of File.directory().runtime_files?.[nicotine.platform] || []) {
    if (/[\\:\0]/.test(name) || name.split('/').some(part => !part || part === '..' || part === '.')) throw Error('Invalid runtime support path');
    writeChanged(storage, root + '/' + name, File.open(directory + '/' + name).bytes());
  }
}

// A generic Launch accepts a signed bundle argument. A bare native engine
// starts from its own NAME.nic companion, including on signed macOS installs.
export function prepareBundleLauncher(storage = new Storage()) {
  if (!nicotine.packaged || executableApplication() === 'com.thingcontrol.launch')
    return bundle => [nicotine.executable, bundle];
  const bytes = runtimeBytes();
  if (String.fromCharCode(...new Uint8Array(bytes.slice(-8))) === 'NICOPK05') {
    const identity = File.directory().source_sha256;
    if (!/^[a-f0-9]{64}$/.test(identity)) throw Error('Missing runtime package identity');
    const root = storage.userDirectory() + '/runtimes/' + identity;
    const runtime = root + '/' + (nicotine.platform === 'windows' ? 'nicotine.exe' : 'nicotine');
    copySupport(storage, nicotine.executable, root);
    writeChanged(storage, runtime, bytes, true);
    return bundle => [runtime, bundle];
  }
  return bundle => {
    if (!bundle.endsWith('.nic')) throw Error('Expected a cached source bundle');
    const executable = bundle.slice(0, -4);
    const root = executable.replace(/[\\/][^\\/]+$/, '');
    copySupport(storage, nicotine.executable, root);
    writeChanged(storage, executable, bytes, true);
    return [executable];
  };
}
