import { PollLoop } from './poll-loop.js';
import { Adapter } from './adapter/adapter.js';

export class NetworkLoop extends PollLoop {
  constructor(io = new Adapter()) { super(io); }
}

let shared;
export function networkLoop() { return shared ||= new NetworkLoop(); }
