import { wide, memoryReader } from '../../../nicotine/text.js';

// Numeric reference identities match binary IP SANs, never DNS SANs or CNs.
// Winsock parses the address; Crypt32 parses the certificate extension.
export function numericAddress(hostname) {
  if (!hostname.includes(':') && !/^[\d.]+$/.test(hostname)) return null;
  const ipv6 = hostname.includes(':');
  const bytes = new Uint8Array(ipv6 ? 16 : 4);
  if (Native.library('ws2_32.dll').InetPtonW(ipv6 ? 23 : 2, wide(hostname), bytes.buffer) !== 1)
    throw Error('TLS host is not a valid IP address');
  return bytes;
}

export function verifyIPAddress(api, certificate, address) {
  const libc = Native.library('msvcrt.dll'), read = memoryReader(libc);
  // Win64 CERT_CONTEXT.pCertInfo, then CERT_INFO.cExtension/rgExtension.
  const context = new DataView(read(certificate, 40));
  const info = new DataView(read(Native.pointer(context.getBigUint64(24, true)), 208));
  const extension = api.ptr.CertFindExtension('2.5.29.17', info.getUint32(192, true),
    Native.pointer(info.getBigUint64(200, true)));
  if (Native.isNull(extension)) throw Error('TLS certificate has no IP subject alternative name');
  const value = new DataView(read(extension, 32)); // CERT_EXTENSION.Value
  const output = new BigUint64Array(1), size = new Uint32Array(1);
  if (!api.CryptDecodeObjectEx(1, 12n, Native.pointer(value.getBigUint64(24, true)),
    value.getUint32(16, true), 0x8000, null, output.buffer, size.buffer))
    throw Error('TLS subject alternative names could not be decoded');
  const decoded = Native.pointer(output[0]);
  try {
    // CERT_ALT_NAME_INFO: count, pointer to 24-byte CERT_ALT_NAME_ENTRY values.
    const names = new DataView(read(decoded, 16));
    const entries = Native.pointer(names.getBigUint64(8, true));
    for (let index = 0; index < names.getUint32(0, true); index++) {
      const entry = new DataView(read(entries, 24, index * 24));
      if (entry.getUint32(0, true) !== 8) continue; // CERT_ALT_NAME_IP_ADDRESS
      if (entry.getUint32(8, true) !== address.length) continue;
      if (!libc.memcmp(Native.pointer(entry.getBigUint64(16, true)), address.buffer, BigInt(address.length))) return;
    }
    throw Error('TLS certificate IP address verification failed');
  } finally { Native.library('kernel32.dll').ptr.LocalFree(decoded); }
}
