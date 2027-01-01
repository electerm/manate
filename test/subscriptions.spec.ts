import { expect, test, vi } from "vitest";

import {
  action,
  autoRun,
  capture,
  computed,
  ignore,
  manage,
  run,
  runInAction,
  writeEmitter,
} from "../src/index.js";

test("follows branches, including transitions into and out of whole-store reads", () => {
  const store = manage({
    all: false,
    rows: Array.from({ length: 1000 }, () => ({ value: 0 })),
  });
  const read = vi.fn(() =>
    store.all
      ? store.rows.reduce((s, r) => s + r.value, 0)
      : store.rows[0].value
  );
  const runner = autoRun(read);
  runner.start();
  store.rows[1].value++;
  store.all = true;
  store.rows[1].value++;
  expect(runner.r).toBe(2);
  store.all = false;
  store.rows[1].value++;
  store.rows[0].value++;
  runner.stop();
  expect(runner.r).toBe(1);
  expect(read).toHaveBeenCalledTimes(5);
});

test("a batch matches multiple targets, key iteration, get and has only once", () => {
  const key = {};
  const sym = Symbol();
  const map = manage(new Map<object, number | undefined>());
  const state = manage({ [sym]: 1 });
  const read = vi.fn(() => [map.get(key), map.has(key), map.size, state[sym]]);
  const runner = autoRun(read);
  runner.start();
  runInAction(() => {
    map.set(key, 1);
    state[sym]++;
    map.delete(key);
    state[sym]--;
  });
  expect(read).toHaveBeenCalledTimes(1);
  runInAction(() => {
    map.set(key, undefined);
    state[sym]++;
  });
  expect(runner.r).toEqual([undefined, true, 1, 2]);
  map.set(key, 42);
  runner.stop();
  map.delete(key);
  expect(read).toHaveBeenCalledTimes(3);
});

test("preserves order across buckets and skips a stopped listener during delivery", () => {
  const store = manage({ a: 0, b: 0 });
  const order: string[] = [];
  const last = autoRun(() => order.push("last " + store.a));
  const first = autoRun(() => {
    order.push("first " + store.b);
    if (store.b) last.stop();
  });
  const raw = () => order.push("raw");
  first.start();
  writeEmitter.on(raw);
  last.start();
  runInAction(() => {
    store.a++;
    store.b++;
  });
  writeEmitter.off(raw);
  first.stop();
  expect(order).toEqual(["first 0", "last 0", "first 1", "raw"]);
});

test("writeEmitter.on ignores extra arguments supplied by forEach", () => {
  const listeners = [vi.fn(), vi.fn()];
  const store = manage({ n: 0 });
  try {
    listeners.forEach(writeEmitter.on, writeEmitter);
    store.n++;
    for (const listener of listeners) expect(listener).toHaveBeenCalledOnce();
  } finally {
    listeners.forEach(writeEmitter.off, writeEmitter);
  }
});

test("raw listeners can subscribe mid-write and get isolated direct logs", () => {
  const store = manage({ value: 0 });
  const added = vi.fn();
  const first = (log: Map<object, unknown>) => {
    log.clear();
    writeEmitter.on(added);
  };
  writeEmitter.on(first);
  store.value = 0;
  store.value = 1;
  writeEmitter.off(first);
  writeEmitter.off(added);
  expect(added).toHaveBeenCalledTimes(2);
  expect(added.mock.calls[0][0].size).toBe(1);
  expect(added.mock.calls[1][0].size).toBe(1);
});

test("delayed refresh after stop cannot revive a subscription", () => {
  const store = manage({ value: 0 });
  let flush: () => void;
  let scheduled = 0;
  const runner = autoRun(() => store.value, (fn) => () => {
    scheduled++;
    flush = () => fn();
  });
  runner.start();
  store.value++;
  runner.stop();
  flush!();
  store.value++;
  expect(scheduled).toBe(1);
  runner.start();
  store.value++;
  runner.stop();
  expect(scheduled).toBe(2);
});

test("cached reads stay reactive across repeated invalidations and multiple observers", () => {
  const store = manage({ count: 0 });
  const compute = vi.fn(() => store.count * 2);
  const twice = computed(compute).bind(store);
  expect(twice()).toBe(0); // warm the cache before either observer subscribes
  const first = autoRun(twice);
  const second = autoRun(twice);
  first.start();
  second.start();
  for (let i = 1; i <= 3; i++) {
    store.count = i;
    expect([first.r, second.r]).toEqual([2 * i, 2 * i]);
  }
  expect(compute).toHaveBeenCalledTimes(4);
  first.stop();
  second.stop();
  store.count++;
});

test.each([false, true])(
  "mixed cached and direct reads during a batch (restore = %s)",
  (restore) => {
    const store = manage({ count: 0, selected: new Set<string>() });
    const twice = computed(() => store.count * 2).bind(store);
    const selected = computed(() => store.selected.has("a")).bind(store);
    twice();
    selected();
    const count = autoRun(() => [store.count, twice()]);
    const membership = autoRun(() => [store.selected.has("a"), selected()]);
    runInAction(() => {
      store.count = 1;
      store.selected.add("a");
      count.start();
      membership.start();
      if (restore) {
        store.count = 0;
        store.selected.delete("a");
      }
    });
    count.stop();
    membership.stop();
    expect(count.r).toEqual(restore ? [0, 0] : [1, 2]);
    expect(membership.r).toEqual(restore ? [false, false] : [true, true]);
  },
);

test("cache hits preserve newer reads in each nested capture", () => {
  const raw = { count: 0, selected: new Set<string>() };
  const selected = raw.selected;
  const store = manage(raw);
  const cached = computed(() => [store.count, store.selected.has("a")]).bind(
    store,
  );
  cached();
  const [[, inner], outer] = capture(() => {
    ignore(() => {
      store.count = 1;
      store.selected.add("a");
    });
    void store.count;
    store.selected.has("a");
    return capture(cached);
  });
  expect(outer.get(raw).get.get("count")).toBe(1);
  expect(outer.get(selected).has.get("a")).toBe(true);
  expect(inner.get(raw).get.get("count")).toBe(0);
  expect(inner.get(selected).has.get("a")).toBe(false);
  store.count++;
});

test("iteration tracks changes since a mid-action read, including restored keys", () => {
  const set = manage(new Set<number>());
  const map = manage(new Map<number, number>());
  const object = manage<Record<string, number>>({});
  const count = computed(() => set.size).bind(set);
  const empty = computed(() => count() === 0).bind(set);
  const before = vi.fn(() => count());
  const existing = autoRun(before);
  const size = autoRun(count);
  const mapSize = autoRun(() => map.size);
  const keys = autoRun(() => Object.keys(object));
  existing.start();
  runInAction(() => {
    set.add(1);
    map.set(1, 1);
    object.a = 1;
    runInAction(() => {
      expect(empty()).toBe(false);
      size.start();
      mapSize.start();
      keys.start();
      expect(size.r).toBe(1);
      set.delete(1);
      map.delete(1);
      delete object.a;
    });
  });
  expect(before).toHaveBeenCalledOnce();
  expect(empty()).toBe(true);
  expect(size.r).toBe(0);
  expect(mapSize.r).toBe(0);
  expect(keys.r).toEqual([]);
  for (const runner of [existing, size, mapSize, keys]) runner.stop();
  set.add(1);
});

test.each(["Map", "Set"])(
  "%s.clear invalidates cached size and membership once",
  (kind) => {
    const collection = kind === "Map"
      ? manage(new Map([[1, 1], [2, 2]]))
      : manage(new Set([1, 2]));
    const size = computed(() => collection.size).bind(collection);
    const read = vi.fn(() => [size(), collection.has(1)]);
    const runner = autoRun(read);
    runner.start();
    expect(runner.r).toEqual([2, true]);
    collection.clear();
    collection.clear();
    runner.stop();
    expect(size()).toBe(0);
    expect(runner.r).toEqual([0, false]);
    expect(read).toHaveBeenCalledTimes(2);
  },
);

test("mid-action readers see reinsertion order and ignore later temporary keys", () => {
  const set = manage(new Set(["a"]));
  const map = manage(new Map([["a", 1]]));
  const object = manage<Record<string, number>>({ a: 1 });
  const cached = computed(() => [...set]).bind(set);
  const read = vi.fn(() => [[...set], [...map.keys()], Object.keys(object)]);
  const early = autoRun(read);
  const late = autoRun(read);
  runInAction(() => {
    set.add("b");
    map.set("b", 2);
    object.b = 2;
    expect(cached()).toEqual(["a", "b"]);
    early.start();
    set.delete("a");
    map.delete("a");
    delete object.a;
    set.add("a");
    map.set("a", 1);
    object.a = 1;
    late.start();
    set.add("c");
    set.delete("c");
  });
  const order = ["b", "a"];
  expect(cached()).toEqual(order);
  expect(early.r).toEqual([order, order, order]);
  expect(late.r).toEqual(early.r);
  expect(read).toHaveBeenCalledTimes(3);
  early.stop();
  late.stop();
  set.clear();
});

test.each([true, false])(
  "key reads on both sides of a write stay reactive (restore = %s)",
  (restore) => {
    const set = manage(new Set(["x", "y"]));
    let first = true;
    const runner = autoRun(() => {
      const before = [...set];
      if (first) {
        set.add("z");
        first = false;
      }
      return [before, set.size];
    });
    runInAction(() => {
      runner.start();
      if (restore) set.delete("z");
    });
    runner.stop();
    expect(runner.r).toEqual([[...set], set.size]);
  },
);

test("cold computed size tracks each insertion during a long action", () => {
  const set = manage(new Set<number>());
  const size = computed(() => set.size).bind(set);
  let total = 0;
  runInAction(() => {
    for (let i = 0; i < 8000; i++) {
      set.add(i);
      total += size();
    }
  });
  expect(total).toBe(8000 * 8001 / 2);
  expect(size()).toBe(8000);
  set.clear();
});

test("a warm size cache survives canceled keys and detects outstanding changes", () => {
  const set = manage(new Set([-1]));
  const read = vi.fn(() => set.size);
  const size = computed(read).bind(set);
  size();
  runInAction(() => {
    for (let i = 0; i < 5000; i++) {
      set.add(i);
      set.delete(i);
      size();
    }
    expect(read).toHaveBeenCalledOnce();
    set.delete(-1);
    expect(size()).toBe(0);
    set.add(1);
    set.add(2);
    set.delete(2);
    expect(size()).toBe(1);
    set.delete(1);
    expect(size()).toBe(0);
    set.add(-1);
    expect(size()).toBe(1);
  });
  expect(read).toHaveBeenCalledTimes(4);
  set.clear();
});

test("a structural write invalidates a cached size check after value-only updates", () => {
  const map = manage(new Map([[1, true]]));
  const size = computed(() => map.size).bind(map);
  expect(size()).toBe(1);
  runInAction(() => {
    map.set(1, false);
    expect(size()).toBe(1);
    expect(size()).toBe(1);
    map.set(2, true);
    expect(size()).toBe(2);
    map.delete(2);
    expect(size()).toBe(1);
  });
  map.clear();
});

test("computed references survive nested actions, branch changes and restoration", () => {
  const store = manage({ first: true, a: 1, b: 2 });
  const compute = vi.fn(() => ({ value: store.first ? store.a : store.b }));
  const get = computed(compute).bind(store);
  const initial = get();
  const runner = autoRun(() => get() === get());
  runInAction(() => {
    store.first = false;
    runner.start();
    expect(runner.r).toBe(true);
    const second = get();
    expect(second.value).toBe(2);
    runInAction(() => {
      store.a++;
      expect(get()).toBe(second);
      store.a--;
    });
    expect(compute).toHaveBeenCalledTimes(2);
    store.first = true;
    expect(get()).toBe(initial);
  });
  expect(get()).toBe(initial);
  runner.stop();
  const [committed] = runInAction(() => {
    store.first = false;
    return get();
  });
  expect(get()).toBe(committed);
  store.a++;
  expect(get()).toBe(committed);
  store.b++;
  expect(get().value).toBe(3);
  store.b++;
});

test("computed values drop old dependencies when invalidated", () => {
  const store = manage({ first: true, a: 0, b: 10 });
  const compute = vi.fn(() => store.first ? store.a : store.b);
  const value = computed(compute).bind(store);
  expect(value()).toBe(0);
  store.first = false;
  expect(value()).toBe(10);
  store.a++;
  expect(value()).toBe(10);
  expect(compute).toHaveBeenCalledTimes(2);
  store.b++;
  expect(value()).toBe(11);
  store.b++;
});

test("nested explicit logs inside a method survive errors and ignored writes", () => {
  const state = manage({ a: 0, b: 0 });
  const raw = vi.fn();
  const change = action(() => {
    const [, inner] = runInAction(() => {
      state.a++;
      ignore(() => state.b++);
    });
    expect([...inner.values()]).toEqual([new Map([["a", 0]])]);
    state.b++;
    expect(raw).not.toHaveBeenCalled();
    throw new Error("stop");
  });
  writeEmitter.on(raw);
  expect(change).toThrow("stop");
  state.a++;
  writeEmitter.off(raw);
  expect(raw).toHaveBeenCalledTimes(2);
  expect([...raw.mock.calls[0][0].values()]).toEqual([
    new Map([["a", 0], ["b", 0]]),
  ]);
});

test("public predicates use the supplied log even after a mid-action capture", () => {
  const raw = new Set<number>();
  const set = manage(raw);
  const [[, changed], log] = runInAction(() => {
    set.add(1);
    const result = run(() => set.size);
    set.add(2);
    return result;
  });
  expect(changed(log)).toBe(true);
  log.get(raw).clear();
  expect(changed(log)).toBe(false);
  log.get(raw).set(1, 0);
  expect(changed(log)).toBe(false);
  log.get(raw).set(2, 1);
  expect(changed(log)).toBe(true);
});

test("large write logs intersect small selectors including missing keys", () => {
  const map = manage(new Map<number, number | undefined>());
  const [, hasChanged] = run(() => map.has(500));
  const [, valueChanged] = run(() => map.get(500));
  const [, log] = runInAction(() => {
    for (let i = 0; i < 1000; i++) map.set(i, undefined);
    for (let i = 0; i < 100; i++) manage({ n: 0 }).n++;
  });
  expect(hasChanged(log)).toBe(true);
  expect(valueChanged(log)).toBe(false);
  map.set(500, 1);
  expect(valueChanged(log)).toBe(true);
});

test("map iteration skips extra lookups outside capture and tracks nested reads", () => {
  const raw = new Map([[1, "a"], [2, "b"]]);
  const map = manage(raw);
  const lookup = vi.spyOn(raw, "get");
  expect([...map.values()]).toEqual(["a", "b"]);
  expect(lookup).not.toHaveBeenCalled();
  const [[, inner], outer] = capture(() => capture(() => [...map.values()]));
  expect(outer).toEqual(inner);
  expect(inner.get(raw)).toEqual({ keys: true, get: new Map(raw) });
  lookup.mockRestore();
});
