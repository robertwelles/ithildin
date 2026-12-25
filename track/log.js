// Append-only event log, one JSON object per line.

import fs from 'node:fs';
import path from 'node:path';

export class EventLog {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.fd = fs.openSync(file, 'a+');
  }

  /** Replay every saved event. A half-written last line, left by a crash, is cut off. */
  replay(apply) {
    const data = fs.readFileSync(this.file);
    const end = data.lastIndexOf(10) + 1;
    if (end < data.length) fs.ftruncateSync(this.fd, end);
    let n = 0;
    for (const line of data.subarray(0, end).toString('utf8').split('\n')) {
      if (!line) continue;
      n++;
      try { apply(JSON.parse(line)); } catch (e) { throw new Error(`${this.file} line ${n}: ${e.message}`); }
    }
    return n;
  }

  append(events) {
    if (!events.length) return;
    fs.writeFileSync(this.fd, events.map((e) => `${JSON.stringify(e)}\n`).join(''));
    fs.fsyncSync(this.fd);
  }

  close() { fs.closeSync(this.fd); }
}
