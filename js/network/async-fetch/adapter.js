export const { FetchAdapter } = await (
  nicotine.platform === 'android' ? import('./android/adapter.js') :
  nicotine.platform === 'ios' ? import('./socket.js') :
  nicotine.platform === 'linux' ? import('./socket.js') :
  nicotine.platform === 'macos' ? import('./socket.js') :
  nicotine.platform === 'windows' ? import('./socket.js') :
  Promise.reject(new Error('Unsupported fetch platform: ' + nicotine.platform))
);
