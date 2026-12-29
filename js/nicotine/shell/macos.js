import { webAddress } from './apple.js';

export function openBrowser(url) {
  const {cls, address} = webAddress(url);
  if (!Native.objc(cls('NSWorkspace').ptr.sharedWorkspace()).u8['openURL:'](address))
    throw Error('Cannot open the web browser');
}

export function launchSettings(arguments_) {
  const objc = Native.library('/usr/lib/libobjc.A.dylib');
  const cls = name => Native.objc(objc.ptr.objc_getClass(name));
  const text = value => cls('NSString').ptr['stringWithUTF8String:'](value);
  const args = Native.objc(cls('NSMutableArray').ptr.new());
  const task = Native.objc(cls('NSTask').ptr.new());
  try {
    for (const argument of arguments_.slice(1)) args.void['addObject:'](text(argument));
    task.void['setLaunchPath:'](text(arguments_[0])); task.void['setArguments:'](args.ptr.self());
    if (!task.u8['launchAndReturnError:'](null)) throw Error('Cannot open Settings.');
  } finally { task.void.release(); args.void.release(); }
}
