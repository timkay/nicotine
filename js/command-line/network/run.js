import { NetworkLoop } from '../../network/loop.js';
import { run as drive } from './console/run.js';

// The public driver also accepts callers that request the system network adapter.
export function run(command, args, io) {
  return drive(command, args, io, new NetworkLoop(io));
}
