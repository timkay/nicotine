// A missing or sandbox receipt cannot establish which test channel is
// available to the user, so only a present production receipt selects Store.
export function mobileChannel() {
  try {
    const objc = Native.library('/usr/lib/libobjc.A.dylib');
    const bundle = Native.objc(Native.objc(objc.ptr.objc_getClass('NSBundle')).ptr.mainBundle());
    const url = bundle.ptr.appStoreReceiptURL();
    if (Native.isNull(url)) return null;
    const path = Native.objc(url).ptr.path();
    const manager = Native.objc(Native.objc(objc.ptr.objc_getClass('NSFileManager')).ptr.defaultManager());
    if (Native.isNull(path) || !manager.u8['fileExistsAtPath:'](path)) return null;
    const name = Native.objc(Native.objc(url).ptr.lastPathComponent()).str.UTF8String();
    return name === 'receipt' ? {channel:'apple-app-store'} : null;
  } catch (_) { return null; }
}
