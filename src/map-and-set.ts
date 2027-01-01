// deno-lint-ignore-file no-explicit-any
import readEmitter from "./events/read-emitter.js";
import writeEmitter from "./events/write-emitter.js";

// Capture every removed key, but notify observers only after the collection
// is empty. Otherwise a computed value can cache the pre-clear state.
const clear = writeEmitter.action(
  (target: Map<PropertyKey, unknown> | Set<PropertyKey>) => {
    for (const key of target.keys()) {
      writeEmitter.emit({ target, prop: key, value: -1 });
    }
    target.clear();
  },
);

export const mapGet = <V>(target: Map<PropertyKey, V>, prop: PropertyKey) => {
  const r = Reflect.get(target, prop, target);
  if (typeof r === "function") {
    switch (prop) {
      case "get": {
        return (key: PropertyKey) => {
          const r = target.get(key);
          readEmitter.emitGet({ target, prop: key, value: r });
          return r;
        };
      }
      case "set": {
        return (key: PropertyKey, value: any) => {
          const has = target.has(key);
          const r = target.set(key, value);
          writeEmitter.emit({ target, prop: key, value: has ? 0 : 1 });
          return r;
        };
      }
      case "has": {
        return (key: PropertyKey) => {
          const r = target.has(key);
          readEmitter.emitHas({ target, prop: key, value: r });
          return r;
        };
      }
      case "delete": {
        return (key: PropertyKey) => {
          const r = target.delete(key);
          writeEmitter.emit({ target, prop: key, value: r ? -1 : 0 });
          return r;
        };
      }
      case "keys": {
        return () => {
          const r = target.keys();
          readEmitter.emitKeys({ target });
          return r;
        };
      }
      case "clear": {
        return () => clear(target);
      }
      case "values":
      case "entries":
      case Symbol.iterator:
      case "forEach": {
        return (...args: any[]) => {
          const r = Reflect.get(target, prop).apply(target, args);
          if (!readEmitter.capturing) return r;
          readEmitter.emitKeys({ target });
          for (const key of target.keys()) {
            readEmitter.emitGet({
              target,
              prop: key,
              value: target.get(key),
            });
          }
          return r;
        };
      }
      default: {
        return r.bind(target);
      }
    }
  }
  if (prop === "size") {
    readEmitter.emitKeys({ target });
  }
  return r;
};

export const setGet = (target: Set<PropertyKey>, prop: PropertyKey) => {
  const r = Reflect.get(target, prop, target);
  if (typeof r === "function") {
    switch (prop) {
      case "add": {
        return (key: PropertyKey) => {
          const has = target.has(key);
          const r = target.add(key);
          writeEmitter.emit({ target, prop: key, value: has ? 0 : 1 });
          return r;
        };
      }
      case "has": {
        return (key: PropertyKey) => {
          const r = target.has(key);
          readEmitter.emitHas({ target, prop: key, value: r });
          return r;
        };
      }
      case "delete": {
        return (key: PropertyKey) => {
          const r = target.delete(key);
          writeEmitter.emit({ target, prop: key, value: r ? -1 : 0 });
          return r;
        };
      }
      case "clear": {
        return () => clear(target);
      }
      case "keys":
      case "values":
      case "entries":
      case Symbol.iterator:
      case "forEach": {
        return (...args: any[]) => {
          const r = Reflect.get(target, prop).apply(target, args);
          readEmitter.emitKeys({ target });
          return r;
        };
      }
      default: {
        return r.bind(target);
      }
    }
  }
  if (prop === "size") {
    readEmitter.emitKeys({ target });
  }
  return r;
};
