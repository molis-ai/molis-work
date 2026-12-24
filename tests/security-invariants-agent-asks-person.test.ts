// SECURITY-INVARIANTS: a plugin's Agent round sees what must be asked of the person each time (a send out, a deletion) and may put one exact
// call on a card, but runs it only with their approval of that call (S-15, C-08). No other caller gets to see it that way.
import assert from "node:assert/strict";
import test from "node:test";
import { callFieldsFor } from "@molis-ai/molis-work-contracts/platform/action-call-fields";
import type { ActionCallContext, ActionView, EffectClass } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { assertMcpActionAuthority, resolveMcpActionContext, settingsPerson } from "../apps/local-host/dist/mcp-action-client.js";
import { actionPermission } from "../apps/local-host/dist/permission-host.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", MAIL = "51356ef3-5972-4da7-acd6-9636384c01ff";
const view = (effect: EffectClass, capability_id = `mail.${effect}`): ActionView => ({ capability_id, operation: effect === "read" ? "query" : "command",
  provider: { provider_id: MAIL, plugin_id: MAIL, kind: "plugin", title: "Mail" }, availability: { available: true },
  action: { title: capability_id, description: "A sample action", kind: effect === "read" ? "query" : "operation", effect, scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" } } });
const round: ActionCallContext = { actor_id: "agent:prologue", project_id: "project", audience: "agent", principal: { kind: "plugin", plugin_uuid: CODING }, permissions: [], call_id: "call" };
const asking: ActionCallContext = { ...round, asks_person: true };
const SEND = view("external_send"), WIPE = view("destructive"), NOTE = view("local_write"), LIST = view("read");
const names = (caller: ActionCallContext, service: ReturnType<typeof testPermissionService>) =>
  resolveMcpActionContext(caller, [SEND, WIPE, NOTE, LIST], service).allowed_actions!.map(ref => ref.capability_id);

test("S-15 C-08: a plugin's Agent round finds what must be asked each time, and without the person's approval of the call it is not there", () => {
  const service = testPermissionService();
  assert.deepEqual(names(asking, service), ["mail.external_send", "mail.destructive", "mail.local_write", "mail.read"]);
  assert.deepEqual(names(round, service), ["mail.local_write", "mail.read"], "a call that carries no approval reaches only what needs none");
  for (const row of [SEND, WIPE]) {
    const reference = { capability_id: row.capability_id, provider_id: MAIL };
    assertMcpActionAuthority(asking, [row], service, reference);
    assert.throws(() => assertMcpActionAuthority(round, [row], service, reference), { code: "mcp.action_revoked", kind: "forbidden" });
  }
});

test("S-15 C-08: asking the person lifts no refusal: an action turned off for the plugin or the Agent stays gone", async () => {
  for (const [subjectKey, key] of [[pluginSubjectKey(CODING), capability.action(SEND.capability_id)], ["mcp_client:agent:prologue", capability.mcpAction(MAIL, SEND.capability_id)]] as const) {
    const service = testPermissionService();
    await service.patchToggle(settingsPerson("project"), { scope: { kind: "partition", partitionId: "project" }, subjectKey, capability: key, enabled: false });
    assert.ok(!names(asking, service).includes("mail.external_send"), subjectKey);
    assert.ok(names(asking, service).includes("mail.destructive"));
  }
  assert.deepEqual(resolveMcpActionContext(asking, [SEND], undefined).allowed_actions, [], "with no permission service there is nobody to ask");
});

test("S-15 C-08: only a round of the Host's own Agent can ask: the same word on any other caller changes nothing, and it never travels on", () => {
  const service = testPermissionService(), permits = actionPermission(() => service);
  const outside: ActionCallContext = { ...asking, actor_id: "runtime:codex", audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:codex" } };
  const mcp = { ...SEND, action: { ...SEND.action, audiences: ["mcp" as const] } };
  assert.deepEqual(resolveMcpActionContext(outside, [mcp], service).allowed_actions, []);
  assert.equal(permits({ ...asking, actor_id: "person", audience: "plugin" }, SEND, SEND.provider), false, "a plugin calling as itself");
  assert.equal(permits({ ...asking, actor_id: "person" }, SEND, SEND.provider), false);
  assert.equal(permits(asking, SEND, SEND.provider), true);
  assert.equal(permits(round, SEND, SEND.provider), false);
  for (const place of ["plugin", "nested", "judgment"] as const) assert.ok(!("asks_person" in callFieldsFor(asking, place)), place);
});
