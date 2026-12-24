import {createHash} from './modules/crypto.js';

// Automatic initialization shim for ssh2 1.17.0's bundled Emscripten module.
// This is NOT a WebAssembly engine or a Poly1305 implementation. Callers must
// exclude chacha20-poly1305@openssh.com from SSH algorithm negotiation.
const moduleHash = 'e43ac7cd96599ab0d877b65158ebba07f289dcbf3e4eb4592240c4bf27527bd9';
const unavailable = () => { throw Error('SSH2 Poly1305 is disabled; select a supported AES cipher'); };

export function installDisabledPoly1305() {
  globalThis.WebAssembly = {
    RuntimeError: class RuntimeError extends Error {},
    async instantiate(bytes) {
      if (createHash('sha256').update(bytes).digest('hex') !== moduleHash)
        throw Error('WebAssembly is unavailable: this shim only recognizes SSH2 1.17.0 Poly1305');
      let allocated = false;
      return {instance: {exports: {
        b: {buffer: new ArrayBuffer(65536), grow: unavailable},
        c() {}, // Emscripten constructor; no cryptographic work.
        d: unavailable, // poly1305_auth
        e: unavailable, f: unavailable, g: unavailable, // stack operations
        h(size) { // SSH2 reserves one 16-byte result during initialization.
          if (allocated || size !== 16) return unavailable();
          allocated = true;
          return 16;
        },
        i: unavailable,
        j: {get: unavailable},
      }}};
    },
  };
}
