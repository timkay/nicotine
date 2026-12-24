// Read only the kernel's existing ARP cache. Never probe or resolve a hostname.
export function neighbors(network) {
  const c = network.api, fd = c.open.variadic(2)('/proc/net/arp', 0);
  if (fd < 0) return new Map();
  let text = '';
  try {
    const buffer = new ArrayBuffer(4096);
    while (text.length < 1048576) {
      const length = Number(c.i64.read(fd, buffer, 4096n));
      if (length <= 0) break;
      text += String.fromCharCode(...new Uint8Array(buffer, 0, length));
    }
  } finally { c.close(fd); }
  const result = new Map();
  for (const line of text.split('\n').slice(1)) {
    const [address, type, flags, mac] = line.trim().split(/\s+/);
    if (type === '0x1' && (Number(flags) & 2)) result.set(address, mac);
  }
  return result;
}
