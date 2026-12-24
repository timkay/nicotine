// Standard commands have one vocabulary. Platform renderers own appearance;
// applications supply additional commands, not copies of these definitions.
export const menuLabels = {
  topmost: 'Always on top', startup: 'Start at login',
  settings: 'Settings…',
  about: 'About…', updateAvailable: 'Update available…',
  log: 'Open log…',
};

function supportsTopmost(app) {
  return app.topmostSupported !== false && app.windowCapabilities?.alwaysOnTop !== false;
}

export function standardMenuItems(app, actions = [], {topmost = true, topmostValue = app.state.topmost, includeUpdates = true} = {}) {
  return [
    ...(topmost && supportsTopmost(app)
      ? [{id: 'topmost', label: menuLabels.topmost, checked: !!topmostValue}] : []),
    ...(app.startupSupported
      ? [{id: 'startup', label: menuLabels.startup, checked: !!app.state.startup}] : []),
    ...(includeUpdates ? app.updateMenuItems : []),
    ...actions,
    {id: 'log', label: menuLabels.log},
    {id: 'theme', label: app.settingsMenuLabel},
    {id: 'about', label: menuLabels.about},
    {id: 'close', label: 'Quit ' + app.title},
  ];
}

export function standardMenuAction(app, item) {
  if (item?.enabled === false) return true;
  app.state.menu = item?.checked !== undefined;
  if (!item) return true;
  const {id} = item;
  if (app.updateAction(id)) return true;
  if (id === 'topmost' || id === 'startup') {
    if (id === 'topmost' && !supportsTopmost(app)) return true;
    const key = id === 'topmost' ? 'topmost' : 'startup';
    const next = !app.state[key];
    const result = id === 'topmost' ? app.setTopmost(next) : app.setStartup(next);
    if (result !== false) app.state[key] = next;
  } else {
    if (id === 'log') app.openLog();
    else if (id === 'theme') app.openSettings();
    else if (id === 'about') app.state.overlay = 'about';
    else if (id === 'close') app.quit();
    else return false;
  }
  return true;
}
