export const { windowLogin, startupArguments } = await (
  nicotine.platform === 'linux' ? import('./startup-linux.js') :
  nicotine.platform === 'macos' ? import('./startup-macos.js') :
  nicotine.platform === 'windows' ? import('./startup-windows.js') :
  import('./startup-mobile.js')
);
