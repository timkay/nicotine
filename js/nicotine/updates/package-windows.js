import { wide, wideText } from '../text.js';

export function packageOrigin(fullName) {
  const origin = new Uint32Array(1);
  try {
    const status = Native.library('kernelbase.dll').GetStagedPackageOrigin(wide(fullName), origin.buffer);
    return status === 0 ? origin[0] : 0;
  } catch (_) {
    // Some compatibility layers and older systems lack this API. Unknown is
    // safer than treating a Store package as a direct installation.
    return 0;
  }
}

// Windows is authoritative: directories, executable names and window titles
// cannot establish whether this process belongs to an installed package.
export function currentPackage() {
  if (nicotine.platform !== 'windows') return null;
  const kernel = Native.library('kernel32.dll');
  const length = new Uint32Array([32768]), buffer = new ArrayBuffer(65536);
  const result = kernel.GetCurrentPackageFullName(length.buffer, buffer);
  if (result === 15700) return null; // APPMODEL_ERROR_NO_PACKAGE
  if (result !== 0) throw Error('Cannot determine Windows package identity (' + result + ')');
  const fullName = wideText(buffer);
  const parts = fullName.split('_');
  if (parts.length !== 5) throw Error('Invalid native Windows package identity');
  const size = new Uint32Array([65536]), id = new ArrayBuffer(65536);
  const status = kernel.GetCurrentPackageId(size.buffer, id);
  if (status !== 0) throw Error('Cannot read Windows package publisher (' + status + ')');
  const pointer = new DataView(id).getBigUint64(24, true); // PACKAGE_ID.publisher, 64-bit ABI
  const crt = Native.library('msvcrt.dll');
  const count = Number(crt.u64.wcslen(Native.pointer(pointer)));
  if (count > 8192) throw Error('Invalid package publisher');
  const publisher = new ArrayBuffer(count * 2);
  crt.void.memcpy(publisher, Native.pointer(pointer), BigInt(count * 2));
  // PackageOrigin_Store is 3. Unknown/error is never treated as a direct install.
  return {name:parts[0], version:parts[1], architecture:parts[2], publisher:wideText(publisher),
    fullName, origin:packageOrigin(fullName)};
}
