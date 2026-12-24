import * as installer from './installer.js';

// Portable Windows apps retain source-bundle updates. Native package identity
// enables the package installer only for an installed MSIX application.
// Only known developer-signed or line-of-business packages can use the direct
// MSIX flow. Store and unknown origins must not receive a website package.
export const fullApp = installer.installed && [5, 6].includes(installer.installed.origin) ? installer : null;
