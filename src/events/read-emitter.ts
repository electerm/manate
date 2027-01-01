import { GetEvent, HasEvent, KeysEvent, ReadLog } from "./types.js";
import writeEmitter from "./write-emitter.js";

function readsFor(log: ReadLog, target: object) {
  let reads = log.get(target);
  if (!reads) log.set(target, reads = {});
  return reads;
}

function mergeReads<K, V>(current: Map<K, V> | undefined, cached: Map<K, V>) {
  if (!current) return new Map(cached);
  for (const [prop, value] of cached) {
    if (!current.has(prop)) current.set(prop, value);
  }
  return current;
}

class ReadEmitter {
  private readLogs: ReadLog[] = [];

  get capturing() {
    return this.readLogs.length > 0;
  }

  // A computed cache hit still depends on the reads that produced its value.
  // Fill gaps in each capture without replacing newer reads or sharing maps.
  replay(reads: ReadLog) {
    for (const log of this.readLogs) {
      for (const [target, { get, has, keys }] of reads) {
        const current = readsFor(log, target);
        if (keys && !current.keys) {
          current.keys = true;
          writeEmitter.recordKeyRead(target, current);
        }
        if (get) current.get = mergeReads(current.get, get);
        if (has) current.has = mergeReads(current.has, has);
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
      const reads = readsFor(log, ke.target);
      reads.keys = true;
      writeEmitter.recordKeyRead(ke.target, reads);
    }
  }
}

const readEmitter = new ReadEmitter();
export const capture = readEmitter.capture.bind(readEmitter);

export default readEmitter;
