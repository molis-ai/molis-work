import type { DatabaseSync } from "node:sqlite";
import { homeTransaction } from "@molis-ai/molis-work-storage";
import { mainlineErrors, type MainlineOrder } from "@molis-ai/molis-work-contracts/services/mainline";
import type { BareRelation } from "./relations.js";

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

/** Which matter the person put before which. */
export const readOrders = ({ db, actorId, projectId }: LinkScope): MainlineOrder[] =>
  (db.prepare("SELECT item_a, item_b, first_item FROM mainline_links WHERE owner_actor_id = ? AND project_id = ? AND first_item IS NOT NULL ORDER BY decided_at, relation_id").all(actorId, projectId) as Array<{ item_a: string; item_b: string; first_item: string }>)
    .map(({ item_a, item_b, first_item }) => ({ first: first_item, then: first_item === item_a ? item_b : item_a }));

function insert({ db, actorId, projectId }: LinkScope, row: LinkRow): void {
  db.prepare(`INSERT INTO mainline_links (owner_actor_id, project_id, ${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (owner_actor_id, project_id, relation_id) DO UPDATE SET first_item = excluded.first_item, relation = excluded.relation, decided_at = excluded.decided_at`)
    .run(actorId, projectId, row.relation_id, row.item_a, row.item_b, row.first_item, row.relation, row.decided_at);
}

/** Whether, with `first` before the other, a matter would wait for itself in the end. */
function circular(scope: LinkScope, relationId: string, relation: Pick<BareRelation, "a" | "b">, first: string): boolean {
  const then = new Map<string, string[]>();
  for (const link of readLinks(scope)) if (link.first !== null && link.relation_id !== relationId) then.set(link.first, [...then.get(link.first) ?? [], other(link.relation, link.first)]);
  const reached = [other(relation, first)];
  for (const item of reached) for (const next of then.get(item) ?? []) if (!reached.includes(next)) reached.push(next);
  return reached.includes(first);
}

/** Keeps the person's answer. An order that would make a matter wait for itself in the end is refused. */
export function writeLink(scope: LinkScope, relation_id: string, relation: BareRelation, first: string | null, now: string, changed: () => void, across = false): void {
  homeTransaction(scope.db, () => {
    if (!across) {
      const present = new Set((scope.db.prepare("SELECT item_id FROM mainline_items WHERE owner_actor_id = ? AND project_id = ? AND item_id IN (?, ?)")
        .all(scope.actorId, scope.projectId, relation.a, relation.b) as Array<{ item_id: string }>).map(row => row.item_id));
      if (!present.has(relation.a) || !present.has(relation.b)) {
        throw mainlineErrors.relation_changed("The relation no longer stands as it was shown", { key: "workbench.mainline.error.relation-changed" });
      }
      if (first !== null) {
        const arranged = scope.db.prepare("SELECT arrangement FROM mainline_arrangements WHERE owner_actor_id = ? AND project_id = ?")
          .get(scope.actorId, scope.projectId) as { arrangement: string } | undefined;
        const groups = arranged ? (JSON.parse(arranged.arrangement) as { groups?: Array<{ items: Array<{ item_id: string }> }> }).groups ?? [] : [];
        const open = new Set(groups.flatMap(group => group.items.map(entry => entry.item_id)));
        if (!open.has(relation.a) || !open.has(relation.b)) {
          throw mainlineErrors.relation_changed("The relation no longer stands as it was shown", { key: "workbench.mainline.error.relation-changed" });
        }
      }
    }
    if (first !== null && circular(scope, relation_id, relation, first)) {
      throw mainlineErrors.relation_circular("The order would make a matter wait for itself", { key: "workbench.mainline.error.relation-circular" });
    }
    scope.db.prepare(`DELETE FROM mainline_links WHERE owner_actor_id = ? AND project_id = ? AND first_item IS NULL AND decided_at < ? AND NOT ${FOR_GOOD}
      AND NOT EXISTS (SELECT 1 FROM mainline_suggestions said WHERE said.owner_actor_id = mainline_links.owner_actor_id AND said.project_id = mainline_links.project_id AND said.relation_id = mainline_links.relation_id)`)
      .run(scope.actorId, scope.projectId, new Date(Date.parse(now) - DISMISSED_KEPT_MS).toISOString());
    insert(scope, { relation_id, item_a: relation.a, item_b: relation.b, first_item: first, relation: JSON.stringify(relation), decided_at: now });
    changed();
  });
}

export function dropLink({ db, actorId, projectId }: LinkScope, relationId: string, changed: () => void): void {
  homeTransaction(db, () => {
    const { changes } = db.prepare("DELETE FROM mainline_links WHERE owner_actor_id = ? AND project_id = ? AND relation_id = ?").run(actorId, projectId, relationId);
    if (!changes) throw mainlineErrors.relation_changed("Nothing is settled about this relation", { key: "workbench.mainline.error.relation-changed" });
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
  for (const row of rows) if (row.first_item === null || !circular(scope, row.relation_id, { a: row.item_a, b: row.item_b }, row.first_item)) insert(scope, row);
}

export const other = ({ a, b }: Pick<BareRelation, "a" | "b">, one: string): string => one === a ? b : a;
