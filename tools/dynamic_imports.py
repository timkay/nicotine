"""Find local dynamic imports in JavaScript syntax without executing application code."""
from functools import cache
from pathlib import Path
import re
import sys


@cache
def javascript_parser():
    # OS-managed Python environments can keep the build dependencies local.
    local_packages = str(Path(__file__).resolve().parents[1] / '.cache/build/python')
    if local_packages not in sys.path:
        sys.path.append(local_packages)
    try:
        from tree_sitter import Language, Parser
        import tree_sitter_javascript
    except ImportError as error:
        raise RuntimeError('Install the build parser with python3 -m pip install '
                           '--target .cache/build/python -r tools/package-requirements.txt') from error
    return Parser(Language(tree_sitter_javascript.language()))


ESCAPE = re.compile(r'\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])')
ESCAPES = {'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t', 'v': '\v', '0': '\0',
           '\r': '', '\n': '', '\r\n': '', '\u2028': '', '\u2029': ''}


def literal(node):
    if node is None or node.type not in ('string', 'template_string'):
        return None
    if any(child.type == 'template_substitution' for child in node.named_children):
        return None

    def unescape(match):
        value = match[0][1:]
        if value.startswith(('x', 'u')):
            return chr(int(value[1:].strip('{}'), 16))
        return ESCAPES.get(value, value)

    return ESCAPE.sub(unescape, node.text.decode()[1:-1])


def is_platform(node):
    return (node is not None and node.type == 'member_expression' and
            node.child_by_field_name('object').text == b'nicotine' and
            node.child_by_field_name('property').text == b'platform')


def local_constant(node):
    # Limit inference to a preceding const in the same lexical block.
    scope = node.parent
    while scope and scope.type not in ('statement_block', 'program', 'arrow_function',
                                       'function_expression', 'formal_parameters', 'class_body', 'for_statement', 'for_in_statement'):
        scope = scope.parent
    if scope is None or scope.type not in ('statement_block', 'program'):
        return None
    for declaration in scope.named_children:
        if declaration.start_byte >= node.start_byte:
            break
        if declaration.type != 'lexical_declaration' or declaration.children[0].type != 'const':
            continue
        for variable in declaration.named_children:
            if variable.type == 'variable_declarator' and variable.end_byte < node.start_byte:
                if variable.child_by_field_name('name').text == node.text:
                    return variable.child_by_field_name('value')
    return None


def platform_condition(node, platform):
    """Evaluate simple platform guards. Unknown expressions retain both branches."""
    if node is None:
        return None
    if node.type == 'parenthesized_expression':
        inner = next(child for child in node.named_children if child.type != 'comment')
        return platform_condition(inner, platform)
    if node.type == 'identifier':
        return platform_condition(local_constant(node), platform)
    if node.type == 'call_expression':
        method = node.child_by_field_name('function')
        args = node.child_by_field_name('arguments')
        if method.type == 'member_expression' and method.child_by_field_name('property').text == b'includes':
            array = method.child_by_field_name('object')
            values = [literal(child) for child in array.named_children if child.type != 'comment']
            arguments = [child for child in args.named_children if child.type != 'comment']
            if array.type == 'array' and None not in values and len(arguments) == 1 and is_platform(arguments[0]):
                return platform in values
    if node.type == 'binary_expression':
        operator = node.child_by_field_name('operator').text
        left, right = (node.child_by_field_name(name) for name in ('left', 'right'))
        if operator in (b'&&', b'||'):
            left_value = platform_condition(left, platform)
            right_value = platform_condition(right, platform)
            # Each guard may depend on runtime state. A single decisive operand
            # still determines the complete guard for this platform.
            decisive = operator == b'||'
            if left_value is decisive or right_value is decisive:
                return decisive
            if left_value is not None and right_value is not None:
                return not decisive
        if operator in (b'===', b'!=='):
            if is_platform(right):
                left, right = right, left
            value = literal(right)
            if is_platform(left) and value is not None:
                return (value == platform) == (operator == b'===')
    return None


def reachable(node, platform):
    while parent := node.parent:
        if parent.type in ('if_statement', 'ternary_expression'):
            condition = platform_condition(parent.child_by_field_name('condition'), platform)
            if (condition is False and node == parent.child_by_field_name('consequence') or
                    condition is True and node == parent.child_by_field_name('alternative')):
                return False
        if parent.type == 'binary_expression' and node == parent.child_by_field_name('right'):
            operator = parent.child_by_field_name('operator').text
            if operator in (b'&&', b'||'):
                condition = platform_condition(parent.child_by_field_name('left'), platform)
                if (operator == b'&&' and condition is False or
                        operator == b'||' and condition is True):
                    return False
        node = parent
    return True


def dynamic_imports(source, platform):
    if not re.search(r'\bimport[\s\ufeff]*(?:/|\()', source):
        return []
    tree = javascript_parser().parse(source.encode())
    if tree.root_node.has_error:
        raise ValueError('Cannot analyze JavaScript import syntax')
    # A local binding may shadow the runtime global. If this module uses the
    # name in another way, conservatively keep platform-dependent imports.
    global_platform = True
    calls = []
    remaining = [tree.root_node]
    while remaining:
        node = remaining.pop()
        if node.type == 'import' and node.parent.type == 'call_expression':
            calls.append(node.parent.child_by_field_name('arguments'))
        if node.type in ('identifier', 'shorthand_property_identifier_pattern') and node.text == b'nicotine':
            if node.parent.type != 'member_expression' or node.parent.child_by_field_name('object') != node:
                global_platform = False
        remaining.extend(reversed(node.named_children))
    imports = []
    for args in calls:
        arg = next((child for child in args.named_children if child.type != 'comment'), None)
        name = literal(arg)
        if name is None or not name.startswith(('./', '../')):
            continue
        if '\0' in name:
            raise ValueError('NUL in module path')
        if not global_platform or reachable(args, platform):
            imports.append(name)
    return imports
