import { directoryPrefix } from '../../nicotine/console/paths.js';

// Extraction paths are relative and may not pass through existing symlinks.
export function safeName(name) {
  if (!name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[a-zA-Z]:/.test(name))
    throw Error('Unsafe archive path: ' + name);
  const parts = name.split('/').filter(part => part && part !== '.');
  if (parts.includes('..')) throw Error('Archive path escapes the destination: ' + name);
  return parts.join('/');
}

export function destination(io, root, name, directory, createDirectory) {
  const parts = safeName(name).split('/').filter(Boolean);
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
