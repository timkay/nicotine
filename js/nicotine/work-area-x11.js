// Qt's QML Screen exposes available size but not the work-area origin. Read the
// window manager's EWMH rectangle so top/left panels are respected as well.
export function x11WorkArea() {
  const x = Native.library('libX11.so.6'), c = Native.library('libc.so.6');
  const display = x.ptr.XOpenDisplay(null);
  if (Native.isNull(display)) return null;
  try {
    const root = x.u64.XDefaultRootWindow(display);
    function property(name, count) {
      const atom = x.u64.XInternAtom(display, name, 1);
      if (!atom) return [];
      const type = new BigUint64Array(1), format = new Int32Array(1);
      const length = new BigUint64Array(1), remaining = new BigUint64Array(1), data = new BigUint64Array(1);
      const status = x.XGetWindowProperty(display, root, atom, 0n, BigInt(count), 0, 6n,
        type.buffer, format.buffer, length.buffer, remaining.buffer, data.buffer); // XA_CARDINAL
      if (!data[0]) return [];
      const pointer = Native.pointer(data[0]);
      try {
        if (status || format[0] !== 32 || length[0] > BigInt(count)) return [];
        const values = new BigUint64Array(Number(length[0]));
        c.void.memcpy(values.buffer, pointer, BigInt(values.byteLength));
        return Array.from(values, value => Number(value & 0xffffffffn));
      } finally { x.XFree(pointer); }
    }
    const desktop = property('_NET_CURRENT_DESKTOP', 1)[0] || 0;
    const areas = property('_NET_WORKAREA', 4096);
    const area = areas.slice(desktop * 4, desktop * 4 + 4);
    if (area.length !== 4 || !area[2] || !area[3]) return null;
    area[0] |= 0; area[1] |= 0;
    return area;
  } finally { x.XCloseDisplay(display); }
}
