import { networkLoop } from '../../../network/loop.js';
import { textFrom } from '../../data.js';
import { NodeError } from '../../errors.js';
import { host } from '../host.js';
import { register } from '../registry.js';

function field(bytes, offset) {
  let end = offset;
  while (end < bytes.length && bytes[end] !== 0) end++;
  return textFrom(bytes.subarray(offset, end));
}

function uname() {
  const width = nicotine.platform === 'macos' ? 256 : 65;
  const bytes = new Uint8Array(width * (nicotine.platform === 'macos' ? 5 : 6));
  if (host().libc.uname(bytes.buffer) !== 0) throw new NodeError('EIO', 'uname failed');
  return {sysname: field(bytes, 0), nodename: field(bytes, width), release: field(bytes, width * 2), machine: field(bytes, width * 4)};
}

export function type() { return nicotine.platform === 'windows' ? 'Windows_NT' : uname().sysname; }
export function endianness() { return new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 ? 'LE' : 'BE'; }

export function platform() {
  if (nicotine.platform === 'macos') return 'darwin';
  if (nicotine.platform === 'windows') return 'win32';
  return 'linux';
}

export function arch() {
  if (nicotine.platform === 'windows') return host().environment('PROCESSOR_ARCHITECTURE') || 'x64';
  const machine = uname().machine;
  if (machine === 'x86_64' || machine === 'amd64') return 'x64';
  if (machine === 'aarch64' || machine === 'arm64') return 'arm64';
  return machine || 'unknown';
}

export function hostname() {
  if (nicotine.platform === 'windows') return host().environment('COMPUTERNAME') || 'localhost';
  return uname().nodename;
}

export function tmpdir() {
  return host().environment('TMPDIR') || host().environment('TEMP') || host().environment('TMP') || (nicotine.platform === 'windows' ? 'C:\\Windows\\Temp' : '/tmp');
}

export function homedir() {
  return host().environment('HOME') || host().environment('USERPROFILE') || '';
}

export function release() {
  if (nicotine.platform === 'windows') return host().environment('OS') || '';
  return uname().release;
}

export function networkInterfaces() {
  return networkLoop().io.networkInterfaces();
}

export function availableParallelism() {
  if (nicotine.platform === 'linux') {
    // Linux returns the calling thread's affinity mask, including container
    // restrictions. Retry with a larger mask for systems with many CPUs.
    const libc = host().libc;
    for (let size = 128; size <= 8192; size *= 2) {
      const mask = new Uint8Array(size);
      if (libc.sched_getaffinity(0, Native.u64(BigInt(size)), mask.buffer) === 0) {
        let count = 0;
        for (let byte of mask) while (byte) { count += byte & 1; byte >>>= 1; }
        if (count) return count;
        throw new Error('CPU affinity mask is empty');
      }
    }
    throw new Error('Cannot determine CPU affinity');
  }
  if (nicotine.platform === 'macos') {
    const value = new Uint32Array(1), size = new BigUint64Array([4n]);
    if (host().libc.sysctlbyname('hw.logicalcpu', value.buffer, size.buffer, null, Native.u64(0n)) === 0 && value[0])
      return value[0];
    throw new Error('Cannot determine available CPU count');
  }
  if (nicotine.platform === 'windows') {
    const kernel = Native.library('kernel32.dll');
    const processMask = new BigUint64Array(1), systemMask = new BigUint64Array(1);
    if (!kernel.GetProcessAffinityMask(kernel.ptr.GetCurrentProcess(), processMask.buffer, systemMask.buffer))
      throw new Error('Cannot determine CPU affinity');
    let mask = processMask[0], count = 0;
    while (mask) { count += Number(mask & 1n); mask >>= 1n; }
    if (count) return count;
    throw new Error('CPU affinity mask is empty');
  }
  throw new Error('CPU affinity is not supported on this platform');
}

export const EOL = nicotine.platform === 'windows' ? '\r\n' : '\n';
export const constants = {errno: {ENOENT: 2, EACCES: 13, EEXIST: 17, ENOTDIR: 20, EISDIR: 21, EINVAL: 22}};

const api = {type, endianness, networkInterfaces, platform, arch, hostname, tmpdir, homedir, release, availableParallelism, EOL, constants};
export default api;
register('os', api);
