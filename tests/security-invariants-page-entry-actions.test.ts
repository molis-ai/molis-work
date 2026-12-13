import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionUserAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { agentReviewProvider, assistantPanelProvider, contextOnboardingProvider, installHostUiText, PLUGIN_CONSENT_PERMISSIONS, pluginConsentActions, pluginConsentProvider,
  webEntryDoor, webEntryProvider } from "@molis-ai/molis-work-app-local-host";

// The doors' refusals are said in the request's language, from the Host's own text.
installHostUiText();

// S-page-entry-actions (docs/system/security-invariants/S-page-entry-actions.md; B9, specs/visual-ui-experience/work-items/batch27-http-write-actions):
// the writes of the first-run journey, the review queue and the Assistant panel became actions, and stay the person's own on that page. Each
// serves only a call its page's route issued for this request; no Agent, MCP client, workflow or plugin sees them, and no text a caller can
// write, no other door's credential and no credential after its request is that call.

const refused = (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden";
const person = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [], ...extra });
const pages = () => {
  const service = new ActionService();
  const providers = [contextOnboardingProvider(), agentReviewProvider(), assistantPanelProvider()];
  for (const provider of providers) service.registerProvider(provider);
  return { service, definitions: providers.flatMap(provider => provider.definitions) };
};

test("S-page-entry-actions 1: the pages' writes are listed for the person only; agents, MCP clients, workflows and plugins do not see them", async () => {
  const { service, definitions } = pages();
  assert.ok(definitions.length >= 30, "the three groups' writes are registered");
  const ids = new Set(definitions.map(definition => definition.capability_id));
  assert.ok(["onboarding.context.adopt", "agent.reviews.decide", "assistant.panel.send", "assistant.panel.works.cards.run"].every(id => ids.has(id)));
  assert.equal((await service.discover(person())).filter(view => ids.has(view.capability_id)).length, ids.size);
  for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
    assert.deepEqual((await service.discover(person({ audience }))).filter(view => ids.has(view.capability_id)), [], `${audience} does not see them`);
  }
  for (const definition of definitions) assert.deepEqual(definition.action.audiences, ["user"], definition.capability_id);
});

test("S-page-entry-actions 2: without the page's own credential every write is refused before its owner is reached", async () => {
  const { service, definitions } = pages();
  const text = { source: "web", conversation_ref: "web:assistant:panel", message_ref: "web:forged" } as const;
  const cases: Array<[string, Partial<ActionCallContext>]> = [
    ["no user_action", {}],
    ["the credential's text written by hand", { user_action: text }],
    ["the same text, frozen", { user_action: Object.freeze({ ...text }) }],
    ["a call made on the person's behalf", { delegated_by: "7dbf91a7-59c1-407d-97e9-67ad0b76db20", user_action: text }],
    ["an Agent's call", { audience: "agent", principal: { kind: "assistant" }, user_action: text }],
  ];
  for (const definition of definitions) {
    for (const [label, extra] of cases) {
      // The handler's first step is the door: an input of any shape is never read when the call did not come through it. So the consent an
      // onboarding adoption records for the plugins it turns on (113 P3, 「两条路都算」) is only ever the person's: its port comes with the page's entry.
      await assert.rejects(service.invoke(person(extra), definition, {}), error => error instanceof ActionError, `${definition.capability_id}: ${label}`);
    }
    await assert.rejects(service.invoke(person({ user_action: text }), definition, minimalInput(definition.action.input_schema)), refused, `${definition.capability_id} with a valid input`);
  }
});

test("S-page-entry-actions 3: a door's credential is good for its own actions, during its own request", async () => {
  const service = new ActionService(), ran: Array<{ door: string; entry: string; user_action: ActionUserAction | undefined }> = [];
  const doorA = webEntryDoor<string>("test:a", () => "A only"), doorB = webEntryDoor<string>("test:b", () => "B only");
  const schema = { type: "object", properties: {} } as const;
  const a = doorA.define({ capability_id: "test.door.a", title: "A", description: "A", scope: "home", effect: "local_write", input_schema: schema },
    (entry, _input, caller) => { ran.push({ door: "a", entry, user_action: caller.user_action }); return {}; });
  const b = doorB.define({ capability_id: "test.door.b", title: "B", description: "B", scope: "home", effect: "local_write", input_schema: schema },
    (entry, _input, caller) => { ran.push({ door: "b", entry, user_action: caller.user_action }); return {}; });
  service.registerProvider(webEntryProvider("system.test-doors", "Doors", [a, b]));
  const host = { homeActionClient: () => service, actionClient: () => service };
  const request = { headers: { "x-molis-work-idempotency-key": "request-1" } };

  await doorA.invoke({ host, request, entry: "request one" }, a.definition, {});
  assert.deepEqual(ran.map(row => [row.door, row.entry]), [["a", "request one"]], "the handler gets this request's entry");
  const issued = ran[0]!.user_action!;
  assert.ok(Object.isFrozen(issued));

  await assert.rejects(doorA.invoke({ host, request, entry: "request two" }, b.definition, {}), refused, "one door's credential does not open another's action");
  await assert.rejects(service.invoke(person({ user_action: issued }), a.definition, {}), refused, "the credential ends with its request");
  await assert.rejects(service.invoke(person({ user_action: { ...issued } }), a.definition, {}), refused, "a copy of it is not it");
  await assert.rejects(service.invoke(person({ user_action: issued, project_id: "project-one" }), a.definition, {}), refused, "nor for another project");
  assert.equal(ran.length, 1, "no refused call reached a handler");
});

test("S-page-entry-actions 4: a request that closed before its action runs reaches no handler", async () => {
  const service = new ActionService(), ran: string[] = [];
  const door = webEntryDoor<string>("test:closed", () => "closed only");
  const schema = { type: "object", properties: {} } as const;
  const action = door.define({ capability_id: "test.door.closed", title: "Closed", description: "Closed", scope: "home", effect: "local_write", input_schema: schema },
    entry => { ran.push(entry); return {}; });
  service.registerProvider(webEntryProvider("system.test-closed", "Closed", [action]));
  const host = { homeActionClient: () => service, actionClient: () => service };
  const closed = new AbortController(); closed.abort();
  await assert.rejects(door.invoke({ host, request: { headers: {} }, entry: "closed", signal: closed.signal }, action.definition, {}),
    error => error instanceof Error && error.name === "AbortError");
  assert.deepEqual(ran, [], "a closed request is refused before its handler");
});

test("S-page-entry-actions 5: a settings page's door enters with the caller its route built, for that request and project only", async () => {
  const service = new ActionService(), ran: Array<{ entry: string; user_action: ActionUserAction | undefined }> = [];
  const doorA = webEntryDoor<string>("test:settings-a", () => "A only"), doorB = webEntryDoor<string>("test:settings-b", () => "B only");
  const schema = { type: "object", properties: {} } as const;
  const a = doorA.define({ capability_id: "test.settings.a", title: "A", description: "A", scope: "project", effect: "local_write", input_schema: schema },
    (entry, _input, caller) => { ran.push({ entry, user_action: caller.user_action }); return {}; });
  const b = doorB.define({ capability_id: "test.settings.b", title: "B", description: "B", scope: "project", effect: "local_write", input_schema: schema }, () => ({}));
  service.registerProvider(webEntryProvider("system.test-settings-doors", "Settings doors", [a, b]));
  // The Home's agreements handler checks its own door first: an input of any shape is never read without it.
  service.registerProvider(pluginConsentProvider({} as never));
  const routed = person({ project_id: "project-one", permissions: [...PLUGIN_CONSENT_PERMISSIONS] });

  await doorA.enter(routed, "request one", caller => service.invoke(caller, a.definition, {}));
  assert.deepEqual(ran.map(row => row.entry), ["request one"], "the handler gets this request's entry");
  const issued = ran[0]!.user_action!;
  assert.ok(Object.isFrozen(issued));

  const inside: Array<[string, (caller: ActionCallContext) => Promise<unknown>]> = [
    ["another door's action", caller => service.invoke(caller, b.definition, {})],
    ["the Home agreements' handler", caller => service.invoke({ ...caller, project_id: null }, pluginConsentActions.list, { plugin_id: "7dbf91a7-59c1-407d-97e9-67ad0b76db20" })],
    ["another project", caller => service.invoke({ ...caller, project_id: "project-two" }, a.definition, {})],
    ["a call made on the person's behalf", caller => service.invoke({ ...caller, delegated_by: "7dbf91a7-59c1-407d-97e9-67ad0b76db20" }, a.definition, {})],
    ["a copy of the credential", caller => service.invoke({ ...caller, user_action: { ...caller.user_action! } }, a.definition, {})],
  ];
  for (const [label, run] of inside) await assert.rejects(doorA.enter(routed, "request two", run), refused, `refused during the request: ${label}`);
  await assert.rejects(service.invoke({ ...routed, user_action: issued }, a.definition, {}), refused, "the credential ends with its request");
  assert.equal(ran.length, 1, "no refused call reached a handler");
});

/** The smallest input the schema accepts, so a refusal is the door's and not the schema's. */
function minimalInput(schema: unknown): unknown {
  const shape = schema as {
    type?: unknown;
    anyOf?: readonly unknown[];
    oneOf?: readonly unknown[];
    const?: unknown;
    enum?: readonly unknown[];
    properties?: Record<string, unknown>;
    required?: readonly string[];
    minimum?: number;
  };
  if (shape.anyOf?.length) return minimalInput(shape.anyOf[0]);
  if (shape.oneOf?.length) return minimalInput(shape.oneOf[0]);
  if (shape.const !== undefined) return shape.const;
  if (shape.enum) return shape.enum[0];
  if (shape.type === "object") {
    return Object.fromEntries((shape.required ?? []).map(name => [name, minimalInput(shape.properties?.[name] ?? {})]));
  }
  if (shape.type === "integer" || shape.type === "number") return shape.minimum ?? 0;
  if (shape.type === "boolean") return false;
  if (shape.type === "array") return [];
  if (shape.type === "null" || (Array.isArray(shape.type) && shape.type.includes("null"))) return null;
  return "x";
}
