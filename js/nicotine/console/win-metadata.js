import { ConsoleMetadata } from './metadata.js';
import { wide, wideText } from '../text.js';

export class WindowsMetadata extends ConsoleMetadata {
  owners(path, info, numeric) {
    const security = Native.library('advapi32.dll'), kernel = this.io.kernel;
    const owner = new BigUint64Array(1), group = new BigUint64Array(1), descriptor = new BigUint64Array(1);
    if (security.GetNamedSecurityInfoW(wide(path), 1, 3, owner.buffer, group.buffer, null, null, descriptor.buffer))
      throw Error('Cannot read file ownership: ' + path);
    const account = address => {
      if (!address) return '?';
      const sid = Native.pointer(address);
      if (!numeric) {
        const name = new ArrayBuffer(65536), domain = new ArrayBuffer(65536);
        const nameSize = new Uint32Array([32768]), domainSize = new Uint32Array([32768]), use = new Uint32Array(1);
        if (security.LookupAccountSidW(null, sid, name, nameSize.buffer, domain, domainSize.buffer, use.buffer)) {
          const prefix = wideText(domain);
          return (prefix ? prefix + '\\' : '') + wideText(name);
        }
      }
      const output = new BigUint64Array(1);
      if (!security.ConvertSidToStringSidW(sid, output.buffer)) return '?';
      const pointer = Native.pointer(output[0]);
      try { return this.string(pointer, true); }
      finally { kernel.ptr.LocalFree(pointer); }
    };
    try { return [account(owner[0]), account(group[0])]; }
    finally { kernel.ptr.LocalFree(Native.pointer(descriptor[0])); }
  }

  readlink(path) {
    const io = this.io;
    if (!io.dotDirectoriesExist(path)) throw Error(path + ': No such file or directory');
    const handle = io.kernel.ptr.CreateFileW(wide(path), 0, 7, null, 3, 0x02200000, null);
    if (Native.address(handle) === 0xffffffffffffffffn) throw Error('Cannot open link: ' + path);
    const buffer = new ArrayBuffer(16384), actual = new Uint32Array(1);
    try {
      if (!io.kernel.DeviceIoControl(handle, 0x900a8, null, 0, buffer, buffer.byteLength, actual.buffer, null))
        throw Error('Cannot read reparse point: ' + path);
    } finally { io.kernel.CloseHandle(handle); }
    const data = new DataView(buffer), tag = data.getUint32(0, true);
    if (tag !== 0xa000000c && tag !== 0xa0000003) return null; // Other reparse types are not filesystem links.
    const start = tag === 0xa000000c ? 20 : 16;
    const printLength = data.getUint16(14, true);
    const offset = data.getUint16(printLength ? 12 : 8, true), length = printLength || data.getUint16(10, true);
    if (start + offset + length > actual[0] || length % 2) throw Error('Invalid reparse point');
    const name = wideText(buffer.slice(start + offset, start + offset + length));
    return name.startsWith('\\??\\UNC\\') ? '\\\\' + name.slice(8) : name.replace(/^\\\?\?\\/, '');
  }

  localTime(nanoseconds, includeZoneName = false) {
    // QuickJS's Windows getTimezoneOffset currently loses daylight saving
    // when it passes gmtime's tm_isdst=0 to mktime. Ask Windows directly.
    const ticks = nanoseconds / 100n + 116444736000000000n;
    if (ticks < 0n) return null;
    const filetime = new BigUint64Array([ticks]), utc = new ArrayBuffer(16), local = new Uint16Array(8);
    const kernel = this.io.kernel;
    if (!kernel.FileTimeToSystemTime(filetime.buffer, utc)) return null;
    const utcYear = new DataView(utc).getUint16(0, true);
    let zone = this.timezones.get(utcYear);
    if (!zone) {
      // DYNAMIC_TIME_ZONE_INFORMATION is 432 bytes; the per-year
      // TIME_ZONE_INFORMATION is 172. These APIs also work in Wine.
      const dynamic = new ArrayBuffer(432);
      zone = new ArrayBuffer(172);
      if (kernel.u32.GetDynamicTimeZoneInformation(dynamic) === 0xffffffff ||
          !kernel.GetTimeZoneInformationForYear(utcYear, dynamic, zone)) throw Error('Cannot read time-zone rules');
      if (new Uint8Array(dynamic)[428]) {
        new DataView(zone).setUint16(70, 0, true);
        new DataView(zone).setUint16(154, 0, true);
      }
      this.timezones.set(utcYear, zone);
    }
    if (!kernel.SystemTimeToTzSpecificLocalTime(zone, utc, local.buffer)) return null;
    const [year, month, , day, hour, minute, second, milliseconds] = local;
    const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second, milliseconds);
    const offset = Math.round((localAsUtc - Number(nanoseconds / 1000000n)) / 60000);
    const calendar = {year, month: month - 1, day, hour, minute, second, offset};
    if (includeZoneName) {
      // TIME_ZONE_INFORMATION contains two WCHAR[32] names. Match the
      // offset Windows chose to the daylight bias when transitions apply.
      const data = new DataView(zone);
      const bias = data.getInt32(0, true);
      const standardBias = data.getInt32(84, true), daylightBias = data.getInt32(168, true);
      const hasTransitions = data.getUint16(70, true) && data.getUint16(154, true);
      const daylight = hasTransitions && daylightBias !== standardBias && offset === -(bias + daylightBias);
      calendar.zoneName = wideText(daylight ? zone.slice(88, 152) : zone.slice(4, 68));
    }
    return calendar;
  }

  terminal() {
    const io = this.io;
    const handle = io.kernel.ptr.GetStdHandle(-11), mode = new Uint32Array(1), buffer = new ArrayBuffer(22);
    if (!io.kernel.GetConsoleMode(handle, mode.buffer)) return {active: false, width: 80};
    const data = new DataView(buffer);
    const width = io.kernel.GetConsoleScreenBufferInfo(handle, buffer) ? data.getInt16(14, true) - data.getInt16(10, true) + 1 : 80;
    return {active: true, width};
  }
}
