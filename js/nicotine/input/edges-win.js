import { wide } from '../text.js';
let nextClass = 0;

export class WindowsEdges {
  constructor(options) {
    this.options = options; this.windows = [];
    this.user = Native.library('user32.dll');
    this.kernel = Native.library('kernel32.dll');
    this.gdi = Native.library('gdi32.dll');
    this.instance = this.kernel.ptr.GetModuleHandleW(null);
    this.name = wide(options.className + ++nextClass);
    this.byWindow = new Map();
    this.procedure = Native.callback.i64(null, 0, 0n, 0n, (window, message, word, parameter) => {
      if (message === 0x83) return 0n; // WM_NCCALCSIZE: the strip is entirely client area.
      if (message === 0x85) return 0n; // WM_NCPAINT: no title bar or border.
      if (message === 0x84) return 1n; // HTCLIENT: strips cannot be dragged or resized.
      if (message === 0x21) return 3n; // MA_NOACTIVATE: touching a strip does not steal focus.
      const strip = this.byWindow.get(String(Native.address(window)));
      if (message === 0x14 && strip) { // WM_ERASEBKGND supplies the device context.
        const rect = new Int32Array(4);
        this.user.GetClientRect(window, rect.buffer);
        this.user.FillRect(word, rect.buffer, this.sleeping.includes(strip.edge) ? this.orange : this.brush);
        return 1n;
      }
      if (message === 0x113 && strip && word === 1n) { // WM_TIMER
        options.dwell.tick();
        if (!options.dwell.activate) this.user.KillTimer(window, 1n);
      }
      if (message === 0x2a3 && strip) { // WM_MOUSELEAVE has no coordinates in lParam.
        strip.blocked = false;
        const point = this.user.GetMessagePos();
        const x = (point << 16) >> 16, y = point >> 16;
        options.dwell.leave(x - this.monitor.x, y - this.monitor.y, this.monitor.width, this.monitor.height);
      }
      if (message === 0x200 && strip && options.enabled()) {
        const tracking = new DataView(new ArrayBuffer(24));
        tracking.setUint32(0, 24, true); tracking.setUint32(4, 2, true);
        tracking.setBigUint64(8, Native.address(window), true);
        this.user.TrackMouseEvent(tracking.buffer);
        if (!strip.blocked && !(word & 0x73n)) {
          if (options.dwell.enter(strip.edge, () => {
            if (options.enabled()) {
              strip.blocked = true;
              options.activate(strip.edge);
            }
          })) this.user.u64.SetTimer(window, 1n, options.delay, null);
        }
      } else if (strip && [0x201, 0x204, 0x207, 0x20b].includes(message)) { // button down
        options.dwell.cancel();
      }
      return this.user.i64.DefWindowProcW(window, message, word, parameter);
    });
    this.brush = this.gdi.ptr.CreateSolidBrush(0x303bff);
    this.orange = this.gdi.ptr.CreateSolidBrush(0x0095ff);
    const definition = new DataView(new ArrayBuffer(72));
    definition.setBigUint64(8, Native.address(this.procedure), true);
    definition.setBigUint64(24, Native.address(this.instance), true);
    definition.setBigUint64(48, Native.address(this.brush), true);
    definition.setBigUint64(64, Native.address(this.name), true);
    options.check(this.user.RegisterClassW(definition.buffer), 'Cannot create edge-strip window class');
  }
  setEdges(edges, sleeping = []) {
    const info = new Int32Array(10); info[0] = 40;
    if (edges.length) this.options.check(this.user.GetMonitorInfoW(this.user.ptr.MonitorFromWindow(this.options.window(), 2), info.buffer), 'Cannot find edge-strip monitor');
    const [x, y, right, bottom] = info.slice(1, 5);
    const layout = JSON.stringify([edges, x, y, right, bottom]);
    const previous = this.sleeping || [];
    this.sleeping = sleeping;
    if (layout === this.layout) {
      for (const [index, edge] of edges.entries()) {
        if (previous.includes(edge) !== sleeping.includes(edge)) this.user.InvalidateRect(this.windows[index], null, 1);
      }
      return;
    }
    this.layout = layout;
    this.options.dwell.cancel();
    this.byWindow.clear();
    for (const window of this.windows) this.user.DestroyWindow(window);
    this.windows = [];
    if (!edges.length) return;
    this.monitor = {x, y, width: right - x, height: bottom - y};
    const pointer = new Int32Array(2); this.user.GetCursorPos(pointer.buffer);
    for (const edge of edges) {
      const vertical = edge === 'left' || edge === 'right';
      // WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_TOOLWINDOW; WS_POPUP.
      const window = this.user.ptr.CreateWindowExW(0x08000088, this.name, wide(this.options.title(edge)), Native.u32(0x80000000),
        edge === 'right' ? right - 6 : x, edge === 'bottom' ? bottom - 6 : y,
        vertical ? 6 : right - x, vertical ? bottom - y : 6, null, 0n, this.instance, null);
      this.options.check(!Native.isNull(window), 'Cannot create edge-strip window');
      this.windows.push(window); this.byWindow.set(String(Native.address(window)), {edge, blocked:
        pointer[0] >= (edge === 'right' ? right - 6 : x) && pointer[0] < (vertical ? (edge === 'right' ? right : x + 6) : right) &&
        pointer[1] >= (edge === 'bottom' ? bottom - 6 : y) && pointer[1] < (vertical ? bottom : edge === 'bottom' ? bottom : y + 6)});
      this.user.ShowWindow(window, 4); // show without activation
    }
  }
  close() { this.setEdges([]); this.user.UnregisterClassW(this.name, this.instance); this.gdi.DeleteObject(this.brush); this.gdi.DeleteObject(this.orange); }
}
