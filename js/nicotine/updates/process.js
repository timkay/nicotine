export const { UpdateProcess } = await (
  nicotine.platform === 'android' ? import('./process-mobile.js') :
  nicotine.platform === 'ios' ? import('./process-ios.js') :
  nicotine.platform === 'linux' ? import('./process-desktop.js') :
  nicotine.platform === 'macos' ? import('./process-desktop.js') :
  nicotine.platform === 'windows' ? import('./process-desktop.js') :
  Promise.reject(new Error('Unsupported update platform: ' + nicotine.platform))
);
