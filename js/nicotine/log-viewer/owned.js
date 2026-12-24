import { LogWindow } from './app.js';
import { Adapter } from '../settings/adapter/adapter.js';
import { withCleanup } from '../../with-cleanup.js';

// Like Settings, the log is a window owned by the running application, never
// another app process. Closing or rebuilding the owner closes this window too.
export async function openLogWindow(parent, generation) {
  const current = () => generation === parent.childWindowGeneration && !parent.adapter.disposed;
  const mobile = ['android', 'ios'].includes(nicotine.platform);
  const module = mobile ? await import('../settings/mobile-adapter.js') : null;
  if (!current()) return null;
  const adapter = mobile ? module.createSettingsAdapter(parent) : new Adapter();
  // The shared mobile presentation supplies the native sheet/activity; this
  // document owns its close control instead of the Settings-specific footer.
  if (mobile) adapter.document = html => html;
  let child;
  try { child = new LogWindow(parent, adapter); }
  catch (error) { adapter.close?.(); throw error; }
  let closed = false, disposed = false, detach, stop;
  child.sessionMode = !mobile;
  // Owned desktop windows still participate in the shared geometry lifecycle.
  child.cascade = !mobile;
  child.onClosed = () => { closed = true; };
  const handle = {
    get closed() { return closed; },
    get window() { return child.window; },
    show() { if (!closed) child.raise?.(); },
    close() {
      if (disposed) return;
      disposed = closed = true;
      try { withCleanup(() => { stop?.(); detach?.(); }, () => mobile ? adapter.close() : child.dispose?.()); }
      finally {
        if (parent.logWindow === handle) parent.logWindow = null;
        parent.childWindows.delete(handle);
      }
    },
    poll() { if (closed) handle.close(); },
  };
  if (mobile) {
    child.windowCapabilities = {alwaysOnTop:false, restorePosition:false};
    child.save = () => {};
    child.beginDrag = child.beginResize = () => {};
    child.quit = () => handle.close();
  } else child.configureDisplay();
  try {
    child.run();
    if (mobile) stop = parent.adapter.watch(() => { child.pollReload(); adapter.idle?.(); }, 1000);
    else detach = adapter.attachParent?.(child, parent);
  } catch (error) { handle.close(); throw error; }
  if (!current()) { handle.close(); return null; }
  parent.logWindow = handle;
  return parent.ownWindow(handle);
}
