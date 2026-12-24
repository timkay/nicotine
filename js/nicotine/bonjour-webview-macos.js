import {MacWebViewAdapter} from './webview-macos.js';
import {memoryReader, utf8} from './text.js';

// All discovery uses the installed Apple Bonjour API. No subprocess or port scan.
export class BonjourWebViewAdapter extends MacWebViewAdapter {
  startDiscovery(app) {
    this.app = app;
    this.api = Native.library('/usr/lib/libSystem.B.dylib');
    this.read = memoryReader(this.api);
    this.refs = new Map();
    this.callbacks = [];
    this.types = new Set();
    this.resolutions = new Map();
    this.resolveReply = Native.callback.void(null, 0, 0, 0, null, null, 0, 0, null, null,
      (ref, _flags, _index, error, _full, host, port) => {
        const service = this.refs.get(this.api.DNSServiceRefSockFD(ref));
        if (!service || this.error('Resolve ' + service.name, error)) return;
        const {key, name, type, index} = service;
        app.services.set(key, {name, type, host:this.text(host), port:((port & 255) << 8) | (port >>> 8), interface:index});
        app.send();
      });
    for (const type of app.metadata.plist.NSBonjourServices) this.browse(type, type === '_services._dns-sd._udp');
    const cf = Native.library('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
    this.timerCallback = Native.callback.void(null, null, () => this.poll());
    this.timer = cf.ptr.CFRunLoopTimerCreate(null, cf.f64.CFAbsoluteTimeGetCurrent() + 0.1, 0.1, 0n, 0n, this.timerCallback, null);
    const mode = new BigUint64Array(1);
    this.api.ptr.memcpy(mode.buffer, this.api.ptr.dlsym(-2n, 'kCFRunLoopCommonModes'), 8n);
    cf.void.CFRunLoopAddTimer(cf.ptr.CFRunLoopGetMain(), this.timer, Native.pointer(mode[0]));
    return () => {
      cf.void.CFRunLoopTimerInvalidate(this.timer);
      cf.void.CFRelease(this.timer);
      for (const fd of this.refs.keys()) this.release(fd);
    };
  }
  text(pointer) {
    if (Native.isNull(pointer)) return '';
    return utf8(this.read(pointer, Math.min(4096, Number(this.api.u64.strlen(pointer)))));
  }
  error(operation, code) {
    if (code) this.app.report(operation + ': ' + code + (code === -65570 ? ' (local-network permission denied)' : ''));
    return Boolean(code);
  }
  callback(args, fn) {
    const callback = Native.callback.void(...args, fn);
    this.callbacks.push(callback);
    return callback;
  }
  release(fd) {
    const job = this.refs.get(fd);
    if (!job) return;
    this.refs.delete(fd);
    if (job.key) this.resolutions.delete(job.key);
    this.api.void.DNSServiceRefDeallocate(job.ref);
  }
  track(slot, service = {}) {
    const ref = Native.pointer(slot[0]);
    const fd = this.api.DNSServiceRefSockFD(ref);
    if (fd < 0) { this.api.void.DNSServiceRefDeallocate(ref); this.app.report('Bonjour returned an invalid descriptor'); return; }
    this.refs.set(fd, {ref, ...service});
    if (service.key) this.resolutions.set(service.key, fd);
  }
  browse(type, enumeration = false) {
    if (this.types.has(type) || this.types.size >= 128) return;
    this.types.add(type);
    const slot = new BigUint64Array(1);
    const callback = this.callback([null, 0, 0, 0, null, null, null, null], (_ref, flags, index, error, name, regtype, domain) => {
      if (this.error('Browse ' + type, error)) return;
      const serviceName = this.text(name);
      if (enumeration) {
        if (flags & 2) this.browse(serviceName + '.' + this.text(regtype).replace(/\.$/, ''));
        return;
      }
      const key = index + ':' + serviceName + ':' + type + ':' + this.text(domain);
      if (!(flags & 2)) {
        this.release(this.resolutions.get(key));
        this.app.services.delete(key);
        this.app.send();
        return;
      }
      if (this.resolutions.has(key) || this.resolutions.size >= 512) return;
      this.resolve(key, serviceName, this.text(regtype), this.text(domain), index);
    });
    if (!this.error('Browse ' + type, this.api.DNSServiceBrowse(slot.buffer, 0, 0, type, 'local.', callback, null))) this.track(slot);
  }
  resolve(key, name, type, domain, index) {
    const slot = new BigUint64Array(1);
    const error = this.api.DNSServiceResolve(slot.buffer, 0, index, name, type, domain, this.resolveReply, null);
    if (!this.error('Resolve ' + name, error)) this.track(slot, {key, name, type, index});
  }
  poll() {
    // poll(2) with zero timeout prevents a quiet Bonjour socket blocking the UI.
    for (const [fd, job] of [...this.refs]) {
      if (this.refs.get(fd) !== job) continue;
      const descriptor = new Int32Array([fd, 1]); // pollfd: int fd, short events=POLLIN, short revents=0.
      const ready = this.api.poll(descriptor.buffer, 1n, 0);
      if (ready > 0 && (descriptor[1] >>> 16)) {
        const error = this.api.DNSServiceProcessResult(job.ref);
        if (this.error('Process Bonjour reply', error)) this.release(fd);
      }
    }
  }
}
