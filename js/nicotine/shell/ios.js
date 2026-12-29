import { webAddress } from './apple.js';
import { mobileBrowser } from './mobile.js';
export { launchSettings } from './mobile.js';

export function openBrowser(url, app) {
  const browser = mobileBrowser(app);
  if (browser) return browser.openURL(url);
  const {cls, address} = webAddress(url);
  Native.objc(cls('UIApplication').ptr.sharedApplication()).void['openURL:options:completionHandler:'](
    address, cls('NSDictionary').ptr.dictionary(), null);
}
