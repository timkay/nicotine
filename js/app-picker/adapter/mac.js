import { MacWebViewAdapter } from '../../nicotine/webview-macos.js';
export class Adapter extends MacWebViewAdapter {
  profileIdentifier = 'C127EB7C-A203-4CE7-9DCA-31F620BFA53C';
  launch([program, ...arguments_]) {
    const objc = Native.library('/usr/lib/libobjc.A.dylib');
    const cls = name => Native.objc(objc.ptr.objc_getClass(name));
    const text = value => cls('NSString').ptr['stringWithUTF8String:'](value);
    const args = Native.objc(cls('NSMutableArray').ptr.new());
    const task = Native.objc(cls('NSTask').ptr.new());
    try {
      for (const arg of arguments_) args.void['addObject:'](text(arg));
      task.void['setLaunchPath:'](text(program));
      task.void['setArguments:'](args.ptr.self());
      if (!task.u8['launchAndReturnError:'](null)) throw Error(`Cannot open ${program}`);
    } finally { task.void.release(); args.void.release(); }
  }
}
