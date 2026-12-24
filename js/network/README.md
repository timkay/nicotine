# Shared asynchronous fetch

`async-fetch.js` provides bounded HTTP or HTTPS GET and POST requests on Linux, macOS,
Windows, Android and iOS. It returns bytes and an HTTP status; it does not
follow redirects or interpret an application response.

```js
import { AsyncFetch } from './async-fetch.js';

const request = new AsyncFetch('https://example.com/data.json', {
  maxBytes: 65536,
  timeoutMs: 30000,
});

// Call from the owning event loop until request.done is true.
request.poll();
if (request.done) {
  if (request.error) throw request.error;
  const {status, bytes} = request.result; // bytes is an ArrayBuffer
}
```

The defaults are 2 MiB and 30 seconds. Polling advances the network work and
enforces the deadline; an application must continue calling it until done.
`cancel()` completes a pending request with a `Fetch cancelled` error and a null result. Later replies, polls and cancellations leave that outcome intact. HTTP
error status codes are results, while network, timeout and size failures set
`error`. The caller decides how to interpret a status such as 404.

Desktop and iOS use NodeBox's HTTP and HTTPS client modules, the shared network
loop and the platform socket adapters. An app that only checks for updates
ships the request code. NodeBox's public HTTP, HTTPS, TCP and TLS modules
also supply the server classes for apps that use them.
Android uses system HTTP on a temporary JNI worker thread; it does not create a
WebView or a permanent helper process. A blocked Android HTTP call may take
until its timeout to return after cancellation. Completed cancelled workers are
collected by a later request or when the runtime closes.
