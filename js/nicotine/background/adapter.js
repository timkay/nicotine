export const { Adapter } = await (
  nicotine.platform === 'ios' ? import('../ios/unavailable.js') :
  nicotine.platform === 'android' ? import('./android.js') :
  nicotine.platform === 'linux' ? import('./posix.js') :
  nicotine.platform === 'macos' ? import('./posix.js') :
  nicotine.platform === 'windows' ? import('./win.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
