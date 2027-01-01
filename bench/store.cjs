const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const { performance } = require("node:perf_hooks");

// Each build has its own proxies and listeners. Yield only the operation to
// time, then check the results and unsubscribe before starting the next case.
function* workloads({ autoRun, computed, manage, run, runInAction }) {
  function* observe(name, size, read, write, affected = 1) {
    let calls = 0;
    let writes = 0;
    const runners = Array.from({ length: size }, (_, i) =>
      autoRun(() => {
        calls++;
        return read(i);
      }));
    for (const runner of runners) runner.start();
    yield [name, () => write(++writes)];
    for (const runner of runners) runner.stop();
    assert.equal(calls, size + writes * affected, name);
  }

  const makeRows = (size) =>
    manage(Array.from({ length: size }, (_, id) => ({ id, value: 0 })));
  yield ["create 1000 rows", () => makeRows(1000)];

  for (const size of [1, 100, 1000, 5000]) {
    const rows = makeRows(size);
    yield* observe(`row update / ${size}`, size, (i) => rows[i].value, (n) => {
      rows[n % size].value = n;
    });
  }

  for (const size of [100, 1000, 5000]) {
    const activity = new Map(Array.from({ length: size }, (_, i) => [i, 0]));
    const state = manage({ activity, ringing: new Set() });
    yield* observe(`tab activity / ${size}`, size, (i) => {
      return [state.activity.get(i), state.ringing.has(i)];
    }, (n) => state.activity.set(n % size, n));
  }

  const state = manage({ theme: 0 });
  yield* observe("shared theme / 100", 100, () => state.theme, (n) => {
    state.theme = n;
  }, 100);

  const rows = makeRows(1000);
  yield* observe(
    "10 rows per action / 1000",
    rows.length,
    (i) => rows[i].value,
    (n) => {
      runInAction(() => {
        for (let i = 0; i < 10; i++) rows[(n + i) % rows.length].value = n;
      });
    },
    10,
  );
  yield* observe(
    "serialize all 1000 rows",
    1,
    () => JSON.stringify(rows),
    (n) => {
      rows[n % rows.length].value = -n;
    },
  );

  const [, changed] = run(() => rows[0].id);
  const [, log] = runInAction(() => {
    for (const row of rows) row.value++;
  });
  yield [
    "check selector / 1000 writes",
    () => assert.equal(changed(log), false),
  ];

  const bookmarks = manage(new Map(rows.map((row) => [row.id, row])));
  const counters = manage(new Map(rows.map((row) => [row.id, 0])));
  const cachedSize = computed(() => counters.size).bind(counters);
  cachedSize();
  const average = autoRun(() => {
    let total = 0;
    for (let i = 0; i < 1000; i++) total += counters.get(i) / counters.size;
    return total;
  });
  yield ["1000 writes then size reads", () => {
    runInAction(() => {
      for (let i = 0; i < 1000; i++) counters.set(i, i);
      average.start();
      let total = 0;
      for (let i = 0; i < 1000; i++) total += cachedSize();
      assert.equal(total, 1000000);
    });
    average.stop();
    assert.ok(Math.abs(average.r - 499.5) < 1e-8);
  }];
  counters.delete(0);

  const ids = manage(new Set());
  const size = computed(() => ids.size).bind(ids);
  size();
  yield ["1000 canceled key changes", () => {
    let total = 0;
    runInAction(() => {
      for (let i = 0; i < 1000; i++) {
        ids.add(i);
        ids.delete(i);
        total += size();
      }
    });
    assert.equal(total, 0);
  }];
  ids.add(0);

  yield ["iterate 1000 map values", () => {
    let sum = 0;
    for (const row of bookmarks.values()) sum += row.id;
    assert.equal(sum, 499500);
  }];
}

function measure(operation) {
  let n = 1;
  function sample() {
    const start = performance.now();
    for (let i = 0; i < n; i++) operation();
    return performance.now() - start;
  }
  while (sample() < 25) n *= 2;
  return () => sample() * 1000 / n;
}

const before = workloads(
  require(
    resolve(process.argv[2] || "node_modules/.cache/manate-bench/baseline"),
  ),
);
const after = workloads(require(resolve(process.argv[3] || "dist/cjs")));
const results = {};
for (const [name, operation] of before) {
  const [label, candidate] = after.next().value;
  assert.equal(label, name);
  const sample = [measure(operation), measure(candidate)];
  const times = [[], []];
  for (let i = 0; i < 9; i++) {
    for (const j of i % 2 ? [1, 0] : [0, 1]) times[j].push(sample[j]());
  }
  const [a, b] = times.map((t) => t.sort((x, y) => x - y)[4]);
  results[name] = {
    "before (µs)": a.toFixed(3),
    "after (µs)": b.toFixed(3),
    speedup: (a / b).toFixed(1) + "×",
  };
}
assert.equal(after.next().done, true);
console.log(process.version, process.platform, process.arch);
console.table(results);
