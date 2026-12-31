import type { DatabaseSync } from "node:sqlite";
import { homeTransaction } from "@molis-ai/molis-work-storage";
import { mainlineErrors, type MainlineOrder } from "@molis-ai/molis-work-contracts/services/mainline";
import { type BareRelation, pairOf } from "./relations.js";

// What the person settled about two matters (122-3): one goes first, or a relation was put away. Kept with the matters, by reference: which two,
// what it rested on and who did what when; never a title (MLN-12).

export const LINKS_SCHEMA = `
CREATE TABLE IF NOT EXISTS mainline_links (owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, relation_id TEXT NOT NULL, item_a TEXT NOT NULL, item_b TEXT NOT NULL,
  first_item TEXT, relation TEXT NOT NULL, decided_at TEXT NOT NULL,
  PRIMARY KEY (owner_actor_id, project_id, relation_id), CHECK (first_item IS NULL OR first_item IN (item_a, item_b)));
`;

interface LinkScope { readonly db: DatabaseSync; readonly actorId: string; readonly projectId: string }
/** `first_item`: the one that goes first; null, it was put away. */
export interface LinkRow { relation_id: string; item_a: string; item_b: string; first_item: string | null; relation: string; decided_at: string }
export interface StoredLink { readonly relation_id: string; readonly first: string | null; readonly relation: BareRelation }

/**
 * The records it would be found from again are gone by then. What an assistant read is found again for as long as it is kept: its answer stays with it.
 * That two things need not be in one matter is said of the two for good.
 */
const DISMISSED_KEPT_MS = 90 * 24 * 3_600_000;
const FOR_GOOD = "json_extract(relation, '$.code') = 'opened_together'";
/** Answered for two things rather than for the matters they are in. */
const OF_THE_TWO = "json_extract(relation, '$.code') IN ('opened_together', 'goes_along')";
const COLUMNS = "relation_id, item_a, item_b, first_item, relation, decided_at";

export const readLinks = ({ db, actorId, projectId }: LinkScope): StoredLink[] =>
  (db.prepare(`SELECT ${COLUMNS} FROM mainline_links WHERE owner_actor_id = ? AND project_id = ? ORDER BY decided_at, relation_id`).all(actorId, projectId) as unknown as LinkRow[])
    .map(row => ({ relation_id: row.relation_id, first: row.first_item, relation: JSON.parse(row.relation) as BareRelation }));

/** Which matter the person put before which, once for each two. */
export const readOrders = ({ db, actorId, projectId }: LinkScope): MainlineOrder[] => {
  const rows = db.prepare("SELECT item_a, item_b, first_item FROM mainline_links WHERE owner_actor_id = ? AND project_id = ? AND first_item IS NOT NULL ORDER BY decided_at, relation_id").all(actorId, projectId) as Array<{ item_a: string; item_b: string; first_item: string }>;
  return [...new Map(rows.map(({ item_a, item_b, first_item }) => [pairOf({ a: item_a, b: item_b }), { first: first_item, then: first_item === item_a ? item_b : item_a }])).values()];
};

function insert({ db, actorId, projectId }: LinkScope, row: LinkRow): void {
  db.prepare(`INSERT INTO mainline_links (owner_actor_id, project_id, ${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (owner_actor_id, project_id, relation_id) DO UPDATE SET first_item = excluded.first_item, relation = excluded.relation, decided_at = excluded.decided_at`)
    .run(actorId, projectId, row.relation_id, row.item_a, row.item_b, row.first_item, row.relation, row.decided_at);
}

/** The orders by which, with `first` before `then`, a matter would wait for itself in the end; none where it would not. */
function ringOf(orders: readonly StoredLink[], first: string, then: string): StoredLink[] {
  const ends = orders.map(link => ({ link, from: link.first!, to: other(link.relation, link.first!) }));
  const reach = (start: string, step: (end: typeof ends[number]) => readonly [at: string, next: string]) => {
    const reached = new Set([start]);
    for (const item of reached) for (const end of ends) { const [at, next] = step(end); if (at === item) reached.add(next); }
    return reached;
  };
  const after = reach(then, ({ from, to }) => [from, to]), before = reach(first, ({ from, to }) => [to, from]);
  return ends.flatMap(({ link, from, to }) => after.has(from) && before.has(to) ? [link] : []);
}

const OF_TWO = "((item_a = ? AND item_b = ?) OR (item_a = ? AND item_b = ?))";
const twice = ({ a, b }: Pick<BareRelation, "a" | "b">) => [a, b, b, a] as const;
export const relationChanged = () => mainlineErrors.relation_changed("The relation no longer stands as it was shown", { key: "workbench.mainline.error.relation-changed" });

/** What is in no one's way any more: not among the groups, as this write finds them. */
function openIn({ db, actorId, projectId }: LinkScope): ReadonlySet<string> {
  const row = db.prepare("SELECT arrangement FROM mainline_arrangements WHERE owner_actor_id = ? AND project_id = ?").get(actorId, projectId) as { arrangement: string } | undefined;
  return new Set((row ? (JSON.parse(row.arrangement) as { groups?: { items: { item_id: string }[] }[] }).groups ?? [] : []).flatMap(group => group.items.map(entry => entry.item_id)));
}

/**
 * Keeps the person's answer. Of two matters there is one order, whichever thing it was asked about: what they say last holds for all of it, and put
 * away or taken back it is so as a whole. An order that would make a matter wait for itself in the end is refused; one that no longer keeps anything
 * waiting, since either of its two is done, gives way instead. `open`: whether a matter is still to be done as far as its own plugin says; `across`:
 * it is about a matter of another project, which is not kept here.
 */
export function writeLink(scope: LinkScope, relation_id: string, relation: BareRelation, first: string | null, now: string, changed: () => void, { across = false, open = () => true }: { readonly across?: boolean; readonly open?: (item: string) => boolean } = {}): void {
  const { db, actorId, projectId } = scope;
  homeTransaction(db, () => {
    if (!across) {
      const present = new Set((db.prepare("SELECT item_id FROM mainline_items WHERE owner_actor_id = ? AND project_id = ? AND item_id IN (?, ?)").all(actorId, projectId, relation.a, relation.b) as { item_id: string }[]).map(row => row.item_id));
      const arranged = openIn(scope), stands = (item: string) => arranged.has(item) && open(item), both = [relation.a, relation.b];
      if (!both.every(item => present.has(item)) || (first !== null || relation.joined) && !both.every(stands)) throw relationChanged();
      if (first !== null) {
        const then = other(relation, first), ring = ringOf(readLinks(scope).filter(link => link.first !== null && pairOf(link.relation) !== pairOf(relation)), first, then), keeps = ({ relation: { a, b } }: StoredLink) => stands(a) && stands(b);
        if (ringOf(ring.filter(keeps), first, then).length) throw mainlineErrors.relation_circular("The order would make a matter wait for itself", { key: "workbench.mainline.error.relation-circular" });
        for (const link of ring) if (!keeps(link)) db.prepare("DELETE FROM mainline_links WHERE owner_actor_id = ? AND project_id = ? AND relation_id = ?").run(actorId, projectId, link.relation_id);
      }
    }
    db.prepare(`DELETE FROM mainline_links WHERE owner_actor_id = ? AND project_id = ? AND first_item IS NULL AND decided_at < ? AND NOT ${FOR_GOOD}
      AND NOT EXISTS (SELECT 1 FROM mainline_suggestions said WHERE said.owner_actor_id = mainline_links.owner_actor_id AND said.project_id = mainline_links.project_id AND said.relation_id = mainline_links.relation_id)`)
      .run(actorId, projectId, new Date(Date.parse(now) - DISMISSED_KEPT_MS).toISOString());
    if (first !== null) db.prepare(`UPDATE mainline_links SET first_item = ? WHERE owner_actor_id = ? AND project_id = ? AND first_item IS NOT NULL AND ${OF_TWO}`).run(first, actorId, projectId, ...twice(relation));
    // Each going its own way is said of the two as well; that something was checked, or need not be told again, is not.
    else if (ORDERS.has(relation.kind)) db.prepare(`UPDATE mainline_links SET first_item = NULL, decided_at = ? WHERE owner_actor_id = ? AND project_id = ? AND first_item IS NOT NULL AND ${OF_TWO}`).run(now, actorId, projectId, ...twice(relation));
    insert(scope, { relation_id, item_a: relation.a, item_b: relation.b, first_item: first, relation: JSON.stringify(relation), decided_at: now });
    changed();
  });
}
/** What is settled by saying which of the two goes first. */
const ORDERS: ReadonlySet<string> = new Set(["contention", "order"]);

export function dropLink(scope: LinkScope, relationId: string, changed: () => void): void {
  const { db, actorId, projectId } = scope;
  homeTransaction(db, () => {
    const row = db.prepare(`SELECT ${COLUMNS} FROM mainline_links WHERE owner_actor_id = ? AND project_id = ? AND relation_id = ?`).get(actorId, projectId, relationId) as unknown as LinkRow | undefined;
    if (!row) throw mainlineErrors.relation_changed("Nothing is settled about this relation", { key: "workbench.mainline.error.relation-changed" });
    db.prepare("DELETE FROM mainline_links WHERE owner_actor_id = ? AND project_id = ? AND relation_id = ?").run(actorId, projectId, relationId);
    // The order was one of the two matters, and so was putting it away: those that went with this answer come back with it.
    const its = twice({ a: row.item_a, b: row.item_b });
    if (row.first_item !== null) db.prepare(`DELETE FROM mainline_links WHERE owner_actor_id = ? AND project_id = ? AND first_item IS NOT NULL AND ${OF_TWO}`).run(actorId, projectId, ...its);
    else if (ORDERS.has((JSON.parse(row.relation) as BareRelation).kind)) db.prepare(`DELETE FROM mainline_links WHERE owner_actor_id = ? AND project_id = ? AND first_item IS NULL AND decided_at = ? AND ${OF_TWO}`).run(actorId, projectId, row.decided_at, ...its);
    changed();
  });
}

/** A matter that is taken out takes what was settled about it along, the latest first, and brings it back with it. What is said of two things stays: they may go into other matters. */
export function takeLinksOf({ db, actorId, projectId }: LinkScope, itemId: string): LinkRow[] {
  const rows = db.prepare(`SELECT ${COLUMNS} FROM mainline_links WHERE owner_actor_id = ? AND project_id = ? AND ? IN (item_a, item_b) AND NOT ${OF_THE_TWO} ORDER BY decided_at DESC, relation_id`).all(actorId, projectId, itemId) as unknown as LinkRow[];
  db.prepare(`DELETE FROM mainline_links WHERE owner_actor_id = ? AND project_id = ? AND ? IN (item_a, item_b) AND NOT ${OF_THE_TWO}`).run(actorId, projectId, itemId);
  return rows.map(row => ({ ...row }));
}
/** An order that meanwhile runs the other way round stays out: the later answer is the person's. */
export function putLinksBack(scope: LinkScope, rows: readonly LinkRow[]): void {
  for (const row of rows) if (row.first_item === null || !ringOf(readLinks(scope).filter(link => link.first !== null && link.relation_id !== row.relation_id), row.first_item, other({ a: row.item_a, b: row.item_b }, row.first_item)).length) insert(scope, row);
}

export const other = ({ a, b }: Pick<BareRelation, "a" | "b">, one: string): string => one === a ? b : a;
