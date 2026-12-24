import { runInstalledApplication } from '../updates/start.js';
import { settingsArgument } from '../settings/dispatch.js';

async function openRequestedSettings() {
  if (!settingsArgument()) return false;
  await import('../settings/companion.js');
  return true;
}

await runInstalledApplication(directory => {
  const root = '../'.repeat(directory.startup.split('/').length - 1) || './';
  return import(root + directory.entry);
}, {openSettings: openRequestedSettings});
