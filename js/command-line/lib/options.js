import { parseArguments } from '../arguments.js';

// Retained declarations let framework options and legacy command options share
// the same value boundaries. Each applet owns its declarations beside its code.
export function shortOptions(booleans = '', values = '') {
  return Object.fromEntries([...booleans, ...values].map(name => [name,
    {keep: true, ...(values.includes(name) ? {value: 'VALUE'} : {})}]));
}

export function options(args, definitions) {
  const consumed = Object.fromEntries(Object.entries(definitions).map(([name, option]) => [name, {...option, keep: false}]));
  const parsed = parseArguments(args, consumed, {stopAtOperand: true});
  if (parsed.remaining[0] === '--') parsed.remaining.shift();
  args.splice(0, args.length, ...parsed.remaining);
  return parsed.values;
}
