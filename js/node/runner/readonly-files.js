import { textOf } from '../../bytes.js';
import { NodeError } from '../errors.js';

export function readonlyStat(directory, size) {
  return {size, directory, regular: !directory, symlink: false,
    mode: directory ? 0o40555 : 0o100444, uid: 0, gid: 0};
}

// Overlay URL, npm or bundled files on the ordinary NodeBox filesystem.
export function readonlyFiles(io, name, files, label = name) {
  const descriptors = new Map();
  const missing = path => { throw new NodeError('ENOENT', path); };
  const methods = {
    [name]: files,
    text: path => files.owns(path) ? textOf(files.bytes(path)) : io.text(path),
    bytes: path => files.owns(path) ? files.bytes(path) : io.bytes(path),
    exists: path => files.owns(path) ? !!files.metadata(path) : io.exists(path),
    isDirectory(path) {
      if (!files.owns(path)) return io.isDirectory(path);
      return files.isDirectory ? files.isDirectory(path) : !!files.metadata(path)?.directory;
    },
    metadata: (path, follow) => files.owns(path) ? files.metadata(path) : io.metadata(path, follow),
    realpath: path => files.owns(path) ? files.metadata(path) ? files.normalize(path) : missing(path) : io.realpath(path),
    list: path => files.owns(path) ? files.list(path) : io.list(path),
    open(path) {
      if (!files.owns(path)) return io.open(path);
      const fd = {};
      descriptors.set(fd, {bytes: new Uint8Array(files.bytes(path)), at: 0});
      return fd;
    },
    read(fd, size) {
      const file = descriptors.get(fd);
      if (!file) return io.read(fd, size);
      const result = file.bytes.slice(file.at, file.at + size);
      file.at += result.length;
      return result.buffer;
    },
    close(fd) { if (!descriptors.delete(fd)) return io.close(fd); },
  };
  for (const method of ['create', 'mkdir', 'unlink', 'rmdir', 'rename', 'chdir']) {
    methods[method] = (...args) => {
      if (files.owns(args[0]) || (method === 'rename' && files.owns(args[1]))) throw new NodeError('EROFS', label + ' files are read-only');
      return io[method](...args);
    };
  }
  return new Proxy(io, {get(target, key) {
    if (Object.hasOwn(methods, key)) return methods[key];
    const value = target[key]; return typeof value === 'function' ? value.bind(target) : value;
  }});
}
