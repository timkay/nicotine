// Bash regex and extended-glob token boundaries, from tree-sitter-bash 0.21.0.
const {token, space, alpha} = require('./scanner-tokens.cjs');
const alnum = c => alpha(c) || (c >= 48 && c <= 57);

function regex(lexer, valid) {
  if (valid[token.regex] || valid[token.regexNoSpace]) while (space(lexer.lookahead)) lexer.advance(true);
  if (lexer.lookahead === 34 || (lexer.lookahead === 39 && !valid[token.regexNoSlash] && !valid[token.regexNoSpace])) return;
  if (lexer.lookahead === 36 && valid[token.regexNoSlash]) {
    lexer.markEnd();
    lexer.advance(false);
    if (lexer.lookahead === 40) return -1;
  }
  lexer.markEnd();
  let parens = 0, brackets = 0, braces = 0;
  let escaped = false, quoted = false, advanced = false, special = false;
  for (;;) {
    if (quoted && lexer.lookahead === 39) {
      quoted = false;
      lexer.advance(false);
      lexer.markEnd();
    }
    const c = lexer.lookahead;
    if (!c) return -1;
    if (c === 40) parens++;
    if (c === 91) brackets++;
    if (c === 123 && !escaped) braces++;
    if ((c === 41 && parens-- === 0) || (c === 93 && brackets-- === 0) || (c === 125 && braces-- === 0)) break;
    escaped = c === 92;
    if (c === 39) {
      quoted = !quoted;
      lexer.advance(false);
      advanced = true;
      continue;
    }
    const whitespace = !quoted && space(c);
    if (valid[token.regex]) {
      lexer.advance(false);
      advanced = true;
      if (!whitespace || parens > 0) lexer.markEnd();
    } else if (valid[token.regexNoSlash]) {
      if (c === 47) {
        lexer.markEnd();
        return advanced ? token.regexNoSlash : -1;
      }
      lexer.advance(false);
      advanced = true;
      if (escaped) {
        if (!lexer.eof && lexer.lookahead !== 91 && lexer.lookahead !== 47) {
          lexer.advance(false);
          lexer.markEnd();
        }
      } else if (!whitespace) lexer.markEnd();
    } else if (escaped) {
      special = true;
      lexer.advance(false);
      if (!lexer.eof) lexer.advance(false);
    } else if (c === 36) {
      lexer.markEnd();
      lexer.advance(false);
      if (lexer.lookahead === 40) return -1;
      if (space(lexer.lookahead)) {
        lexer.markEnd();
        return token.regexNoSpace;
      }
    } else {
      if (whitespace && !parens) {
        lexer.markEnd();
        return special ? token.regexNoSpace : -1;
      }
      special ||= !alnum(c) && c !== 45 && c !== 95;
      lexer.advance(false);
    }
  }
  if (valid[token.regex] && !advanced) return -1;
  if (valid[token.regexNoSlash]) return token.regexNoSlash;
  return valid[token.regexNoSpace] ? token.regexNoSpace : token.regex;
}

function extglob(scanner, lexer) {
  while (space(lexer.lookahead)) lexer.advance(true);
  if (!alpha(lexer.lookahead) && ![63, 42, 43, 64, 33, 45, 41, 92, 46, 91].includes(lexer.lookahead)) {
    scanner.globDepth = 0;
    return -1;
  }
  if (lexer.lookahead === 92) {
    lexer.advance(false);
    if ((!space(lexer.lookahead) && lexer.lookahead !== 34) || [13, 10].includes(lexer.lookahead)) return -1;
    lexer.advance(false);
  }
  if (lexer.lookahead === 41 && !scanner.globDepth) {
    lexer.markEnd();
    lexer.advance(false);
    if (space(lexer.lookahead)) return -1;
  }
  lexer.markEnd();
  let special = !alpha(lexer.lookahead);
  if (lexer.lookahead === 101) {
    lexer.markEnd();
    let count = 0;
    for (const c of [101, 115, 97, 99]) {
      if (lexer.lookahead !== c) break;
      lexer.advance(false);
      count++;
    }
    if (count === 4 && space(lexer.lookahead)) return -1;
  } else if (lexer.lookahead !== 91) lexer.advance(false);
  if (lexer.lookahead === 45) {
    lexer.markEnd();
    lexer.advance(false);
    while (alnum(lexer.lookahead)) lexer.advance(false);
    if ([41, 92, 46].includes(lexer.lookahead)) return -1;
    lexer.markEnd();
  }
  if (lexer.lookahead === 41 && !scanner.globDepth) {
    lexer.markEnd();
    lexer.advance(false);
    if (space(lexer.lookahead)) return special ? token.extglob : -1;
  }
  if (space(lexer.lookahead)) {
    lexer.markEnd();
    scanner.globDepth = 0;
    return token.extglob;
  }
  if (lexer.lookahead === 36) {
    lexer.markEnd();
    lexer.advance(false);
    if ([123, 40].includes(lexer.lookahead)) return token.extglob;
  }
  if (lexer.lookahead === 124) {
    lexer.markEnd();
    lexer.advance(false);
    return token.extglob;
  }
  if (!alnum(lexer.lookahead) && ![40, 34, 91, 63, 47, 92, 95, 42].includes(lexer.lookahead)) return -1;
  let parens = scanner.globDepth || 0, brackets = 0, braces = 0;
  for (;;) {
    const c = lexer.lookahead;
    if (!c) return -1;
    if (c === 40) parens++;
    if (c === 91) brackets++;
    if (c === 123) braces++;
    if ((c === 41 && parens-- === 0) || (c === 93 && brackets-- === 0) || (c === 125 && braces-- === 0)) break;
    if (c === 124) {
      lexer.markEnd();
      lexer.advance(false);
      if (!parens && !brackets && !braces) return token.extglob;
    }
    const whitespace = space(lexer.lookahead);
    if (lexer.lookahead === 36) {
      lexer.markEnd();
      special = true;
      lexer.advance(false);
      if ([40, 123].includes(lexer.lookahead)) {
        scanner.globDepth = parens & 255;
        return token.extglob;
      }
    }
    if (whitespace || lexer.lookahead === 34) {
      lexer.markEnd();
      break;
    }
    if (lexer.lookahead === 92) {
      lexer.advance(false);
      if (space(lexer.lookahead) || lexer.lookahead === 34) lexer.advance(false);
    } else {
      special ||= !alpha(lexer.lookahead) && lexer.lookahead !== 46;
      lexer.advance(false);
    }
    lexer.markEnd();
  }
  scanner.globDepth = 0;
  return special ? token.extglob : -1;
}

module.exports = {regex, extglob};
