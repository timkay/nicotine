export const {adapter} = await (
  nicotine.platform === 'linux' ? import('./linux.js') :
  nicotine.platform === 'macos' ? import('./mac.js') :
  nicotine.platform === 'windows' ? import('./win.js') :
  import('./portable.js')
);
