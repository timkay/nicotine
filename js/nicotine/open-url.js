import {launch} from './process-linux.js';
import {wide} from './text.js';

// Open a web link in the operating system's browser without a shell command.
export function openURL(url, app) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || /[\x00-\x1f]/.test(url))
    throw Error('Expected an HTTP or HTTPS link');
  if (nicotine.platform === 'android' || nicotine.platform === 'ios') {
    if (typeof app?.openURL === 'function') return app.openURL(url);
    if (typeof app?.adapter?.openURL === 'function') return app.adapter.openURL(url);
  }
  if (nicotine.platform === 'linux') return launch(['xdg-open', url]);
  if (nicotine.platform === 'windows') {
    const result = Native.library('shell32.dll').i64.ShellExecuteW(null, wide('open'), wide(url), null, null, 1);
    if (result <= 32n) throw Error('Cannot open the web browser');
    return;
  }
  if (nicotine.platform === 'macos' || nicotine.platform === 'ios') {
    const objc = Native.library('/usr/lib/libobjc.A.dylib');
    const cls = name => Native.objc(objc.ptr.objc_getClass(name));
    const text = cls('NSString').ptr['stringWithUTF8String:'](url);
    const address = cls('NSURL').ptr['URLWithString:'](text);
    if (Native.isNull(address)) throw Error('Cannot form the web link');
    if (nicotine.platform === 'ios') {
      Native.objc(cls('UIApplication').ptr.sharedApplication()).void['openURL:options:completionHandler:'](
        address, cls('NSDictionary').ptr.dictionary(), null);
    } else if (!Native.objc(cls('NSWorkspace').ptr.sharedWorkspace()).u8['openURL:'](address))
      throw Error('Cannot open the web browser');
    return;
  }
  throw Error('Opening web links is unavailable on ' + nicotine.platform);
}
