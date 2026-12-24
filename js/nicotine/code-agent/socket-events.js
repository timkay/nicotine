export const {SocketEvents} = await (
  nicotine.platform === 'linux' ? import('../websocket/socket-events-linux.js') :
  nicotine.platform === 'windows' ? import('../websocket/socket-events-win.js') :
  nicotine.platform === 'android' ? import('../websocket/socket-events-android.js') :
  nicotine.platform === 'macos' ? import('../websocket/socket-events-mac.js') :
  nicotine.platform === 'ios' ? import('../websocket/socket-events-mac.js') :
  Promise.reject(new Error('Unsupported platform: ' + nicotine.platform))
);
