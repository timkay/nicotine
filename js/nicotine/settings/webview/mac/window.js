import {Settings} from '../app.js';

export function openWebViewSettings(parent, section, owner) {
  // Several menu clicks can arrive while the presentation module loads.
  if (parent.settingsWindow && !parent.settingsWindow.closed) {
    parent.settingsWindow.show(section);
    return;
  }
  if (!parent.window || Native.isNull(parent.window)) return;
  const child = new Settings(section, true, null, owner);
  child.sessionMode = true;
  child.visibleOnOpen = false;
  child.activateOnOpen = false;
  child.onClosed = () => {};
  // The parent already owns process startup and argument handling. Starting a
  // second Application here would detach or interpret the parent's operands.
  child.configureDisplay();
  child.run();
  const nativeParent = Native.objc(parent.window), nativeChild = Native.objc(child.window);
  nativeParent.void['addChildWindow:ordered:'](child.window, 1n);
  const dispose = child.dispose;
  let closed = false;
  child.dispose = () => {
    if (closed) return;
    closed = true;
    nativeParent.void['removeChildWindow:'](child.window);
    dispose();
  };
  const settings = {
    get closed() { return closed; },
    get window() { return child.window; },
    show(selected) {
      child.settingsSection = selected;
      if (child.pageReady) child.send({section:selected});
      nativeChild.void['makeKeyAndOrderFront:'](null);
    },
    poll() {},
    close() { child.dispose(); },
  };
  parent.settingsWindow = settings;
  settings.show(section);
}
