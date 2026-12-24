import { menuMessage } from './document.js';
import { menuCheckboxes } from '../menu-windows.js';
import { wide } from '../text.js';
import { WindowsCaptionMenu } from '../caption-menu-windows.js';

export class WindowsTitlebarMenu {
  constructor(window, evaluate) {
    this.window = window;
    this.user = Native.library('user32.dll');
    this.menu = this.user.ptr.CreatePopupMenu();
    this.evaluate = evaluate;
    this.entries = [];
    this.checks = menuCheckboxes();
    this.caption = new WindowsCaptionMenu(window, this.menu, id => this.command(BigInt(id)));
  }
  receive(text) {
    const entries = menuMessage(text);
    if (entries === null) return false;
    for (const item of this.entries) this.user.DeleteMenu(this.menu, 0, 0x400);
    this.entries = entries;
    entries.forEach((entry, position) => {
      const id = 0x1000 + entry.index * 16;
      const flags = 0x400 | (entry.separator ? 0x800 : 0) | (entry.enabled ? 0 : 1) | (entry.checked ? 8 : 0);
      this.user.InsertMenuW(this.menu, position, flags, BigInt(id), entry.separator ? null : wide(entry.label));
      if (entry.attention) this.checks.markUpdate(this.menu, id);
      else if (entry.checked !== null && !entry.separator) this.checks.attach(this.menu, id);
    });
    const update = entries.find(entry => entry.attention);
    this.user.SetMenuDefaultItem(this.menu, update ? 0x1000 + update.index * 16 : -1, false);
    this.caption.attention(!!update);
    this.evaluate('window.nicotineTitlebar.attached()');
    return true;
  }
  command(word) {
    const id = Number(word & 0xfff0n), index = (id - 0x1000) / 16;
    const entry = this.entries.find(item => item.index === index);
    if (!entry) return false;
    if (entry.enabled && !entry.separator) {
      this.evaluate(`window.nicotineTitlebar.activate(${index})`);
      if (entry.keepOpen) this.caption.reopen();
    }
    return true;
  }
  show(rect = null) {
    this.caption.show(rect);
  }
  close() { this.caption.close(); this.user.DestroyMenu(this.menu); this.checks.dispose(); }
}
