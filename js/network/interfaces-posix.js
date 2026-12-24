// getifaddrs uses the same pointer layout on 64-bit Linux and Darwin.
// sockaddr family and link-layer address layouts differ by platform.
export function networkInterfaces(io) {
  const head = new BigUint64Array(1);
  if (io.api.getifaddrs(head.buffer)) throw Error('Cannot enumerate network interfaces');
  const interfaces = {}, macs = new Map();
  const darwin = nicotine.platform === 'macos' || nicotine.platform === 'ios';
  const read = (pointer, size) => new DataView(io.copy(Native.pointer(pointer), size));
  const text = pointer => {
    const p = Native.pointer(pointer), length = Number(io.api.u64.strlen(p));
    return String.fromCharCode(...new Uint8Array(io.copy(p, length)));
  };
  try {
    for (let pointer = head[0]; pointer;) {
      const entry = read(pointer, 56);
      pointer = entry.getBigUint64(0, true);
      const addressPointer = entry.getBigUint64(24, true);
      if (!addressPointer) continue;
      const name = text(entry.getBigUint64(8, true));
      const header = read(addressPointer, 2);
      const family = darwin ? header.getUint8(1) : header.getUint16(0, true);
      if (family === (darwin ? 18 : 17)) {
        const linkSize = darwin ? header.getUint8(0) : 20;
        if (linkSize < 8) continue;
        const link = read(addressPointer, linkSize);
        const offset = darwin ? 8 + link.getUint8(5) : 12;
        const length = darwin ? link.getUint8(6) : link.getUint8(11);
        if (length === 6 && offset + length <= link.byteLength)
          macs.set(name, Array.from(new Uint8Array(link.buffer, offset, length), byte => byte.toString(16).padStart(2, '0')).join(':'));
        continue;
      }
      if (family !== 2 && family !== io.ipv6Family) continue;
      const size = family === 2 ? 16 : 28;
      const address = io.copy(Native.pointer(addressPointer), size);
      const maskPointer = entry.getBigUint64(32, true);
      let mask = null;
      if (maskPointer) {
        if (darwin) {
          // Darwin can omit zero suffix bytes and leave sa_family unset.
          const length = read(maskPointer, 2).getUint8(0);
          const padded = new Uint8Array(size);
          if (length) padded.set(new Uint8Array(io.copy(Native.pointer(maskPointer), Math.min(length, size))));
          padded[0] = size; padded[1] = family;
          mask = padded.buffer;
        } else mask = io.copy(Native.pointer(maskPointer), size);
      }
      const value = io.describeAddress(address, size).address;
      let prefix = 0, zero = false, contiguous = true;
      if (mask) {
        const bytes = new Uint8Array(mask, family === 2 ? 4 : 8, family === 2 ? 4 : 16);
        for (const byte of bytes) for (let bit = 7; bit >= 0; bit--) {
          if (byte & (1 << bit)) { if (zero) contiguous = false; prefix++; }
          else zero = true;
        }
      }
      const info = {address: value.split('%')[0], netmask: mask ? io.describeAddress(mask, size).address.split('%')[0] : '',
        family: family === 2 ? 'IPv4' : 'IPv6', mac: '', internal: !!(entry.getUint32(16, true) & 8),
        cidr: mask && contiguous ? value.split('%')[0] + '/' + prefix : null};
      if (family !== 2) info.scopeid = new DataView(address).getUint32(24, true);
      (interfaces[name] ||= []).push(info);
    }
    for (const [name, entries] of Object.entries(interfaces))
      for (const entry of entries) entry.mac = macs.get(name) || '00:00:00:00:00:00';
    return interfaces;
  } finally { io.api.void.freeifaddrs(Native.pointer(head[0])); }
}
