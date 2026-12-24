"""Discover literal JNI class dependencies without executing JavaScript.

Source discovery is confined to java/ trees owned by included components. APK
validation uses real SDK, dependency JAR and compiled class inventories, never
package-name allowlists. Dynamic class names retain explicit declarations.
"""
import ast
from pathlib import Path
import re
import zipfile

IDENTIFIER = re.compile(r'[A-Za-z_$][A-Za-z0-9_$]*')
CLASS = re.compile(r'[A-Za-z_$][A-Za-z0-9_$]*(?:/[A-Za-z_$][A-Za-z0-9_$]*)*')


def tokens(source):
    """Small lexical reader: skip comments/regex/text, retain template expressions."""
    result = []
    position = 0

    def read(stop_at_brace=False):
        nonlocal position
        depth = 0
        previous = ''
        parentheses = []
        while position < len(source):
            char = source[position]
            if char.isspace():
                position += 1
                continue
            if source.startswith('//', position):
                end = source.find('\n', position)
                position = len(source) if end < 0 else end + 1
                continue
            if source.startswith('/*', position):
                end = source.find('*/', position + 2)
                position = len(source) if end < 0 else end + 2
                continue
            if char in "'\"":
                start = position
                position += 1
                while position < len(source):
                    current = source[position]
                    position += 1
                    if current == '\\':
                        position += 1
                    elif current == char:
                        break
                try:
                    value = ast.literal_eval(source[start:position])
                except (ValueError, SyntaxError):
                    value = None
                result.append(('string', value))
                previous = 'value'
                continue
            if char == '`':
                position += 1
                while position < len(source):
                    if source[position] == '\\':
                        position += 2
                    elif source[position] == '`':
                        position += 1
                        break
                    elif source.startswith('${', position):
                        position += 2
                        result.append(('punct', ';'))
                        read(True)
                        result.append(('punct', ';'))
                    else:
                        position += 1
                previous = 'value'
                continue
            if char == '/' and previous in ('', '(', '[', '{', '=', ':', ',', ';', '!', '?', '&&', '||', 'return', 'throw', 'case', '=>', 'control-end'):
                position += 1
                bracket = False
                while position < len(source):
                    current = source[position]
                    position += 1
                    if current == '\\':
                        position += 1
                    elif current == '[':
                        bracket = True
                    elif current == ']':
                        bracket = False
                    elif current == '/' and not bracket:
                        while position < len(source) and source[position].isalpha():
                            position += 1
                        break
                previous = 'value'
                continue
            match = IDENTIFIER.match(source, position)
            if match:
                previous = match.group()
                result.append(('identifier', previous))
                position = match.end()
                continue
            if char == '}' and stop_at_brace and depth == 0:
                position += 1
                return
            if char == '{':
                depth += 1
            elif char == '}':
                depth -= 1
            punctuation = source[position:position+2] if source[position:position+2] in ('&&', '||', '=>') else char
            if char == '(':
                parentheses.append(previous in ('if', 'while', 'for', 'with', 'switch', 'catch'))
            control_end = char == ')' and parentheses and parentheses.pop()
            previous = 'control-end' if control_end else punctuation
            position += len(punctuation)
            result.append(('punct', punctuation))
    read()
    return result


def literal_classes(source):
    items = tokens(source)
    names = set()
    for index in range(len(items) - 5):
        if (items[index:index+4] == [('identifier', 'Java'), ('punct', '.'), ('identifier', 'type'), ('punct', '(')]
                and (index == 0 or items[index-1] != ('punct', '.'))
                and items[index+4][0] == 'string' and items[index+5] == ('punct', ')')):
            name = items[index+4][1]
            if not isinstance(name, str) or not CLASS.fullmatch(name):
                raise ValueError('Invalid literal Java.type class name: ' + repr(name))
            names.add(name)
    return names


def references(modules, components):
    """Return class -> referring files, including explicit computed-name roots."""
    result = {}
    for path in sorted(modules):
        for name in literal_classes(path.read_text(encoding='utf-8')):
            result.setdefault(name, []).append(path)
    for resource, metadata in components.items():
        declarations = metadata.get('android_classes', [])
        if not isinstance(declarations, list):
            raise ValueError('android_classes must be a list: ' + str(resource))
        for name in declarations:
            if not isinstance(name, str) or not CLASS.fullmatch(name):
                raise ValueError('Invalid android_classes entry in ' + str(resource))
            result.setdefault(name, []).append(resource)
    return result


def discover_sources(modules, components, declared_sources=()):
    roots = sorted({resource.parent / 'java' for resource in components})
    found = set()
    for name in references(modules, components):
        # A member class lives in its outer class's source file.
        relative = name.split('$', 1)[0] + '.java'
        candidates = [root / relative for root in roots if (root / relative).is_file()]
        for path in candidates:
            root = next(root for root in roots if path.is_relative_to(root))
            if not path.resolve().is_relative_to(root.resolve()):
                raise ValueError('Java source escapes its component: ' + str(path))
        if len(candidates) > 1:
            raise ValueError('Ambiguous Java source for ' + name + ': ' + ', '.join(map(str, candidates)))
        if candidates:
            found.add(candidates[0])
    # Follow Java imports and same-package helper types too. Sources remain
    # confined to included owners, never a repository-wide class-name search.
    inventory = {}
    for root in roots:
        for path in root.rglob('*.java'):
            inventory.setdefault(path.relative_to(root).as_posix()[:-5], []).append(path)
    pending = list(found | set(declared_sources))
    scanned = set()
    for path in pending:
        if path in scanned:
            continue
        scanned.add(path)
        items = tokens(path.read_text(encoding='utf-8'))
        identifiers = {value for kind, value in items if kind == 'identifier'}
        dotted = ''.join(value or '' for kind, value in items if kind != 'string')
        package_name, imports = '', []
        for index, item in enumerate(items):
            if item not in (('identifier','package'), ('identifier','import')):
                continue
            parts = []
            for kind, value in items[index+1:]:
                if value == ';':
                    break
                if value != 'static':
                    parts.append(value or '')
            name = ''.join(parts).replace('.', '/')
            if item[1] == 'package':
                package_name = name
            else:
                imports.append(name)
        for name, candidates in inventory.items():
            parent, _, simple = name.rpartition('/')
            referenced = (simple in identifiers and (parent == package_name or parent + '/*' in imports)
                          or any(value == name or value.startswith(name + '/') or value.startswith(name + '$') for value in imports)
                          or name.replace('/', '.') in dotted)
            if not referenced:
                continue
            if len(candidates) > 1:
                raise ValueError('Ambiguous Java source for ' + name)
            if candidates[0] not in found:
                found.add(candidates[0])
                pending.append(candidates[0])
    return sorted(found)


def validate_classes(modules, components, classes, jars):
    """Run after javac; include inner classes, SDK classes and external providers."""
    available = {path.relative_to(classes).as_posix()[:-6] for path in classes.rglob('*.class')}
    for path in jars:
        with zipfile.ZipFile(path) as archive:
            available.update(name[:-6] for name in archive.namelist() if name.endswith('.class'))
    missing = {name: origins for name, origins in references(modules, components).items() if name not in available}
    if missing:
        details = '\n'.join(name + ' referenced by ' + ', '.join(map(str, origins)) for name, origins in sorted(missing.items()))
        raise ValueError('Unresolved Java class dependencies:\n' + details +
                         '\nAdd source under the owning component\'s java/ tree or declare the external Android artifact.')
