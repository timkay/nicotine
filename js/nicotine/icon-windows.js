import { File } from './file.js';
import { setTaskbarIcon } from './taskbar-icon-windows.js';

export function setWindowIcon(window, app) {
  try {
    const user = Native.library('user32.dll'), bytes = File.icon();
    // PNG-compressed icon image; modern Windows decodes it through the icon API.
    const icon = user.ptr.CreateIconFromResourceEx(bytes, bytes.byteLength, 1, 0x00030000, 32, 32, 0);
    if (!Native.isNull(icon)) {
      user.i64.SendMessageW(window, 0x80, 0n, Native.i64(Native.address(icon)));
      user.i64.SendMessageW(window, 0x80, 1n, Native.i64(Native.address(icon)));
      // The window retains this icon for the lifetime of this one-window process.
    }
    setTaskbarIcon(window, app, bytes);
  } catch (error) { console.error('Cannot load app icon:', String(error.message || error)); }
}
