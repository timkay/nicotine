const {ShellInput, createTokenizer} = require('./tokenize.cjs');
const {recover, MISSING_COST} = require('./recovery.cjs');
const {lookup} = require('./parse-table.cjs');

function reduce(rows, top, action, position) {
  const children = [], extras = [];
  let remaining = action.children;
  while (remaining > 0) {
    if (!top.node) throw Error('Invalid Bash grammar reduction');
    const node = top.node;
    top = top.previous;
    if (node.extra && !children.length) extras.push(node);
    else children.push(node);
    if (!node.extra) remaining--;
  }
  children.reverse();
  const node = {symbol: action.symbol, production: action.production || 0, children,
    start: children[0]?.start ?? position, end: children.at(-1)?.end ?? position};
  const state = lookup(rows, top.state, action.symbol);
  top = {state, node, previous: top};
  for (let i = extras.length - 1; i >= 0; i--) top = {state, node: extras[i], previous: top};
  return top;
}

function finish(top, eof) {
  const all = [];
  for (; top.node; top = top.previous) all.push(top.node);
  all.reverse();
  const index = all.findIndex(node => !node.extra);
  const root = all[index];
  const children = [...all.slice(0, index), ...root.children, ...all.slice(index + 1)];
  return {...root, start: children[0]?.start ?? eof.start, end: eof.end, children};
}

// With equal dynamic precedence, the native parser compares symbol and
// child count in preorder. The branch exploration order need not match C.
function compareTrees(left, right) {
  const pending = [left, right];
  while (pending.length) {
    right = pending.pop();
    left = pending.pop();
    if (left === right) continue;
    if (left.symbol !== right.symbol) return left.symbol - right.symbol;
    const size = left.children?.length || 0;
    const otherSize = right.children?.length || 0;
    if (size !== otherSize) return size - otherSize;
    for (let i = size - 1; i >= 0; i--) pending.push(left.children[i], right.children[i]);
  }
  return 0;
}

// Prefer the smaller repair before comparing grammar precedence.
function comparePaths(left, right) {
  return left.cost - right.cost || right.precedence - left.precedence;
}

// A shared stack prefix is immutable. Once two paths reach the same input
// and stack configuration, subsequent tokens and reductions apply to both.
function mergeOrder(left, right) {
  if (left.position !== right.position || left.lookahead !== right.lookahead) return null;
  let a = left.top, b = right.top, order = 0;
  while (a !== b) {
    if (!a || !b || a.state !== b.state) return null;
    const x = a.node, y = b.node;
    if (!x || !y || x.symbol !== y.symbol || x.start !== y.start ||
        x.end !== y.end || x.extra !== y.extra) return null;
    // The earliest differing subtree has priority in the completed tree.
    const difference = compareTrees(x, y);
    if (difference) order = difference;
    a = a.previous;
    b = b.previous;
  }
  if (left.scanner !== right.scanner &&
      (left.scanner.serialized !== right.scanner.serialized || left.scanner.globDepth !== right.scanner.globDepth ||
       JSON.stringify(left.scanner.heredocs) !== JSON.stringify(right.scanner.heredocs))) return null;
  return comparePaths(left, right) || order;
}

function createEngine(grammar, generated) {
  const tokenize = createTokenizer(grammar, generated);
  return function parse(text) {
    const input = new ShellInput(text);
    const pending = [{top: {state: 1}, scanner: {globDepth: 0, heredocs: []}, position: 0, precedence: 0, cost: 0}];
    let best = null, furthest = 0;
    let failure;
    let deferredRepair;
    const attempted = new Set();
    // At EOF the best completed tree may discard an entire substitution.
    // A paused alternative can still finish by inserting a missing closer.
    while (pending.length || (!best && (failure || deferredRepair)) ||
           (best && failure?.position === input.points.length && failure.cost + MISSING_COST <= best.cost)) {
      if (!pending.length) {
        // At EOF first try closing the active construct. Earlier failures
        // may cost more to repair than resuming the deferred skipping path.
        const useDeferred = deferredRepair && (!failure ||
          (failure.position < input.points.length && deferredRepair.estimate <= failure.cost + 500));
        if (useDeferred) {
          pending.push(deferredRepair.path);
          deferredRepair = null;
        } else {
          const key = [failure.position, failure.top.state, failure.top.node?.symbol].join('/');
          if (attempted.has(key)) {
            failure = null;
            continue;
          }
          attempted.add(key);
          const {repairs, fallback} = recover(grammar, input, failure, tokenize, reduce);
          if (fallback && (!deferredRepair || fallback.estimate < deferredRepair.estimate)) deferredRepair = fallback;
          pending.push(...repairs);
          failure = null;
          if (!pending.length) continue;
        }
      }
      // Advance the least advanced path first so equivalent paths can meet
      // before either one branches on the next ambiguous command.
      let first = pending.length - 1;
      for (let i = first - 1; i >= 0; i--) {
        if (pending[i].position < pending[first].position) first = i;
      }
      // At a common token boundary Tree-sitter retains six stack versions,
      // ordered by dynamic precedence. With separate linked stacks, prefer
      // paths that have already reduced more of the same input on a tie.
      if (pending.length > 6 && pending.every(path => path.position === pending[first].position)) {
        function depth(top) {
          let count = 0;
          for (; top.previous; top = top.previous) count++;
          return count;
        }
        pending.sort((a, b) => comparePaths(a, b) || depth(a.top) - depth(b.top));
        pending.length = 6;
        first = 0;
      }
      const branch = pending.splice(first, 1)[0];
      let {top, position, scanner, lookahead, precedence, cost} = branch;
      for (;;) {
        furthest = Math.max(furthest, position);
        lookahead ??= tokenize(input, top.state, position, scanner) ??
          tokenize(input, 0, position, scanner, true, top.state);
        const index = lookahead ? lookup(grammar.rows, top.state, lookahead.symbol) : 0;
        const alternatives = grammar.actions[index].filter(action => !action.repeat);
        if (!alternatives.length) {
          const stopped = {top, position, scanner, lookahead, precedence, cost};
          if (!failure || position > failure.position ||
              (position === failure.position && comparePaths(stopped, failure) < 0)) failure = stopped;
          break;
        }
        let shift;
        for (const action of alternatives) {
          if (action.kind === 'reduce') {
            const reduced = reduce(grammar.rows, top, action, position);
            const score = precedence + (action.precedence || 0);
            if (alternatives.length === 1) {
              top = reduced;
              precedence = score;
            } else pending.push({top: reduced, scanner, position, precedence: score, cost, lookahead});
          } else if (action.kind === 'accept') {
            const root = finish(top, lookahead);
            const completed = {root, precedence, cost};
            if (!best || (comparePaths(completed, best) || compareTrees(root, best.root)) < 0) best = completed;
          } else if (action.kind === 'shift' || action.kind === 'extra') shift = action;
        }
        if (!shift) {
          if (alternatives.length === 1 && alternatives[0].kind === 'reduce') continue;
          break;
        }
        const extra = shift.kind === 'extra';
        const {symbol, start, end} = lookahead;
        top = {state: extra ? top.state : shift.state, node: {symbol, start, end, extra}, previous: top};
        scanner = lookahead.scanner;
        position = end;
        lookahead = null;
        if (pending.length) {
          const next = {top, position, scanner, precedence, cost, lookahead};
          let merged = false;
          for (let i = 0; i < pending.length; i++) {
            const order = mergeOrder(next, pending[i]);
            if (order === null) continue;
            if (order < 0) pending[i] = next;
            merged = true;
            break;
          }
          if (!merged) pending.push(next);
          break;
        }
      }
    }
    if (!best) throw SyntaxError('Bash parse stopped at byte ' + input.byteOffsets[furthest]);
    return {input, root: best.root};
  };
}

module.exports = {createEngine};
