// Most commands only use the console. Load the readiness loop when a command uses it.
export async function runNetworkCommand(command, args, io) {
  const { run } = await import('./run.js');
  return run(command, args, io);
}
