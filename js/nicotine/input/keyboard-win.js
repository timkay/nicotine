import { copy } from '../native-data.js';

const symbols = {
  8: 0xff08, 9: 0xff09, 12: 0xff0b, 13: 0xff0d, 19: 0xff13,
  20: 0xffe5, 27: 0xff1b, 33: 0xff55, 34: 0xff56, 35: 0xff57,
  36: 0xff50, 37: 0xff51, 38: 0xff52, 39: 0xff53, 40: 0xff54,
  44: 0xff61, 45: 0xff63, 46: 0xffff, 91: 0xffeb, 92: 0xffec, 93: 0xff67,
  106: 0xffaa, 107: 0xffab, 108: 0xffac, 109: 0xffad, 110: 0xffae, 111: 0xffaf,
  144: 0xff7f, 145: 0xff14, 160: 0xffe1, 161: 0xffe2,
  162: 0xffe3, 163: 0xffe4, 164: 0xffe9, 165: 0xffea,
  173: 0x1008ff12, 174: 0x1008ff11, 175: 0x1008ff13,
  176: 0x1008ff17, 177: 0x1008ff16, 178: 0x1008ff15, 179: 0x1008ff14,
};
const deadKeys = {96: 0xfe50, 180: 0xfe51, 94: 0xfe52, 126: 0xfe53,
  175: 0xfe54, 728: 0xfe55, 729: 0xfe56, 168: 0xfe57, 730: 0xfe58,
  733: 0xfe59, 711: 0xfe5a, 184: 0xfe5b, 731: 0xfe5c};

// Installed only for a visible, focused remote. The hook does no browser calls
// and never records input outside that window; only the bounded key queue is kept.
export class WindowsKeyboard {
  constructor({window, active, onKey, user, onError}) {
    this.window = window;
    this.user = user;
    this.kernel = Native.library('kernel32.dll');
    this.memory = Native.library('msvcrt.dll');
    this.state = new Uint8Array(256);
    this.callback = Native.callback.i64(0, 0n, null, (code, message, data) => {
      if (code < 0 || !active() || !this.focused())
        return this.user.i64.CallNextHookEx(null, code, message, data);
      try {
        const fields = new Uint32Array(copy(this.memory, data, 12));
        const [virtualKey, scan, flags] = fields;
        const down = !(flags & 0x80), extended = !!(flags & 1);
        let key = virtualKey;
        if (key === 16) key = scan === 0x36 ? 161 : 160;
        if (key === 17) key = extended ? 163 : 162;
        if (key === 18) key = extended ? 165 : 164;
        const repeated = !!(this.state[key] & 0x80);
        this.state[key] = (this.state[key] & 1) | (down ? 0x80 : 0);
        if (key === 20 && down && !repeated) this.state[key] ^= 1;
        for (const [combined, left, right] of [[16, 160, 161], [17, 162, 163], [18, 164, 165]])
          this.state[combined] = (this.state[left] | this.state[right]) & 0x80;
        onKey({code: 'win:' + key + ':' + scan + ':' + Number(extended), down,
          symbol: down ? this.symbol(key, scan, extended) : 0,
          escape: down && key === 27 && !!(this.state[16] & this.state[17] & 0x80)});
      } catch (_) {
        // Return locally on a decoder failure rather than risk stuck modifiers.
        onError();
      }
      return 1n;
    });
  }
  focused() {
    return Native.address(this.user.ptr.GetForegroundWindow()) === Native.address(this.window());
  }
  symbol(key, scan, extended) {
    if (key === 13 && extended) return 0xff8d;
    if (symbols[key]) return symbols[key];
    if (key >= 112 && key <= 135) return 0xffbe + key - 112;
    if (key >= 96 && key <= 105) return 0xffb0 + key - 96;
    const state = this.state.slice();
    // Modifiers have their own keysyms. Translate the letter, not Ctrl+A's SOH
    // character or an Alt menu command. Preserve AltGr for non-US layouts.
    if (!(state[165] & state[17] & 0x80)) {
      for (const index of [17, 18, 162, 163, 164, 165]) state[index] = 0;
    }
    const text = new Uint16Array(8);
    const count = this.user.ToUnicodeEx(key, scan, state.buffer, text.buffer, text.length, 4,
      this.user.ptr.GetKeyboardLayout(0)); // 4 leaves local dead-key state untouched.
    if (!count) return 0;
    if (count < 0) return deadKeys[text[0]] || 0;
    const point = String.fromCharCode(...text.subarray(0, count)).codePointAt(0);
    return point <= 255 ? point : 0x01000000 | point;
  }
  start() {
    if (this.hook) return true;
    this.user.GetKeyboardState(this.state.buffer);
    const hook = this.user.ptr.SetWindowsHookExW(13, this.callback, this.kernel.ptr.GetModuleHandleW(null), 0);
    if (Native.isNull(hook)) return false;
    this.hook = hook;
    return true;
  }
  stop() {
    if (this.hook) this.user.UnhookWindowsHookEx(this.hook);
    this.hook = null;
    this.state.fill(0);
  }
}
