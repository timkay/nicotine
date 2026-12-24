import { UpdateProcess as MobileUpdateProcess } from './process-mobile.js';

export class UpdateProcess extends MobileUpdateProcess {
  // The update store already checked signature, identity and module compatibility.
  // Queue the host handoff; UIKit and the old context must finish cleanup first.
  activate(path) {
    const objc = Native.library('/usr/lib/libobjc.A.dylib');
    const hostClass = objc.ptr.objc_getClass('NicotineIOSHost');
    if (Native.isNull(hostClass)) throw Error('Install a newer iOS app to activate this update.');
    const host = Native.objc(Native.objc(hostClass).ptr.sharedHost());
    const text = Native.objc(objc.ptr.objc_getClass('NSString')).ptr['stringWithUTF8String:'](path);
    if (!host.u8['openBundle:'](text)) {
      const error = host.ptr.lastError();
      throw Error(Native.isNull(error) ? 'Cannot activate the iOS update.' : Native.objc(error).str.UTF8String());
    }
  }
}
