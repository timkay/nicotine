import { IOSWebViewAdapter } from '../../nicotine/ios/webview.js';
import { File } from '../../nicotine/file.js';
import { Storage } from '../../nicotine/storage.js';
import { bundleDirectoryBytes } from '../../nicotine/bundle-identity.js';
import { MAX_DOWNLOAD } from '../../app-catalog/catalog.js';
import { verifyNativeCapabilities } from '../../nicotine/ios/capabilities.js';

// iOS opens a signed payload in the installed application's process. Desktop
// process creation and development build discovery remain in desktop adapters.
export class Adapter extends IOSWebViewAdapter {
  embedded = true;

  document(html) {
    return html.replace('</head>', '<style>#top,#startup{display:none!important}' +
      '.view-toggle button,#menu-toggle{min-width:44px;min-height:44px}</style></head>');
  }

  verifyDownload(bytes, expected) {
    if (!nicotine.verifyBundle(bytes)) throw Error('The downloaded app signature is invalid.');
    const directory = bundleDirectoryBytes(bytes);
    const app = directory?.components?.[directory.entry?.replace(/[^/]+$/, 'resource.json')];
    if (directory?.format !== 5 || directory.abi !== '0.1' ||
        !['ios', 'universal'].includes(directory.platform) || !app?.platforms?.includes('ios'))
      throw Error('This bundle does not support iOS.');
    if (app.identifier !== expected.id || app.version !== expected.version)
      throw Error('The app identity or version differs from the catalog. Refresh Apps and try again.');
    verifyNativeCapabilities(bytes);
  }

  openBundle(path, expected) {
    const storage = new Storage();
    const canonical = storage.realpath(path);
    const downloads = storage.realpath(storage.userDirectory() + '/downloads');
    if (!canonical.startsWith(downloads + '/') ||
        !/^[a-f0-9]{64}\.nic$/.test(canonical.slice(downloads.length + 1)))
      throw Error('Invalid downloaded app path.');
    this.verifyDownload(File.open(canonical).bytes(MAX_DOWNLOAD), expected);
    super.openBundle(canonical);
  }
}
