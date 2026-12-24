// Decimal strings preserve revision counters larger than JavaScript integers.
export function compareVersions(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return null;
  if (!/^\d+(\.\d+)+$/.test(left) || !/^\d+(\.\d+)+$/.test(right)) return null;
  const a = left.split('.'), b = right.split('.');
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = BigInt(a[i] || '0'), y = BigInt(b[i] || '0');
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

