import {encodeUTF8} from '../../utf8.js';
import {wideText} from '../text.js';
import {OWNED_DOCUMENT_ORIGIN} from '../document-origin.js';

// NavigateToString creates an opaque about:blank origin and disables WebCodecs
// and other secure-context APIs. Serve the owned document entirely in memory
// at an HTTPS origin instead. No HTTP server or local file mapping is involved.
// https://learn.microsoft.com/microsoft-edge/webview2/concepts/working-with-local-content
export function navigateDocument({browser, environment, html, name, call, callback, wide, libc, ole}) {
  const url = `${OWNED_DOCUMENT_ORIGIN}/${name}.html`;
  const bytes = encodeUTF8(html);
  const resource = callback('ab00b74c-15f1-4646-80e8-e76341d25d71', [null, null], (_sender, args) => {
    const output = new BigUint64Array(1);
    call(args, 3, output.buffer); // get_Request
    const request = Native.pointer(output[0]);
    let uri = null;
    try {
      call(request, 3, output.buffer); // get_Uri
      uri = Native.pointer(output[0]);
      const length = Number(libc.u64.wcslen(uri));
      const text = new ArrayBuffer(length * 2);
      libc.ptr.memcpy(text, uri, BigInt(text.byteLength));
      if (wideText(text) !== url) return;
    } finally {
      if (uri) ole.void.CoTaskMemFree(uri);
      call(request, 2);
    }
    const stream = Native.library('shlwapi.dll').ptr.SHCreateMemStream(bytes.buffer, bytes.byteLength);
    if (Native.isNull(stream)) throw Error('Cannot create WebView document stream');
    let response = null;
    try {
      call(environment, 4, stream, 200, wide('OK'),
        wide('Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store'), output.buffer);
      response = Native.pointer(output[0]);
      call(args, 5, response); // put_Response retains the response and its stream.
    } finally {
      if (response) call(response, 2);
      call(stream, 2);
    }
  });
  // Limit interception to this document URL and document resource context.
  // External navigation and any explicit <base> in the supplied HTML retain
  // their normal behavior; unrelated requests are never supplied app content.
  call(browser, 57, wide(url), 1);
  call(browser, 55, resource, new ArrayBuffer(8));
  call(browser, 5, wide(url));
}
