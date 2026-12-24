let library;
const check = result => { if (result !== 1) throw Error('Invalid elliptic-curve operation or key'); };
export function withKey(curve, privateBytes, action) {
  const api = library ||= Native.library('libcrypto.so.3');
  const key = api.ptr.EC_KEY_new_by_curve_name(api.OBJ_txt2nid(curve));
  if (Native.isNull(key)) throw Error('Cannot create elliptic-curve key');
  try {
    const group = api.ptr.EC_KEY_get0_group(key);
    if (privateBytes) {
      const scalar = api.ptr.BN_bin2bn(privateBytes, privateBytes.byteLength, null);
      const point = api.ptr.EC_POINT_new(group);
      try {
        if (Native.isNull(scalar) || Native.isNull(point)) throw Error('Cannot allocate EC key');
        check(api.EC_KEY_set_private_key(key, scalar));
        check(api.EC_POINT_mul(group, point, scalar, null, null, null));
        check(api.EC_KEY_set_public_key(key, point));
        check(api.EC_KEY_check_key(key));
      } finally {
        if (!Native.isNull(scalar)) api.void.BN_clear_free(scalar);
        if (!Native.isNull(point)) api.void.EC_POINT_free(point);
      }
    } else check(api.EC_KEY_generate_key(key));
    return action(api, key, group);
  } finally { api.void.EC_KEY_free(key); }
}
export function privateKey(curve) {
  return withKey(curve, null, (api, key) => {
    const scalar = api.ptr.EC_KEY_get0_private_key(key);
    const output = new ArrayBuffer(Math.ceil(api.BN_num_bits(scalar) / 8));
    if (api.BN_bn2bin(scalar, output) !== output.byteLength) throw Error('Cannot export private key');
    return new Uint8Array(output);
  });
}
export function publicKey(curve, secret, format) {
  return withKey(curve, secret, (api, key, group) => {
    const point = api.ptr.EC_KEY_get0_public_key(key);
    const length = api.u64.EC_POINT_point2oct(group, point, format, null, 0n, null);
    if (length < 1n || length > 256n) throw Error('Invalid public key size');
    const output = new ArrayBuffer(Number(length));
    if (api.u64.EC_POINT_point2oct(group, point, format, output, length, null) !== length) throw Error('Cannot export public key');
    return new Uint8Array(output);
  });
}
export function sharedSecret(curve, secret, peer) {
  return withKey(curve, secret, (api, key, group) => {
    const point = api.ptr.EC_POINT_new(group);
    if (Native.isNull(point)) throw Error('Cannot allocate peer point');
    try {
      check(api.EC_POINT_oct2point(group, point, peer, BigInt(peer.byteLength), null));
      if (api.EC_POINT_is_at_infinity(group, point)) throw Error('Invalid peer public key');
      check(api.EC_POINT_is_on_curve(group, point, null));
      const output = new ArrayBuffer(Math.ceil(api.EC_GROUP_get_degree(group) / 8));
      const length = api.ECDH_compute_key(output, BigInt(output.byteLength), point, key, null);
      if (length <= 0) throw Error('Cannot compute shared secret');
      return new Uint8Array(output, 0, length);
    } finally { api.void.EC_POINT_free(point); }
  });
}
