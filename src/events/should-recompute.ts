import { changedKeyCounts, iterations } from "./iteration.js";
import { ReadLog, WriteLog } from "./types.js";

type Deltas = Map<unknown, number>;

function netKeysChanged(writes: Deltas) {
  for (const delta of writes.values()) {
    if (delta !== 0) return true;
  }
  return false;
}

export function keysChanged(writes: Deltas, reads: object) {
  const changed = iterations.get(writes)?.changedSinceRead(reads);
  if (changed !== undefined) return changed;
  let count = changedKeyCounts.get(writes);
  if (count === undefined) {
    count = 0;
    for (const delta of writes.values()) {
      if (delta !== 0) count++;
    }
    changedKeyCounts.set(writes, count);
  }
  return count > 0;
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
  checkKeys: typeof keysChanged = keysChanged,
): boolean => {
  const targets = writeLog.size <= readLog.size ? writeLog : readLog;
  for (const target of targets.keys()) {
    const reads = readLog.get(target);
    const writes = writeLog.get(target);
    if (!reads || !writes) continue;

    if (reads.keys && checkKeys(writes, reads)) return true;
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

// Callers can edit or construct logs. Only the supplied deltas are
// authoritative outside the emitter's own action and dispatch lifecycle.
export const shouldRecompute = (writeLog: WriteLog, readLog: ReadLog) =>
  checkChanges(writeLog, readLog, netKeysChanged);
