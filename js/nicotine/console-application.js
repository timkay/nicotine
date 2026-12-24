import { errorMessage } from './error-description.js';
import { Application } from './application.js';
import { ConsoleIO } from './console-io.js';
import { optionHelp } from '../command-line/arguments.js';

export class ConsoleApplication extends Application {
  constructor(options) {
    super(options);
    this.io = options.io || new ConsoleIO();
  }

  get argumentDefinitions() {
    return {...super.argumentDefinitions, help: {help: 'Show this help', action: () => {
      this.io.print(this.title + '\n' + optionHelp(this.argumentDefinitions));
      return false;
    }}};
  }

  async start() {
    let status = 0;
    try {
      status = (await super.start()) ?? 0;
    }
    catch (error) {
      this.io.error(`${this.id}: ${errorMessage(error)}`);
      status = 1;
    }
    this.io.exit(status);
  }
}
