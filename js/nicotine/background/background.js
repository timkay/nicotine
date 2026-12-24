import { routedArguments } from '../application-context.js';
import { Adapter } from './adapter.js';
import { Storage } from '../storage.js';

export function shouldBackground(gui) {
  if (!gui) return false;
  if (nicotine.platform === 'android' || nicotine.platform === 'ios') return false;
  // A desktop launcher owns the original process and uses its identity for
  // window activation. Detach only when a console would otherwise be held.
  return new Adapter().hasControllingTerminal();
}

export function background(args, gui) {
  args = routedArguments(args);
  const adapter = new Adapter();
  // The replacement and automatic restarts have already completed the handoff.
  // Do not start another replacement process.
  if (nicotine.backgrounded) {
    let metadata;
    try { metadata = JSON.parse(adapter.environment('NICOTINE_APP') || 'null'); } catch (_) {}
    // Publish through exec/spawn, not setenv in the running process: Linux
    // exposes the environment supplied at process creation. One new handoff
    // also establishes metadata after a restart from a build without it.
    const storage = new Storage();
    if (gui && (!storage.samePath(metadata?.path, nicotine.invocation) || !storage.samePath(metadata?.executable, nicotine.executable) || metadata?.backgrounded !== true || !Array.isArray(metadata.arguments))) {
      continueBackground(() => adapter.spawn([nicotine.argv0, ...args], gui), [nicotine.argv0, ...args]);
      adapter.exit();
    }
    if (gui && nicotine.platform === 'windows') adapter.silence();
    return;
  }
  continueBackground(() => adapter.spawn([nicotine.argv0, ...args], gui), [nicotine.argv0, ...args]);
  adapter.exit(); // Only after the OS accepts the replacement executable.
}

// Carry a completed handoff through exec/restart without detaching again.
export function continueBackground(action, args) {
  const adapter = new Adapter();
  const variable = 'NICOTINE_RESUME', previous = adapter.environment(variable);
  const appVariable = 'NICOTINE_APP', previousApp = adapter.environment(appVariable);
  const metadata = JSON.stringify({
    executable: nicotine.executable, path: new Storage().realpath(nicotine.invocation), backgrounded: true, arguments: args,
  });
  adapter.setEnvironment(variable, metadata);
  adapter.setEnvironment(appVariable, metadata);
  try { return action(); }
  finally {
    adapter.setEnvironment(variable, previous);
    adapter.setEnvironment(appVariable, previousApp);
  }
}
