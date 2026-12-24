// RFC 6455 framing for the local browser connection. Large server payloads
// arrive in buffers with ten reserved bytes, so framing does not copy pixels.
export function binaryFrame(buffer, length) {
  const header = length < 126 ? 2 : length <= 65535 ? 4 : 10;
  const offset = 10 - header, view = new DataView(buffer, offset);
  view.setUint8(0, 0x82);
  view.setUint8(1, header === 2 ? length : header === 4 ? 126 : 127);
  if (header === 4) view.setUint16(2, length);
  if (header === 10) { view.setUint32(2, 0); view.setUint32(6, length); }
  return new Uint8Array(buffer, offset, header + length);
}
export function controlFrame(opcode, payload = new Uint8Array(0)) {
  if (payload.length > 125) throw Error('Oversized WebSocket control frame');
  const bytes = new Uint8Array(payload.length + 2);
  bytes[0] = 0x80 | opcode; bytes[1] = payload.length; bytes.set(payload, 2);
  return bytes;
}

export class ClientFrames {
  constructor(message, control) {
    this.message = message; this.control = control;
    this.buffer = new Uint8Array(0);
    this.fragments = []; this.fragmentBytes = 0; this.opcode = 0;
  }
  feed(bytes) {
    if (this.buffer.length + bytes.length > 1048590) throw Error('WebSocket input exceeds limit');
    const buffer = new Uint8Array(this.buffer.length + bytes.length);
    buffer.set(this.buffer); buffer.set(bytes, this.buffer.length); this.buffer = buffer;
    let offset = 0;
    while (buffer.length - offset >= 2) {
      const first = buffer[offset], second = buffer[offset + 1];
      const final = !!(first & 128), opcode = first & 15, marker = second & 127;
      if (first & 112 || !(second & 128) || ![0, 1, 2, 8, 9, 10].includes(opcode)) throw Error('Invalid WebSocket frame');
      const header = marker < 126 ? 2 : marker === 126 ? 4 : 10;
      if (buffer.length - offset < header + 4) break;
      const view = new DataView(buffer.buffer, offset);
      let length = marker;
      if (marker === 126) length = view.getUint16(2);
      if (marker === 127) {
        if (view.getUint32(2)) throw Error('WebSocket frame exceeds limit');
        length = view.getUint32(6);
      }
      if (length > 1048576 || marker === 126 && length < 126 || marker === 127 && length <= 65535) throw Error('Invalid WebSocket length');
      if (opcode >= 8 && (!final || length > 125 || opcode === 8 && length === 1)) throw Error('Invalid WebSocket control frame');
      if (buffer.length - offset < header + 4 + length) break;
      const mask = offset + header, payload = buffer.slice(mask + 4, mask + 4 + length);
      for (let index = 0; index < length; index++) payload[index] ^= buffer[mask + index % 4];
      offset += header + 4 + length;
      if (opcode >= 8) {
        this.control(opcode, payload);
        if (opcode === 8) { offset = buffer.length; break; }
        continue;
      }
      if (opcode === 0 ? !this.opcode : this.opcode) throw Error('Invalid WebSocket continuation');
      if (opcode) this.opcode = opcode;
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > 1048576) throw Error('WebSocket message exceeds limit');
      this.fragments.push(payload);
      if (final) {
        const message = this.fragments.length === 1 ? payload : new Uint8Array(this.fragmentBytes);
        if (this.fragments.length > 1) {
          let destination = 0;
          for (const fragment of this.fragments) { message.set(fragment, destination); destination += fragment.length; }
        }
        const type = this.opcode;
        this.fragments = []; this.fragmentBytes = 0; this.opcode = 0;
        this.message(type, message);
      }
    }
    this.buffer = buffer.subarray(offset);
  }
}
