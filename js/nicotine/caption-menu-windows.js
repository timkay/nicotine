import { wide } from './text.js';

// An owned transparent icon sits over the unused caption area, immediately before
// Windows' caption controls. The owner keeps its original nonclient frame and
// system menu. Native BUTTON supplies its accessible name and Invoke action.
export class WindowsCaptionMenu {
  constructor(window, menu, dispatch) {
    this.window = window;
    this.menu = menu;
    this.dispatch = dispatch;
    this.user = Native.library('user32.dll');
    this.dwm = Native.library('dwmapi.dll');
    this.button = this.user.ptr.CreateWindowExW(0x08080080, wide('BUTTON'), wide('App menu'),
      0x80000000, 0, 0, 32, 24, window, 0n, null, null);
    if (Native.isNull(this.button)) throw Error('Cannot create caption menu button');
    this.user.SetLayeredWindowAttributes(this.button, 0x00ff00ff, 0, 1); // color-key background
    this.buttonProcedure = Native.callback.i64(null, Native.u32(0), Native.u64(0n), 0n,
      (handle, message, word, parameter) => {
        if (message === 0x83) return 0n; // The overlay has no nonclient frame.
        // This caption overlay must be allowed below the minimum height of a
        // normal top-level window. Keep SetWindowPos's requested dimensions.
        if (message === 0x46) return 0n; // WM_WINDOWPOSCHANGING
        if (message === 0xf) { this.paint(); return 0n; }
        if (message === 0x21) return 3n; // MA_NOACTIVATE: keep focus in the app.
        if (message === 0x8001) { this.show(this.popupRect); return 0n; }
        if (message === 0x202 || message === 0xf5) {
          this.user.ReleaseCapture();
          this.user.i64.SendMessageW(handle, 0xf3, 0n, 0n); // release native pressed state
          this.show(); return 0n;
        }
        return this.user.i64.CallWindowProcW(this.previousButton, handle, Native.u32(message), word, parameter);
      });
    this.previousButton = this.user.i64.SetWindowLongPtrW(this.button, -4, Native.address(this.buttonProcedure));
    this.procedure = Native.callback.i64(null, Native.u32(0), Native.u64(0n), 0n,
      (handle, message, word, parameter) => {
        // Color-keyed gaps pass mouse input to the caption underneath. Handle
        // the whole icon rectangle before Windows starts dragging/maximizing.
        if ((message === 0xa1 || message === 0xa3) && this.containsScreenPoint(parameter)) {
          this.show(); return 0n;
        }
        if (message === 0x112 && (word & 0xfff0n) === 0xf100n && parameter === 0n) {
          this.show(); return 0n; // F10 from focused native child controls.
        }
        if (message === 0x111 && this.button && parameter === Native.address(this.button) &&
            (word >> 16n) === 0n) { this.show(); return 0n; }
        if ((message === 0x100 || message === 0x104) && (word === 0x79n || word === 0x5dn)) {
          this.show(); return 0n; // F10 / Menu; Alt+Space remains Windows-owned.
        }
        const result = this.user.i64.CallWindowProcW(this.previous, handle, Native.u32(message), word, parameter);
        if ([0x47, 0x18, 0x7d, 0x2e0].includes(message)) this.layout();
        if (message === 0x82) this.destroyButton();
        return result;
      });
    this.previous = this.user.i64.SetWindowLongPtrW(window, -4, Native.address(this.procedure));
    this.dwm.DwmSetWindowAttribute(this.button, 33, new Int32Array([1]).buffer, 4);
    this.user.SetWindowPos(this.button, 0n, 0, 0, 0, 0, 0x37); // apply nonclient sizing
    this.layout();
  }
  containsScreenPoint(parameter) {
    if (!this.button || !this.user.IsWindowVisible(this.button)) return false;
    const bounds = new Int32Array(4);
    this.user.GetWindowRect(this.button, bounds.buffer);
    const x = Number(BigInt.asIntN(16, parameter));
    const y = Number(BigInt.asIntN(16, parameter >> 16n));
    return x >= bounds[0] && x < bounds[2] && y >= bounds[1] && y < bounds[3];
  }
  paint() {
    const paint = new ArrayBuffer(72), bounds = new Int32Array(4);
    const dc = this.user.ptr.BeginPaint(this.button, paint);
    this.user.GetClientRect(this.button, bounds.buffer);
    // The caption itself shows through; only the three strokes are visible.
    const gdi = Native.library('gdi32.dll');
    const background = gdi.ptr.CreateSolidBrush(0x00ff00ff);
    this.user.FillRect(dc, bounds.buffer, background);
    gdi.DeleteObject(background);
    const scale = this.user.GetDpiForWindow(this.window) / 96;
    const width = Math.round(14 * scale), thickness = Math.max(1, Math.round(scale));
    const left = Math.round((bounds[2] - width) / 2);
    const center = Math.round((bounds[3] - thickness) / 2);
    const brush = this.user.ptr.GetSysColorBrush(18);
    for (const offset of [-4, 0, 4]) {
      const top = center + Math.round(offset * scale);
      this.user.FillRect(dc, new Int32Array([left, top, left + width, top + thickness]).buffer, brush);
    }
    if (this.hasAttention) {
      const dot = gdi.ptr.CreateSolidBrush(0x00008ad8); // COLORREF for #d88a00
      const side = Math.max(4, Math.round(6 * scale));
      const right = bounds[2] - Math.max(1, Math.round(3 * scale));
      const top = Math.max(1, Math.round(3 * scale));
      const previousBrush = gdi.ptr.SelectObject(dc, dot);
      const previousPen = gdi.ptr.SelectObject(dc, gdi.ptr.GetStockObject(8)); // NULL_PEN
      gdi.Ellipse(dc, right - side, top, right, top + side);
      gdi.ptr.SelectObject(dc, previousPen);
      gdi.ptr.SelectObject(dc, previousBrush);
      gdi.DeleteObject(dot);
    }
    this.user.EndPaint(this.button, paint);
  }
  layout() {
    if (this.positioning || !this.button) return;
    this.positioning = true;
    try {
      const style = this.user.i64.GetWindowLongPtrW(this.window, -16);
      if (!this.user.IsWindowVisible(this.window) || this.user.IsIconic(this.window) ||
          (style & 0x00c00000n) !== 0x00c00000n || (style & 0x40000000n)) {
        this.user.ShowWindow(this.button, 0);
        return;
      }
      const bounds = new Int32Array(4), controls = new Int32Array(4);
      this.user.GetWindowRect(this.window, bounds.buffer);
      const scale = this.user.GetDpiForWindow(this.window) / 96;
      const width = Math.round(34 * scale);
      const result = this.dwm.DwmGetWindowAttribute(this.window, 5, controls.buffer, 16);
      // DWM returns physical pixels, even when this HWND uses DPI virtualization.
      const physical = new Int32Array([bounds[0], bounds[1]]);
      this.user.LogicalToPhysicalPointForPerMonitorDPI(this.window, physical.buffer);
      const corner = new Int32Array([bounds[2], bounds[3]]);
      this.user.LogicalToPhysicalPointForPerMonitorDPI(this.window, corner.buffer);
      const ratio = (corner[0] - physical[0]) / (bounds[2] - bounds[0]);
      for (let index = 0; index < controls.length; index++) controls[index] = Math.round(controls[index] / ratio);
      const haveControls = result === 0 && controls[2] > controls[0] && controls[3] > controls[1];
      const left = haveControls
        ? controls[0] : bounds[2] - bounds[0] - this.user.GetSystemMetricsForDpi(30, Math.round(96 * scale)) * 3;
      // Match the native caption controls in this window's coordinate space.
      const dpi = Math.round(96 * scale);
      const top = haveControls ? controls[1] : this.user.IsZoomed(this.window) ? 0
        : this.user.GetSystemMetricsForDpi(33, dpi) + this.user.GetSystemMetricsForDpi(92, dpi);
      const height = haveControls ? controls[3] - controls[1] : this.user.GetSystemMetricsForDpi(4, dpi);
      this.user.SetWindowPos(this.button, 0n, bounds[0] + left - width, bounds[1] + top,
        width, height, 0x54); // no activation/z-order change; show with owner.
    } finally { this.positioning = false; }
  }
  show(rect = null) {
    // A docked toolbar owns its anchor; the floating caption button is hidden
    // and retains stale standalone bounds. Keyboard invocation uses the same
    // toolbar anchor, or the embedded client's top left before its first click.
    if (!rect && (this.user.i64.GetWindowLongPtrW(this.window, -16) & 0x40000000n))
      rect = this.popupRect || [0, 0, 0, 0];
    this.popupRect = rect;
    const point = new Int32Array(2);
    if (rect) {
      const scale = this.user.GetDpiForWindow(this.window) / 96;
      point[0] = Math.round(rect[0] * scale);
      point[1] = Math.round((rect[1] + rect[3]) * scale);
      this.user.ClientToScreen(this.window, point.buffer);
    } else {
      const bounds = new Int32Array(4);
      this.user.GetWindowRect(this.button, bounds.buffer);
      point[0] = bounds[0]; point[1] = bounds[3];
    }
    this.user.SetForegroundWindow(this.user.ptr.GetAncestor(this.window, 2));
    const selected = this.user.TrackPopupMenu(this.menu, 0x100, point[0], point[1], 0, this.window, null);
    if (selected) this.dispatch(selected);
  }
  reopen() { this.user.PostMessageW(this.button, 0x8001, 0n, 0n); }
  attention(value) {
    this.hasAttention = value;
    if (!this.button) return;
    this.user.SetWindowTextW(this.button, wide(value ? 'App menu (update available)' : 'App menu'));
    this.user.InvalidateRect(this.button, null, true);
  }
  destroyButton() {
    if (!this.button) return;
    this.user.DestroyWindow(this.button);
    this.button = null;
  }
  close() {
    if (this.user.IsWindow(this.window)) this.user.i64.SetWindowLongPtrW(this.window, -4, this.previous);
    this.destroyButton();
  }
}
