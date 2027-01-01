// A reader that starts halfway through an action sees a different set of
// keys than a reader subscribed before it. Keep this metadata off public logs.
type Snapshot = {
  revision: number;
  balance: number;
  removed: boolean;
};

export class IterationHistory {
  revision = 0;
  private balance = 0;
  private additions = new Map<unknown, number>();
  private snapshots: Snapshot[] = [];
  private readers = new WeakMap<object, Snapshot | "changed">();

  read(reads: object, changed: boolean) {
    // A capture that observed two different collections cannot be current
    // for both, even if the action later restores the first collection.
    if (changed) {
      this.readers.set(reads, "changed");
      return;
    }
    let snapshot = this.snapshots.at(-1);
    if (snapshot?.revision !== this.revision) {
      snapshot = {
        revision: this.revision,
        balance: this.balance,
        removed: false,
      };
      this.snapshots.push(snapshot);
    }
    this.readers.set(reads, snapshot);
  }

  change(key: unknown, delta: number) {
    this.revision++;
    this.balance += delta;
    if (delta > 0) {
      this.additions.set(key, this.revision);
      return;
    }

    // A deletion matters only to readers that saw the key. Reinsertion
    // can move it to the end, even if the final key count is unchanged.
    // Only a suffix saw it, and each snapshot can be popped just once.
    const added = this.additions.get(key) ?? 0;
    this.additions.delete(key);
    while (this.snapshots.length && this.snapshots.at(-1)!.revision >= added) {
      this.snapshots.pop()!.removed = true;
    }
  }

  changedSinceRead(reads: object) {
    const snapshot = this.readers.get(reads);
    if (!snapshot) return undefined;
    if (snapshot === "changed") return true;
    return snapshot.removed || snapshot.balance !== this.balance;
  }
}

export const iterations = new WeakMap<Map<unknown, number>, IterationHistory>();

// Lazily count keys whose net delta is nonzero. Only actions that actually
// check iteration dependencies need this extra bookkeeping.
export const changedKeyCounts = new WeakMap<Map<unknown, number>, number>();
