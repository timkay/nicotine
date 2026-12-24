// IP_ADAPTER_ADDRESSES / IP_ADAPTER_UNICAST_ADDRESS, Windows 64-bit ABI.
// All linked-list pointers must remain inside the caller-owned buffer.
export function interfaces() {
  const ip = Native.library('iphlpapi.dll');
  let buffer;
  let capacity = 16384;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (capacity > 4 * 1024 * 1024) throw Error('Interface buffer exceeds limit');
    buffer = new ArrayBuffer(capacity);
    const size = new Uint32Array([capacity]);
    const status = ip.GetAdaptersAddresses(2, 2 | 4 | 8, null, buffer, size.buffer);
    if (status === 232) return [];
    if (!status) break;
    if (status !== 111 || attempt === 3) throw Error('Cannot enumerate network interfaces: ' + status);
    capacity = size[0];
  }
  const base = Native.address(buffer), data = new DataView(buffer), result = [];
  function offset(pointer, size) {
    const delta = pointer - base;
    if (delta < 0n || delta > BigInt(buffer.byteLength - size)) throw Error('Invalid interface pointer');
    return Number(delta);
  }
  function nodes(first, minimum, visit) {
    const seen = new Set();
    for (let pointer = first; pointer;) {
      if (seen.has(pointer) || seen.size >= 4096) throw Error('Invalid interface list');
      seen.add(pointer);
      const start = offset(pointer, minimum), length = data.getUint32(start, true);
      if (length < minimum) throw Error('Short interface structure');
      offset(pointer, length);
      visit(start);
      pointer = data.getBigUint64(start + 8, true);
    }
  }
  nodes(base, 144, start => {
    const type = data.getUint32(start + 100, true), state = data.getUint32(start + 104, true);
    if (state !== 1 || type === 24 || type === 23 || type === 131) return; // loopback, PPP, tunnel
    nodes(data.getBigUint64(start + 24, true), 57, unicast => {
      const socket = offset(data.getBigUint64(unicast + 16, true), 16);
      if (data.getUint16(socket, true) !== 2) return;
      const prefix = data.getUint8(unicast + 56);
      if (prefix > 32) return;
      const mask = prefix ? (0xffffffff << (32 - prefix)) >>> 0 : 0;
      result.push({address:[...new Uint8Array(buffer, socket + 4, 4)].join('.'),
        mask:[mask >>> 24, (mask >>> 16) & 255, (mask >>> 8) & 255, mask & 255].join('.')});
    });
  });
  return result;
}
