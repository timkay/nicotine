// Hardware key codes distinguish both sides even when NSEvent's public modifier
// mask combines them. The low device bits identify the individual held key.
const modifiers = {
  54: [0xffec, 0x10, 1 << 20], 55: [0xffeb, 0x08, 1 << 20],
  56: [0xffe1, 0x02, 1 << 17], 60: [0xffe2, 0x04, 1 << 17],
  58: [0xffe9, 0x20, 1 << 19], 61: [0xffea, 0x40, 1 << 19],
  59: [0xffe3, 0x01, 1 << 18], 62: [0xffe4, 0x2000, 1 << 18],
};
const special = {
  36: 0xff0d, 48: 0xff09, 51: 0xff08, 53: 0xff1b, 71: 0xff0b, 76: 0xff8d,
  114: 0xff63, 115: 0xff50, 116: 0xff55, 117: 0xffff, 119: 0xff57, 121: 0xff56,
  123: 0xff51, 124: 0xff53, 125: 0xff54, 126: 0xff52,
};

export class MacKeyboard {
  constructor({window, active, onKey, application}) {
    this.window = window;
    this.application = application;
    this.active = active;
    this.onKey = onKey;
  }
  focused() { return !!this.application.u8.isActive() && !!Native.objc(this.window()).u8.isKeyWindow(); }
  start() {
    if (this.presentation !== undefined) return true;
    this.presentation = this.application.u64.presentationOptions();
    // Hide Dock/menu bar, disable Cmd+Tab and Hide during remote keyboard capture.
    this.application.void['setPresentationOptions:'](0x12an);
    return true;
  }
  stop() {
    if (this.presentation === undefined) return;
    this.application.void['setPresentationOptions:'](this.presentation);
    this.presentation = undefined;
  }
  handle(pointer) {
    if (!this.active() || !this.focused()) return false;
    const event = Native.objc(pointer), type = Number(event.i64.type());
    if (![10, 11, 12].includes(type)) return false;
    const code = Number(event.u32.keyCode()) & 0xffff, flags = Number(event.u64.modifierFlags());
    const identity = 'mac:' + code;
    if (type === 12) { // flagsChanged has no characters string.
      if (code === 57) {
        this.onKey({code: identity, symbol: 0xffe5, down: true});
        this.onKey({code: identity, symbol: 0xffe5, down: false});
      } else if (modifiers[code]) {
        const [symbol, device, combined] = modifiers[code];
        const down = !!(flags & (flags & 0xffff ? device : combined));
        this.onKey({code: identity, symbol, down});
      }
      return true;
    }
    const down = type === 10;
    let symbol = special[code] || 0;
    if (!symbol && down) {
      const characters = event.ptr.charactersIgnoringModifiers();
      const text = Native.isNull(characters) ? '' : Native.objc(characters).str.UTF8String();
      const point = text.codePointAt(0);
      if (point >= 0xf704 && point <= 0xf726) symbol = 0xffbe + point - 0xf704;
      else if ([...text].length === 1) symbol = point <= 255 ? point : 0x01000000 | point;
    }
    this.onKey({code: identity, symbol, down,
      escape: down && code === 53 && (flags & 0x60000) === 0x60000});
    return true;
  }
}
