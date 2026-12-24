// Any positive overlap is enough: deliberately half-hidden windows stay put.
export function overlapsScreen(frame, screens) {
  const [x, y, width, height] = frame;
  return screens.some(([left, top, w, h]) =>
    x < left + w && x + width > left && y < top + h && y + height > top);
}

export function visibleFrame(frame, screens, fallback = screens[0]) {
  if (!fallback || overlapsScreen(frame, screens)) return frame;
  const [x, y, width, height] = frame;
  const [left, top, w, h] = fallback;
  // Recover position only. Do not change the user's chosen size.
  return [Math.max(left, Math.min(x, left + w - width)),
    Math.max(top, Math.min(y, top + h - height)), width, height];
}
