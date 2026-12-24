import { windowsCommandLine } from '../../nicotine/windows-arguments.js';
import { Win32WebViewAdapter } from '../../nicotine/webview2/adapter.js';
import { wide } from '../../nicotine/text.js';
export class Adapter extends Win32WebViewAdapter {
  launch([program, ...arguments_]) {
    const result = Native.library('shell32.dll').i64.ShellExecuteW(null, wide('open'), wide(program), wide(windowsCommandLine(arguments_)), null, 1);
    if (result <= 32n) throw Error(`Cannot open ${program} (${result})`);
  }
}
