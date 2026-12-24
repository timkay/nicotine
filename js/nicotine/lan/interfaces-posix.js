import { memoryReader } from '../text.js';

// Darwin and glibc share the 64-bit ifaddrs pointer layout, but sockaddr's
// family is a byte on Darwin and a uint16 on Linux. Only active IPv4 LANs.
export function interfaces(network) {
  const c = network.api, read = memoryReader(c), head = new BigUint64Array(1);
  if (c.getifaddrs(head.buffer)) return [];
  const result = [], seen = new Set();
  try {
    for (let pointer = head[0]; pointer;) {
      if (seen.has(pointer) || seen.size >= 4096) throw Error('Invalid interface list');
      seen.add(pointer);
      const entry = new DataView(read(Native.pointer(pointer), 56));
      pointer = entry.getBigUint64(0, true);
      const flags = entry.getUint32(16, true);
      const address = entry.getBigUint64(24, true), mask = entry.getBigUint64(32, true);
      // UP, RUNNING; exclude LOOPBACK and point-to-point VPN interfaces.
      if ((flags & 0x41) !== 0x41 || flags & (8 | 16) || !address || !mask) continue;
      const bytes = new Uint8Array(read(Native.pointer(address), 16));
      const family = network.mac ? bytes[1] : new DataView(bytes.buffer).getUint16(0, true);
      if (family !== 2) continue;
      result.push({address:[...bytes.slice(4, 8)].join('.'),
        mask:[...new Uint8Array(read(Native.pointer(mask), 16)).slice(4, 8)].join('.')});
    }
  } finally { c.void.freeifaddrs(Native.pointer(head[0])); }
  return result;
}
