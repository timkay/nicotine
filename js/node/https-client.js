import { connect } from './tls-socket.js';
import { ClientRequest, requestOptions } from './http-client.js';

export function request(input, options, callback, defaultAgent) {
  const parsed = requestOptions(input, options, callback, 'https:');
  if (parsed.options.agent === undefined) parsed.options.agent = defaultAgent;
  return new ClientRequest({...parsed.options, servername: parsed.options.servername || parsed.options.host}, parsed.callback, connect);
}
export function get(...args) { const req = request(...args); req.end(); return req; }
