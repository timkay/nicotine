import { windowsCommandLine } from '../windows-arguments.js';
import {wide} from '../text.js';
import {toHex} from '../../hex.js';
import {randomBytes} from '../../secure-random/random.js';
import {bytePointer} from '../../byte-pointer.js';

// A named, overlapped stdin pipe prevents a stalled child from blocking Mesh.
// stdout/stderr use bounded PeekNamedPipe reads. A kill-on-close job owns the
// process tree, including commands started by Codex.
export class AgentProcess {
  constructor(program, receive, failed, args = ['app-server']) {
    if (!/\.exe$/i.test(program)) throw Error('Configure the native grok.exe or codex.exe path, not a .cmd shim');
    this.k = Native.library('kernel32.dll');
    this.receive = receive; this.failed = failed; this.queue = []; this.handles = [];
    const k = this.k, security = new ArrayBuffer(24), sv = new DataView(security);
    sv.setUint32(0, 24, true); sv.setUint32(16, 1, true);
    const own = handle => { if (Native.isNull(handle) || Native.address(handle) === 0xffffffffffffffffn) throw Error('Cannot create agent pipe'); this.handles.push(handle); return handle; };
    const children = [];
    let attributes = null, initialized = false;
    try {
      const name = '\\\\.\\pipe\\thingcontrol-agent-' + toHex(randomBytes(16));
      this.writer = own(k.ptr.CreateNamedPipeW(wide(name), 0x40080002, 0, 1, 65536, 65536, 0, null));
      const input = own(k.ptr.CreateFileW(wide(name), Native.u32(0x80000000), 0, security, 3, 0, null));
      children.push(input);
      for (let index = 0; index < 2; index++) {
        const read = new BigUint64Array(1), write = new BigUint64Array(1);
        if (!k.CreatePipe(read.buffer, write.buffer, security, 65536)) throw Error('Cannot create Codex output pipe');
        const reader = own(Native.pointer(read[0])), writer = own(Native.pointer(write[0]));
        if (!k.SetHandleInformation(reader, 1, 0)) throw Error('Cannot protect Codex output pipe');
        if (index) this.stderr = reader; else this.reader = reader;
        children.push(writer);
      }
      this.event = own(k.ptr.CreateEventW(null, true, false, null));
      this.overlapped = new ArrayBuffer(32);
      new DataView(this.overlapped).setBigUint64(24, Native.address(this.event), true);
      // CreateFile above has already connected the client end. Complete the
      // server-side connect before handing stdin to the child.
      if (!k.ConnectNamedPipe(this.writer, this.overlapped) && k.GetLastError() !== 535)
        throw Error('Cannot connect Codex input pipe');
      k.ResetEvent(this.event);
      this.job = own(k.ptr.CreateJobObjectW(null, null));
      const limits = new ArrayBuffer(144);
      new DataView(limits).setUint32(16, 0x2000, true); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
      if (!k.SetInformationJobObject(this.job, 9, limits, 144)) throw Error('Cannot own Codex process tree');
      // Windows 10+ assigns the job atomically during process creation. If the
      // owner dies before ResumeThread, the suspended worker is still owned.
      const size = new BigUint64Array(1);
      k.InitializeProcThreadAttributeList(null, 1, 0, size.buffer);
      if (!size[0] || size[0] > 1048576n) throw Error('Cannot size agent startup attributes');
      attributes = new ArrayBuffer(Number(size[0]));
      if (!k.InitializeProcThreadAttributeList(attributes, 1, 0, size.buffer))
        throw Error('Cannot initialize agent startup attributes');
      initialized = true;
      const jobs = new BigUint64Array([Native.address(this.job)]);
      if (!k.UpdateProcThreadAttribute(attributes, 0, 0x2000dn, jobs.buffer, 8n, null, null))
        throw Error('Cannot attach agent job');
      const startup = new ArrayBuffer(112), fields = new DataView(startup), info = new BigUint64Array(3);
      fields.setUint32(0, 112, true); fields.setUint32(60, 0x100, true);
      fields.setBigUint64(104, Native.address(attributes), true);
      children.forEach((handle, index) => fields.setBigUint64(80 + 8 * index, Native.address(handle), true));
      const command = windowsCommandLine([program, ...args]);
      if (!k.CreateProcessW(wide(program), wide(command), null, null, true,
        0x08080004, null, null, startup, info.buffer)) throw Error('Cannot start agent (' + k.GetLastError() + ')');
      this.process = own(Native.pointer(info[0]));
      const thread = own(Native.pointer(info[1]));
      if (k.ResumeThread(thread) === -1) throw Error('Cannot resume Codex');
      for (const handle of [...children, thread]) this.release(handle);
    } catch (error) { if (this.process) k.TerminateProcess(this.process, 1); this.close(); throw error; }
    finally { if (initialized) k.void.DeleteProcThreadAttributeList(attributes); }
  }
  release(handle) { this.k.CloseHandle(handle); this.handles = this.handles.filter(item => item !== handle); }
  send(bytes) {
    if (this.closed) throw Error('Codex App Server is closed');
    if (this.queue.reduce((size, bytes) => size + bytes.length, 0) + bytes.length > 1048576) throw Error('Codex input queue is full');
    this.queue.push(bytes);
  }
  drain(handle, stderr) {
    for (let index = 0; index < 16; index++) {
      const available = new Uint32Array(1), read = new Uint32Array(1);
      if (!this.k.PeekNamedPipe(handle, null, 0, null, available.buffer, null) || !available[0]) break;
      const bytes = new Uint8Array(Math.min(16384, available[0]));
      if (!this.k.ReadFile(handle, bytes.buffer, bytes.length, read.buffer, null)) break;
      this.receive(bytes.slice(0, read[0]), stderr);
      if (this.closed) break;
    }
  }
  tick() {
    if (this.closed) return;
    try {
      this.drain(this.reader, false); this.drain(this.stderr, true);
      if (this.closed) return;
      if (this.k.WaitForSingleObject(this.process, 0) === 0) {
        const code = new Uint32Array(1);
        this.k.GetExitCodeProcess(this.process, code.buffer);
        throw Error('Codex App Server exited (' + code[0] + ')');
      }
      const written = new Uint32Array(1);
      if (this.writing) {
        if (!this.k.GetOverlappedResult(this.writer, this.overlapped, written.buffer, false)) {
          if (this.k.GetLastError() === 996) return;
          throw Error('Codex input pipe failed');
        }
        this.consume(written[0]);
      }
      if (this.queue.length) {
        this.k.ResetEvent(this.event);
        this.writing = this.queue[0]; // Retain the buffer through async completion.
        if (this.k.WriteFile(this.writer, bytePointer(this.writing), this.writing.length, written.buffer, this.overlapped)) this.consume(written[0]);
        else if (this.k.GetLastError() !== 997) throw Error('Cannot write Codex input');
      }
    } catch (error) { this.close(); this.failed(error.message); }
  }
  consume(count) {
    if (count === this.writing.length) this.queue.shift();
    else this.queue[0] = this.writing.subarray(count);
    this.writing = null;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.writer) this.k.CancelIoEx(this.writer, null);
    if (this.job) this.k.TerminateJobObject(this.job, 1);
    for (const handle of [...this.handles].reverse()) this.release(handle);
  }
}
