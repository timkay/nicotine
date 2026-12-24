export const { createSettingsAdapter } = await (
  nicotine.platform === 'android' ? import('./mobile-android.js') :
  nicotine.platform === 'ios' ? import('./mobile-ios.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
