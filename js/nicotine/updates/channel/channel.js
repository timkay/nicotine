export const { mobileChannel } = await (
  nicotine.platform === 'android' ? import('./channel-android.js') :
  nicotine.platform === 'ios' ? import('./channel-ios.js') :
  nicotine.platform === 'linux' ? import('./channel-none.js') :
  nicotine.platform === 'macos' ? import('./channel-none.js') :
  nicotine.platform === 'windows' ? import('./channel-none.js') :
  Promise.reject(new Error('Unsupported update channel platform: ' + nicotine.platform))
);
