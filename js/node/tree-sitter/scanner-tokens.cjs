// External token order in the pinned tree-sitter-bash grammar ABI.
const token = Object.freeze({
  heredocStart: 0, simpleBody: 1, bodyBeginning: 2, heredocContent: 3, heredocEnd: 4,
  fileDescriptor: 5, emptyValue: 6, concat: 7, variableName: 8, testOperator: 9,
  regex: 10, regexNoSlash: 11, regexNoSpace: 12, expansionWord: 13, extglob: 14,
  bareDollar: 15, braceStart: 16, immediateDoubleHash: 17, expansionHash: 18,
  expansionBang: 19, expansionEqual: 20, closingBrace: 21, closingBracket: 22,
  arrow: 23, indentedArrow: 24, newline: 25, openingParen: 26, esac: 27, recovery: 28
});

function space(c) {
  return c === 32 || (c >= 9 && c <= 13);
}

function alpha(c) {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

module.exports = {token, space, alpha};
