import { wide } from '../text.js';

// Standard Win32 dialog controls; DialogBox owns modality and keyboard navigation.
export function showThemeDialog(owner, settings, select, edit) {
  const user = Native.library('user32.dll'), kernel = Native.library('kernel32.dll');
  const buffer = new ArrayBuffer(2048), view = new DataView(buffer);
  let offset = 0;
  const word = value => { view.setUint16(offset, value, true); offset += 2; };
  const dword = value => { view.setUint32(offset, value >>> 0, true); offset += 4; };
  const text = value => { for (let index = 0; index < value.length; index++) word(value.charCodeAt(index)); word(0); };
  dword(0x80c800c0); dword(0); // popup, caption, system menu, modal frame, font
  word(4); word(0); word(0); word(260); word(92);
  word(0); word(0); text('Theme'); word(9); text('Segoe UI');
  function control(id, kind, label, x, y, width, height, style) {
    offset = (offset + 3) & ~3; // Each DLGITEMTEMPLATE starts on a DWORD boundary.
    dword(style | 0x50000000); dword(0);
    for (const value of [x, y, width, height, id]) word(value);
    word(0xffff); word(kind); text(label); word(0);
  }
  control(11, 0x82, 'Appearance · Default follows Themes in Settings', 10, 8, 240, 12, 0);
  control(10, 0x85, '', 10, 24, 240, 150, 0x00210003); // dropdown list, vertical scroll, tab stop
  control(3, 0x80, 'Edit themes…', 10, 66, 90, 16, 0x00010000);
  control(2, 0x80, 'Close', 200, 66, 50, 16, 0x00010001);
  let failure = null;
  const callback = Native.callback.i64(null, Native.u32(0), 0n, 0n, (dialog, message, word_) => {
    try {
      if (message === 0x0110) { // WM_INITDIALOG
        for (const item of settings.choices) {
          const label = wide(item.label);
          user.i64.SendDlgItemMessageW(dialog, 10, 0x0143, 0n, Native.address(label));
        }
        user.i64.SendDlgItemMessageW(dialog, 10, 0x014e,
          BigInt(settings.choices.findIndex(item => item.value === settings.choice)), 0n);
        return 1n;
      }
      if (message === 0x0111) { // WM_COMMAND
        const command = Number(word_ & 0xffffn);
        if (command === 10 && Number((word_ >> 16n) & 0xffffn) === 1) {
          const index = Number(user.i64.SendDlgItemMessageW(dialog, 10, 0x0147, 0n, 0n));
          select(settings.choices[index].value);
          return 1n;
        }
        if (command === 3) { edit(); return 1n; }
        if (command !== 1 && command !== 2) return 0n;
        user.EndDialog(dialog, 0n);
        return 1n;
      }
      return 0n;
    } catch (error) { failure = error; user.EndDialog(dialog, 0n); return 1n; }
  });
  const status = user.i64.DialogBoxIndirectParamW(kernel.ptr.GetModuleHandleW(null),
    buffer.slice(0, offset), owner, callback, 0n);
  if (failure) throw failure;
  if (status === -1n) throw Error('Cannot open theme dialog.');

}
