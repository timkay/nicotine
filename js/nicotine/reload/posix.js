import { nativeArguments } from '../process.js';
import { utf8CString } from '../text.js';

export class PosixReloadAdapter {
  constructor(library) { this.libc = Native.library(library); }

  environment(name) { return this.libc.str.getenv(name) || ''; }

  checkExecutablePermission(path) {
    if (this.libc.access(path, 1) !== 0) throw Error('Replacement is not executable: ' + path);
  }

  absolute(path) {
    if (path.startsWith('/')) return path;
    const buffer = new ArrayBuffer(65536);
    if (Native.isNull(this.libc.ptr.getcwd(buffer, 65536n))) throw Error('Cannot find working directory');
    return utf8CString(buffer) + '/' + path;
  }

  launch(args) {
    const storage = nativeArguments(args);
    // Replace only after the app's event loop, callbacks and session lock close.
    this.libc.execvp(args[0], storage.pointers.buffer);
    throw Error('Cannot restart ' + args[0]);
  }

  waitChild(pid, status, flags) {
    let result;
    do { result = this.libc.waitpid(pid, status.buffer, flags); }
    while (result < 0 && this.errno() === 4);
    return result;
  }

  check(args) {
    const storage = nativeArguments(args);
    const child = this.libc.fork();
    if (child < 0) throw Error('Cannot start package validation');
    if (child === 0) {
      this.libc.execvp(args[0], storage.pointers.buffer);
      this.libc.void._exit(127);
    }
    const status = new Int32Array(1);
    const deadline = performance.now() + 30000;
    for (;;) {
      const result = this.waitChild(child, status, 1); // WNOHANG
      if (result === child) break;
      if (result < 0) throw Error('Cannot wait for package validation');
      if (performance.now() >= deadline) {
        this.libc.kill(child, 9);
        this.waitChild(child, status, 0);
        throw Error('Package validation timed out');
      }
      this.libc.usleep(50000);
    }
    if (status[0] !== 0) throw Error('Replacement universal package is incomplete or invalid');
  }
}
