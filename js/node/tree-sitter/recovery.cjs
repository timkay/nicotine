// Recovery uses the native grammar's ordinary LR actions. A stack can sometimes
// finish reducing a command even after its next token turns out to be invalid.
const {lookup} = require('./parse-table.cjs');
const ERROR = 65535;
const MISSING_COST = 610; // Tree-sitter charges 500 for recovery and 110 for a missing token.

function errorNode(children, start, end) {
  const flattened = [];
  for (const child of children) {
    if (child.symbol === ERROR && child.children?.length) flattened.push(...child.children);
    else flattened.push(child);
  }
  return {symbol: ERROR, extra: true, children: flattened, start, end};
}

function potentialReductions(grammar, branch, reduce, lookahead = 0, requireShift = false) {
  const versions = [branch.top], survivors = [], visited = new Set();
  for (let i = 0; i < versions.length; i++) {
    const top = versions[i];
    const tried = new Set();
    let canShift = false, reduced = false;
    for (let symbol = 1; symbol < grammar.tokenCount; symbol++) {
      if (lookahead && symbol !== lookahead) continue;
      const target = lookup(grammar.rows, top.state, symbol);
      if (!target) continue;
      for (const action of grammar.actions[target]) {
        if (action.kind === 'shift' && !action.repeat) canShift = true;
        if (action.kind !== 'reduce' || !action.children) continue;
        const key = [action.symbol, action.children, action.production || 0].join('/');
        if (tried.has(key)) continue;
        tried.add(key);
        const next = reduce(grammar.rows, top, action, branch.position);
        if (!next.state) continue;
        reduced = true;
        // A reduction changes only the suffix above its predecessor.
        const signature = [];
        for (let p = next; p; p = p.previous) signature.push(p.state, p.node?.symbol);
        const path = signature.join(',');
        if (visited.has(path)) continue;
        visited.add(path);
        versions.push(next);
      }
    }
    // A forced reduction replaces its old stack. Keeping both lets recovery
    // choose an unfinished word when the grammar has already made it a command.
    if (canShift || (!requireShift && !reduced)) survivors.push(top);
  }
  return survivors;
}

function skippedExtentCost(input, start, end) {
  return input.byteOffsets[end] - input.byteOffsets[start] + 30 * (input.row(end) - input.row(start));
}

function skippedTreeCount(flags, node) {
  if (node.extra || node.symbol === ERROR) return 0;
  if (flags[node.symbol] & 1) return 1;
  let count = 0;
  for (const child of node.children || []) count += skippedTreeCount(flags, child);
  return count;
}

function recover(grammar, input, branch, tokenize, reduce) {
  const {position, scanner} = branch;
  let token = branch.lookahead || tokenize(input, 0, position, scanner);
  const insertionSymbol = token?.symbol;
  if (token?.symbol && token.end <= position && token.scanner === scanner) token = tokenize(input, 0, position, scanner, true);
  if (!token || (token.symbol && token.end <= position && token.scanner === scanner)) {
    const end = Math.min(position + 1, input.points.length);
    token = {symbol: end === position ? 0 : ERROR, start: position, end, scanner};
  }
  const versions = potentialReductions(grammar, branch, reduce);
  let retained, insertion, earliest, chosen, tied, terminal, terminalEstimate, lowest = Infinity;
  function offer(estimate, top, lookahead, nextPosition = position, nextScanner = scanner, atEnd = false) {
    // Stack depth estimates a possible recovery. Once formed, the ERROR
    // subtree is charged for its visible children and its actual extent.
    const error = top.node;
    let cost = 500 + skippedExtentCost(input, error.start, error.end);
    for (const child of error.children) cost += 100 * skippedTreeCount(grammar.tree.flags, child);
    const candidate = {...branch, cost: branch.cost + cost, top, scanner: nextScanner, position: nextPosition, lookahead};
    if (!atEnd && nextPosition > position && (top.previous.node?.end ?? 0) > (retained?.path.top.previous.node?.end ?? 0))
      retained = {path: candidate, estimate: branch.cost + estimate};
    if (atEnd && (!terminal || estimate < terminalEstimate)) {
      terminal = candidate;
      terminalEstimate = estimate;
    }
    // Skipping the new token and popping the preceding token can have equal
    // cost. Keep both interpretations when they discard different symbols
    // (as in <>), and prefer the earlier repair for a repeated symbol.
    if (chosen && chosen.cost === candidate.cost && chosen.position !== nextPosition) {
      const previous = chosen.top.node.children;
      if (previous.length !== error.children.length ||
          previous.some((child, index) => child.symbol !== error.children[index].symbol)) tied = candidate;
    }
    if (estimate < lowest) {
      lowest = estimate;
      chosen = candidate;
      earliest ??= chosen;
    }
  }
  const missingStates = new Set();
  for (const top of versions) {
    // A missing token is useful only when it enables a reduction on the
    // actual lookahead. Prefer the first symbol in grammar order on a tie.
    const limit = insertionSymbol === token.symbol ? grammar.tokenCount : 0;
    for (let symbol = 1; symbol < limit; symbol++) {
      const target = lookup(grammar.rows, top.state, symbol);
      if (!target) continue;
      const shift = grammar.actions[target].at(-1);
      if (shift?.kind !== 'shift' || shift.state === top.state) continue;
      const following = lookup(grammar.rows, shift.state, token.symbol);
      if (!grammar.actions[following].some(action => action.kind === 'reduce')) continue;
      const node = {symbol, start: position, end: position, missing: true};
      const inserted = {state: shift.state, node, previous: top};
      const reductions = potentialReductions(grammar, {...branch, top: inserted}, reduce, token.symbol, true);
      if (!reductions.length) continue;
      // Resume from the reduced stack and lex again in its grammar state.
      // For example, a leading | becomes the single token |& after repair.
      insertion ??= {...branch, cost: branch.cost + MISSING_COST, top: reductions[0], lookahead: null};
      // Native recovery avoids popping to a state already reached at this
      // position by reducing the inserted token.
      for (const path of reductions) {
        missingStates.add(path.state);
      }
      break;
    }
    // Pop a suffix into an ERROR and resume from an earlier state which
    // accepts the current lookahead.
    const popped = [];
    for (let p = top; p.node; p = p.previous) {
      popped.push(p.node);
      if (missingStates.has(p.previous.state) || !lookup(grammar.rows, p.previous.state, token.symbol)) continue;
      const start = p.node.start;
      if (start === position) continue;
      const node = errorNode(popped.slice().reverse(), start, position);
      // Re-lex at the restored state. A token recognized in the failed
      // production can have a different symbol at this same position.
      offer(500 + 100 * popped.length + skippedExtentCost(input, start, position),
        {state: p.previous.state, node, previous: p.previous}, null);
      break;
    }
  }
  // While skipping tokens the native parser lexes in its error state. A
  // punctuation mark can have a different symbol there than in a production.
  const skipped = [];
  let look = token;
  let visibleSkipped = 0;
  while (look?.symbol) {
    if (grammar.tree.flags[look.symbol] & 1) visibleSkipped++;
    skipped.push({symbol: look.symbol, start: look.start, end: look.end});
    const end = look.end;
    const next = tokenize(input, 0, end, look.scanner, true);
    if (!next) break;
    const spanCost = skippedExtentCost(input, token.start, end);
    const skipCost = 500 + 100 * visibleSkipped + spanCost;
    for (const top of versions) {
      const prefix = [];
      for (let p = top; p; p = p.previous) {
        if ((p.node?.end ?? 0) < end && (end !== position || !missingStates.has(p.state)) && lookup(grammar.rows, p.state, next.symbol)) {
          const start = prefix.at(-1)?.start ?? token.start;
          const children = prefix.slice().reverse().concat(skipped);
          const node = errorNode(children, start, end);
          offer(skipCost + 100 * prefix.length + skippedExtentCost(input, start, end),
            {state: p.state, node, previous: p}, null, end, look.scanner, next.symbol === 0);
          break;
        }
        if (p.node) prefix.push(p.node);
      }
    }
    if (skipCost >= lowest || (next.end === end && next.scanner === look.scanner)) break;
    look = next;
  }
  // A later, cheaper repair can fail on the next token. Preserve the path
  // that resumed parsing earliest so its intervening commands can survive.
  const repairs = [insertion, chosen].filter(Boolean);
  if (earliest && earliest.position !== chosen.position) repairs.unshift(earliest);
  if (tied && tied.cost === chosen.cost && !repairs.includes(tied)) repairs.push(tied);
  // The native error stack can continue skipping while an ordinary parse
  // resumes. Retain its EOF repair in case that parse stops again.
  const fallback = terminal && !repairs.includes(terminal)
    ? {path: terminal, estimate: branch.cost + terminalEstimate} : null;
  // If the only repair discards the entire parsed prefix, the skipping
  // branch can still preserve a completed command by resuming later.
  const losesPrefix = repairs.length === 1 && !repairs[0].top.previous.node;
  return {repairs, fallback: fallback || (losesPrefix ? retained : null)};
}

module.exports = {recover, ERROR, MISSING_COST};
