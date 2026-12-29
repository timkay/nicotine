// Minimal DEX emitter for reflected Java callback subclasses. The emitted code
// forwards to Bridge.dispatch or saves a one-shot Binder reply for polling.
const OBJECT = 'Ljava/lang/Object;';
const STRING = 'Ljava/lang/String;';
const OBJECTS = '[Ljava/lang/Object;';
const BRIDGE = 'Lorg/nicotine/runtime/Bridge;';
const NUMBER = 'Ljava/lang/Number;';
const BOX = {
  Z:['Ljava/lang/Boolean;', 'booleanValue', 'Z'],
  B:['Ljava/lang/Byte;', 'byteValue', 'B'],
  C:['Ljava/lang/Character;', 'intValue', 'I'],
  S:['Ljava/lang/Short;', 'shortValue', 'S'],
  I:['Ljava/lang/Integer;', 'intValue', 'I'],
  J:['Ljava/lang/Long;', 'longValue', 'J'],
  F:['Ljava/lang/Float;', 'floatValue', 'F'],
  D:['Ljava/lang/Double;', 'doubleValue', 'D'],
};
const reference = type => type[0] === 'L' || type[0] === '[';
const width = type => type === 'J' || type === 'D' ? 2 : 1;
const slots = types => types.reduce((sum, type) => sum + width(type), 0);
const shorty = type => reference(type) ? 'L' : type;
const protoKey = (result, args) => result + '(' + args.join('') + ')';

class Bytes {
  constructor(length = 0) { this.data = Array(length).fill(0); }
  get length() { return this.data.length; }
  u8(value) { this.data.push(value & 255); }
  u16(value) { this.u8(value); this.u8(value >>> 8); }
  u32(value) { this.u16(value); this.u16(value >>> 16); }
  leb(value) {
    do { const next = value >>> 7; this.u8((value & 127) | (next ? 128 : 0)); value = next; } while (value);
  }
  align() { while (this.length % 4) this.u8(0); }
  patch16(at, value) { this.data[at] = value & 255; this.data[at+1] = value >>> 8 & 255; }
  patch32(at, value) { this.patch16(at, value); this.patch16(at+2, value >>> 16); }
  append(values) { for (const value of values) this.u8(value); }
}

// DEX uses modified UTF-8 for strings and stores the number of UTF-16 units.
function stringData(out, text) {
  out.leb(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c && c < 128) out.u8(c);
    else if (c < 2048) { out.u8(0xc0 | c >> 6); out.u8(0x80 | c & 63); }
    else { out.u8(0xe0 | c >> 12); out.u8(0x80 | c >> 6 & 63); out.u8(0x80 | c & 63); }
  }
  out.u8(0);
}

function instructions() {
  const code = [];
  return {
    code,
    move(destination, source, kind = 'value') {
      code.push(({value:0x02, wide:0x05, object:0x08}[kind]) | destination << 8, source);
    },
    constant(register, value) { code.push(0x13 | register << 8, value & 0xffff); },
    invoke(opcode, method, first, count) { code.push(opcode | count << 8, method, first); },
    result(register, kind = 'value') { code.push(({value:0x0a, wide:0x0b, object:0x0c}[kind]) | register << 8); },
    finish(kind = 'void', register = 0) { code.push(({void:0x0e, value:0x0f, wide:0x10, object:0x11}[kind]) | register << 8); },
  };
}

export function subclassDex({className, parent, constructors, methods, implementsType = null, asynchronous = false, mailbox = null}, sha1) {
  if (!className || !parent || !constructors.length) throw Error('Invalid subclass description');
  const strings = new Set(), types = new Set(), protos = new Map(), methodsByKey = new Map();
  function addType(value) { types.add(value); strings.add(value); }
  function addProto(result, args) {
    const key = protoKey(result, args);
    if (!protos.has(key)) {
      addType(result); args.forEach(addType);
      const short = shorty(result) + args.map(shorty).join(''); strings.add(short);
      protos.set(key, {result, args, short});
    }
    return key;
  }
  function addMethod(owner, name, result, args) {
    addType(owner); strings.add(name);
    const proto = addProto(result, args), key = owner + '|' + name + '|' + proto;
    if (!methodsByKey.has(key)) methodsByKey.set(key, {owner, name, proto, key});
    return key;
  }
  const fieldType = mailbox ? mailbox.type : 'J';
  addType(className); addType(parent); addType(fieldType); strings.add('callback');
  if (implementsType) addType(implementsType);
  const dispatch = mailbox ? null : addMethod(BRIDGE, asynchronous ? 'dispatchAsync' : 'dispatch', asynchronous ? 'V' : OBJECT, ['J', STRING, OBJECTS]);
  const generatedConstructors = [], generatedMethods = [];
  for (const constructor of constructors) {
    if (slots(constructor.args) > 240) throw Error('Java constructor has too many arguments');
    const target = addMethod(parent, '<init>', 'V', constructor.args);
    const generated = addMethod(className, '<init>', 'V', [fieldType, ...constructor.args]);
    generatedConstructors.push({...constructor, target, generated});
  }
  for (const method of methods) {
    if (asynchronous && method.result !== 'V') throw Error('Asynchronous Java callbacks must return void');
    if (slots(method.args) > 240) throw Error('Java callback has too many arguments');
    const generated = addMethod(className, method.name, method.result, method.args);
    if (mailbox) {
      generatedMethods.push({generated, ...method, emit:mailbox.prepare(addMethod)});
      continue;
    }
    const boxes = method.args.map(arg => {
      if (reference(arg)) return null;
      if (!BOX[arg]) throw Error('Unsupported Java callback argument');
      return addMethod(BOX[arg][0], 'valueOf', BOX[arg][0], [arg]);
    });
    let unbox = null;
    if (method.result !== 'V' && !reference(method.result)) {
      const entry = BOX[method.result];
      if (!entry) throw Error('Unsupported Java callback return');
      const owner = method.result === 'Z' ? entry[0] : NUMBER;
      unbox = addMethod(owner, entry[1], entry[2], []);
    }
    strings.add(method.name);
    generatedMethods.push({...method, generated, boxes, unbox});
  }
  const stringList = [...strings].sort(), stringIndex = new Map(stringList.map((v,i) => [v,i]));
  const typeList = [...types].sort((a,b) => stringIndex.get(a) - stringIndex.get(b));
  const typeIndex = new Map(typeList.map((v,i) => [v,i]));
  const compareTypes = (a,b) => {
    for (let i=0; i<Math.min(a.length,b.length); i++) {
      const difference = typeIndex.get(a[i]) - typeIndex.get(b[i]);
      if (difference) return difference;
    }
    return a.length - b.length;
  };
  const protoList = [...protos.values()].sort((a,b) => typeIndex.get(a.result) - typeIndex.get(b.result) || compareTypes(a.args,b.args));
  const protoIndex = new Map(protoList.map((p,i) => [protoKey(p.result,p.args),i]));
  const methodList = [...methodsByKey.values()].sort((a,b) => typeIndex.get(a.owner) - typeIndex.get(b.owner) ||
    stringIndex.get(a.name) - stringIndex.get(b.name) || protoIndex.get(a.proto) - protoIndex.get(b.proto));
  const methodIndex = new Map(methodList.map((m,i) => [m.key,i]));
  if (stringList.length > 65535 || typeList.length > 65535 || methodList.length > 65535)
    throw Error('Generated Java subclass is too large');

  const headerSize = 112;
  const stringOff = headerSize, typeOff = stringOff + stringList.length * 4;
  const protoOff = typeOff + typeList.length * 4, fieldOff = protoOff + protoList.length * 12;
  const methodOff = fieldOff + 8, classOff = methodOff + methodList.length * 8;
  const dataOff = classOff + 32;
  const out = new Bytes(dataOff), map = [];
  const addMap = (kind, count, offset) => { if (count) map.push({kind, count, offset}); };
  addMap(0,1,0); addMap(1,stringList.length,stringOff); addMap(2,typeList.length,typeOff);
  addMap(3,protoList.length,protoOff); addMap(4,1,fieldOff); addMap(5,methodList.length,methodOff); addMap(6,1,classOff);
  const stringDataOff = out.length;
  stringList.forEach((text,i) => { out.patch32(stringOff + 4*i, out.length); stringData(out,text); });
  addMap(0x2002,stringList.length,stringDataOff);
  const lists = new Map(), listStart = (() => {out.align(); return out.length;})();
  const signatures = implementsType ? [...protoList, {args:[implementsType]}] : protoList;
  for (const proto of signatures) {
    if (!proto.args.length) continue;
    const key = proto.args.join('|');
    if (lists.has(key)) continue;
    out.align(); lists.set(key,out.length); out.u32(proto.args.length);
    for (const arg of proto.args) out.u16(typeIndex.get(arg));
  }
  addMap(0x1001,lists.size,listStart);
  typeList.forEach((value,i) => out.patch32(typeOff + 4*i, stringIndex.get(value)));
  protoList.forEach((proto,i) => {
    const at = protoOff + i*12;
    out.patch32(at,stringIndex.get(proto.short)); out.patch32(at+4,typeIndex.get(proto.result));
    out.patch32(at+8,proto.args.length ? lists.get(proto.args.join('|')) : 0);
  });
  out.patch16(fieldOff,typeIndex.get(className)); out.patch16(fieldOff+2,typeIndex.get(fieldType));
  out.patch32(fieldOff+4,stringIndex.get('callback'));
  methodList.forEach((method,i) => {
    const at = methodOff + i*8;
    out.patch16(at,typeIndex.get(method.owner)); out.patch16(at+2,protoIndex.get(method.proto));
    out.patch32(at+4,stringIndex.get(method.name));
  });
  const codes = new Map(); out.align(); const codeStart = out.length;
  function writeCode(key, registers, inputs, outputs, code) {
    out.align(); codes.set(key,out.length);
    out.u16(registers); out.u16(inputs); out.u16(outputs); out.u16(0);
    out.u32(0); out.u32(code.length); for (const unit of code) out.u16(unit);
  }
  for (const constructor of generatedConstructors) {
    const count = slots(constructor.args), inputCount = 1 + width(fieldType) + count, scratch = Math.max(3, 1 + count);
    if (scratch + inputCount > 255) throw Error('Java constructor has too many registers');
    const p0 = scratch, token = p0 + 1, firstArg = token + width(fieldType), asm = instructions();
    asm.move(0,p0,'object');
    let source = firstArg, destination = 1;
    for (const arg of constructor.args) {
      const size = width(arg); asm.move(destination,source,reference(arg) ? 'object' : size === 2 ? 'wide' : 'value');
      source += size; destination += size;
    }
    asm.invoke(0x76,methodIndex.get(constructor.target),0,1+count); // invoke-direct/range
    asm.move(1,token,mailbox ? 'object' : 'wide');
    asm.code.push((mailbox ? 0x5b : 0x5a) | 1 << 8, 0); // iput-object or iput-wide v1, v0, callback
    asm.finish();
    writeCode(constructor.generated,scratch+inputCount,inputCount,Math.max(1+count,1),asm.code);
  }
  for (const method of generatedMethods) {
    if (method.emit) {
      const asm = instructions();
      method.emit(asm, methodIndex);
      const inputs = 1 + slots(method.args);
      writeCode(method.generated, 3 + inputs, inputs, 3, asm.code);
      continue;
    }
    const inputCount = 1 + slots(method.args), scratch = 7;
    if (scratch + inputCount > 255 || method.args.length > 32767) throw Error('Java callback has too many registers');
    const asm = instructions(), code = asm.code, p0 = scratch;
    code.push(0x53 | 3 << 8 | p0 << 12, 0); // iget-wide v3, p0, callback
    code.push(0x16 | 1 << 8, 0); // const-wide/16 v1, 0
    code.push(0x31 | 1 << 8, 3 | 1 << 8); // cmp-long v1, v3, v1
    const retiredBranch = code.length;
    code.push(0x38 | 1 << 8, 0); // if-eqz v1, retired
    asm.constant(1,method.args.length);
    code.push(0x23 | 1 << 12, typeIndex.get(OBJECTS)); // new-array v0, v1
    let source = p0 + 1;
    method.args.forEach((arg,index) => {
      asm.constant(1,index);
      if (reference(arg)) asm.move(2,source,'object');
      else { asm.invoke(0x77,methodIndex.get(method.boxes[index]),source,width(arg)); asm.result(2,'object'); }
      code.push(0x4d | 2 << 8, 0 | 1 << 8); // aput-object v2, v0, v1
      source += width(arg);
    });
    code.push(0x1a | 5 << 8, stringIndex.get(method.name));
    asm.move(6,0,'object');
    asm.invoke(0x77,methodIndex.get(dispatch),3,4);
    if (!asynchronous) asm.result(2,'object');
    if (method.result === 'V') asm.finish();
    else if (reference(method.result)) {
      code.push(0x1f | 2 << 8,typeIndex.get(method.result)); // check-cast
      asm.finish('object',2);
    } else {
      const owner = method.result === 'Z' ? BOX.Z[0] : NUMBER;
      code.push(0x1f | 2 << 8,typeIndex.get(owner));
      asm.invoke(0x74,methodIndex.get(method.unbox),2,1); // invoke-virtual/range
      const kind = width(method.result) === 2 ? 'wide' : 'value';
      asm.result(2,kind); asm.finish(kind,2);
    }
    const retired = code.length;
    if (retired - retiredBranch > 32767) throw Error('Java callback is too large');
    code[retiredBranch + 1] = retired - retiredBranch;
    if (method.result === 'V') asm.finish();
    else if (width(method.result) === 2) { code.push(0x16 | 2 << 8, 0); asm.finish('wide',2); }
    else { asm.constant(2,0); asm.finish(reference(method.result) ? 'object' : 'value',2); }
    writeCode(method.generated,scratch+inputCount,inputCount,4,code);
  }
  addMap(0x2001,codes.size,codeStart);
  const classData = out.length;
  out.leb(0); out.leb(1); out.leb(generatedConstructors.length); out.leb(generatedMethods.length);
  out.leb(0); out.leb(0x42); // private volatile callback token or reply slot
  for (const [items,access] of [[generatedConstructors,0x10001],[generatedMethods,1]]) {
    let previous = 0;
    for (const item of [...items].sort((a,b) => methodIndex.get(a.generated)-methodIndex.get(b.generated))) {
      const index = methodIndex.get(item.generated);
      out.leb(index-previous); out.leb(access); out.leb(codes.get(item.generated)); previous=index;
    }
  }
  addMap(0x2000,1,classData);
  out.align(); const mapOff=out.length; addMap(0x1000,1,mapOff);
  out.u32(map.length);
  for (const entry of map.sort((a,b)=>a.offset-b.offset)) {out.u16(entry.kind);out.u16(0);out.u32(entry.count);out.u32(entry.offset);}
  out.patch32(classOff,typeIndex.get(className)); out.patch32(classOff+4,1); out.patch32(classOff+8,typeIndex.get(parent));
  out.patch32(classOff+12,implementsType ? lists.get(implementsType) : 0); out.patch32(classOff+16,0xffffffff); out.patch32(classOff+20,0);
  out.patch32(classOff+24,classData); out.patch32(classOff+28,0);
  const magic = [0x64,0x65,0x78,0x0a,0x30,0x33,0x35,0]; magic.forEach((v,i)=>out.data[i]=v);
  out.patch32(32,out.length); out.patch32(36,headerSize); out.patch32(40,0x12345678);
  out.patch32(52,mapOff); out.patch32(56,stringList.length); out.patch32(60,stringOff);
  out.patch32(64,typeList.length); out.patch32(68,typeOff); out.patch32(72,protoList.length); out.patch32(76,protoOff);
  out.patch32(80,1); out.patch32(84,fieldOff); out.patch32(88,methodList.length); out.patch32(92,methodOff);
  out.patch32(96,1); out.patch32(100,classOff); out.patch32(104,out.length-dataOff); out.patch32(108,dataOff);
  const data=Uint8Array.from(out.data), digest=sha1(data.subarray(32));
  if (digest.length !== 20) throw Error('SHA-1 returned an invalid digest');
  data.set(digest,12);
  let a=1,b=0; for (let i=12;i<data.length;i++) {a=(a+data[i])%65521;b=(b+a)%65521;}
  new DataView(data.buffer).setUint32(8,((b<<16)|a)>>>0,true);
  return data;
}
