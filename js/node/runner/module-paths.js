import { host } from './host.js';

let initialized = false;
let paths = [];

// Node snapshots NODE_PATH at startup and recomputes it when _initPaths is called.
export function initModulePaths() {
  const environment = host().environment('NODE_PATH') || '';
  const separator = nicotine.platform === 'windows' ? ';' : ':';
  const home = host().environment(nicotine.platform === 'windows' ? 'USERPROFILE' : 'HOME');
  paths = environment.split(separator).filter(Boolean);
  if (home) paths.push(home.replace(/[\\/]$/, '') + '/.node_modules', home.replace(/[\\/]$/, '') + '/.node_libraries');
  initialized = true;
  return paths;
}

export function modulePaths() {
  if (!initialized) initModulePaths();
  return paths;
}
