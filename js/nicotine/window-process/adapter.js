export const { WindowProcess } = await (
  nicotine.platform === 'ios' ? import('../ios/unavailable.js') :
  nicotine.platform === 'android' ? import('./android.js') :
  nicotine.platform === 'linux' ? import('./linux.js') :
  nicotine.platform === 'macos' ? import('./mac.js') :
  nicotine.platform === 'windows' ? import('./win.js') :
  Promise.reject(new Error('Unsupported window platform: ' + nicotine.platform))
);
