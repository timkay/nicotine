// Attach an update indicator to an existing native menu button.
export function macMenuDot(button, {object, cls, text, rectangle}, frame) {
  button.void['setWantsLayer:'](Native.u8(1));
  const dot = object(cls('CALayer').ptr.layer());
  dot.void['setFrame:'](rectangle(...frame));
  dot.void['setCornerRadius:'](3.0);
  const amber = object(cls('NSColor').ptr['colorWithSRGBRed:green:blue:alpha:'](0.8470588235, 0.5411764706, 0.0, 1.0));
  dot.void['setBackgroundColor:'](amber.ptr.CGColor());
  dot.void['setHidden:'](Native.u8(1));
  object(button.ptr.layer()).void['addSublayer:'](dot.handle);
  return {
    dot,
    update(item) {
      dot.void['setHidden:'](Native.u8(item?.attention ? 0 : 1));
      const label = item?.attention ? 'Application menu — ' + item.label : 'Application menu';
      button.void['setToolTip:'](text(label));
      button.void['setAccessibilityLabel:'](text(label));
    },
  };
}
