export const { encodeBrotli, decodeBrotli } = await (
  nicotine.platform === 'macos' ? import('./mac.js') :
  nicotine.platform === 'linux' ? import('./libbrotli.js') :
  nicotine.platform === 'windows' ? import('./libbrotli.js') :
  nicotine.platform === 'android' ? import('./libbrotli.js') :
  nicotine.platform === 'ios' ? import('./libbrotli.js') :
  Promise.reject(new Error('Unsupported Brotli platform: ' + nicotine.platform))
);
