import { moduleFilename } from '../../module-path.js';

export function settingsArgument(args = nicotine.args) {
  return args.find(argument => /^--nicotine-settings(?:-native)?=/.test(argument));
}

export function settingsRequest(args = nicotine.args) {
  const value = settingsArgument(args);
  if (!value) return null;
  const [mode, section] = value.split('=');
  if (!['overview', 'app', 'themes', 'updates', 'closing', 'debugging', 'report'].includes(section)) throw Error('Unknown Settings section: ' + section);
  const app = args.find(argument => argument.startsWith('--nicotine-settings-app='))?.slice('--nicotine-settings-app='.length);
  const encodedTitle = args.find(argument => argument.startsWith('--nicotine-settings-title='))?.slice('--nicotine-settings-title='.length);
  let owner = null;
  if (app || encodedTitle) {
    let title;
    try { title = decodeURIComponent(encodedTitle || ''); } catch (_) { throw Error('Invalid Settings owner title.'); }
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(app || '') || !title.trim() || title.length > 120)
      throw Error('Invalid Settings owner.');
    owner = {id:app, title:title.trim()};
    const session = args.find(argument => argument.startsWith('--nicotine-settings-session='))?.slice('--nicotine-settings-session='.length);
    if (session) {
      if (!/^[0-9a-f-]{36}$/.test(session)) throw Error('Invalid Settings app session.');
      owner.session = session;
    }
    const parentArgument = args.find(argument => argument.startsWith('--nicotine-settings-parent='));
    if (parentArgument) {
      const parent = decodeURIComponent(parentArgument.slice('--nicotine-settings-parent='.length));
      if (!/^(wayland:[A-Za-z0-9._-]{1,256}|x11:[0-9]{1,20}|win32:[0-9]{1,20})$/.test(parent))
        throw Error('Invalid Settings parent window.');
      owner.windowParent = parent;
    }
  }
  return {native:mode === '--nicotine-settings-native', section, owner};
}
export async function runSettingsCompanion(request) {
  const { SettingsAppSession } = await import('./app-session.js');
  const session = nicotine.platform === 'windows' && request.owner?.session
    ? new SettingsAppSession(request.owner.session) : null;
  session?.registerPresenter();
  try { return await presentSettings(request); }
  finally { session?.closePresenter(); }
}
async function presentSettings(request) {
  // The WebViewWindow class owns its companion. A custom native window
  // can open the same deep link with only a native presenter in its package.
  const webview = 'webview/companion.js';
  const hasWebView = !nicotine.packaged ||
    nicotine.directory().files?.[moduleFilename(import.meta).replace(/[^/\\]*$/, webview)];
  if (request.native || !hasWebView) {
    const { runNativeSettings } = await import('./native.js');
    return runNativeSettings(request.section, request.owner);
  }
  const { runSettings } = await import('./' + webview);
  return runSettings(request.section, request.owner);
}
