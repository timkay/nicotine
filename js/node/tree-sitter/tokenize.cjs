const {scanExternal} = require('./external-scanner.cjs');
const {lookup} = require('./parse-table.cjs');
const {ERROR} = require('./recovery.cjs');

// Positions here index code points. The output tree converts boundaries to UTF-8
// bytes for the public parser API; the lexer column also counts code points.
class ShellInput {
  constructor(text) {
    this.text = text;
    this.points = [];
    this.byteOffsets = [0];
    this.stringOffsets = [0];
    this.lineStarts = [0];
    let bytes = 0, units = 0;
    for (const character of text) {
      const code = character.codePointAt(0);
      this.points.push(code);
      units += character.length;
      bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
      this.stringOffsets.push(units);
      this.byteOffsets.push(bytes);
      if (code === 10) this.lineStarts.push(this.points.length);
    }
  }
  row(position) {
    const starts = this.lineStarts;
    let low = 0, high = starts.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (starts[mid] <= position) low = mid;
      else high = mid;
    }
    return low;
  }
}

class Cursor {
  constructor(input, position) {
    this.input = input;
    this.position = this.start = position;
    this.mark = null;
    // Tree-sitter skips a leading UTF-8 byte order mark at lexer startup.
    if (position === 0 && this.lookahead === 0xfeff) this.advance(true);
  }
  get lookahead() { return this.input.points[this.position] ?? 0; }
  get eof() { return this.position === this.input.points.length; }
  get column() {
    return this.position - this.input.lineStarts[this.input.row(this.position)];
  }
  advance(skip) {
    if (!this.eof) this.position++;
    if (skip) this.start = this.position;
  }
  markEnd() { this.mark = this.position; }
  result(symbol, scanner) {
    const end = this.mark ?? this.position;
    return {symbol, start: Math.min(this.start, end), end, scanner};
  }
}

function createTokenizer(grammar, generated) {
  const externalStates = grammar.externalMasks.map(mask =>
    grammar.externalSymbols.map((_, i) => Boolean(mask & (1 << i))));
  function scan(input, state, position, scanner, skipEmptyExternal, keywordState) {
    const [lexMode, externalMode] = grammar.modes[state];
    let cursor = new Cursor(input, position);
    if (externalMode) {
      // Each GLR branch has its own scanner state. Delimiter arrays are replaced
      // wholesale by scanStart, so existing delimiters can be shared.
      const next = {serialized: true, globDepth: scanner.globDepth, heredocs: scanner.heredocs.map(doc => ({...doc}))};
      const external = scanExternal(next, cursor, externalStates[externalMode]);
      if (external >= 0) {
        const result = cursor.result(grammar.externalSymbols[external], next);
        // The first successful scan serializes even the default state. The
        // native parser accepts an empty token in error mode if it changes
        // these bytes; subsequent unchanged empty tokens must be skipped.
        if (!skipEmptyExternal || result.end > position || !scanner.serialized ||
            next.globDepth !== scanner.globDepth ||
            JSON.stringify(next.heredocs) !== JSON.stringify(scanner.heredocs)) return result;
      }
      cursor = new Cursor(input, position);
    }
    const symbol = generated.lex(cursor, lexMode);
    if (symbol < 0) {
      if (state !== 0) return null;
      // The all-token lexer can consume padding before finding an unknown
      // character. Preserve its byte range, even at the end of the input.
      const end = Math.min(input.points.length, Math.max(cursor.position, cursor.start + 1));
      return {symbol: ERROR, start: cursor.start, end, scanner};
    }
    const result = cursor.result(symbol, scanner);
    if (symbol === 1) { // Grammar's keyword_capture_token is sym_word.
      const word = new Cursor(input, result.start);
      const keyword = generated.lexKeyword(word, 0);
      if (keyword >= 0 && word.mark === result.end && lookup(grammar.rows, keywordState, keyword)) result.symbol = keyword;
    }
    return result;
  }

  return function nextToken(input, state, position, scanner, skipEmptyExternal = false, keywordState = state) {
    const first = scan(input, state, position, scanner, skipEmptyExternal, keywordState);
    if (first?.symbol === ERROR) {
      // One error token covers consecutive unrecognized characters. The next
      // recognizable token is lookahead and must be scanned again by the parser.
      while (first.end < input.points.length) {
        const next = scan(input, 0, first.end, scanner, true, keywordState);
        if (next.symbol !== ERROR || next.end === first.end) break;
        first.end = next.end;
      }
    }
    return first;
  };
}

module.exports = {ShellInput, createTokenizer};
