import { ReadLog, WriteLog } from "./types.js";

// Mid-action iteration needs the changes since that read. Record positions
// instead of copying all previous writes on every size or keys access.
type Deltas = Map<unknown, number>;
export const keyJournals = new WeakMap<Deltas, {
  positions: WeakMap<object, number>;
  changes: [unknown, number][];
}>();

function keysChanged(
  writes: Deltas,
  reads: object,
  stableKeys?: WeakSet<Deltas>,
) {
  const journal = keyJournals.get(writes);
  const start = journal?.positions.get(reads);
  if (!journal || start === undefined) {
    if (stableKeys?.has(writes)) return false;
    for (const delta of writes.values()) {
      if (delta !== 0) return true;
    }
    stableKeys?.add(writes);
    return false;
  }
  if (start === journal.changes.length) return false;
  const net: Deltas = new Map();
  for (let i = start; i < journal.changes.length; i++) {
    const [key, delta] = journal.changes[i];
    const value = (net.get(key) ?? 0) + delta;
    if (value) net.set(key, value);
    else net.delete(key);
  }
  return net.size > 0;
}

const getValue = (target: object, prop: PropertyKey) =>
  target instanceof Map ? target.get(prop) : Reflect.get(target, prop);

const hasValue = (target: object, prop: PropertyKey) =>
  target instanceof Map || target instanceof Set
    ? target.has(prop)
    : Reflect.has(target, prop);

// A small selector may be compared with a large import, or a single write
// with an entire serialized store. Walk the smaller side at both levels.
export const checkChanges = (
  writeLog: WriteLog,
  readLog: ReadLog,
  stableKeys?: WeakSet<Deltas>,
): boolean => {
  const targets = writeLog.size <= readLog.size ? writeLog : readLog;
  for (const target of targets.keys()) {
    const reads = readLog.get(target);
    const writes = writeLog.get(target);
    if (!reads || !writes) continue;

    if (reads.keys && keysChanged(writes, reads, stableKeys)) return true;
    const { get, has } = reads;
    if ((get?.size ?? 0) + (has?.size ?? 0) < writes.size) {
      if (get) {
        for (const [prop, value] of get) {
          if (writes.has(prop) && value !== getValue(target, prop)) return true;
        }
      }
      if (has) {
        for (const [prop, value] of has) {
          if (writes.has(prop) && value !== hasValue(target, prop)) return true;
        }
      }
    } else {
      for (const prop of writes.keys()) {
        if (get?.has(prop) && get.get(prop) !== getValue(target, prop)) {
          return true;
        }
        if (has?.has(prop) && has.get(prop) !== hasValue(target, prop)) {
          return true;
        }
      }
    }
  }
  return false;
};

export const shouldRecompute = (writeLog: WriteLog, readLog: ReadLog) =>
  checkChanges(writeLog, readLog);
