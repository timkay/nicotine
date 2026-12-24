import { Settings } from './webview/app.js';
import * as mobileAdapter from './mobile-adapter.js';
import { SettingsOwner } from './owner.js';

// Mobile keeps the app's activity/scene and services alive. Settings owns only
// its temporary presentation; closing it returns to the existing app screen.
export async function openMobileSettings(parent, section) {
  if (parent.settingsWindow || parent.adapter.disposed) return;
  const { createSettingsAdapter } = await Promise.resolve(mobileAdapter);
  if (parent.settingsWindow || parent.adapter.disposed) return;
  const adapter = createSettingsAdapter(parent);
  let settings;
  try { settings = new Settings(section, true, adapter, {id:parent.id, title:parent.title}); }
  catch (error) { adapter.close(); throw error; }
  parent.settingsWindow = settings;
  settings.appSession = new SettingsOwner(parent);
  settings.windowCapabilities = {alwaysOnTop:false, restorePosition:false};
  settings.save = () => {};
  settings.beginDrag = settings.beginResize = () => {};
  let closed = false, stop;
  settings.quit = () => {
    if (closed) return;
    closed = true;
    settings.report?.close();
    stop?.();
    parent.settingsWindow = null;
    parent.childWindows?.delete(settings);
    adapter.close();
    parent.nextThemePoll = 0;
    if (!parent.adapter.disposed) parent.pollReload();
  };
  settings.close = settings.quit;
  parent.ownWindow?.(settings);
  try {
    settings.run();
    // The parent owns suspension/resume and timer cleanup.
    if (closed) return;
    stop = parent.adapter.watch(() => { settings.pollReload(); adapter.idle?.(); }, 1000);
  } catch (error) {
    settings.quit();
    throw error;
  }
}
