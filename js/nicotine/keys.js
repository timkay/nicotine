// Application key codes are independent of the window toolkit.
export const Key = Object.freeze({escape: 27, backspace: 8, delete: 127, return: 13});

const toolkitKeys = new Map([
  [65288, Key.backspace], [65293, Key.return], [65307, Key.escape], [65535, Key.delete],
  [0xff8d, Key.return], [0xff9f, Key.delete], // GTK keypad Enter and Delete
  [16777216, Key.escape], [16777219, Key.backspace], [16777220, Key.return],
  [16777221, Key.return], [16777223, Key.delete],
]);

export function normalizeKey(code) { return toolkitKeys.get(code) ?? code; }
