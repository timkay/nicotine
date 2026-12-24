// Command always supplies its console adapter. Most commands never need a loop.
export async function runNetworkCommand(command, args, io) {
  const { run } = await import('./run.js');
  return run(command, args, io);
}
