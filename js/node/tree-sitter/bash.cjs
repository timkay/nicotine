// Tree-sitter Bash adapter using the original C parser and grammar. The exposed
// node operations are those needed by shell analysis; unsupported Node package
// APIs should be added with differential tests, not silently emulated.
function createParserClass(libraryPath) {
  const lib = Native.library(libraryPath);
  const nodeType = ['u32', 'u32', 'u32', 'u32', 'ptr', 'ptr'];
  const node = raw => Native.struct(nodeType, raw);
  const trees = new FinalizationRegistry(tree => lib.ts_tree_delete(tree));
  const parsers = new FinalizationRegistry(parser => lib.ts_parser_delete(parser));

  class SyntaxNode {
    constructor(tree, raw) { this.tree = tree; this.raw = raw; }
    get type() { return lib.str.ts_node_type(node(this.raw)); }
    get text() {
      const start = lib.u32.ts_node_start_byte(node(this.raw));
      const end = lib.u32.ts_node_end_byte(node(this.raw));
      return new TextDecoder('utf-8', {ignoreBOM: true}).decode(this.tree.bytes.subarray(start, end));
    }
    get parent() { return this.tree.wrap(lib.ts_node_parent.returns(nodeType)(node(this.raw))); }
    get children() {
      const count = lib.u32.ts_node_child_count(node(this.raw));
      return Array.from({length: count}, (_, index) =>
        this.tree.wrap(lib.ts_node_child.returns(nodeType)(node(this.raw), Native.u32(index))));
    }
    walk() {
      let parent, current = this, children, index = -1;
      return {
        gotoFirstChild() {
          const descendants = current.children;
          if (!descendants.length) return false;
          parent = current;
          children = descendants;
          index = 0;
          current = children[0];
          return true;
        },
        gotoNextSibling() {
          if (!children || index + 1 >= children.length) return false;
          current = children[++index];
          return true;
        },
        get currentFieldName() {
          if (!parent) return null;
          return lib.str.ts_node_field_name_for_child(node(parent.raw), Native.u32(index));
        },
        get currentNode() { return current; }
      };
    }
    get namedChildren() {
      const count = lib.u32.ts_node_named_child_count(node(this.raw));
      return Array.from({length: count}, (_, index) =>
        this.tree.wrap(lib.ts_node_named_child.returns(nodeType)(node(this.raw), Native.u32(index))));
    }
    get firstNamedChild() { return this.namedChildren[0] || null; }
    childForFieldName(name) {
      const length = new TextEncoder().encode(name).length;
      return this.tree.wrap(lib.ts_node_child_by_field_name.returns(nodeType)(node(this.raw), name, Native.u32(length)));
    }
    childrenForFieldName(name) {
      return this.children.filter((_, index) =>
        lib.str.ts_node_field_name_for_child(node(this.raw), Native.u32(index)) === name);
    }
  }

  class Tree {
    constructor(pointer, bytes) {
      this.pointer = pointer;
      this.bytes = bytes;
      this.nodes = new Map();
      trees.register(this, pointer);
    }
    wrap(raw) {
      if (lib.u8.ts_node_is_null(node(raw))) return null;
      // Return the same wrapper for the same native node, so WeakSet identity
      // remains stable when analysis accesses children through multiple paths.
      const key = Array.from(new Uint8Array(raw), byte => byte.toString(16).padStart(2, '0')).join('');
      if (!this.nodes.has(key)) this.nodes.set(key, new SyntaxNode(this, raw));
      return this.nodes.get(key);
    }
    get rootNode() { return this.wrap(lib.ts_tree_root_node.returns(nodeType)(this.pointer)); }
  }

  return class Parser {
    constructor() {
      this.pointer = lib.ptr.ts_parser_new();
      if (Native.isNull(this.pointer)) throw Error('Cannot create Tree-sitter parser');
      parsers.register(this, this.pointer);
    }
    setLanguage(language) {
      if (language !== 'bash' || !lib.u8.ts_parser_set_language(this.pointer, lib.ptr.tree_sitter_bash()))
        throw Error('Unsupported Tree-sitter language');
    }
    parse(text) {
      if (typeof text !== 'string') throw new TypeError('Parser input must be a string');
      const bytes = new TextEncoder().encode(text);
      const pointer = lib.ptr.ts_parser_parse_string(this.pointer, null, bytes.buffer, Native.u32(bytes.length));
      if (Native.isNull(pointer)) throw Error('Tree-sitter parsing failed');
      return new Tree(pointer, bytes);
    }
  };
}
module.exports = {createParserClass};
