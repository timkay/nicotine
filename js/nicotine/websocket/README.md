# Local binary WebSocket transport

This component provides a loopback WebSocket server and native socket helpers for
Nicotine applications. It runs in the application's QuickJS process, outside the
generic runtime. Import `WebSocketBridge` from `websocket.js` and `NativeSockets`
from `native-sockets.js` using ordinary relative paths.

## App integration

Subclass `NativeSockets` for the app's authorized upstream connections. Pass a
GUI-thread wake callback to its constructor. Store the server as `this.bridge`,
call `bridge.poll(deadline)` when awakened, and call `watchSockets()` after each
bounded drain to rearm native notifications. Override `watchSockets()` to also
watch app-owned upstream sockets, calling `super.watchSockets()` for the server.
The wake callback must not run before the app finishes constructing its network
object. The server registers its listener when the first endpoint is registered.

Create `new WebSocketBridge(sockets, hooks)`. Hooks are app-owned:

- `open(endpoint, stream)` starts an authorized upstream connection. Call
  `stream.connected()`, consult `stream.writable()` before reading, and deliver
  `stream.receive(buffer, length)` or `stream.error(detail)`. Read bytes at offset
  ten into a buffer with ten reserved prefix bytes, avoiding a framing copy.
- `write(endpoint, bytes)` sends browser binary messages upstream in order.
- `close(endpoint)` closes that upstream connection; it must be idempotent.
- Optional `media(endpoint, kind)` opens an app-authorized datagram channel for
  `video` or `audio`. Return an object with `socket`, `receive(buffer)`,
  `send(bytes)`, and idempotent `close()`. Receives reserve ten prefix bytes.
- Optional `event(endpoint, event)` and `failed(endpoint, detail)` report
  transport diagnostics and unexpected failures. The app owns retry policy.

`register(endpoint)` returns a private WebSocket URL. The endpoint must contain
an app-selected `id`; any other fields are passed to the hooks without assigning
meaning to them. The browser cannot change that endpoint. `pageURL(url, html)`
serves the app's viewer HTML from the matching loopback HTTP origin.
`windowChannel(url, receive, failed)` adds a same-origin text channel for small
window messages. Its returned function queues JSON objects. The socket loop writes
them and reports a disconnected viewer through its failure callback. Call `close(id)` to
revoke the endpoint and its channels, and `shutdown()` before disposing sockets.
The app closes its remaining sockets and calls `sockets.events.close()` on exit.

## Wire format and bounds

Upstream bytes use binary WebSocket messages. The viewer acknowledges cumulative
consumed bytes with decimal text messages; these never reach the upstream.
Outstanding stream data is bounded to 4 MiB. Datagram delivery uses a 1 MiB
outstanding-byte limit. Client messages and outgoing window queues are bounded
to 1 MiB; window messages are limited to 20,000 UTF-8 bytes. Handshakes are capped
at 8 KiB and served HTML at 2 MiB. Partial native writes retain offsets and buffers.
At most 64 accepted clients are retained, with handshake and close deadlines.

The listener binds only to IPv4 `127.0.0.1` on an OS-assigned port. Each endpoint
has a random 256-bit token. Requests require the exact local Host and matching
Origin, the reserved `https://app.invalid` origin for host-owned HTTPS HTML,
or the opaque `null` origin used by other embedded documents; window
channels require the exact local Origin. Pages are uncached and have a restrictive
content security policy. Apps authorize destinations before registration and
remain responsible for authentication and protocol-specific behavior.

## OS adapters and dependencies

Linux uses libc and GLib descriptor sources. macOS uses libSystem, CommonCrypto
and CoreFoundation run-loop sources. Windows uses Winsock, BCrypt, msvcrt and
WSAAsyncSelect on a private message-only window. All callbacks run on the app's
GUI thread and rearm after bounded drains. No libraries are bundled.

Extracted from Relay 0.1.103 without changing its framing or decode path. Linux
packaging and normal app launch are the verification scope for this extraction;
no tests or live input experiments are requested. macOS and Windows sources are
preserved, but native execution on those platforms is deferred.

After shutdown, polling and watch calls are inert; shutdown can be repeated.
The owning app should disable socket notifications before closing the bridge
and ignore late native wake callbacks. Interrupted accepts retry; other accept
failures retain the OS error code for diagnosis.

Applications can supply `hooks.priority(client)` to mark latency-sensitive
clients. Each poll services those clients first, checking their nonblocking
browser and media sockets even when another socket triggered the wake. Other
clients retain readiness filtering. Priority work uses the same deadline and
batch limits as normal work. A channel closed by an earlier callback is skipped.
Relay opts its audio UDP and AAC/PCM decoder channels into this policy; video,
window messages and crop channels retain ordinary priority.

Regression checks: `node tests/test_relay_audio_priority.cjs`,
`node tests/test_websocket_shutdown.cjs`, and
`node tests/test_websocket_media_routes.cjs`. Native Windows/macOS execution of
the priority policy remains unverified.

Receive polling retains one 16 KiB TCP scratch buffer and at most one unused
64 KiB media scratch buffer per client. ClientFrames owns copied input before
returning; queued media frames take exclusive ownership of their backing buffer.
An empty read reuses scratch storage. When 1 MiB is awaiting acknowledgement,
media reads and their readiness subscription pause until the browser returns
credit. Datagrams remain in the OS receive buffer instead of being consumed
and discarded. POSIX error reads
also reuse a four-byte destination while resolving the current thread's errno
pointer on every call. Socket readiness, batching, audio priority and delivery
limits are unchanged. Regression: `node tests/test_websocket_receive_buffers.cjs`.

Media buffers return to a per-client pool only after the entire socket write
completes. Partial writes retain exclusive ownership. The pool holds at most
64 buffers (one receive batch, approximately 4 MiB) per active media connection;
closing that client releases the pool. No pixel/frame mirror or rendering delay
is introduced. The packet-buffer reuse test covers partial writes, EAGAIN,
retained payloads, bounded capacity, and 6,400 packets after warm-up.
