export const {Descriptors, openConstants, fileHost} = await (
  nicotine.platform === 'windows' ? import('./windows.js') :
  nicotine.platform === 'linux' ? import('./posix.js') :
  nicotine.platform === 'macos' ? import('./posix.js') :
  Promise.reject(new Error('Unsupported descriptor platform: ' + nicotine.platform))
);
