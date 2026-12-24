export const { sha256 } = await (
  nicotine.platform === 'android' ? import('./android/hash.js') :
  nicotine.platform === 'ios' ? import('./hash-desktop.js') :
  nicotine.platform === 'linux' ? import('./hash-desktop.js') :
  nicotine.platform === 'macos' ? import('./hash-desktop.js') :
  nicotine.platform === 'windows' ? import('./hash-desktop.js') :
  Promise.reject(new Error('Unsupported hash platform: ' + nicotine.platform))
);
