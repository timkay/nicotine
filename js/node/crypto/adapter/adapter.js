export const { Cipher, privateKey, privateScalar, publicKey, sharedSecret, signature } = await (
  nicotine.platform === 'linux' ? import('./linux.js') :
  nicotine.platform === 'macos' ? import('./mac.js') :
  nicotine.platform === 'windows' ? import('./win.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
