// Selected network adapters already own sockaddr layouts, resolver traversal,
// native console streams and socket read/write widths. Add readiness here.
export function nonblocking(io, fd, flag) {
  const flags = io.libc.fcntl.variadic(2)(fd, 3, 0);
  if (flags < 0 || io.libc.fcntl.variadic(2)(fd, 4, flags | flag)) throw Error('Cannot make socket nonblocking');
}
export function ready(io, fd, input, output, milliseconds, read = true) {
  const buffer = new ArrayBuffer(input ? 16 : 8), view = new DataView(buffer);
  // Ignore the socket when only stdin matters, including any pending hangup.
  view.setInt32(0, read || output ? fd : -1, true);
  view.setInt16(4, (read ? 1 : 0) | (output ? 4 : 0), true);
  if (input) { view.setInt32(8, 0, true); view.setInt16(12, 1, true); }
  const result = io.libc.poll(buffer, io.pollCount(input ? 2 : 1), milliseconds);
  if (result < 0) {
    if (io.errno() === 4) return {};
    throw Error('Socket readiness failed');
  }
  const events = view.getInt16(6,true);
  if (events & 32) throw Error('Invalid socket');
  return {read:read && !!(events & (1|8|16)), write:!!(events & (4|8|16)),
    input:input && !!(view.getInt16(14,true) & (1|8|16))};
}
export function accept(io, fd) { return io.api.accept(fd, null, null); }
export function socketError(io, fd, option) {
  const value = new Int32Array(1), length = new Int32Array([4]);
  if (io.api.getsockopt(fd,io.socketLevel,option,value.buffer,length.buffer)) throw Error('Cannot inspect socket error');
  return value[0];
}
