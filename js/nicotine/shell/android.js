import { mobileBrowser } from './mobile.js';
export { launchSettings } from './mobile.js';

// The Android Activity must handle the URL through its registered adapter.
export function openBrowser(url, app) {
  const browser = mobileBrowser(app);
  if (browser) return browser.openURL(url);
  throw Error('Opening web links is unavailable on Android');
}
