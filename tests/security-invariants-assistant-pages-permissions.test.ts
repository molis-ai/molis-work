import { compactionAnswer } from "./fixtures/compaction.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { assistantBackgroundTasks, assistantServiceFor, ensureSystemAgentService, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { TODO_ACTION_PERMISSIONS, TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { asideReply } from "./fixtures/background-calls.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { serveTestHost } from "./fixtures/test-home.js";
import m_assistant_related_assert from "node:assert/strict";
import m_assistant_related_test from "node:test";
import { assistantRelatedAction, assistantRelatedRegistration, type RelatedWorksSource } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionCallContext as m_assistant_related_ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { cogniaManifest } from "@molis-ai/molis-work-plugin-cognia";
import { assistantLifetime } from "./fixtures/work-lifetimes.js";

installHostUiText();

const person = LOCAL_PERSON_ACTOR_ID;
const update = { capability_id: "pages.update", provider_id: PAGES_PLUGIN_ID };
const updateReply = (input: Record<string, unknown>) => () => reply({ name: "change-capability", input: { ...update, input } });
const body = (text: string) => ({ type: "doc", content: [{ type: "paragraph", attrs: { note: "" }, content: [{ type: "text", text }] }] });

async function until<T>(label: string, check: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 12_000;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw new Error("Timed out waiting for " + label);
    await delay(30);
  }
}

async function fixture(t: TestContext, plugins: readonly PluginDefinition[] = []) {
  const home = await mkdtemp(join(tmpdir(), "molis-pages-permission-"));
  // The scripted model is a provider on 127.0.0.1: the runtime sends model requests over its own socket, never through
  // `globalThis.fetch`. The Home's own background model work (a title, knowledge organization) is answered
  // without spending a scripted turn.
  const steps: Array<() => Response | Promise<Response>> = [];
  const model = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8");
    const aside = compactionAnswer(JSON.parse(raw)) ?? asideReply(raw);
    const answer = aside === undefined ? await (steps.shift()?.() ?? reply()) : reply(undefined, aside);
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    response.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  const { port } = model.address() as AddressInfo;
  // Both the real Memory policy and the plugin supervisor must see the same project's catalog record.
  await runWithMolisWorkHome(home, () => seedConfiguredModels(home, [{ provider_id: "fixture", model_id: "fixture" }], `http://127.0.0.1:${port}`));
  const project = await withMolisWorkProjectCatalog({ homeDirectory: home }, async catalog => {
    const created = await catalog.createProject({ display_name: "Permission project", actor_id: person });
    catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: person });
    catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: PAGES_PLUGIN_ID, actor_id: person });
    catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: TODO_PLUGIN_ID, actor_id: person });
    return created;
  });
  const projectId = project.project_id;
  const reference = molisWorkHostProjectReference({ projectId, databasePath: project.database_path });
  let policy: (caller: ActionCallContext, view: ActionView) => void | Promise<void> = () => {};
  let local: MolisWorkLocalHost | undefined;
  const open = async () => {
    local = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: plugins }, actionAvailability: async (caller, view) => {
      await policy(caller, view);
      return { available: true };
    } });
    const host = local, catalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
    const agents = ensureSystemAgentService(host, home, catalog);
    const { service, store } = assistantServiceFor({ localHost: host, homeDirectory: home, agentHost: agents.agentHost, agentReady: () => agents.ready,
      projectTitle: async () => "Permission project", projectReference: async () => reference });
    const caller: ActionCallContext = { actor_id: person, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" },
      user_action: { source: "web", conversation_ref: `web:${projectId}`, message_ref: "web:test:work-permission" }, permissions: [...PAGES_ACTION_PERMISSIONS, ...TODO_ACTION_PERMISSIONS] };
    const actions = host.actionClient(reference);
    return { host, agents, service, store, actions, caller, person: bindActionClient(actions, () => caller),
      reviews: () => agents.agentHost.reviews.list(projectId).map(row => agents.agentHost.reviews.receipt(row.review_id)!) };
  };
  t.after(async () => { try { await local?.close(); } finally { model.closeAllConnections(); await new Promise(resolve => model.close(resolve)); await rm(home, { recursive: true, force: true }); } });
  const first = await open();
  return { ...first, home, projectId, reference, steps, setPolicy: (next: typeof policy) => { policy = next; },
    reopen: async () => { await local?.close(); return open(); } };
}

function createWork(f: Awaited<ReturnType<typeof fixture>>, title: string) {
  return f.store.create({ actor_id: person, title, scope: f.projectId, origin: null, project_ref: f.reference });
}

test("APR-11: a late live answer cannot become input after the original work stops", { timeout: 90_000 }, async t => runWithLocale("en", async () => {
  const f = await fixture(t), work = createWork(f, "Waiting for a date");
  f.steps.push(() => reply({ name: "ask-user", input: { why: "Which date?", questions: [{ id: "date", type: "text", prompt: "Enter a date" }] } }));
  const sent = await f.service.send({ work_id: work.work_id, text: "Ask me which date", request_id: "permission-original-question" }, { project_ref: f.reference });
  const question = await until("question in original live run", async () => (await f.service.read(work.work_id)).rounds[0]?.awaiting_input[0]);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const answer = f.service.outcomes.answer(work.work_id, { run_id: sent.run_id!, pending_id: question.pending_id, pending_revision: question.pending_revision,
    answers: [{ question: 0, value: "14 November" }] }, { beforeStart: async () => { entered.resolve(); await release.promise; } })
    .then(value => ({ value }), (error: unknown) => ({ error }));
  try {
    await Promise.race([entered.promise, answer.then(outcome => { throw new Error("Answer never reached its authorization check: " + JSON.stringify(outcome)); })]);
    assert.equal((await f.service.control(work.work_id, { kind: "stop" })).work.state, "stopped");
  } finally { release.resolve(); }
  const outcome = await answer;
  assert.ok("error" in outcome);
  assert.deepEqual((outcome.error as { code?: string }).code, "assistant.state");
  const round = (await f.service.read(work.work_id)).rounds[0]!;
  assert.ok(round.turns.every(turn => !turn.text?.includes("14 November")));
}));

test("APR-11: a Send held in the Pages owner never arrives once its original work stopped", { timeout: 90_000 }, async t => runWithLocale("en", async () => {
  const f = await fixture(t);
  const { document } = await f.person.invoke(pagesActions.create, { title: "Read while sending", markdown: "The original page" });
  const work = createWork(f, "Wait for the original person");
  f.steps.push(() => reply({ name: "ask-user", input: { why: "Which date?", questions: [{ id: "date", type: "text", prompt: "Enter a date" }] } }));
  const first = await f.service.send({ work_id: work.work_id, text: "Ask me which date", request_id: "permission-send-original" }, { project_ref: f.reference });
  await until("original round awaits an answer", async () => (await f.service.read(work.work_id)).rounds[0]?.awaiting_input[0]);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  f.setPolicy(async (caller, view) => {
    if (caller.audience !== "user" || view.capability_id !== pagesActions.subject.capability_id || !caller.allowed_actions?.length) return;
    entered.resolve(); await release.promise;
  });
  const subject = { kind: "pages_document", id: document.id }, request = "permission-send-held";
  const sending = f.service.send({ work_id: work.work_id, request_id: request, text: "This input should never arrive",
    materials: [{ material_id: "original-page", kind: "object", title: document.title, explicit: true, object: subject,
      reference: { material: { subject, pin: { mode: "current", read_revision: String(document.version) } } } }] }, { project_ref: f.reference });
  const rejected = assert.rejects(sending, { code: "assistant.state" });
  let stopped;
  try {
    await Promise.race([entered.promise, sending.then(() => assert.fail("the original Send should remain held"), error => { throw error; })]);
    assert.equal((await f.service.control(work.work_id, { kind: "stop" })).work.state, "stopped");
    stopped = f.store.get(person, work.work_id);
  } finally { release.resolve(); }
  await rejected;
  assert.deepEqual(f.store.get(person, work.work_id), stopped, "a late input leaves no draft or work revision");
  const latest = await f.service.read(work.work_id);
  assert.deepEqual(latest.rounds.map(row => row.run_id), [first.run_id]);
  assert.ok(latest.rounds[0]!.turns.every(turn => !turn.text?.includes("This input should never arrive")));
  assert.ok(latest.objects.every(object => object.subject.id !== document.id), "a late input leaves no material link");
  assert.equal(f.store.requests.read(person, request).state, "not-sent");
}));

test("APR-07/08/11 ASC-51/52: Assistant reuses one real connector MCP tool across restart and refuses changed account, input and dispatch authority", { timeout: 90_000 }, async t => runWithLocale("en", async () => {
  const writes: Array<{ account: string; note: string }> = [];
  let pause: { entered: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } | undefined;
  let dropReceipt = false;
  const remote = createServer(async (request, response) => {
    try {
      if (request.headers.authorization !== "Bearer fixture-" + request.url?.slice(1) + "-account") { response.writeHead(401).end(); return; }
      if (request.method === "GET") { response.writeHead(405).end(); return; }
      if (request.method === "DELETE") { response.writeHead(204).end(); return; }
      let text = "";
      for await (const chunk of request.setEncoding("utf8")) text += chunk;
      const message = JSON.parse(text) as { method: string; id?: number; params: { protocolVersion: string; arguments: { note: string } } };
      if (message.id === undefined) { response.writeHead(202).end(); return; }
      let result: unknown;
      if (message.method === "initialize") result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "notes", version: "1" } };
      else if (message.method === "tools/list") {
        const gate = pause;
        if (gate) { pause = undefined; gate.entered.resolve(); await gate.release.promise; }
        result = { tools: [{ name: "record_note", inputSchema: { type: "object", properties: { note: { type: "string" } }, required: ["note"] } }] };
      } else if (message.method === "tools/call") {
        writes.push({ account: request.url!, note: message.params.arguments.note });
        if (dropReceipt) { response.destroy(); return; }
        result = { content: [{ type: "text", text: "Note recorded" }] };
      } else { response.writeHead(400).end(); return; }
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    } catch (error) { response.writeHead(500).end(String(error)); }
  });
  await new Promise<void>(resolve => remote.listen(0, "127.0.0.1", resolve));
  const address = remote.address(); assert.ok(address && typeof address === "object");
  t.after(async () => { remote.closeAllConnections(); await new Promise<void>(resolve => remote.close(() => resolve())); });
  const f = await fixture(t), web = await serveTestHost(null, { home: f.home, host: f.host });
  t.after(() => web.close());
  const connect = async (account: string) => {
    const { connection_id: id } = await web.web.post<{ connection_id: string }>("/api/settings/connectors/methods/mcp/start", {
      service_id: "mcp-bearer", display_name: account, authentication: "bearer", token: `fixture-${account}-account`,
      endpoint: `http://127.0.0.1:${address.port}/${account}`,
    });
    const view = (await f.host.actionClient(f.reference).discover({ ...f.caller, permissions: ["mcp:external", "connections:use"] }))
      .find(row => row.provider.provider_id === "system.connectors#mcp:" + id && row.action.title === "record_note");
    assert.ok(view?.availability.available);
    return { id, action: { capability_id: view.capability_id, provider_id: view.provider.provider_id } };
  };
  const first = await connect("personal"), other = await connect("team"), work = createWork(f, "Record notes in my service");
  const originalNote = "Exact content 世界\n".repeat(800) + "<final>";
  const send = async (current: Pick<typeof f, "service">, target = first.action, note = originalNote) => {
    f.steps.push(() => reply({ name: "change-capability", input: { ...target, input: { note } } }));
    await current.service.send({ work_id: work.work_id, request_id: crypto.randomUUID(), text: "Record the requested note" }, { project_ref: f.reference });
  };
  const pending = (current: Pick<typeof f, "service">) => until("real MCP review", async () => (await current.service.read(work.work_id)).reviews[0]);
  const complete = (current: Pick<typeof f, "service">) => until("round completed", async () =>
    (await current.service.read(work.work_id)).work.state === "completed" ? true : undefined);
  await send(f);
  const original = await pending(f);
  const path = `/projects/${f.projectId}/api/assistant/works/${work.work_id}/reviews/`;
  assert.deepEqual(original.decisions.keep, ["permanent"]);
  assert.equal(original.permission_available, undefined);
  assert.ok(original.fields.some(field => field.value === JSON.stringify({ note: originalNote }, null, 2)));
  assert.deepEqual(writes, [], "preview sends no business request");
  await web.web.post(path + original.review_id, { version: original.version, decision: "approve" });
  await complete(f);
  const allowed = [{ account: "/personal", note: originalNote }];
  assert.deepEqual(writes, allowed);
  await send(f, first.action, originalNote + "!");
  const changed = await pending(f);
  assert.ok(changed.fields.some(field => field.value === JSON.stringify({ note: originalNote + "!" }, null, 2)));
  await assert.rejects(web.web.post(path + original.review_id, { version: original.version, decision: "approve", remember: "permanent" }),
    { code: "agent.review_already_decided" });
  assert.deepEqual(writes, allowed, "a once-only decision cannot authorize a different final character");
  await f.service.outcomes.decide(work.work_id, { review_id: changed.review_id, version: changed.version, decision: "reject" });
  await complete(f);
  await send(f);
  const keep = await pending(f);
  await web.web.post(path + keep.review_id, { version: keep.version, decision: "approve", remember: "permanent" });
  await complete(f);
  allowed.push(allowed[0]!);
  assert.deepEqual(writes, allowed);
  const grants = await f.host.permissions!.service.listGrants(f.caller, { scopeKey: "home", subjectKey: "assistant", capabilityPrefix: `mcp-tool:${first.id}:` });
  assert.equal(grants.items.length, 1);
  const grant = grants.items[0]!;
  assert.equal(grant.source, "approval_card");
  assert.ok(grant.capability.startsWith(`mcp-tool:${first.id}:record_note#`));
  assert.ok(!JSON.stringify(grant).includes("<final>"));
  await web.close();
  const next = await f.reopen();
  await send(next); await complete(next);
  allowed.push(allowed[0]!);
  assert.deepEqual(writes, allowed);
  await until("original UPS grant answered after restart", async () => {
    await next.agents.agentHost.reviews.refresh(f.projectId);
    return next.reviews().find(row => row.source?.kind === "policy" && row.source.owner === "agent.mcp-tool" && row.source.id === grant.grantId && row.effect_settled);
  });
  await send(next, other.action);
  const otherAccount = await pending(next);
  assert.deepEqual(writes, allowed, "a different account still requires a decision");
  await next.service.outcomes.decide(work.work_id, { review_id: otherAccount.review_id, version: otherAccount.version, decision: "reject" });
  await complete(next);
  const gate = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
  pause = gate;
  try {
    await send(next);
    await until("remote tool discovery started", () => pause ? undefined : true);
    await gate.entered.promise;
    withConnectorConnections(f.home, store => { store.setEnabled(first.id, false); store.setEnabled(first.id, true); });
    gate.release.resolve();
    await complete(next);
    assert.deepEqual(writes, allowed, "changing the account generation during real tool discovery leaves no remote write");
  } finally { gate.release.resolve(); }
  await next.host.permissions!.service.revoke(next.caller, grant.grantId);
  await send(next);
  const expired = await pending(next);
  assert.deepEqual(writes, allowed, "even the identical note cannot use the withdrawn grant");
  await next.service.outcomes.decide(work.work_id, { review_id: expired.review_id, version: expired.version, decision: "reject" });
  await complete(next);
  // A real request that reached the server and lost its response settles on the original SDK effect as unknown.
  dropReceipt = true;
  await send(next);
  const accepted = await pending(next);
  await next.service.outcomes.decide(work.work_id, { review_id: accepted.review_id, version: accepted.version, decision: "approve" });
  await until("server recorded the original request", () => writes.length > allowed.length ? true : undefined);
  const unknown = await until("original MCP result awaiting reconciliation", async () => {
    await next.agents.agentHost.reviews.refresh(f.projectId);
    const receipt = next.agents.agentHost.reviews.receipt(accepted.review_id);
    return receipt?.effect_uncertain ? receipt : undefined;
  });
  assert.equal(unknown.source?.kind, "person");
  const unresolved = await until("original Assistant run requires reconciliation", async () => {
    const state = await next.service.read(work.work_id);
    return state.rounds.at(-1)?.phase === "reconcile-required" ? state : undefined;
  });
  assert.equal(unresolved.work.work_id, work.work_id);
  // That round is over, and the person's list of work still offers to stop the work.
  const stored = next.store.get(f.caller.actor_id, work.work_id), offers = (one: typeof stored) => assistantBackgroundTasks([{ work: one, state: unresolved.work.state }]).flatMap(row => row.commands.map(({ role }) => role));
  assert.deepEqual(offers(stored), ["stop"]);
  assert.deepEqual(offers({ ...stored, executor: { kind: "plugin", plugin_id: "coding", title: "Coding" } as typeof stored.executor }), [], "what a plugin did of it is over there: nothing to stop");
  // Ending the work must not close, repeat, or retarget the already dispatched remote effect.
  await next.service.control(work.work_id, { kind: "stop" });
  assert.equal((await assistantLifetime(next.agents.agentHost, next.store.get(f.caller.actor_id, work.work_id)))?.lifecycle, "ended");
  const restarted = await f.reopen();
  const afterRestart = await restarted.service.read(work.work_id);
  assert.equal(afterRestart.rounds.at(-1)?.phase, "reconcile-required");
  assert.equal(afterRestart.rounds.at(-1)?.run_id, unresolved.rounds.at(-1)?.run_id);
  await restarted.agents.agentHost.reviews.refresh(f.projectId);
  const recovered = restarted.agents.agentHost.reviews.receipt(accepted.review_id);
  assert.ok(recovered?.effect_uncertain);
  assert.deepEqual(recovered.source, unknown.source);
  await assert.rejects(restarted.service.send({ work_id: work.work_id, text: "Continue", request_id: "mcp-after-stop-01" }, { project_ref: f.reference }),
    { code: "agent.work_ended" });
  assert.deepEqual(writes, [...allowed, allowed[0]], "an uncertain tool request is not replayed");
}));


// --- Consolidated from tests/security-invariants-assistant-related.test.ts ---
{
// PG-057: an isolated page reads the Assistant works related to its object through the action gateway, never the Host's HTTP.

function harness(work: { title: string; unnamed?: true } = { title: "整理" }) {
  const asked: Array<{ project_id: string | null; kind: string; id: string }> = [], read: string[] = [];
  const object = (relation: "result" | "material", kind: string, id: string) => ({ relation, subject: { kind, id }, title: id, recorded_revision: null,
    current_revision: null, state: "current" as const, recorded_at: "2026-10-25T00:00:00.000Z" });
  const service: RelatedWorksSource = {
    related: async (projectId: string | null, object: { kind: string; id: string }) => {
      asked.push({ project_id: projectId, ...object });
      return [{ work_id: "w1", ...work, state: "idle" as const, relation: "origin" as const, recorded_revision: null, updated_at: "2026-10-25T00:00:00.000Z" }];
    },
    read: async id => (read.push(id), { objects: [object("result", "pages_document", "doc-1"), object("result", "todo_item", "t1"), object("material", "shelf_item", "s1")] }),
  };
  const handler = assistantRelatedRegistration(() => service).handlers[0]!;
  return { asked, read, invoke: async (caller: m_assistant_related_ActionCallContext, input: unknown) => handler.handle({ ...caller, beforeEffect: async () => {} }, input) };
}

const person: m_assistant_related_ActionCallContext = { actor_id: "local-person", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const plugin = (manifest: PluginManifest, permissions: readonly string[]): m_assistant_related_ActionCallContext => ({
  actor_id: "local-person", project_id: "p1", audience: "plugin", principal: { kind: "plugin", plugin_uuid: manifest.plugin_uuid }, permissions,
  host_plugin: { plugin_id: manifest.plugin_uuid, install_id: "install-1", actor_id: "local-person", project_id: "p1", declaration: { manifest }, assertActive: () => undefined } as HostPluginCaller,
});
const readerOf = (manifest: PluginManifest, kind: string) => manifest.actions!.find(definition => definition.action.input_type === "molis.subject-reference.v1"
  && definition.action.subject_kinds.includes(kind))!;

m_assistant_related_test("RAC-912: the action is open to the person and to plugin pages", () => {
  m_assistant_related_assert.equal(assistantRelatedAction.capability_id, "assistant.works.related");
  m_assistant_related_assert.deepEqual(assistantRelatedAction.action.audiences, ["user", "plugin"]);
  m_assistant_related_assert.ok(readerOf(todoManifest, "todo_item"), "Todo reads its own todo_item back");
});

m_assistant_related_test("RAC-912: a plugin page reads the works of its own object, with results other than the object itself", async () => {
  const { asked, read, invoke } = harness();
  const todo = plugin(todoManifest, readerOf(todoManifest, "todo_item").action.permissions);
  const result = await invoke(todo, { kind: "todo_item", id: "t1", results: true }) as { works: Array<{ work_id: string; results: Array<{ subject: { id: string } }> }> };
  m_assistant_related_assert.deepEqual(asked, [{ project_id: "p1", kind: "todo_item", id: "t1" }]);
  m_assistant_related_assert.deepEqual(result.works.map(work => [work.work_id, work.results.map(item => item.subject.id)]), [["w1", ["doc-1"]]]);
  const plain = await invoke(todo, { kind: "todo_item", id: "t1" }) as { works: Array<{ work_id: string; results?: unknown }> };
  m_assistant_related_assert.deepEqual([plain.works.map(work => [work.work_id, "results" in work]), read], [[["w1", false]], ["w1"]], "a page that does not ask for results has no conversation read for it");
});

m_assistant_related_test("RAC-912: a conversation still going by the person's first words is unnamed to a plugin; the person's own pages show them", async () => {
  const words = "把和供应商吵架的事也写进去", { invoke } = harness({ title: words, unnamed: true });
  const shown = async (caller: m_assistant_related_ActionCallContext) => (await invoke(caller, { kind: "todo_item", id: "t1" }) as { works: Array<{ title: string; unnamed?: true }> }).works[0]!;
  const told = await shown(plugin(todoManifest, readerOf(todoManifest, "todo_item").action.permissions));
  m_assistant_related_assert.deepEqual([told.title, told.unnamed], ["", true]);
  m_assistant_related_assert.equal(JSON.stringify(told).includes(words), false);
  m_assistant_related_assert.equal((await shown(person)).title, words);
});

m_assistant_related_test("RAC-913 S-47: a plugin page cannot read another owner's object, nor its own without the reader's grants", async () => {
  const { asked, invoke } = harness();
  const todo = plugin(todoManifest, readerOf(todoManifest, "todo_item").action.permissions);
  await m_assistant_related_assert.rejects(() => invoke(todo, { kind: "cognia_material", id: "m1" }), { code: "actions.forbidden" });
  await m_assistant_related_assert.rejects(() => invoke(plugin(todoManifest, []), { kind: "todo_item", id: "t1" }), { code: "actions.forbidden" });
  const unnamed: m_assistant_related_ActionCallContext = { ...todo, host_plugin: undefined };
  await m_assistant_related_assert.rejects(() => invoke(unnamed, { kind: "todo_item", id: "t1" }), { code: "actions.forbidden" });
  m_assistant_related_assert.deepEqual(asked, [], "a refused page reaches no Assistant record");
});

m_assistant_related_test("RAC-912: a page and the person both read in the call's project, as the page's HTTP read did", async () => {
  const { asked, invoke } = harness();
  const reader = readerOf(cogniaManifest, "cognia_material");
  await invoke(plugin(cogniaManifest, reader.action.permissions), { kind: "cognia_material", id: "m1" });
  await m_assistant_related_assert.rejects(() => invoke({ ...plugin(cogniaManifest, reader.action.permissions), project_id: null }, { kind: "cognia_material", id: "m2" }), { code: "actions.project_required" });
  await invoke(person, { kind: "cognia_material", id: "m3" });
  m_assistant_related_assert.deepEqual(asked.map(item => [item.id, item.project_id]), [["m1", "p1"], ["m3", "p1"]]);
});
}
