// Nicotine ABI 0.1. No toolkit-specific behavior belongs in this file.
(() => {
  const h = globalThis.__host;
  const marker = Symbol('native argument');
  const valid = new Set(['void', 'i32', 'u32', 'i64', 'u64', 'ptr', 'str', 'f32', 'f64', 'i8', 'u8']);
  function typed(type, value) { return {[marker]:type, value}; }
  function number(type, value) {
    const storage = h.prepare(type, value);
    if (nativeProfile) {
      const totals = nativeProfile.boxes[type] ||= {created:0, uses:0, unused:0, once:0, reused:0};
      totals.created++; totals.unused++;
      nativeProfile.objects.set(storage, {totals, uses:0});
    }
    return Object.freeze(typed(type, storage));
  }
  function infer(value) {
    if (value && value[marker]) return [value[marker],value.value];
    if (value === undefined || value === null || value instanceof ArrayBuffer || h.isPointer(value)) return ['ptr',value];
    if (typeof value === 'string') return ['str',value];
    if (typeof value === 'bigint') return ['i64',value];
    if (typeof value === 'boolean') return ['i32',Number(value)];
    if (typeof value === 'number') return [h.isFloat64(value) ? 'f64' : 'i32',value];
    throw new TypeError('Unsupported native argument');
  }
  function signature(values) { return values.map(infer).map(item => item[0]); }
  const callbackFactories = new Map();
  function callbackFactory(result) {
    if (!validType(result)) throw new TypeError('Unknown native return type');
    const key = JSON.stringify(result);
    if (!callbackFactories.has(key)) {
      callbackFactories.set(key, (...examples) => {
        const handler = examples.pop();
        if (typeof handler !== 'function') throw new TypeError('Callback requires a handler');
        return h.callback(result, signature(examples), handler);
      });
    }
    return callbackFactories.get(key);
  }
  function callback(...args) {
    if (!args.length) return h.callback();
    return callbackFactory('i32')(...args);
  }
  callback.returns = callbackFactory;
  for (const type of valid) callback[type] = callbackFactory(type);
  Object.freeze(callback);
  // The proxy is a prototype, not the object the app calls. Once an own
  // method is installed, normal property lookup never visits this trap.
  function methods(resolve, defaultResult = 'i32') {
    const object = Object.create(new Proxy(Object.create(null), {
      get(_, name) {
        if (typeof name !== 'string' || name === 'then') return undefined;
        let native;
        const results = new Map();
        const explicit = new Map();
        const resolveOnce = () => native || (native = resolve(name));
        function decorate(method, result = defaultResult, fixed = null) {
          method.returns = result => {
            if (!validType(result)) throw new TypeError('Unknown native return type');
            const key = JSON.stringify([result, fixed]);
            if (!results.has(key)) results.set(key, pending(result, fixed));
            return results.get(key);
          };
          method.variadic = count => {
            if (!Number.isInteger(count) || count < 1 || count > 32) throw new TypeError('Invalid fixed argument count');
            const key = JSON.stringify([result, count]);
            if (!results.has(key)) results.set(key, pending(result, count));
            return results.get(key);
          };
          // Compatibility escape hatch. Ordinary calls need no declaration.
          method.as = (result, ...types) => {
            const key = JSON.stringify([result, types]);
            if (!explicit.has(key)) {
              const {address, prefix = []} = resolveOnce();
              explicit.set(key, makeThunk(address, result,
                [...signature(prefix), ...types], prefix, null, name));
            }
            return explicit.get(key);
          };
          // Return-type namespaces can be written on the call itself:
          // library.function['ptr'](arg). Keep the names limited and visible.
          return new Proxy(method, {get(target, property, receiver) {
            if (typeof property === 'string' && validType(property)) {
              return target.returns(property);
            }
            return Reflect.get(target, property, receiver);
          }});
        }
        function pending(result, fixed = null) {
          let installed;
          return decorate(function firstCall(...args) {
            // A reference saved before installation still forwards correctly.
            if (installed) return installed(...args);
            const {address, prefix = []} = resolveOnce();
            const types = signature([...prefix, ...args]);
            installed = decorate(makeThunk(address, result, types, prefix, fixed, name), result, fixed);
            results.set(JSON.stringify([result, fixed]), installed);
            Object.defineProperty(object, name, {value: installed, configurable: true});
            return installed(...args);
          }, result, fixed);
        }
        const first = pending(defaultResult);
        results.set(JSON.stringify([defaultResult, null]), first);
        Object.defineProperty(object, name, {value: first, configurable: true});
        return first;
      }
    }));
    return object;
  }
  // Temporary opt-in Relay census. Exact types come from binding creation, not
  // per-call inference. Reports never contain argument values or screen data.
  let nativeProfile = null;
  if (h.platform === 'linux' && /relay/i.test(h.executable)) {
    const libc = h.open('libc.so.6');
    const bind = (name, result, types) => h.bind(h.symbol(libc,name),result,types);
    const access = bind('access','i32',['str','i32']);
    if (access('/tmp/nicotine-relay-profile.enabled',0) === 0) {
      const pid = bind('getpid','i32',[])();
      const open = bind('fopen','ptr',['str','str']);
      const puts = bind('fputs','i32',['str','ptr']);
      const close = bind('fclose','i32',['ptr']);
      nativeProfile = {records:new Map(), boxes:{}, objects:new WeakMap(), started:Date.now(), next:0};
      nativeProfile.flush = () => {
        const now = Date.now();
        if (now < nativeProfile.next) return;
        nativeProfile.next = now + 5000;
        const report = {schema:1,pid,started:nativeProfile.started,at:now,
          elapsedSeconds:(now-nativeProfile.started)/1000,
          boxes:nativeProfile.boxes,bindings:[...nativeProfile.records.values()]};
        const file = open('/tmp/nicotine-relay-native-' + pid + '.json','w');
        if (!h.isNull(file)) { puts(JSON.stringify(report),file); close(file); }
      };
    }
  }
  function makeThunk(address, result, types, prefix, fixed = null, name = 'address') {
    const call = h.bind(address, result, types, fixed);
    // The caller owns ABI correctness. The thunk only unwraps and forwards;
    // it does not infer again, compare hints, or resolve another symbol.
    const forward = (...args) => call(...prefix, ...args.map(value =>
      value && value[marker] ? value.value : value));
    if (!nativeProfile) return forward;
    const key = JSON.stringify([name,result,types,fixed]);
    let record = nativeProfile.records.get(key);
    if (!record && nativeProfile.records.size < 4096) {
      record = {name,result,types,fixed,bindings:0,calls:0};
      nativeProfile.records.set(key,record);
    }
    if (!record) return forward;
    record.bindings++;
    return (...args) => {
      record.calls++;
      for (const value of args) {
        const box = value && value[marker] && nativeProfile.objects.get(value.value);
        if (!box) continue;
        box.totals.uses++;
        if (box.uses === 0) { box.totals.unused--; box.totals.once++; }
        else if (box.uses === 1) { box.totals.once--; box.totals.reused++; }
        box.uses++;
      }
      return forward(...args);
    };
  }
  function library(path) {
    let handle;
    const resolve = name => {
      if (!handle) handle = h.open(path);
      return {address: h.symbol(handle, name)};
    };
    return scoped(resolve);
  }
  function search(paths) {
    if (!Array.isArray(paths) || !paths.length) throw new TypeError('search requires native library paths');
    const handles = new Map();
    const resolve = name => {
      let lastError = '';
      for (const path of paths) {
        let handle = handles.get(path);
        try {
          if (!handle) { handle = h.open(path); handles.set(path, handle); }
          return {address: h.symbol(handle, name)};
        } catch (error) {
          lastError = String(error && error.message || error);
        }
      }
      throw new ReferenceError(`Cannot resolve native symbol ${name}; searched ${paths.join(', ')}${lastError ? ` (${lastError})` : ''}`);
    };
    return scoped(resolve);
  }
  function validType(type, depth = 0) {
    return valid.has(type) || (depth < 8 && Array.isArray(type) && type.length > 0 &&
      type.length <= 32 && type.every(field => field !== 'void' && field !== 'str' && validType(field, depth + 1)));
  }
  function platformLibraries() {
    if (h.platform === 'android') return ['libc.so', 'libm.so', 'libdl.so', 'liblog.so'];
    if (h.platform === 'windows') return ['user32.dll', 'kernel32.dll', 'gdi32.dll', 'comdlg32.dll', 'shell32.dll'];
    if (h.platform === 'ios') return ['/System/Library/Frameworks/UIKit.framework/UIKit',
      '/System/Library/Frameworks/Foundation.framework/Foundation', '/usr/lib/libobjc.A.dylib'];
    if (h.platform === 'macos') return [
      '/System/Library/Frameworks/AppKit.framework/AppKit',
      '/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation',
      '/usr/lib/libobjc.A.dylib'
    ];
    return ['libgtk-3.so.0', 'libgobject-2.0.so.0', 'libglib-2.0.so.0',
      'libgdk-3.so.0', 'libcairo.so.2', 'libX11.so.6', 'libm.so.6', 'libc.so.6'];
  }
  const system = search(platformLibraries());
  function scoped(resolve) {
    const object = methods(resolve);
    for (const type of valid) {
      Object.defineProperty(object, type, {
        configurable: true,
        get() {
          const namespace = methods(resolve, type);
          Object.defineProperty(object, type, {value: namespace});
          return namespace;
        }
      });
    }
    return object;
  }
  // Namespace and function traps disappear from the property lookup path
  // after installation. Explicit numeric boxes already contain native bytes.
  const native = system;
  Object.defineProperties(native, {
    search: {value: search}, library: {value: library}, system: {value: system}
  });
  let objectiveC, messageAddress, objectiveCRuntime;
  function objc(receiver) {
    if (h.platform !== 'macos' && h.platform !== 'ios') throw new Error('Objective-C messaging requires an Apple platform');
    if (!objectiveC) {
      objectiveC = h.open('/usr/lib/libobjc.A.dylib');
      objectiveCRuntime = library('/usr/lib/libobjc.A.dylib');
    }
    if (!messageAddress) messageAddress = h.symbol(objectiveC, 'objc_msgSend');
    return scoped(selector => ({
      address: messageAddress,
      prefix: [receiver, objectiveCRuntime.sel_registerName.returns('ptr')(selector)]
    }));
  }
  globalThis.native = native;
  globalThis.Native = Object.freeze({
    library, search, objc, callback,
    profileFlush: nativeProfile ? nativeProfile.flush : null,
    function: address => methods(() => ({address})).call,
    isNull:p=>p === null || h.isNull(p),
    buffer:n=>new ArrayBuffer(n), ref:b=>typed('ptr',b),
    address:h.address, pointer:h.pointer, pointerSize:h.pointerSize,
    struct:(fields, buffer)=>{
      if (!Array.isArray(fields) || !validType(fields)) throw new TypeError('Invalid structure fields');
      return typed(JSON.parse(JSON.stringify(fields)), buffer);
    },
    i8:v=>number('i8',v), u8:v=>number('u8',v),
    i32:v=>number('i32',v), u32:v=>number('u32',v),
    f32:v=>number('f32',v), f64:v=>number('f64',v),
    i64:v=>number('i64',v), u64:v=>number('u64',v),
    pump:h.pump,
    asyncContextGet:h.asyncContextGet, asyncContextSet:h.asyncContextSet
  });
  function skip(...platforms) {
    if (!platforms.length || platforms.some(platform => typeof platform !== 'string'))
      throw new TypeError('skip requires one or more platform names');
    return platforms.includes(h.platform);
  }
  // The native host inflates the archive and executes its first file. Everything
  // below describes source storage and paths; QuickJS still compiles the modules.
  const BOOTSTRAP = '@nicotine/bootstrap.js';
  const MANIFEST = '@nicotine/bundle.json';
  const MAX_FILE = 16 * 1024 * 1024;
  let application;
  // The node applet installs this after BusyBox has loaded. Ordinary bundles
  // leave it null, and their resolve/source path is unchanged.
  let modulePolicy = null;
  function setModulePolicy(policy) {
    if (policy !== null && (policy === undefined || typeof policy !== 'object'))
      throw new TypeError('Module policy must be an object or null');
    modulePolicy = policy;
  }
  const decode = (buffer, offset = 0, length = buffer.byteLength - offset) => h.text(buffer, offset, length);
  function safePath(name) {
    return typeof name === 'string' && name.length && !/[\\:\0]/.test(name) &&
      name.split('/').every(part => part && part !== '.' && part !== '..');
  }
  function normalize(base, name) {
    let path = name.startsWith('.') ? base.replace(/[^/]*$/, '') + name : name;
    path = path.replaceAll('\\', '/');
    const absolute = path.startsWith('/'), parts = [];
    for (const part of path.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
      else if (part !== '..' || !absolute) parts.push(part);
    }
    return (absolute ? '/' : '') + parts.join('/');
  }
  function scanRecords(buffer, digest) {
    const view = new DataView(buffer), files = Object.create(null);
    let position = 0, directory;
    while (position < buffer.byteLength) {
      if (buffer.byteLength - position < 8) throw Error('Truncated file record');
      const contentLength = view.getUint32(position, true);
      const metadataLength = view.getUint32(position + 4, true);
      const start = position + 8, end = start + contentLength;
      if (metadataLength > contentLength || end > buffer.byteLength) throw Error('Invalid file record lengths');
      const metadata = JSON.parse(decode(buffer, start, metadataLength));
      const {name, ...attributes} = metadata;
      if (!safePath(name) || Object.hasOwn(files, name)) throw Error('Unsafe or duplicate record path');
      if (position === 0 && name !== BOOTSTRAP) throw Error('First record must be the bootstrap');
      const offset = start + metadataLength, length = contentLength - metadataLength;
      files[name] = {...attributes, offset, length};
      if (name === MANIFEST) directory = JSON.parse(decode(buffer, offset, length));
      position = end;
    }
    if (!directory || directory.format !== 5 || directory.abi !== '0.1' || !Object.hasOwn(files, directory.entry))
      throw Error('Missing bundle entry or unsupported ABI');
    directory.files = files;
    directory.source_sha256 = digest;
    return directory;
  }
  const sourceIO = library(h.platform === 'windows' ? 'ucrtbase.dll' :
    (h.platform === 'macos' || h.platform === 'ios') ? '/usr/lib/libSystem.B.dylib' : h.platform === 'android' ? 'libc.so' : 'libc.so.6');
  function diskBytes(path) {
    const io = sourceIO;
    const wide = text => {
      const bytes = new Uint16Array(text.length + 1);
      for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
      return bytes.buffer;
    };
    const windows = h.platform === 'windows';
    const file = windows ? io.ptr._wfopen(wide(path), wide('rb')) : io.ptr.fopen(path, 'rb');
    if (file === null) throw Error(`Cannot read ${path}`);
    try {
      const seek = origin => windows ? io._fseeki64(file, 0n, origin) : io.fseek(file, 0n, origin);
      if (seek(2)) throw Error(`Cannot seek ${path}`);
      const size = Number(windows ? io.i64._ftelli64(file) : io.i64.ftell(file));
      if (size < 0 || size > 128 * 1024 * 1024 || seek(0)) throw Error(`Invalid or oversized source: ${path}`);
      const bytes = new ArrayBuffer(size);
      if (Number(io.u64.fread(bytes, 1n, BigInt(size), file)) !== size) throw Error(`Incomplete read: ${path}`);
      return bytes;
    } finally { io.fclose(file); }
  }
  function unpack(bytes) {
    if (bytes.byteLength < 24) return null;
    const magic = decode(bytes, bytes.byteLength - 8, 8), view = new DataView(bytes);
    if (magic === 'NICOPK05') {
      const footer = bytes.byteLength - 56;
      if (footer < 0) throw Error('Truncated bundle footer');
      const stored = Number(view.getBigUint64(footer, true));
      const expanded = Number(view.getBigUint64(footer + 8, true));
      if (!Number.isSafeInteger(stored) || !Number.isSafeInteger(expanded) || stored >= footer || expanded < 8)
        throw Error('Invalid bundle sizes');
      if (!h.verifyBundle(bytes)) throw Error('Bundle signature verification failed');
      const buffer = h.inflate(bytes.slice(footer - stored, footer), expanded);
      const digest = Array.from(new Uint8Array(bytes, footer + 16, 32), byte => byte.toString(16).padStart(2, '0')).join('');
      return {buffer, directory: scanRecords(buffer, digest)};
    }
    // Older source packages remain readable without retaining an indexed C loader.
    if (!/^NICOPK0[1-4]$/.test(magic)) return null;
    const version = Number(magic.at(-1)), footer = bytes.byteLength - (version === 4 ? 32 : 24);
    if (footer < 0) throw Error('Truncated bundle footer');
    const size = Number(view.getBigUint64(footer, true));
    const metadataSize = Number(view.getBigUint64(footer + 8, true));
    if (size > MAX_FILE || metadataSize > MAX_FILE || size + metadataSize >= footer) throw Error('Invalid bundle sizes');
    let directory, buffer;
    if (version === 4) {
      const expanded = Number(view.getBigUint64(footer + 16, true));
      const start = footer - size - metadataSize;
      const codec = view.getUint8(start - 1), stored = bytes.slice(start, start + metadataSize);
      if (codec !== 1 && (codec !== 0 || expanded !== metadataSize)) throw Error('Invalid directory compression');
      const metadata = codec === 1 ? h.inflate(stored, expanded) : stored;
      directory = JSON.parse(decode(metadata));
      buffer = bytes.slice(footer - size, footer);
    } else {
      directory = JSON.parse(decode(bytes, footer - metadataSize, metadataSize));
      buffer = bytes.slice(footer - metadataSize - size, footer - metadataSize);
    }
    if (version === 1) directory = {...directory, entry: 'main.js', files: {'main.js': {offset: 0, length: buffer.byteLength}}};
    return {buffer, directory};
  }
  function openApplication(path, expanded, digest, platform, main) {
    let store;
    if (expanded !== null) store = {buffer: expanded, directory: scanRecords(expanded, digest)};
    else {
      const bytes = diskBytes(path);
      store = unpack(bytes);
      if (!store) {
        let directory = {};
        for (const sidecar of [path.replace(/[^/\\]*$/, 'resource.json'), path.replace(/\.(m?js)$/, '.json')]) {
          if (sidecar === path) continue;
          let metadata;
          try { metadata = diskBytes(sidecar); } catch (_) { continue; }
          directory = JSON.parse(decode(metadata)); break;
        }
        store = {directory, source: decode(bytes)};
      }
    }
    const packaged = !!store.buffer;
    if (main && packaged && store.directory.kind === 'source' &&
        store.directory.platform !== 'universal' && store.directory.platform !== h.platform) {
      throw Error(`This app bundle targets ${store.directory.platform}; this runtime runs on ${h.platform}. Use the ${h.platform} or universal package.`);
    }
    const entry = normalize('', packaged ? store.directory.entry : path);
    const imports = store.directory.imports;
    function resolve(base, name) {
      if (modulePolicy && typeof modulePolicy.resolve === 'function') {
        const decided = modulePolicy.resolve(base, name);
        if (typeof decided === 'string') return decided;
      }
      let target = name;
      const scope = !name.startsWith('.') || base.replace(/[^/]*$/, '') === entry.replace(/[^/]*$/, '');
      if (scope && imports && Object.hasOwn(imports, name)) {
        const mapping = imports[name];
        target = typeof mapping === 'string' ? mapping : mapping[platform] || name;
        if (target !== name) base = entry;
      }
      const result = normalize(base, target);
      if (packaged && !safePath(result)) throw Error(`Invalid bundled path: ${result}`);
      return result;
    }
    function bytes(name) {
      if (!packaged) return diskBytes(name);
      const item = store.directory.files[name];
      if (!item || !Number.isSafeInteger(item.offset) || !Number.isSafeInteger(item.length) ||
          item.offset < 0 || item.length < 0 || item.offset + item.length > store.buffer.byteLength)
        throw Error(`Cannot load module '${name}'`);
      const value = store.buffer.slice(item.offset, item.offset + item.length);
      if (!item.compression) return value;
      if (item.compression !== 'zlib') throw Error('Unsupported file compression');
      return h.inflate(value, item.expanded_length);
    }
    function moduleURL(name) {
      if (typeof name !== 'string' || !name) return 'nicotine-bundle:';
      const colon = name.indexOf(':');
      const drive = colon === 1 && /[A-Za-z]/.test(name[0]);
      if (colon > 0 && !drive) return name;
      const path = name.replaceAll('\\', '/');
      const encode = text => text.split('/').map((part, index) =>
        index === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part)).join('/');
      if (/^[A-Za-z]:\//.test(path)) return 'file:///' + encode(path);
      if (path.startsWith('/')) return 'file://' + encode(path);
      return 'nicotine-bundle:' + name;
    }
    function directoryOf(path) {
      const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
      if (slash <= 0) return slash === 0 ? path.slice(0, 1) : '.';
      const parent = path.slice(0, slash);
      return /^[A-Za-z]:$/.test(parent) ? parent + path[slash] : parent;
    }
    function decorate(meta, name) {
      const url = moduleURL(name);
      const filesystem = url.startsWith('file:');
      meta.url = url;
      if (filesystem) {
        let path = decodeURIComponent(url.slice('file://'.length));
        if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
        meta.filename = path;
        meta.dirname = directoryOf(path);
      }
      meta.main = modulePolicy && typeof modulePolicy.isMain === 'function' ? !!modulePolicy.isMain(name) : name === entry;
      meta.resolve = specifier => moduleURL(resolve(name, specifier));
      if (modulePolicy && typeof modulePolicy.decorate === 'function') modulePolicy.decorate(meta, name);
    }
    function source(name) {
      if (modulePolicy && typeof modulePolicy.source === 'function') {
        const text = modulePolicy.source(name);
        if (typeof text === 'string') return text;
      }
      if (!packaged && name === entry) return store.source;
      if (packaged) {
        const item = store.directory.files[name];
        if (item && !item.compression) return decode(store.buffer, item.offset, item.length);
      }
      try { return decode(bytes(name)); }
      catch (error) { throw Error(`Cannot load module '${name}': ${error.message}`); }
    }
    const opened = {entry, resolve, source, bytes, decorate, directory: store.directory, packaged,
      path: packaged ? h.absolute(path) : path,
      module: packaged || !!imports || entry.endsWith('.mjs')};
    if (main) {
      application = opened;
      // A replacement process resumes the selected app without replaying its
      // launcher. This is process continuation, not command-line option parsing.
      const resume = takeResume();
      if (resume) {
        if (resume.path !== h.invocation) {
          setResume(resume); // The selected app's fresh context consumes it.
          h.run(resume.path, h.args);
          return {...opened, source: () => ''};
        }
        backgrounded = resume.backgrounded === true;
      }
      if (windows) {
        const metadata = packaged
          ? store.directory.components?.[entry.replace(/[^/]+$/, 'resource.json')] || {}
          : store.directory;
        const mode = store.directory.interface || metadata.interface || (metadata.title ? 'gui' : 'console');
        if (backgrounded && mode === 'gui') startupMode = 'gui';
        else startup(mode === 'gui' ? 'deferred' : mode); // The app parses foreground/background policy first.
      }
      // Packaged components may declare a startup module. Keep the actual app
      // entry in application metadata; the startup module imports it when ready.
      // Update policy remains ordinary, reviewable shared application source.
      if (packaged && store.directory.startup) {
        const startupEntry = store.directory.startup;
        if (!safePath(startupEntry) || !store.directory.files[startupEntry])
          throw Error('Invalid application startup module');
        return {...opened, entry: startupEntry, module: true};
      }
    }
    return opened;
  }
  function isInstalledBundle(path) {
    if (path === h.executable) return true;
    // App bundles keep the companion in Resources, linked beside the engine.
    try { return path === h.absolute(h.executable + '.nic'); }
    catch (_) { return false; }
  }
  globalThis.nicotine = Object.freeze({runtimeVersion:h.runtimeVersion, engineVersion:h.engineVersion, run:h.run, modules:h.modules, abi:'0.1', platform:h.platform, args:h.args,
    isInstalledBundle,
    executable:h.executable, argv0:h.argv0, invocation:h.invocation,
    get backgrounded() { return backgrounded; },
    get entry() { return application.packaged ? application.path : application.entry; },
    get packaged() { return application.packaged; },
    get bundlePath() { return application.packaged ? application.path : null; },
    // A restart may reopen this executable in a fresh context. Context changes
    // alone do not make its embedded application an external bundle.
    get externalBundle() { return application.packaged && !isInstalledBundle(application.path); },
    directory: () => application.directory, file: path => application.bytes(path), skip, startup, setModulePolicy,
    verifyBundle:h.verifyBundle,
    inflate:h.inflate, runtimeFile:h.runtimeFile, runtimeFiles:Object.freeze(h.runtimeFiles)});
  // Ordinary host services use the same bridge as applications. Library objects
  // are lazy; first use installs the native thunk, and later calls use it directly.
  const windows = h.platform === 'windows';
  const macos = h.platform === 'macos' || h.platform === 'ios';
  const libc = library(windows ? 'msvcrt.dll' : macos ? '/usr/lib/libSystem.B.dylib' : h.platform === 'android' ? 'libc.so' : 'libc.so.6');
  const kernel = windows ? library('kernel32.dll') : null;
  const wide = text => {
    const buffer = new Uint16Array(text.length + 1);
    for (let i = 0; i < text.length; i++) buffer[i] = text.charCodeAt(i);
    return buffer.buffer;
  };
  let startupMode, backgrounded = false;
  const resumeVariable = 'NICOTINE_RESUME';
  function setResume(value) {
    const text = value === null ? null : JSON.stringify(value);
    const ok = windows ? kernel.SetEnvironmentVariableW(wide(resumeVariable), text === null ? null : wide(text))
      : text === null ? libc.unsetenv(resumeVariable) === 0 : libc.setenv(resumeVariable, text, 1) === 0;
    if (!ok) throw Error('Cannot set process continuation');
  }
  function takeResume() {
    let text;
    if (windows) {
      const buffer = new Uint16Array(32768);
      const length = kernel.GetEnvironmentVariableW(wide(resumeVariable), buffer.buffer, buffer.length);
      if (length >= buffer.length) throw Error('Oversized process continuation');
      text = String.fromCharCode(...buffer.subarray(0, length));
    } else text = libc.str.getenv(resumeVariable);
    if (!text) return null;
    setResume(null);
    const resume = JSON.parse(text);
    if (resume.executable !== h.executable || typeof resume.path !== 'string')
      throw Error('Invalid process continuation');
    return resume;
  }
  function consoleProcesses() {
    return kernel.GetConsoleProcessList(new ArrayBuffer(4), 1);
  }
  function redirectedStreams() {
    const mode = new Uint32Array(1);
    return [-10, -11, -12].map(id => {
      const handle = kernel.ptr.GetStdHandle(id);
      // Include NUL and other character devices, but not a terminal handle.
      return kernel.GetFileType(handle) && !kernel.GetConsoleMode(handle, mode.buffer) ? handle : null;
    });
  }
  function restoreStreams(streams) {
    streams.forEach((handle, fd) => {
      if (handle !== null) kernel.SetStdHandle(-10 - fd, handle);
    });
  }
  function startConsole(allocate = true) {
    const streams = redirectedStreams();
    if (!consoleProcesses()) {
      const result = new Uint32Array(1);
      let status;
      try {
        if (allocate) status = kernel.AllocConsoleWithOptions(null, result.buffer);
        else kernel.AttachConsole(-1);
      }
      catch (error) {
        if (!(error instanceof ReferenceError)) throw error;
        // The symbol is absent before Windows 11 24H2. An older console
        // executable normally already has a console; explicit detached or
        // redirected launches may have none, and must remain windowless.
        kernel.AttachConsole(-1);
      }
      if (status !== undefined && status < 0) throw Error('Cannot initialize Windows console');
      restoreStreams(streams);
    }
    // The CRT initialized before deferred console allocation. Repair only
    // missing descriptors, so native diagnostics and legacy _write calls work
    // too. Duplicate handles because CRT descriptors own what they close.
    for (let fd = 0; fd < 3; fd++) {
      const previous = libc.i64._get_osfhandle(fd);
      if (previous >= 0n && kernel.GetFileType(Native.pointer(previous))) continue;
      const handle = kernel.ptr.GetStdHandle(-10 - fd);
      if (!kernel.GetFileType(handle)) continue;
      const copy = new BigUint64Array(1);
      if (!kernel.DuplicateHandle(-1n, handle, -1n, copy.buffer, 0, false, 2))
        throw Error('Cannot initialize console stream');
      const descriptor = libc._open_osfhandle(copy[0], 0x4000); // _O_TEXT
      if (descriptor < 0) { kernel.CloseHandle(Native.pointer(copy[0])); throw Error('Cannot open console stream'); }
      if (descriptor !== fd) {
        const status = libc._dup2(descriptor, fd);
        libc._close(descriptor);
        if (status) throw Error('Cannot assign console stream');
      }
    }
  }
  function startGui() {
    const streams = redirectedStreams();
    // Attaching to an existing parent console cannot create a window. On older
    // Windows the process may instead own an automatically allocated console.
    if (!consoleProcesses()) kernel.AttachConsole(-1);
    const sharedConsole = consoleProcesses() > 1;
    kernel.FreeConsole();
    restoreStreams(streams);
    // A caller collecting output must retain ordinary waiting/error behavior.
    // An interactive shell waits on our console-subsystem process even after
    // FreeConsole, so replace it with a detached child and let this one exit.
    if (!sharedConsole || streams.some(handle => handle !== null)) return;
    const quote = value => '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
    const command = wide([h.argv0, ...h.args].map(quote).join(' '));
    const info = new ArrayBuffer(104), process = new BigUint64Array(3);
    new DataView(info).setUint32(0, 104, true); // STARTUPINFOW, supported 64-bit Windows
    setResume({executable: h.executable, path: h.invocation, backgrounded: true});
    let created;
    try {
      created = kernel.CreateProcessW(wide(h.executable), command, null, null, false,
        8, null, null, info, process.buffer); // DETACHED_PROCESS; inherit cwd/environment
    } finally {
      setResume(null);
    }
    if (!created) { startConsole(false); throw Error('Cannot start detached app'); }
    kernel.CloseHandle(Native.pointer(process[0]));
    kernel.CloseHandle(Native.pointer(process[1]));
    // The child cannot reattach to us: we freed the console before creating it.
    kernel.void.ExitProcess(0);
  }
  function startup(mode) {
    if (!['console', 'gui', 'deferred'].includes(mode)) throw Error('Unknown application interface: ' + mode);
    if (!windows || mode === startupMode) return;
    if (mode === 'deferred') { startConsole(false); return; }
    if (mode === 'console') startConsole();
    else startGui();
    startupMode = mode;
  }
  const clockBuffer = new BigInt64Array(windows ? 1 : 2);
  let clockFrequency;
  function now() {
    if (windows) {
      if (clockFrequency === undefined) {
        if (!kernel.QueryPerformanceFrequency(clockBuffer.buffer) || clockBuffer[0] <= 0n)
          throw Error('Cannot read monotonic clock frequency');
        clockFrequency = Number(clockBuffer[0]);
      }
      if (!kernel.QueryPerformanceCounter(clockBuffer.buffer)) throw Error('Cannot read monotonic clock');
      return Number(clockBuffer[0]) * 1000 / clockFrequency;
    }
    // Supported POSIX targets are 64-bit: timespec contains two signed longs.
    const CLOCK_MONOTONIC = macos ? 6 : 1;
    if (libc.clock_gettime(CLOCK_MONOTONIC, clockBuffer.buffer) !== 0)
      throw Error('Cannot read monotonic clock');
    return Number(clockBuffer[0]) * 1000 + Number(clockBuffer[1]) / 1e6;
  }

  function writeText(text) {
    // Match the former fputs behavior: embedded NUL ends this argument.
    const nul = text.indexOf('\0');
    if (nul !== -1) text = text.slice(0, nul);
    if (!text.length) return;
    if (windows) {
      const handle = kernel.ptr.GetStdHandle(-11); // STD_OUTPUT_HANDLE
      const mode = new Uint32Array(1);
      if (kernel.GetConsoleMode(handle, mode.buffer)) {
        // A real Windows terminal needs UTF-16, independent of its code page.
        text = text.replace(/\n/g, '\r\n');
        let offset = 0;
        const written = new Uint32Array(1);
        while (offset < text.length) {
          const chunk = text.slice(offset, offset + 16384);
          const wide = new Uint16Array(chunk.length);
          for (let i = 0; i < chunk.length; i++) wide[i] = chunk.charCodeAt(i);
          if (!kernel.WriteConsoleW(handle, wide.buffer, wide.length, written.buffer, null) || !written[0]) return;
          offset += written[0];
        }
        return;
      }
    }
    // Native string marshalling already supplies QuickJS's UTF-8 encoding,
    // including its existing treatment of unmatched surrogate code points.
    const length = Number(libc.u64.strlen(text));
    const bytes = new ArrayBuffer(length);
    libc.void.memcpy(bytes, text, BigInt(length));
    let offset = 0;
    while (offset < length) {
      const remaining = offset ? bytes.slice(offset) : bytes;
      // _write preserves the Windows CRT's text-mode newline translation.
      const count = windows ? libc._write(1, remaining, remaining.byteLength)
        : Number(libc.i64.write(1, remaining, BigInt(remaining.byteLength)));
      if (count < 0 && !windows) {
        const error = macos ? libc.ptr.__error() : h.platform === 'android' ? libc.ptr.__errno() : libc.ptr.__errno_location();
        const code = new Int32Array(1);
        // Separate return namespace keeps this pointer-source thunk distinct
        // from the string-source memcpy above.
        libc.ptr.memcpy(code.buffer, error, 4n);
        if (code[0] === 4) continue; // EINTR: retry interrupted output.
      }
      // Like the old console, failed output (including no console) is silent.
      if (count <= 0) return;
      offset += count;
    }
  }
  function print(...args) {
    if (h.platform === 'android') {
      library('liblog.so').__android_log_write(4, 'Nicotine', args.map(value => `${value}`).join(' '));
      return;
    }
    for (let i = 0; i < args.length; i++) {
      // Template conversion uses the string hint and rejects Symbols, matching
      // JS_ToCString. Convert before writing the separator in case it throws.
      const text = `${args[i]}`;
      if (i) writeText(' ');
      writeText(text);
    }
    writeText('\n');
  }
  globalThis.performance = Object.freeze({now});
  globalThis.console = Object.freeze({log:print, error:print});
  delete globalThis.__host;
  return openApplication;
})();
