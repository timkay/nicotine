export const { spawn, execFileSync, inheritedIpc } = await (
  nicotine.platform === 'windows' ? import('./child_process-windows.js') :
  nicotine.platform === 'linux' ? import('./child_process-posix.js') :
  nicotine.platform === 'macos' ? import('./child_process-posix.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
