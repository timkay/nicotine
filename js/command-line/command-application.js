import { runNetworkCommand } from './network/console/dispatch.js';
import { versionLabel } from './release.js';
import { ConsoleApplication } from '../nicotine/console-application.js';

// Both multi-call BusyBox and standalone commands use this invocation contract.
export function runCommand(command, args, io, id, prefix) {
  const app = new Command(id, command, io, prefix);
  if (app.prepareArguments(args)) return app.run(app.arguments(args).remaining);
}

export class Command extends ConsoleApplication {
  constructor(id, command, io, prefix = []) {
    super({id, io: io || (command.Adapter ? new command.Adapter() : undefined)});
    this.command = command;
    this.prefix = prefix;
  }

  prepareArguments(args = nicotine.args) {
    if (args.length === 1 && args[0] === '--version') {
      nicotine.startup('console');
      this.io.print(versionLabel(this.id));
      return false;
    }
    return super.prepareArguments(args);
  }

  get argumentDefinitions() {
    return {...super.argumentDefinitions, help: false, ...this.command.argumentDefinitions};
  }

  get argumentPolicy() {
    const policy = this.command.argumentPolicy;
    return {unknown: true, ...(typeof policy === 'function' ? policy(this.io) : policy)};
  }

  invocationArguments(args) { return [...this.prefix, ...args]; }

  run(args) {
    if (this.command.helpOption !== false && args.length === 1 && args[0] === '--help') {
      this.io.print(this.command.usage + (this.argumentDefinitions.bg?.help ? '\n  --bg  Run in the background\n  --fg  Run in the foreground' : ''));
      return 0;
    }
    return this.command.networkCommand
      ? runNetworkCommand(this.command, [...args], this.io)
      : this.command.run([...args], this.io);
  }
}
