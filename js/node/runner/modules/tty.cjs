'use strict';
const { host } = require('../host.js');

function isatty(fd) {
  const io = host();
  const probe = nicotine.platform === 'windows' ? io.libc._isatty : io.libc.isatty;
  try { return probe(fd | 0) === 1; }
  catch { return false; }
}

module.exports = {isatty};
