// Mobile sandboxes do not expose a reliable LAN neighbor table.
export function neighbors() { return new Map(); }
