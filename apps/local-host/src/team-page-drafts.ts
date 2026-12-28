import { diff } from "node:util";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type { RealtimeDraftSpan } from "@molis-ai/molis-work-contracts/platform/realtime";
import { homeTransaction, openExistingHomeBlockDatabase, readStorageSpace, withHomeDatabase, type HomeTables, type PartitionLibrary } from "@molis-ai/molis-work-storage";

export interface TeamDraft { owner: string; projectId: string | null; key: string; revision: number; text: string }

const words = new Intl.Segmenter(undefined, { granularity: "word" });
const tokens = (text: string) => Array.from(words.segment(text), part => part.segment);

/** Keep unchanged words between edits as anchors. A character diff across the whole sentence
 * can match "work" to "workshop" on the other side of an unchanged shared word. */
function additions(next: string, previous: string): Uint8Array {
  const added = new Uint8Array(next.length);
  const at = next.indexOf(previous);
  if (at >= 0 && at === next.lastIndexOf(previous)) {
    return added.fill(1, 0, at).fill(1, at + previous.length);
  }
  let start = 0, end = 0, removed = "";
  function markRun() {
    if (!removed) added.fill(1, start, end);
    else if (end > start) {
      // Punctuation may simply split a shared word. Only mark genuinely added code points.
      let offset = start;
      for (const [operation, point] of diff(Array.from(next.slice(start, end)), Array.from(removed))) {
        if (operation === -1) continue;
        if (operation === 1) added.fill(1, offset, offset + point.length);
        offset += point.length;
      }
    }
    removed = "";
  }
  for (const [operation, token] of diff(tokens(next), tokens(previous))) {
    if (operation === -1) removed += token;
    else if (operation === 1) end += token.length;
    else {
      markRun();
      end += token.length;
      start = end;
    }
  }
  markRun();
  return added;
}

/** Use complete word boundaries even for one inserted letter. Separators keep only the new characters. */
export function insertedText(next: string, previous: string): string {
  if (!previous) return next;
  if (previous.includes(next)) return "";
  const added = additions(next, previous);
  let kept = "";
  for (const { segment, index, isWordLike } of words.segment(next)) {
    if (isWordLike) {
      if (added.subarray(index, index + segment.length).includes(1)) kept += segment;
    } else {
      for (let i = 0; i < segment.length; i++) if (added[index + i]) kept += segment[i];
    }
  }
  return kept;
}

const invalidRoomDraft = () => new ActionError("actions.input_invalid", "Invalid collaborative draft", { text_key: "common.error.invalid" });
const roomScopeSql = " WHERE actor=? AND plugin=? AND install=? AND project=? AND room=?";

function parseRoomSpans(raw: unknown): RealtimeDraftSpan[] {
  if (!Array.isArray(raw)) throw invalidRoomDraft();
  return raw.map(span => {
    if (!isRecord(span) || typeof span.field !== "string" || !span.field || typeof span.from !== "number"
      || !Number.isSafeInteger(span.from) || span.from < 0 || typeof span.text !== "string" || !span.text) throw invalidRoomDraft();
    return { field: span.field, from: span.from, text: span.text };
  });
}

/** Called in the page owner's transaction. Never rewrite the payload when later edits move or remove its text. */
export function roomDraft(db: PartitionLibrary["writer"], identity: string[], raw: unknown) {
  if (raw === undefined) {
    const rows = db.prepare("SELECT op, spans FROM team_room_drafts" + roomScopeSql + " ORDER BY rowid").all(...identity);
    return { value: JSON.stringify(rows.map(row => ({ op: JSON.parse(String(row.op)), spans: parseRoomSpans(JSON.parse(String(row.spans))) }))) };
  }
  if (typeof raw !== "string") throw invalidRoomDraft();
  let change: unknown;
  try { change = JSON.parse(raw); } catch { throw invalidRoomDraft(); }
  if (!isRecord(change)) throw invalidRoomDraft();
  if (typeof change.ack === "string" && Object.keys(change).length === 1) {
    db.prepare("DELETE FROM team_room_drafts" + roomScopeSql + " AND id=?").run(...identity, change.ack);
    return { value: null };
  }
  const { append: op, edits } = change;
  if (!isRecord(op) || op.type !== "op" || typeof op.id !== "string" || !op.id || typeof op.ai !== "boolean" ||
      !("value" in op) || !Array.isArray(edits)) throw invalidRoomDraft();
  db.prepare("INSERT INTO team_room_drafts VALUES (?,?,?,?,?,?,?,'[]')").run(...identity, op.id,
    JSON.stringify({ type: op.type, id: op.id, value: op.value, ai: op.ai }));
  const update = db.prepare("UPDATE team_room_drafts SET spans=?" + roomScopeSql + " AND id=? AND json_extract(op,'$.ai')=0");
  for (const edit of edits) {
    if (!isRecord(edit) || typeof edit.id !== "string" || (edit.id === op.id && op.ai)) throw invalidRoomDraft();
    // A concurrent acknowledgement can only remove an existing contribution. A later adjustment never recreates it.
    update.run(JSON.stringify(parseRoomSpans(edit.spans)), ...identity, edit.id);
  }
  return { value: null };
}

/** Only the plugin's still-pending human ranges can cross into the person's Shelf. Never parse the team's operation body here. */
export function recoverRoomDrafts(db: PartitionLibrary["reader"]): TeamDraft[] {
  const fields = new Map<string, { source: Omit<TeamDraft, "text">; parts: RealtimeDraftSpan[] }>();
  for (const row of db.prepare("SELECT plugin,install,project,room,id,spans FROM team_room_drafts WHERE actor=? AND spans<>'[]' ORDER BY rowid").iterate(LOCAL_PERSON_ACTOR_ID)) {
    for (const span of parseRoomSpans(JSON.parse(String(row.spans)))) {
      const key = JSON.stringify([row.plugin, row.install, row.project, row.room, span.field]);
      let group = fields.get(key);
      if (!group) {
        const source = {
          owner: String(row.plugin), projectId: String(row.project),
          key: JSON.stringify([row.install, row.room, span.field, row.id]), revision: 1,
        };
        fields.set(key, group = { source, parts: [] });
      }
      group.parts.push(span);
    }
  }
  return Array.from(fields.values(), ({ source, parts }) => ({
    ...source, text: parts.sort((a, b) => a.from - b.from).map(part => part.text).join(""),
  }));
}

export const TEAM_PAGE_DRAFT_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: `CREATE TABLE IF NOT EXISTS team_page_drafts (
  actor TEXT NOT NULL, plugin TEXT NOT NULL, install TEXT NOT NULL, project TEXT NOT NULL,
  key TEXT NOT NULL, value TEXT NOT NULL, typed_base TEXT, typed_view_base TEXT, typed_json INTEGER NOT NULL DEFAULT 0, typed_fields TEXT, revision INTEGER NOT NULL,
  PRIMARY KEY(actor, plugin, install, project, key)
);
CREATE TABLE IF NOT EXISTS team_room_drafts (
  actor TEXT NOT NULL, plugin TEXT NOT NULL, install TEXT NOT NULL, project TEXT NOT NULL,
  room TEXT NOT NULL, id TEXT NOT NULL, op TEXT NOT NULL, spans TEXT NOT NULL,
  PRIMARY KEY(actor, plugin, install, project, room, id)
);`,
  forgetProject: {
    id: "team-page-drafts", label: null,
    forget(db, projectId) {
      db.prepare("DELETE FROM team_room_drafts WHERE project=?").run(projectId);
      db.prepare("DELETE FROM team_page_drafts WHERE project=?").run(projectId);
    },
  },
};

const limit = 16 * 1024 * 1024;
// The CAS API takes two full UTF-8 strings and optionally the original text for a typed raw field.
// JSON escaping can expand a byte to six bytes. Enforce the decoded 16 MiB bound below.
export const TEAM_PAGE_DRAFT_BODY_BYTES = 3 * limit * 6 + 4096;
type Owner = { realtime?: boolean; actor_id: string; plugin_id: string; install_id: string; project_id: string | null };
type TypedField = { name: string; base: string };

function jsonString(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "string" ? value : null;
  } catch { return null; }
}

function formFields(raw: unknown): Record<string, string> {
  if (typeof raw !== "string") return {};
  try {
    const value = JSON.parse(raw);
    if (!isRecord(value) || !isRecord(value.fields)) return {};
    const fields: Record<string, string> = Object.create(null);
    for (const [name, entry] of Object.entries(value.fields)) {
      if (typeof entry === "string") fields[name] = entry;
    }
    return fields;
  } catch { return {}; }
}

// Keep only fields actually seen in a local input event. When a different field
// changes or a restored form is re-saved, retain prior evidence for unchanged text.
function fieldEvidence(next: string, row: { value?: unknown; typed_fields?: unknown } | undefined, edits: TypedField[]) {
  const current = formFields(next), previous = formFields(row?.value);
  const kept: Record<string, { origin: string; view: string }> = Object.create(null);
  const prior: Record<string, { origin: string; view: string }> = typeof row?.typed_fields === "string" ? JSON.parse(row.typed_fields) : {};
  for (const [name, base] of Object.entries(prior)) {
    if (typeof current[name] === "string" && current[name] === previous[name]) kept[name] = base;
  }
  for (const typed of edits) {
    if (typeof current[typed.name] !== "string") throw invalidPageDraft();
    const last = Object.hasOwn(prior, typed.name) ? prior[typed.name] : undefined;
    const continued = last && (previous[typed.name] === typed.base || last.view === typed.base || previous[typed.name] === current[typed.name]);
    kept[typed.name] = { origin: continued ? last.origin : typed.base, view: typed.base };
  }
  return Object.keys(kept).length ? JSON.stringify(kept) : null;
}

const invalidPageDraft = () => new ActionError("actions.input_invalid", "Invalid team page draft", { text_key: "common.error.invalid" });
const permitted = (value: unknown): value is string | null => value === null || (typeof value === "string" && Buffer.byteLength(value) <= limit);

export function teamPageDraft(home: string, owner: Owner, body: Record<string, unknown>) {
  if (owner.actor_id !== LOCAL_PERSON_ACTOR_ID || readStorageSpace(home)?.kind !== "team")
    throw new ActionError("actions.forbidden", "Current team page required", { text_key: "common.error.forbidden" });
  if (typeof body.key !== "string" || !body.key || body.key.length > 256
      || ("value" in body && !permitted(body.value))) throw invalidPageDraft();
  if (body.room === true) {
    if (!owner.realtime || !owner.project_id || Object.keys(body).some(key => !["key", "value", "room"].includes(key))) throw invalidPageDraft();
    const scope = [owner.actor_id, owner.plugin_id, owner.install_id, owner.project_id, body.key];
    return withHomeDatabase(home, TEAM_PAGE_DRAFT_TABLES, ({ writer }) =>
      homeTransaction(writer, () => roomDraft(writer, scope, body.value), TEAM_PAGE_DRAFT_TABLES.owner));
  }
  if (Object.keys(body).some(key => !["key", "value", "expected", "typedBase", "typedJson", "typedFields"].includes(key))
      || ("expected" in body && (!("value" in body) || !permitted(body.expected)))
      || ("typedBase" in body && (typeof body.value !== "string" || typeof body.typedBase !== "string" || !permitted(body.typedBase)))
      || ("typedJson" in body && (body.typedJson !== true || typeof body.typedBase !== "string" || jsonString(body.value) === null))) throw invalidPageDraft();
  const edits: TypedField[] = [];
  if (body.typedFields !== undefined) {
    if (!Array.isArray(body.typedFields) || typeof body.value !== "string" || body.typedBase !== undefined) throw invalidPageDraft();
    let size = 0;
    const names = new Set<string>();
    for (const field of body.typedFields) {
      if (!field || typeof field !== "object" || typeof field.name !== "string" || !field.name || names.has(field.name) ||
        typeof field.base !== "string") throw invalidPageDraft();
      size += Buffer.byteLength(field.base) + Buffer.byteLength(field.name);
      if (size > limit) throw invalidPageDraft();
      names.add(field.name);
      edits.push({ name: field.name, base: field.base });
    }
  }
  const { key } = body;
  const identity = [owner.actor_id, owner.plugin_id, owner.install_id, owner.project_id ?? "", key];
  return withHomeDatabase(home, TEAM_PAGE_DRAFT_TABLES, ({ reader, writer }) => {
    const locate = " FROM team_page_drafts WHERE actor=? AND plugin=? AND install=? AND project=? AND key=?";
    if (!("value" in body)) return { value: reader.prepare("SELECT value" + locate).get(...identity)?.value ?? null };
    const { value } = body;
    if (!permitted(value)) throw invalidPageDraft();
    return homeTransaction(writer, () => {
      const row = writer.prepare("SELECT value,typed_base,typed_view_base,typed_json,typed_fields" + locate).get(...identity);
      if ("expected" in body && (row?.value ?? null) !== body.expected) return { swapped: false };
      if (value === null) writer.prepare("DELETE" + locate).run(...identity);
      else {
        // A remounted raw or JSON-string field starts with the pending draft and keeps its original shared baseline.
        const viewBase = typeof body.typedBase === "string" ? body.typedBase : null;
        const isJson = body.typedJson === true;
        const priorJson = Boolean(row?.typed_json);
        const previousText = typeof row?.value === "string" ? (priorJson ? jsonString(row.value) : row.value) : null;
        const sameValue = row !== undefined && row.value === value;
        const continued = row !== undefined && typeof row.typed_base === "string" && (
          (sameValue && viewBase === null)
          || (viewBase !== null && priorJson === isJson && (sameValue || previousText === viewBase || row.typed_view_base === viewBase))
        );
        const typedBase = continued ? row.typed_base : viewBase;
        const typedViewBase = viewBase ?? (continued && typeof row.typed_view_base === "string" ? row.typed_view_base : null);
        const typedJson = continued ? Number(priorJson) : (viewBase !== null && isJson ? 1 : 0);
        writer.prepare(`INSERT INTO team_page_drafts VALUES (?,?,?,?,?,?,?,?,?,?,1) ON CONFLICT(actor,plugin,install,project,key)
          DO UPDATE SET value=excluded.value,typed_base=excluded.typed_base,typed_view_base=excluded.typed_view_base,typed_json=excluded.typed_json,typed_fields=excluded.typed_fields,revision=team_page_drafts.revision+1`)
          .run(...identity, value, typedBase, typedViewBase, typedJson, fieldEvidence(value, row, edits));
      }
      return { swapped: true };
    }, TEAM_PAGE_DRAFT_TABLES.owner);
  });
}

/** The messages a composer draft's owner holds beside it, as stored. */
export function heldDraftTexts(raw: unknown): string[] {
  const held: unknown = JSON.parse(String(raw));
  if (!Array.isArray(held)) throw new Error("TEAM_DRAFT_UNREADABLE");
  return held.map(one => {
    if (!isRecord(one) || typeof one.text !== "string") throw new Error("TEAM_DRAFT_UNREADABLE");
    return one.text;
  });
}

export function recoverPageDrafts(db: PartitionLibrary["reader"]): TeamDraft[] {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='team_page_drafts'").get()) return [];
  const result = recoverRoomDrafts(db);
  for (const row of db.prepare("SELECT * FROM team_page_drafts WHERE actor=? ORDER BY plugin,install,project,key").iterate(LOCAL_PERSON_ACTOR_ID)) {
    const add = (field: string | null, next: string, base: string) => {
      const text = insertedText(next, base);
      if (text) {
        result.push({
          owner: String(row.plugin), projectId: row.project ? String(row.project) : null,
          key: JSON.stringify([row.install, row.key, field]), revision: Number(row.revision), text,
        });
      }
    };
    if (typeof row.value !== "string") throw new Error("TEAM_DRAFT_UNREADABLE");
    if (typeof row.typed_base === "string") {
      const next = row.typed_json ? jsonString(row.value) : row.value;
      if (next === null) throw new Error("TEAM_DRAFT_UNREADABLE");
      add(null, next, row.typed_base);
      continue;
    }
    // A new conversation's drafts and held messages, of every window (the workbench's assistant/drafts.ts). Either may have
    // started from text filled from the team's pages, so only what was typed over its `base` is theirs.
    if (row.plugin === "assistant" && /-drafts(:|$)/u.test(String(row.key))) {
      const texts = heldDraftTexts(row.value), entries: { base?: unknown }[] = JSON.parse(row.value);
      texts.forEach((text, index) => {
        const { base } = entries[index]!;
        if (typeof base === "string") add(String(index), text, base);
      });
      continue;
    }
    if (typeof row.typed_fields !== "string") continue;
    const fields = formFields(row.value);
    for (const [field, base] of Object.entries(JSON.parse(row.typed_fields))) {
      if (!base || typeof base !== "object" || !("origin" in base) || typeof base.origin !== "string" || typeof fields[field] !== "string") throw new Error("TEAM_DRAFT_UNREADABLE");
      add(field, fields[field]!, base.origin);
    }
  }
  return result;
}

/** Device-local, inside the selected member's team replica. No personal-memory read or sync registration. */
export const TEAM_PUBLICATION_TABLES: HomeTables = {
  block: "home", owner: "apps/local-host",
  schema: `CREATE TABLE IF NOT EXISTS team_publications_pending (
    team TEXT NOT NULL, publisher TEXT NOT NULL, client TEXT NOT NULL, text TEXT NOT NULL,
    PRIMARY KEY(team,publisher,client)
  );`,
};

/** What this member confirmed for the team and never had a receipt for. Leaving the team keeps the words: the replica they wait in is removed. */
export function pendingPublications(home: string, team: string, publisher: string): TeamDraft[] {
  const db = openExistingHomeBlockDatabase(home, TEAM_PUBLICATION_TABLES);
  if (!db) return [];
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='team_publications_pending'").get()) return [];
    return db.prepare("SELECT client, text FROM team_publications_pending WHERE team=? AND publisher=? ORDER BY rowid").all(team, publisher)
      .map(row => ({ owner: "team-memory", projectId: null, key: String(row.client), revision: 1, text: String(row.text) }));
  } finally { db.close(); }
}

export interface PendingTeamPublication { clientId: string; text: string }

export function listPendingPublications(home: string, teamId: string, publisher: string): PendingTeamPublication[] {
  return withHomeDatabase(home, TEAM_PUBLICATION_TABLES, ({ reader }) =>
    reader.prepare("SELECT client AS clientId,text FROM team_publications_pending WHERE team=? AND publisher=? ORDER BY rowid")
      .all(teamId, publisher)
      .map(row => ({ clientId: String(row.clientId), text: String(row.text) })));
}

/** A retry is lookup-only. It cannot replace the confirmed text or create another intent. */
export function preparePendingPublication(home: string, teamId: string, publisher: string, clientId: string, text?: string): { teamId: string; clientId: string; confirmed: true; text: string } | null {
  return withHomeDatabase(home, TEAM_PUBLICATION_TABLES, ({ writer }) => {
    if (text !== undefined) {
      writer.prepare(`INSERT INTO team_publications_pending VALUES(?,?,?,?)
        ON CONFLICT(team,publisher,client) DO NOTHING`).run(teamId, publisher, clientId, text);
    }
    const saved = writer.prepare("SELECT text FROM team_publications_pending WHERE team=? AND publisher=? AND client=?")
      .get(teamId, publisher, clientId)?.text;
    if (typeof saved !== "string" || (text !== undefined && text !== saved)) return null;
    return { teamId, clientId, confirmed: true, text: saved };
  });
}

export function settlePendingPublication(home: string, teamId: string, publisher: string, clientId: string, text: string): void {
  withHomeDatabase(home, TEAM_PUBLICATION_TABLES, ({ writer }) => {
    writer.prepare("DELETE FROM team_publications_pending WHERE team=? AND publisher=? AND client=? AND text=?")
      .run(teamId, publisher, clientId, text);
  });
}
