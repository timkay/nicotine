// Ask the operating system which package channel owns the installation.
// Unknown origins deliberately do not select a website package or Store URL.
export const desktopStoreChannel = await (
  nicotine.platform === 'windows' ? import('./package-windows.js').then(({currentPackage}) => {
    const installed = currentPackage();
    return installed?.origin === 3 ? 'microsoft-store' : null;
  }) : nicotine.platform === 'macos' ? import('./macos/installer.js').then(({isStoreInstallation}) =>
    isStoreInstallation() ? 'apple-app-store' : null) : Promise.resolve(null)
);
