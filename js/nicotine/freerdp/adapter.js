export const {platform} = await (
  nicotine.platform === 'linux' ? import('./linux.js') :
  nicotine.platform === 'macos' ? import('./mac.js') :
  nicotine.platform === 'windows' ? import('./unsupported.js') :
  nicotine.platform === 'android' ? import('./unsupported.js') :
  nicotine.platform === 'ios' ? import('./unsupported.js') :
  Promise.reject(new Error('Unsupported RDP platform: ' + nicotine.platform))
);
