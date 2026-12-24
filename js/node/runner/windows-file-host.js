import { resolveWindows } from './windows-path.js';
import { wide, wideText } from '../../nicotine/text.js';

function validPath(path) {
  if (typeof path !== 'string') throw new TypeError('Path must be a string');
  if (path.includes('\0')) {
    const error = Error('NUL in filesystem path');
    error.code = 'ERR_INVALID_ARG_VALUE';
    throw error;
  }
}

// This boundary is installed only by the Node runner, below virtual file hosts.
// Generic console commands retain their CRT/Win32 name semantics.
export function windowsFileHost(io) {
  if (!io.windows) return io;
  function resolvePath(path) {
    validPath(path);
    if (!path) return path;
    // Node src/path.cc PathResolve uses '/' in its drive fallback check;
    // public lib/path.js uses '\\'. Preserve that upstream distinction.
    return resolveWindows({
      cwd: () => io.cwd(),
      environment: name => io.environment(name),
      fallbackSeparator: 47,
    }, path);
  }
  function diskPath(path) {
    const full = resolvePath(path);
    if (full.length <= 2) return path;
    // Node src/path.cc ToNamespacedPath: no stripping of explicit namespaces,
    // and no conversion of an unknown namespace into an ordinary share.
    if (full[0] === '\\' && full[1] === '\\') {
      return full[2] === '?' || full[2] === '.' ? full : '\\\\?\\UNC\\' + full.slice(2);
    }
    if (/^[A-Za-z]:\\/.test(full)) return '\\\\?\\' + full;
    return full;
  }
  const methods = {
    resolvePath,
    chdir(path) {
      // Preserve native chdir spelling and limits, including explicit namespaces.
      // Filesystem namespacing belongs to diskPath, never to this operation.
      if (!io.kernel.SetCurrentDirectoryW(wide(path))) {
        const windowsCode = io.kernel.GetLastError();
        const error = Error('Cannot change directory: ' + path);
        error.windowsCode = windowsCode;
        throw error;
      }
      // libuv treats a hidden-environment update failure as success: cwd has
      // already changed. Do not throw a misleading failure after committing it.
      const current = io.cwd();
      if (/^[A-Za-z]:/.test(current)) {
        io.kernel.SetEnvironmentVariableW(wide('=' + current.slice(0, 2).toUpperCase()), wide(current));
      }
    },
    stdinText: () => io.text('-'),
    rename: (from, to) => io.rename(diskPath(from), diskPath(to)),
    link: (from, to) => io.link(diskPath(from), diskPath(to)),
    symlink(target, path, directory) {
      validPath(target);
      // A relative target belongs to the link's directory, not process.cwd().
      // Target conversion is distinct from resolving the link's own path.
      // Keep target spelling, including absolute and broken-link targets.
      return io.symlink(target, diskPath(path), directory);
    },
    list(path) {
      const full = diskPath(path);
      const pattern = full ? full.replace(/\\$/, '') + '\\*' : full;
      const data = new ArrayBuffer(592), names = [];
      const handle = io.kernel.ptr.FindFirstFileW(wide(pattern), data);
      if (Native.address(handle) === 0xffffffffffffffffn) throw Error('Cannot list ' + path);
      try {
        do { names.push(wideText(data.slice(44, 564))); }
        while (io.kernel.FindNextFileW(handle, data));
        if (io.kernel.GetLastError() !== 18) throw Error('Cannot finish listing ' + path);
      } finally { io.kernel.FindClose(handle); }
      return names;
    },
  };
  // Normalize before entering generic helpers, including bytes/text -> open.
  // Descriptor-only methods are forwarded unchanged and retain their receiver.
  for (const name of ['open', 'create', 'bytes', 'text', 'exists', 'isDirectory',
                      'metadata', 'realpath', 'mkdir', 'rmdir', 'unlink', 'chmod',
                      'access', 'touch']) {
    methods[name] = (path, ...args) => io[name](diskPath(path), ...args);
  }
  return new Proxy(io, {get(target, key) {
    if (Object.hasOwn(methods, key)) return methods[key];
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
  }});
}
