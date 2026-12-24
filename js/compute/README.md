# Optional compute engines

Nicotine continues to run its application and native bridge in QuickJS. An app
can prepare an optional compute implementation in another engine without changing
the runtime. This component provides `ComputeEngine`, `prepareCompute`,
`QuickJSEngine`, and `JavaScriptCoreEngine`. Import only the implementations needed
by the app; there is no global engine registry or automatic download.

```js
import { prepareCompute } from '../../js/compute/engine.js';
import { QuickJSEngine } from '../../js/compute/quickjs.js';
import { JavaScriptCoreEngine } from '../../js/compute/javascriptcore.js';
import { File } from '../../js/nicotine/file.js';
import { decode } from './decode.js';

const selected = await prepareCompute({
  id: 'decode',
  implementations: {
    quickjs: {run: decode},
    javascriptcore: {
      source: new File('decode-jsc.js').text(),
      sourceURL: 'decode-jsc.js',
      entry: 'decode',
    },
  },
}, [new JavaScriptCoreEngine(), new QuickJSEngine()]);

try {
  const result = await selected.task.run(input);
  // Consume result; selected.engine identifies the chosen backend.
} finally {
  selected.task.dispose();
}
```

Declare `decode-jsc.js` in the app's `resource.json` assets. It is ordinary,
readable standalone JavaScript defining `function decode(input) { ... }`, without
ES module imports/exports. JavaScriptCore evaluates those exact asset bytes, with
the source filename attached for errors. Do not generate executable source from
input data or download code into this interface. QuickJS uses the normally
imported function; no eval or Function constructor is involved there. A complete
small example lives in `tests/fixtures/compute/`.

## Selection and lifetime

- `engine.probe(workload)` returns `available`, `compatible`, and `reason`.
  Availability concerns the engine; compatibility concerns the presence of an
  implementation for it. JavaScriptCore checks that it can create a context; it
  does not execute workload source during probing. Preparation may still fail.
- `prepareCompute(workload, engines)` tries the explicitly supplied engines in
  order. Probe or preparation failures permit trying the next engine. It returns
  `{engine, task, attempts}`; every attempted backend and failure reason remains
  visible. Failure throws an error carrying the same `attempts` information.
- `engine.prepare(workload)` prepares directly, without fallback. Implementations
  must release partially acquired resources if preparation throws.
- `task.run(input)` executes the prepared implementation. **There is no automatic
  fallback or retry during execution.** The app decides whether retry is safe.
- `task.dispose()` releases the task's resources and is safe to repeat. Further
  runs throw. Explicit disposal is required; a lost reference is not disposal.

JavaScriptCore tasks own separate contexts. Each protects its entry function and
values across native calls, releases temporary strings, and releases its context
when disposed. The host retains dynamically loaded libraries until process exit.

## Data, execution, and performance

JavaScriptCore accepts JSON data or one top-level ArrayBuffer/numeric typed array
per call. Supported typed arrays are Int8/16/32, Uint8/16/32, Uint8Clamped,
Float32/64. DataView, BigInt arrays, nested buffers, functions, and host/native
objects are outside this transfer contract. JSON output follows JSON.stringify
semantics, including omitted undefined properties and nonfinite numbers becoming
null. Workloads should return plain JSON data or a supported top-level buffer.
Promises/thenables are rejected: JavaScriptCore functions must be synchronous.

Buffers are copied into engine-owned storage and results copied back, preserving
typed-array views and offsets. A computation can safely retain its own input copy
between calls. No QuickJS-managed address is retained by JavaScriptCore.
`maxTransferBytes` defaults to 64 MiB per transfer, with conservative JSON string
capacity checks. It is not a limit on VM memory or computation time. Untrusted
programs can still exhaust memory or loop indefinitely.

The QuickJS fallback calls its function directly, without copying input/output.
The app must supply equivalent implementations and must not depend on input
mutation being reflected across engine boundaries. Numerical precision, accepted
shapes, and tolerances belong to the workload contract.

Both current engines execute on the calling thread. Preparing asynchronously
does not make computation background work. Long calculations still block that
thread; this first component does not create workers or processes. JavaScriptCore
may accelerate repeated computation through JIT, but startup, compilation, and
transfer costs can outweigh that gain. Probe reports `jit: 'unknown'`: loading
the library does not establish which compiler tiers the OS permits. Benchmark
the actual workload before preferring an engine for speed.

No Native or nicotine globals, OS callbacks, filesystem, or network APIs are
injected into the JavaScriptCore context. This is separation of functionality,
not a security boundary against engine vulnerabilities or denial of service.

## Native dependencies and platform status

All native calls use Nicotine's existing trapped, thunked, and forwarded bridge.
The native runtime is unchanged. This component loads an installed JavaScriptCore
library and uses its public C API plus memcpy from the OS C library.

| OS | JavaScriptCore provider | Validation |
| --- | --- | --- |
| Linux | First loadable JavaScriptCoreGTK 6.0, 4.1, or 4.0 library | Integration tested with 6.0 on Linux x86-64 |
| macOS | System JavaScriptCore framework | Adapter provided; not executed here |
| Windows | Explicit installed DLL path via `new JavaScriptCoreEngine({library: path})` | Adapter provided; no DLL available for execution here |

Windows has no default DLL configured. An absent/incompatible DLL allows an
explicitly supplied QuickJS fallback. All adapters currently assume Nicotine's
64-bit ABI. Android and iOS are not implemented by this component. Importing
QuickJSEngine alone does not import JavaScriptCore or its adapters. Platform
bundling prunes other OS adapters; a universal bundle retains them for selection
at startup. No library is installed, downloaded, or bundled by this component.

Public API references:
[JavaScriptCore C API](https://github.com/WebKit/WebKit/tree/main/Source/JavaScriptCore/API),
[Apple JavaScriptCore](https://developer.apple.com/documentation/javascriptcore).

## Additional engines

Subclass `ComputeEngine` with a distinct ID and implement `probe` and `prepare`.
An engine can use ordinary Nicotine native calls to a GPU, inference API, or other
installed backend. Its app-supplied workload implementation might contain a
shader, model, operation graph, or native algorithm instead of JavaScript source.
Probe must check the relevant device/API and implementation requirements;
preparation validates/compiles them and returns a task with `run` and `dispose`.
Do not report hardware as usable simply because a loader exists.

A TPU cannot substitute for an arbitrary JavaScript function. The app explicitly
supplies equivalent backend implementations and preference order. Model/shader
files, their formats, hashes, native libraries, and effects belong in the app's
review scope. GPU, TPU, and other accelerator backends are extension points,
not implemented engines in this change.

## Checks

From the repository root, with JavaScriptCoreGTK installed:

```sh
./build/linux/nicotine tests/test_compute.js
./build/linux/nicotine tests/fixtures/compute/app.js
python3 tests/test_compute_packaging.py
```

These cover selection/fallback, errors, disposal, isolated contexts, JSON,
typed-array types and offsets, retained buffer copies, transfer limits, native
execution, exact bundled source, platform pruning, and packaged execution.
