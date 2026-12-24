import { neighbors as readNeighbors } from './adapter.js';

export function macAddress(value) {
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(value)) return '';
  const mac = value.toLowerCase();
  return mac !== '00:00:00:00:00:00' && !(parseInt(mac.slice(0, 2), 16) & 1) ? mac : '';
}

// Local kernel evidence only: no active ARP requests or hostname resolution.
export function neighbors(network) {
  const result = readNeighbors(network);
  for (const [address, value] of result) {
    const mac = macAddress(value);
    if (mac) result.set(address, mac);
    else result.delete(address);
  }
  return result;
}
