import { checkWindowsChild, directoryPrefix } from '../../nicotine/console/paths.js';

// Extraction paths are relative and may not pass through existing symlinks.
export function safeName(name, windows = true) {
  if (!name || name.includes('\0') || name.includes('\\') || name.startsWith('/'))
    throw Error('Unsafe archive path: ' + name);
  const parts = name.split('/').filter(part => part && part !== '.');
  // Check the effective first component, including after leading "./".
  // A drive-relative spelling such as a:file is a literal name on POSIX.
  if (parts.length && /^[a-zA-Z]:/.test(parts[0]) && (windows || parts[0].length === 2))
    throw Error('Unsafe archive path: ' + name);
  if (parts.includes('..')) throw Error('Archive path escapes the destination: ' + name);
  return parts.join('/');
}

// Validate the effective member name before any selected entry is written.
// Listing and printing archive bytes do not create local directory entries.
export function outputName(io, root, name) {
  const normalized = safeName(name, io.windows);
  if (io.windows) {
    for (const component of normalized.split('/')) {
      // Even a verbatim path can select a stream instead of a separate file.
      if (component.includes(':')) throw Error('Unsafe Windows archive component: ' + component);
      checkWindowsChild(root, component);
    }
  }
  return normalized;
}

export function destination(io, root, name, directory, createDirectory) {
  const parts = outputName(io, root, name).split('/').filter(Boolean);
  let path = root;
  const rootInfo = io.metadata(root, false);
  if (!rootInfo?.directory || rootInfo.symlink) throw Error(root + ': destination must be a real directory');
  for (let index = 0; index < parts.length; index++) {
    path = directoryPrefix(path, io.windows) + parts[index];
    const info = io.metadata(path, false);
    if (info?.symlink) throw Error(path + ': refusing to follow a destination symlink');
    if (index < parts.length - 1 || directory) {
      if (!info) {
        if (createDirectory) createDirectory(path);
        else io.mkdir(path);
      }
      else if (!info.directory) throw Error(path + ': not a directory');
    } else if (info && !info.regular) throw Error(path + ': not a regular file');
  }
  return path;
}
