import { File } from '../../file.js';
import { encodeText } from '../../encode-text.js';
import { sha256 } from '../../hash.js';
import { MAX_FULL_APP } from '../policy.js';
import { inPlacePlan } from './in-place.js';
import { safeFullAppPath } from './archive.js';

// Updates are rare, so wait for the filesystem at transaction boundaries.
// A renamed journal without these barriers can disappear after power loss.
function syncPath(libc, path) {
  // Share Storage.write's three-argument open binding. O_RDONLY ignores mode.
  const descriptor = libc.open.variadic(2)(path, 0, 0);
  if (descriptor < 0) throw Error('Cannot open update path for synchronization: ' + path);
  try {
    if (libc.fsync(descriptor) !== 0) throw Error('Cannot synchronize update path: ' + path);
  } finally { libc.close(descriptor); }
}

// Staging and backups live beside the installed executable so every rename
// stays on the same filesystem. This object never follows asset-root symlinks.
export function prepareInPlace(store, release, sourceDirectory, executable, token) {
  const storage = store.storage, libc = storage.libc;
  const installed = storage.realpath(executable);
  const slash = installed.lastIndexOf('/');
  const parent = installed.slice(0, slash), name = installed.slice(slash + 1);
  if (!parent || !name || installed !== executable) throw Error('The installed executable must be a regular, non-symlink path');
  const files = store.read('full-files-' + release.sha256)?.files;
  const originalPlan = inPlacePlan(release.executable, files);
  const plan = originalPlan.map(item => item === release.executable ? name : item);
  if (new Set(plan).size !== plan.length) throw Error('Update assets collide with the installed executable');
  const folder = libc.str.mkdtemp(encodeText(parent + '/.nicotine-update-XXXXXX\0'));
  if (!folder) throw Error('Cannot create update staging directory beside the installed app');
  const staged = folder + '/staged', backup = folder + '/backup';
  const directories = new Set([folder, staged, backup]);
  const targets = [];
  // Only before installation starts: a later failure may need these paths for rollback.
  function discardPrepared(error) {
    for (const target of targets) libc.unlink(target);
    for (const directory of [...directories].sort((a, b) => b.length - a.length)) libc.rmdir(directory);
    return libc.access(folder, 0) === 0 ? Error(error.message + '; staging remains at ' + folder) : error;
  }
  try {
    storage.mkdir(staged); storage.mkdir(backup);
    for (const file of files) {
      const destination = file.name === release.executable ? name : file.name;
      const bytes = File.open(sourceDirectory + '/' + file.name).bytes(MAX_FULL_APP);
      if (bytes.byteLength !== file.bytes || sha256(bytes) !== file.sha256)
        throw Error('Verified update changed before installation: ' + file.name);
      const target = staged + '/' + destination;
      for (let directory = target.slice(0, target.lastIndexOf('/'));
           directory.startsWith(staged + '/'); directory = directory.slice(0, directory.lastIndexOf('/')))
        directories.add(directory);
      targets.push(target);
      storage.write(target, bytes, destination === name);
      syncPath(libc, target);
    }
    // Persist descendants before their parent directory entries.
    for (const directory of [...directories].sort((a, b) => b.length - a.length)) syncPath(libc, directory);
    syncPath(libc, parent);
    const record = {folder, installed, release, token};
    return {adapter:inPlaceAdapter(store, record), plan, discardPrepared};
  } catch (error) {
    throw discardPrepared(error);
  }
}

// Reconstruct only a journal rooted next to the caller's own executable. The
// persisted journal is not authority to rename arbitrary filesystem paths.
export function inPlaceAdapter(store, record) {
  const {folder, installed, release, token} = record;
  if (typeof installed !== 'string' || installed !== nicotine.executable ||
      typeof token !== 'string' || !/^[0-9a-f-]{36}$/.test(token))
    throw Error('Invalid in-place update journal');
  const slash = installed.lastIndexOf('/'), parent = installed.slice(0, slash);
  if (!parent || typeof folder !== 'string' || !folder.startsWith(parent + '/.nicotine-update-') ||
      folder.slice(parent.length + 1).includes('/') || !/^\.nicotine-update-[A-Za-z0-9]{6}$/.test(folder.slice(parent.length + 1)))
    throw Error('Invalid in-place staging directory');
  if (!/^[a-f0-9]{64}$/.test(release?.sha256 || '')) throw Error('Invalid in-place release');
  const files = store.read('full-files-' + release.sha256)?.files;
  const executableName = installed.slice(slash + 1);
  const allowed = new Set(inPlacePlan(release.executable, files).map(item =>
    item === release.executable ? executableName : item));
  if (record.items && (record.items.length !== allowed.size ||
      record.items.some(item => !allowed.has(item.name)))) throw Error('In-place journal does not match verified release');
  const storage = store.storage, libc = storage.libc;
  const glib = Native.library('libglib-2.0.so.0');
  if (glib.g_file_test(folder, 2) || glib.g_file_test(folder + '/staged', 2) || glib.g_file_test(folder + '/backup', 2))
    throw Error('In-place staging cannot contain symbolic links');
  const staged = folder + '/staged', backup = folder + '/backup';
  const dirs = {installed:parent, staged, backup};
  const path = (area, item) => {
    if (!Object.hasOwn(dirs, area) || !safeFullAppPath(item) || item.includes('/') || !allowed.has(item))
      throw Error('Invalid in-place update path');
    return dirs[area] + '/' + item;
  };
  const adapter = {
    exists(area, item) {
      const candidate = path(area, item);
      if (glib.g_file_test(candidate, 2)) throw Error('Update path cannot be a symbolic link: ' + candidate);
      return libc.access(candidate, 0) === 0;
    },
    rename(from, to, item) {
      if (libc.rename(path(from,item), path(to,item)) !== 0) throw Error('Cannot replace update file: ' + item);
      syncPath(libc, dirs[from]);
      if (from !== to) syncPath(libc, dirs[to]);
    },
    link(from, to, item) {
      if (libc.link(path(from,item), path(to,item)) !== 0) throw Error('Cannot retain previous executable: ' + item);
      syncPath(libc, dirs[to]);
    },
    save(journal) {
      store.write('in-place-journal', {...journal, folder, installed, release, token});
      syncPath(libc, store.root + '/in-place-journal.json');
      syncPath(libc, store.root);
    },
    clear(successStatus = null) {
      // A successful startup must survive a crash before its journal is cleared.
      if (successStatus) {
        syncPath(libc, store.root + '/' + successStatus + '.json');
        syncPath(libc, store.root);
      }
      store.write('in-place-journal', null);
      syncPath(libc, store.root + '/in-place-journal.json');
      syncPath(libc, store.root);
      if (allowed.size === 1) {
        // The acknowledged executable (or restored original) owns the installed
        // path now. Only remove transaction-owned files, never follow a link.
        const directoryFlags = 0x10000 | 0x20000; // O_DIRECTORY | O_NOFOLLOW
        const root = libc.open.variadic(2)(folder, directoryFlags, 0);
        if (root < 0) return;
        try {
          for (const area of ['staged', 'backup']) {
            const fd = libc.openat.variadic(3)(root, area, directoryFlags, 0);
            if (fd < 0) continue;
            try { libc.unlinkat(fd, executableName, 0); }
            finally { libc.close(fd); }
            libc.unlinkat(root, area, 0x200); // AT_REMOVEDIR: empty directories only
          }
        } finally { libc.close(root); }
        libc.rmdir(folder);
      }
    },
  };
  return adapter;
}
