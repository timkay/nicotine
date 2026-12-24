export const { Adapter, systemDnsServers } = await (
  nicotine.platform === 'linux' ? import('./linux.js') :
  nicotine.platform === 'ios' ? import('./mac.js') :
  nicotine.platform === 'macos' ? import('./mac.js') :
  nicotine.platform === 'windows' ? import('./win.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
