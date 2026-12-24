import * as dns from './dns.js';
import { register } from '../registry.js';
import { Resolver } from '../dns-resolver.js';
export { Resolver };

export function lookup(hostname, options) {
  return new Promise((resolve, reject) => {
    dns.lookup(hostname, options, (error, address, family) => {
      if (error) reject(error);
      else resolve(Array.isArray(address) ? address : {address, family});
    });
  });
}

export const setDefaultResultOrder = dns.setDefaultResultOrder;
export const getDefaultResultOrder = dns.getDefaultResultOrder;
const api = {lookup, Resolver, setDefaultResultOrder, getDefaultResultOrder};
export default api;
register('dns/promises', api);
