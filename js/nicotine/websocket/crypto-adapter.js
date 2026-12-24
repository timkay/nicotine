export const { AndroidCrypto } = await (
  nicotine.platform === 'android' ? import('./crypto-android.js') :
  nicotine.platform === 'linux' ? import('./crypto-desktop.js') :
  nicotine.platform === 'ios' ? import('./crypto-desktop.js') :
  nicotine.platform === 'macos' ? import('./crypto-desktop.js') :
  nicotine.platform === 'windows' ? import('./crypto-desktop.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
