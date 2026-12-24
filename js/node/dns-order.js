let defaultOrder = 'verbatim';
export function validateOrder(order) {
  if (!['verbatim', 'ipv4first', 'ipv6first'].includes(order)) {
    const error = new TypeError('Invalid DNS result order: ' + order);
    error.code = 'ERR_INVALID_ARG_VALUE';
    throw error;
  }
  return order;
}
export function setDefaultResultOrder(order) { defaultOrder = validateOrder(order); }
export function getDefaultResultOrder() { return defaultOrder; }
export function orderAddresses(entries, order = defaultOrder, ipv4Family = 2) {
  if (order === 'verbatim') return entries;
  const first = entry => order === 'ipv4first' ? entry.family === ipv4Family : entry.family !== ipv4Family;
  return [...entries.filter(first), ...entries.filter(entry => !first(entry))];
}
