// Temporary compatibility label for native runtimes built before version tracking.
// This identifies verifier availability, not a historical build count.
export const runtimeVersion = nicotine.runtimeVersion ||
  (typeof nicotine.verifyBundle === 'function' ? '0.1.7' : '0.1.6');
