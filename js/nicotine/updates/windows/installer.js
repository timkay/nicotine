import { windowsCommandLine } from '../../windows-arguments.js';
import { currentPackage } from '../package-windows.js';
import { newerPackage } from '../policy-windows.js';
import { File } from '../../file.js';
import { sha256 } from '../../hash.js';
import { wide } from '../../text.js';
import { profileUUID } from '../../window-state.js';

export { windowsPackageRelease, newerPackage } from '../policy-windows.js';
export const installed = currentPackage();

// Only PowerShell runs the deployment. Its image, script, request and working
// directory all live outside WindowsApps, so no mapped package worker blocks replacement.
function worker(store, release, mode, process = null) {
  const token = profileUUID();
  const directory = store.root + '/msix-worker/' + token;
  const script = directory + '/package-worker.ps1';
  store.storage.writeText(script, File.fromModule(import.meta, './package-worker.ps1').text());
  const request = directory + '/request.json';
  const status = store.root + '/full-status-' + token + '.json';
  store.storage.writeText(request, JSON.stringify({release,mode,status,
    package:new FullAppStore(store).path(release),caller:process?.identity(),
    args:nicotine.args.filter(value => !value.startsWith('--nicotine-update-worker=')),
    commit:store.root + '/full-commit-' + token + '.json'}));
  const executable = store.storage.environment('SystemRoot') + '/System32/WindowsPowerShell/v1.0/powershell.exe';
  const command = [executable,'-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-Request',request];
  const kernel = Native.library('kernel32.dll');
  const info = new ArrayBuffer(104), handles = new BigUint64Array(3);
  new DataView(info).setUint32(0, 104, true);
  if (!kernel.CreateProcessW(wide(executable), wide(windowsCommandLine(command)),
      null, null, false, 0x08000000, null, wide(directory), info, handles.buffer))
    throw Error('Cannot start Windows package worker (' + kernel.GetLastError() + ')');
  try {
    if (mode === 'verify') {
      if (kernel.WaitForSingleObject(Native.pointer(handles[0]), 30000) !== 0)
        throw Error('Windows package verification timed out');
      const result = store.read('full-status-' + token);
      if (result?.status !== 'verified') throw Error(result?.error || 'Windows package verification failed');
    }
  } finally {
    kernel.CloseHandle(Native.pointer(handles[0]));
    kernel.CloseHandle(Native.pointer(handles[1]));
  }
  return token;
}
export class FullAppStore {
  constructor(store) { this.store = store; }
  path(release) {
    if (!installed || release?.kind !== 'msix' || release.identity !== installed.name ||
        release.publisher !== installed.publisher || release.architecture !== installed.architecture ||
        !newerPackage(release.packageVersion, installed.version) || !/^[a-f0-9]{64}$/.test(release.sha256))
      throw Error('Invalid Windows package update');
    return this.store.root + '/msix/' + release.sha256 + '.msix';
  }
  install(release, bytes) {
    if (bytes.byteLength !== release.bytes || sha256(bytes) !== release.sha256)
      throw Error('Windows package download checksum or size mismatch');
    this.store.storage.write(this.path(release), bytes);
    worker(this.store, release, 'verify');
    this.store.write('msix-verified-' + release.sha256, release);
  }
  verify(release) {
    try {
      const bytes = File.open(this.path(release)).bytes(128 * 1048576);
      return bytes.byteLength === release.bytes && sha256(bytes) === release.sha256 &&
        JSON.stringify(this.store.read('msix-verified-' + release.sha256)) === JSON.stringify(release);
    } catch (_) { return false; }
  }
}
export function requestFullUpdate(store, process, release) {
  if (!new FullAppStore(store).verify(release)) throw Error('Windows package update is not verified');
  const deferred = store.read('msix-deferred');
  if (deferred?.sha256 === release.sha256 && !['deferred','failed'].includes(store.read('full-status-' + deferred.token)?.status))
    throw Error('Windows is preparing the next-launch update. Try restart again shortly.');
  return worker(store, release, 'restart', process);
}
export function deferUpdate(store, release) {
  if (!new FullAppStore(store).verify(release)) throw Error('Windows package update is not verified');
  const previous = store.read('msix-deferred');
  if (previous?.sha256 === release.sha256 && store.read('full-status-' + previous.token)?.status !== 'failed') return;
  const token = worker(store, release, 'defer');
  store.write('msix-deferred', {sha256:release.sha256,token});
}
