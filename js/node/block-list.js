import { isIPv4, isIPv6 } from '../network/ip.js';

function addressValue(address, type) {
  if (type !== 'ipv4' && type !== 'ipv6') throw new TypeError('Address type must be ipv4 or ipv6');
  if (!(type === 'ipv4' ? isIPv4(address) : isIPv6(address))) throw new TypeError('Invalid IP address');
  if (type === 'ipv4') return address.split('.').reduce((value, part) => (value << 8n) | BigInt(part), 0n);
  let text = address.split('%')[0];
  if (text.includes('.')) {
    const colon = text.lastIndexOf(':');
    const tail = addressValue(text.slice(colon + 1), 'ipv4');
    text = text.slice(0, colon + 1) + (tail >> 16n).toString(16) + ':' + (tail & 65535n).toString(16);
  }
  const halves = text.split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const groups = halves.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return groups.reduce((value, group) => (value << 16n) | BigInt('0x' + group), 0n);
}

// Store numeric inclusive bounds so checks do not depend on textual IPv6 spelling.
export class BlockList {
  constructor() { this._entries = []; }
  addAddress(address, type = 'ipv4') {
    const value = addressValue(address, type);
    this._entries.unshift({type, first: value, last: value, text: `Address: ${type.toUpperCase()} ${address}`});
  }
  addRange(start, end, type = 'ipv4') {
    const first = addressValue(start, type), last = addressValue(end, type);
    if (first > last) throw new RangeError('Range start must precede range end');
    this._entries.unshift({type, first, last, text: `Range: ${type.toUpperCase()} ${start}-${end}`});
  }
  addSubnet(address, prefix, type = 'ipv4') {
    const value = addressValue(address, type), width = type === 'ipv4' ? 32 : 128;
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > width) throw new RangeError('Invalid subnet prefix');
    const shift = BigInt(width - prefix), first = (value >> shift) << shift;
    this._entries.unshift({type, first, last: first + (1n << shift) - 1n,
      text: `Subnet: ${type.toUpperCase()} ${address}/${prefix}`});
  }
  check(address, type = 'ipv4') {
    let value;
    try { value = addressValue(address, type); } catch { return false; }
    // IPv4-mapped IPv6 addresses must match IPv4 rules as well.
    const mapped = type === 'ipv6' && (value >> 32n) === 65535n;
    return this._entries.some(entry => {
      let candidate = value;
      if (entry.type !== type) {
        if (mapped && entry.type === 'ipv4') candidate &= 0xffffffffn;
        else if (type === 'ipv4' && entry.type === 'ipv6') candidate |= 65535n << 32n;
        else return false;
      }
      return candidate >= entry.first && candidate <= entry.last;
    });
  }
  get rules() { return this._entries.map(entry => entry.text); }
  static isBlockList(value) { return value instanceof BlockList; }
}
