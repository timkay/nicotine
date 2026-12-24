// Draw the remote-page menu button in its existing native Win32 control.
export function drawRemoteMenuButton(app, user, gdi, window, dc, rect, state) {
  const bounds = new Int32Array(rect);
  user.FillRect(dc, rect, user.ptr.GetSysColorBrush(15));
  const left = Math.floor((bounds[0] + bounds[2]) / 2) - 8;
  const top = Math.floor((bounds[1] + bounds[3]) / 2) - 6;
  for (let line = 0; line < 3; line++) {
    const bar = new Int32Array([left, top + line * 5, left + 16, top + line * 5 + 2]).buffer;
    user.FillRect(dc, bar, user.ptr.GetSysColorBrush(18));
  }
  if (app.updateMenuItems.some(item => item.attention)) {
    const brush = gdi.ptr.CreateSolidBrush(0x008ad8); // #d88a00 in COLORREF order.
    const previousBrush = gdi.ptr.SelectObject(dc, brush);
    const previousPen = gdi.ptr.SelectObject(dc, gdi.ptr.GetStockObject(8));
    gdi.Ellipse(dc, bounds[2] - 9, bounds[1] + 2, bounds[2] - 3, bounds[1] + 8);
    gdi.ptr.SelectObject(dc, previousPen);
    gdi.ptr.SelectObject(dc, previousBrush);
    gdi.DeleteObject(brush);
  }
  if (state & 0x10) {
    const keyboardFocusVisible = !(user.i64.SendMessageW(window, 0x0129, 0n, 0n) & 1n);
    if (keyboardFocusVisible) user.DrawFocusRect(dc, rect);
  }
}
