import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { AssistantService, AssistantStore, LocalHost, assistantRoundActions } from "@molis-ai/molis-work-app-local-host";
import { createTextReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pagePack } from "./fixtures/page-text.js";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

/** A stored outcome as the Chinese page reads it. */
const chinese = createTextReader({ locale: "zh", packs: [pagePack("workbench", "zh")] }).text;

const definition: ActionDefinition = { capability_id: "fixture.receipt.write", operation: "command", action: {
  title: "Save receipt", description: "Persist a receipt", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"],
  permissions: ["receipts:write"], subject_kinds: [], input_schema: { type: "object", properties: {} },
  output_schema: { type: "object", properties: { saved: { type: "boolean" } }, required: ["saved"] } } };

test("ASC-08 ASC-24: the Assistant preserves the original result link across a database restart without dispatching again", async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-card-result-")), file = join(directory, "assistant.sqlite");
  let db = new DatabaseSync(file);
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }), project = { project_id: "trusted-project", storage_key: "memory:card-result" };
  t.after(async () => { await local.close(); db.close(); await rm(directory, { recursive: true, force: true }); });
  let calls = 0;
  const resultDefinition: ActionDefinition = { ...definition, action: { ...definition.action,
    output_schema: { type: "object", properties: { saved: { type: "boolean" }, id: { type: "string" }, project_id: { type: "string" }, unselected: { type: "string" } }, required: ["saved", "id"] },
    result_view: { summary: "Request prepared", link: { label: "Open request", href_template: "/projects/{project_id}/requests/{/id}" } } } };
  local.actionRegistry(project).registerProvider({ provider: { provider_id: "7b43c1cd-f99d-497e-880a-2bf35f5f7895", kind: "plugin", title: "Receipts" }, definitions: [resultDefinition],
    handlers: [{ ...resultDefinition, async handle(context) { await context.beforeEffect(); calls++; return { saved: true, id: "request/1", project_id: "untrusted-project", unselected: "PRIVATE-FIXTURE" }; } }] });
  const service = () => new AssistantService(new AssistantStore(db), { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "Project" }, "web-user");
  let assistant = service();
  const placed = await assistant.offers.offerFromPage({ message_id: "result-page-0001", source: { surface: "fixture", title: "Receipts" },
    card: { title: "Prepare request", summary: "Prepare one request", reference: { capability_id: definition.capability_id, provider_id: "7b43c1cd-f99d-497e-880a-2bf35f5f7895" }, input: {} } }, { project_ref: project });
  const first = await assistant.offers.runCard(placed.work_id, placed.card.card_id, { revision: placed.card.revision });
  assert.equal(first.status, "done");
  assert.equal(first.presentation?.link?.href, "/projects/trusted-project/requests/request%2F1");
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE-FIXTURE|untrusted-project/);
  db.close(); db = new DatabaseSync(file); assistant = service();
  const second = await assistant.offers.runCard(placed.work_id, first.card_id, { revision: first.revision });
  assert.deepEqual(second, first);
  assert.equal(calls, 1);
  assert.match(assistant.offers.html(second, text => text), /href="\/projects\/trusted-project\/requests\/request%2F1"/);
});

for (const outcome of ["invalid-output", "unknown", "before-effect"] as const) {
  test(`W2-18-CARD-UNKNOWN-01 a real action ${outcome} is kept across restart with no duplicate effect`, async t => {
    const directory = await mkdtemp(join(tmpdir(), "molis-card-outcome-"));
    const file = join(directory, "assistant.sqlite");
    let db = new DatabaseSync(file);
    const receipts = new DatabaseSync(":memory:");
    receipts.exec("CREATE TABLE receipts (body TEXT NOT NULL)");
    const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
    t.after(async () => { await local.close(); db.close(); receipts.close(); await rm(directory, { recursive: true, force: true }); });
    const project = { project_id: "project", storage_key: "memory:card-project" };
    let calls = 0;
    local.actionRegistry(project).registerProvider({ provider: { provider_id: "7b43c1cd-f99d-497e-880a-2bf35f5f7895", kind: "plugin", title: "Receipts" },
      definitions: [definition], handlers: [{ ...definition, async handle(context) {
        calls++;
        if (outcome === "before-effect") throw new ActionError("actions.service_unavailable", "Not dispatched", { text_key: "" });
        await context.beforeEffect();
        receipts.prepare("INSERT INTO receipts VALUES (?)").run("committed");
        if (outcome === "unknown") throw new ActionError("actions.outcome_unknown", "The owner has no confirmed receipt", { text_key: "common.error.outcome-unknown" });
        // A return that does not fit the declared shape after the write is still the write's result (decision 70, D-34).
        return { saved: "invalid" };
      } }] });
    const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });
    const service = () => {
      const store = new AssistantStore(db);
      return new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
        authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "Project" }, "web-user");
    };
    let assistant = service();
    const placed = await assistant.offers.offerFromPage({ message_id: "receipt-page-0001", source: { surface: "fixture", title: "Receipts" },
      card: { title: "Save receipt", summary: "Save this receipt", reference: { capability_id: definition.capability_id, 
        provider_id: "7b43c1cd-f99d-497e-880a-2bf35f5f7895" }, input: {} } }, { project_ref: project });
    const first = await assistant.offers.runCard(placed.work_id, placed.card.card_id, { revision: placed.card.revision });
    const expected = { "invalid-output": "done", unknown: "unknown", "before-effect": "failed" }[outcome];
    assert.equal(first.status, expected);
    assert.equal(receipts.prepare("SELECT COUNT(*) AS count FROM receipts").get()!.count, outcome === "before-effect" ? 0 : 1);
    if (outcome === "unknown") assert.equal(chinese(first.outcome!), pagePack("workbench", "zh").messages["common.action-card.unknown"], "kept as the platform's own words for an unconfirmed result (a plugin cannot supply a platform-only sentence), read here in Chinese");
    db.close(); db = new DatabaseSync(file); assistant = service();
    const second = await assistant.offers.runCard(placed.work_id, placed.card.card_id, { revision: first.revision });
    assert.equal(second.status, first.status);
    assert.equal(calls, outcome === "before-effect" ? 2 : 1);
    assert.equal(receipts.prepare("SELECT COUNT(*) AS count FROM receipts").get()!.count, outcome === "before-effect" ? 0 : 1);
  });
}

// "invalid-output": the write's result does not fit its declared shape; it is still the write's result, kept like a success (decision 70, D-34).
for (const outcome of ["success", "invalid-output", "unknown"] as const) test(`ASC-08 ASC-24: a directly executed setup ${outcome} exposes only its confirmed entry and never runs again from the result card`, async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-direct-result-")), file = join(directory, "assistant.sqlite");
  let db = new DatabaseSync(file), store = new AssistantStore(db);
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } })), host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });
  const project = { project_id: "trusted-project", storage_key: "memory:direct-result" };
  let calls = 0;
  const action: ActionDefinition = { ...definition, action: { ...definition.action,
    output_schema: { type: "object", properties: { saved: { type: "boolean" }, id: { type: "string" }, unselected: { type: "string" } }, required: ["saved", "id"] },
    result_view: { summary: "Ready to connect", link: { label: "Continue setup", href_template: "/projects/{project_id}/requests/{/id}" } } } };
  local.actionRegistry(project).registerProvider({ provider: { provider_id: "7b43c1cd-f99d-497e-880a-2bf35f5f7895", kind: "plugin", title: "Receipts" }, definitions: [action],
    handlers: [{ ...action, async handle(context) {
      await context.beforeEffect(); calls++;
      if (outcome === "unknown") throw new ActionError("actions.outcome_unknown", "Outcome is not confirmed", { text_key: "common.error.outcome-unknown" });
      return { saved: outcome === "invalid-output" ? "invalid" : true, id: "request/1", unselected: "PRIVATE-RESULT-FIXTURE" };
    } }] });
  const make = (): AssistantService => new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async (work, origin) => assistantRoundActions(local, work, () => new Set(), undefined,
      (view, input, output) => assistant.outcomes.recordResult(work, view, input, output, origin?.source !== "card")) }, "web-user");
  let assistant = make();
  t.after(async () => { assistant.continuations.close(); await local.close(); db.close(); await rm(directory, { recursive: true, force: true }); });
  const work = store.create({ actor_id: "web-user", title: "Connect a service", scope: project.project_id, project_ref: project, origin: null });
  const authority = assistantRoundActions(local, work, () => new Set(), undefined, (view, input, output) => assistant.outcomes.recordResult(work, view, input, output));
  const client = await authority.actions!("prologue");
  const reference = { capability_id: action.capability_id, provider_id: "7b43c1cd-f99d-497e-880a-2bf35f5f7895" };
  if (outcome === "unknown") {
    await assert.rejects(client.invoke(reference, {}), { code: "actions.outcome_unknown" });
    assert.deepEqual(store.cards(work.work_id), [], "failed and unconfirmed calls have no successful entry");
    return;
  }
  await client.invoke(reference, {});
  const [card] = store.cards(work.work_id); assert.ok(card);
  assert.equal(card.presentation?.link?.href, "/projects/trusted-project/requests/request%2F1");
  assert.deepEqual(card.input, {}, "a completed result keeps no original input");
  assert.doesNotMatch(JSON.stringify(card), /PRIVATE-RESULT-FIXTURE/);
  assistant.continuations.close(); db.close(); db = new DatabaseSync(file); store = new AssistantStore(db); assistant = make();
  const reopened = await assistant.offers.runCard(work.work_id, card.card_id, { revision: card.revision });
  assert.equal(reopened.status, "done"); assert.equal(calls, 1);
  assert.match(assistant.offers.html(reopened, text => text), /href="\/projects\/trusted-project\/requests\/request%2F1"/);
  const offered = await assistant.offers.offerFromPage({ message_id: "second-card-0001", work_id: work.work_id, source: { surface: "fixture" },
    card: { title: "Prepare another", summary: "Prepare one request", reference, input: {} } }, { project_ref: project });
  await assistant.offers.runCard(work.work_id, offered.card.card_id, { revision: offered.card.revision });
  assert.equal(calls, 2); assert.equal(store.cards(work.work_id).length, 2, "a call made from a card updates that card and adds no duplicate");
});

test("F-host-subsystems-01 runCard enforces decision cancellation/signal on assistant cards and before claiming person cards", async t => {
  const db = new DatabaseSync(":memory:");
  const store = new AssistantStore(db);
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });
  const project = { project_id: "card-auth-project", storage_key: "memory:card-auth" };
  t.after(async () => { await local.close(); db.close(); });
  let calls = 0;
  let seenSignal: AbortSignal | undefined;
  const userAndAgent: ActionDefinition = {
    ...definition,
    action: { ...definition.action, audiences: ["user", "agent"] },
  };
  local.actionRegistry(project).registerProvider({
    provider: { provider_id: "7b43c1cd-f99d-497e-880a-2bf35f5f7895", kind: "plugin", title: "Receipts" },
    definitions: [userAndAgent],
    handlers: [{
      ...userAndAgent,
      async handle(context) {
        seenSignal = context.signal;
        await context.beforeEffect();
        calls += 1;
        return { saved: true };
      },
    }],
  });
  const assistant = new AssistantService(store, {
    personalSpace,
    pages: async () => ["home"],
    host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set()),
    scopeActions: async (_work, decision) => ({
      discover: async () => local.actionClient(project).discover({ actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["receipts:write"] }),
      invoke: async (action, input) => {
        await decision?.beforeEffect();
        decision?.assertCurrent();
        return local.actionClient(project).invoke({ actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["receipts:write"], signal: decision?.signal }, action, input);
      },
    }),
  }, "web-user");
  t.after(() => assistant.continuations.close());

  const placed = await assistant.offers.offerFromPage({
    message_id: "cancel-card-0001",
    source: { surface: "fixture", title: "Receipts" },
    card: { title: "Save receipt", summary: "Save one receipt", reference: { capability_id: userAndAgent.capability_id, provider_id: "7b43c1cd-f99d-497e-880a-2bf35f5f7895" }, input: {} },
  }, { project_ref: project });
  const revoked = new AbortController();
  const revokedError = new Error("session revoked mid-check");
  let checkCount = 0;
  await assert.rejects(
    assistant.offers.runCard(placed.work_id, placed.card.card_id, { revision: placed.card.revision }, {
      project_id: project.project_id,
      entry: undefined,
      signal: revoked.signal,
      beforeEffect: async () => {
        checkCount += 1;
        if (checkCount === 1) revoked.abort(revokedError);
        revoked.signal.throwIfAborted();
      },
      assertCurrent: () => revoked.signal.throwIfAborted(),
    }),
    error => error === revokedError,
  );
  assert.equal(calls, 0, "revoked card must not execute");
  assert.equal(store.card(placed.work_id, placed.card.card_id).status, "ready", "revoked card must not transition to running or failed");

  const live = new AbortController();
  const completed = await assistant.offers.runCard(placed.work_id, placed.card.card_id, { revision: placed.card.revision }, {
    project_id: project.project_id,
    entry: undefined,
    signal: live.signal,
    beforeEffect: async () => live.signal.throwIfAborted(),
    assertCurrent: () => live.signal.throwIfAborted(),
  });
  assert.equal(completed.status, "done");
  assert.equal(calls, 1);
  assert.equal(seenSignal, live.signal, "decision.signal must be forwarded to non-person card invoke");

  // Person card (`runs_as === "person"`): revoking before claim leaves card untouched.
  const personPlaced = await assistant.offers.placeForPerson({
    key: "person-card-test",
    work_title: "Person card",
    scope: project.project_id,
    source: { surface: "fixture", title: "Receipts" },
    card: { title: "Person receipt", summary: "Run as person", reference: { capability_id: userAndAgent.capability_id, provider_id: "7b43c1cd-f99d-497e-880a-2bf35f5f7895" }, input: {} },
  }, { project_ref: project });
  const personAbort = new AbortController();
  const personRevoked = new Error("person card revoked");
  await assert.rejects(
    assistant.offers.runCard(personPlaced.work_id, personPlaced.card.card_id, { revision: personPlaced.card.revision }, {
      project_id: project.project_id,
      entry: undefined,
      signal: personAbort.signal,
      beforeEffect: async () => {
        personAbort.abort(personRevoked);
        personAbort.signal.throwIfAborted();
      },
      assertCurrent: () => personAbort.signal.throwIfAborted(),
    }),
    error => error === personRevoked,
  );
  assert.equal(calls, 1, "revoked person card must not execute");
  assert.equal(store.card(personPlaced.work_id, personPlaced.card.card_id).status, "ready", "revoked person card must not transition to running or failed");
});
