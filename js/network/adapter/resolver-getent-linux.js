import { nativeArguments } from '../../nicotine/process.js';
import { isIP } from '../ip.js';

const GETENT = '/usr/bin/getent';
const MAX_OUTPUT = 64 * 1024;

function ipv6Hosts(io, host) {
  let contents;
  try { contents = io.text('/etc/hosts'); }
  catch { return []; } // The resolver can also answer from DNS.
  const matches = [];
  for (const line of contents.split('\n')) {
    const [address, ...names] = line.split('#', 1)[0].trim().split(/[ \t-\r]+/);
    if (names.includes(host) && isIP(address) === 6) matches.push(address);
  }
  return matches;
}

function resolveAddresses(io, host, addresses, service, socketType) {
  const resolve = address => io.resolve(address, service, socketType, 4); // AI_NUMERICHOST
  const result = [...addresses];
  if (!result.some(address => address.includes(':') && !address.includes('%')))
    return result.flatMap(resolve);

  // Alpine getent formats IPv6 with inet_ntop, which omits the socket scope.
  if (isIP(host)) return resolve(host);
  const local = ipv6Hosts(io, host);
  if (!local.some(address => address.includes('%'))) return result.flatMap(resolve);
  const variants = new Map();
  for (const address of local) {
    let entries;
    try { entries = resolve(address); }
    catch { continue; } // A stale scope name no longer identifies an interface.
    for (const entry of entries) {
      const [bare] = entry.name.split('%', 1);
      if (!addresses.has(bare)) continue;
      if (!variants.has(bare)) variants.set(bare, new Map());
      variants.get(bare).set(entry.name, entry);
    }
  }
  return result.flatMap(address => variants.has(address) ? [...variants.get(address).values()] : resolve(address));
}

// musl resolves ahosts with getaddrinfo. Run the system helper off the event
// loop, then use a numeric-only lookup to build sockaddr values with the
// caller's original service and socket type.
export function startGetentLookup(io, host, service, socketType) {
  if (typeof host !== 'string' || host.includes('\0')) throw Error('Invalid hostname');
  const libc = io.api, pipe = new Int32Array(2);
  if (libc.pipe2(pipe.buffer, 0x80000)) throw Error('Cannot open resolver pipe'); // O_CLOEXEC
  const [reader, writer] = pipe;
  const actions = new ArrayBuffer(1024); // Opaque posix_spawn_file_actions_t.
  const child = new Int32Array(1);
  let actionsReady = false;
  function check(code) {
    if (code) throw Error('Cannot start system lookup with ' + GETENT + ' (' + code + ')');
  }
  try {
    io.nonblocking(reader);
    check(libc.posix_spawn_file_actions_init(actions));
    actionsReady = true;
    check(libc.posix_spawn_file_actions_addclose(actions, reader));
    check(libc.posix_spawn_file_actions_adddup2(actions, writer, 1));
    if (writer !== 1) check(libc.posix_spawn_file_actions_addclose(actions, writer));
    check(libc.posix_spawn_file_actions_addopen(actions, 2, '/dev/null', 1, 0)); // O_WRONLY
    const slot = libc.ptr.dlsym(null, 'environ');
    if (Native.isNull(slot)) throw Error('Cannot read resolver environment');
    const environment = new DataView(io.copy(slot, 8)).getBigUint64(0, true);
    const argv = nativeArguments([GETENT, 'ahosts', host]);
    check(libc.posix_spawn(child.buffer, GETENT, actions, null, argv.pointers.buffer, Native.pointer(environment)));
  } catch (error) {
    libc.close(reader);
    throw error;
  } finally {
    libc.close(writer);
    if (actionsReady) libc.posix_spawn_file_actions_destroy(actions);
  }

  const status = new Int32Array(1), scratch = new Uint8Array(4096);
  let output = '', finished = false, stopped = false, failure;
  function stop() {
    if (!stopped) {
      stopped = true;
      libc.kill(child[0], 9);
    }
  }
  function collect() {
    for (;;) {
      const count = io.readInto(reader, scratch.buffer);
      if (count === 0) return;
      if (count < 0) {
        const error = io.errno();
        if (error === 4) continue; // EINTR
        if (error === 11) return; // EAGAIN
        throw Error('Cannot read system lookup results');
      }
      if (output.length + count > MAX_OUTPUT) throw Error('System lookup output exceeds 64 KiB');
      output += String.fromCharCode(...scratch.subarray(0, count));
    }
  }
  return {
    get finished() { return finished; },
    cancel() {
      if (finished) return true;
      stop();
      return false; // The event loop retains the lookup until waitpid has reaped it.
    },
    poll() {
      if (finished) throw Error('Lookup already completed');
      if (!stopped) {
        try { collect(); }
        catch (error) { failure = error; stop(); }
      }
      const result = libc.waitpid(child[0], status.buffer, 1); // WNOHANG
      if (result === 0 || (result < 0 && io.errno() === 4)) return null;
      try {
        if (failure) throw failure;
        if (stopped) return [];
        if (result < 0 || status[0]) throw Error('Cannot resolve ' + host + ' with the system resolver');
        collect(); // Once the child is reaped, the pipe has no more writers.
        const addresses = new Set();
        for (const line of output.split('\n')) {
          const address = line.split(/\s+/, 1)[0];
          if (isIP(address)) addresses.add(address);
        }
        if (!addresses.size) throw Error('Cannot resolve ' + host + ' with the system resolver');
        return resolveAddresses(io, host, addresses, service, socketType);
      } finally {
        finished = true;
        libc.close(reader);
      }
    },
  };
}
