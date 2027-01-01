// deno-lint-ignore-file no-explicit-any
import { Listener, singleWrite, Subscriptions } from "./subscriptions.js";
import { checkChanges, keysChanged } from "./should-recompute.js";
import { changedKeyCounts, IterationHistory, iterations } from "./iteration.js";
import { ReadLog, WriteEvent, WriteLog } from "./types.js";

class WriteEmitter {
  private writeLogs: (WriteLog | undefined)[] = [];
  private ignoreCounter = 0;
  private listeners = new Subscriptions();

  action<T extends (...args: any[]) => any>(fn: T): T {
    const { writeLogs, listeners } = this;
    return function (this: object, ...args: any[]) {
      // Wrapped methods only return the result. Reuse an enclosing action,
      // and allocate a log only if the outermost method actually writes.
      if (writeLogs.length) return fn.apply(this, args);
      writeLogs.push(undefined);
      try {
        return fn.apply(this, args);
      } finally {
        const log = writeLogs.pop();
        if (log) listeners.notify(log);
      }
    } as unknown as T;
  }

  runInAction<T>(f: () => T): [T, WriteLog] {
    const writeLog = new Map();
    this.writeLogs.push(writeLog);
    try {
      return [f(), writeLog];
    } finally {
      this.writeLogs.pop();
      if (!this.writeLogs.length && writeLog.size) {
        this.listeners.notify(writeLog);
      }
    }
  }

  hasPendingChanges(reads: ReadLog) {
    // The outer log includes writes from every nested action.
    const pending = this.writeLogs[0];
    return !!pending && checkChanges(pending, reads);
  }

  recordKeyRead(target: object, reads: { keys?: boolean }) {
    for (const log of this.writeLogs) {
      const writes = log?.get(target);
      if (!writes) continue;
      let history = iterations.get(writes);
      if (!history) iterations.set(writes, history = new IterationHistory());
      const changed = !!reads.keys && keysChanged(writes, reads);
      history.read(reads, changed);
    }
    reads.keys = true;
  }

  ignore<T>(f: () => T): T {
    this.ignoreCounter++;
    try {
      return f();
    } finally {
      this.ignoreCounter--;
    }
  }

  on(listener: Listener) {
    this.listeners.on(listener);
  }

  observe(listener: () => void, reads: ReadLog) {
    this.listeners.on(listener, reads);
  }

  onInvalidate(listener: () => void, reads: ReadLog) {
    this.listeners.on(listener, reads, "invalidate");
  }

  update(listener: Listener, reads: ReadLog) {
    this.listeners.update(listener, reads);
  }

  off(listener: Listener) {
    this.listeners.off(listener);
  }

  emit(me: WriteEvent) {
    if (this.ignoreCounter > 0) {
      return;
    }
    if (!this.writeLogs.length) {
      if (this.listeners.size) this.listeners.notify(singleWrite(me), me);
    } else {
      for (let i = 0; i < this.writeLogs.length; i++) {
        const writeLog = this.writeLogs[i] ??= new Map();
        let writeMap = writeLog.get(me.target);
        if (!writeMap) writeLog.set(me.target, writeMap = new Map());
        const previous = writeMap.get(me.prop) ?? 0;
        const next = previous + me.value;
        writeMap.set(me.prop, next);
        if (me.value) {
          const count = changedKeyCounts.get(writeMap);
          if (count !== undefined) {
            if (previous === 0) changedKeyCounts.set(writeMap, count + 1);
            else if (next === 0) changedKeyCounts.set(writeMap, count - 1);
          }
          iterations.get(writeMap)?.change(me.prop, me.value);
        }
      }
    }
  }
}

const writeEmitter = new WriteEmitter();

export const action = writeEmitter.action.bind(writeEmitter);
export const runInAction = writeEmitter.runInAction.bind(writeEmitter);
export const ignore = writeEmitter.ignore.bind(writeEmitter);

export default writeEmitter;
