export const platform = {
  supported:true, bitmapHdcOffset:296,
  libc:'libc.so.6', loader:'libdl.so.2', sendFlags:0x4000, dontWait:0x40, wouldBlock:11,
  libraries() {
    return {
      rdp:Native.library('libfreerdp3.so.3'), client:Native.library('libfreerdp-client3.so.3'),
      winpr:Native.library('libwinpr3.so.3'), crypto:Native.library('libcrypto.so.3'),
      clientPath:'libfreerdp-client3.so.3',
    };
  },
  errno(c) {
    const error = new Int32Array(1);
    c.ptr.memcpy(error.buffer, c.ptr.__errno_location(), 4n);
    return error[0];
  },
  missing:'Install the FreeRDP 3 client libraries to use RDP.',
};
