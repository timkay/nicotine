import * as installer from './installer.js';

// Store copies are managed by the Store and must not receive a website PKG.
export const fullApp = !installer.isStoreInstallation() && installer.isDirectInstallation() ? installer : null;
