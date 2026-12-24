import {visibleFrame} from './window-visibility.js';

export function recoverMacWindow(window) {
  const objc = Native.library('/usr/lib/libobjc.A.dylib');
  const type = [['f64', 'f64'], ['f64', 'f64']];
  const screens = Native.objc(Native.objc(objc.ptr.objc_getClass('NSScreen')).ptr.screens());
  const areas = [];
  for (let i = 0n; i < screens.u64.count(); i++) {
    const screen = Native.objc(screens.ptr['objectAtIndex:'](i));
    areas.push(Array.from(new Float64Array(screen.frame.returns(type)())));
  }
  const frame = Array.from(new Float64Array(window.frame.returns(type)()));
  const recovered = visibleFrame(frame, areas);
  if (recovered !== frame)
    window.void['setFrameOrigin:'](Native.struct(['f64', 'f64'], new Float64Array(recovered.slice(0, 2)).buffer));
}
