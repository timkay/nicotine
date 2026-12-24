import { File } from './file.js';

export function setApplicationIcon() {
  try {
    const objc = Native.library('/usr/lib/libobjc.A.dylib');
    const cls = name => Native.objc(objc.ptr.objc_getClass(name));
    const bytes = File.icon();
    const data = cls('NSData').ptr['dataWithBytes:length:'](bytes, BigInt(bytes.byteLength));
    const image = Native.objc(Native.objc(cls('NSImage').ptr.alloc()).ptr['initWithData:'](data));
    Native.objc(cls('NSApplication').ptr.sharedApplication()).void['setApplicationIconImage:'](image.ptr.self());
    image.void.release();
  } catch (error) { console.error('Cannot load app icon:', String(error.message || error)); }
}
