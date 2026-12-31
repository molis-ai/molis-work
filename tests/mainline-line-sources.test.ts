import assert from "node:assert/strict";
import test from "node:test";
import { WORK_EVENTS_INPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { readWaiting, type MainlineClient } from "@molis-ai/molis-work-service-mainline";

const view = (capability_id: string, action: Partial<ActionView["action"]>) => ({ capability_id, operation: "query", provider: { provider_id: "p", title: "P", kind: "plugin" },
  action: { title: capability_id, subject_kinds: ["note"], ...action }, availability: { available: true } }) as unknown as ActionView;

test("reading what waits on the person asks a Host's client only for what tells events or tasks, never for the whole directory", async () => {
  const events = view("p.events", { input_type: WORK_EVENTS_INPUT_TYPE, output_type: WORK_EVENTS_OUTPUT_TYPE }), other = view("p.other", { input_type: "p.in", output_type: "p.out" });
  const now = "2026-12-30T10:00:00.000Z", asked: string[] = [];
  const client: MainlineClient = {
    discover: () => { throw new Error("the whole directory was read"); },
    discoverOne: () => undefined,
    discoverMatching: (_caller, select) => [events, other].filter(one => { const kept = select(one); if (kept) asked.push(one.capability_id); return kept; }),
    invoke: async () => ({ source: { surface: "notes", title: "Notes", icon: "note" }, events: [{ event_id: "e1", subject: { kind: "note", id: "n1" }, title: "Read me", summary: "", content: "", facts: [],
      category: "personal", placement: "active", occurred_at: now, state: "answer", needs_attention: true, open: null }] }),
  };
  const caller = { actor_id: "me", project_id: "project", audience: "user", permissions: [] } as unknown as ActionCallContext;
  const read = await readWaiting(caller, client, { now, from: "2026-12-30T00:00:00.000Z", to: "2026-12-31T00:00:00.000Z" });
  assert.deepEqual(asked, ["p.events"]);
  assert.deepEqual(read.items.map(item => item.subject), [{ kind: "note", id: "n1" }]);
});
