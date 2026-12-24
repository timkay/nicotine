import { windowsCommandLine } from '../windows-arguments.js';
import { wide, wideText } from '../text.js';
import { executableImage } from './image.js';

export class Adapter {
  constructor() { this.kernel = Native.library('kernel32.dll'); }

  environment(name) {
    const buffer = new ArrayBuffer(65536);
    const size = this.kernel.GetEnvironmentVariableW(wide(name), buffer, 32768);
    return size > 0 && size < 32768 ? wideText(buffer) : '';
  }

  absolute(path) {
    const buffer = new ArrayBuffer(65536);
    const size = this.kernel.GetFullPathNameW(wide(path), 32768, buffer, null);
    if (!size || size >= 32768) throw Error('Cannot resolve application path');
    return wideText(buffer);
  }

  executableIdentity(path) {
    const {check, range, u16, u32} = executableImage(path);
    check(u16(0) === 0x5a4d);
    const pe = u32(60);
    range(pe, 24);
    check(u32(pe) === 0x4550 && (u16(pe + 22) & 0x2002) === 2); // executable, not DLL
    const count = u16(pe + 6), optional = u16(pe + 20), table = pe + 24 + optional;
    check(optional >= 112 && count > 0 && count <= 96);
    range(pe + 24, optional + count * 40);
    check(u16(pe + 24) === 0x20b); // PE32+
    const entry = u32(pe + 40);
    range(0, u32(pe + 84)); // SizeOfHeaders
    let executableEntry = false;
    for (let index = 0; index < count; index++) {
      const section = table + index * 40;
      const size = u32(section + 16), address = u32(section + 12);
      range(u32(section + 20), size);
      if ((u32(section + 36) & 0x20000000) && entry >= address && entry - address < size)
        executableEntry = true;
    }
    check(executableEntry);
    return 'pe64:' + u16(pe + 4);
  }

  fingerprint(path) {
    const handle = this.kernel.ptr.CreateFileW(wide(path), 0, 7, null, 3, 0x02000000, null);
    if (Native.address(handle) === 0xffffffffffffffffn) return null;
    const buffer = new ArrayBuffer(52), value = new DataView(buffer);
    try {
      if (!this.kernel.GetFileInformationByHandle(handle, buffer)) return null;
      return [28, 44, 48, 32, 36, 20, 24, 4, 8].map(offset => value.getUint32(offset, true)).join(':');
    } finally { this.kernel.CloseHandle(handle); }
  }

  spawn(args, wait) {
    const command = wide(windowsCommandLine(args));
    const startup = new ArrayBuffer(104), process = new BigUint64Array(3);
    new DataView(startup).setUint32(0, 104, true);
    if (!this.kernel.CreateProcessW(wide(args[0]), command, null, null, false,
        0x08000000, null, null, startup, process.buffer)) throw Error('Cannot start ' + args[0]);
    const handle = Native.pointer(process[0]);
    try {
      if (!wait) return;
      if (this.kernel.u32.WaitForSingleObject(handle, 30000) !== 0) {
        this.kernel.TerminateProcess(handle, 1);
        throw Error('Package validation timed out');
      }
      const status = new Uint32Array(1);
      if (!this.kernel.GetExitCodeProcess(handle, status.buffer) || status[0])
        throw Error('Replacement universal package is incomplete or invalid');
    } finally {
      this.kernel.CloseHandle(handle);
      this.kernel.CloseHandle(Native.pointer(process[1]));
    }
  }

  launch(args) { this.spawn(args, false); }
  check(args) { this.spawn(args, true); }
}
