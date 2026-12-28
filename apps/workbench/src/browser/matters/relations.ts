import type { Relation, RelationEvidence, RelationKind, RelationsFindResult } from "@molis-ai/molis-work-contracts/services/relations";
import { format, localDate, renderButton, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type MatterKinView, renderMatterKin, renderMatterRelation } from "../../matters-parts.js";
import { dayWords } from "../../matters-words.js";
import type { MattersHost } from "./ports.js";

// How the person's matters bear on each other, as their page says it (122-3, docs/design/whole-product, `rel-*`). The service finds them; here they
// are put in words. The page says one at a time, under the matter it is about; all of a matter's are at the end of what is in it.

/** What was just answered: it stays where it was said until the person goes on to something else, so it can be taken back. */
export interface SaidRelation {
  readonly relation: Relation;
  /** The matter that goes first, or that what it was made from was looked at. */
  readonly how: { readonly first: string } | "seen";
  /** Its step and where that stood among those that follow, had it one. */
  readonly stood?: { readonly key: string; readonly at: number };
}
/** One relation the page may say. `line` draws it; \`full\` names both matters, for where the row above shows a question and not the matter's name. */
export interface Telling { readonly matter: string; readonly said?: SaidRelation; line(full: boolean): string }

const at = (value: string | undefined): string => value === undefined ? "" : localDate(new Date(value)) === localDate(new Date()) ? format.date(value, "time") : dayWords(value);
const titles = ({ a, b }: Relation): ReadonlyMap<string, string> => new Map([[a.item_id, a.title], [b.item_id, b.title]]);
const otherOf = ({ a, b }: Relation, id: string) => a.item_id === id ? b : a;

/** The matter it is said under: the one whose conversation, or the person for it, came to the thing later; else the one that something happened to. */
const under = (relation: Relation): string => relation.kind === "contention" ? relation.evidence.at(-1)?.item_id ?? relation.b.item_id : relation.b.item_id;

function evidenceWords({ who, did, item_id }: RelationEvidence, names: ReadonlyMap<string, string>): string {
  const name = names.get(item_id) ?? "";
  return who === "person" ? t.text("workbench.matters.rel-ev-you") : did === "used" ? t.text("workbench.matters.rel-ev-used", { name }) : t.text("workbench.matters.rel-ev-changed", { name });
}

const act = (label: string, attrs: Record<string, string>, quiet = false) => renderButton({ variant: quiet ? "ghost" : "secondary", size: "sm", label, attrs });

function question(relation: Relation, full: boolean, open: boolean): string {
  const id = relation.relation_id, own = under(relation), names = titles(relation), other = otherOf(relation, own), thing = relation.reason.subject?.title ?? "", self = names.get(own) ?? "";
  const clash = relation.kind === "contention";
  return renderMatterRelation({ id, open, why: relation.evidence.map(one => ({ when: at(one.at), text: evidenceWords(one, names) })),
    words: clash ? full ? t.text("workbench.matters.rel-both-of", { name: self, other: other.title, thing }) : t.text("workbench.matters.rel-both", { other: other.title, thing })
      : full ? t.text("workbench.matters.rel-basis-of", { name: self, thing }) : t.text("workbench.matters.rel-basis", { thing }),
    answers: (clash ? act(t.text("workbench.matters.rel-other-first"), { "data-mt-order": id, "data-mt-before": other.item_id }) + act(t.text("workbench.matters.rel-this-first"), { "data-mt-order": id, "data-mt-before": own })
      : act(t.text("workbench.matters.rel-look"), { "data-mt-look": id })) + act(t.text("workbench.matters.rel-no"), { "data-mt-no": id }, true) });
}

function answered({ relation, how }: SaidRelation, full: boolean): string {
  const id = relation.relation_id;
  if (how === "seen") return renderMatterRelation({ id, said: true, words: t.text("workbench.matters.rel-seen"), answers: act(t.text("workbench.mainline.undo"), { "data-mt-back-to": id }, true) });
  const own = under(relation), names = titles(relation), first = names.get(how.first) ?? "", then = otherOf(relation, how.first).title;
  return renderMatterRelation({ id, said: true, answers: act(t.text("workbench.matters.rel-unlink"), { "data-mt-unlink": id }, true),
    words: how.first === own ? full ? t.text("workbench.matters.rel-goes-first-of", { first, then }) : t.text("workbench.matters.rel-goes-first", { then })
      : full ? t.text("workbench.matters.rel-goes-after-of", { first, then }) : t.text("workbench.matters.rel-goes-after", { first }) });
}

/** What the page may say, the most pressing first; the first whose matter shows there is said. */
export function tellings(found: RelationsFindResult | undefined, said: SaidRelation | undefined, why: string): Telling[] {
  if (said) return [{ matter: under(said.relation), said, line: full => answered(said, full) }];
  return (found?.relations ?? []).filter(({ kind, state }) => state === "open" && (kind === "contention" || kind === "affected"))
    .map(relation => ({ matter: under(relation), line: full => question(relation, full, why === relation.relation_id) }));
}

const KIND = { order: "workbench.matters.rel-order", contention: "workbench.matters.rel-contention", affected: "workbench.matters.rel-affected", together: "workbench.matters.rel-together", related: "workbench.matters.rel-related" } as const satisfies Record<RelationKind, string>;

function kinRow(relation: Relation, id: string): MatterKinView["rows"][number] {
  const { kind, state, a, first_done } = relation, other = otherOf(relation, id), name = other.title, thing = relation.reason.subject?.title ?? "", first = a.item_id === id;
  const words = kind === "order" ? first ? t.text("workbench.matters.rel-waited-by", { name }) : t.text(first_done ? "workbench.matters.rel-turn" : "workbench.matters.waits-for", { name })
    : kind === "contention" ? t.text("workbench.matters.rel-both", { other: name, thing })
    : kind === "affected" ? first ? t.text("workbench.matters.rel-basis-other", { name, thing }) : t.text("workbench.matters.rel-basis", { thing }) : t.text("workbench.matters.rel-uses", { name, thing });
  return { id: other.item_id, words, ...(state === "linked" ? { unlink: relation.relation_id } : {}),
    kind: kind === "order" ? t.text(state === "linked" ? "workbench.matters.rel-order-yours" : "workbench.matters.rel-order-board") : t.text(KIND[kind]) };
}

function kinNote(found: RelationsFindResult | undefined, failed: boolean): MatterKinView["note"] {
  if (failed) return { words: t.text("workbench.matters.rel-failed"), action: act(t.text("common.control.retry"), { "data-mt-rel-retry": "" }, true) };
  const codes = new Map((found?.missing ?? []).map(one => [one.code, one]));
  if (codes.has("off")) return { words: t.text("workbench.matters.rel-off"), action: act(t.text("workbench.matters.rel-turn-on"), { "data-mt-records": "" }, true) };
  if (codes.has("unread")) return { words: t.text("workbench.matters.rel-unread"), action: "" };
  const until = codes.get("expired")?.to ?? codes.get("lost")?.to;
  return until !== undefined ? { words: t.text("workbench.matters.rel-gap-until", { day: format.date(until, "date") }), action: "" } : codes.size ? { words: t.text("workbench.matters.rel-gap"), action: "" } : undefined;
}

/** What one matter has to do with the others, for the end of what is in it. */
export const matterKin = (found: RelationsFindResult | undefined, failed: boolean, id: string): string => {
  const note = kinNote(found, failed);
  return renderMatterKin({ rows: (found?.relations ?? []).filter(({ a, b }) => a.item_id === id || b.item_id === id).map(relation => kinRow(relation, id)), ...(note ? { note } : {}) });
};
/** The matter one waits for by the task board, where nobody put it there from here. */
export const boardWait = (found: RelationsFindResult | undefined, id: string): string | undefined => found?.relations.find(({ kind, state, b }) => kind === "order" && state === "fact" && b.item_id === id)?.a.title;

/** Lets a burst of changes end first; what is in the way of the person is said soon enough. */
const SETTLES_MS = 700;
/** Reads them for a page in view, again after anything changed, one read at a time. */
export function createRelationReader(host: Pick<MattersHost, "call" | "view">, inView: () => boolean, changed: () => void) {
  let found: RelationsFindResult | undefined, failed = false, timer = 0, reading: Promise<void> | undefined, again = false;
  const open = () => host.view.read().mainline.groups.reduce((sum, group) => sum + group.items.length, 0);
  const once = async () => {
    let next: RelationsFindResult | undefined, broke = false;
    // One matter has nothing to do with another.
    if (open() > 1) try { next = await host.call<RelationsFindResult>("/api/mainline/relations/find", {}); } catch { broke = true; }
    const same = broke === failed && JSON.stringify([next?.relations, next?.missing]) === JSON.stringify([found?.relations, found?.missing]);
    found = next; failed = broke;
    if (!same) changed();
  };
  const read = (): Promise<void> => {
    clearTimeout(timer); timer = 0;
    if (reading) { again = true; return reading; }
    return reading = (async () => { try { do { again = false; await once(); } while (again); } finally { reading = undefined; } })();
  };
  return {
    read: () => ({ found, failed }), now: read,
    /** Once they have been read at all. */
    ready: (): Promise<void> => reading ?? (found || failed ? Promise.resolve() : read()),
    later() { if (inView() && !document.hidden) timer ||= window.setTimeout(() => { timer = 0; if (inView()) void read(); }, SETTLES_MS); },
    of: (id: string): Relation | undefined => found?.relations.find(relation => relation.relation_id === id),
  };
}
