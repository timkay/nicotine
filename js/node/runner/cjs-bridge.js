// ESM import of CommonJS snapshots named exports when this wrapper is built.
// `default` stays the live module.exports object.
const slots = new Map();

export function putCjs(id, value) { slots.set(id, value); }

export function takeCjs(id) {
  if (!slots.has(id)) throw new Error('Missing CommonJS exports: ' + id);
  return slots.get(id);
}
