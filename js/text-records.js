// Split each decoded chunk in bulk. Only an unfinished record spans reads.
export class TextRecords {
  constructor(separator = '\n') {
    this.separator = separator;
    this.parts = [];
    this.length = 0;
  }

  read(text) {
    const records = text.split(this.separator);
    const tail = records.pop();
    if (records.length && this.parts.length) {
      this.parts.push(records[0]);
      records[0] = this.finish();
    }
    if (tail) {
      this.parts.push(tail);
      this.length += tail.length;
    }
    return records;
  }

  finish() {
    const record = this.parts.join('');
    this.parts.length = 0;
    this.length = 0;
    return record;
  }
}
