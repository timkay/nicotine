export class NodeError extends Error {
  constructor(code, message) {
    super(code + ': ' + message);
    this.code = code;
  }
}

export function notImplemented(name) {
  throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', name + ' is not implemented');
}
