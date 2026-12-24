let io;

export function bind(value) { io = value; }

export function host() {
  if (!io) throw new Error('node host is not bound');
  return io;
}
