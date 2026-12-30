import { runInstalledApplication } from '../nicotine/updates/start.js';
import { ConsoleApplication } from '../nicotine/console-application.js';
import { File } from '../nicotine/file.js';
import { showRequestedVersion, versionLabel } from './release.js';
import { runCommand } from './command-application.js';
import { hasApplet } from './applet-directory.js';

// Applications compose canonical public command components. This dispatcher
// handles invocation names and options without importing any applet itself.
export class MultiCallApplication extends ConsoleApplication {
  constructor({id, appletDirectory, loadCommand, nodeCommand, loadNodeCommand, coverageFile}) {
    super({id});
    this.collection = id;
    this.appletDirectory = appletDirectory;
    this.loadCommand = loadCommand;
    this.loadNodeCommand = loadNodeCommand || (nodeCommand && (() => nodeCommand));
    this.coverageFile = coverageFile;
    this.sourceRoot = nicotine.packaged ? null : nicotine.entry.replace(/\\/g, '/').replace(/apps\/[^/]+\/[^/]+$/, '');
  }

  start() {
    return runInstalledApplication(() => super.start(), {reportError: message => this.io.error(message)});
  }

  prepareArguments() { return true; }
  arguments() { return {remaining: nicotine.args}; }

  applets() {
    let names;
    if (nicotine.packaged) {
      const directory = File.directory();
      names = Object.keys(directory.components).filter(path => path.startsWith(this.appletDirectory))
        .map(path => path.slice(this.appletDirectory.length)).filter(name => /^[^/]+\/resource\.json$/.test(name))
        .map(name => name.split('/')[0])
        .filter(name => hasApplet(this.io, directory, this.appletDirectory, name));
    } else {
      const folder = this.sourceRoot + this.appletDirectory;
      names = this.io.list(folder).filter(name => hasApplet(this.io, null, folder, name));
    }
    if (this.loadNodeCommand) names.push('node');
    return names.concat(this.collection).sort();
  }

  command(name) { return name === 'node' && this.loadNodeCommand ? this.loadNodeCommand() : this.loadCommand(name); }

  hasApplet(name) {
    if (name === this.collection || name === 'node' && this.loadNodeCommand) return true;
    return nicotine.packaged
      ? hasApplet(this.io, File.directory(), this.appletDirectory, name)
      : hasApplet(this.io, null, this.sourceRoot + this.appletDirectory, name);
  }

  async run(arguments_) {
    const args = [...arguments_], leading = [];
    while (args[0] === '--bg') leading.push(args.shift());
    const invocations = [nicotine.argv0 || nicotine.executable, nicotine.invocation || nicotine.entry].map(path => {
      const name = path.split(/[\\/]/).pop().replace(/\.(run|nic|exe|js)$/i, '');
      return nicotine.platform === 'windows' ? name.toLowerCase() : name;
    });
    let name = invocations.find(name => this.hasApplet(name)) || args.shift();
    while (name === this.collection) name = args.shift();
    if (name === '--version' && args.length === 0) { this.io.print(versionLabel(this.collection)); return 0; }
    if (name === '--help' && args.length === 1 && this.hasApplet(args[0]) && args[0] !== this.collection) {
      this.io.print((await this.command(args[0])).usage);
      return 0;
    }
    if (!name || name === '--help' || name === '--list') {
      const names = this.applets();
      if (name !== '--list') this.io.print('Nicotine command-line tools\nUsage: ' + this.collection + ' COMMAND [ARGUMENTS...]\nImplemented applets:');
      this.io.print(names.join(name === '--list' ? '\n' : ', '));
      return 0;
    }
    if (name === '--coverage' && this.coverageFile) {
      const names = this.applets();
      const reference = (nicotine.packaged ? File.bundled(this.coverageFile)
        : File.open(this.sourceRoot + this.coverageFile)).text().trim().split(/\s+/);
      this.io.print(JSON.stringify({reference: 'Ubuntu BusyBox 1.37.0', compatibility: 'Partial command options; see --help COMMAND', implemented: names,
        pending: reference.filter(name => !names.includes(name))}, null, 2));
      return 0;
    }
    if (!this.hasApplet(name)) { this.io.error(this.collection + ': ' + name + ': applet not implemented'); return 127; }
    this.id = name;
    // The collection owns the release metadata, even for lazily loaded commands.
    if (!leading.length && showRequestedVersion(args, name, this.io)) return 0;
    const command = await this.command(name);
    if (command.Adapter) this.io = new command.Adapter();
    const prefix = arguments_.slice(leading.length, arguments_.length - args.length);
    return runCommand(command, [...leading, ...args], this.io, name, prefix);
  }
}
