import { Settings, runSettings as run } from './app.js';
import { withCleanup } from '../../../with-cleanup.js';

export function runSettings(section, owner = null) {
  return run(section, true, null, owner);
}

export function openSettingsChild(parent, section, owner, session) {
  const child = new Settings(section,true,null,owner);
  child.parent = parent;
  child.sessionMode = true;
  child.appSession = session;
  child.logDiagnostic = (event,details) => parent.logDiagnostic?.('settings-' + event,details);
  let closed = false, disposed = false;
  child.onClosed = () => { closed = true; };
  child.configureDisplay();
  let detach;
  try {
    child.run();
    detach = child.adapter.attachParent?.(child,parent);
  } catch (error) { try { child.dispose?.(); } finally { throw error; } }
  const handle = {
    get closed() { return closed; },
    get window() { return child.window; },
    show(selected) {
      if (closed) return;
      child.settingsSection = selected;
      if (child.pageReady) child.send({section:selected});
      child.raise?.();
    },
    close() {
      if (disposed) return;
      disposed = closed = true;
      child.report?.close();
      try { withCleanup(() => detach?.(), () => child.dispose()); }
      finally {
        if (parent.settingsWindow === handle) parent.settingsWindow = null;
        parent.childWindows.delete(handle);
        parent.nextThemePoll = 0;
      }
    },
    poll() { if (closed) handle.close(); else child.refreshReport(); },
  };
  return handle;
}
