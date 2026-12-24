// Native event loops must run JavaScript continuations after delivering an event.
// A continuation may itself open a nested native loop.
let pumping = false;
export function pumpJobs() {
  if (pumping) return;
  pumping = true;
  try { Native.pump(); }
  finally { pumping = false; }
}
