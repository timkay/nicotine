import { File } from '../../file.js';
import { sha256 } from '../../hash.js';
import { readSignedLinuxBundle } from './signed-bundle.js';
import { encodeText } from '../../encode-text.js';
import { utf8 } from '../../text.js';
import { FullAppPaths, safeFullAppPath, verifyExternalAssets } from './archive.js';
import { nativeArguments } from '../../process.js';
import { WindowProcess } from '../../window-process/adapter.js';
import { profileUUID } from '../../window-state.js';
import { MAX_FULL_APP } from '../policy.js';
import { prepareInPlace, inPlaceAdapter } from './in-place-storage.js';
import { installInPlace, rollbackInPlace } from './in-place.js';

const MAX_FILES = 4096;
const RENAME_NOREPLACE = 1;
const RENAME_EXCHANGE = 2;

// A failed process query does not prove that the app has exited. In
// particular, never roll back its executable while its identity is uncertain.
function updateProcessAlive(process, identity) {
  if (!identity || !Number.isSafeInteger(identity.pid) || identity.pid <= 0) return false;
  let current;
  try { current = process.startTime(identity.pid); }
  catch (_) { return true; }
  if (current === null) return false;
  return current === undefined || typeof identity.startTime !== 'string' || current === identity.startTime;
}

function checkedBundle(release, executable, identifier) {
  if (executable.byteLength < 128) throw Error('Full-app executable is truncated');
  const magic = new Uint8Array(executable, 0, 4);
  if (magic[0] !== 127 || magic[1] !== 69 || magic[2] !== 76 || magic[3] !== 70)
    throw Error('Full-app runtime is not a Linux executable');
  const {manifest, runtimeBytes, readFiles} = readSignedLinuxBundle(executable);
  if (sha256(executable.slice(0, runtimeBytes)) !== manifest.runtime_sha256)
    throw Error('Full-app runtime does not match the signed bundle');
  const app = manifest?.components?.[manifest.entry?.replace(/[^/]+$/, 'resource.json')];
  if (app?.identifier !== identifier || app.version !== release.version ||
      !app.platforms?.includes('linux') || manifest.runtime_version !== release.runtimeVersion)
    throw Error('Full-app identity, platform or version mismatch');
  return {app, manifest, readFiles};
}

function validateAssets(bundle, files, directories, executableName) {
  const prefix = bundle.manifest.entry.replace(/[^/]+$/, '');
  verifyExternalAssets(bundle.app, files, directories, names => {
    const records = bundle.readFiles(names.map(name => prefix + name));
    const manifests = new Map();
    for (const name of names) {
      const record = records.get(prefix + name);
      if (!record) throw Error('Signed external asset manifest is missing');
      manifests.set(name, JSON.parse(utf8(record)));
    }
    return manifests;
  }, executableName);
}

// Enumerate the installed tree without following symbolic links, so added or
// replaced files cannot evade the manifest and receipt checks on later launch.
function installedFiles(directory) {
  const glib = Native.library('libglib-2.0.so.0'), files = [], directories = [];
  if (glib.g_file_test(directory, 2) || !glib.g_file_test(directory, 4))
    throw Error('Invalid full-app generation directory');
  function visit(relative) {
    const path = relative ? directory + '/' + relative : directory;
    const dir = glib.ptr.g_dir_open(path, 0, null);
    if (Native.isNull(dir)) throw Error('Cannot read full-app directory');
    try {
      for (;;) {
        const entry = glib.str.g_dir_read_name(dir);
        if (!entry) break;
        const name = relative ? relative + '/' + entry : entry;
        if (!safeFullAppPath(name) || files.length + directories.length >= MAX_FILES)
          throw Error('Unsafe installed full-app path');
        const item = directory + '/' + name;
        if (glib.g_file_test(item, 2)) throw Error('Full-app symbolic link');
        if (glib.g_file_test(item, 4)) { directories.push(name); visit(name); }
        else if (glib.g_file_test(item, 1)) files.push(name);
        else throw Error('Invalid full-app file type');
      }
    } finally { glib.void.g_dir_close(dir); }
  }
  visit('');
  return {files, directories};
}

// Install each full delivery beside earlier versions in private app storage.
// Never overwrite a mapped runtime or a support library used by another app.
export class FullAppStore {
  constructor(store) { this.store = store; this.storage = store.storage; }
  directory(release) {
    if (release?.kind !== 'full' || !/^[a-f0-9]{64}$/.test(release.sha256) ||
        typeof release.executable !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(release.executable)) throw Error('Invalid full-app update');
    return this.store.root + '/full/' + release.sha256;
  }
  path(release) { return this.directory(release) + '/' + release.executable; }
  install(release, bytes) {
    const directory = this.directory(release);
    if (bytes.byteLength !== release.bytes || bytes.byteLength > MAX_FULL_APP ||
        sha256(bytes) !== release.sha256) throw Error('Full-app download checksum or size mismatch');
    const fullRoot = this.store.root + '/full';
    const archive = Native.library('libarchive.so.13');
    const entry = new BigUint64Array(1), files = [], paths = new FullAppPaths();
    let reader = null, total = 0, committed = false;
    this.storage.mkdir(fullRoot);
    const stage = this.storage.libc.str.mkdtemp(encodeText(fullRoot + '/.stage-XXXXXX\0'));
    if (!stage) throw Error('Cannot create private full-app staging directory');
    const check = code => { if (code < 0) throw Error(archive.str.archive_error_string(reader) || 'Invalid full-app archive'); };
    try {
      reader = archive.ptr.archive_read_new();
      if (Native.isNull(reader)) throw Error('Cannot create full-app archive reader');
      check(archive.archive_read_support_filter_gzip(reader));
      check(archive.archive_read_support_format_tar(reader));
      check(archive.archive_read_open_memory(reader, bytes, BigInt(bytes.byteLength)));
      for (;;) {
        const status = archive.archive_read_next_header(reader, entry.buffer);
        if (status === 1) break;
        check(status);
        const record = Native.pointer(entry[0]);
        const kind = archive.archive_entry_filetype(record);
        const rawName = archive.str.archive_entry_pathname(record);
        const name = kind === 0x4000 && rawName?.endsWith('/') ? rawName.slice(0, -1) : rawName;
        const size = Number(archive.i64.archive_entry_size(record));
        if (![0x8000, 0x4000].includes(kind) ||
            !Native.isNull(archive.ptr.archive_entry_hardlink(record)) ||
            !Native.isNull(archive.ptr.archive_entry_symlink(record)) ||
            !Number.isSafeInteger(size) || size < 0 || size > MAX_FULL_APP - total ||
            paths.entries.size >= MAX_FILES || kind === 0x4000 && size !== 0)
          throw Error('Unsafe or oversized full-app archive entry');
        paths.add(name, kind === 0x4000);
        if (paths.files.size + paths.directories.size > MAX_FILES)
          throw Error('Unsafe or oversized full-app archive entry');
        if (kind === 0x4000) { this.storage.mkdir(stage + '/' + name); continue; }
        total += size;
        const contents = new Uint8Array(size);
        let offset = 0;
        while (offset < size) {
          const chunk = new ArrayBuffer(Math.min(size - offset, 1048576));
          const count = Number(archive.i64.archive_read_data(reader, chunk, BigInt(chunk.byteLength)));
          if (count <= 0) throw Error('Incomplete full-app archive entry');
          contents.set(new Uint8Array(chunk, 0, count), offset); offset += count;
        }
        this.storage.write(stage + '/' + name, contents.buffer, name === release.executable);
        files.push({name,bytes:size,sha256:sha256(contents.buffer)});
      }
      if (!paths.files.has(release.executable)) throw Error('Full-app archive has no executable');
      const executable = File.open(stage + '/' + release.executable).bytes(MAX_FULL_APP);
      const bundle = checkedBundle(release, executable, this.store.metadata.identifier);
      validateAssets(bundle, files, paths.directories, release.executable);
      this.storage.withLock(this.store.root + '/full-stage.lock', () => {
        if (this.verify(release)) return;
        this.store.write('full-files-' + release.sha256, {files});
        const libc = this.storage.libc;
        if (libc.renameat2(-100, stage, -100, directory, RENAME_NOREPLACE) !== 0) {
          if (this.verify(release)) return;
          // A retry preserves the rejected copy at the private stage path.
          if (libc.renameat2(-100, stage, -100, directory, RENAME_EXCHANGE) !== 0)
            throw Error('Cannot publish verified full-app generation');
        }
        committed = true;
      });
    } finally {
      if (!Native.isNull(reader)) archive.archive_read_free(reader);
      if (!committed) {
        for (const name of paths.files) this.storage.libc.unlink(stage + '/' + name);
        for (const name of [...paths.directories].sort((a, b) => b.length - a.length)) this.storage.libc.rmdir(stage + '/' + name);
        this.storage.libc.rmdir(stage);
      }
    }
  }
  verify(release) {
    try {
      const directory = this.directory(release);
      const files = this.store.read('full-files-' + release.sha256)?.files;
      if (!Array.isArray(files) || !files.length || files.length > MAX_FILES ||
          !files.some(file => file.name === release.executable)) return false;
      const paths = new FullAppPaths();
      let total = 0;
      for (const file of files) {
        paths.add(file.name);
        if (!Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > MAX_FULL_APP ||
            !/^[a-f0-9]{64}$/.test(file.sha256 || '')) return false;
        total += file.bytes;
        if (total > MAX_FULL_APP) return false;
      }
      const actual = installedFiles(directory);
      if (actual.files.length !== files.length || actual.files.some(name => !paths.files.has(name))) return false;
      for (const file of files) {
        const bytes = File.open(directory + '/' + file.name).bytes(MAX_FULL_APP);
        if (bytes.byteLength !== file.bytes || sha256(bytes) !== file.sha256) return false;
      }
      const executable = File.open(directory + '/' + release.executable).bytes(MAX_FULL_APP);
      const bundle = checkedBundle(release, executable, this.store.metadata.identifier);
      validateAssets(bundle, files, actual.directories, release.executable);
      return true;
    } catch (_) { return false; }
  }
}

export function spawnFullApp(command, storage, environment = {}) {
  const glib = Native.library('libglib-2.0.so.0');
  const previous = {};
  const values = {NICOTINE_RESUME:null,NICOTINE_APP:null,
    NICOTINE_SETTINGS_RESUME:null,NICOTINE_FULL_UPDATE:null,...environment};
  const args = nativeArguments(command), child = new Int32Array(1);
  try {
    for (const [key, value] of Object.entries(values)) {
      previous[key] = storage.environment(key) || null;
      storage.setEnvironment(key, value);
    }
    if (!glib.g_spawn_async(null, args.pointers.buffer, null, 4, null, null, child.buffer, null))
      throw Error('Cannot launch the full-app update');
    return child[0];
  } finally {
    for (const [key, value] of Object.entries(previous)) storage.setEnvironment(key, value);
  }
}

export function requestFullUpdate(store, process, release) {
  if (nicotine.platform !== 'linux') throw Error('This platform requires its system installer for runtime updates.');
  if (!new FullAppStore(store).verify(release)) throw Error('Full-app update is not verified');
  return store.storage.withLock(store.root + '/full-handoff.lock', () => {
    const pending = store.read('full-handoff');
    if (pending) {
      const worker = store.read('full-status-' + pending.token)?.worker;
      const callerStartingWorker = Date.now() - pending.created < 120000 && process.alive(pending.caller);
      if (process.alive(worker) || callerStartingWorker)
        throw Error('A Settings updater is already replacing this app.');
    }
    const token = profileUUID(), caller = process.identity();
    store.write('full-request-' + token, {release,caller,
      executable:nicotine.executable,args:nicotine.args.filter(arg => !arg.startsWith('--nicotine-settings-updater='))});
    try {
      store.write('full-handoff', {token,caller,created:Date.now()});
      process.spawnWorker(['--nicotine-settings-updater=' + token]);
    } catch (error) {
      store.remove('full-request-' + token);
      if (store.read('full-handoff')?.token === token) store.remove('full-handoff');
      throw error;
    }
    return token;
  });
}

// Startup acknowledgement commits the new version. If housekeeping fails,
// retain that acknowledgement so recovery can retry without restoring old files.
function finishAcknowledgedUpdate(store, adapter, token, release) {
  try {
    if (store.read('full-failed')?.sha256 === release?.sha256 && release?.sha256)
      store.write('full-failed', null);
    adapter.clear('full-status-' + token);
  } catch (error) {
    console.error('App update succeeded; cleanup failed: ' + error.message);
  }
}

// Called before app code runs. Never roll back files under a live updater or
// replacement, and do not treat a successful launch as an interrupted update.
export function recoverInPlace(store, initial = store.read('in-place-journal')) {
  if (!initial) return false;
  if (typeof initial.token !== 'string' || !/^[0-9a-f-]{36}$/.test(initial.token))
    throw Error('Invalid in-place update journal');
  const process = new WindowProcess();
  const alive = identity => updateProcessAlive(process, identity);
  const initialState = store.read('full-status-' + initial.token);
  if (alive(initialState?.worker) || alive(initialState?.replacement) ||
      alive(store.read('full-replacement-' + initial.token))) return false;
  return store.storage.withLock(store.root + '/full-handoff.lock', () => {
    const journal = store.read('in-place-journal');
    if (!journal) return false;
    if (typeof journal.token !== 'string' || !/^[0-9a-f-]{36}$/.test(journal.token))
      throw Error('Invalid in-place update journal');
    const state = store.read('full-status-' + journal.token);
    if (journal.rolledBack) {
      try { inPlaceAdapter(store, journal).clear(); }
      catch (error) { console.error('App update rolled back; cleanup failed: ' + error.message); }
      return false;
    }
    if (state?.status === 'success') {
      finishAcknowledgedUpdate(store, inPlaceAdapter(store, journal), journal.token, journal.release);
      return false;
    }
    if (alive(state?.worker) || alive(state?.replacement) || alive(store.read('full-replacement-' + journal.token))) return false;
    const adapter = inPlaceAdapter(store, journal);
    rollbackInPlace(adapter, journal);
    adapter.clear();
    return true;
  });
}

// Runs in the separate Settings updater, never in the runtime being replaced.
export function runFullUpdate(store, token) {
  if (nicotine.platform !== 'linux' || !/^[0-9a-f-]{36}$/.test(token)) throw Error('Invalid Settings updater request');
  const request = store.read('full-request-' + token), process = new WindowProcess();
  const installer = new FullAppStore(store), statusName = 'full-status-' + token;
  const worker = {pid:process.pid,startTime:process.startTime(process.pid)};
  const status = value => store.write(statusName, {worker,...value});
  const alive = identity => updateProcessAlive(process, identity);
  let replacement, commit, installation, journal;
  try {
    status({status:'preparing'});
    if (!request || !alive(request.caller) || !installer.verify(request.release))
      throw Error('The calling app or verified full-app update is unavailable');
    installation = prepareInPlace(store, request.release, installer.directory(request.release), request.executable, token);
    try {
      status({status:'ready'});
      const deadline = performance.now() + 30000;
      while (!(commit = store.read('full-commit-' + token)) && performance.now() < deadline) process.pause(100);
      if (!commit) throw Error('The calling app did not confirm the update handoff');
      if (!alive(request.caller)) throw Error('The calling app exited before installation');
      if (!installer.verify(request.release)) throw Error('The full-app update changed before activation');
    } catch (error) {
      throw installation.discardPrepared(error);
    }
    journal = installInPlace(installation.adapter, installation.plan);
    status({status:'installed'});
    // Linux reloads through exec in the caller's PID. A busy window may defer
    // reload; its startup deadline begins only when it actually attempts exec.
    let startupDeadline;
    for (;;) {
      if (!replacement && store.read('full-reloading-' + token)) {
        replacement = request.caller;
        store.write('full-replacement-' + token, replacement);
        startupDeadline = performance.now() + 60000;
      }
      const state = store.read(statusName);
      if (state?.status === 'success') {
        finishAcknowledgedUpdate(store, installation.adapter, token, request.release);
        return;
      }
      if (store.read('full-reload-rejected-' + token)) throw Error('The running app rejected the replacement executable');
      if (!alive(request.caller)) throw Error('The new runtime exited before startup completed');
      if (startupDeadline && performance.now() >= startupDeadline)
        throw Error('The updated app did not acknowledge startup; recovery will run after it exits');
      process.pause(100);
    }
  } catch (error) {
    let restored = false;
    if (journal && !alive(replacement)) {
      try {
        rollbackInPlace(installation.adapter, journal);
        installation.adapter.clear();
        restored = true;
      }
      catch (rollback) { error = Error(error.message + '; rollback failed: ' + rollback.message); }
    }
    store.write('full-failed', {sha256:request?.release?.sha256,error:error.message});
    status({status:'failed',error:error.message,replacement});
    // Relaunch the original app only after a completed rollback.
    if (restored && !alive(request.caller) && !alive(replacement)) {
      spawnFullApp([request.executable,...request.args], store.storage, {
        NICOTINE_SETTINGS_RESUME:commit?.session ? JSON.stringify(commit.session) : null,
      });
    }
  } finally {
    store.storage.withLock(store.root + '/full-handoff.lock', () => {
      if (store.read('full-handoff')?.token === token) store.write('full-handoff', null);
    });
  }
}
