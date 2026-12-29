import { openBrowser } from './shell/adapter.js';

// Open a web link in the operating system's browser without a shell command.
export function openURL(url, app) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || /[\x00-\x1f]/.test(url))
    throw Error('Expected an HTTP or HTTPS link');
  return openBrowser(url, app);
}
