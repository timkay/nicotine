// DispCallFunc invokes a COM vtable on Win64. Pointers are VT_UI8 and
// 32-bit integers are VT_I4. Callers interpret the method HRESULT.
// This helper supports only int32 and pointer/64-bit arguments and a 32-bit
// return value. It does not marshal floating-point values, VARIANT arguments,
// structures, or strings; callers prepare native storage for those themselves.
export const COINIT_APARTMENTTHREADED = 2;
export const CLSCTX_INPROC_SERVER = 1;
export const E_NOINTERFACE = -2147467262;
export const RPC_E_CHANGED_MODE = 0x80010106;
export const IUNKNOWN = '{00000000-0000-0000-c000-000000000046}';

export function comGuid(value) {
  const hex = value.replaceAll(/[{}-]/g, '');
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw Error('Cannot parse COM interface ' + value);
  const bytes = new Uint8Array(hex.match(/../g).map(part => parseInt(part, 16)));
  return new Uint8Array([bytes[3], bytes[2], bytes[1], bytes[0], bytes[5], bytes[4], bytes[7], bytes[6], ...bytes.slice(8)]).buffer;
}

export function comDispatch(automation, instance, slot, ...args) {
  const types = new Uint16Array(args.length);
  const values = args.map((value, index) => {
    const data = new ArrayBuffer(24), fields = new DataView(data);
    const integer = typeof value === 'number';
    types[index] = integer ? 3 : 21;
    fields.setUint16(0, types[index], true);
    if (integer) fields.setInt32(8, value, true);
    else fields.setBigUint64(8, value === null ? 0n : typeof value === 'bigint' ? value : Native.address(value), true);
    return data;
  });
  const addresses = new BigUint64Array(values.map(value => Native.address(value)));
  const result = new ArrayBuffer(24);
  const call = automation.DispCallFunc(instance, BigInt(slot * 8), 4, 3, args.length, types.buffer, addresses.buffer, result);
  return {call, result: new DataView(result).getInt32(8, true)};
}

// One S_OK callback for notifications that do not write outputs. The runtime's
// argument-free callback leaves the return register unset, so it is only safe
// where the caller ignores the result.
let noop = null;
export function comNoop() {
  if (!noop) noop = Native.callback.i32(() => 0);
  return noop;
}
