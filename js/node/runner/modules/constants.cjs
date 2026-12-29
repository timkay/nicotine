'use strict';
// Legacy node:constants surface, composed from the implemented modern APIs.
// Unsupported native flags are absent, never guessed from another OS.
const { constants: filesystem } = require('node:fs');
const { constants: operatingSystem } = require('node:os');

module.exports = {...operatingSystem.errno, ...filesystem};
