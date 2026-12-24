import { wide, wideText } from './text.js';
import { applicationCommand } from './process.js';

// Login has a different working directory and PATH. Resolve the name used to
// invoke this copy now, preserving symlink names rather than resolving their target.
export function startupArguments() {
  const windows = nicotine.platform === 'windows';
  const library = Native.library(windows ? 'kernel32.dll' : nicotine.platform === 'macos'
    ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
  const buffer = new ArrayBuffer(65536);
  const absolute = path => {
    if (windows) {
      const size = library.GetFullPathNameW(wide(path), 32768, buffer, null);
      if (!size || size >= 32768) throw Error('Cannot resolve login startup path');
      return wideText(buffer);
    }
    if (path.startsWith('/')) return path;
    const cwd = library.str.getcwd(buffer, 65536n);
    if (!cwd) throw Error('Cannot find working directory for login startup');
    return cwd + '/' + path;
  };
  let executable = nicotine.argv0;
  if (!(windows ? /[\\/:]/ : /\//).test(executable)) {
    if (windows) {
      const size = library.SearchPathW(null, wide(executable), wide('.exe'), 32768, buffer, null);
      executable = size && size < 32768 ? wideText(buffer) : nicotine.executable;
    } else {
      executable = (library.str.getenv('PATH') || '').split(':')
        .map(directory => absolute((directory || '.') + '/' + executable))
        .find(path => library.access(path, 1) === 0) || nicotine.executable;
    }
  }
  const args = applicationCommand();
  args[0] = absolute(executable);
  // Only the optional source entry is a path. Bundle selectors are arguments.
  if (args.length > 1 && args[1] === nicotine.entry) args[1] = absolute(args[1]);
  return args;
}
