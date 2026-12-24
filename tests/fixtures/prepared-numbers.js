// Runs unchanged against the Linux, Windows, or macOS ABI fixture.
const library = Native.library(nicotine.args[0]);
let conversions = 0;
const input = {valueOf() { conversions++; return 0.1; }};
const box = Native.f32(input);
if (conversions !== 1) throw Error('conversion must happen at construction');
input.valueOf = () => { throw Error('value converted again'); };
const floats = library.f32;
if (floats.echo_f32(box) !== Math.fround(0.1)) throw Error('float32 rounding');
const installed = floats.echo_f32;
Object.setPrototypeOf(floats, new Proxy({}, {get() { throw Error('native lookup repeated'); }}));
for (let index = 0; index < 100; index++) {
  if (floats.echo_f32(box) !== Math.fround(0.1) || floats.echo_f32 !== installed)
    throw Error('prepared value or cached thunk changed');
}
for (const value of [-0.0, Infinity, -Infinity, NaN]) {
  if (!Object.is(floats.echo_f32(Native.f32(value)), value)) throw Error('float32 special value');
}
// Allocate enough temporary wrappers to exercise native-box reclamation while
// retaining a box that must remain usable throughout.
for (let index = 0; index < 30000; index++) Native.f32(index);
if (floats.echo_f32(box) !== Math.fround(0.1)) throw Error('live box lost its storage');

const fixture = Native.library(nicotine.args[0]);
const values = Array.from({length: 10}, (_, index) => Native.f32(index + 1));
if (fixture.f32.sum_floats(...values) !== 55.0) throw Error('float register/stack arguments');
if (fixture.f32.sum_floats(...values.reverse()) !== 55.0) throw Error('cached float stack call');
if (fixture.f64.add_double(Native.f64(1.25), Native.f64(2.5)) !== 3.75) throw Error('prepared f64');
if (fixture.i8.echo_i8(Native.i8(-128)) !== -128) throw Error('prepared i8');
if (fixture.u8.echo_u8(Native.u8(255)) !== 255) throw Error('prepared u8');
if (fixture.i32.echo_u32(Native.i32(-2147483648)) !== -2147483648) throw Error('prepared i32');
if (fixture.u32.echo_u32(Native.u32(0xffffffff)) !== 0xffffffff) throw Error('prepared u32');
if (fixture.i64.echo_u64(Native.i64(-(2n ** 63n))) !== -(2n ** 63n)) throw Error('prepared i64');
if (fixture.u64.echo_u64(Native.u64(0xffffffffffffffffn)) !== 0xffffffffffffffffn)
  throw Error('prepared u64');
if (fixture.u64.echo_u64(42n) !== 42n) throw Error('ordinary value after native box');
const callback = Native.callback.f32(Native.f32(0.0), value => value + 0.5);
if (fixture.f32.call_float_callback(callback, Native.f32(1.25)) !== 1.75)
  throw Error('float32 callback');
console.log('prepared native numbers passed');
