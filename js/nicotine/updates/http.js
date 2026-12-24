import { wide } from '../text.js';
import { encodeText } from '../encode-text.js';
import { httpsAddress } from '../app-links.js';

// Synchronous HTTPS belongs only in the short-lived desktop update worker.
// System certificate validation stays enabled; redirects are not followed.
export function download(url, maximum) {
  httpsAddress(url);
  return nicotine.platform === 'windows' ? windowsDownload(url, maximum) : curlDownload(url, maximum);
}

function combine(chunks, length) {
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result.buffer;
}

function responseError(status) {
  const error = Error('Update server did not return HTTP 200');
  error.status = status;
  return error;
}

function curlDownload(url, maximum) {
  const mac = nicotine.platform === 'macos';
  const curl = Native.library(mac ? '/usr/lib/libcurl.4.dylib' : 'libcurl.so.4');
  const libc = Native.library(mac ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
  const handle = curl.ptr.curl_easy_init();
  if (Native.isNull(handle)) throw Error('Cannot initialize HTTPS download');
  const chunks = [];
  let length = 0;
  const receive = Native.callback.u64(null, 0n, 0n, null, (pointer, size, count) => {
    const bytes = Number(size * count);
    if (!Number.isSafeInteger(bytes) || bytes > maximum - length) return 0n;
    const buffer = new ArrayBuffer(bytes);
    libc.ptr.memcpy(buffer, pointer, BigInt(bytes));
    chunks.push(new Uint8Array(buffer)); length += bytes;
    return BigInt(bytes);
  });
  const address = encodeText(url + '\0');
  // On these LP64 platforms, long options, function addresses and pointers
  // occupy identical integer ABI slots. Keep the variadic thunk all-i64.
  const set = (option, value) => {
    if (curl.curl_easy_setopt.variadic(2)(handle, option, value)) throw Error('Cannot configure HTTPS download');
  };
  try {
    set(10002, Native.address(address)); // CURLOPT_URL
    set(20011, Native.address(receive)); // CURLOPT_WRITEFUNCTION
    set(155, 30000n); // CURLOPT_TIMEOUT_MS
    set(156, 10000n); // CURLOPT_CONNECTTIMEOUT_MS
    set(99, 1n); // CURLOPT_NOSIGNAL
    set(45, 1n); // CURLOPT_FAILONERROR
    const error = curl.curl_easy_perform(handle);
    const status = new BigInt64Array(1);
    if (curl.curl_easy_getinfo.variadic(2)(handle, 0x200002, status.buffer))
      throw Error('Cannot read update server response');
    if (status[0] !== 0n && status[0] !== 200n) throw responseError(Number(status[0]));
    if (error) throw Error(curl.str.curl_easy_strerror(error));
    if (status[0] !== 200n) throw responseError(Number(status[0]));
    return combine(chunks, length);
  } finally { curl.void.curl_easy_cleanup(handle); }
}

function windowsDownload(url, maximum) {
  const address = httpsAddress(url);
  const api = Native.library('winhttp.dll');
  const session = api.ptr.WinHttpOpen(wide('Nicotine app updater'), 0, null, null, 0);
  let connection = null, request = null;
  try {
    if (Native.isNull(session)) throw Error('Cannot initialize HTTPS download');
    api.WinHttpSetTimeouts(session, 10000, 10000, 30000, 30000);
    connection = api.ptr.WinHttpConnect(session, wide(address.host), address.port, 0);
    request = api.ptr.WinHttpOpenRequest(connection, wide('GET'), wide(address.path), null, null, null, 0x800000);
    if (Native.isNull(request)) throw Error('Cannot open update request');
    const redirectPolicy = new Uint32Array([0]); // WINHTTP_OPTION_REDIRECT_POLICY_NEVER
    if (!api.WinHttpSetOption(request, 88, redirectPolicy.buffer, 4) ||
        !api.WinHttpSendRequest(request, null, 0, null, 0, 0, 0n) || !api.WinHttpReceiveResponse(request, null))
      throw Error('Update server did not respond');
    const status = new Uint32Array(1), size = new Uint32Array([4]);
    if (!api.WinHttpQueryHeaders(request, 0x20000013, null, status.buffer, size.buffer, null))
      throw Error('Cannot read update server response');
    if (status[0] !== 200) throw responseError(status[0]);
    const chunks = [], buffer = new Uint8Array(32768), actual = new Uint32Array(1);
    let length = 0;
    const deadline = Date.now() + 30000;
    for (;;) {
      if (Date.now() > deadline) throw Error('Update download timed out');
      if (!api.WinHttpReadData(request, buffer.buffer, buffer.length, actual.buffer)) throw Error('Cannot read update response');
      if (!actual[0]) break;
      if (actual[0] > maximum - length) throw Error('Update response is too large');
      chunks.push(buffer.slice(0, actual[0])); length += actual[0];
    }
    return combine(chunks, length);
  } finally {
    for (const handle of [request, connection, session]) if (!Native.isNull(handle)) api.WinHttpCloseHandle(handle);
  }
}
