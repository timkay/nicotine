import { applicationDirectory, applicationMetadata } from './application-context.js';
// App versions are independent of the engine ABI. Keep the revision as text;
// it does not have to fit a fixed-width integer.
export function appMetadata() {
  return applicationMetadata(applicationDirectory());
}

export function appVersion() { return appMetadata()?.version || '0.1.0'; }
