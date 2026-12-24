import { Adapter } from './adapter/adapter.js';

export function networking(io) { return new Adapter(); }

export function hostPort(value, defaultPort) {
  const match = value.match(/^\[([^\]]+)\](?::(\d+))?$|^([^:]+)(?::(\d+))?$/);
  if (!match) throw Error('Invalid host[:port]');
  const port = Number(match[2] ?? match[4] ?? defaultPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port');
  return { host: match[1] ?? match[3], port };
}
