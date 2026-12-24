import {bundleDirectories} from './bundle-directories.js';
import {NodeError} from '../errors.js';
import {readonlyFiles, readonlyStat} from './readonly-files.js';

// Give bundled modules ordinary absolute filenames. Relative imports, worker
// entry points and fs reads then see the same immutable program directory.
export function bundleFiles(io, root, entries, read) {
  const directories = bundleDirectories(entries);
  const files = {
    normalize: path => io.npm.normalize(path),
    owns(path) {
      const normalized = this.normalize(path);
      return normalized === root || normalized.startsWith(root + '/');
    },
    metadata(path) {
      const name = this.normalize(path).slice(root.length + 1);
      const directory = directories.has(name);
      const entry = Object.hasOwn(entries, name) && entries[name];
      if (!entry && !directory) return null;
      return readonlyStat(directory, directory ? 0 : entry.expanded_length ?? entry.length);
    },
    bytes(path) {
      const name = this.normalize(path).slice(root.length + 1);
      if (!Object.hasOwn(entries, name)) throw new NodeError(directories.has(name) ? 'EISDIR' : 'ENOENT', path);
      return read(name);
    },
    list(path) {
      const name = this.normalize(path).slice(root.length + 1);
      const children = directories.get(name);
      if (!children) throw new NodeError(Object.hasOwn(entries, name) ? 'ENOTDIR' : 'ENOENT', path);
      return [...children];
    },
  };
  return readonlyFiles(io, 'bundle', files);
}
