// Flatten hidden grammar nodes while preserving aliases and fields from the
// production that introduced each structural child.
const {ERROR} = require('./recovery.cjs');
class SyntaxNode {
  constructor(metadata, input, raw, symbol, parent) {
    this.type = symbol === ERROR ? 'ERROR' : metadata.names[symbol];
    this.isMissing = Boolean(raw.missing);
    this.isNamed = symbol === ERROR || Boolean(metadata.flags[symbol] & 2);
    this.startIndex = input.byteOffsets[raw.start];
    this.endIndex = input.byteOffsets[raw.end];
    this.parent = parent;
    this.input = input;
    this.from = input.stringOffsets[raw.start];
    this.to = input.stringOffsets[raw.end];
    this.children = [];
    this.fields = [];
  }

  walk() {
    let current = this, siblings = null, index = -1;
    return {
      get currentNode() { return current; },
      get currentFieldName() { return siblings?.fieldNameForChild(index) ?? null; },
      gotoFirstChild() {
        if (!current.children.length) return false;
        siblings = current;
        index = 0;
        current = siblings.children[index];
        return true;
      },
      gotoNextSibling() {
        if (!siblings || index + 1 >= siblings.children.length) return false;
        current = siblings.children[++index];
        return true;
      }
    };
  }

  get text() { return this.input.text.slice(this.from, this.to); }
  get namedChildren() { return this.children.filter(child => child.isNamed); }
  get firstNamedChild() { return this.children.find(child => child.isNamed) || null; }
  fieldNameForChild(index) { return this.fields[index] ?? null; }
  childrenForFieldName(name) { return this.children.filter((_, i) => this.fields[i] === name); }
  childForFieldName(name) { return this.children[this.fields.indexOf(name)] || null; }
}

function syntaxTree(metadata, {input, root}) {
  const rootNode = new SyntaxNode(metadata, input, root, root.symbol, null);
  // Hidden grammar nodes can form a long chain even in a flat shell script.
  // Track the traversal explicitly so script length cannot exhaust the JS stack.
  function frame(raw, parent, inherited) {
    return {children: raw.children, parent, inherited, index: 0, structural: 0,
      aliases: metadata.aliases[raw.production], fields: metadata.fields[raw.production]};
  }
  const stack = [frame(root, rootNode, null)];
  while (stack.length) {
    const current = stack.at(-1);
    if (current.index >= (current.children?.length ?? 0)) {
      stack.pop();
      continue;
    }
    const child = current.children[current.index++];
    const alias = !child.extra && current.aliases?.[current.structural];
    if (!child.extra) current.structural++;
    const field = current.fields?.find(([, index, indirect]) =>
      !indirect && index === current.structural - 1)?.[0] ?? current.inherited;
    const symbol = alias || child.symbol;
    let parent = current.parent;
    let inherited = field;
    if (alias || symbol === ERROR || (metadata.flags[symbol] & 1)) {
      const visible = new SyntaxNode(metadata, input, child, symbol, parent);
      parent.children.push(visible);
      parent.fields.push(field);
      parent = visible;
      inherited = null;
    }
    if (child.children?.length) stack.push(frame(child, parent, inherited));
  }
  return {rootNode};
}

module.exports = {syntaxTree};
