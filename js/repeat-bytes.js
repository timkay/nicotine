// The first period is already in place. Each copy doubles the initialized span.
export function repeatBytes(bytes, start, period, length) {
  for (let copied = period; copied < length; copied *= 2) {
    const count = Math.min(copied, length - copied);
    bytes.copyWithin(start + copied, start, start + count);
  }
}
