import { randomBytes } from '../secure-random/random.js';
import { Storage } from './storage.js';
import { File } from './file.js';
import { wide } from './text.js';

// Serialize the small named browser-profile registry across processes.
// Lock a separate file: replacing the JSON must not replace the locked inode.
export function updateWindowState(id, name, update) {
  const storage = new Storage();
  const directory = `${storage.userDirectory()}/windows/${encodeURIComponent(id)}`;
  storage.mkdir(directory);
  const path = `${directory}/${name}.json`, lockPath = path + '.lock';
  const c = storage.libc;
  const file = storage.windows ? c.ptr._wfopen(wide(lockPath), wide('a+b')) : c.ptr.fopen(lockPath, 'a+b');
  if (Native.isNull(file)) throw Error('Cannot open window-state lock');
  try {
    if (storage.windows) {
      const handle = c.i64._get_osfhandle(c._fileno(file));
      if (!storage.kernel.LockFileEx(handle, 2, 0, 1, 0, new ArrayBuffer(32)))
        throw Error('Cannot lock window state');
    } else if (c.flock(c.fileno(file), 2) !== 0) throw Error('Cannot lock window state');
    let state = {};
    try { state = JSON.parse(File.open(path).text()); } catch (_) { /* Absent/invalid state starts fresh. */ }
    if (!state || typeof state !== 'object' || Array.isArray(state)) state = {};
    const result = update(state);
    storage.writeText(path, JSON.stringify(state) + '\n');
    return result;
  } finally { c.fclose(file); } // Closing the descriptor also releases its lock.
}

export function profileUUID() {
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
