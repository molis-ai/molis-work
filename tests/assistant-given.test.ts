/** What a round of the Assistant that goes on by itself may do at most, and who ends that (S-continuation-start, 120-4). */
import assert from "node:assert/strict";
import test from "node:test";
import type { AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { givenNow, limited, limitOf, mayUsePanel } from "../horizontal/assistant/dist/assistant-given.js";

const view = (capability_id: string) => ({ capability_id, operation: "command", provider: { provider_id: "notes" }, availability: { available: true }, action: {} });
const KEY = (capability_id: string) => JSON.stringify([capability_id, "notes"]);

test("S-continuation-start 120-4 a round that is held to less is offered no more, calls no more, and neither remembers nor looks anything up that the one that waited could not", async () => {
  const called: string[] = [], authority = { memory: async () => ({ spaces: [] }), actions: async () => ({ discover: async () => [view("read"), view("send")], discoverOne: async ({ capability_id }: { capability_id: string }) => view(capability_id),
    invoke: async ({ capability_id }: { capability_id: string }) => { called.push(capability_id); return {}; }, memory: { search: () => undefined } }) } as unknown as AgentStartAuthority;
  const quiet = limited(authority, [KEY("read")]), client = await quiet.actions!("prologue");
  assert.deepEqual([(await client.discover()).map(({ capability_id }) => capability_id), await client.discoverOne!({ capability_id: "send", provider_id: "notes" }), quiet.memory, "memory" in client], [["read"], undefined, undefined, false]);
  await client.invoke({ capability_id: "read", provider_id: "notes" }, {});
  await assert.rejects(async () => client.invoke({ capability_id: "send", provider_id: "notes" }, {}), { code: "assistant.action_revoked" });
  assert.deepEqual(called, ["read"]);
  const whole = await givenNow({} as never, authority, "prologue", { remembers: true, surfaces: ["browser"] }), same = limited(authority, whole);
  assert.ok(same.memory && "memory" in await same.actions!("prologue"));
  // The side panel is there as long as nothing of it is open to the AI now that was not then.
  assert.deepEqual([mayUsePanel(whole, ["browser"]), mayUsePanel(whole, ["browser", "desktop"]), mayUsePanel(whole, []), mayUsePanel(undefined, ["desktop"])], [true, false, true, true]);
  assert.deepEqual(await givenNow({ limited_to: [KEY("read")] } as never, authority, "prologue", { remembers: true, surfaces: ["browser"] }), [KEY("read")], "it hands on no more than it has");
});

test("S-continuation-start 120-4 the limit goes on with the conversation and to its parts, until the person speaks, answers or presses there", () => {
  const held = { limited_to: ["a", "b"] }, parent = () => ({ limited_to: ["p"] }) as never, by = (intent: object, written?: "host" | "assistant" | "page") => limitOf(held, intent as never, written, parent);
  assert.deepEqual(by({ byHost: true, given: new Set(["b", "c"]) }, "host"), ["b"]);
  assert.deepEqual(limitOf({}, { byHost: true, given: new Set(["b", "c"]) } as never, "host", parent), ["b", "c"]);
  for (const goes_on of [{ byHost: true, resume_wait: "explicit" }, { byHost: true, event: { source: "handback" } }, { byHost: true, schedule_label: "x" }, { byHost: true, event: { source: "parked-answer" }, parent_answer: true }]) assert.deepEqual(by(goes_on, "host"), ["a", "b"], JSON.stringify(goes_on));
  for (const source of ["delegation", "correction"]) assert.deepEqual(by({ byHost: true, event: { source } }, "assistant"), ["p"], "a part has it from who hands it out");
  for (const [intent, written] of [[{}, undefined], [{ byHost: true }, "page"], [{ byHost: true, event: { source: "parked-answer" } }, "host"], [{ byHost: true, event: { source: "folder-answer" } }, "host"],
    [{ byHost: true, event: { source: "parked-answer" }, subtask: {} }, "host"], [{ byHost: true, resume_wait: "explicit", persons_part: true }, "host"]] as const)
    assert.equal(by(intent, written), undefined, JSON.stringify([intent, written]));
});
