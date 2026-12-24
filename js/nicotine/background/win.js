import { windowsCommandLine } from '../windows-arguments.js';
import { wide, wideText } from '../text.js';

export class Adapter {
  constructor() { this.kernel = Native.library('kernel32.dll'); }

  hasControllingTerminal() { return !Native.isNull(this.kernel.ptr.GetConsoleWindow()); }

  environment(name) {
    const buffer = new ArrayBuffer(65536);
    const length = this.kernel.GetEnvironmentVariableW(wide(name), buffer, 32768);
    if (length >= 32768) throw Error('Oversized environment value');
    return length ? wideText(buffer) : null;
  }

  setEnvironment(name, value) {
    if (!this.kernel.SetEnvironmentVariableW(wide(name), value === null ? null : wide(value)))
      throw Error('Cannot set process continuation');
  }

  nullHandle() {
    const handle = this.kernel.ptr.CreateFileW(wide('NUL'), Native.u32(0xc0000000), 3, null, 3, 0, null);
    if (Native.address(handle) === 0xffffffffffffffffn) throw Error('Cannot open NUL');
    return handle;
  }

  silence() {
    const libc = Native.library('msvcrt.dll');
    for (let fd = 0; fd < 3; fd++) {
      const handle = this.nullHandle();
      const descriptor = libc._open_osfhandle(Native.address(handle), 0x8000); // _O_BINARY
      if (descriptor < 0) { this.kernel.CloseHandle(handle); throw Error('Cannot discard output'); }
      if (descriptor !== fd) {
        const result = libc._dup2(descriptor, fd);
        libc._close(descriptor);
        if (result) throw Error('Cannot discard output');
      }
      this.kernel.SetStdHandle(-10 - fd, Native.pointer(libc.i64._get_osfhandle(fd)));
    }
  }

  spawn(args, gui) {
    const kernel = this.kernel, handles = [];
    const info = new ArrayBuffer(104), view = new DataView(info), process = new BigUint64Array(3);
    view.setUint32(0, 104, true); // STARTUPINFOW, 64-bit Windows
    view.setUint32(60, 0x100, true); // STARTF_USESTDHANDLES
    try {
      for (let fd = 0; fd < 3; fd++) {
        let handle = gui ? null : kernel.ptr.GetStdHandle(-10 - fd);
        const useNull = gui || !kernel.GetFileType(handle);
        if (useNull) handle = this.nullHandle();
        const copy = new BigUint64Array(1);
        try {
          if (!kernel.DuplicateHandle(-1n, handle, -1n, copy.buffer, 0, true, 2))
            throw Error('Cannot inherit standard stream');
        } finally { if (useNull) kernel.CloseHandle(handle); }
        handles.push(Native.pointer(copy[0]));
        view.setBigUint64(80 + fd * 8, copy[0], true);
      }
      // Console children keep the console and redirections; GUI children detach.
      if (!kernel.CreateProcessW(wide(nicotine.executable), wide(windowsCommandLine(args)),
          null, null, true, gui ? 8 : 0x200, null, null, info, process.buffer))
        throw Error('Cannot background app (' + kernel.GetLastError() + ')');
      kernel.CloseHandle(Native.pointer(process[0]));
      kernel.CloseHandle(Native.pointer(process[1]));
      return new DataView(process.buffer).getUint32(16, true); // PROCESS_INFORMATION.dwProcessId
    } finally { for (const handle of handles) kernel.CloseHandle(handle); }
  }

  exit() { this.kernel.void.ExitProcess(0); }
}
