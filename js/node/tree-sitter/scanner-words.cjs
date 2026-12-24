// Shell words and expansions from tree-sitter-bash 0.21.0 (vendor/tree-sitter/bash/LICENSE).
const {token, space, alpha} = require('./scanner-tokens.cjs');
const {scanArrow} = require('./heredoc.cjs');

const digit = c => c >= 48 && c <= 57;
const alnum = c => digit(c) || alpha(c);
const startsExpansion = c => c === 123 || c === 40 || c === 39 || alnum(c);

function braceStart(lexer, valid) {
  if (!valid[token.braceStart] || valid[token.recovery]) return -1;
  while (space(lexer.lookahead)) lexer.advance(true);
  if (lexer.lookahead !== 123) return -1;
  lexer.advance(false);
  lexer.markEnd();
  while (digit(lexer.lookahead)) lexer.advance(false);
  for (let i = 0; i < 2; i++) {
    if (lexer.lookahead !== 46) return -1;
    lexer.advance(false);
  }
  while (digit(lexer.lookahead)) lexer.advance(false);
  return lexer.lookahead === 125 ? token.braceStart : -1;
}

function expansionWord(lexer) {
  let content = false, whitespace = false;
  for (;;) {
    if (lexer.lookahead === 34) return -1;
    if (lexer.lookahead === 36) {
      lexer.markEnd();
      lexer.advance(false);
      if (startsExpansion(lexer.lookahead)) return content ? token.expansionWord : -1;
      content = true;
    }
    if (lexer.lookahead === 125) {
      lexer.markEnd();
      return content || whitespace ? token.expansionWord : -1;
    }
    if (lexer.lookahead === 40 && !content && !whitespace) {
      lexer.markEnd();
      lexer.advance(false);
      while (lexer.lookahead !== 41 && !lexer.eof) {
        if (lexer.lookahead === 36) {
          lexer.markEnd();
          lexer.advance(false);
          if (startsExpansion(lexer.lookahead)) return content ? token.expansionWord : -1;
          content = true;
        } else {
          content ||= !space(lexer.lookahead);
          whitespace ||= space(lexer.lookahead);
          lexer.advance(false);
        }
      }
      lexer.markEnd();
      if (lexer.lookahead !== 41) return -1;
      content = true;
      lexer.advance(false);
      lexer.markEnd();
      if (lexer.lookahead === 125) return -1;
    }
    if (lexer.lookahead === 39 || lexer.eof) return -1;
    content ||= !space(lexer.lookahead);
    whitespace ||= space(lexer.lookahead);
    lexer.advance(false);
  }
}

function bareDollar(lexer) {
  while (space(lexer.lookahead) && lexer.lookahead !== 10) lexer.advance(true);
  if (lexer.lookahead !== 36) return;
  lexer.advance(false);
  lexer.markEnd();
  if (space(lexer.lookahead) || lexer.eof || lexer.lookahead === 34) return token.bareDollar;
}

function testOperator(lexer, valid) {
  while (space(lexer.lookahead) && lexer.lookahead !== 10) lexer.advance(true);
  if (lexer.lookahead === 92) {
    // These two rules take precedence over escaped whitespace.
    if (valid[token.extglob]) return 'extglob';
    if (valid[token.regexNoSpace]) return 'regex';
    lexer.advance(true);
    if (lexer.lookahead === 13) {
      lexer.advance(true);
      if (lexer.lookahead === 10) lexer.advance(true);
    } else if (lexer.lookahead === 10) lexer.advance(true);
    else return -1;
    while (space(lexer.lookahead)) lexer.advance(true);
  }
  if (lexer.lookahead === 10 && !valid[token.newline]) {
    while (space(lexer.lookahead)) lexer.advance(true);
  }
  if (lexer.lookahead === 45) {
    lexer.advance(false);
    const hasLetters = alpha(lexer.lookahead);
    while (alpha(lexer.lookahead)) lexer.advance(false);
    if (space(lexer.lookahead)) {
      if (hasLetters) {
        lexer.markEnd();
        lexer.advance(false);
        return lexer.lookahead === 125 && valid[token.closingBrace] ? -1 : token.testOperator;
      }
      if (valid[token.extglob]) return token.extglob;
    }
  }
  if (valid[token.bareDollar] && !valid[token.recovery]) return bareDollar(lexer);
}

function variableOrRedirect(scanner, lexer, valid) {
  for (;;) {
    const c = lexer.lookahead;
    if (!valid[token.expansionWord] && ([32, 9, 13].includes(c) || (c === 10 && !valid[token.newline]))) {
      lexer.advance(true);
    } else if (c === 92) {
      lexer.advance(true);
      if (lexer.eof) {
        lexer.markEnd();
        return token.variableName;
      }
      if (lexer.lookahead === 13) lexer.advance(true);
      if (lexer.lookahead !== 10) {
        return lexer.lookahead === 92 && valid[token.expansionWord] ? expansionWord(lexer) : -1;
      }
      lexer.advance(true);
    } else break;
  }
  if (!valid[token.expansionWord] && [42, 64, 63, 45, 48, 95].includes(lexer.lookahead)) {
    lexer.markEnd();
    lexer.advance(false);
    if ([61, 91, 58, 45, 37, 35, 47].includes(lexer.lookahead)) return -1;
    if (valid[token.extglob] && space(lexer.lookahead)) {
      lexer.markEnd();
      return token.extglob;
    }
  }
  if (valid[token.arrow] && lexer.lookahead === 60) return scanArrow(scanner.heredocs, lexer);
  if (!alnum(lexer.lookahead) && lexer.lookahead !== 95) {
    if (lexer.lookahead === 123) return braceStart(lexer, valid);
    if (valid[token.expansionWord]) return expansionWord(lexer);
    return valid[token.extglob] ? 'extglob' : -1;
  }
  let numeric = true;
  while (alnum(lexer.lookahead) || lexer.lookahead === 95) {
    numeric &&= digit(lexer.lookahead);
    lexer.advance(false);
  }
  const c = lexer.lookahead;
  if (numeric && valid[token.fileDescriptor] && (c === 62 || c === 60)) return token.fileDescriptor;
  if (!valid[token.variableName]) return -1;
  if (c === 43 || c === 63) {
    lexer.markEnd();
    lexer.advance(false);
    const matched = c === 63 ? alpha(lexer.lookahead) :
      lexer.lookahead === 61 || lexer.lookahead === 58 || valid[token.closingBrace];
    return matched ? token.variableName : -1;
  }
  if ([61, 91, 37, 64].includes(c) || (c === 58 && !valid[token.closingBrace] && !valid[token.openingParen]) ||
      (c === 35 && !numeric) || (c === 45 && valid[token.closingBrace])) {
    lexer.markEnd();
    return token.variableName;
  }
  return -1;
}

module.exports = {braceStart, expansionWord, testOperator, variableOrRedirect, bareDollar};
