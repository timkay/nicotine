// IP_ADAPTER_ADDRESSES_LH and IP_ADAPTER_UNICAST_ADDRESS_LH, Windows x64
// natural alignment. Callers own the returned JS values; native pointers never
// escape the bounded GetAdaptersAddresses buffer. No socket is opened.
export function windowsAdapters({includeDns = false} = {}) {
  const ip = Native.library('iphlpapi.dll');
  let buffer;
  let capacity = 16384;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (capacity > 4 * 1024 * 1024) throw Error('Adapter buffer exceeds 4 MiB');
    buffer = new ArrayBuffer(capacity);
    const size = new Uint32Array([capacity]);
    // AF_UNSPEC; skip anycast/multicast, include interfaces without addresses.
    const flags = 2 | 4 | 256 | (includeDns ? 0 : 8);
    const result = ip.GetAdaptersAddresses(0, flags, null, buffer, size.buffer);
    if (result === 232) return [];
    if (result === 0) break;
    if (result !== 111) throw Error(`GetAdaptersAddresses: Win32 error ${result}`);
    if (attempt === 3 || size[0] <= capacity) throw Error('Adapter buffer retry exhausted');
    capacity = size[0];
  }
  const base = Native.address(buffer), data = new DataView(buffer);
  function offset(pointer, bytes) {
    const delta = pointer - base;
    if (delta < 0n || delta > BigInt(buffer.byteLength - bytes))
      throw Error('Adapter pointer outside owned buffer');
    return Number(delta);
  }
  function stringAt(pointer, unicode) {
    if (!pointer) return '';
    const start = offset(pointer, unicode ? 2 : 1), step = unicode ? 2 : 1;
    let value = '';
    for (let i = start; i + step <= buffer.byteLength && i < start + 4096; i += step) {
      const character = unicode ? data.getUint16(i, true) : data.getUint8(i);
      if (!character) return value;
      value += String.fromCharCode(character);
    }
    throw Error('Unterminated adapter string');
  }
  function nodes(first, minimum, visit) {
    const seen = new Set();
    for (let pointer = first; pointer;) {
      if (seen.has(pointer) || seen.size >= 4096) throw Error('Adapter list cycle or limit');
      seen.add(pointer);
      const start = offset(pointer, 16), length = data.getUint32(start, true);
      if (length < minimum) throw Error('Unsupported adapter structure Length');
      offset(pointer, length);
      visit(start, length);
      pointer = data.getBigUint64(start + 8, true);
    }
  }
  function socketAddress(node) {
    const pointer = data.getBigUint64(node + 16, true);
    const size = data.getInt32(node + 24, true);
    if (size < 2) throw Error('Invalid sockaddr length');
    const socket = offset(pointer, size), family = data.getUint16(socket, true);
    if (family !== 2 && family !== 23) return null;
    if (size < (family === 2 ? 16 : 28)) throw Error('Short sockaddr');
    const addressOffset = socket + (family === 2 ? 4 : 8);
    const bytes = buffer.slice(addressOffset, addressOffset + (family === 2 ? 4 : 16));
    return {family: family === 2 ? 'IPv4' : 'IPv6',
      address: formatAddress(family, bytes),
      scopeid: family === 23 ? data.getUint32(socket + 24, true) : 0};
  }
  const adapters = [];
  nodes(base, 144, (start, length) => {
    const macLength = data.getUint32(start + 88, true);
    if (macLength > 8) throw Error('Invalid adapter MAC length');
    const adapter = {
      name: stringAt(data.getBigUint64(start + 16, true), false),
      alias: stringAt(data.getBigUint64(start + 72, true), true),
      description: stringAt(data.getBigUint64(start + 64, true), true),
      mac: new Uint8Array(buffer.slice(start + 80, start + 80 + macLength)),
      type: data.getUint32(start + 100, true), oper: data.getUint32(start + 104, true),
      mtu: data.getUint32(start + 96, true),
      index: data.getUint32(start + 4, true), ipv6Index: data.getUint32(start + 108, true),
      luid: length >= 232 ? data.getBigUint64(start + 224, true) : 0n,
      addresses: [],
    };
    if (length >= 200) {
      adapter.transmitSpeed = data.getBigUint64(start + 184, true);
      adapter.receiveSpeed = data.getBigUint64(start + 192, true);
    }
    nodes(data.getBigUint64(start + 24, true), 48, (unicast, unicastLength) => {
      const address = socketAddress(unicast);
      if (!address) return;
      adapter.addresses.push({...address,
        prefix: unicastLength >= 57 ? data.getUint8(unicast + 56) : 255,
        dadState: data.getUint32(unicast + 40, true)});
    });
    if (includeDns) {
      adapter.dnsServers = [];
      // FirstDnsServerAddress: IP_ADAPTER_DNS_SERVER_ADDRESS_XP, x64.
      nodes(data.getBigUint64(start + 48, true), 32, dns => {
        const address = socketAddress(dns);
        if (address) adapter.dnsServers.push(address);
      });
    }
    adapters.push(adapter);
  });
  return adapters;
}

// Fresh snapshot per Resolver, in Windows enumeration order. Like c-ares,
// ignore inactive adapters and Windows' obsolete IPv6 discovery placeholders.
// This does not implement Windows DNS policy (NRPT) or route-metric ranking.
export function windowsDnsServers() {
  const servers = new Set();
  for (const adapter of windowsAdapters({includeDns: true})) {
    if (adapter.oper !== 1) continue; // IfOperStatusUp
    for (const server of adapter.dnsServers) {
      let address = server.address;
      if (address === '0.0.0.0' || address === '::' || /^fec0:0:0:ffff::[123]$/i.test(address)) continue;
      if (server.family === 'IPv6') {
        // Preserve native scope; link-local servers require an interface zone.
        const scope = server.scopeid || (/^fe[89ab][0-9a-f]:/i.test(address) ? adapter.ipv6Index : 0);
        if (scope) address += '%' + scope;
      }
      servers.add(address);
    }
  }
  return [...servers];
}

function formatAddress(family, bytes) {
  const winsock = Native.library('ws2_32.dll');
  const output = new Uint16Array(64);
  if (Native.isNull(winsock.ptr.InetNtopW(family, bytes, output.buffer, 64n))) throw Error('Cannot format adapter address');
  const end = output.indexOf(0);
  return String.fromCharCode(...output.subarray(0, end < 0 ? output.length : end));
}

export function networkInterfaces() {
  const interfaces = {};
  for (const adapter of windowsAdapters()) {
    if (adapter.oper !== 1) continue;
    const name = adapter.alias || adapter.name;
    const mac = adapter.mac.length ? Array.from(adapter.mac, value => value.toString(16).padStart(2, '0')).join(':') : '00:00:00:00:00:00';
    for (const address of adapter.addresses) {
      if (address.dadState === 2) continue; // Duplicate address, not usable.
      const ipv6 = address.family === 'IPv6', width = ipv6 ? 128 : 32;
      const validPrefix = address.prefix <= width;
      const mask = new Uint8Array(width / 8);
      if (validPrefix) {
        for (let bit = 0; bit < address.prefix; bit++) mask[bit >> 3] |= 128 >> (bit & 7);
      }
      const info = {address: address.address, family: address.family,
        netmask: validPrefix ? formatAddress(ipv6 ? 23 : 2, mask.buffer) : '',
        internal: adapter.type === 24, mac,
        cidr: validPrefix ? address.address + '/' + address.prefix : null};
      if (ipv6) info.scopeid = address.scopeid;
      (interfaces[name] ||= []).push(info);
    }
  }
  return interfaces;
}
