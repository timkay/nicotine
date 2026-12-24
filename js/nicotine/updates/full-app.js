export const { fullApp } = await (
  nicotine.platform === 'linux' ? import('./linux/full-app.js') :
  nicotine.platform === 'windows' ? import('./windows/full-app.js') :
  nicotine.platform === 'macos' ? import('./macos/full-app.js') :
  nicotine.platform === 'android' ? import('./full-app-unavailable.js') :
  nicotine.platform === 'ios' ? import('./full-app-unavailable.js') :
  Promise.reject(new Error('Unsupported update platform: ' + nicotine.platform))
);
