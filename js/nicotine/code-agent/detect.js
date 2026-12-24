import {Storage} from '../storage.js';
import {wide} from '../text.js';

const COMMANDS = {
  codex:{name:'Codex', windows:['codex.exe','codex.cmd','codex.bat'], unix:['codex']},
  grok:{name:'Grok', windows:['grok.exe','grok.cmd','grok.bat'], unix:['grok']},
};

function executable(io, storage, directory, name, windows) {
  const path = directory.replace(/^"|"$/g,'').replace(/[\\/]$/,'') + '/' + name;
  if (windows) {
    const attributes = storage.kernel.u32.GetFileAttributesW(wide(path));
    return attributes !== 0xffffffff && !(attributes & 16) ? path : '';
  }
  if (io.libc.access(path,1) !== 0) return '';
  const folder = io.libc.ptr.opendir(path);
  if (!Native.isNull(folder)) { io.libc.closedir(folder); return ''; }
  return path;
}

// Detect installed CLIs without executing them, reading credentials, or using
// a shell. Desktop launchers often have a shorter PATH than terminal shells.
// Codex remains the default program when both are present.
export function detectCodeAgent(io) {
  if (['android','ios'].includes(nicotine.platform)) {
    const unsupported = {status:'unsupported'};
    return {name:'Codex', status:'unsupported', agents:{codex:{...unsupported}, grok:{...unsupported}}};
  }
  const storage = new Storage(), windows = nicotine.platform === 'windows';
  const home = storage.environment(windows ? 'USERPROFILE' : 'HOME');
  const directories = storage.environment('PATH').split(windows ? ';' : ':').filter(Boolean);
  if (windows) directories.push(home + '/.grok/bin', storage.environment('APPDATA') + '/npm', home + '/.local/bin');
  else directories.push(home + '/.grok/bin', home + '/.local/bin', home + '/.npm-global/bin', '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  const found = {};
  for (const directory of [...new Set(directories)].slice(0,256)) {
    for (const [kind, command] of Object.entries(COMMANDS)) {
      if (found[kind]) continue;
      for (const name of windows ? command.windows : command.unix) {
        const path = executable(io, storage, directory, name, windows);
        if (path) { found[kind] = path; break; }
      }
    }
  }
  const agents = Object.fromEntries(Object.entries(COMMANDS).map(([kind, command]) => [kind,
    found[kind] ? {name:command.name, status:'installed', path:found[kind]} : {name:command.name, status:'not-found'}]));
  const chosen = agents.codex.path ? agents.codex : agents.grok.path ? agents.grok : {name:'Codex', status:'not-found'};
  return {name:chosen.name, status:chosen.path ? 'installed' : chosen.status, path:chosen.path, agents};
}
