import {memoryReader, outputPointer, utf8} from './text.js';

// Consume an owned GError returned through a GError** output parameter.
export function takeErrorMessage(output, fallback) {
  const error = outputPointer(output);
  if (Native.isNull(error)) return fallback;
  const glib = Native.library('libglib-2.0.so.0');
  try {
    const libc = Native.library('libc.so.6');
    const read = memoryReader(libc);
    // On supported Linux targets the message pointer follows domain and code.
    const message = outputPointer(read(error, 8, 8));
    return utf8(read(message, Number(libc.u64.strlen(message)))) || fallback;
  } finally { glib.void.g_error_free(error); }
}
