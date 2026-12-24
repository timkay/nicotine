// Windows requires each backslash preceding a quote or closing delimiter to be escaped.
function quotedArgument(value) {
  if (value.includes('\0')) throw Error('NUL in process argument');
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

export function quoteArgument(value) {
  // Leave plain words bare for programs that parse command text themselves.
  if (value && !/[^A-Za-z0-9_.:/\\-]/.test(value)) return value;
  return quotedArgument(value);
}

export function windowsCommandLine(args) {
  return args.map(quotedArgument).join(' ');
}
