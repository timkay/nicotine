import {NativeSettingsModel} from '../native-model.js';
import {run as runNativeSettings} from '../native-macos.js';

// The presenter shares the caller's process and AppKit loop. Linux and Windows
// retain their separate Settings companions and existing update handoffs.
export async function openMacSettings(parent, section, owner) {
  const existing = parent.settingsWindow;
  if (existing && !existing.closed) { existing.show(section); return; }
  existing?.close();
  if (!parent.window || Native.isNull(parent.window)) throw Error('The launching window is no longer open.');
  if (typeof parent.evaluate !== 'function') {
    parent.settingsWindow = runNativeSettings(new NativeSettingsModel(section, owner), parent.window);
    return;
  }
  const {openWebViewSettings} = await import('../webview/mac/window.js');
  return openWebViewSettings(parent, section, owner);
}
