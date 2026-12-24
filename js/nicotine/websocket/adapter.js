export const { SocketEvents } = await (
  nicotine.platform === 'linux' ? import('./socket-events-linux.js') :
  nicotine.platform === 'ios' ? import('./socket-events-ios.js') :
  nicotine.platform === 'macos' ? import('./socket-events-mac.js') :
  nicotine.platform === 'windows' ? import('./socket-events-win.js') :
  nicotine.platform === 'android' ? import('./socket-events-android.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
