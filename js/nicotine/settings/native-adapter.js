export const { run } = await (
  nicotine.platform === 'linux' ? import('./native-linux.js') :
  nicotine.platform === 'macos' ? import('./native-macos.js') :
  nicotine.platform === 'windows' ? import('./native-windows.js') :
  nicotine.platform === 'android' ? import('./native-unavailable.js') :
  nicotine.platform === 'ios' ? import('./native-unavailable.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
