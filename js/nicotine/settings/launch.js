import { windowsCommandLine } from '../windows-arguments.js';
import { wide } from '../text.js';
import { launch } from '../process-linux.js';
import { moduleFilename } from '../../module-path.js';
import { applicationCommand } from '../process.js';

// Reuse exactly this installed payload and runtime; never locate or download another app.
export function settingsArguments(section = 'overview', native = false, backend = null, owner = null) {
  const selected = ['overview', 'app', 'themes', 'updates', 'closing', 'debugging', 'report'].includes(section) ? section : 'overview';
  const arguments_ = applicationCommand();
  if (!nicotine.packaged) arguments_[1] = moduleFilename(import.meta).replace(/[^/\\]+$/, 'companion.js');
  arguments_.push('--nicotine-settings' + (native ? '-native' : '') + '=' + selected);
  if (owner) {
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(owner.id) || typeof owner.title !== 'string' ||
        !owner.title.trim() || owner.title.length > 120) throw Error('Invalid Settings owner.');
    arguments_.push('--nicotine-settings-app=' + owner.id,
      '--nicotine-settings-title=' + encodeURIComponent(owner.title.trim()));
    if (owner.windowParent) arguments_.push('--nicotine-settings-parent=' + encodeURIComponent(owner.windowParent));
    if (owner.session) arguments_.push('--nicotine-settings-session=' + owner.session);
  }
  if (native && nicotine.platform === 'linux' && backend === 'qt')
    arguments_.push('--nicotine-settings-backend=qt');
  return arguments_;
}

export function openSettings(section = 'overview', native = false, backend = null, owner = null) {
  if (['ios', 'android'].includes(nicotine.platform)) throw Error('Mobile Settings requires the current app window.');
  const arguments_ = [...settingsArguments(section, native, backend, owner), '--fg'];
  if (nicotine.platform === 'linux') {
    launch(arguments_);
  } else if (nicotine.platform === 'macos') {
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
  } else {
    const kernel = Native.library('kernel32.dll');
    const startup = new ArrayBuffer(104), process = new BigUint64Array(3);
    new DataView(startup).setUint32(0, startup.byteLength, true);
    // Hide only the runtime's console; the Settings window opens normally.
    if (!kernel.CreateProcessW(wide(arguments_[0]), wide(windowsCommandLine(arguments_)),
        null, null, false, 0x08000000, null, null, startup, process.buffer))
      throw Error('Cannot open Settings (' + kernel.GetLastError() + ').');
    kernel.CloseHandle(Native.pointer(process[0]));
    kernel.CloseHandle(Native.pointer(process[1]));
  }
}
