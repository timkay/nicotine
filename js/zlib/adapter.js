export const {backend} = await (
  nicotine.platform === 'linux' ? import('./posix.js') :
  nicotine.platform === 'macos' ? import('./posix.js') :
  import('./portable.js')
);
