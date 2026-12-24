#!/usr/bin/env python3
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]
DEFAULT_RUNTIME = ROOT / ('.cache/development-macos/nicotine' if sys.platform == 'darwin'
                          else '.cache/development-windows/nicotine.exe' if sys.platform == 'win32'
                          else '.cache/development-linux/nicotine')
RUNTIME = Path(os.environ.get('NICOTINE_RUNTIME', DEFAULT_RUNTIME)).resolve()
EXPECTED_PLATFORM = {'darwin': 'macos', 'win32': 'windows'}.get(sys.platform, 'linux')
PACKAGE=ROOT/'tools/package.py'

class RuntimeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp=tempfile.TemporaryDirectory();cls.directory=Path(cls.temp.name)
        cls.fixture=cls.directory/'fixture.so'
        subprocess.run([os.environ.get('CC', 'cc'), '-shared', '-fPIC',
                        str(ROOT/'tests/native_fixture.c'), '-o', str(cls.fixture)], check=True)
    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()
    def script(self,code,ok=True):
        source=self.directory/'test.js';source.write_text(code)
        p=subprocess.run([str(RUNTIME),str(source)],text=True,capture_output=True,timeout=10)
        if ok:self.assertEqual(p.returncode,0,p.stderr)
        else:self.assertNotEqual(p.returncode,0,p.stdout)
        return p
    def test_core_and_monotonic(self):
        p=self.script("if(JSON.parse('{\"n\":42}').n!==42 || !/sensor/.test('sensor'))throw Error('core');"
                      "if(performance.now()>performance.now())throw Error('time');"
                      "if(typeof fetch !== 'undefined')throw Error('runtime fetch');"
                      "console.log(nicotine.platform)")
        self.assertEqual(p.stdout.strip(), EXPECTED_PLATFORM)

    def test_number_remainder(self):
        self.script("""
          const cases = [
            [5.5, 2, 1.5], [-5.5, 2, -1.5], [-4.0, 2, -0], [-4, 2, -0],
            [5, 0, NaN], [Infinity, 2, NaN], [4.5, Infinity, 4.5],
            [1e300, 3, 0], [Number.MIN_VALUE, 2, Number.MIN_VALUE],
          ];
          for (const [left, right, expected] of cases) {
            if (!Object.is(left % right, expected)) throw Error(`${left} % ${right}`);
          }
          const date = new Date(Date.UTC(2024, -1, 1));
          if (date.toISOString() !== '2023-12-01T00:00:00.000Z') throw Error('negative month');
        """)

    def test_application_platform_skip(self):
        self.script("if (nicotine.skip('never')) throw Error('false skip');"
                     "if (!nicotine.skip(nicotine.platform)) throw Error('platform skip');"
                     "let rejected=false; try { nicotine.skip(); } catch (error) { rejected=error instanceof TypeError; }"
                     "if (!rejected) throw Error('empty skip accepted');")
    def test_binding_types_buffers_and_cache(self):
        self.script(f"""const lib=Native.library({json.dumps(str(self.fixture))});
          if(lib.fixture_abi!==lib.fixture_abi || lib.fixture_abi()!==1)throw Error('cache');
          if(lib.echo_u64.as('u64','u64')(18446744073709551615n)!==18446744073709551615n)throw Error('u64');
          if(lib.add_double.returns('f64')(Native.f64(1.5),Native.f64(2.25))!==3.75)throw Error('double');
          const b=Native.buffer(4);lib.write_u32.as('void','ptr','u32')(b,0xffffffff);
          if(new DataView(b).getUint32(0,true)!==0xffffffff)throw Error('buffer');
        """)

    def test_type_namespace_and_library_search(self):
        self.script(f"""const all= native.search([{json.dumps(str(self.fixture))}]);
          if(all.fixture_abi()!==1)throw Error('searched default result');
          if(all.u64.echo_u64(18446744073709551615n)!==18446744073709551615n)throw Error('left type');
          if(native.search([{json.dumps(str(self.fixture))}]).u64.echo_u64(9n)!==9n)throw Error('repeat search');
        """)
    def test_prepared_native_numbers(self):
        probe = ROOT / 'tests/fixtures/prepared-numbers.js'
        result = subprocess.run([str(RUNTIME), str(probe), str(self.fixture)],
                                text=True, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('prepared native numbers passed', result.stdout)
    def test_callback_factory(self):
        probe = ROOT / 'tests/fixtures/callback-factory.js'
        result = subprocess.run([str(RUNTIME), str(probe), str(self.fixture)],
                                text=True, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('callback factories passed', result.stdout)

    def test_variadic_arguments_and_cached_forwarding(self):
        self.script(f"""
          const lib = Native.library({json.dumps(str(self.fixture))});
          const pointer = new Int32Array([5]);
          const call = lib.variadic_numbers.variadic(1).returns('f64');
          if (call(3, 7, 1.5, pointer.buffer) !== 16.5) throw Error('variadic ABI');
          if (lib.f64.variadic_numbers.variadic(1)(3, 7, 1.5, pointer.buffer) !== 16.5)
            throw Error('variadic return namespace');
          const installed = lib.variadic_numbers;
          if (installed !== installed.variadic(1)) throw Error('variadic thunk not cached');
          Object.setPrototypeOf(lib, new Proxy({{}}, {{get() {{throw Error('lookup after first call');}}}}));
          if (call(4, 8, 2.5, pointer.buffer) !== 19.5) throw Error('variadic forwarding');
        """)
    def test_unsigned_arguments_use_existing_integer_bits(self):
        self.script(f"""
          const fixture = {json.dumps(str(self.fixture))};
          const library = Native.library(fixture);
          if (library.u32.echo_u32(125) !== 125) throw Error('plain uint32 argument');
          if (library.u64.echo_u64(125n) !== 125n) throw Error('plain uint64 argument');
          if (Native.library(fixture).u64.echo_u64(0xffffffffffffffffn) !== 0xffffffffffffffffn)
            throw Error('uint64 bits on first call');
          if (Native.library(fixture).u32.echo_u32(Native.u32(0xffffffff)) !== 0xffffffff)
            throw Error('high-bit uint32 needs explicit width');
          if (library.i64.echo_u64(0xffffffffffffffffn) !== -1n)
            throw Error('return signedness must still be honored');
        """)
    def test_bigint_pointer_arguments_on_64_bit_hosts(self):
        self.script(f"""
          if (Native.pointerSize === 8) {{
            const library = Native.library({json.dumps(str(self.fixture))});
            // Start with an empty numeric handle, then use the installed thunk.
            const cases = [
              [0n, 0n],
              [-1n, 0xffffffffffffffffn],
              [-2n, 0xfffffffffffffffen],
              [32512n, 32512n],
              [0xffffffff80000001n, 0xffffffff80000001n],
              [101n, 101n],
              [102n, 102n],
            ];
            for (const [value, expected] of cases) {{
              const actual = library.u64.pointer_bits(value);
              if (actual !== expected)
                throw Error(`numeric handle ${{value}}: expected ${{expected}}, got ${{actual}}`);
            }}
          }}
        """)
    def test_float_literals_forward_through_helpers(self):
        self.script(f"""
          const fixture = {json.dumps(str(self.fixture))};
          function forward(library, count, x, y) {{
            return library.f64.mixed_numbers(count, x, y);
          }}
          const cases = [
            [2, 125.0, 0.0, 21250],
            [0x2, -125.0, +0.0, 18750],
            [2, 1e3, 1E-3, 30000.001],
            [2, 1_000.0, 5., 30005],
            [2, 125.0 + 0.0, 10 / 2.0, 21255],
            [2, 125.0 * 1, 5.0 - 5, 21250],
          ];
          // Each library is fresh so every case exercises first-call inference.
          for (const [count, x, y, expected] of cases) {{
            if (forward(Native.library(fixture), count, x, y) !== expected) throw Error('literal ABI');
          }}
          const negativeZero = Native.library(fixture).f64.add_double(-0.0, -0.0);
          if (!Object.is(negativeZero, -0)) throw Error('negative zero');
          const nativeResult = Native.library(fixture).f64.add_double(100.0, 25.0);
          if (forward(Native.library(fixture), 2, nativeResult, 0.0) !== 21250) throw Error('native result type');
          const field = {{value: 125.0}};
          function defaultArgument(value = 0.0) {{ return value; }}
          if (forward(Native.library(fixture), 2, field.value, defaultArgument()) !== 21250) throw Error('stored type');
          if (125.0 !== 125 || typeof 125.0 !== 'number' || !Number.isInteger(125.0)) throw Error('JS semantics');
        """)
    def test_method_installation_bypasses_missing_handler_and_inference(self):
        bootstrap=(ROOT/'js/bootstrap.js').read_text()
        self.script("""
          let resolutions=0, definitions=0, calls=0, inferences=0;
          const host={platform:'linux',args:[],pointerSize:8,
            open:()=>({}), symbol:()=>{resolutions++;return {};},
            isPointer:()=>{inferences++;return false;},
            isFloat64:()=>false,
            bind:(address,result,types)=>{
              definitions++;
              if(result!=='i32' || types.join(',')!=='i32')throw Error('wrong signature');
              return value=>{calls++;return value+1;};
            }};
          globalThis.__host=host;
        """+bootstrap+"""
          const library=Native.library('fixture');
          const first=library.increment;
          if(resolutions || definitions)throw Error('resolved before first call');
          if(first(41)!==42)throw Error('first call');
          const installed=library.increment;
          if(first===installed || !Object.hasOwn(library,'increment'))throw Error('not installed');
          host.symbol=host.bind=host.isPointer=host.isFloat64=()=>{throw Error('slow path after installation');};
          Object.setPrototypeOf(library,new Proxy({}, {get(){throw Error('missing handler called');}}));
          if(library.increment(9)!==10 || first(2)!==3)throw Error('installed call');
          if(resolutions!==1 || definitions!==1 || calls!==3 || inferences!==1)throw Error('wrong counts');
        """)
    def test_structures_and_pointer_fields(self):
        self.script(f"""const lib=Native.library({json.dumps(str(self.fixture))});
          const Point=['f64','f64'];
          const point=new Float64Array([10,20]).buffer;
          const first=lib.offset_point;
          const shifted=lib.offset_point.returns(Point)(Native.struct(Point,point),Native.f64(2));
          if(first===lib.offset_point)throw Error('method not installed');
          if(new Float64Array(shifted).join(',')!=='12,18')throw Error('struct return');
          if(new Float64Array(lib.offset_point(point,3)).join(',')!=='13,17')throw Error('fixed signature');
          const rect=new Float64Array([1,2,3,4]).buffer;
          if(lib.rectangle_area.returns('f64')(Native.struct([Point,Point],rect))!==12)throw Error('nested');
          const callback=Native.callback.returns(Point)(Native.struct(Point, new ArrayBuffer(16)),buffer=>{{
            const values=new Float64Array(buffer);values[0]+=5;return buffer;
          }});
          const result=lib.call_point_callback.returns(Point)(callback,Native.struct(Point,point));
          if(new Float64Array(result).join(',')!=='15,20')throw Error('struct callback');
          const tagged=Native.buffer(16),view=new DataView(tagged);
          view.setUint8(0,7);view.setFloat64(8,1.25,true);
          const changed=new DataView(lib.update_tagged.returns(['u8','f64'])(Native.struct(['u8','f64'],tagged)));
          if(changed.getUint8(0)!==8 || changed.getFloat64(8,true)!==2.5)throw Error('struct alignment');
          if(lib.echo_i8.returns('i8')(Native.i8(-42))!==-42)throw Error('signed byte');
          if(lib.echo_u8.returns('u8')(Native.u8(255))!==255)throw Error('unsigned byte');
          const output=Native.buffer(4);
          lib.write_u32.returns('void')(Native.pointer(Native.address(output)),Native.u32(123));
          if(new DataView(output).getUint32(0,true)!==123)throw Error('pointer field');
          if(!Native.isNull(Native.pointer(0n)) || Native.address(null)!==0n)throw Error('null');
        """)
    def test_namespace_thunk_only_unwraps_and_forwards(self):
        bootstrap = (ROOT / 'js/bootstrap.js').read_text()
        self.script("""
          let bindings = 0;
          const host = {platform:'linux', args:[], pointerSize:8,
            open:()=>({}), symbol:()=>({}), isPointer:()=>false,
            prepare:(type, value)=>value,
            isFloat64:()=>true,
            bind:(address, result, types)=>{
              bindings++;
              if (result !== 'f64' || types.join(',') !== 'f64,f64') throw Error('signature');
              return (left, right)=>left + right;
            }};
          globalThis.__host = host;
        """ + bootstrap + """
          const namespace = native.f64;
          if (namespace !== native.f64) throw Error('namespace not cached');
          const first = namespace.add;
          if (bindings !== 0) throw Error('eager binding');
          if (namespace.add(1.25, 2.5) !== 3.75) throw Error('fractional inference');
          host.open = host.symbol = host.bind = host.isPointer = host.isFloat64 = ()=>{throw Error('slow path');};
          Object.setPrototypeOf(namespace, new Proxy({}, {get(){throw Error('lookup trap');}}));
          Object.setPrototypeOf(native, new Proxy({}, {get(){throw Error('namespace trap');}}));
          if (native.f64.add(4, 5) !== 9 || first(2, 3) !== 5) throw Error('forwarding');
          // Mock target proves that later hints are unwrapped, not reinterpreted.
          if (namespace.add(Native.i32(2), Native.f64(3)) !== 5) throw Error('unwrapping');
          if (bindings !== 1) throw Error('rebound');
        """)
    def test_bad_structure(self):
        prefix=f"const lib=Native.library({json.dumps(str(self.fixture))});"
        p=self.script(prefix+"lib.offset_point(Native.struct(['f64','f64'],Native.buffer(8)),Native.f64(1));",False)
        self.assertIn('Structure buffer must match',p.stderr)
        self.script(prefix+"lib.fixture_abi.as(['void'])();",False)
        self.script(prefix+"const cycle=[];cycle.push(cycle);lib.fixture_abi.as(cycle)();",False)
    def test_callback(self):
        self.script(f"""const l=Native.library({json.dumps(str(self.fixture))});
        const cb=Native.callback.i32(0, x=>x+7);
        if(l.call_callback(cb,35)!==42)throw Error('callback');""")
    def test_native_function_pointer_uses_the_normal_thunk(self):
        self.script("""const callback = Native.callback.i32(0, value => value + 7);
          const call = Native.function(callback);
          if (call(35) !== 42 || call(36) !== 43) throw Error('function pointer');
          const double = Native.function(Native.callback.f64(0.0, value => value / 2)).f64;
          if (double(3.5) !== 1.75 || double(8.0) !== 4.0) throw Error('double pointer');
        """)

    def test_ios_native_block_ownership(self):
        # UIKit.block delegates allocation/copy/dispose to NicotineIOSHost.
        # A desktop C fixture cannot validate that Objective-C ownership path.
        self.skipTest('Requires UIKit iOS host; run tests/test_ios_lifecycle_native.py '
                      '--simulator BOOTED_SIMULATOR on macOS')

    def test_callback_error(self):
        p=self.script(f"""const l=Native.library({json.dumps(str(self.fixture))});
        l.call_callback(Native.callback.i32(0, ()=>{{throw Error('callback-test')}}),1);""",False)
        self.assertIn('callback-test',p.stderr)
    def test_missing_callback_uses_native_noop(self):
        self.script(f"""
          const library = Native.library({json.dumps(str(self.fixture))});
          if (library.call_ignored_callback(undefined) !== 7)
            throw Error('omitted handler');
          const noop = Native.callback();
          if (library.call_ignored_callback(noop) !== 7 ||
              library.call_ignored_callback(undefined) !== 7)
            throw Error('installed thunk must accept both callback forms');
          const address = Native.address(noop);
          if (address === 0n || address !== Native.address(Native.callback()) ||
              address !== library.u64.pointer_bits(undefined))
            throw Error('no-op must use one shared native function');
          if (library.u64.pointer_bits(null) !== 0n)
            throw Error('null must remain a null pointer');
        """)
    @unittest.skipUnless(sys.platform == 'darwin', 'ignored arguments validated against the macOS ABI')
    def test_callbacks_ignore_arguments(self):
        self.script(f"""
          const library = Native.library({json.dumps(str(self.fixture))});
          const storage = Native.buffer(4);
          const callbacks = [
            Native.callback.i32(function () {{
              if (arguments.length) throw Error('ignored arguments reached JavaScript');
              return true;
            }}),
            Native.callback.i8(() => -42),
            Native.callback.u64(() => 0xffffffffffffffffn),
            Native.callback.f64(() => 2.5),
            Native.callback.ptr(() => storage),
            Native.callback.void(() => {{}}),
          ];
          if (!library.check_ignored_callbacks(...callbacks, storage))
            throw Error('callback return values with ignored arguments');
          let value = -12345;
          const integer = Native.callback.i32(() => value);
          if (library.call_callback(integer, 99) !== -12345 ||
              library.call_callback(integer, 0) !== -12345)
            throw Error('callback ignores changing arguments');
          value = 42;
          if (library.call_callback(integer, 99) !== 42)
            throw Error('callback must run on each call');
          const Point = ['f64', 'f64'];
          const source = new Float64Array([10, 20]);
          const point = Native.callback.returns(Point)(() => source.buffer);
          const result = library.call_point_callback.returns(Point)(point, Native.struct(Point, source.buffer));
          if (new Float64Array(result).join(',') !== '10,20')
            throw Error('structure return with ignored structure argument');
        """)
    def test_missing_symbol(self):
        p=self.script(f"Native.library({json.dumps(str(self.fixture))}).no_such_symbol()",False)
        self.assertIn('Cannot resolve symbol',p.stderr)
    def test_bad_signature(self):
        self.script(f"Native.library({json.dumps(str(self.fixture))}).fixture_abi.as('unknown')()",False)
    def test_pack_extract_and_tamper(self):
        source=self.directory/'app.js';source.write_text("console.log('bundled '+nicotine.args.join(','))")
        out=self.directory/'packaged'
        development = ['--development'] if b'NICOTINE_DEVELOPMENT_RUNTIME' in RUNTIME.read_bytes() else []
        subprocess.run([sys.executable,str(PACKAGE),'pack',str(RUNTIME),str(source),str(out),*development],check=True)
        p=subprocess.run([str(out),'hello'],text=True,capture_output=True,timeout=10,check=True)
        self.assertEqual(p.stdout.strip(),'bundled hello')
        dest=self.directory/'extracted'
        subprocess.run([sys.executable,str(PACKAGE),'extract',str(out),str(dest),'--trusted-runtime',str(RUNTIME)],check=True,capture_output=True)
        self.assertEqual((dest/json.loads((dest/'resource.json').read_text())['entry']).read_bytes(),source.read_bytes())
        data=bytearray(out.read_bytes())
        source_start = len(data) - 56 - int.from_bytes(data[-56:-48], 'little')
        data[source_start]^=1
        out.write_bytes(data)
        p=subprocess.run([sys.executable,str(PACKAGE),'inspect',str(out)],capture_output=True,text=True)
        self.assertNotEqual(p.returncode,0);self.assertIn('Invalid compressed bundle',p.stderr)

if __name__=='__main__':unittest.main()
