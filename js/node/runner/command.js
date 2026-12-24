import { fileHost } from './fs-descriptor/adapter.js';
import {installDisabledPoly1305} from './ssh2-disabled-poly1305.js';
import './modules/async_hooks.js';
import {loadCjs} from './cjs.js';
import { NodeError } from '../errors.js';
import { install, drainTimers } from './globals.js';
import { bind } from './host.js';
import { createPolicy } from './policy.js';
import { resolveSpecifier, resolveNpmEntry, resolveScriptEntry } from './resolver.js';
import { NpmPackages } from './npm.js';
import { bundleFiles } from './bundle-files.js';
import { RemoteFiles } from './remote-files.js';
import { process, closeSignals } from './modules/process.js';
import { inheritedIpc } from './modules/child_process-platform.js';
import './modules/assert.js';
import './modules/buffer.js';
import './modules/child_process.js';
import './modules/crypto.js';
import './modules/dgram.js';
import './modules/diagnostics_channel.js';
import './modules/dns.js';
import './modules/dns-promises.js';
import './modules/events.js';
import './modules/fs.js';
import './modules/fs-promises.js';
import './modules/http.js';
import './modules/http2.js';
import './modules/worker_threads.js';
import './modules/module.js';
import './modules/constants.js';
import './modules/string_decoder.js';
import './modules/https.js';
import './modules/net.js';
import './modules/os.js';
import './modules/perf_hooks.js';
import './modules/path.js';
import './modules/querystring.js';
import './modules/readline.js';
import './modules/sqlite.js';
import './modules/stream.js';
import './modules/timers.js';
import './modules/timers-promises.js';
import './modules/tls.js';
import './modules/tty.js';
import './modules/url.js';
import './modules/util.js';
import './modules/zlib.js';

export const argumentPolicy = {stopAtOperand: true};
export const usage = `node [--npm] [--npm-trace] [--input-type=module|commonjs] [-e CODE | -p CODE | - | SCRIPT | npm:PACKAGE[@VERSION] | URL] [ARGUMENTS...]
Run one JavaScript program. .mjs files, and .js files whose nearest package.json says "type": "module", are ES modules. .cjs and other .js files are CommonJS. An ES module may import CommonJS; require() of an ES module fails with ERR_REQUIRE_ESM.
- reads a script from standard input as CommonJS. -e and -p evaluate ES modules by default. Use --input-type=module with -e or stdin, and --input-type=commonjs with -e, -p or stdin.
Relative imports include the file extension. Package "exports" and "imports" use the import and default conditions. JSON is loaded by its .json suffix; QuickJS accepts import attributes but does not pass them to the loader.
Builtins: assert, buffer, child_process, crypto, events, fs, fs/promises, http, https, net, os, path, process, stream, timers, tls, tty, url, util, zlib.
--npm fetches missing declared dependencies on demand. Explicit npm: imports and HTTP(S) tarball entry points enable remote loading directly. Archives are expanded once in memory; no filesystem extraction or installation scripts. --npm-trace logs downloads and package reads. A hash-pinned initialization shim for SSH2 1.17.0 is installed automatically; callers must exclude chacha20-poly1305@openssh.com. Poly1305 operations throw. NICOTINE_NPM_REGISTRY selects a registry (default https://registry.npmjs.org).
Local entry paths try the exact file, .js, .json and .node, then a directory's package.json main or index.js/index.json/index.node. Native .node files remain unsupported.
HTTP(S) JavaScript URLs run directly, without --npm. Relative modules and package.json are fetched from the remote directory; declared npm dependencies load automatically. Source and missing-file results are cached in memory for this invocation only. A new launch fetches current source. .js/.mjs/.cjs select scripts, .tgz/.tar.gz select archives; other URLs use the response MIME type or gzip signature. Remote files are read-only and directory enumeration is unavailable. Remote code has the same local access as a local script.
Append #path/to/script.js to an npm: or tarball command entry to run that file directly, independent of package exports. Following arguments go to the script.
process.versions.nicotine names this host. process.versions.node is an API-selection compatibility target, not the actual engine version. Native .node addons and the npm CLI are unsupported. HTTP/HTTPS clients and listeners stream bodies over shared nonblocking sockets; connections close after one request. Connection pooling, upgrades, HTTP/2, and automatic decompression are not implemented.`;

function scriptPath(io, file) {
  if (nicotine.platform === 'windows') return io.resolvePath(file);
  if (file.startsWith('/') || /^[A-Za-z]:[\\/]/.test(file)) return file;
  return io.cwd().replace(/[\\/]$/, '') + '/' + file;
}

function parse(args, io) {
  let evalCode = null, printCode = null, inputType = null;
  const execArgv = [];
  let index = 0;
  while (index < args.length) {
    const arg = args[index];
    if (arg === '--') { index++; break; }
    if (arg === '-' || !arg.startsWith('-')) break;
    execArgv.push(arg);
    if (arg === '--npm') io.npm.enabled = true;
    else if (arg === '--npm-trace') io.npm.trace = true;
    else if (arg === '--input-type' || arg.startsWith('--input-type=')) {
      inputType = arg === '--input-type' ? args[++index] : arg.slice('--input-type='.length);
      if (inputType !== 'module' && inputType !== 'commonjs')
        throw new NodeError('ERR_INVALID_ARG_VALUE', '--input-type must be module or commonjs');
      if (arg === '--input-type') execArgv.push(inputType);
    } else if (arg === '-e' || arg === '--eval' || arg.startsWith('--eval=')) {
      evalCode = arg.startsWith('--eval=') ? arg.slice('--eval='.length) : args[++index];
      if (evalCode === undefined) throw new NodeError('ERR_INVALID_ARG_VALUE', 'missing code for -e');
      if (!arg.startsWith('--eval=')) execArgv.push(evalCode);
    } else if (arg === '-p' || arg === '--print' || arg.startsWith('--print=')) {
      printCode = arg.startsWith('--print=') ? arg.slice('--print='.length) : args[++index];
      if (printCode === undefined) throw new NodeError('ERR_INVALID_ARG_VALUE', 'missing code for -p');
      if (!arg.startsWith('--print=')) execArgv.push(printCode);
    } else throw new NodeError('ERR_INVALID_ARG_VALUE', 'unsupported option ' + arg);
    index++;
  }
  const rest = args.slice(index);
  const execPath = nicotine.executable;
  if (evalCode !== null || printCode !== null) {
    if (evalCode !== null && printCode !== null) throw new NodeError('ERR_INVALID_ARG_VALUE', 'pass only one of -e and -p');
    if (printCode !== null && inputType === 'module')
      throw new NodeError('ERR_EVAL_ESM_CANNOT_PRINT', 'Cannot print with ESM input');
    return {eval: true, commonjs: inputType === 'commonjs', print: printCode !== null, code: printCode ?? evalCode, execArgv, execPath,
      argv: [execPath, ...rest]};
  }
  if (!rest.length) throw new NodeError('ERR_INVALID_ARG_VALUE', usage);
  if (rest[0] === '-') {
    return {eval: true, commonjs: inputType !== 'module', stdin: true,
      code: io.stdinText ? io.stdinText() : io.text('-'), execArgv, execPath, argv: [execPath, '-', ...rest.slice(1)]};
  }
  if (inputType !== null) throw new NodeError('ERR_INPUT_TYPE_NOT_ALLOWED', '--input-type only applies to stdin, -e or -p');
  let real;
  if (/^https?:\/\//.test(rest[0]) && !rest[0].includes('#')) {
    real = io.remote.entry(rest[0]);
    if (real) return {eval: false, real, execArgv, execPath, argv: [execPath, real, ...rest.slice(1)]};
  }
  if (rest[0].startsWith('npm:') || /^https?:\/\//.test(rest[0])) {
    real = resolveNpmEntry(rest[0]).path;
    return {eval: false, real, execArgv, execPath, argv: [execPath, real, ...rest.slice(1)]};
  }
  real = resolveScriptEntry(scriptPath(io, rest[0])).path;
  return {eval: false, real, execArgv, execPath, argv: [execPath, real, ...rest.slice(1)]};
}

function statusOf(code) {
  if (code === undefined || code === null || code === 0 || code === '0') return 0;
  const status = Number(code);
  return Number.isInteger(status) ? status : 1;
}

export async function run(args, io, {bundleRoot} = {}) {
  io = new RemoteFiles(new NpmPackages(fileHost(io)).host()).host();
  if (bundleRoot) io = bundleFiles(io, bundleRoot, nicotine.directory().files, path => nicotine.file(path));
  bind(io);
  const invocation = parse(args, io);
  let ipc;
  try {
    install(invocation);
    ipc = inheritedIpc(process);
    installDisabledPoly1305();
    const source = invocation.print
      ? 'globalThis.console.log((\n' + invocation.code + '\n));\n'
      : invocation.code ?? null;
    const state = {
      filename: invocation.real || io.cwd().replace(/[\\/]$/, '') + (invocation.stdin ? '/[stdin]' : '/[eval]'),
      mainId: invocation.eval ? 'nicotine-eval:main' : resolveSpecifier(invocation.real, invocation.real, 'esm').id,
      source,
    };
    nicotine.setModulePolicy(createPolicy(state));
    let settled = false;
    const evaluation = invocation.commonjs
      ? Promise.resolve().then(() => loadCjs(state.filename, state.source))
      : import(invocation.eval ? 'nicotine-eval:main' : invocation.real);
    const loading = evaluation.then(
      () => { settled = true; io.npm.report(); },
      reason => { settled = true; return {reason}; },
    );
    // A module's top-level await can depend on socket readiness or a timer.
    // Service those events while evaluation is still pending.
    await drainTimers(io, () => settled);
    const rejection = await loading;
    if (rejection) {
      const {reason} = rejection;
      // Worker launchers read the error message or stack.
      throw reason ?? Error(String(reason), {cause: reason});
    }
  } finally {
    ipc?.close();
    closeSignals();
    nicotine.setModulePolicy(null);
  }
  return statusOf(process.exitCode);
}
