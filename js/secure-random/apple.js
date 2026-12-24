export function fill(bytes) {
  const security = Native.library('/System/Library/Frameworks/Security.framework/Security');
  if (security.SecRandomCopyBytes(null, BigInt(bytes.length), bytes.buffer))
    throw Error('Cannot obtain operating-system randomness');
}
