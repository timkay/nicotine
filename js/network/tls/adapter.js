export const {createContext, createIdentity} = await (
  nicotine.platform === 'linux' ? import('./linux.js') :
  nicotine.platform === 'windows' ? import('./windows.js') :
  nicotine.platform === 'ios' ? import('./mac.js') :
  nicotine.platform === 'macos' ? import('./mac.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
