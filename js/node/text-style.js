// ANSI styles shared by inspect metadata and util.styleText.
export const colors = {
  reset: [0, 0], bold: [1, 22], dim: [2, 22], italic: [3, 23],
  underline: [4, 24], blink: [5, 25], inverse: [7, 27], hidden: [8, 28],
  strikethrough: [9, 29], doubleunderline: [21, 24], framed: [51, 54],
  overlined: [53, 55],
};
const names = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
for (let index = 0; index < names.length; index++) {
  const name = names[index];
  const capital = name[0].toUpperCase() + name.slice(1);
  colors[name] = [30 + index, 39];
  colors['bg' + capital] = [40 + index, 49];
  colors[index === 0 ? 'gray' : name + 'Bright'] = [90 + index, 39];
  colors[index === 0 ? 'bgGray' : 'bg' + capital + 'Bright'] = [100 + index, 49];
}
colors.grey = colors.gray;
colors.bgGrey = colors.bgGray;

export function styleText(format, text, options = {}) {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  if (!options || typeof options !== 'object') throw new TypeError('options must be an object');
  const formats = Array.isArray(format) ? format : [format];
  const styles = formats.map(name => {
    if (typeof name !== 'string') throw new TypeError('format must contain strings');
    if (name === 'none') return null;
    if (!Object.hasOwn(colors, name)) throw new TypeError('Unknown text format: ' + name);
    return colors[name];
  });
  if (options.validateStream !== false) {
    const env = globalThis.process?.env || {};
    const stream = options.stream || globalThis.process?.stdout;
    const force = env.FORCE_COLOR;
    const enabled = force !== undefined ? force !== '0' :
      env.NO_COLOR === undefined && env.NODE_DISABLE_COLORS === undefined && !!stream?.isTTY;
    if (!enabled) return text;
  }
  // Wrap in reverse order so the last requested foreground wins. Reopen the
  // outer style after embedded closing codes, preserving nested formatting.
  for (let index = styles.length - 1; index >= 0; index--) {
    if (!styles[index]) continue;
    const [start, end] = styles[index];
    const open = '\x1b[' + start + 'm';
    const close = '\x1b[' + end + 'm';
    text = open + text.replaceAll(close, open) + close;
  }
  return text;
}
