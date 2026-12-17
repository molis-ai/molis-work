/** An object of the personal space, as its owner names it. */
export interface PublishSubject {
  readonly kind: string;
  readonly id: string;
}
export interface ToPublishItem extends PublishSubject {
  readonly title: string;
}
interface Kept {
  readonly items: readonly ToPublishItem[];
  /** The projects the person ticked or unticked themselves for what is here now; the rest follow what uses it already. */
  readonly ticks: Readonly<Record<string, boolean>>;
}

/** Named as the workbench's own keys are, so it is kept apart per account and goes when the account leaves (account-cache.ts). */
const KEY = "molis-work-publishing:waiting";
const NOTHING: Kept = { items: [], ticks: {} };
export const sameSubject = (one: PublishSubject, other: PublishSubject) => one.kind === other.kind && one.id === other.id;

/**
 * What the person has put aside to publish (decision 105): originals, not versions, so what they write until they press Publish goes
 * along. It is this person's on this computer and stays until it is published or taken out, through another space or a restart.
 */
export function createToPublish(changed: () => void) {
  const read = (): Kept => {
    try {
      const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Kept> | null;
      if (!Array.isArray(kept?.items)) return NOTHING;
      return { items: kept.items, ticks: kept.ticks ?? {} };
    } catch {
      return NOTHING;
    }
  };
  let kept = read();
  const write = (next: Kept) => {
    kept = next.items.length ? next : NOTHING;
    try {
      if (kept.items.length) localStorage.setItem(KEY, JSON.stringify(kept));
      else localStorage.removeItem(KEY);
    } catch {
      /* It still holds while this page is open. */
    }
    changed();
  };
  // The same list in another window of the workbench.
  addEventListener("storage", (event) => {
    if (event.key !== KEY && event.key !== null) return;
    kept = read();
    changed();
  });
  const has = (subject: PublishSubject) => kept.items.some((item) => sameSubject(item, subject));
  return {
    items: () => kept.items,
    ticks: () => kept.ticks,
    has,
    put: (...items: ToPublishItem[]) => write({ ...kept, items: [...kept.items, ...items.filter((item) => !has(item))] }),
    take: (...subjects: PublishSubject[]) =>
      write({ ...kept, items: kept.items.filter((item) => !subjects.some((subject) => sameSubject(item, subject))) }),
    tick: (project: string, on: boolean) => write({ ...kept, ticks: { ...kept.ticks, [project]: on } }),
    /** The choice of projects was for what has just been sent; what is put here next starts afresh. */
    chosenAgain: () => write({ ...kept, ticks: {} }),
  };
}
export type ToPublish = ReturnType<typeof createToPublish>;
