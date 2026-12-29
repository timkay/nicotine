import { launchSettings } from '../shell/adapter.js';
import { moduleFilename } from '../../module-path.js';
import { applicationCommand } from '../process.js';

// Reuse exactly this installed payload and runtime; never locate or download another app.
export function settingsArguments(section = 'overview', native = false, backend = null, owner = null) {
  const selected = ['overview', 'app', 'themes', 'updates', 'closing', 'debugging', 'report'].includes(section) ? section : 'overview';
  const arguments_ = applicationCommand();
  if (!nicotine.packaged) arguments_[1] = moduleFilename(import.meta).replace(/[^/\\]+$/, 'companion.js');
  arguments_.push('--nicotine-settings' + (native ? '-native' : '') + '=' + selected);
  if (owner) {
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(owner.id) || typeof owner.title !== 'string' ||
        !owner.title.trim() || owner.title.length > 120) throw Error('Invalid Settings owner.');
    arguments_.push('--nicotine-settings-app=' + owner.id,
      '--nicotine-settings-title=' + encodeURIComponent(owner.title.trim()));
    if (owner.windowParent) arguments_.push('--nicotine-settings-parent=' + encodeURIComponent(owner.windowParent));
    if (owner.session) arguments_.push('--nicotine-settings-session=' + owner.session);
  }
  if (native && nicotine.platform === 'linux' && backend === 'qt')
    arguments_.push('--nicotine-settings-backend=qt');
  return arguments_;
}

export function openSettings(section = 'overview', native = false, backend = null, owner = null) {
  if (['ios', 'android'].includes(nicotine.platform)) throw Error('Mobile Settings requires the current app window.');
  const arguments_ = [...settingsArguments(section, native, backend, owner), '--fg'];
  launchSettings(arguments_);
}
