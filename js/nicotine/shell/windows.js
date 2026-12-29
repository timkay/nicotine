import { windowsCommandLine } from '../windows-arguments.js';
import { wide } from '../text.js';

export function openBrowser(url) {
  const result = Native.library('shell32.dll').i64.ShellExecuteW(null, wide('open'), wide(url), null, null, 1);
  if (result <= 32n) throw Error('Cannot open the web browser');
}

export function launchSettings(arguments_) {
  const kernel = Native.library('kernel32.dll');
  const startup = new ArrayBuffer(104), process = new BigUint64Array(3);
  new DataView(startup).setUint32(0, startup.byteLength, true);
  // Hide only the runtime's console; the Settings window opens normally.
  if (!kernel.CreateProcessW(wide(arguments_[0]), wide(windowsCommandLine(arguments_)),
      null, null, false, 0x08000000, null, null, startup, process.buffer))
    throw Error('Cannot open Settings (' + kernel.GetLastError() + ').');
  kernel.CloseHandle(Native.pointer(process[0]));
  kernel.CloseHandle(Native.pointer(process[1]));
}
