import {Storage} from '../storage.js';
import {utf8} from '../text.js';

// Read only the fields displayed in the report. In particular, uname's second
// field is the computer name and is intentionally skipped.
export function reportSystem() {
  const os = nicotine.platform, store = new Storage(), c = store.libc;
  const result = {'Operating system':os};
  let ram = 0;
  if (os === 'windows') {
    const version = new ArrayBuffer(284), v = new DataView(version);
    v.setUint32(0, 284, true);
    if (!Native.library('ntdll.dll').RtlGetVersion(version))
      result['Operating system'] = 'Windows ' + [4,8,12].map(i => v.getUint32(i,true)).join('.');
    result.CPU = store.environment('PROCESSOR_IDENTIFIER');
    const status = new ArrayBuffer(64), memory = new DataView(status);
    memory.setUint32(0, 64, true);
    if (store.kernel.GlobalMemoryStatusEx(status)) ram = Number(memory.getBigUint64(8,true));
  } else {
    const apple = os === 'macos' || os === 'ios', stride = apple ? 256 : 65;
    const data = new Uint8Array(1536);
    if (!c.uname(data.buffer)) {
      const field = i => utf8(data.slice(i*stride, data.indexOf(0,i*stride)).buffer);
      result.Kernel = field(0) + ' ' + field(2);
      result.Architecture = field(4);
    }
    if (apple) {
      const property = name => {
        const buf = new Uint8Array(256), len = new BigUint64Array([256n]);
        return c.sysctlbyname(name, buf.buffer, len.buffer, null, 0n) ? null : buf.slice(0, Number(len[0]));
      };
      const version = property('kern.osproductversion');
      if (version) result['Operating system'] = os + ' ' + utf8(version.slice(0,-1).buffer);
      const memory = property('hw.memsize');
      if (memory?.length === 8) ram = Number(new DataView(memory.buffer).getBigUint64(0,true));
      const cpu = property('machdep.cpu.brand_string');
      if (cpu) result.CPU = utf8(cpu.slice(0,-1).buffer);
    } else {
      const read = path => {
        const file = c.ptr.fopen(path,'r');
        if (Native.isNull(file)) return '';
        const bytes = new Uint8Array(16384);
        try { return utf8(bytes.slice(0,Number(c.u64.fread(bytes.buffer,1n,BigInt(bytes.length),file))).buffer); }
        finally { c.fclose(file); }
      };
      if (os === 'linux') result['Operating system'] = read('/etc/os-release').match(/^PRETTY_NAME="?([^"\n]+)/m)?.[1] || os;
      if (os === 'android') {
        const value = new Uint8Array(128);
        const size = c.__system_property_get('ro.build.version.release',value.buffer);
        if (size > 0) result['Operating system'] = 'Android ' + utf8(value.slice(0,size).buffer);
      }
      result.CPU = read('/proc/cpuinfo').match(/^(?:model name|Hardware)\s*:\s*(.+)$/m)?.[1];
      ram = Number(read('/proc/meminfo').match(/^MemTotal:\s+(\d+)/m)?.[1]) * 1024;
      for (let card = 0; card < 8; card++) {
        const device = '/sys/class/drm/card' + card + '/device/';
        const vendor = read(device + 'vendor').trim(), chip = read(device + 'device').trim();
        if (/^0x[0-9a-f]{4}$/i.test(vendor) && /^0x[0-9a-f]{4}$/i.test(chip))
          result['Graphics card ' + card] = 'PCI ' + vendor.slice(2) + ':' + chip.slice(2);
      }
      const driver = read('/sys/module/nvidia/version').trim();
      if (driver) result['NVIDIA kernel driver'] = driver;
    }
  }
  if (ram) result.RAM = (ram / 1073741824).toFixed(1) + ' GiB';
  return result;
}
