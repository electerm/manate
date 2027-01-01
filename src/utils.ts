// deno-lint-ignore-file no-explicit-any
import readEmitter, { capture } from "./events/read-emitter.js";
import { checkChanges, shouldRecompute } from "./events/should-recompute.js";
import { ReadLog, WriteLog } from "./events/types.js";
import writeEmitter, { ignore } from "./events/write-emitter.js";
import { Wrapper } from "./wrappers.js";

export { shouldRecompute };

export const run = <T>(
  fn: () => T,
): [r: T, isTrigger: (event: WriteLog) => boolean] => {
  const [r, readLog] = capture(fn);
  const isTrigger = (writeLog: WriteLog) => shouldRecompute(writeLog, readLog);
  return [r, isTrigger];
};

export const autoRun = <T>(fn: () => T, wrapper?: Wrapper) => {
  const rerun = () => {
    const [r, reads] = ignore(() => capture(fn));
    runner.r = r;
    // A delayed wrapper may finish after stop(). Never subscribe it again.
    writeEmitter.update(listener, reads);
  };
  const wrappedRun = wrapper ? wrapper(rerun) : rerun;
  const listener = () => wrappedRun();
  const runner = {
    start: () => {
      const [r, reads] = capture(fn);
      runner.r = r;
      writeEmitter.observe(listener, reads);
    },
    stop: () => {
      writeEmitter.off(listener);
    },
    r: undefined as T | undefined,
  };
  return runner;
};

export const computed = <T extends () => any>(fn: T): T => {
  type Entry = { value: ReturnType<T>; reads: ReadLog };
  const cache = new WeakMap<object, Entry>();
  const batches = new WeakMap<WriteLog, WeakMap<object, Entry>>();
  const evaluate = (receiver: object): Entry => {
    const [value, reads] = capture(() => fn.apply(receiver));
    return { value, reads };
  };
  return function (this: object) {
    let cached = cache.get(this);
    if (cached) {
      // Keep the original entry for a rollback. Nested actions share a
      // second entry for as long as its own dependencies remain current.
      const log = writeEmitter.pendingWrites;
      if (log && checkChanges(log, cached.reads)) {
        let batch = batches.get(log);
        if (!batch) batches.set(log, batch = new WeakMap());
        const current = batch.get(this);
        if (!current || checkChanges(log, current.reads)) {
          const result = evaluate(this);
          batch.set(this, result);
          return result.value;
        }
        cached = current;
      }
      readEmitter.replay(cached.reads);
      return cached.value;
    }
    const entry = evaluate(this);
    cache.set(this, entry);
    if (!entry.reads.size) return entry.value;
    const listener = (log: WriteLog) => {
      const current = batches.get(log)?.get(this);
      if (current && !checkChanges(log, current.reads)) {
        cache.set(this, current);
        if (current.reads.size) writeEmitter.update(listener, current.reads);
        else writeEmitter.off(listener);
        return;
      }
      writeEmitter.off(listener);
      cache.delete(this);
    };
    writeEmitter.onInvalidate(listener, entry.reads);
    return entry.value;
  } as unknown as T;
};
