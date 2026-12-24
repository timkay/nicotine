export const {fill} = await (
  nicotine.platform === 'linux' ? import('./posix.js') :
  nicotine.platform === 'android' ? import('./android.js') :
  nicotine.platform === 'macos' ? import('./apple.js') :
  nicotine.platform === 'ios' ? import('./apple.js') :
  nicotine.platform === 'windows' ? import('./windows.js') :
  Promise.reject(new Error('Unsupported secure random platform: ' + nicotine.platform))
);
