'use strict';
const { spawn, execFileSync } = require('./child_process-platform.js');
const { Buffer } = require('node:buffer');
const { NodeError } = require('../../errors.js');
const process = require('node:process');

function fork(modulePath, args, options) {
  if (!Array.isArray(args)) { options = args || options || {}; args = []; }
  options ||= {};
  if (options.serialization && options.serialization !== 'json') throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Advanced IPC serialization is not implemented');
  let execArgv = options.execArgv;
  if (execArgv === undefined) {
    execArgv = [];
    for (let index = 0; index < process.execArgv.length; index++) {
      const arg = process.execArgv[index];
      if (['-e', '--eval', '-p', '--print', '--input-type'].includes(arg)) { index++; continue; }
      if (/^--(eval|print|input-type)=/.test(arg)) continue;
      execArgv.push(arg);
    }
  }
  let stdio = options.stdio ?? (options.silent ? 'pipe' : 'inherit');
  if (typeof stdio === 'string') stdio = [stdio, stdio, stdio, 'ipc'];
  if (!Array.isArray(stdio) || stdio.filter(value => value === 'ipc').length !== 1)
    throw new NodeError('ERR_CHILD_PROCESS_IPC_REQUIRED', 'fork requires one IPC descriptor');
  if (nicotine.platform === 'windows') {
    return spawn(options.execPath || process.execPath, [...execArgv, String(modulePath), ...args], {...options, stdio});
  }
  return spawn(options.execPath || process.execPath, [...execArgv, String(modulePath), ...args], {...options, stdio, nodeForkIpc: true});
}

// Collect the existing child stream API; do not duplicate process creation.
function execFile(file, args, options, callback) {
  if (typeof args === 'function') { callback = args; args = []; options = {}; }
  else if (!Array.isArray(args)) { callback = options; options = args || {}; args = []; }
  if (typeof options === 'function') { callback = options; options = {}; }
  options ||= {};
  if (callback !== undefined && typeof callback !== 'function') throw new TypeError('callback must be a function');
  const maximum = options.maxBuffer ?? 1024 * 1024;
  if (!Number.isInteger(maximum) || maximum < 0) throw new RangeError('Invalid maxBuffer');
  const child = spawn(file, args, options);
  const parts = [[], []], sizes = [0, 0];
  let completed = false;
  const finish = error => {
    if (completed) return;
    completed = true;
    const output = parts.map(chunks => {
      const bytes = Buffer.concat(chunks);
      return options.encoding === 'buffer' ? bytes : bytes.toString(options.encoding || 'utf8');
    });
    if (error) { error.stdout = output[0]; error.stderr = output[1]; }
    if (callback) Promise.resolve().then(() => callback(error, ...output));
  };
  [child.stdout, child.stderr].forEach((stream, index) => stream.on('data', chunk => {
    sizes[index] += chunk.length;
    if (sizes[index] > maximum) throw new NodeError('ERR_CHILD_PROCESS_STDIO_MAXBUFFER', 'Child output exceeds maxBuffer');
    parts[index].push(chunk);
  }));
  child.once('error', finish);
  child.once('close', code => {
    let error = null;
    if (code !== 0) {
      error = new Error('Command failed: ' + file);
      error.code = code;
    }
    finish(error);
  });
  return child;
}

function execSync() { throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'child_process.execSync is not implemented'); }

module.exports = {execFile, execFileSync, spawn, execSync, fork};
