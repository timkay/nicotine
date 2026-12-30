export function directoryPrefix(path, windows) {
  // An empty operand must never turn into a path rooted at '/'.
  if (path === '') throw Error('No such file or directory');
  // C:child is relative to the drive's working directory; C:/child is absolute.
  if (windows && /^[A-Za-z]:$/.test(path)) return path;
  // Win32 does not translate '/' in verbatim drive or UNC paths.
  if (windows && path.startsWith('\\\\?\\')) return path.endsWith('\\') ? path : path + '\\';
  return path.replace(windows ? /[\\/]$/ : /\/$/, '') + '/';
}

// Win32 strips trailing dots and spaces and interprets device names even
// with extensions. A name read from disk must still identify the same entry.
export function requiresVerbatimName(name) {
  if (name === '.' || name === '..') return false;
  return /[. ]$|[<>:"|?*\x00-\x1f]/.test(name) ||
    /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)(?:\.|$)/i.test(name);
}

export function checkWindowsChild(directory, name) {
  if (!directory.startsWith('\\\\?\\') && requiresVerbatimName(name))
    throw Error('Name requires a verbatim Windows path: ' + name);
}

// An explicit path can intentionally name a character device or stream.
// Refuse components Win32 could silently trim, even before a stream suffix.
// Removal and names generated from a listing also reject special names.
export function checkWindowsPath(path, {removing = false} = {}) {
  const verbatim = path.startsWith('\\\\?\\');
  if (verbatim && path.includes('/')) throw Error('Invalid verbatim Windows path: ' + path);
  if (verbatim && !removing) return;
  const native = path.replaceAll('/', '\\');
  const root = windowsRoot(native);
  if (removing && root && native === root && !/^[A-Za-z]:$/.test(native)) {
    const error = Error('refusing to remove a filesystem root: ' + path);
    error.filesystemRoot = true;
    throw error;
  }
  if (verbatim) return;
  for (const name of native.slice(root.length).split('\\')) {
    if (removing || /[. ](?=:|$)/.test(name)) checkWindowsChild(path, name);
  }
}

export function windowsRoot(path) {
  // A UNC server and share are one root, including the namespaced UNC form.
  const unc = /^(?:\\\\[?.]\\UNC\\|\\\\(?![?.]\\))/i.exec(path);
  if (unc) {
    const share = /^[^\\]+\\+[^\\]+\\*/.exec(path.slice(unc[0].length));
    if (!share) throw Error('Invalid Windows share path: ' + path);
    return unc[0] + share[0];
  }
  return /^(?:\\\\[?.]\\[^\\]+\\*|[A-Za-z]:\\*|\\)/.exec(path)?.[0] ?? '';
}

// A trailing separator, "." or ".." denotes a directory. Win32 normalizes
// these suffixes before opening the path and can expose the junction itself.
export function inspectOperand(io, path, follow, label = path) {
  if (io.windows) {
    if (!io.dotDirectoriesExist(path, label)) throw Error(label + ': No such file or directory');
    if (/[\\/]\.{0,2}$/.test(path)) follow = true;
  }
  return io.metadata(path, follow, false, label, {required: true});
}
