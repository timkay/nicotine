'use strict';
// Optional HTTP/2 imports must not prevent a package using its HTTP/1 or UDP
// path. There is no HTTP/2 transport yet: every transport entry point fails
// explicitly rather than silently substituting HTTP/1.
const { notImplemented } = require('../../errors.js');

function connect() { return notImplemented('http2.connect'); }
function createServer() { return notImplemented('http2.createServer'); }
function createSecureServer() { return notImplemented('http2.createSecureServer'); }

module.exports = { connect, createServer, createSecureServer };
