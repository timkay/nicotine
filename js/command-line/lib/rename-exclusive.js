import { wide } from '../../nicotine/text.js';
import { nativePathPair } from '../../nicotine/console/posix-path.js';

function moveError(from, to, code) {
  const error = Error(`Cannot move ${from} to ${to}`);
  error.code = code;
  return error;
}

// Return false when the destination exists and preserve cross-device errors
// so callers can stage a copy if needed.
export function renameExclusive(io, from, to, {linkFallback = false} = {}) {
  if (io.windows) {
    if (io.kernel.MoveFileExW(wide(from), wide(to), 0)) return true;
    const status = io.kernel.GetLastError();
    if (status === 80 || status === 183) return false; // FILE_EXISTS, ALREADY_EXISTS
    throw moveError(from, to, status === 17 ? 'EXDEV' : 'RENAME'); // NOT_SAME_DEVICE
  }

  const mac = nicotine.platform === 'macos';
  const [source, target] = nativePathPair(from, to);
  const libc = io.pathLibrary(source);
  let errno;
  try {
    const status = mac
      ? libc.renamex_np(source, target, 4) // RENAME_EXCL
      : libc.renameat2(-100, source, -100, target, 1); // AT_FDCWD, RENAME_NOREPLACE
    if (status === 0) return true;
    errno = io.errno();
  } catch (error) {
    if (!(error instanceof ReferenceError)) throw error;
  }
  if (errno === 17) return false; // EEXIST
  if (errno === 18) throw moveError(from, to, 'EXDEV');
  const unsupported = errno === undefined || (mac ? [22, 45, 78, 102] : [22, 38, 95]).includes(errno);
  if (!unsupported) throw moveError(from, to, 'RENAME');
  if (!linkFallback) throw Error(`Cannot move ${from} to ${to} without replacing an existing file on this filesystem`);

  // A hard link can claim a vacant name for a private staged regular file.
  // Callers moving an existing file or directory require a native rename.
  try { io.link(from, to); }
  catch (error) {
    if (io.errno() === 17) return false; // EEXIST
    throw error;
  }
  io.unlink(from);
  return true;
}
