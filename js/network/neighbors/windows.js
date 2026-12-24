// GetIpNetTable reads the existing IPv4 neighbor cache; unlike SendARP it
// never waits for a network reply. MIB_IPNETROW is 24 bytes on Win32 and Win64.
export function neighbors() {
  const ip = Native.library('iphlpapi.dll'), size = new Uint32Array([16384]);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (size[0] < 4 || size[0] > 1048576) return new Map();
    const buffer = new ArrayBuffer(size[0]);
    const status = ip.GetIpNetTable(buffer, size.buffer, false);
    if (status === 122) continue; // ERROR_INSUFFICIENT_BUFFER
    if (status) return new Map();
    const data = new DataView(buffer), result = new Map();
    const count = data.getUint32(0, true);
    if (count > (buffer.byteLength - 4) / 24) return result;
    for (let index = 0; index < count; index++) {
      const offset = 4 + index * 24, type = data.getUint32(offset + 20, true);
      if (data.getUint32(offset + 4, true) !== 6 || ![3, 4].includes(type)) continue;
      const address = [...new Uint8Array(buffer, offset + 16, 4)].join('.');
      const mac = [...new Uint8Array(buffer, offset + 8, 6)]
        .map(byte => byte.toString(16).padStart(2, '0')).join(':');
      result.set(address, mac);
    }
    return result;
  }
  return new Map();
}
