import { wide, wideText } from '../text.js';
import { launchMetadata } from './metadata.js';

export class WindowProcess {
  constructor() {
    this.kernel = Native.library('kernel32.dll');
    this.pid = this.kernel.GetCurrentProcessId();
  }
  startTime(pid) {
    const handle = this.kernel.ptr.OpenProcess(0x101000, false, pid); // query limited information + synchronize
    // An unknown PID gives ERROR_INVALID_PARAMETER. Other failures leave its state unknown.
    if (Native.isNull(handle)) return this.kernel.GetLastError() === 87 ? null : undefined;
    try {
      const wait = this.kernel.WaitForSingleObject(handle, 0);
      if (wait === 0) return null;
      if (wait !== 258) return undefined; // WAIT_TIMEOUT means the process is still running.
      const created = new BigUint64Array(1);
      if (!this.kernel.GetProcessTimes(handle, created.buffer, new ArrayBuffer(8), new ArrayBuffer(8), new ArrayBuffer(8)))
        return undefined;
      return String(created[0]);
    } finally { this.kernel.CloseHandle(handle); }
  }
  list(path) {
    const data = new ArrayBuffer(592), names = [];
    const handle = this.kernel.ptr.FindFirstFileW(wide(path + '/*'), data);
    if (Native.address(handle) === 0xffffffffffffffffn) throw Error('Cannot read live-window directory');
    try {
      do { names.push(wideText(data.slice(44, 564))); } while (this.kernel.FindNextFileW(handle, data));
    } finally { this.kernel.FindClose(handle); }
    return names;
  }
  remove(path) { this.kernel.DeleteFileW(wide(path)); }
  pause(milliseconds) { this.kernel.Sleep(milliseconds); }
  allowActivation(pid) {
    if (Number.isInteger(pid) && pid > 0) Native.library('user32.dll').AllowSetForegroundWindow(pid);
  }
  pids() {
    const snapshot = this.kernel.ptr.CreateToolhelp32Snapshot(2, 0), result = [];
    if (Native.address(snapshot) === 0xffffffffffffffffn) return result;
    try {
      const entry = new ArrayBuffer(568), view = new DataView(entry);
      view.setUint32(0, 568, true);
      let found = this.kernel.Process32FirstW(snapshot, entry);
      while (found) { result.push(view.getUint32(8, true)); found = this.kernel.Process32NextW(snapshot, entry); }
    } finally { this.kernel.CloseHandle(snapshot); }
    return result.filter(pid => pid > 0);
  }
  launchMetadata(pid) {
    const handle = this.kernel.ptr.OpenProcess(0x410, false, pid); // query information + read process memory
    if (Native.isNull(handle)) return null;
    try {
      const security = Native.library('advapi32.dll');
      const user = process => {
        const token = new BigUint64Array(1);
        if (!security.OpenProcessToken(process, 8, token.buffer)) return null;
        try {
          const data = new ArrayBuffer(512), length = new Uint32Array(1);
          return security.GetTokenInformation(Native.pointer(token[0]), 1, data, data.byteLength, length.buffer) ? data : null;
        } finally { this.kernel.CloseHandle(Native.pointer(token[0])); }
      };
      // OpenProcessToken's cached thunk must receive pointers for both calls.
      const ownUser = user(Native.pointer(-1n)), targetUser = user(handle);
      if (!ownUser || !targetUser || !security.EqualSid(Native.pointer(new DataView(ownUser).getBigUint64(0, true)), Native.pointer(new DataView(targetUser).getBigUint64(0, true)))) return null;
      const wow = new Int32Array(1);
      if (!this.kernel.IsWow64Process(handle, wow.buffer) || wow[0]) return null;
      const path = new ArrayBuffer(65536), length = new Uint32Array([32768]);
      if (!this.kernel.QueryFullProcessImageNameW(handle, 0, path, length.buffer)) return null;
      const nt = Native.library('ntdll.dll'), basic = new ArrayBuffer(48);
      if (nt.NtQueryInformationProcess(handle, 0, basic, 48, null) < 0) return null;
      const read = (address, count) => {
        const bytes = new ArrayBuffer(count), received = new BigUint64Array(1);
        if (!this.kernel.ReadProcessMemory(handle, Native.pointer(address), bytes, BigInt(count), received.buffer) || received[0] !== BigInt(count))
          throw Error('Cannot read app launch metadata');
        return bytes;
      };
      // 64-bit PEB.ProcessParameters and RTL_USER_PROCESS_PARAMETERS.Environment.
      // These native layouts are internal: reject denied/invalid reads rather
      // than guessing at another process. No writes to remote memory occur.
      const peb = new DataView(basic).getBigUint64(8, true);
      const parameters = new DataView(read(peb + 0x20n, 8)).getBigUint64(0, true);
      const environment = new DataView(read(parameters + 0x80n, 8)).getBigUint64(0, true);
      if (!environment) return null;
      let text = '';
      for (let offset = 0; offset < 1048576;) {
        const address = environment + BigInt(offset), region = new ArrayBuffer(48);
        if (!this.kernel.u64.VirtualQueryEx(handle, Native.pointer(address), region, 48n)) return null;
        const view = new DataView(region), remaining = Number(view.getBigUint64(0, true) + view.getBigUint64(24, true) - address);
        const count = Math.min(4096, remaining, 1048576 - offset);
        if (count <= 0 || count % 2) return null;
        const words = new Uint16Array(read(address, count));
        text += String.fromCharCode(...words); offset += count;
        const end = text.indexOf('\0\0');
        if (end >= 0) { text = text.slice(0, end); break; }
        if (offset === 1048576) return null;
      }
      const command = new ArrayBuffer(131072), returned = new Uint32Array(1);
      if (nt.NtQueryInformationProcess(handle, 60, command, command.byteLength, returned.buffer) < 0) return null;
      const view = new DataView(command), size = view.getUint16(0, true), offset = Number(view.getBigUint64(8, true) - Native.address(command));
      if (offset < 16 || size % 2 || offset + size > returned[0] || returned[0] > command.byteLength) return null;
      const count = new Int32Array(1), argv = Native.library('shell32.dll').ptr.CommandLineToArgvW(wide(wideText(command.slice(offset, offset + size))), count.buffer);
      if (Native.isNull(argv)) return null;
      try {
        if (count[0] < 1 || count[0] > 4096) return null;
        const pointers = new BigUint64Array(count[0]), args = [];
        Native.library('msvcrt.dll').void.memcpy(pointers.buffer, argv, BigInt(pointers.byteLength));
        for (const pointer of pointers) {
          const address = Native.pointer(pointer), size = Number(Native.library('msvcrt.dll').u64.wcslen(address));
          if (size > 65536) return null;
          const bytes = new ArrayBuffer(size * 2);
          Native.library('msvcrt.dll').void.memcpy(bytes, address, BigInt(bytes.byteLength));
          args.push(wideText(bytes));
        }
        return launchMetadata(text.split('\0'), wideText(path.slice(0, length[0] * 2)), args);
      } finally { this.kernel.LocalFree(argv); }
    } finally { this.kernel.CloseHandle(handle); }
  }
  terminate(pid, startTime) {
    if (pid <= 1 || pid === this.pid) throw Error('Cannot stop this process');
    const handle = this.kernel.ptr.OpenProcess(0x101001, false, pid);
    if (Native.isNull(handle)) { if (this.startTime(pid) !== startTime) return; throw Error('Cannot open older app'); }
    try {
      const created = new BigUint64Array(1);
      if (!this.kernel.GetProcessTimes(handle, created.buffer, new ArrayBuffer(8), new ArrayBuffer(8), new ArrayBuffer(8))) throw Error('Cannot identify older app');
      if (String(created[0]) === startTime && this.kernel.WaitForSingleObject(handle, 0) !== 0 && !this.kernel.TerminateProcess(handle, 1)) throw Error('Cannot stop older app');
    } finally { this.kernel.CloseHandle(handle); }
  }
}
