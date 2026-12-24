// Dialogs and command-line summaries show the message without stack frames.
export function errorMessage(error) {
  try { return String(error?.message || error); }
  catch { return '[unprintable error]'; }
}

// QuickJS stacks contain frames only. Other engines include the error in the first line.
export function errorDescription(error) {
  let description, stack;
  try { description = String(error); }
  catch { description = '[unprintable error]'; }
  try { stack = error?.stack; }
  catch { return description; }
  if (typeof stack !== 'string' || !stack) return description;
  if (stack === description || stack.startsWith(description + '\n')) return stack;
  return description + '\n' + stack;
}
