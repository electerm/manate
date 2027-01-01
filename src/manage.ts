// deno-lint-ignore-file no-explicit-any
import readEmitter from "./events/read-emitter.js";
import writeEmitter from "./events/write-emitter.js";
import { mapGet, setGet } from "./map-and-set.js";

const proxyMap = new WeakMap<object, object>();
export const isManaged = (target: object) => proxyMap.has(target);

const excludeSet = new WeakSet<object>();
export const exclude = <T extends object>(target: T): T => {
  excludeSet.add(target);
  return target;
};

const reactElementSymbol = Symbol.for("react.element");
const canManage = (obj: any) =>
  obj &&
  (Array.isArray(obj) ||
    obj.toString() === "[object Object]" ||
    obj.toString() === "[object Map]" ||
    obj.toString() === "[object Set]") &&
  obj["$$typeof"] !== reactElementSymbol &&
  !excludeSet.has(obj);

export const manage = <T extends object>(target: T, maxDepth = 10): T => {
  if (maxDepth <= 0 || target === null || typeof target !== "object") {
    return target;
  }
  // return managed if it's already managed
  const cached = proxyMap.get(target);
  if (cached) return cached as T;
  // return target if it cannot be managed
  if (!canManage(target)) {
    return target;
  }

  const managed = new Proxy(target, {
    // read traps
    get: (target: T, prop: PropertyKey, receiver?: T) => {
      if (target instanceof Map) {
        return mapGet(target, prop);
      } else if (target instanceof Set) {
        return setGet(target, prop);
      }
      const r = Reflect.get(target, prop, receiver);
      if (readEmitter.capturing && typeof r !== "function") {
        readEmitter.emitGet({ target, prop, value: r });
      }
      return r;
    },
    has: (target: T, prop: PropertyKey) => {
      const r = Reflect.has(target, prop);
      readEmitter.emitHas({ target, prop, value: r });
      return r;
    },
    ownKeys: (target: T) => {
      readEmitter.emitKeys({ target });
      return Reflect.ownKeys(target);
    },

    // write traps
    defineProperty: (
      target: T,
      prop: PropertyKey,
      descriptor: PropertyDescriptor,
    ): boolean => {
      const has = Reflect.has(target, prop);
      if ("value" in descriptor) {
        descriptor.value = manage(descriptor.value, maxDepth - 1);
      }
      const r = Reflect.defineProperty(target, prop, descriptor);
      writeEmitter.emit({ target, prop, value: !has && r ? 1 : 0 });
      return r;
    },
    deleteProperty: (target: T, prop: PropertyKey) => {
      const has = Reflect.has(target, prop);
      const r = Reflect.deleteProperty(target, prop);
      writeEmitter.emit({ target, prop, value: has && r ? -1 : 0 });
      return r;
    },
  });
  proxyMap.set(target, managed);
  proxyMap.set(managed, managed);

  // Manage own data and batch methods in one pass without invoking getters.
  let seen: Set<PropertyKey> | undefined;
  for (
    let current = target as object | null;
    current && current !== Object.prototype;
    current = Reflect.getPrototypeOf(current)
  ) {
    for (const key of Reflect.ownKeys(current)) {
      if (seen?.has(key)) continue; // instance methods take precedence
      const descriptor = Reflect.getOwnPropertyDescriptor(current, key)!;
      const value = descriptor.value;
      if (typeof value === "function") {
        descriptor.value = Object.defineProperty(
          writeEmitter.action(value),
          "name",
          {
            value: value.name,
          },
        );
        (seen ??= new Set()).add(key);
      } else if (current === target && value && typeof value === "object") {
        descriptor.value = manage(value, maxDepth - 1);
        if (descriptor.value === value) continue;
      } else {
        continue;
      }
      Reflect.defineProperty(target, key, descriptor);
    }
  }

  return managed;
};
