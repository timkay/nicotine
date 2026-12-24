export const platform = {
  supported:true, bitmapHdcOffset:288,
  libc:'/usr/lib/libSystem.B.dylib', loader:'/usr/lib/libSystem.B.dylib',
  sendFlags:0, dontWait:0x80, wouldBlock:35,
  libraries() {
    const system = Native.library(this.libc);
    const home = system.str.getenv('HOME');
    const prefixes = [system.str.getenv('HOMEBREW_PREFIX'), '/opt/homebrew', '/usr/local',
      home ? home + '/.local/homebrew' : null];
    for (const prefix of new Set(prefixes.filter(Boolean))) {
      try {
        const directory = prefix + '/opt/freerdp/lib/';
        const rdp = Native.library(directory + 'libfreerdp3.dylib');
        return {
          rdp, client:Native.library(directory + 'libfreerdp-client3.dylib'),
          winpr:Native.library(directory + 'libwinpr3.dylib'),
          // dlsym also searches dependencies: use FreeRDP's linked OpenSSL,
          // avoiding a second, potentially different OpenSSL installation.
          crypto:rdp, clientPath:directory + 'libfreerdp-client3.dylib',
        };
      } catch (_) { /* Try the next Homebrew installation. */ }
    }
    throw Error(this.missing);
  },
  errno(c) {
    const error = new Int32Array(1);
    c.ptr.memcpy(error.buffer, c.ptr.__error(), 4n);
    return error[0];
  },
  prepareSocket(c, descriptor) {
    const enabled = new Int32Array([1]);
    if (c.setsockopt(descriptor, 65535, 0x1022, enabled.buffer, 4))
      throw Error('Cannot configure the RDP worker socket'); // SO_NOSIGPIPE
  },
  nonblocking(c, descriptor) {
    const flags = c.fcntl.variadic(2)(descriptor, 3, 0); // F_GETFL
    if (flags < 0 || c.fcntl.variadic(2)(descriptor, 4, flags | 4) < 0) // F_SETFL, O_NONBLOCK
      throw Error('Cannot make the RDP viewer socket nonblocking');
  },
  missing:'Install FreeRDP 3 with brew install freerdp to use RDP on Mac.',
};
