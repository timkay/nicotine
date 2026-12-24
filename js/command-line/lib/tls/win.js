import { wide } from '../../../nicotine/text.js';
import { bytesOf, joinBytes } from '../../../bytes.js';
import { verifyPeer } from './win-trust.js';

const CONTINUE = 0x90312, INCOMPLETE = 0x80090318, EXPIRED = 0x90317;
const TOKEN = 2, DATA = 1, EXTRA = 5, HEADER = 7, TRAILER = 6;
const REQUEST_FLAGS = 0xc11c; // Replay/sequence detection, confidentiality, allocated output, stream.

function runningUnderWine() {
  try { return !!Native.library('ntdll.dll').str.wine_get_version(); }
  catch (_) { return false; } // This export does not exist on native Windows.
}

// SecBuffer/Desc are 16/16 bytes on the supported 64-bit Windows ABI. Keep
// descriptor storage and referenced JS byte arrays alive for the entire call.
function buffers(items) {
  const storage = new ArrayBuffer(items.length * 16), fields = new DataView(storage);
  items.forEach(([type, data, length = data?.byteLength || 0], index) => {
    fields.setUint32(index * 16, length, true);
    fields.setUint32(index * 16 + 4, type, true);
    fields.setBigUint64(index * 16 + 8, data ? Native.address(data) : 0n, true);
  });
  const descriptor = new ArrayBuffer(16), header = new DataView(descriptor);
  header.setUint32(4, items.length, true);
  header.setBigUint64(8, Native.address(storage), true);
  return {storage, fields, descriptor, items};
}

export function wrapTLS(socket, hostname, {caFile} = {}) {
  const api = Native.library('secur32.dll'), crypto = Native.library('crypt32.dll');
  const libc = Native.library('msvcrt.dll');
  const wine = runningUnderWine();
  const credentials = new ArrayBuffer(16), context = new ArrayBuffer(16), expires = new ArrayBuffer(8);
  const config = new ArrayBuffer(80), settings = new DataView(config);
  settings.setUint32(0, 4, true); // SCHANNEL_CRED version 4.
  settings.setUint32(56, 0x800, true); // TLS 1.2 client; portable across Windows 10+.
  settings.setUint32(72, 0x400018, true); // Strong crypto, explicit verification, no automatic client credentials.
  const target = wide(hostname), attributes = new Uint32Array(1);
  const status = api.AcquireCredentialsHandleW(null, wide('Microsoft Unified Security Protocol Provider'),
    2, null, config, null, null, credentials, expires);
  if (status) throw Error('Cannot acquire Schannel TLS credentials (0x' + (status >>> 0).toString(16) + ')');
  let hasContext = false, closed = false, ended = false;
  let pending = new Uint8Array(), plaintext = new Uint8Array();
  const copy = (pointer, length) => {
    const bytes = new Uint8Array(length);
    if (length) libc.ptr.memcpy(bytes.buffer, pointer, BigInt(length));
    return bytes;
  };
  function dataOf(list, type) {
    for (let index = 0; index < list.items.length; index++) {
      if (list.fields.getUint32(index * 16 + 4, true) !== type) continue;
      const count = list.fields.getUint32(index * 16, true);
      const address = list.fields.getBigUint64(index * 16 + 8, true);
      return copy(Native.pointer(address), count);
    }
    return new Uint8Array();
  }
  function keepExtra(input) {
    let length = 0;
    for (let index = 0; index < input.items.length; index++)
      if (input.fields.getUint32(index * 16 + 4, true) === EXTRA)
        length = input.fields.getUint32(index * 16, true);
    pending = pending.slice(pending.length - length);
  }
  function receive() {
    const bytes = socket.read();
    if (!bytes.length) throw Error('TLS connection ended without close_notify');
    pending = joinBytes([pending, bytes]);
    if (pending.length > 1024 * 1024) throw Error('TLS handshake/record exceeds size limit');
  }
  function step(input) {
    const output = buffers([[TOKEN, null]]);
    let result;
    try {
      result = api.InitializeSecurityContextW(credentials, hasContext ? context : null, target,
        REQUEST_FLAGS, 0, 0, input?.descriptor || null, 0, context, output.descriptor, attributes.buffer, expires) >>> 0;
      if (result === 0 || result === CONTINUE) hasContext = true;
      const token = dataOf(output, TOKEN);
      if (token.length) socket.write(token);
      return result;
    } finally {
      const address = output.fields.getBigUint64(8, true);
      if (address) api.FreeContextBuffer(Native.pointer(address));
    }
  }
  function handshake() {
    let result = hasContext ? CONTINUE : step(null);
    while (result !== 0) {
      if (result !== CONTINUE && result !== INCOMPLETE)
        throw Error('TLS handshake failed (Schannel 0x' + result.toString(16) + ')');
      if (!pending.length || result === INCOMPLETE) receive();
      const input = buffers([[TOKEN, pending.buffer], [0, null]]);
      result = step(input);
      if (result !== INCOMPLETE) keepExtra(input);
    }
    verifyPeer(crypto, api, context, hostname, caFile);
  }
  try {
    handshake();
    const sizes = new Uint32Array(5);
    if (api.QueryContextAttributesW(context, 4, sizes.buffer)) throw Error('Cannot query TLS record sizes');
    return {
      read(size = 65536) {
        while (!plaintext.length && !ended) {
          if (!pending.length) receive();
          const recordType = pending[0]; // TLS 1.2 record type, authenticated by Schannel.
          const input = buffers([[DATA, pending.buffer], [0, null], [0, null], [0, null]]);
          const status = api.DecryptMessage(context, input.descriptor, 0, null) >>> 0;
          if (status === INCOMPLETE) { receive(); continue; }
          if (status !== 0 && status !== EXPIRED)
            throw Error('TLS read failed (Schannel 0x' + status.toString(16) + ')');
          plaintext = status === EXPIRED ? new Uint8Array() : dataOf(input, DATA);
          keepExtra(input);
          // Wine's GnuTLS-backed Schannel returns SEC_E_OK and empty DATA for
          // a verified close_notify, instead of Windows' CONTEXT_EXPIRED.
          // Accept only a successfully decrypted alert (21), never TCP EOF or
          // an empty application-data record. Other alerts are native errors.
          if (status === EXPIRED || (wine && status === 0 && recordType === 21 && !plaintext.length)) ended = true;
        }
        const result = plaintext.slice(0, size);
        plaintext = plaintext.slice(result.length);
        return result;
      },
      write(value) {
        const bytes = typeof value === 'string' ? bytesOf(value) : value;
        for (let offset = 0; offset < bytes.length;) {
          const length = Math.min(bytes.length - offset, sizes[2]);
          if (!length) throw Error('Invalid TLS maximum record size');
          const header = new ArrayBuffer(sizes[0]), data = bytes.slice(offset, offset + length), trailer = new ArrayBuffer(sizes[1]);
          const output = buffers([[HEADER, header], [DATA, data.buffer], [TRAILER, trailer], [0, null]]);
          const status = api.EncryptMessage(context, 0, output.descriptor, 0);
          if (status) throw Error('TLS write failed (Schannel 0x' + (status >>> 0).toString(16) + ')');
          socket.write(joinBytes([dataOf(output, HEADER), dataOf(output, DATA), dataOf(output, TRAILER)]));
          offset += length;
        }
      },
      close() {
        if (closed) return;
        closed = true;
        try {
          const shutdown = new Uint32Array([1]); // SCHANNEL_SHUTDOWN
          const input = buffers([[TOKEN, shutdown.buffer]]);
          if (!api.ApplyControlToken(context, input.descriptor)) step(null);
        } catch (_) {
          // Sending our shutdown alert is best effort: the peer may already
          // have closed after its complete HTTP response. Reads, not cleanup,
          // determine whether the authenticated response was complete.
        } finally { api.DeleteSecurityContext(context); api.FreeCredentialsHandle(credentials); socket.close(); }
      },
    };
  } catch (error) {
    if (hasContext) api.DeleteSecurityContext(context);
    api.FreeCredentialsHandle(credentials);
    throw error;
  }
}
