import { RISK_PLUGIN_ID } from "./identity.js";
import { readFields, splitFields } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncCollectionDefinition, SyncPortableRow } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { riskErrors } from "./error.js";
import { RISK_EDIT_FIELDS, RISK_EVENT_KINDS, RISK_LEVELS, RISK_STATUSES } from "./model.js";

const collection = "risks";
const itemColumns = ["risk_id", "title", "statement", "impact", "likelihood", "treatment", "owner_name", "status",
  "created_by", "created_at", "updated_at", "closed_at"];
const linkColumns = ["subject_kind", "subject_id", "added_by", "added_at"];
const eventColumns = ["event_id", "kind", "detail_json", "actor_id", "at"];
const tracking: PluginSyncCollectionDefinition["tracking"] = [{ table: "risk_items",
  key: [{ scope: "projectId" }, { literal: "risk" }, { column: "risk_id" }],
  revision: { table: "risk_editor_versions", key: [{ column: "risk_id", rowColumn: "risk_id" }], column: "revision", rowColumn: "revision" } }];

export const riskSync: PluginSyncDeclaration = { protocol_version: 1, collections: [
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  { id: collection,
    adapter: { projection: "owner", conflict: "keep-both", availability: "passive", location: { surface: RISK_PLUGIN_ID, project: true, record: 2 } },
    title: "项目风险", schema_version: 1, requires: [], tracking },
] };

function refuse(): never {
  throw riskErrors.invalid("Synced risk content is not valid", { key: "common.error.invalid" });
}
function requireValue(value: unknown): asserts value {
  if (!value) refuse();
}
function requiredSplit<F extends string>(value: unknown, keys: readonly F[]): { fields: Record<F, unknown>; rest: Record<string, unknown> } {
  const split = splitFields(value, keys, refuse);
  for (const key of keys) requireValue(Object.hasOwn(split.fields, key));
  return split as { fields: Record<F, unknown>; rest: Record<string, unknown> };
}
function put(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}
function mergeOwn(extras: Record<string, unknown> | undefined, known: Record<string, unknown>): Record<string, unknown> {
  if (!extras) return known;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(extras)) put(out, key, value);
  for (const [key, value] of Object.entries(known)) put(out, key, value);
  return out;
}
const nonEmpty = (value: Record<string, unknown>): Record<string, unknown> | undefined => Object.keys(value).length ? value : undefined;
const linkIdentity = (row: Record<string, unknown>): string => JSON.stringify([row.subject_kind, row.subject_id]);
type RiskExtras = {
  envelope?: Record<string, unknown>;
  item?: Record<string, unknown>;
  links?: Record<string, Record<string, unknown>>;
  events?: Record<string, Record<string, unknown>>;
};
function withExtras(value: { spaceId: string; item: Record<string, unknown>; links: Record<string, unknown>[]; events: Record<string, unknown>[] }, extras: RiskExtras | undefined) {
  if (!extras) return value;
  const links = value.links.map(row => {
    const id = linkIdentity(row);
    return mergeOwn(extras.links && Object.hasOwn(extras.links, id) ? extras.links[id] : undefined, row);
  });
  const events = value.events.map(row => {
    const id = String(row.event_id);
    return mergeOwn(extras.events && Object.hasOwn(extras.events, id) ? extras.events[id] : undefined, row);
  });
  return mergeOwn(extras.envelope, { spaceId: value.spaceId, item: mergeOwn(extras.item, value.item), links, events });
}
const text = (value: unknown) => typeof value === "string";
const identity = (value: unknown) => typeof value === "string" && /\S/u.test(value) && !/^(?:[\\/]|[a-z]:[\\/]|file:)/iu.test(value);
const stamp = (value: unknown) => typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));

function json(value: unknown): unknown {
  requireValue(typeof value === "string");
  try { return JSON.parse(value); } catch { throw riskErrors.invalid("Synced risk content is not JSON", { key: "common.error.invalid" }); }
}

function eventDetail(kind: unknown, value: unknown, riskId: string): void {
  if (kind === "created") {
    splitFields(value, [], refuse);
    return;
  }
  if (kind === "note") {
    requireValue(text(readFields(value, ["text"], refuse).text));
    return;
  }
  if (kind === "updated") {
    const { fields } = readFields(value, ["fields"], refuse);
    requireValue(Array.isArray(fields) && fields.length > 0 && fields.length <= RISK_EDIT_FIELDS.length && fields.every(field => RISK_EDIT_FIELDS.some(key => key === field)));
    return;
  }
  if (kind === "status") {
    const { fields: detail } = splitFields(value, ["status", "previous_status", "text"], refuse);
    requireValue(Object.hasOwn(detail, "status") && Object.hasOwn(detail, "previous_status"));
    requireValue(RISK_STATUSES.some(status => status === detail.status) && RISK_STATUSES.some(status => status === detail.previous_status)
      && (detail.text === undefined || text(detail.text)));
    return;
  }
  const { subject } = readFields(value, ["subject"], refuse);
  const { kind: subjectKind, id } = readFields(subject, ["kind", "id"], refuse);
  checkSubject(subjectKind, id, riskId);
}

function checkSubject(kind: unknown, id: unknown, riskId: string): void {
  requireValue(identity(kind) && identity(id) && !(kind === "risk" && id === riskId));
}

function portable(value: unknown, riskId: string, spaceId: string, projectId: string) {
  const wireSplit = requiredSplit(value, ["spaceId", "item", "links", "events"]);
  const wire = wireSplit.fields;
  const itemSplit = requiredSplit(wire.item, itemColumns);
  const item = itemSplit.fields;
  // C-11: risk lives in a partition-scoped library without a project_id column; reject a mismatched partition label if a newer copy carries one.
  if (Object.hasOwn(itemSplit.rest, "project_id") && itemSplit.rest.project_id !== projectId) refuse();
  requireValue(wire.spaceId === spaceId && item.risk_id === riskId);
  requireValue(typeof item.title === "string" && item.title.trim() && text(item.title)
    && text(item.statement) && text(item.treatment)
    && (item.owner_name === null || text(item.owner_name)));
  requireValue(RISK_LEVELS.some(level => level === item.impact) && RISK_LEVELS.some(level => level === item.likelihood)
    && RISK_STATUSES.some(status => status === item.status) && identity(item.created_by) && stamp(item.created_at) && stamp(item.updated_at)
    && (item.status === "closed" ? stamp(item.closed_at) : item.closed_at === null));
  requireValue(Array.isArray(wire.links) && Array.isArray(wire.events));
  const linkExtras: Record<string, Record<string, unknown>> = {};
  const links = wire.links.map(entry => {
    const split = requiredSplit(entry, linkColumns);
    const row = split.fields;
    checkSubject(row.subject_kind, row.subject_id, riskId);
    requireValue(identity(row.added_by) && stamp(row.added_at));
    if (Object.keys(split.rest).length) put(linkExtras, linkIdentity(row), split.rest);
    return row as SyncPortableRow;
  });
  const eventExtras: Record<string, Record<string, unknown>> = {};
  const events = wire.events.map(entry => {
    const split = requiredSplit(entry, eventColumns);
    const row = split.fields;
    requireValue(identity(row.event_id) && identity(row.actor_id) && stamp(row.at) && RISK_EVENT_KINDS.some(kind => kind === row.kind));
    eventDetail(row.kind, json(row.detail_json), riskId);
    if (Object.keys(split.rest).length) put(eventExtras, String(row.event_id), split.rest);
    return row as SyncPortableRow;
  });
  const extras: RiskExtras = {};
  if (Object.keys(wireSplit.rest).length) extras.envelope = wireSplit.rest;
  if (Object.keys(itemSplit.rest).length) extras.item = itemSplit.rest;
  if (Object.keys(linkExtras).length) extras.links = linkExtras;
  if (Object.keys(eventExtras).length) extras.events = eventExtras;
  return { item: item as SyncPortableRow, links, events, extras: nonEmpty(extras as Record<string, unknown>) as RiskExtras | undefined };
}

export function riskCollection(projectId: string): PluginSyncCollectionDefinition {
  return { statusScope: "library", tracking, create(db, context) {
    const keyId = (key: string) => {
      const tuple = json(key);
      requireValue(Array.isArray(tuple) && tuple.length === 3 && tuple[0] === projectId && tuple[1] === "risk"
        && typeof tuple[2] === "string" && identity(tuple[2]));
      return tuple[2];
    };
    const ownerRow = (id: string) => {
      return db.prepare(`SELECT ${itemColumns.join(", ")}, revision FROM risk_items WHERE risk_id = ?`).get(id);
    };
    const addRows = (table: string, columns: readonly string[], id: string, rows: readonly SyncPortableRow[]) => {
      const insert = db.prepare(`INSERT INTO ${table} (risk_id, ${columns.join(", ")}) VALUES (${["?", ...columns.map(() => "?")].join(", ")})`);
      for (const row of rows) insert.run(id, ...columns.map(column => row[column] ?? null));
    };
    return {
      authorizeKey(key) {
        keyId(key);
        context.project(projectId);
      },
      belongsToProject: (_key, candidate) => candidate === projectId,
      canUpload: () => context.canUploadProject(projectId),
      read(key) {
        const id = keyId(key), row = ownerRow(id);
        if (!row) return null;
        const item = Object.fromEntries(itemColumns.map(column => [column, row[column]]));
        const links = db.prepare(`SELECT ${linkColumns.join(", ")} FROM risk_links WHERE risk_id = ? ORDER BY subject_kind, subject_id`).all(id);
        const events = db.prepare(`SELECT ${eventColumns.join(", ")} FROM risk_events WHERE risk_id = ? ORDER BY at, rowid`).all(id);
        const value = { spaceId: context.spaceId, item, links, events };
        portable(value, id, context.spaceId, projectId);
        return value;
      },
      readReceived(key, value) {
        const id = keyId(key);
        const { item, links, events, extras } = portable(value, id, context.spaceId, projectId);
        return withExtras({ spaceId: context.spaceId, item, links, events }, extras);
      },
      extractExtras(key, value) {
        return portable(value, keyId(key), context.spaceId, projectId).extras as Record<string, unknown> | undefined;
      },
      mergeExtras(_key, value, extras) {
        return withExtras(value as { spaceId: string; item: Record<string, unknown>; links: Record<string, unknown>[]; events: Record<string, unknown>[] }, extras as RiskExtras);
      },
      apply(key, value) {
        const id = keyId(key), current = ownerRow(id);
        if (value === null) {
          db.prepare("DELETE FROM risk_items WHERE risk_id = ?").run(id);
          return;
        }
        const { item, links, events } = portable(value, id, context.spaceId, projectId);
        const high = db.prepare("SELECT revision FROM risk_editor_versions WHERE risk_id = ?").get(id)?.revision;
        const revision = Math.max(Number(high ?? 0), Number(current?.revision ?? 0)) + 1;
        db.prepare(`INSERT INTO risk_items (${itemColumns.join(", ")}, revision) VALUES (${[...itemColumns.map(() => "?"), "?"].join(", ")})
          ON CONFLICT(risk_id) DO UPDATE SET ${itemColumns.slice(1).map(column => `${column} = excluded.${column}`).join(", ")}, revision = excluded.revision`)
          .run(...itemColumns.map(column => item[column] ?? null), revision);
        db.prepare("DELETE FROM risk_links WHERE risk_id = ?").run(id);
        db.prepare("DELETE FROM risk_events WHERE risk_id = ?").run(id);
        addRows("risk_links", linkColumns, id, links);
        addRows("risk_events", eventColumns, id, events);
      },
    };
  } };
}
