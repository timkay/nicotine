export function recoverWindowsWindow(window, user) {
  // MONITOR_DEFAULTTONULL tests actual intersection, not the nearest monitor.
  if (!Native.isNull(user.ptr.MonitorFromWindow(window, 0))) return;
  const monitor = user.ptr.MonitorFromWindow(window, 2);
  const info = new Int32Array(10); info[0] = 40;
  if (!user.GetMonitorInfoW(monitor, info.buffer)) return;
  // SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE. Raising is the caller's job.
  user.SetWindowPos(window, 0n, info[5], info[6], 0, 0, 0x15);
}
