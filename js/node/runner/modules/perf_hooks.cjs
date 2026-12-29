'use strict';
// The runtime already provides the native monotonic performance.now() clock.
const performance = globalThis.performance;
module.exports = {performance};
