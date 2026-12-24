// Port of tree-sitter-bash 0.21.0's external scanner. Rules are ordered:
// a lookahead consumed by one rule can affect which later rule matches.
const {token, space} = require('./scanner-tokens.cjs');
const {braceStart, expansionWord, testOperator, variableOrRedirect, bareDollar} = require('./scanner-words.cjs');
const {regex, extglob} = require('./scanner-patterns.cjs');
const {scanHeredoc} = require('./heredoc.cjs');

function concatenation(lexer, valid) {
  const c = lexer.lookahead;
  const separator = !c || space(c) || '<>();&|'.includes(String.fromCodePoint(c)) ||
    (c === 125 && valid[token.closingBrace]) || (c === 93 && valid[token.closingBracket]);
  if (!separator) {
    if (c === 96) {
      lexer.markEnd();
      lexer.advance(false);
      while (!lexer.eof && lexer.lookahead !== 96) lexer.advance(false);
      if (lexer.eof) return -1;
      lexer.advance(false);
      return space(lexer.lookahead) || lexer.eof ? token.concat : -1;
    }
    if (c !== 92) return token.concat;
    lexer.markEnd();
    lexer.advance(false);
    if ([34, 39, 92].includes(lexer.lookahead)) return token.concat;
    if (lexer.eof) return -1;
  }
  if (space(lexer.lookahead) && valid[token.closingBrace] && !valid[token.expansionWord]) return token.concat;
}

function expansionOperator(lexer, valid) {
  if (valid[token.immediateDoubleHash] && lexer.lookahead === 35) {
    lexer.markEnd();
    lexer.advance(false);
    if (lexer.lookahead === 35) {
      lexer.advance(false);
      if (lexer.lookahead !== 125) {
        lexer.markEnd();
        return token.immediateDoubleHash;
      }
    }
  }
  if (valid[token.expansionHash]) {
    const symbol = {35: token.expansionHash, 33: token.expansionBang, 61: token.expansionEqual}[lexer.lookahead];
    if (symbol !== undefined) {
      lexer.advance(false);
      lexer.markEnd();
      while ([35, 33, 61].includes(lexer.lookahead)) lexer.advance(false);
      while (space(lexer.lookahead)) lexer.advance(true);
      return lexer.lookahead === 125 ? symbol : -1;
    }
  }
}

function scanExternal(scanner, lexer, valid) {
  if (!valid[token.recovery]) {
    if (valid[token.concat]) {
      const symbol = concatenation(lexer, valid);
      if (symbol !== undefined) return symbol;
    }
    const symbol = expansionOperator(lexer, valid);
    if (symbol !== undefined) return symbol;
  }
  if (valid[token.emptyValue] && (space(lexer.lookahead) || lexer.eof || [59, 38].includes(lexer.lookahead))) {
    return token.emptyValue;
  }
  const heredoc = scanHeredoc(scanner.heredocs, lexer, valid);
  if (heredoc !== undefined) return heredoc;
  let jump;
  if (valid[token.testOperator] && !valid[token.expansionWord]) {
    const symbol = testOperator(lexer, valid);
    if (typeof symbol === 'number') return symbol;
    jump = symbol;
  }
  if (!jump && (valid[token.variableName] || valid[token.fileDescriptor] || valid[token.arrow]) &&
      !valid[token.regexNoSlash] && !valid[token.recovery]) {
    const symbol = variableOrRedirect(scanner, lexer, valid);
    if (typeof symbol === 'number') return symbol;
    jump = symbol;
  }
  if (!jump && valid[token.bareDollar] && !valid[token.recovery]) {
    const symbol = bareDollar(lexer);
    if (symbol !== undefined) return symbol;
  }
  if (jump !== 'extglob' && !valid[token.recovery] &&
      (valid[token.regex] || valid[token.regexNoSlash] || valid[token.regexNoSpace])) {
    const symbol = regex(lexer, valid);
    if (symbol !== undefined) return symbol;
  }
  if (valid[token.extglob] && !valid[token.recovery]) return extglob(scanner, lexer);
  if (valid[token.expansionWord]) return expansionWord(lexer);
  return braceStart(lexer, valid);
}

module.exports = {scanExternal};
