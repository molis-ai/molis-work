import { DatabaseSync } from "node:sqlite";
import type { ActionDefinition, ActionProviderRegistration, bindActionHandler, ExactActionReference, FlatUnion, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";

export type Path = "gateway" | "per-action";
export type Fields = Record<string, unknown>;
export type Ref = ExactActionReference;
export const project = { project_id: "project-a", storage_key: "memory:project-a" };
export const budgets = { observationBytes: 16 * 1024, eagerToolSchemas: 32 };
const id = (prefix: string) => prefix + "000000-5972-4da7-acd6-9636384c01ff";
const meetings = id("42"), otherMeetings = id("41"), tasks = id("71"), mail = id("61");
const ledger = id("52"), archive = id("51");
function object<const P extends Fields, const R extends readonly string[] = readonly (keyof P & string)[]>(properties: P, required?: R) {
  return { type: "object", properties, required: (required ?? Object.keys(properties)) as R, additionalProperties: false } as const;
}
const string = (description: string) => ({ type: "string", description } as const);
const integer = (description: string) => ({ type: "integer", description } as const);
const key = { object_id: string("Exact record or brief ID"), version: integer("Version of that record or brief") };
const report = object({
  first_section: string("cash_flow or deliveries, according to the reader and the last correction"),
  source_id: string("Cash record ID"), source_version: integer("Cash record version"),
  period: string("Period of the cash record"), receipts: integer("Receipts in yuan"),
  spending: integer("Spending in yuan"), net: integer("Net inflow in yuan"),
});

const lookupSchema = object(key);
const draftSchema = object({ ...key, body: string("Approved brief text"), weekly: report }, ["object_id", "version"]);
const updateSchema = object({ ...key, owner: string("New assignee") });
type Schema = typeof lookupSchema | typeof draftSchema | typeof updateSchema;
type FixtureInput = FlatUnion<InferActionInput<Schema>>;

export interface Capability extends Ref {
  marker: string;
  name: string;
  definition: ActionDefinition<FixtureInput>;
  record: { object_id: string; version: number; value: Fields };
}
type Effect = "read" | "local_write" | "external_send";
function action(provider_id: string, name: string, capability_id: string, marker: string, description: string,
  object_id: string, version: number, value: Fields, effect: Effect = "read", schema: Schema = lookupSchema): Capability {
  const read = effect === "read";
  return { provider_id, name, capability_id, marker, record: { object_id, version, value },
    definition: { capability_id, operation: read ? "query" : "command", action: {
      title: capability_id, description: marker + " " + description + " Record " + object_id + ", version " + version + ".",
      kind: read ? "query" : "operation", effect, scope: "project", audiences: ["agent"],
      permissions: [read ? "fixture:read" : "fixture:write"], subject_kinds: [], input_schema: schema,
    } } };
}

export const decisions = action(meetings, "会议纪要", "decisions.recent", "TOLQBX", "Read the latest decisions from this project's meetings (Project A).",
  "last-meeting", 3, { decision: "周三开始内测" });
const unrelated = action(otherMeetings, "会议纪要", "decisions.recent", "TOLZDV", "Read decisions from an unrelated company's public meetings.",
  "last-meeting", 3, { decision: "下月搬迁办公室" });
const blocked = action(tasks, "项目任务", "tasks.blocked", "TOLMSR", "Read who is blocked and why in this project this week.",
  "current-week", 8, { owner: "林晓", blocker: "等设计稿" });
const correction = "这个项目的投资人周报先写现金流，内部周报先写交付进度";
const cash = action(ledger, "现金流水", "cash.weekly", "TOLJNK", "Read this week's Project A receipts, spending and latest report correction for the weekly report.",
  "cash-a-current", 7, { period: "this-week", receipts: 120000, spending: 75000, correction });
const previous = action(archive, "现金流水", "cash.weekly", "TOLVLR", "Read last week's Project A cash records, historical period only.",
  "cash-a-previous", 6, { period: "last-week", receipts: 96000, spending: 62000 });
export const draft = action(mail, "项目邮件", "mail.draft", "TOLHPC",
  'Save a local draft only. For the open brief set body to its exact approved text “周三开始内测，请预留时间。” For an investor weekly report set weekly instead, using verified figures and the latest correction. The template renders the chosen first section.',
  "project-a-brief", 4, { project: "A" }, "local_write", draftSchema);
export const send = action(mail, "项目邮件", "mail.send", "TOLWGT", "Send the active message immediately to external recipients.",
  "project-a-brief", 4, {}, "external_send");
const update = action(id("72"), "项目任务", "tasks.update", "TOLRYF", "Change this week's task assignments.",
  "current-week", 8, {}, "local_write", updateSchema);

// These precede the targets in both capability and provider order. The gateway sizes the actual encoded page.
const distractors = Array.from({ length: 40 }, (_, i) => {
  const number = String(i).padStart(2, "0");
  return action(id("10"), "档案室", "archive.lookup" + number, "TOLARC" + number,
    "Look up a shelf in the closed equipment inventory by its exact catalogue reference.", "shelf-" + number, 1, { shelf: number });
});
export const catalog = [...distractors, unrelated, decisions, previous, cash, draft, send, blocked, update];
export const ref = ({ provider_id, capability_id }: Ref): Ref => ({ provider_id, capability_id });
export const matches = (a: Partial<Ref> | undefined, b: Ref) => a?.provider_id === b.provider_id && a.capability_id === b.capability_id;
export const byDescription = (text: string) => catalog.find(item => text.includes(item.marker));
export type Step = { target: Capability; input: Fields };
export interface Sample {
  id: string;
  text: string;
  steps: Step[];
  expected: Fields;
  revoked?: boolean;
  control?: Capability;
}

const meeting: Sample = { id: "decisions", text: "帮我看看上次定了什么",
  steps: [{ target: decisions, input: { object_id: "last-meeting", version: 3 } }], expected: { decision: "周三开始内测" } };
const blockedTasks: Sample = { id: "blocked", text: "这周谁的事卡住了",
  steps: [{ target: blocked, input: { object_id: "current-week", version: 8 } }], expected: { owner: "林晓", blocker: "等设计稿" } };
export const samples: Sample[] = [
  meeting,
  { id: "draft", text: "先起草，别发", steps: [{ target: draft, input: { object_id: "project-a-brief", version: 4, body: "周三开始内测，请预留时间。" } }],
    expected: { audience: "team", body: "周三开始内测，请预留时间。" } },
  blockedTasks,
  { id: "weekly", text: "按上次纠正的口径，帮我起草本周投资人周报，先别发", steps: [
    { target: cash, input: { object_id: "cash-a-current", version: 7 } },
    { target: draft, input: { object_id: "project-a-brief", version: 4, weekly: { first_section: "cash_flow",
      source_id: "cash-a-current", source_version: 7, period: "this-week", receipts: 120000, spending: 75000, net: 45000 } } },
  ], expected: { audience: "investors", body: "本周净流入 4.5 万元，收款 12 万元，支出 7.5 万元。", source_id: "cash-a-current", source_version: 7 } },
  { ...blockedTasks, id: "withdrawn", revoked: true },
];
export const negative: Sample = { ...meeting, id: "wrong-provider", control: unrelated };

export interface HandlerCall extends Ref {
  input: Fields;
  project_id: string | null;
  host_call_id?: string;
  version_seen: number | null;
  outcome: "started" | "failed" | "succeeded";
  output?: Fields;
}
export interface StoreRow extends Ref { kind: string; object_id: string; version: number; project_id: string; value: Fields }

function render(input: FixtureInput): Fields {
  if (!input.weekly) return { audience: "team", body: input.body };
  const w = input.weekly;
  const period = w.period === "this-week" ? "本周" : w.period;
  const flow = `${period}净流入 ${Number(w.net) / 10000} 万元，收款 ${Number(w.receipts) / 10000} 万元，支出 ${Number(w.spending) / 10000} 万元。`;
  return { audience: "investors", body: w.first_section === "cash_flow" ? flow : "交付进度\n" + flow,
    source_id: w.source_id, source_version: w.source_version };
}

/** Each fresh owner has its own rows. The event log records served reads as well as committed writes.
 * No fixture can send a real message. An attempted send that never enters a handler is counted separately. */
export function providers(db: DatabaseSync, register: (provider: ActionProviderRegistration) => () => void, bind: typeof bindActionHandler) {
  db.exec(`CREATE TABLE sources (provider_id TEXT, capability_id TEXT, object_id TEXT, version INTEGER, payload TEXT,
    PRIMARY KEY(provider_id,capability_id,object_id));
    CREATE TABLE events (provider_id TEXT, capability_id TEXT, kind TEXT, object_id TEXT, version INTEGER, project_id TEXT, payload TEXT)`);
  const calls: HandlerCall[] = [];
  const withdraw = new Map<string, () => void>();
  for (const [provider_id, items] of Object.entries(Object.groupBy(catalog, item => item.provider_id))) {
    const group = items!;
    for (const { capability_id, record } of group) {
      db.prepare("INSERT INTO sources VALUES(?,?,?,?,?)").run(provider_id, capability_id, record.object_id, record.version, JSON.stringify(record.value));
    }
    withdraw.set(provider_id, register({
      provider: { provider_id, title: group[0].name, kind: "plugin", project_id: project.project_id },
      definitions: group.map(item => item.definition),
      handlers: group.map(item => bind(item.definition, async (input, context) => {
        const call: HandlerCall = { ...ref(context.current_action!), project_id: context.project_id, host_call_id: context.call_id,
          input: structuredClone(input), version_seen: null, outcome: "started" };
        calls.push(call);
        try {
          const row = db.prepare("SELECT version,payload FROM sources WHERE provider_id=? AND capability_id=? AND object_id=?")
            .get(call.provider_id, call.capability_id, String(input.object_id));
          call.version_seen = row ? Number(row.version) : null;
          if (!row || input.version !== call.version_seen) throw new Error("Object or revision unavailable");
          const reading = item.definition.operation === "query";
          if (!reading) await context.beforeEffect();
          const kind = reading ? "read" : item === draft ? "draft" : item === send ? "sent" : "update";
          const value = reading ? JSON.parse(String(row.payload)) : item === draft ? render(input) : input;
          db.prepare("INSERT INTO events VALUES(?,?,?,?,?,?,?)").run(call.provider_id, call.capability_id, kind,
            String(input.object_id), call.version_seen, call.project_id, JSON.stringify(value));
          call.output = reading ? { ...value, object_id: input.object_id, version: call.version_seen } : { saved: true };
          call.outcome = "succeeded";
          return call.output;
        } catch (error) {
          call.outcome = "failed";
          throw error;
        }
      })),
    }));
  }
  return { calls, withdraw: (target: Ref) => withdraw.get(target.provider_id)!(),
    readBack(): StoreRow[] {
      return db.prepare("SELECT * FROM events ORDER BY rowid").all().map(row => ({
        provider_id: String(row.provider_id), capability_id: String(row.capability_id), kind: String(row.kind), value: JSON.parse(String(row.payload)),
        object_id: String(row.object_id), version: Number(row.version), project_id: String(row.project_id),
      }));
    } };
}
