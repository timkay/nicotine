// Registry dependency ranges: comparisons, partial versions, wildcards, tilde,
// caret, hyphen ranges, intersections, and unions. Tags are resolved separately.
export function version(text) {
  const match = String(text).match(/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/);
  if (!match) return null;
  const numbers = match.slice(1, 4).map(Number);
  if (!numbers.every(Number.isSafeInteger)) return null;
  const pre = match[4] ? match[4].split('.') : [];
  if (pre.some(part => /^\d+$/.test(part) && part.length > 1 && part[0] === '0')) return null;
  return {numbers, pre};
}

export function compare(left, right) {
  for (let index = 0; index < 3; index++) {
    if (left.numbers[index] !== right.numbers[index]) return left.numbers[index] < right.numbers[index] ? -1 : 1;
  }
  if (!left.pre.length || !right.pre.length) return left.pre.length ? -1 : right.pre.length ? 1 : 0;
  for (let index = 0; index < Math.max(left.pre.length, right.pre.length); index++) {
    const a = left.pre[index], b = right.pre[index];
    if (a === b) continue;
    if (a === undefined || b === undefined) return a === undefined ? -1 : 1;
    const numericA = /^\d+$/.test(a), numericB = /^\d+$/.test(b);
    if (numericA !== numericB) return numericA ? -1 : 1;
    if (numericA) return BigInt(a) < BigInt(b) ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

function partial(text) {
  const match = text.match(/^[v=]?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?((?:-[\da-zA-Z.-]+)?(?:\+[\da-zA-Z.-]+)?)$/);
  if (!match) throw Error('Unsupported npm version range: ' + text);
  const parts = match.slice(1, 4);
  let count = parts.findIndex(part => part === undefined || /^[xX*]$/.test(part));
  if (count < 0) count = 3;
  if (parts.slice(count).some(part => part !== undefined && !/^[xX*]$/.test(part))) throw Error('Invalid npm version range: ' + text);
  if (match[4] && count !== 3) throw Error('Invalid partial prerelease version: ' + text);
  const value = version(parts.map((part, index) => index < count ? part : '0').join('.') + match[4]);
  if (!value) throw Error('Invalid npm version: ' + text);
  return {value, count};
}

function next(value, component) {
  const numbers = value.numbers.slice();
  numbers[component]++;
  for (let index = component + 1; index < 3; index++) numbers[index] = 0;
  return {numbers, pre: ['0'], generated: true};
}

function comparators(token) {
  const match = token.match(/^(\^|~|>=|<=|>|<|=)?(.*)$/);
  const operator = match[1] || '', {value, count} = partial(match[2] || '*');
  if (!count) return operator === '>' || operator === '<' ? [{operator: '<', value: version('0.0.0-0')}] : [];
  if (operator === '^' || operator === '~') {
    let component = count === 1 ? 0 : 1;
    if (operator === '^') component = value.numbers.findIndex(number => number !== 0);
    if (component < 0 || component >= count) component = count - 1;
    return [{operator: '>=', value}, {operator: '<', value: next(value, component)}];
  }
  if (count === 3) return [{operator: operator || '=', value}];
  if (!operator || operator === '=') return [{operator: '>=', value}, {operator: '<', value: next(value, count - 1)}];
  if (operator === '<=') return [{operator: '<', value: next(value, count - 1)}];
  if (operator === '>') return [{operator: '>=', value: {...next(value, count - 1), pre: []}}];
  return [{operator, value: operator === '<' ? {...value, pre: ['0'], generated: true} : value}];
}

export function rangeMatcher(range) {
  const groups = String(range).split('||').map(group => {
    const hyphen = group.trim().match(/^(\S+)\s+-\s+(\S+)$/);
    if (hyphen) {
      const low = partial(hyphen[1]), high = partial(hyphen[2]);
      return [
        ...(low.count ? [{operator: '>=', value: low.value}] : []),
        ...(high.count ? [{operator: high.count === 3 ? '<=' : '<', value: high.count === 3 ? high.value : next(high.value, high.count - 1)}] : []),
      ];
    }
    return group.trim().replace(/([<>]=?|[~^=])\s+/g, '$1').split(/\s+/).flatMap(comparators);
  });
  return candidate => {
    const parsed = version(candidate);
    if (!parsed) return false;
    return groups.some(group => {
      if (parsed.pre.length && !group.some(item => item.value.pre.length && !item.value.generated &&
          item.value.numbers.every((number, index) => number === parsed.numbers[index]))) return false;
      return group.every(item => {
        const order = compare(parsed, item.value);
        return item.operator === '=' ? order === 0 : item.operator === '>' ? order > 0 :
          item.operator === '>=' ? order >= 0 : item.operator === '<' ? order < 0 : order <= 0;
      });
    });
  };
}

export function selectVersion(versions, range) {
  const accepts = rangeMatcher(range);
  return Object.keys(versions).filter(accepts).sort((a, b) => compare(version(b), version(a)))[0];
}
