import { PollLoop } from '../../../network/poll-loop.js';

// Console programs own their event loop. Yield to promise continuations before
// each OS readiness wait; application code simply awaits network.resolve().
// poll() is the bottom-level idle wait, not a blocking DNS request.
export async function run(command, args, io, network = new PollLoop(io)) {
  let settled = false, value, failure;
  Promise.resolve().then(() => command.run(args, io, network)).then(result => {
    value = result;
    settled = true;
  }, error => {
    failure = error;
    settled = true;
  });
  while (!settled || network.active) {
    await Promise.resolve();
    if (network.active) network.poll(10);
  }
  // The command owns io, including closing it. Do not close its adapter twice.
  if (failure) throw failure;
  return value;
}
