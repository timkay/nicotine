import { safeFullAppPath } from './archive.js';

// The caller has already verified the staged generation. Move each top-level
// asset out of the way before installing its replacement; the executable is
// always last. Record each operation before changing files so a process crash
// can be rolled back on the next updater launch. The filesystem adapter also
// synchronizes the journal and directories at transaction boundaries.
export function inPlacePlan(executable, files) {
  if (!safeFullAppPath(executable) || executable.includes('/')) throw Error('Invalid installed executable name');
  if (!Array.isArray(files) || !files.length || !files.some(file => file.name === executable))
    throw Error('Missing update executable');
  const roots = new Set();
  for (const file of files) {
    if (!safeFullAppPath(file.name)) throw Error('Invalid update file path');
    const root = file.name.split('/')[0];
    if (root !== executable) roots.add(root);
  }
  return [...roots].sort().concat(executable);
}

// adapter.exists/rename are confined to already-validated top-level names.
// The adapter writes a journal outside the installed app directory.
export function installInPlace(adapter, items) {
  if (!items.length) throw Error('No update files to install');
  const journal = {items:items.map((name, index) => ({name, executable:index === items.length - 1, hadOriginal:false, phase:'pending'}))};
  adapter.save(journal);
  try {
    for (const item of journal.items) {
      item.hadOriginal = adapter.exists('installed', item.name);
      item.phase = 'backup-pending'; adapter.save(journal);
      if (item.hadOriginal) {
        if (item.executable) adapter.link('installed', 'backup', item.name);
        else adapter.rename('installed', 'backup', item.name);
      }
      item.phase = 'install-pending'; adapter.save(journal);
      adapter.rename('staged', 'installed', item.name);
      item.phase = 'installed'; adapter.save(journal);
    }
    journal.complete = true; adapter.save(journal);
    return journal;
  } catch (error) {
    try { rollbackInPlace(adapter, journal); }
    catch (rollback) { throw Error(error.message + '; rollback failed: ' + rollback.message); }
    try { adapter.clear(); }
    catch (cleanup) { throw Error(error.message + '; cleanup failed: ' + cleanup.message); }
    throw error;
  }
}

// The existence checks handle a crash between an atomic rename and its next
// journal write. Do not delete backups until startup has acknowledged success.
export function rollbackInPlace(adapter, journal) {
  if (!Array.isArray(journal?.items) || !journal.items.length || journal.items.length > 4096)
    throw Error('Invalid in-place update journal');
  const names = new Set();
  for (const [index, item] of journal.items.entries()) {
    if (!safeFullAppPath(item?.name) || item.name.includes('/') || names.has(item.name) ||
        typeof item.hadOriginal !== 'boolean' || item.executable !== (index === journal.items.length - 1) ||
        !['pending','backup-pending','install-pending','installed','rolled-back'].includes(item.phase))
      throw Error('Invalid in-place update journal entry');
    names.add(item.name);
  }
  for (const item of [...journal.items].reverse()) {
    if (item.phase === 'pending' || item.phase === 'rolled-back') continue;
    if (item.hadOriginal) {
      if (adapter.exists('backup', item.name)) {
        if (!item.executable && adapter.exists('installed', item.name)) adapter.rename('installed', 'staged', item.name);
        adapter.rename('backup', 'installed', item.name);
      } else if (!adapter.exists('installed', item.name)) {
        throw Error('Cannot restore ' + item.name + ': both the installed item and its backup are missing');
      }
    } else if (item.phase !== 'backup-pending' && adapter.exists('installed', item.name)) {
      adapter.rename('installed', 'staged', item.name);
    }
    item.phase = 'rolled-back'; adapter.save(journal);
  }
  journal.complete = false; journal.rolledBack = true; adapter.save(journal);
}
