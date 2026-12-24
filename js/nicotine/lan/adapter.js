export const { interfaces } = await (
  nicotine.platform === 'linux' ? import('./interfaces-posix.js') :
  nicotine.platform === 'macos' ? import('./interfaces-posix.js') :
  nicotine.platform === 'windows' ? import('./interfaces-windows.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
