export const { openBrowser, launchSettings } = await (
  nicotine.platform === 'linux' ? import('./linux.js') :
  nicotine.platform === 'macos' ? import('./macos.js') :
  nicotine.platform === 'windows' ? import('./windows.js') :
  nicotine.platform === 'ios' ? import('./ios.js') :
  nicotine.platform === 'android' ? import('./android.js') :
  Promise.reject(new Error('Unsupported shell platform: ' + nicotine.platform))
);
