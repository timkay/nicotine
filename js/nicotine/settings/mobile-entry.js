export const { openMobileSettings } = await (
  nicotine.platform === 'linux' ? import('./mobile-unavailable.js') :
  nicotine.platform === 'macos' ? import('./mobile-unavailable.js') :
  nicotine.platform === 'windows' ? import('./mobile-unavailable.js') :
  nicotine.platform === 'android' ? import('./mobile.js') :
  nicotine.platform === 'ios' ? import('./mobile.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
