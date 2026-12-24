import { nativeArguments } from '../process.js';

export class Adapter {
  constructor() {
    this.mac = nicotine.platform === 'macos';
    this.libc = Native.library(this.mac ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
  }

  hasControllingTerminal() {
    // /dev/tty tests the controlling terminal even when standard streams are redirected.
    const fd = this.libc.open.variadic(2)('/dev/tty', 0);
    if (fd < 0) return false;
    this.libc.close(fd);
    return true;
  }

  environment(name) { return this.libc.str.getenv(name); }

  setEnvironment(name, value) {
    const status = value === null ? this.libc.unsetenv(name) : this.libc.setenv(name, value, 1);
    if (status) throw Error('Cannot set process continuation');
  }

  spawn(args, gui) {
    const libc = this.libc, argv = nativeArguments(args);
    // Opaque spawn objects: storage exceeds both supported ABIs. Darwin stores
    // an allocated pointer here; glibc stores the object itself. No field access.
    const attributes = new ArrayBuffer(1024), actions = new ArrayBuffer(1024);
    const check = status => { if (status) throw Error('Cannot background app (' + status + ')'); };
    check(libc.posix_spawnattr_init(attributes));
    try {
      check(libc.posix_spawn_file_actions_init(actions));
      try {
        // GUI: new session; console: new group in the existing terminal session.
        const flags = gui ? (this.mac ? 0x0400 : 0x0080) : 0x0002;
        check(libc.posix_spawnattr_setflags(attributes, flags));
        if (!gui) check(libc.posix_spawnattr_setpgroup(attributes, 0));
        if (gui) for (let fd = 0; fd < 3; fd++) {
          check(libc.posix_spawn_file_actions_addopen(actions, fd, '/dev/null', 2, 0));
        }
        const slot = this.mac ? libc.ptr._NSGetEnviron() : Native.library('libdl.so.2').ptr.dlsym(null, 'environ');
        if (Native.isNull(slot)) throw Error('Cannot read process environment');
        const environment = new BigUint64Array(1);
        libc.ptr.memcpy(environment.buffer, slot, 8n);
        const child = new Int32Array(1);
        check(libc.posix_spawn(child.buffer, nicotine.executable, actions, attributes,
          argv.pointers.buffer, Native.pointer(environment[0])));
        return child[0];
      } finally { libc.posix_spawn_file_actions_destroy(actions); }
    } finally { libc.posix_spawnattr_destroy(attributes); }
  }

  exit() { this.libc.void._exit(0); }
}
