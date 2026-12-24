// Port of the heredoc rules from tree-sitter-bash 0.21.0 (vendor/tree-sitter/bash/LICENSE).
// The parser owns the stack for the current parse branch. Failed speculative
// scans must be discarded by the caller before trying another token.
const {token, space, alpha} = require('./scanner-tokens.cjs');

function scanArrow(stack, lexer) {
  lexer.advance(false); // '<'
  if (lexer.lookahead !== 60) return -1;
  lexer.advance(false);
  const indent = lexer.lookahead === 45;
  if (indent) lexer.advance(false);
  else if (lexer.lookahead === 60 || lexer.lookahead === 61) return -1;
  stack.push({indent, started: false, raw: false, delimiter: []});
  return indent ? token.indentedArrow : token.arrow;
}

function scanStart(doc, lexer) {
  while (space(lexer.lookahead)) lexer.advance(true);
  const first = lexer.lookahead;
  const quote = first === 34 || first === 39 ? first : 0;
  doc.raw = Boolean(quote) || first === 92;
  if (quote) lexer.advance(false);
  const delimiter = [];
  while (lexer.lookahead) {
    const c = lexer.lookahead;
    if (quote ? (c === quote || c === 10 || c === 13) : space(c)) break;
    if (c === 92) {
      lexer.advance(false);
      if (!lexer.lookahead) return -1;
    }
    // Upstream stores the delimiter in a C char array (signed on Linux x86).
    const byte = lexer.lookahead & 255;
    delimiter.push(byte < 128 ? byte : byte - 256);
    lexer.advance(false);
  }
  if (quote && lexer.lookahead === quote) lexer.advance(false);
  if (!delimiter.length) return -1;
  doc.delimiter = delimiter;
  return token.heredocStart;
}

function consumeDelimiter(doc, lexer) {
  if (!doc.delimiter.length) return false;
  for (const byte of doc.delimiter) {
    // The upstream delimiter comparison ends at the first NUL.
    if (!byte) break;
    if (!lexer.lookahead || lexer.lookahead !== byte || byte === 10) return false;
    lexer.advance(false);
  }
  return true;
}

function scanBody(stack, lexer, middle, end) {
  const doc = stack[stack.length - 1];
  let advanced = false;
  for (;;) {
    const c = lexer.lookahead;
    if (!c) {
      if (!lexer.eof || !advanced) return -1;
      Object.assign(doc, {raw: false, started: false, indent: false, delimiter: []});
      return end;
    }
    if (c === 92) {
      lexer.advance(false);
      lexer.advance(false);
    } else if (c === 36 && !doc.raw) {
      if (!advanced) {
        if (middle !== token.bodyBeginning || lexer.column !== 0) return -1;
        doc.started = true;
        return middle;
      }
      lexer.markEnd();
      doc.started = true;
      lexer.advance(false);
      if (alpha(lexer.lookahead) || lexer.lookahead === 123 || lexer.lookahead === 40) return middle;
    } else if (c === 10) {
      lexer.advance(!advanced);
      if (doc.indent) while (space(lexer.lookahead)) lexer.advance(false);
      lexer.markEnd();
      const result = doc.started ? middle : end;
      if (consumeDelimiter(doc, lexer)) {
        if (result === token.heredocEnd) stack.pop();
        return result;
      }
    } else {
      if (c !== 36 && lexer.column === 0) {
        while (space(lexer.lookahead)) lexer.advance(!advanced);
        if (end === token.simpleBody) lexer.markEnd();
        if (consumeDelimiter(doc, lexer)) return end === token.simpleBody ? end : middle;
      }
      lexer.advance(false);
    }
    advanced = true;
  }
}

// undefined lets the external scanner continue to a later rule.
function scanHeredoc(stack, lexer, valid) {
  const doc = stack[stack.length - 1];
  if (!doc) return undefined;
  if ((valid[token.bodyBeginning] || valid[token.simpleBody]) && !doc.started && !valid[token.recovery]) {
    return scanBody(stack, lexer, token.bodyBeginning, token.simpleBody);
  }
  if (valid[token.heredocEnd] && consumeDelimiter(doc, lexer)) {
    stack.pop();
    return token.heredocEnd;
  }
  if (valid[token.heredocContent] && doc.started && !valid[token.recovery]) return scanBody(stack, lexer, token.heredocContent, token.heredocEnd);
  if (valid[token.heredocStart] && !valid[token.recovery]) return scanStart(doc, lexer);
  return undefined;
}

module.exports = {scanArrow, scanHeredoc};
