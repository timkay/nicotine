// The Exec value as supplied to a key-file writer. Field codes such as %u
// are appended by the caller; percent signs in literal arguments stay literal.
export function desktopCommand(args) {
  const quote = value => '"' + value.replace(/([\\"`$])/g, '\\$1').replaceAll('%', '%%') + '"';
  return args.map(quote).join(' ');
}

// Raw desktop files require one additional layer of key-file escaping.
export function desktopString(value) {
  return value.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\r', '\\r');
}

// Keep translated keys, comments, and secondary desktop actions intact.
export function desktopGroup(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf('[Desktop Entry]');
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith('[')) end++;
  const group = lines.slice(start + 1, end);
  const indexOf = key => group.findIndex(line => {
    const separator = line.indexOf('=');
    return separator >= 0 && line.slice(0, separator).trim() === key;
  });
  return {
    get(key) {
      const line = group[indexOf(key)];
      return line === undefined ? '' : line.slice(line.indexOf('=') + 1).trim();
    },
    update(fields) {
      for (const [key, value] of Object.entries(fields)) {
        const index = indexOf(key);
        if (value === null) {
          if (index >= 0) group.splice(index, 1);
        } else if (index < 0) group.unshift(key + '=' + value);
        else group[index] = key + '=' + value;
      }
      return [...lines.slice(0, start + 1), ...group, ...lines.slice(end)].join(text.includes('\r\n') ? '\r\n' : '\n');
    }
  };
}
