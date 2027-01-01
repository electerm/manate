import { shouldRecompute } from "./should-recompute.js";
import { iterations } from "./iteration.js";
import { ReadLog, WriteEvent, WriteLog } from "./types.js";

export type Listener = (log: WriteLog) => void;
type Subscription = {
  listener: Listener;
  order: number;
  reads?: ReadLog;
  indexed: boolean;
  phase: "invalidate" | "notify";
};

// Private so even Maps with arbitrary keys cannot collide with iteration.
const keys = Symbol();
type Buckets = Map<unknown, Set<Subscription>>;

// A whole-store snapshot can read thousands of fields. Bound the extra
// memory per observer and compare broad captures directly with each write.
const maxIndexedReads = 256;
function canIndex(reads: ReadLog) {
  if (reads.size > maxIndexedReads) return false;
  let count = 0;
  for (const read of reads.values()) {
    count += (read.get?.size ?? 0) + (read.has?.size ?? 0) +
      (read.keys ? 1 : 0);
    if (count > maxIndexedReads) return false;
  }
  return true;
}

function sameKeys(a?: Map<unknown, unknown>, b?: Map<unknown, unknown>) {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const prop of a.keys()) {
    if (!b.has(prop)) return false;
  }
  return true;
}

function sameDependencies(a: ReadLog, b: ReadLog) {
  if (a.size !== b.size) return false;
  for (const [target, read] of a) {
    const next = b.get(target);
    if (
      !next || read.keys !== next.keys ||
      !sameKeys(read.get, next.get) || !sameKeys(read.has, next.has)
    ) return false;
  }
  return true;
}

export class Subscriptions {
  private active = new Map<Listener, Subscription>();
  private byTarget = new WeakMap<object, Buckets>();
  private global = new Set<Subscription>();
  private nextOrder = 0;

  get size() {
    return this.active.size;
  }

  on(
    listener: Listener,
    reads?: ReadLog,
    phase: Subscription["phase"] = "notify",
  ) {
    if (this.active.has(listener)) {
      if (reads) this.update(listener, reads);
      return;
    }
    const sub = { listener, order: this.nextOrder++, indexed: false, phase };
    this.active.set(listener, sub);
    this.attach(sub, reads);
  }

  update(listener: Listener, reads: ReadLog) {
    const sub = this.active.get(listener);
    if (!sub?.reads) return;
    // Most reruns read the same properties with new values.
    if (sub.indexed && sameDependencies(sub.reads, reads)) {
      sub.reads = reads;
      return;
    }
    this.detach(sub);
    this.attach(sub, reads);
  }

  off(listener: Listener) {
    const sub = this.active.get(listener);
    if (!sub) return;
    this.active.delete(listener);
    this.detach(sub);
  }

  private attach(sub: Subscription, reads?: ReadLog) {
    sub.reads = reads;
    sub.indexed = !!reads && canIndex(reads);
    if (sub.indexed) this.link(sub, true);
    else this.global.add(sub);
  }

  private detach(sub: Subscription) {
    if (sub.indexed) this.link(sub, false);
    else this.global.delete(sub);
  }

  private link(sub: Subscription, add: boolean) {
    for (const [target, read] of sub.reads!) {
      let buckets = this.byTarget.get(target);
      if (!buckets) this.byTarget.set(target, buckets = new Map());
      if (read.keys) this.change(buckets, keys, sub, add);
      for (const properties of [read.get, read.has]) {
        if (!properties) continue;
        for (const prop of properties.keys()) {
          this.change(buckets, prop, sub, add);
        }
      }
      if (!buckets.size) this.byTarget.delete(target);
    }
  }

  private change(
    buckets: Buckets,
    prop: unknown,
    sub: Subscription,
    add: boolean,
  ) {
    let bucket = buckets.get(prop);
    if (add) {
      if (!bucket) buckets.set(prop, bucket = new Set());
      bucket.add(sub);
    } else if (bucket) {
      bucket.delete(sub);
      if (!bucket.size) buckets.delete(prop);
    }
  }

  notify(log: WriteLog, direct?: WriteEvent) {
    if (!this.size) return;
    const nextOrder = this.nextOrder;
    const pending = new Set(this.global);
    for (const [target, writes] of log) {
      const buckets = this.byTarget.get(target);
      if (!buckets) continue;
      let structural = false;
      for (const [prop, delta] of writes) {
        const bucket = buckets.get(prop);
        if (bucket) {
          for (const sub of bucket) pending.add(sub);
        }
        if (delta !== 0) structural = true;
      }
      // A key added and then deleted can still affect a mid-action reader.
      const iterators = (structural || iterations.get(writes)?.revision) &&
        buckets.get(keys);
      if (iterators) {
        for (const sub of iterators) pending.add(sub);
      }
    }

    // Invalidate caches before observers can read them again, even if the
    // cache was populated after the observer subscribed. Preserve order
    // within each phase and skip listeners removed by an earlier callback.
    const queue = pending.size > 1
      ? Array.from(pending).sort((a, b) => {
        if (a.phase === b.phase) return a.order - b.order;
        return a.phase === "invalidate" ? -1 : 1;
      })
      : pending;
    for (const sub of queue) {
      const { listener, reads } = sub;
      if (this.active.get(listener) !== sub) continue;
      if (reads) {
        if (shouldRecompute(log, reads)) listener(log);
      } else {
        // Public direct-write listeners have always received independent logs.
        listener(direct ? singleWrite(direct) : log);
      }
    }

    // Like Set.forEach, include raw listeners added during delivery. Tracked
    // observers have already captured the new state when they subscribed.
    if (nextOrder !== this.nextOrder) {
      for (const { listener, reads, order } of this.global) {
        if (!reads && order >= nextOrder) {
          listener(direct ? singleWrite(direct) : log);
        }
      }
    }
  }
}

export const singleWrite = ({ target, prop, value }: WriteEvent): WriteLog =>
  new Map().set(target, new Map().set(prop, value));
