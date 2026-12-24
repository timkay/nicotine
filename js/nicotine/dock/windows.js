import {DockGuest} from './guest.js';
import {wide} from '../text.js';
import {DockRegistry} from './registry.js';

// A private message handled by the guest's own UI thread. The host must eject
// children before destroying their containers (including during source reload).
export const WINDOWS_DOCK_EJECT = 0x8351;

export function installWindowsDock(app, window, {save, fit, chrome, show} = {}) {
  if (!app.dockable || app.sessionMode) return null;
  const user = Native.library('user32.dll');
  let saved = null;
  const guest = new DockGuest(app, {
    show() { if (show) show(); else user.ShowWindow(window, 5); },
    attach(socket) {
      if (!/^[1-9][0-9]*$/.test(socket || '')) throw Error('Invalid Dock HWND');
      const parent = Native.pointer(BigInt(socket));
      if (!user.IsWindow(parent)) throw Error('Dock HWND has closed');
      const ownerPid = new Uint32Array(1);
      user.GetWindowThreadProcessId(parent, ownerPid.buffer);
      if (ownerPid[0] !== guest.host.pid) throw Error('Dock HWND belongs to another process');
      save?.();
      const rect = new Int32Array(4);
      if (!user.GetWindowRect(window, rect.buffer)) throw Error('Cannot read standalone bounds');
      saved = {rect, style:user.i64.GetWindowLongPtrW(window, -16),
        owner:user.i64.GetWindowLongPtrW(window, -8)};
      user.ShowWindow(window, 0);
      // Remove popup/frame bits, retain clipping and other app-specific styles.
      user.i64.SetWindowLongPtrW(window, -16, (saved.style & ~0x80cf0000n) | 0x40000000n);
      Native.library('kernel32.dll').SetLastError(0);
      const previous = user.ptr.SetParent(window, parent);
      if (Native.isNull(previous) && Native.library('kernel32.dll').GetLastError()) {
        this.detach(guest.hidden);
        throw Error('Cannot parent guest to Dock');
      }
      const bounds = new Int32Array(4);
      user.GetClientRect(parent, bounds.buffer);
      user.SetWindowPos(window, 0n, 0, 0, bounds[2], bounds[3], 0x34);
      chrome?.(true);
      fit?.();
      user.ShowWindow(window, 8);
    },
    detach(hidden) {
      if (!saved) return;
      // Windows may destroy a cross-process child without dispatching its
      // procedure when the parent process terminates. The WebView adapter
      // recreates that window; do not call its dead controller here.
      if (!user.IsWindow(window)) { saved = null; return; }
      user.ShowWindow(window, 0);
      user.ptr.SetParent(window, null);
      user.i64.SetWindowLongPtrW(window, -16, saved.style);
      user.i64.SetWindowLongPtrW(window, -8, saved.owner);
      const [x, y, right, bottom] = saved.rect;
      user.SetWindowPos(window, 0n, x, y, right - x, bottom - y, 0x34);
      saved = null;
      chrome?.(false);
      fit?.();
      if (!hidden) user.ShowWindow(window, 8);
    }
  });
  guest.open();
  return guest;
}

export function installWindowsDockHost(app, window) {
  if (!app.dockHost) return null;
  const user = Native.library('user32.dll');
  const instance = Native.library('kernel32.dll').ptr.GetModuleHandleW(null);
  const sockets = new Map();
  const registry = new DockRegistry();
  const kernel = Native.library('kernel32.dll');
  const changes = kernel.ptr.FindFirstChangeNotificationW(wide(registry.root), 0, 1);
  if (Native.address(changes) === 0xffffffffffffffffn) throw Error('Cannot watch Dock registrations');
  const eject = (socket, close = false, temporary = false) => {
    // GetWindow(GW_CHILD) includes only immediate guest HWNDs. SendMessageTimeout
    // avoids wedging Dock on a hung guest; retain that container on timeout.
    const child = user.ptr.GetWindow(socket, 5);
    if (Native.isNull(child)) return true;
    return !!user.i64.SendMessageTimeoutW(child, WINDOWS_DOCK_EJECT, close ? 1n : temporary ? 2n : 0n, 0n,
      2, 1000, new BigUint64Array(1).buffer);
  };
  app.dockNative = {
    poll() {
      if (!app.ready || app.stopping || kernel.WaitForSingleObject(changes, 0) !== 0) return;
      if (!kernel.FindNextChangeNotification(changes)) throw Error('Cannot continue watching Dock registrations');
      app.scan();
    },
    create(id) {
      if (!sockets.has(id)) {
        const socket = user.ptr.CreateWindowExW(0, wide('STATIC'), wide(''), 0x46000000,
          0, 0, 1, 1, window, 0n, instance, null);
        if (Native.isNull(socket)) throw Error('Cannot create Dock container');
        sockets.set(id, socket);
      }
      return String(Native.address(sockets.get(id)));
    },
    layout(selected, rect) {
      if (!rect || !['x','y','width','height'].every(key => Number.isInteger(rect[key]) && rect[key] >= 0 && rect[key] < 16384))
        throw Error('Invalid Dock layout');
      const scale = user.GetDpiForWindow(window) / 96;
      const [x, y, width, height] = ['x','y','width','height'].map(key => Math.round(rect[key] * scale));
      for (const [id, socket] of sockets) {
        if (id !== selected) { user.ShowWindow(socket, 0); continue; }
        // HWND_TOP places the selected container above the host WebView2.
        user.SetWindowPos(socket, 0n, x, y, width, height, 0x50);
        const child = user.ptr.GetWindow(socket, 5);
        if (!Native.isNull(child)) user.SetWindowPos(child, 0n, 0, 0, width, height, 0x14);
      }
    },
    remove(id) {
      const socket = sockets.get(id);
      if (socket && eject(socket)) { user.DestroyWindow(socket); sockets.delete(id); }
    },
    close() {
      for (const socket of sockets.values()) if (!eject(socket, app.closeDockGuests, app.closeDockGuests === false)) return false;
      for (const socket of sockets.values()) user.DestroyWindow(socket);
      sockets.clear();
      kernel.FindCloseChangeNotification(changes);
      return true;
    }
  };
  return app.dockNative;
}
