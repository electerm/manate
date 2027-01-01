import { GetEvent, HasEvent, KeysEvent, ReadLog } from "./types.js";

function readsFor(log: ReadLog, target: object) {
  let reads = log.get(target);
  if (!reads) log.set(target, reads = {});
  return reads;
}

class ReadEmitter {
  private readLogs: ReadLog[] = [];

  get capturing() {
    return this.readLogs.length > 0;
  }

  // A computed cache hit still depends on the reads that produced its value.
  // Replay them into outer captures without sharing their mutable maps.
  replay(reads: ReadLog) {
    if (!this.capturing) return;
    for (const [target, { get, has, keys }] of reads) {
      if (keys) this.emitKeys({ target });
      if (get) {
        for (const [prop, value] of get) this.emitGet({ target, prop, value });
      }
      if (has) {
        for (const [prop, value] of has) this.emitHas({ target, prop, value });
      }
    }
  }

  capture<T>(f: () => T): [T, ReadLog] {
    const readLog = new Map();
    this.readLogs.push(readLog);
    try {
      const r = f();
      return [r, readLog];
    } finally {
      this.readLogs.pop();
    }
  }

  emitGet(ge: GetEvent) {
    for (const log of this.readLogs) {
      const reads = readsFor(log, ge.target);
      (reads.get ??= new Map()).set(ge.prop, ge.value);
    }
  }

  emitHas(he: HasEvent) {
    for (const log of this.readLogs) {
      const reads = readsFor(log, he.target);
      (reads.has ??= new Map()).set(he.prop, he.value);
    }
  }

  emitKeys(ke: KeysEvent) {
    for (const log of this.readLogs) {
      readsFor(log, ke.target).keys = true;
    }
  }
}

const readEmitter = new ReadEmitter();
export const capture = readEmitter.capture.bind(readEmitter);

export default readEmitter;
