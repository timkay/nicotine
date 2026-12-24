import { setDefaultResultOrder, getDefaultResultOrder, validateOrder, orderAddresses } from '../../dns-order.js';
export { setDefaultResultOrder, getDefaultResultOrder };
import { networkLoop } from '../../../network/loop.js';
import { register } from '../registry.js';
import * as promises from './dns-promises.js';
export { promises };

export function lookup(hostname, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  if (typeof options === 'number') options = {family: options};
  options ||= {};
  if (typeof callback !== 'function') throw new TypeError('lookup requires a callback');
  if (typeof hostname !== 'string') throw new TypeError('hostname must be a string');
  if (![undefined, 0, 4, 6].includes(options.family)) throw new TypeError('Invalid address family');
  const order = options.order !== undefined ? validateOrder(options.order)
    : options.verbatim !== undefined ? (options.verbatim ? 'verbatim' : 'ipv4first')
    : getDefaultResultOrder();
  const loop = networkLoop();
  loop.resolve(hostname).then(entries => {
    let addresses = orderAddresses(entries, order).map(entry => ({address: entry.name, family: entry.family === 2 ? 4 : 6}));
    if (options.family) addresses = addresses.filter(entry => entry.family === options.family);
    if (!addresses.length) { callback(Error('No matching address')); return; }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  }, callback);
}
const api = {lookup, promises, setDefaultResultOrder, getDefaultResultOrder};
export default api;
register('dns', api);
