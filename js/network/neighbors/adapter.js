export const { neighbors } = await (
  nicotine.platform === 'linux' ? import('./linux.js') :
  nicotine.platform === 'macos' ? import('./macos.js') :
  nicotine.platform === 'windows' ? import('./windows.js') :
  nicotine.platform === 'android' ? import('./unavailable.js') :
  nicotine.platform === 'ios' ? import('./unavailable.js') :
  Promise.reject(new Error('Unsupported platform: ' + nicotine.platform))
);
