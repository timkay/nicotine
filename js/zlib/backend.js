// Stock JavaScript and platforms without a system adapter use the portable codec.
export const backend = typeof Native === 'undefined' || typeof nicotine === 'undefined'
  ? null : (await import('./adapter.js')).backend;
