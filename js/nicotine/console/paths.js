export function directoryPrefix(path, windows) {
  // C:child is relative to the drive's working directory; C:/child is absolute.
  if (windows && /^[A-Za-z]:$/.test(path)) return path;
  return path.replace(windows ? /[\\/]$/ : /\/$/, '') + '/';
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

// Read-only queries must traverse the final link when a slash follows it.
// Windows can otherwise return the junction itself, even with that slash.
export function inspectOperand(io, path, follow, label = path) {
  if (io.windows) {
    if (!io.dotDirectoriesExist(path, label)) throw Error(label + ': No such file or directory');
    if (/[\\/]$/.test(path)) follow = true;
  }
  return io.metadata(path, follow, false, label, {required: true});
}
