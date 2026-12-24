import { host } from '../host.js';
import { register } from '../registry.js';

export function isatty(fd) {
  const io = host();
  const probe = nicotine.platform === 'windows' ? io.libc._isatty : io.libc.isatty;
  try { return probe(fd | 0) === 1; }
  catch { return false; }
}

const api = {isatty};
export default api;
register('tty', api);
