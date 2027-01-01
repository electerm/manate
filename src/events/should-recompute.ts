import { ReadLog, WriteLog } from "./types.js";

// Only an iteration read made after writes in the same action needs a
// baseline. Keep it scoped to that write map, outside the public log shape.
type Deltas = Map<unknown, number>;
export const keyBaselines = new WeakMap<Deltas, WeakMap<object, Deltas>>();

const getValue = (target: object, prop: PropertyKey) =>
  target instanceof Map ? target.get(prop) : Reflect.get(target, prop);

const hasValue = (target: object, prop: PropertyKey) =>
  target instanceof Map || target instanceof Set
    ? target.has(prop)
    : Reflect.has(target, prop);

// A small selector may be compared with a large import, or a single write
// with an entire serialized store. Walk the smaller side at both levels.
export const shouldRecompute = (
  writeLog: WriteLog,
  readLog: ReadLog,
): boolean => {
  const targets = writeLog.size <= readLog.size ? writeLog : readLog;
  for (const target of targets.keys()) {
    const reads = readLog.get(target);
    const writes = writeLog.get(target);
    if (!reads || !writes) continue;

    if (reads.keys) {
      const baseline = keyBaselines.get(writes)?.get(reads);
      for (const [key, delta] of writes) {
        if (delta !== (baseline?.get(key) ?? 0)) return true;
      }
    }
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
