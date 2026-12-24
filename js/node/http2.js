// Optional HTTP/2 imports must not prevent a package using its HTTP/1 or UDP
// path. There is no HTTP/2 transport yet: every transport entry point fails
// explicitly rather than silently substituting HTTP/1.
import { notImplemented } from './errors.js';

export function connect() { return notImplemented('http2.connect'); }
export function createServer() { return notImplemented('http2.createServer'); }
export function createSecureServer() { return notImplemented('http2.createSecureServer'); }

export default { connect, createServer, createSecureServer };
