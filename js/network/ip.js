export function isIPv4(value) {
  if (typeof value !== 'string') return false;
  const parts = value.split('.');
  return parts.length === 4 && parts.every(part => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255);
}
export function isIPv6(value) {
  if (typeof value !== 'string') return false;
  const zone = value.indexOf('%');
  if (zone >= 0) {
    if (!/^[0-9a-z_.:-]+$/i.test(value.slice(zone + 1))) return false;
    value = value.slice(0, zone);
  }
  if (value.includes('.')) {
    const last = value.lastIndexOf(':');
    if (last < 0 || !isIPv4(value.slice(last + 1))) return false;
    value = value.slice(0, last + 1) + '0:0';
  }
  const halves = value.split('::');
  if (halves.length > 2) return false;
  const groups = halves.flatMap(part => part ? part.split(':') : []);
  if (!groups.every(part => /^[0-9a-f]{1,4}$/i.test(part))) return false;
  return halves.length === 2 ? groups.length < 8 : groups.length === 8;
}
export function isIP(value) { return isIPv4(value) ? 4 : isIPv6(value) ? 6 : 0; }
