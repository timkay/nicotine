// Signature examples declare ABI types; only native code invokes the handler.
const library = Native.library(nicotine.args[0]);
const token = Native.buffer(8);
let calls = 0, evaluations = 0;
const example = () => { evaluations++; return 0n; };
const callback = Native.callback.f64(
  0, example(), Native.u64(0n), 0.0, Native.f32(0.0), null, '', Native.u32(0), 0, 0.0,
  (small, large, unsigned, real, single, pointer, text, word, tail, last) => {
    calls++;
    if (small !== -17 || large !== 5000000000n || unsigned !== 0xffffffffffffffffn ||
        word !== 0xffffffff || tail !== -29) throw Error('callback integer widths');
    if (real !== 1.25 || single !== 0.5 || last !== 2.75) throw Error('callback floating widths');
    if (Native.address(pointer) !== Native.address(token) || text !== 'callback text')
      throw Error('callback pointer or string');
    return 42.5;
  });
if (calls !== 0 || evaluations !== 1) throw Error('callback invoked during preparation');
if (Native.address(callback) === 0n) throw Error('callback native pointer');
for (let i = 0; i < 100; i++) {
  if (library.f64.call_mixed_callback(callback, token) !== 42.5) throw Error('mixed callback result');
}
if (calls !== 100 || evaluations !== 1) throw Error('callback invocation count');
const defaultResult = Native.callback(0, value => value + 1);
if (library.call_callback(defaultResult, 41) !== 42) throw Error('default callback return');
let legacyRejected = false;
try { Native.callback('i32', ['i32'], () => { throw Error('legacy handler ran'); }); }
catch (error) { legacyRejected = error instanceof TypeError; }
if (!legacyRejected) throw Error('legacy callback syntax accepted');
let missing = false;
try { Native.callback.i32(0); } catch (error) { missing = error instanceof TypeError; }
if (!missing) throw Error('missing callback handler accepted');
console.log('callback factories passed');
