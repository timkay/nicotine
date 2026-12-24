import { errorMessage } from './error-description.js';

export class MissingPackageError extends Error {
  constructor(name, packages, detail = '') {
    if (!packages.length || !packages.every(value => /^[a-z0-9][a-z0-9+.-]*$/.test(value))) {
      throw new TypeError('Invalid package names');
    }
    const command = `sudo apt install ${packages.join(' ')}`;
    super(`A required package is missing: ${name}\n\nInstall it with its web engine:\n${command}\n\nInstall the packages, then click Restart.${detail ? '\n\n' + detail : ''}`);
    this.command = command;
    this.packages = packages;
  }
}

export class RestartComputerError extends Error {}

// Error reporting must work before a drawing surface or web engine exists.
export class ErrorWindow {
  constructor(adapter, title, error) {
    this.adapter = adapter;
    this.title = `${title} — Error`;
    this.message = errorMessage(error);
    this.restartComputer = error instanceof RestartComputerError;
    this.command = error instanceof MissingPackageError ? error.command : '';
    this.packages = error instanceof MissingPackageError ? error.packages : [];
  }

  show(owner) {
    this.owner = owner;
    try { this.adapter.showError(this); }
    catch (error) {
      // A missing display or dialog backend must not replace the app's failure.
      console.error(`Could not display error window: ${errorMessage(error)}`);
    }
  }
}
