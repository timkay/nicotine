export const { currentPackage } = await (
  nicotine.platform === 'windows' ? import('./package-windows.js') :
  import('./package-unmanaged.js')
);
