import { bufferOf, joinBytes } from '../../bytes.js';

export function writeByteParts(io, parts, fd = 1) {
  // A Windows terminal interprets each byte write in its current code page.
  // Preserve a multibyte console character that spans two parts.
  if (fd === 1 && io.windows && parts.length !== 1 && io.details.terminal().active) {
    const retained = Array.isArray(parts) ? parts : [...parts];
    if (retained.length > 1) {
      io.write(joinBytes(retained).buffer, fd);
      return;
    }
    parts = retained;
  }
  for (const part of parts) io.write(bufferOf(part), fd);
}
