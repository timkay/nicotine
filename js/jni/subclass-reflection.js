import {Java} from './java.js';

const classType = () => Java.type('java/lang/Class');
const arraySignature = '[Ljava/lang/Class;';

function className(reference) {
  return classType().method('getName','()Ljava/lang/String;')(reference);
}

// Class.getName uses Java names, including descriptor-like names for arrays.
export function descriptor(name) {
  const primitives = {void:'V', boolean:'Z', byte:'B', char:'C', short:'S',
    int:'I', long:'J', float:'F', double:'D'};
  if (Object.hasOwn(primitives, name)) return primitives[name];
  if (name.startsWith('[')) return name.replaceAll('.', '/');
  return 'L' + name.replaceAll('.', '/') + ';';
}

function parameterTypes(owner, receiver) {
  const array = owner.method('getParameterTypes','()[Ljava/lang/Class;')(receiver);
  try {
    const types = Java.elements(arraySignature, array);
    try { return types.map(value => descriptor(className(value))); }
    finally { for (const value of types) Java.release(value); }
  } finally { Java.release(array); }
}

// Return every accessible overload requested by the JS class. The generated
// subclass is in another package, so package-private methods cannot be used.
export function reflectSubclass(parentName, names) {
  const parent = Java.type(parentName).reference;
  const methodType = Java.type('java/lang/reflect/Method');
  const constructorType = Java.type('java/lang/reflect/Constructor');
  const flags = classType().method('getModifiers','()I')(parent);
  if (flags & 0x10) throw Error('Cannot subclass a final Java class');
  const isInterface = !!(flags & 0x200);
  const wanted = new Set(names), methods = new Map(), finalMethods = new Set();
  let current = parent, first = true;
  while (current) {
    const array = classType().method(isInterface ? 'getMethods' : 'getDeclaredMethods','()[Ljava/lang/reflect/Method;')(current);
    let entries;
    try {
      entries = Java.elements('[Ljava/lang/reflect/Method;', array);
      for (const method of entries) {
        const name = methodType.method('getName','()Ljava/lang/String;')(method);
        const modifiers = methodType.method('getModifiers','()I')(method);
        if (!wanted.has(name)) {
          if (isInterface && (modifiers & 0x400)) throw Error('Missing Java interface callback: ' + name);
          continue;
        }
        if (!(modifiers & 5) || (modifiers & 8)) continue;
        if (methodType.method('isBridge','()Z')(method) || methodType.method('isSynthetic','()Z')(method)) continue;
        const args = parameterTypes(methodType, method);
        const resultClass = methodType.method('getReturnType','()Ljava/lang/Class;')(method);
        let result;
        try { result = descriptor(className(resultClass)); } finally { Java.release(resultClass); }
        const signature = '(' + args.join('') + ')' + result;
        const key = name + signature;
        if (modifiers & 16) { finalMethods.add(key); continue; }
        if (finalMethods.has(key)) continue;
        if (!methods.has(key)) methods.set(key, {name, args, result, signature, protected:!(modifiers & 1)});
      }
    } finally {
      if (entries) for (const method of entries) Java.release(method);
      Java.release(array);
    }
    const next = classType().method('getSuperclass','()Ljava/lang/Class;')(current);
    if (!first) Java.release(current);
    first = false; current = next;
  }
  for (const name of wanted) if (![...methods.values()].some(method => method.name === name))
    throw Error('No overridable Java method named ' + name);
  if (isInterface) return {parent:'Ljava/lang/Object;', implementsType:descriptor(parentName),
    methods:[...methods.values()], constructors:[{args:[], signature:'()V'}]};
  const constructors = [];
  const array = classType().method('getDeclaredConstructors','()[Ljava/lang/reflect/Constructor;')(parent);
  let entries;
  try {
    entries = Java.elements('[Ljava/lang/reflect/Constructor;', array);
    for (const constructor of entries) {
      const modifiers = constructorType.method('getModifiers','()I')(constructor);
      if (!(modifiers & 5)) continue;
      const args = parameterTypes(constructorType, constructor);
      constructors.push({args, signature:'(' + args.join('') + ')V'});
    }
  } finally {
    if (entries) for (const constructor of entries) Java.release(constructor);
    Java.release(array);
  }
  if (!constructors.length) throw Error('Java parent has no accessible constructor');
  return {parent:descriptor(parentName), methods:[...methods.values()], constructors};
}
