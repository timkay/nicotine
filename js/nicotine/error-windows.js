import { windowsCommandLine } from './windows-arguments.js';
import { wide } from './text.js';
import { restartArguments } from './process.js';
import { WindowsCaptionMenu } from './caption-menu-windows.js';

export function showError({title, message, command = ''}) {
  const user = Native.library('user32.dll'), kernel = Native.library('kernel32.dll');
  const instance = kernel.ptr.GetModuleHandleW(null), className = wide('NicotineErrorWindow');
  let window = null, editor = null;
  const buttons = [];
  const font = Native.library('gdi32.dll').ptr.GetStockObject(17);
  function close() { user.DestroyWindow(window); }
  function layout() {
    if (!editor) return;
    const bounds = new Int32Array(4); user.GetClientRect(window, bounds.buffer);
    user.MoveWindow(editor, 16, 12, Math.max(100, bounds[2] - 32), Math.max(50, bounds[3] - 66), 1);
    buttons.forEach((button, index) => user.MoveWindow(button, bounds[2] - 326 + index * 104, bounds[3] - 42, 96, 28, 1));
  }
  const callback = Native.callback.i64(null, Native.u32(0), Native.u64(0n), 0n, (handle, event, word, parameter) => {
    if (event === 2) { user.void.PostQuitMessage(0); return 0n; }
    if (event === 5) { layout(); return 0n; }
    if (event === 0x111) {
      try {
        const action = Number(word & 0xffffn);
        if (action === 1) { user.i64.SendMessageW(editor, 0xb1, 0n, -1n); user.i64.SendMessageW(editor, 0x301, 0n, 0n); }
        if (action === 2) {
          const [program, ...args] = restartArguments();
          const result = Native.library('shell32.dll').i64.ShellExecuteW(window, wide('open'), wide(program), wide(windowsCommandLine(args)), null, 1);
          if (result <= 32n) throw new Error(`Cannot restart app (${result})`);
          close();
        }
        if (action === 3) close();
      } catch (error) { user.SetWindowTextW(editor, wide(message + '\r\n\r\n' + error.message)); }
      return 0n;
    }
    return user.i64.DefWindowProcW(handle, Native.u32(event), word, parameter);
  });
  const descriptor = new ArrayBuffer(72), fields = new DataView(descriptor);
  fields.setBigUint64(8, Native.address(callback), true);
  fields.setBigUint64(24, Native.address(instance), true);
  fields.setBigUint64(32, Native.address(user.ptr.LoadIconW(null, 32512n)), true);
  fields.setBigUint64(40, Native.address(user.ptr.LoadCursorW(null, 32512n)), true);
  fields.setBigUint64(48, 6n, true);
  fields.setBigUint64(64, Native.address(className), true);
  if (!user.RegisterClassW(descriptor)) throw new Error('Cannot register error window');
  // Center in the active monitor's work area, excluding the taskbar.
  const monitor = user.ptr.MonitorFromWindow(user.ptr.GetForegroundWindow(), 1);
  const info = new Int32Array(10);
  info[0] = info.byteLength;
  let width = 640, height = 260, x = -2147483648, y = -2147483648;
  if (user.GetMonitorInfoW(monitor, info.buffer)) {
    width = Math.min(width, info[7] - info[5]);
    height = Math.min(height, info[8] - info[6]);
    x = Math.round((info[5] + info[7] - width) / 2);
    y = Math.round((info[6] + info[8] - height) / 2);
  }
  // WS_EX_TOPMOST keeps the error above the windows it blocks.
  window = user.ptr.CreateWindowExW(8, className, wide(title), 0x00cf0000, x, y, width, height, null, 0n, instance, null);
  if (Native.isNull(window)) throw new Error('Cannot create error window');
  const menu = user.ptr.CreatePopupMenu();
  const captionMenu = new WindowsCaptionMenu(window, menu, selected =>
    user.i64.SendMessageW(window, 0x111, BigInt((selected - 0x2000) / 16), 0n));
  [command ? 'Copy command' : 'Copy error', 'Restart'].forEach((label, index) => user.InsertMenuW(menu, index, 0x400, BigInt(0x2000 + (index + 1) * 16), wide(label)));
  editor = user.ptr.CreateWindowExW(0x200, wide('EDIT'), wide((command || message).replace(/\n/g, '\r\n')), 0x502008c4, 16, 12, 600, 150, window, 0n, instance, null);
  // Display the full explanation; all of it can be selected and copied.
  user.SetWindowTextW(editor, wide(message.replace(/\n/g, '\r\n')));
  user.i64.SendMessageW(editor, 0x30, Native.address(font), 1n);
  for (const [index, label] of ['Copy error', 'Restart', 'Close'].entries()) {
    const button = user.ptr.CreateWindowExW(0, wide('BUTTON'), wide(label), 0x50010000, 0, 0, 96, 28, window, BigInt(index + 1), instance, null);
    user.i64.SendMessageW(button, 0x30, Native.address(font), 1n); buttons.push(button);
  }
  layout(); user.ShowWindow(window, 5); user.SetForegroundWindow(window);
  const event = new ArrayBuffer(48);
  while (user.GetMessageW(event, null, 0, 0) > 0) { user.TranslateMessage(event); user.i64.DispatchMessageW(event); }
  captionMenu.close(); user.DestroyMenu(menu);
  user.UnregisterClassW(className, instance);
}
