// Parse declared options together, so an option value is never mistaken for a flag.
// `keep` declarations describe legacy options without taking them away from the app.
export function parseArguments(args, definitions, {
  stopAtOperand = false, unknown = false, longOptions = true, deferMissingRetained = false,
} = {}) {
  const names = new Map();
  for (const [name, definition] of Object.entries(definitions)) {
    if (!definition) continue;
    const option = typeof definition === 'string' ? {value: definition} : definition === true ? {} : definition;
    for (const alias of [name, ...(option.aliases || [])]) names.set(alias, {name, ...option});
  }
  const values = Object.create(null), operands = [], remaining = [], events = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--') {
      remaining.push(...args.slice(index));
      operands.push(...args.slice(index + 1));
      break;
    }
    if (argument === '-' || !argument.startsWith('-')) {
      operands.push(argument);
      remaining.push(argument);
      if (stopAtOperand) {
        remaining.push(...args.slice(index + 1));
        operands.push(...args.slice(index + 1));
        break;
      }
      continue;
    }
    const long = argument.startsWith('--');
    if (long && !longOptions) throw Error('Unknown option: ' + argument);
    const equal = long ? argument.indexOf('=') : -1;
    const flags = long ? [argument.slice(2, equal < 0 ? undefined : equal)] : [...argument.slice(1)];
    let kept = '';
    for (let at = 0; at < flags.length; at++) {
      const name = flags[at], option = names.get(name), first = index;
      if (!option) {
        if (!unknown) throw Error('Unknown option: ' + (long ? '--' : '-') + name);
        kept += name;
        continue;
      }
      let value = true;
      if (option.value) {
        value = long ? (equal < 0 ? (option.attached ? '' : args[++index]) : argument.slice(equal + 1))
          : (flags.slice(at + 1).join('') || (option.attached ? '' : args[++index]));
        if (value === undefined) {
          if (!deferMissingRetained || !option.keep) {
            throw Error('Missing ' + option.value + ' for ' + (long ? '--' : '-') + name);
          }
          // The command owns validation and its exit status for retained options.
          kept += long ? name : flags.slice(at).join('');
          break;
        }
      } else if (long && equal >= 0) {
        throw Error('--' + name + ' does not take a value');
      }
      if (option.parse) value = option.parse(value);
      // `repeat` keeps every occurrence. Every other option keeps its last value.
      if (option.repeat) {
        if (values[option.name]) values[option.name].push(value);
        else values[option.name] = [value];
      } else values[option.name] = value;
      events.push({option, value, first, last: index, shortIndex: long ? null : at + 1});
      if (option.keep) kept += long ? name : flags.slice(at, option.value ? undefined : at + 1).join('');
      if (option.value) break;
    }
    if (kept) {
      remaining.push(long ? argument : '-' + kept);
      // A retained option also retains a separate value, including -- or --bg.
      const event = events.at(-1);
      if (event?.last === index && event.option.keep && event.last > event.first) remaining.push(args[index]);
    }
  }
  return {values, operands, remaining, events};
}

export function optionHelp(definitions) {
  return Object.entries(definitions).filter(([, option]) => option?.help).map(([name, option]) =>
    '  --' + name + (option.value ? ' ' + option.value : '') + '  ' + option.help).join('\n');
}
