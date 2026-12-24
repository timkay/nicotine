// Linux 64-bit socket ABI. These are software receive timestamps from the
// kernel, not NIC hardware timestamps and not the time our event loop wakes.
export class ReceiveTimestamp {
  constructor(network, socket) {
    this.network = network;
    this.socket = socket;
    this.message = new ArrayBuffer(56); // struct msghdr
    this.vector = new ArrayBuffer(16); // struct iovec
    this.control = new ArrayBuffer(128);
    this.clock = new BigInt64Array(2); // struct timespec, CLOCK_REALTIME
    this.fields = new DataView(this.message);
    this.vectorFields = new DataView(this.vector);
    this.fields.setBigUint64(16, Native.address(this.vector), true);
    this.fields.setBigUint64(24, 1n, true);
    this.fields.setBigUint64(32, Native.address(this.control), true);
    const enabled = new Int32Array([1]);
    // SOL_SOCKET=1, SO_TIMESTAMPNS_NEW=64: two signed 64-bit time fields.
    if (network.api.setsockopt(socket, 1, 64, enabled.buffer, 4))
      throw Error('Cannot enable kernel receive timestamps');
  }
  receive(buffer, length, offset) {
    this.arrival = null;
    this.readTime = null;
    this.vectorFields.setBigUint64(0, Native.address(buffer) + BigInt(offset), true);
    this.vectorFields.setBigUint64(8, BigInt(length), true);
    this.fields.setBigUint64(40, BigInt(this.control.byteLength), true);
    this.fields.setInt32(48, 0, true);
    const received = Number(this.network.api.i64.recvmsg(this.socket, this.message, 0));
    if (received < 0) {
      const code = this.network.error();
      // EINTR leaves the datagram unread. Retry on the next readiness event,
      // just like the ordinary socket reader; a signal is not a disconnect.
      if (code !== 4 && !this.network.pending(code)) throw Error('Network read failed (socket error ' + code + ')');
      return received;
    }
    // Kernel timestamps use realtime. Never subtract performance.now() here.
    if (this.network.api.clock_gettime(0, this.clock.buffer) === 0)
      this.readTime = this.clock[0] * 1000000000n + this.clock[1];
    this.truncated = Boolean(this.fields.getInt32(48, true) & 8); // MSG_CTRUNC
    if (this.truncated) return received;
    const size = Math.min(Number(this.fields.getBigUint64(40, true)), this.control.byteLength);
    const control = new DataView(this.control);
    for (let at = 0; at + 16 <= size;) {
      const bytes = Number(control.getBigUint64(at, true));
      if (bytes < 16 || bytes > size - at) break;
      if (control.getInt32(at + 8, true) === 1 && control.getInt32(at + 12, true) === 64 && bytes >= 32) {
        const seconds = control.getBigInt64(at + 16, true);
        const nanos = control.getBigInt64(at + 24, true);
        if (seconds >= 0n && nanos >= 0n && nanos < 1000000000n)
          this.arrival = seconds * 1000000000n + nanos;
        break;
      }
      at += Math.ceil(bytes / 8) * 8; // CMSG_ALIGN on this ABI
    }
    return received;
  }
  observe(timing) {
    if (this.arrival === null) {
      timing.count(this.truncated ? 'kernelTimestampTruncated' : 'kernelTimestampMissing');
      return;
    }
    timing.count('kernelTimestampedPackets');
    if (this.previousArrival !== undefined) {
      const gap = Number(this.arrival - this.previousArrival) / 1000000;
      if (gap >= 0) timing.observe('kernelArrivalGap', gap);
      else timing.count('kernelTimestampBackwards');
    }
    this.previousArrival = this.arrival;
    if (this.readTime !== null) {
      const delay = Number(this.readTime - this.arrival) / 1000000;
      if (delay >= 0) timing.observe('kernelToReadDelay', delay);
      else timing.count('kernelTimestampBackwards');
    } else timing.count('kernelReadClockMissing');
  }
  close() {
    if (this.network.api.setsockopt(this.socket, 1, 64, new Int32Array([0]).buffer, 4))
      throw Error('Cannot disable kernel receive timestamps');
  }
}
