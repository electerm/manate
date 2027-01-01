// deno-lint-ignore-file no-explicit-any
import readEmitter, { capture } from "./events/read-emitter.js";
import { shouldRecompute } from "./events/should-recompute.js";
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
  const cache = new WeakMap<object, { value: ReturnType<T>; reads: ReadLog }>();
  return function (this: object) {
    const cached = cache.get(this);
    if (cached) {
      // Notifications wait for the outer action. Read its intermediate state
      // without replacing the cache in case the action restores the old value.
      if (writeEmitter.hasPendingChanges(cached.reads)) return fn.apply(this);
      readEmitter.replay(cached.reads);
      return cached.value;
    }
    const [r, reads] = capture(() => fn.apply(this));
    cache.set(this, { value: r, reads });
    if (!reads.size) return r;
    const listener = () => {
      writeEmitter.off(listener);
      cache.delete(this);
    };
    writeEmitter.onInvalidate(listener, reads);
    return r;
  } as unknown as T;
};
