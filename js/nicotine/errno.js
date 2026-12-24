// Read errno from the same C runtime that performed the operation.
export function readErrno(libc) {
  const address = nicotine.platform === 'windows' ? libc.ptr._errno()
    : ['macos', 'ios'].includes(nicotine.platform) ? libc.ptr.__error()
    : nicotine.platform === 'android' ? libc.ptr.__errno() : libc.ptr.__errno_location();
  const value = new Int32Array(1);
  libc.ptr.memcpy(value.buffer, address, 4n);
  return value[0];
}
