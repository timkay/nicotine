// Darwin routing sysctl: CTL_NET, PF_ROUTE, protocol 0, AF_INET,
// NET_RT_FLAGS, RTF_LLINFO. Reads cached neighbors only, with no network waits.
// rt_msghdr is 92 bytes; its sockaddrs use 4-byte routing alignment.
export function neighbors(network) {
  const mib = new Int32Array([4, 17, 0, 2, 2, 0x400]);
  const size = new BigUint64Array(1), c = network.api;
  const query = buffer => c.sysctl(mib.buffer, 6, buffer, size.buffer, null, 0n);
  if (query(null)) return new Map();
  for (let attempt = 0; attempt < 3; attempt++) {
    const capacity = Number(size[0]);
    if (!capacity || capacity > 1048576) return new Map();
    const buffer = new ArrayBuffer(capacity);
    if (query(buffer)) {
      if (query(null)) break;
      continue;
    }
    if (size[0] > BigInt(capacity)) break;
    return parseNeighbors(new Uint8Array(buffer, 0, Number(size[0])));
  }
  return new Map();
}

export function parseNeighbors(bytes) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), result = new Map();
  for (let offset = 0; offset + 92 <= bytes.length;) {
    const length = data.getUint16(offset, true), end = offset + length;
    if (length < 92 || end > bytes.length) break;
    const flags = data.getUint32(offset + 8, true), addresses = data.getUint32(offset + 12, true);
    if (bytes[offset + 2] !== 5 || !(flags & 0x400) || flags & 2) { offset = end; continue; }
    let cursor = offset + 92, address, mac;
    for (let index = 0; index < 8; index++) {
      if (!(addresses & (1 << index))) continue;
      if (cursor + 2 > end) break;
      const size = bytes[cursor], family = bytes[cursor + 1];
      if (size < 2 || cursor + size > end) break;
      if (index === 0 && family === 2 && size >= 8)
        address = [...bytes.slice(cursor + 4, cursor + 8)].join('.');
      if (index === 1 && family === 18 && size >= 8) {
        const nameLength = bytes[cursor + 5], macLength = bytes[cursor + 6];
        if (macLength === 6 && 8 + nameLength + macLength <= size)
          mac = [...bytes.slice(cursor + 8 + nameLength, cursor + 14 + nameLength)]
            .map(byte => byte.toString(16).padStart(2, '0')).join(':');
      }
      cursor += (size + 3) & ~3;
    }
    if (address && mac) result.set(address, mac);
    offset = end;
  }
  return result;
}
