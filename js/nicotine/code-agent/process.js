export const {AgentProcess} = await (
  nicotine.platform === 'windows' ? import('./process-win.js') :
  nicotine.platform === 'linux' ? import('./process-posix.js') :
  nicotine.platform === 'macos' ? import('./process-posix.js') :
  nicotine.platform === 'android' ? import('./process-mobile.js') :
  nicotine.platform === 'ios' ? import('./process-mobile.js') :
  Promise.reject(new Error('Unsupported platform: ' + nicotine.platform))
);
