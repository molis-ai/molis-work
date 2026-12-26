/**
 * What the circle's list says of itself in the work records (docs/horizontal/observation.md, "Reusing the existing recorders"). One opening
 * is one interaction. A thing is listed once and seen once in it, however often the list is drawn again; a press is what the person took.
 * What came of the press is the receipt of the action it called, never told here.
 */
export interface CircleSubject { readonly kind: string; readonly id: string; readonly version?: string }
export interface CircleRecorder {
  subject(kind: string, id: string, version?: string): CircleSubject;
  interaction(list: string): {
    presented(items: readonly CircleSubject[]): void; viewed(items: readonly CircleSubject[]): void;
    chosen(item: CircleSubject, index: number, detail?: Readonly<Record<string, string>>): void; dismissed(): void;
  };
}
/** `id` is the row's; `about` is the thing it stands for, at the version its answer would be to. */
export interface CircleEntry { readonly id: string; readonly about?: CircleSubject }
/** How it was taken: answered, opened, put off, or acted on through its own buttons. */
export type CircleTaking = "answer" | "open" | "later" | "act";

const keyOf = ({ kind, id, version }: CircleSubject) => JSON.stringify([kind, id, version ?? ""]);

export function circleLog(pop: HTMLElement, recorder: () => CircleRecorder | undefined) {
  let opening: { readonly log: ReturnType<CircleRecorder["interaction"]>; readonly listed: Set<string>; readonly seen: Set<string>; took: boolean } | undefined;
  let rows: readonly CircleEntry[] = [], watching: IntersectionObserver | undefined;
  const heads = new WeakMap<Element, CircleSubject>();
  const subject = (one: CircleSubject) => recorder()!.subject(one.kind, one.id, one.version);
  // In sight means in the visible part of the list, in a window that is being looked at.
  const watch = () => new IntersectionObserver(entries => {
    if (!opening || document.hidden) return;
    const seen = entries.flatMap(entry => { const one = entry.isIntersecting ? heads.get(entry.target) : undefined; if (one) watching?.unobserve(entry.target); return one && !opening!.seen.has(keyOf(one)) ? [one] : []; });
    if (!seen.length) return;
    for (const one of seen) opening.seen.add(keyOf(one));
    opening.log.viewed(seen.map(subject));
  }, { threshold: 0.5 });
  return {
    drawn(entries: readonly CircleEntry[]): void {
      const from = recorder();
      if (!from) return;
      opening ??= { log: from.interaction("circle"), listed: new Set(), seen: new Set(), took: false };
      rows = entries.filter(one => one.about);
      const fresh = rows.flatMap(({ about }) => opening!.listed.has(keyOf(about!)) ? [] : [about!]);
      for (const one of fresh) opening.listed.add(keyOf(one));
      if (fresh.length) opening.log.presented(fresh.map(subject));
      watching?.disconnect(); watching ??= watch();
      for (const { id, about } of rows) {
        const head = opening.seen.has(keyOf(about!)) ? null : pop.querySelector(`[data-work-stack-card="${CSS.escape(id)}"] .work-stack-head`);
        if (head) { heads.set(head, about!); watching.observe(head); }
      }
    },
    /** `version`: of the one review answered, where the thing asks several. */
    took(id: string, how: CircleTaking, version?: string): void {
      const at = rows.findIndex(one => one.id === id);
      if (!opening || at < 0) return;
      opening.took = true; opening.log.chosen(subject({ ...rows[at]!.about!, ...(version ? { version } : {}) }), at, { how });
    },
    closed(): void {
      if (!opening) return;
      if (opening.listed.size && !opening.took) opening.log.dismissed();
      watching?.disconnect(); opening = undefined; rows = [];
    },
  };
}
