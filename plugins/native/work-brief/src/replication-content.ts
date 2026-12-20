import { splitFields } from "@molis-ai/molis-work-plugin-sdk";
import { textRefProblems } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workBriefErrors } from "./error.js";
import { BRIEF_LIMITS } from "./model.js";

export function requireBriefSync(value: unknown): asserts value {
  if (!value) throw workBriefErrors.invalid("Synced brief content is not valid", { key: "common.error.invalid" });
}
const refuse = (): never => { throw workBriefErrors.invalid("Synced brief content is not valid", { key: "common.error.invalid" }); };

/** Decision 105: keep unknown extra fields on synced brief JSON objects while still requiring every named field. */
export function object(value: unknown, required: readonly string[] = []): Record<string, unknown> {
  requireBriefSync(value && typeof value === "object" && !Array.isArray(value));
  const record = value as Record<string, unknown>;
  requireBriefSync(required.every(key => Object.hasOwn(record, key) && record[key] !== undefined));
  return record;
}

export function splitObject<F extends string>(value: unknown, required: readonly F[]): { fields: Record<F, unknown>; rest: Record<string, unknown> } {
  const split = splitFields(value, required, refuse);
  for (const key of required) requireBriefSync(Object.hasOwn(split.fields, key));
  return split as { fields: Record<F, unknown>; rest: Record<string, unknown> };
}

export function parse(value: unknown): unknown {
  requireBriefSync(typeof value === "string");
  try { return JSON.parse(value); } catch { throw workBriefErrors.invalid("Synced brief content is not JSON", { key: "common.error.invalid" }); }
}

export function text(value: unknown, maximum = Number.POSITIVE_INFINITY): value is string {
  return typeof value === "string" && [...value].length <= maximum;
}

export function id(value: unknown): value is string {
  return text(value, BRIEF_LIMITS.id) && identifier(value);
}

const identifier = (value: unknown): value is string => typeof value === "string" && !!value && !/^(?:[\\/]|[a-z]:[\\/]|file:)/iu.test(value);

export const version = (value: unknown, minimum = 1) => Number.isSafeInteger(value) && Number(value) >= minimum;
export const stamp = (value: unknown) => text(value, 40) && Number.isFinite(Date.parse(value));

export function list(value: unknown, maximum = Number.POSITIVE_INFINITY): unknown[] {
  requireBriefSync(Array.isArray(value) && value.length <= maximum);
  return value;
}

function subject(value: unknown): void {
  const { kind, id: subjectId } = object(value, ["kind", "id"]);
  requireBriefSync(identifier(kind) && identifier(subjectId));
}

export function checkProducer(value: unknown): void {
  const producer = object(value, ["kind"]);
  if (producer.kind === "task") subject(producer.subject);
  else requireBriefSync((producer.kind === "assistant" || producer.kind === "person") && producer.subject === undefined);
}

export function portableBody(raw: unknown, fromLocal: boolean): string {
  const body = object(parse(raw), ["sources", "claims", "attention", "next"]);
  for (const value of list(body.sources)) {
    const row = object(value, ["plugin_id", "name", "read", "subjects", "turn"]);
    requireBriefSync(id(row.plugin_id) && ["ok", "stale", "unreadable", "unauthorized", "none"].includes(String(row.read))
      && ["idle", "moving", "waiting", "blocked"].includes(String(row.turn)) && (row.read_at === undefined || stamp(row.read_at)));
    requireBriefSync(textRefProblems(row.name, { owned: true }).length === 0
      && (row.summary === undefined || textRefProblems(row.summary, { owned: true }).length === 0));
    for (const reference of list(row.subjects)) subject(reference);
  }
  for (const value of list(body.claims)) {
    const row = object(value, ["claim_id", "text", "cites"]);
    requireBriefSync(id(row.claim_id) && text(row.text) && (row.supplied_by === undefined || row.supplied_by === "owner")
      && (row.no_basis === undefined || row.no_basis === true) && (row.edited === undefined || row.edited === true));
    for (const item of list(row.cites)) {
      const cite = object(item, ["subject", "owner_plugin_id", "revision", "title", "read_at"]);
      subject(cite.subject);
      requireBriefSync(text(cite.owner_plugin_id, 200) && (cite.revision === "" || identifier(cite.revision))
        && typeof cite.title === "string" && stamp(cite.read_at)
        && (cite.gap === undefined || ["changed", "gone", "unreadable"].includes(String(cite.gap))));
    }
  }
  for (const value of list(body.attention)) {
    const row = object(value, ["item_id", "subject", "owner_plugin_id", "why"]);
    subject(row.subject);
    requireBriefSync(identifier(row.item_id) && (row.owner_plugin_id === "" || id(row.owner_plugin_id)) && text(row.why) && (row.blocked === undefined || row.blocked === true));
  }
  for (const value of list(body.next)) {
    const row = object(value, ["option_id", "text", "why", "act"]);
    requireBriefSync(id(row.option_id) && text(row.text) && text(row.why));
    if (row.subject !== undefined) subject(row.subject);
    if (fromLocal) row.act = { kind: "assistant" };
    else requireBriefSync(object(row.act, ["kind"]).kind === "assistant");
  }
  return JSON.stringify(body);
}
