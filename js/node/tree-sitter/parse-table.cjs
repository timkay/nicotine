function loadTables(filename) {
  const fs = require('node:fs');
  const {symbolGroups, layouts, rows: inlineRows, stateRowsFile, lexerModes, modeByState,
    actions, tree, tokenCount, externalSymbols, externalMasks} = JSON.parse(fs.readFileSync(filename, 'utf8'));

  // A layout groups symbols sharing a transition. Build its symbol-to-slot
  // index once, when the first state that uses it is encountered.
  const indexed = [];
  function slotsFor(index) {
    if (indexed[index]) return indexed[index];
    const layout = layouts[index];
    const groups = symbolGroups ? layout.map(id => symbolGroups[id]) : layout;
    const length = groups.reduce((size, symbols) => Math.max(size, symbols.at(-1) + 1), 0);
    const slots = groups.length <= 255 ? new Uint8Array(length) : new Uint16Array(length);
    groups.forEach((symbols, group) => {
      for (const symbol of symbols) slots[symbol] = group + 1;
    });
    layouts[index] = null;
    return indexed[index] = slots;
  }

  let rows = inlineRows;
  if (stateRowsFile) {
    const path = require('node:path');
    const lines = fs.readFileSync(path.join(path.dirname(filename), stateRowsFile), 'utf8').trimEnd().split('\n');
    rows = new Array(lines.length).fill(null);
    rows.readState = state => {
      const row = JSON.parse(lines[state]);
      row[0] = slotsFor(row[0]);
      lines[state] = null;
      return rows[state] = row;
    };
  } else {
    // Existing self-contained tables supply already decoded state rows.
    for (const row of rows) row[0] = slotsFor(row[0]);
  }
  const modes = modeByState.map(index => lexerModes[index]);
  return {rows, modes, actions, tree, tokenCount, externalSymbols, externalMasks};
}

// Slot zero is reserved for symbols with no transition in the current state.
function lookup(rows, state, symbol) {
  const row = rows[state] || rows.readState(state);
  const slot = row[0][symbol];
  return slot ? row[slot] : 0;
}

module.exports = {loadTables, lookup};
