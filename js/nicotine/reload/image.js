import { File } from '../file.js';

// Read-only structural checks, not a loader, signature check or execution probe.
// Selected OS adapters describe their headers and file-backed ranges here.
export function executableImage(path) {
  const bytes = File.open(path).bytes();
  const view = new DataView(bytes);
  function check(condition) {
    if (!condition) throw Error('Incomplete or incompatible executable: ' + path);
  }
  function range(offset, size) {
    check(Number.isSafeInteger(offset) && Number.isSafeInteger(size) &&
      offset >= 0 && size >= 0 && offset <= bytes.byteLength && size <= bytes.byteLength - offset);
  }
  range(0, 64);
  return {view, check, range,
    u16: offset => view.getUint16(offset, true),
    u32: offset => view.getUint32(offset, true),
    u64: offset => Number(view.getBigUint64(offset, true))};
}
