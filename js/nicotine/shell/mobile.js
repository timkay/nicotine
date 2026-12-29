export function mobileBrowser(app) {
  if (typeof app?.openURL === 'function') return app;
  if (typeof app?.adapter?.openURL === 'function') return app.adapter;
}

export function launchSettings() { throw Error('Mobile Settings requires the current app window.'); }
