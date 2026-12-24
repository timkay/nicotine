"""Read a deliberately small, ordinary JavaScript platform selector.

Only a complete selector module in the documented form is recognized. This is
not a JavaScript evaluator: comments, strings, or arbitrary expressions cannot
be mistaken for conditional dependencies. The build parser in dynamic_imports.py
follows local literal imports in ordinary modules.
"""
import re


IDENTIFIER = r'[A-Za-z_$][A-Za-z0-9_$]*'
STRING = r"(?:'[^'\\\r\n]*'|\"[^\"\\\r\n]*\")"
BRANCH = (rf'nicotine\s*\.\s*platform\s*===\s*({STRING})\s*\?\s*'
          rf'import\s*\(\s*({STRING})\s*\)\s*:\s*')
PREFIX = rf'\s*export\s+const\s*\{{\s*{IDENTIFIER}(?:\s*,\s*{IDENTIFIER})*\s*\}}\s*=\s*await\s*\('
REJECTION = (rf'Promise\s*\.\s*reject\s*\(\s*new\s+Error\s*\(\s*{STRING}\s*\+\s*'
             r'nicotine\s*\.\s*platform\s*\)\s*\)')
FALLBACK = rf'import\s*\(\s*(?P<fallback>{STRING})\s*\)'
SELECTOR = PREFIX + rf'\s*((?:{BRANCH})+)(?:{REJECTION}|{FALLBACK})\s*\)\s*;\s*'


def relative_module(literal):
    path = literal[1:-1]
    if not path.startswith(('./', '../')) or '\0' in path:
        raise ValueError('Platform selectors require relative module paths')
    return path


def platform_imports(source, platform):
    """Return selected literal import paths, or None for an ordinary module."""
    match = re.fullmatch(SELECTOR, source)
    if not match:
        # A changed selector must not silently produce an incomplete bundle.
        if re.match(PREFIX, source):
            raise ValueError('Unsupported platform selector; use the form in docs/MODULES.md')
        return None
    imports = {}
    for system, path in re.findall(BRANCH, match.group(1)):
        system = system[1:-1]
        if system not in ('linux', 'macos', 'windows', 'android', 'ios') or system in imports:
            raise ValueError('Invalid or duplicate selector platform: ' + system)
        imports[system] = relative_module(path)
    fallback = relative_module(match['fallback']) if match['fallback'] is not None else None
    if platform in imports:
        return [imports[platform]]
    if fallback is not None:
        return [fallback]
    raise ValueError('No adapter for platform: ' + platform)
