export const { Adapter } = await (
  nicotine.platform === 'linux' ? import('./linux.js') :
  nicotine.platform === 'macos' ? import('./mac.js') :
  nicotine.platform === 'windows' ? import('./win.js') :
  nicotine.platform === 'android' ? import('./mobile.js') :
  nicotine.platform === 'ios' ? import('./mobile.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
