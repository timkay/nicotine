export const { runHostWatchdog } = await (
  nicotine.platform === 'linux' ? import('./host-watchdog.js') :
  nicotine.platform === 'macos' ? import('./watchdog-unavailable.js') :
  nicotine.platform === 'windows' ? import('./watchdog-unavailable.js') :
  nicotine.platform === 'android' ? import('./watchdog-unavailable.js') :
  nicotine.platform === 'ios' ? import('./watchdog-unavailable.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
