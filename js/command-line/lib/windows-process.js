import {wide, utf8} from '../../nicotine/text.js';
import {quoteArgument} from '../../nicotine/windows-arguments.js';

export function environmentBlock(entries) {
  const normalized = new Map();
  for (const [name, value] of entries) normalized.set(name.toUpperCase(), value);
  const values = [...normalized].map(([name, value]) => {
    if (!name || /[=\0]/.test(name) || value.includes('\0'))
      throw Error('Invalid child environment');
    return name + '=' + value;
  });
  values.sort((left, right) => left.toUpperCase().localeCompare(right.toUpperCase()));
  return wide(values.join('\0') + '\0');
}

// Native handles are owned explicitly. Fresh valid standard-handle duplicates
// and explicitly staged context handles enter the child. Parent pipe ends and
// saved descriptors are never inherited; intentionally closed streams stay null.
export class Processes {
  constructor(io) {
    this.io = io;
    this.kernel = io.kernel;
  }

  pipe() {
    const read = new BigInt64Array(1), write = new BigInt64Array(1);
    if (!this.kernel.CreatePipe(read.buffer, write.buffer, null, 0))
      throw Error('Cannot create shell pipe');
    return {read: read[0], write: write[0]};
  }

  close(handle) {
    if (!this.kernel.CloseHandle(Native.pointer(handle))) throw Error('Cannot close shell process handle');
  }

  inherited(handle) {
    const duplicate = new BigInt64Array(1);
    if (!this.kernel.DuplicateHandle(-1n, handle, -1n, duplicate.buffer, 0, 1, 2))
      throw Error('Cannot duplicate child standard handle');
    return duplicate[0];
  }

  start(program, args, environment, standard = [0, 1, 2].map(fd =>
    this.kernel.i64.GetStdHandle(-10 - fd)), extraHandles = [], options = {}) {
    if (!program || program.includes('\0')) throw Error('Invalid Windows program path');
    // cmd.exe can treat a forward slash in argv[0] as a switch.
    program = program.replaceAll('/', '\\');
    const command = [program, ...args].map(quoteArgument).join(' ');
    if (command.length > 32766) throw Error('Windows command line exceeds 32766 characters');
    const block = environment === null ? null : environmentBlock(environment);
    if (block && block.byteLength > 2 * 1048576) throw Error('Child environment exceeds 1 Mi characters');
    const duplicates = [];
    let attributes = null, initialized = false, job = 0n, process = 0n, thread = 0n;
    try {
      for (const handle of standard)
        duplicates.push(handle === 0n || handle === -1n ? 0n : this.inherited(handle));
      // CRT's documented startup descriptor table preserves explicit shell fd >2.
      // Saved/private source descriptors are never in the application-owned set.
      const descriptors = new Map(duplicates.map((handle, fd) => [fd, handle]));
      for (const fd of this.io.descriptors?.active || []) {
        const handle = this.inherited(this.io.descriptors.handle(fd));
        duplicates.push(handle); descriptors.set(fd, handle);
      }
      // Explicit extra CRT descriptors (for example Node's IPC fd) are duplicated
      // here so the descriptor table and the inheritance allowlist agree.
      for (const [fd, source] of options.descriptors || []) {
        if (!Number.isInteger(fd) || fd < 3 || fd > 2048 || descriptors.has(fd))
          throw Error('Invalid or conflicting child descriptor');
        const handle = this.inherited(source);
        duplicates.push(handle);
        descriptors.set(fd, handle);
      }
      const descriptorCount = Math.max(...descriptors.keys()) + 1;
      const reserved = new ArrayBuffer(4 + descriptorCount * 9), reservedView = new DataView(reserved);
      reservedView.setInt32(0, descriptorCount, true);
      for (let fd = 0; fd < descriptorCount; fd++) {
        const handle = descriptors.get(fd) || 0n;
        const type = handle ? this.kernel.GetFileType(handle) : 0;
        reservedView.setUint8(4 + fd, handle ? 1 | (type === 3 ? 8 : type === 2 ? 64 : 0) : 0);
        reservedView.setBigInt64(4 + descriptorCount + fd * 8, handle || -1n, true);
      }
      const size = new BigUint64Array(1);
      this.kernel.InitializeProcThreadAttributeList(null, 1, 0, size.buffer);
      if (!size[0] || size[0] > 65536n) throw Error('Invalid process attribute size');
      attributes = new ArrayBuffer(Number(size[0]));
      if (!this.kernel.InitializeProcThreadAttributeList(attributes, 1, 0, size.buffer))
        throw Error('Cannot initialize process handle list');
      initialized = true;
      const handles = new BigInt64Array([...duplicates.filter(handle => handle !== 0n), ...extraHandles]);
      if (handles.length && !this.kernel.UpdateProcThreadAttribute(attributes, 0, 0x20002n,
        handles.buffer, BigInt(handles.byteLength), null, null)) throw Error('Cannot restrict child handle inheritance');
      const startup = new ArrayBuffer(112), startupView = new DataView(startup);
      startupView.setUint32(0, handles.length ? 112 : 104, true);
      startupView.setUint16(66, reserved.byteLength, true);
      startupView.setBigUint64(72, Native.address(reserved), true);
      startupView.setUint32(60, 0x100, true); // STARTF_USESTDHANDLES
      for (let index = 0; index < 3; index++)
        startupView.setBigInt64(80 + index * 8, duplicates[index], true);
      startupView.setBigUint64(104, handles.length ? Native.address(attributes) : 0n, true);
      // Assign before the initial thread can execute or create descendants.
      job = this.kernel.i64.CreateJobObjectW(null, null);
      if (!job) throw Error('Cannot create shell process job');
      this.jobLifetime(job, true);
      const information = new ArrayBuffer(24);
      const consoleFlags = options.windowsHide ? 0x08000000 : 0; // CREATE_NO_WINDOW
      if (!this.kernel.CreateProcessW(wide(program), wide(command), null, null, handles.length ? 1 : 0,
        consoleFlags | (handles.length ? 0x80000 : 0) | 0x400 | 0x200 | 4, block, options.cwd ? wide(options.cwd) : null, startup, information)) {
        const windowsCode = this.kernel.GetLastError();
        const error = Error('Cannot create native child (Windows ' + windowsCode + ')');
        error.windowsCode = windowsCode;
        error.shellExit = 126;
        error.shellDiagnostic = true;
        throw error;
      }
      const result = new DataView(information);
      process = result.getBigInt64(0, true);
      thread = result.getBigInt64(8, true);
      if (!this.kernel.AssignProcessToJobObject(job, process))
        throw Error('Cannot assign shell process job');
      if (this.kernel.u32.ResumeThread(thread) === 0xffffffff)
        throw Error('Cannot resume shell process');
      this.close(thread); thread = 0n;
      const child = {handle: process, job, pid: result.getUint32(16, true)};
      process = 0n; job = 0n;
      return child;
    } catch (error) {
      if (job) this.kernel.TerminateJobObject(job, 126);
      if (process) {
        this.kernel.TerminateProcess(process, 126);
        this.kernel.WaitForSingleObject(process, 5000);
      }
      throw error;
    } finally {
      if (thread) this.close(thread);
      if (process) this.close(process);
      if (job) this.close(job);
      if (initialized) this.kernel.void.DeleteProcThreadAttributeList(attributes);
      for (const handle of duplicates) if (handle !== 0n) this.close(handle);
    }
  }

  jobLifetime(job, killOnClose) {
    const limits = new ArrayBuffer(144);
    new DataView(limits).setUint32(16, killOnClose ? 0x2000 : 0, true);
    if (!this.kernel.SetInformationJobObject(job, 9, limits, limits.byteLength))
      throw Error('Cannot set shell process job lifetime');
  }

  release(child) {
    if (child.job) {
      this.jobLifetime(child.job, false);
      this.close(child.job); child.job = 0n;
    }
  }

  poll(child, block = false) {
    if (child.code !== undefined) return child.code;
    const result = this.kernel.u32.WaitForSingleObject(child.handle, block ? -1 : 0);
    if (result === 258) return null;
    if (result !== 0) throw Error('Cannot wait for native child');
    const code = new Uint32Array(1);
    if (!this.kernel.GetExitCodeProcess(child.handle, code.buffer))
      throw Error('Cannot read native child exit status');
    child.code = code[0];
    const accounting = new ArrayBuffer(48);
    if (this.kernel.QueryInformationJobObject(child.job, 1, accounting, accounting.byteLength, null)) {
      const view = new DataView(accounting);
      this.io.shellChildTimes ||= [0n, 0n];
      this.io.shellChildTimes[0] += view.getBigUint64(0, true);
      this.io.shellChildTimes[1] += view.getBigUint64(8, true);
    }
    this.close(child.handle);
    child.handle = 0n;
    // Deliberate background jobs survive successful completion of their wrapper.
    if (!child.foreground) this.release(child);
    return child.code;
  }

  terminate(child, code = 143) {
    if (child.code !== undefined && !child.job) return;
    if (!this.kernel.TerminateJobObject(child.job, code))
      throw Error('Cannot terminate native child process tree');
    this.poll(child, true);
  }

  readAll(handle, maximum = 16777216, pollInput = null) {
    const chunks = [];
    let length = 0;
    for (;;) {
      if (pollInput) {
        pollInput();
        const available = new Uint32Array(1);
        if (!this.kernel.PeekNamedPipe(Native.pointer(handle), null, 0, null, available.buffer, null)) {
          if (this.kernel.GetLastError() === 109) break;
          throw Error('Cannot inspect child output');
        }
        if (!available[0]) { this.kernel.void.Sleep(10); continue; }
      }
      const bytes = new ArrayBuffer(65536), count = new Uint32Array(1);
      if (!this.kernel.ReadFile(Native.pointer(handle), bytes, bytes.byteLength, count.buffer, null)) {
        if (this.kernel.GetLastError() === 109) break;
        throw Error('Cannot read child output');
      }
      if (!count[0]) break;
      length += count[0];
      if (length > maximum) throw Error('Child output exceeds capture limit');
      chunks.push(new Uint8Array(bytes, 0, count[0]));
    }
    const output = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.length;
    }
    return utf8(output.buffer);
  }
}
