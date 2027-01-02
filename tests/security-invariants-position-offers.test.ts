import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join as joinPath } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { pageTextScript } from "./fixtures/page-text.js";
import { bindActionClient, defineSubjectContextAction, defineWorkflowContentActions, LOCAL_PERSON_ACTOR_ID, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { CONTEXT_RELATION_TYPES } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { placementActions, type PlacementConvertResponse } from "@molis-ai/molis-work-contracts/services/placement";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { surfaceCompositionActions } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import type { ImMessage, ImRoom } from "@molis-ai/molis-work-contracts/services/im";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { addProjectPlugin, LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { deferred, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { withoutUndo } from "./fixtures/without-undo.js";

type Runtime = Awaited<ReturnType<typeof serveHomeRuntime>>;
type Project = Awaited<ReturnType<Runtime["project"]>>;
type Prepared = { prepared: string; choices: { key: string; label: string; consequence: string[] }[] };
type View = { message_id: string; part: "message" | "quote" };

async function read<Result>(response: Response, status = 200): Promise<Result> {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
}
async function proof(f: Runtime, prefix: string) {
  const response = await f.request(prefix + "/", { authorized: false, headers: { connection: "close" } });
  assert.equal(response.status, 200);
  const cookie = response.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
  const token = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(await response.text())?.[1];
  assert.ok(cookie && token);
  return { cookie, "x-molis-work-page-session": token, connection: "close" };
}
async function imSession(f: Runtime, name: string) {
  const cookie = (await f.request("/im/api/session", { authorized: false })).headers.get("set-cookie")!.split(";")[0]!;
  const { member } = await read<{ member: { id: string } }>(await f.request("/im/api/session", { method: "POST", authorized: false, headers: { cookie },
    body: { client_id: randomUUID(), display_name: name } }));
  return { cookie, member: member.id };
}
async function feedItem(t: Parameters<typeof serveHomeRuntime>[0], f: Runtime, project: Project) {
  const web = new LocalHostHttpClient({ origin: f.origin, controlToken: f.token });
  for (const plugin of ["feed", "inbox"].map(builtinPluginUuid)) await addProjectPlugin(web, project.project_id, plugin);
  const store = new LocalProjectDatabase(project.database_path, { existingOnly: true });
  t.after(() => store.close());
  const feed = createLocalFeedApplication(store.db), sources = createLocalFeedSourceService(store.db, project.project_id);
  const source = (await sources.register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "position-offers" } })).source;
  const { item } = feed.ingestItem({ source, externalId: "offer", title: "Original object attached to a position", summary: "An owner value", occurredAt: new Date().toISOString(), attention: false });
  const { entry } = feed.ensureInboxEntryForFeedItem(project.project_id, item.item_id, "manual");
  return { item, entry, current: () => feed.getFeedItem(project.project_id, item.item_id), attention: () => feed.getInboxEntry(project.project_id, entry.entry_id) };
}
async function prepare(post: (body: unknown) => Promise<Response>, subjectId: string, request: Record<string, unknown> = {}) {
  const list = await read<SurfaceHomeDisplay>(await post(request)), row = list.display.rows.find(row => row.subject.id === subjectId);
  assert.ok(row && row.read.state === "ok", JSON.stringify(list.groups));
  const click = { owner_plugin_id: row.owner, target: { kind: "peek", subject: row.subject, installation: row.installation } };
  const peek = await read<{ kind: "peek"; offers: Prepared }>(await post({ ...request, click }));
  assert.equal(peek.kind, "peek");
  assert.deepEqual(Object.keys(peek.offers).sort(), ["choices", "prepared"]);
  assert.ok(peek.offers.choices.every(choice => Object.keys(choice).sort().join(",") === "consequence,key,label"));
  return peek.offers;
}
const confirm = (offer: Prepared, label: string) => {
  const selected = offer.choices.find(choice => choice.label === label);
  assert.ok(selected, JSON.stringify(offer.choices));
  return { intent: "confirm", prepared: offer.prepared, choice: selected.key };
};

test("IUI-07 IUI-08 IUI-10: Attention can remove its own source through the original offer and still return the real receipt", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Attention offer"), prefix = "/projects/" + project.project_id;
  const { item, entry, current, attention } = await feedItem(t, f, project), headers = await proof(f, prefix);
  const endpoint = prefix + "/api/host/surface-attention";
  const post = (body: unknown) => f.request(endpoint, { authorized: false, headers, method: "POST", body });
  const prepared = await prepare(post, item.item_id);
  assert.equal(current().revision, item.revision);
  const { title, result } = await read<{ title: string; result: { item: { item_id: string; disposition: string; revision: number } } }>(
    await post({ offer: confirm(prepared, "保存为资料") }));
  assert.equal(title, "保存为资料");
  assert.deepEqual([result.item.item_id, result.item.disposition, result.item.revision], [item.item_id, "saved", item.revision + 1]);
  assert.deepEqual([attention().status, attention().revision], ["done", entry.revision + 1]);
  const display = await read<SurfaceHomeDisplay>(await post({}));
  assert.equal(display.display.rows.some(row => row.subject.id === item.item_id), false);
  await read(await post({ offer: confirm(prepared, "保存为资料") }), 409);
  assert.equal(current().revision, item.revision + 1);
});

test("S-protected-position-commands IUI-07 IUI-10 IUI-13: discussion confirms once with the original web and IM identities, relationship and write guard", { timeout: 75_000 }, async t => {
  const replaceDisposition = watchReceiver(t, "feed.items.disposition");
  const f = await serveHomeRuntime(t), project = await f.project("Discussion offer"), prefix = "/projects/" + project.project_id;
  const { item, current } = await feedItem(t, f, project), first = await proof(f, prefix), other = await proof(f, prefix);
  const owner = await imSession(f, "Owner"), guest = await imSession(f, "Guest");
  const join = (web = first, im = owner) => ({ ...web, cookie: web.cookie + "; " + im.cookie });
  const call = (path: string, body: unknown, headers = join()) => f.request(path, { authorized: false, method: "POST", body, headers });
  await read(await call(prefix + "/api/im/connect", {}));
  const { room } = await read<{ room: ImRoom }>(await call("/im/api" + prefix + "/room", {}));
  const base = "/im/api/rooms/" + room.id, db = openTestSqlite(joinPath(f.home, "server", "server.sqlite"));
  t.after(() => db.close());
  db.prepare("INSERT INTO mw_access VALUES (?,?,'editor')").run(project.project_id, guest.member);
  const send = async (data: Record<string, unknown>) =>
    (await read<{ message: ImMessage }>(await call(base + "/messages", { client_id: randomUUID(), body: "", ...data }))).message;
  const message = await send({ subjects: [{ kind: "feed_item", id: item.item_id }] }), quote = await send({ body: "Original quote", quote_id: message.id });
  const replacement = await send({ body: "Unrelated message" });
  const setQuote = (id: string) => db.prepare("UPDATE im_messages SET quote_id=? WHERE id=?").run(id, quote.id);
  const view: View = { message_id: quote.id, part: "quote" }, request = { views: [view] };
  const post = (body: unknown, headers = join()) => call(base + "/surfaces", body, headers);
  const initial = await read<SurfaceHomeDisplay>(await post(request));
  assert.equal(initial.groups[0]?.items[0]?.form, "card");
  const actions = bindActionClient(f.host.actionClient(project.reference), () =>
    ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], project_id: project.project_id }));
  await actions.invoke(surfaceCompositionActions.correct, { slot: { kind: "discussion" }, correction: "form", form: "chip",
    subject: { kind: "feed_item", id: item.item_id }, expected_revision: initial.corrections_revision });
  const held = () => prepare(post, item.item_id, request);
  const firstOffer = await held(), action = confirm(firstOffer, "保存为资料");
  await read(await post({ ...request, offer: action }, join(other)), 409);
  await read(await post({ ...request, offer: action }, join(first, guest)), 403);
  await read(await post({ views: [{ message_id: message.id, part: "message" }], offer: action }), 409);
  await read(await post({ ...request, offer: { ...action, input: { expected_revision: 10 } } }), 400);
  await read(await post({ ...request, offer: { intent: "cancel", prepared: firstOffer.prepared } }));
  await read(await post({ ...request, offer: action }), 409);
  assert.equal(current().revision, item.revision, "wrong context, cancellation and stale confirmation did not write");

  const log = f.host.callLog!, originalLog = log.record;
  const at = (capability: string, change: () => void) => {
    let reached = false;
    log.record = function (caller, action, outcome) {
      if (!reached && action.capability_id === capability && outcome.ok) { reached = true; change(); }
      return originalLog.call(this, caller, action, outcome);
    };
    return () => { log.record = originalLog; assert.ok(reached, "the real owner action reached the controlled wait boundary"); };
  };
  const beforeChange = await held();
  const relationChanged = at("feed.items.offers", () => setQuote(replacement.id));
  try { await read(await post({ ...request, offer: confirm(beforeChange, "保存为资料") }), 404); }
  finally { relationChanged(); setQuote(message.id); }
  assert.equal(current().revision, item.revision);

  const beforeWrite = await held(), surface = f.host.surfaceOperation, arrived = deferred(), go = deferred();
  const pause: typeof surface = (reference, signal, current, use, slot) => surface(reference, signal, current, context => use({
    ...context, client: { ...context.client, invoke(caller, action, input) {
      if (action.capability_id !== "feed.items.disposition") return context.client.invoke(caller, action, input);
      let validations = 0;
      return context.client.invoke({ ...caller, async validate_authority(ref) {
        await caller.validate_authority?.(ref);
        if (++validations === 2) { arrived.resolve(); await go.promise; }
      } }, action, input);
    } },
  }), slot);
  Object.defineProperty(f.host, "surfaceOperation", { value: pause, configurable: true });
  const pending = post({ ...request, offer: confirm(beforeWrite, "保存为资料") });
  const writeRefused = pending.then(response => read(response, 403));
  try {
    await Promise.race([arrived.promise, writeRefused.then(() => { throw new Error("The action did not reach its own write check"); })]);
    db.prepare("DELETE FROM mw_access WHERE project_id=? AND member_id=?").run(project.project_id, owner.member);
  } finally { Object.defineProperty(f.host, "surfaceOperation", { value: surface }); go.resolve(); }
  await writeRefused;
  assert.equal(current().revision, item.revision, "a late loss of the IM authority before the actual owner transaction writes nothing");
  db.prepare("INSERT INTO mw_access VALUES (?,?,'owner')").run(project.project_id, owner.member);

  let pastCommit = false;
  replaceDisposition(() => {
    pastCommit = true;
    assert.deepEqual([current().revision, current().disposition], [item.revision + 1, "saved"]);
    setQuote(replacement.id);
  });
  const final = await held(), last = { ...request, offer: confirm(final, "保存为资料") };
  try {
    const outcomes = await Promise.all([post(last), post(last)]);
    assert.deepEqual(outcomes.map(response => response.status).sort(), [409, 500]);
    const errors = await Promise.all(outcomes.map(response => response.json()));
    assert.deepEqual(errors.map(error => error.code).sort(), ["actions.offer_changed", "actions.outcome_unknown"]);
  } finally { setQuote(message.id); }
  assert.equal(pastCommit, true, "the actual handler reached the tail check after the owner committed");
  assert.deepEqual([current().revision, current().disposition], [item.revision + 1, "saved"], "commit happened once even though delivery was refused");
  await read(await post(last), 409);
  assert.equal(current().revision, item.revision + 1);
});

function watchReceiver(t: Parameters<typeof serveHomeRuntime>[0], receive = "pages.content.receive") {
  const register = ActionService.prototype.registerProvider;
  let pages: { registry: ActionService; remove: () => void; original: ActionProviderRegistration } | undefined;
  t.mock.method(ActionService.prototype, "registerProvider", function (this: ActionService, registration: ActionProviderRegistration) {
    const remove = register.call(this, registration);
    if ((receive !== "pages.content.receive" || registration.provider.plugin_id === "94020ba8-1177-4976-a21a-f2ee58b702e2")
      && registration.definitions.some(action => action.capability_id === receive)) pages = { registry: this, remove, original: registration };
    return remove;
  });
  return (change: "same" | "consequence" | ((input: unknown) => void)) => {
    assert.ok(pages, "the original action is registered: " + receive);
    const { registry, remove, original } = pages;
    const late = typeof change === "function" ? change : undefined;
    remove();
    pages = { registry, original, remove: register.call(registry, { ...original,
      definitions: original.definitions.map(definition => change === "consequence" && definition.capability_id === receive
        ? { ...definition, action: { ...withoutUndo(definition).action, effect: "destructive" as const } } : definition),
      handlers: original.handlers.map(handler => !late || handler.capability_id !== receive ? handler : { ...handler, async handle(caller: Parameters<typeof handler.handle>[0], input: Parameters<typeof handler.handle>[1]) {
        const result = await handler.handle(caller, input);
        late(input);
        caller.assert_authority_current?.(); // The nested receive reports lost delivery after its real committed document.
        return result;
      } }),
    }) };
  };
}

test("ARCV-18 S-protected-position-commands IUI-07 IUI-08 IUI-10 IUI-13: a discussion card links and converts through the original Placement and receiver", { timeout: 90_000 }, async t => {
  const swap = watchReceiver(t);
  const f = await serveHomeRuntime(t), project = await f.project("Card source", ["goals", "pages", "lingguang", "dataset"].map(builtinPluginUuid)), target = await f.project("A real linked project");
  const prefix = "/projects/" + project.project_id;
  const web = new LocalHostHttpClient({ origin: f.origin, controlToken: f.token });
  await addProjectPlugin(web, project.project_id, builtinPluginUuid("pages"));
  const original = await read<{ goal: { goal_id: string } }>(await f.request(prefix + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals", {
    method: "POST", body: { title: "Original goal for the card", outcome: "A source document", idempotency_key: randomUUID() },
  }), 201);
  const subject = { kind: "goal", id: original.goal.goal_id }, workbench = await proof(f, prefix), owner = await imSession(f, "Card owner");
  const headers = { ...workbench, cookie: workbench.cookie + "; " + owner.cookie };
  const post = (path: string, body: unknown) => f.request(path, { authorized: false, headers, method: "POST", body });
  await read(await post(prefix + "/api/im/connect", {}));
  const { room } = await read<{ room: ImRoom }>(await post("/im/api" + prefix + "/room", {}));
  const base = "/im/api/rooms/" + room.id, surfaces = (body: unknown) => post(base + "/surfaces", body);
  const send = async (data: Record<string, unknown>) => (await read<{ message: ImMessage }>(await post(base + "/messages", { client_id: randomUUID(), body: "", ...data }))).message;
  const message = await send({ subjects: [subject] }), quote = await send({ body: "Card quote", quote_id: message.id });
  const unrelated = await send({ body: "Unrelated message" }), request = { views: [{ message_id: quote.id, part: "quote" }] };
  const list = await read<SurfaceHomeDisplay>(await surfaces(request)), item = list.groups[0]?.items.find(item => item.subject.id === subject.id);
  const row = list.display.rows.find(row => row.subject.id === subject.id);
  assert.equal(item?.form, "card");
  assert.ok(row && "revision" in row.read);
  const declared = f.host.inspectActionMetadata({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: [] }, project.reference)
    .filter(view => view.action.workflow_content?.role === "receive" || view.action.subject_kinds.includes("pages_document") && view.capability_id.includes("subject"))
    .map(view => ({ id: view.capability_id, provider: view.provider, scope: view.action.scope, kinds: view.action.subject_kinds, permissions: view.action.permissions }));
  assert.ok(item?.actions.some(action => action.ref === "place") && item.actions.some(action => action.ref === "hand_off"), JSON.stringify({ item, declared }));
  const click = (kind: string, revision = row.read.state === "unreadable" ? "" : row.read.revision) =>
    ({ ...request, click: { owner_plugin_id: row.owner, target: { kind, subject, installation: row.installation, revision } } });
  const prepare = async (kind: "place" | "hand_off") => {
    const result = await read<{ kind: string; offers: Prepared; title: string; description: string }>(await surfaces(click(kind)));
    assert.equal(result.kind, "placement");
    assert.ok(result.description && result.offers?.choices.length, JSON.stringify(result));
    return result.offers;
  };
  const issue = (offer: Prepared, label: string) => ({ ...request, offer: confirm(offer, label) });
  const db = new DatabaseSync(homeSqlitePath(f.home, "home"), { readOnly: true });
  const serverDb = openTestSqlite(joinPath(f.home, "server", "server.sqlite"));
  t.after(() => { db.close(); serverDb.close(); });
  const edits = () => ({ titles: db.prepare("SELECT kind,id,title,seen_at FROM placement_titles ORDER BY kind,id").all(),
    edges: db.prepare("SELECT edge_key AS key,relation_type AS type,revision FROM context_edges ORDER BY edge_key").all() });
  const originalPlacement = edits();
  await read(await surfaces(click("place", "older-value")), 409);
  const cancelled = await prepare("place");
  await read(await surfaces({ ...request, offer: { intent: "cancel", prepared: cancelled.prepared } }));
  await read(await surfaces(issue(cancelled, "A real linked project")), 409);
  assert.deepEqual(edits(), originalPlacement, "preparing and cancelling writes neither title nor relation rows");

  const added = await prepare("place");
  const competing = defineSubjectContextAction("fixture.competing.subject", "goal", "Competing reader", []);
  const stop = f.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: "system.competing-reader", title: "Competing reader", kind: "system" },
    definitions: [competing], handlers: [{ ...competing, handle() { assert.fail("the current operation must never select the added reader"); } }] });
  try { await read(await surfaces(issue(added, "A real linked project")), 409); }
  finally { stop(); }
  assert.deepEqual(edits(), originalPlacement);
  const linked = await read<{ result: { key: string }; title: string }>(await surfaces(issue(await prepare("place"), "A real linked project")));
  assert.match(linked.title, /A real linked project/u);
  assert.deepEqual(JSON.parse(linked.result.key), ["used_in", "goal", subject.id, target.project_id]);
  assert.ok(edits().edges.some(edge => edge.key === linked.result.key && edge.type === "placement.used_in"));
  const source = await f.host.actionClient(project.reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: ["placement:read"] },
    placementActions.locate, { object: { ...subject, project_id: project.project_id } });
  assert.deepEqual(source, { object: { ...subject, project_id: project.project_id }, moved: false });

  const all = await prepare("hand_off");
  assert.ok(all.choices.some(choice => choice.label === "文档") && all.choices.length > 1, "the default project keeps multiple real stations");
  assert.ok(!all.choices.some(choice => /数据表|Data table/u.test(choice.label)), "a card is not a table: " + all.choices.map(choice => choice.label).join());
  const dataset = f.host.inspectActionMetadata({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: [] }, project.reference)
    .find(view => view.capability_id === "dataset.content.receive");
  assert.ok(dataset);
  const extraStation = (id: string) => {
    const { receive: original } = defineWorkflowContentActions({ id: "dataset-probe-" + id, title: "Another station", icon: "database", subject_kind: "dataset",
      read_permissions: [...dataset.action.permissions], write_permissions: [...dataset.action.permissions] });
    const receive = { ...original, action: { ...original.action, workflow_content: { ...original.action.workflow_content!, id } } };
    return f.host.actionRegistry(project.reference).registerProvider({ provider: dataset.provider, definitions: [receive],
      handlers: [{ ...receive, handle() { assert.fail("an unselected receiver must not execute"); } }] });
  };
  const ambiguous = extraStation("pages");
  try {
    await read(await surfaces(issue(all, "文档")), 409);
    const eligible = await prepare("hand_off");
    assert.ok(eligible.choices.length > 0 && eligible.choices.every(choice => choice.label !== "文档"), "only the ambiguous station is withheld");
    await read(await surfaces({ ...request, offer: { intent: "cancel", prepared: eligible.prepared } }));
  } finally { ambiguous(); }
  for (const change of ["same", "consequence"] as const) {
    const held = await prepare("hand_off").catch(cause => { throw new Error(JSON.stringify(declared), { cause }); });
    swap(change);
    await read(await surfaces(issue(held, "文档")), 409);
  }
  swap("same");
  const pages = openPagesStore(f.home, project.project_id);
  t.after(() => pages.close());
  assert.deepEqual(pages.list(), [], "same-ref re-registration or changed consequences cannot create a document");
  const calls: { action: string; state: string }[] = [], log = f.host.callLog!, record = log.record;
  log.record = function (caller, action, outcome) {
    if (action.capability_id.startsWith("pages.") || action.capability_id.startsWith("placement.") || action.capability_id.includes("goal.subject"))
      calls.push({ action: action.capability_id, state: outcome.ok ? "ok" : outcome.code ?? outcome.message });
    return record.call(this, caller, action, outcome);
  };
  t.after(() => { log.record = record; });
  const selected = await prepare("hand_off"), unrelatedStation = extraStation("dataset-extra");
  const converted = await read<{ result: PlacementConvertResponse; title: string; request_id: string }>(await surfaces(issue(selected, "文档")))
    .catch(cause => { throw new Error(JSON.stringify({ calls, stored: pages.list().map(page => page.id) }), { cause }); })
    .finally(unrelatedStation);
  assert.equal(converted.result.location.project_id, project.project_id);
  assert.equal(converted.result.title, "Original goal for the card");
  assert.ok(converted.result.open && converted.request_id && pages.list().some(page => page.id === converted.result.object.id));
  assert.ok(edits().edges.some(edge => edge.type === CONTEXT_RELATION_TYPES.derived_from
    && edge.key === JSON.stringify(["derived_from", converted.result.object.kind, converted.result.object.id])));
  const unchanged = await read<SurfaceHomeDisplay>(await surfaces(request));
  assert.equal(unchanged.display.rows[0]?.subject.id, subject.id, "the actual discussion keeps the source reference after the placement");

  let receivedRequest = "";
  swap(input => {
    receivedRequest = (input as { request_id: string }).request_id;
    assert.equal(pages.list().length, 2, "the receiver has already written its second document");
    serverDb.prepare("UPDATE im_messages SET quote_id=? WHERE id=?").run(unrelated.id, quote.id);
  });
  const late = issue(await prepare("hand_off"), "文档");
  const refusal = await read<{ code: string }>(await surfaces(late), 500);
  assert.equal(refusal.code, "actions.outcome_unknown");
  assert.match(receivedRequest, /^placement:[a-f0-9-]{36}$/u);
  serverDb.prepare("UPDATE im_messages SET quote_id=? WHERE id=?").run(message.id, quote.id);
  await read(await surfaces(late), 409);
  assert.equal(pages.list().length, 2, "an already committed receive was not invoked again");
});

// S-protected-position-commands (folded from tests/surface-cross-positions.e2e.test.ts):
// Real shipped `molisWorkHomeView.createPositionViews` (`createPositionPeek`) wired to real `/api/host/surface-attention`:
// close and in-flight/empty refresh clear [data-position-peek] and [data-position-offers], and confirm hits only its own endpoint.
test("IUI-07 IUI-08 IUI-10: an Attention peek clears old content on close and a successful empty refresh, and confirms at its own endpoint", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Attention peek clear"), prefix = "/projects/" + project.project_id;
  const web = new LocalHostHttpClient({ origin: f.origin, controlToken: f.token });
  for (const plugin of ["feed", "inbox"].map(builtinPluginUuid)) await addProjectPlugin(web, project.project_id, plugin);
  const store = new LocalProjectDatabase(project.database_path, { existingOnly: true });
  t.after(() => store.close());
  const feed = createLocalFeedApplication(store.db), sources = createLocalFeedSourceService(store.db, project.project_id);
  const source = (await sources.register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "protected-peek" } })).source;
  const samples = ["Filter a live original after refresh", "Actually confirm an original offer"].map((title, index) => {
    const { item } = feed.ingestItem({ source, externalId: "peek-" + index, title, summary: "Only the current owner projection",
      occurredAt: new Date().toISOString(), attention: false });
    return { item, entry: feed.ensureInboxEntryForFeedItem(project.project_id, item.item_id, "manual").entry };
  });
  const headers = await proof(f, prefix);
  const endpoint = prefix + "/api/host/surface-attention";
  const requests: Array<{ endpoint: string; mode: string; status: number }> = [];
  const inFlight = new Set<Promise<unknown>>();
  let failPeek = true;
  const apiRead = <T>(body: Record<string, unknown>, _signal: AbortSignal): Promise<T> => {
    const offer = body.offer as { intent?: string } | undefined;
    const mode = offer?.intent ?? (body.click ? "peek" : "read");
    if (mode === "peek" && failPeek) {
      failPeek = false;
      return Promise.reject(new Error("Network unavailable"));
    }
    const task = (async () => {
      const response = await f.request(endpoint, { authorized: false, headers, method: "POST", body });
      requests.push({ endpoint, mode, status: response.status });
      const data = await response.json();
      if (!response.ok) throw Object.assign(new Error(data.error ?? "failed"), { code: data.code, status: response.status });
      return data as T;
    })();
    inFlight.add(task);
    void task.finally(() => { inFlight.delete(task); });
    return task;
  };

  // Load the real shipped molisWorkHomeView bundle served by the Host.
  const bundleResp = await f.request("/assets/molis-work-workbench.js");
  assert.equal(bundleResp.status, 200);
  const bundleText = await bundleResp.text();
  const homeStart = bundleText.indexOf('"use strict";var molisWorkHomeView=');
  assert.ok(homeStart >= 0, "workbench asset contains molisWorkHomeView");
  const homeEnd = bundleText.indexOf("})();", homeStart);
  assert.ok(homeEnd > homeStart, "molisWorkHomeView IIFE end located");
  const homeBundle = bundleText.slice(homeStart, homeEnd + 5);

  let lastGroupHtml = "";
  let dialogNode: MockNode | undefined;
  let peekContentNode: MockNode | undefined;
  let peekOffersNode: MockNode | undefined;
  let closeButtonNode: MockNode | undefined;
  type MockNode = {
    tagName: string; isConnected: boolean; hidden: boolean; open: boolean; className: string;
    dataset: Record<string, string>; attrs: Record<string, string>;
    listeners: Record<string, Array<(e: unknown) => void>>;
    childElementCount: number; children: MockNode[]; firstElementChild: MockNode | null; nextElementSibling: MockNode | null;
    parentElement: MockNode | null; ownerDocument: unknown;
    innerHTML: string; content?: { querySelectorAll(): MockNode[]; children: MockNode[] };
    addEventListener(type: string, fn: (e: unknown) => void): void;
    removeEventListener(type: string, fn: (e: unknown) => void): void;
    fire(type: string, event: unknown): void;
    showModal(): void; close(): void; focus(): void; remove(): void;
    append(...nodes: MockNode[]): void; replaceChildren(...nodes: MockNode[]): void; insertBefore(n: MockNode): MockNode;
    setAttribute(k: string, v: string): void; getAttribute(k: string): string | null; removeAttribute(k: string): void; hasAttribute(k: string): boolean;
    closest(sel: string): MockNode | null; matches(sel: string): boolean; contains(n: unknown): boolean;
    querySelector(sel: string): MockNode | null; querySelectorAll(sel: string): MockNode[];
    checkVisibility(): boolean;
  };
  const makeNode = (tagName = "div", docRef?: unknown): MockNode => {
    let html = "";
    const node: MockNode = Object.assign(new EventTarget(), {
      tagName: tagName.toUpperCase(), isConnected: true, hidden: false, open: false, className: "",
      dataset: {} as Record<string, string>, attrs: {} as Record<string, string>,
      listeners: {} as Record<string, Array<(e: unknown) => void>>,
      childElementCount: 0, children: [] as MockNode[], firstElementChild: null as MockNode | null, nextElementSibling: null as MockNode | null,
      parentElement: null as MockNode | null, ownerDocument: docRef,
      innerHTML: "",
      addEventListener(type: string, fn: (e: unknown) => void) { (node.listeners[type] ||= []).push(fn); },
      removeEventListener(type: string, fn: (e: unknown) => void) { node.listeners[type] = (node.listeners[type] || []).filter(x => x !== fn); },
      fire(type: string, event: unknown) { for (const fn of [...(node.listeners[type] ?? [])]) fn(event); },
      showModal() { node.open = true; },
      close() { node.open = false; },
      focus() {},
      remove() { node.isConnected = false; },
      append(...nodes: MockNode[]) { for (const child of nodes) { child.parentElement = node; node.children.push(child); } node.childElementCount = node.children.length; },
      replaceChildren(...nodes: MockNode[]) { html = ""; node.children = [...nodes]; node.childElementCount = nodes.length; },
      insertBefore(n: MockNode) { node.children.push(n); node.childElementCount = node.children.length; return n; },
      setAttribute(k: string, v: string) { node.attrs[k] = String(v); },
      getAttribute(k: string) { return Object.hasOwn(node.attrs, k) ? node.attrs[k]! : null; },
      removeAttribute(k: string) { delete node.attrs[k]; },
      hasAttribute(k: string) { return Object.hasOwn(node.attrs, k); },
      closest(sel: string) {
        if (sel === "button" && node.tagName === "BUTTON") return node;
        if (sel.includes("[data-home-row-peek]") && node.dataset.homeRowPeek) return node;
        if (sel.includes(".mw-presentation__row-title") && node.attrs.role === "button") return node;
        return null;
      },
      matches() { return false; },
      contains() { return true; },
      querySelector(sel: string): MockNode | null {
        if (sel === "[data-position-peek]") return peekContentNode ?? null;
        if (sel === "[data-position-offers]") return peekOffersNode ?? null;
        if (sel === '[data-home-control="close"]') return closeButtonNode ?? null;
        if (sel === "[data-position-error]" && html.includes("data-position-error")) {
          return {
            set textContent(next: string) { html += next; },
            get textContent() { return html; },
          } as unknown as MockNode;
        }
        return null;
      },
      querySelectorAll() { return []; },
      checkVisibility() { return node.isConnected && !node.hidden; },
    }) as unknown as MockNode;
    if (tagName === "template") node.content = { querySelectorAll: () => [], children: [] };
    if (tagName === "dialog") dialogNode = node;
    Object.defineProperty(node, "innerHTML", {
      enumerable: true, configurable: true,
      get() { return html; },
      set(next: string) {
        html = String(next);
        node.childElementCount = html.trim().length > 0 ? 1 : 0;
        if (tagName === "template") lastGroupHtml = html;
        if (tagName === "dialog" && html.includes("data-position-peek")) {
          peekContentNode = makeNode("div", docRef);
          peekOffersNode = makeNode("div", docRef);
          closeButtonNode = makeNode("button", docRef);
          closeButtonNode.dataset.homeControl = "close";
        }
      },
    });
    return node;
  };
  const win = Object.assign(new EventTarget(), { frameElement: null });
  const bodyNode = makeNode("body");
  const storage = new Map<string, string>();
  const doc = Object.assign(new EventTarget(), {
    body: bodyNode, documentElement: { lang: "zh" }, hidden: false, activeElement: bodyNode, defaultView: win,
    location: { pathname: prefix + "/", search: "" },
    createElement: (tag: string) => makeNode(tag, doc),
    querySelector: () => null,
  });
  bodyNode.ownerDocument = doc;
  const root = makeNode("div", doc);
  bodyNode.append(root);
  const receipts: string[] = [];
  let changedCalls = 0, readAgain: (() => void) | undefined;
  const ctxGlobals: Record<string, unknown> = {
    window: win, document: doc,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); }, removeItem: (k: string) => { storage.delete(k); } },
    Element: EventTarget, Event, CustomEvent, AbortController, DOMException, URL, CSS: { escape: (v: string) => v },
    molisWorkRequest: { show(el: { textContent: string }, _error: unknown, fallback?: string, steps?: { read_again?: () => void }) { el.textContent = fallback ?? ""; readAgain = steps?.read_again; } },
    setTimeout, clearTimeout, console,
  };
  const ctx = vm.createContext(ctxGlobals);
  vm.runInContext(pageTextScript("zh", "feed", "inbox"), ctx);
  vm.runInContext(homeBundle, ctx);
  const homeView = ctxGlobals.molisWorkHomeView as {
    createPositionViews(host: { shown(): boolean; navigationFrom(): () => boolean; changed(): void; receipt(msg: string): void; words(): Promise<void> }): {
      mount(root: unknown, read: typeof apiRead, options: { source(): Record<string, unknown> }): { update(): Promise<void>; destroy(): void };
    };
  };
  const views = homeView.createPositionViews({ shown: () => true, navigationFrom: () => () => false, changed: () => { changedCalls++; }, receipt: msg => { receipts.push(msg); }, words: async () => {} });
  const view = views.mount(root, apiRead, { source: () => ({}) });
  t.after(() => view.destroy());

  const settle = async () => {
    for (let round = 0; round < 10; round++) {
      if (inFlight.size) await Promise.allSettled([...inFlight]);
      await new Promise(resolve => setImmediate(resolve));
    }
  };
  const clickDialogButton = async (btn: MockNode) => {
    dialogNode!.fire("click", { isTrusted: true, target: btn, preventDefault() {} });
    await settle();
  };
  const unescapeAttr = (raw: string) => raw.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  const openPeekFor = async (itemId: string) => {
    const match = new RegExp(`data-home-subject-id="${itemId}"[^>]*data-home-row-peek="([^"]+)"|data-home-row-peek="([^"]+)"[^>]*data-home-subject-id="${itemId}"`, "u").exec(lastGroupHtml);
    const rawKey = match?.[1] ?? match?.[2];
    assert.ok(rawKey, `found peek key for ${itemId} in rendered group HTML (${lastGroupHtml.length} chars): ${lastGroupHtml.slice(0, 400)} | reqs=${JSON.stringify(requests)}`);
    const key = unescapeAttr(rawKey);
    const trigger = makeNode("button", doc);
    trigger.attrs.role = "button";
    trigger.dataset.homeRowPeek = key;
    root.fire("click", { isTrusted: true, target: trigger, preventDefault() {} });
    await settle();
  };

  // 1. Initial load & open peek for samples[0], then close: dialog closes and both containers clear to 0 children.
  await view.update();
  await openPeekFor(samples[0]!.item.item_id);
  assert.equal(dialogNode?.open, true, "a failed first read keeps the dialog open");
  assert.ok(peekContentNode?.innerHTML.includes("暂时无法读取这条内容"));
  assert.equal(peekOffersNode?.childElementCount, 0);
  // The retry is the shared failure view's own button, which runs the step it was given.
  assert.ok(readAgain, "the failed read can be tried again");
  readAgain();
  await settle();
  assert.equal(dialogNode?.open, true, `dialog opened; reqs=${JSON.stringify(requests)}`);
  assert.match(peekContentNode?.innerHTML ?? "", new RegExp(samples[0]!.item.title, "u"));
  assert.ok((peekOffersNode?.childElementCount ?? 0) > 0, "peek renders offer controls");
  await clickDialogButton(closeButtonNode!);
  assert.deepEqual([dialogNode?.open, peekContentNode?.childElementCount, peekOffersNode?.childElementCount], [false, 0, 0],
    "closing peek clears old content and offers");

  // 2. Re-open peek for samples[0], save externally, trigger refresh: in-flight scrub clears immediately, and empty refresh closes cleanly.
  await openPeekFor(samples[0]!.item.item_id);
  assert.equal(dialogNode?.open, true);
  const beforeRefresh = requests.length;
  feed.setDisposition(project.project_id, samples[0]!.item.item_id, "saved");
  const refreshing = view.update();
  assert.deepEqual([peekContentNode?.childElementCount, peekOffersNode?.childElementCount], [0, 0],
    "in-flight list refresh immediately scrubs old peek details and offers");
  await refreshing;
  await settle();
  assert.deepEqual([dialogNode?.open, peekContentNode?.childElementCount, peekOffersNode?.childElementCount], [false, 0, 0],
    "successful empty refresh keeps peek closed and cleared");
  assert.ok(requests.slice(beforeRefresh).some(r => r.endpoint === endpoint && r.mode === "read" && r.status === 200));
  assert.equal(lastGroupHtml.includes(samples[0]!.item.item_id), false, "former object filtered out after refresh");

  // 3. Open peek for samples[1], choose 保存为资料 (no write yet), then confirm at its own endpoint.
  await openPeekFor(samples[1]!.item.item_id);
  assert.equal(dialogNode?.open, true);
  const saveChoiceMatch = /data-position-offer="([^"]+)"[^>]*>[\s\S]*?保存为资料/u.exec(peekOffersNode?.innerHTML ?? "");
  assert.ok(saveChoiceMatch?.[1], `found 保存为资料 offer key in ${peekOffersNode?.innerHTML}`);
  const saveBtn = makeNode("button", doc);
  saveBtn.dataset.positionOffer = unescapeAttr(saveChoiceMatch[1]);
  await clickDialogButton(saveBtn);
  assert.equal(feed.getFeedItem(project.project_id, samples[1]!.item.item_id).revision, samples[1]!.item.revision, "choosing offer does not write before confirm");
  assert.match(peekOffersNode?.innerHTML ?? "", /data-position-offer="confirm"/u);
  const confirmBtn = makeNode("button", doc);
  confirmBtn.dataset.positionOffer = "confirm";
  await clickDialogButton(confirmBtn);
  assert.deepEqual([dialogNode?.open, peekContentNode?.childElementCount, peekOffersNode?.childElementCount], [false, 0, 0],
    "confirmed offer closes and clears peek");
  assert.equal(feed.getFeedItem(project.project_id, samples[1]!.item.item_id).revision, samples[1]!.item.revision + 1);
  assert.deepEqual([feed.getInboxEntry(project.project_id, samples[1]!.entry.entry_id).status, feed.getInboxEntry(project.project_id, samples[1]!.entry.entry_id).revision],
    ["done", samples[1]!.entry.revision + 1]);
  assert.ok(receipts.some(text => text.includes("保存为资料")));
  assert.equal(changedCalls, 1);
  assert.ok(requests.every(r => r.endpoint === endpoint), "every request stayed on /api/host/surface-attention");
  assert.equal(requests.filter(r => r.mode === "confirm" && r.status === 200).length, 1);
});

test("D8 position offers do not expire on a 5-minute wall clock, evict oldest idle offer FIFO, and still close on web session revoke", async t => {
  const { beginPositionOffer, takePositionOffer } = await import("../apps/local-host/dist/surface-position-offers.js");
  const { WebSessions, WEB_PAGE_SESSION_HEADER, revokeWebSession, withWebSessionRequest } = await import("@molis-ai/molis-work-host-base");
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const sessions = new WebSessions("d8-offer-home");
  const headers: Record<string, string | string[]> = {};
  const initReq = { method: "GET", url: "/", headers: { host: "127.0.0.1:4173", "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } } as never;
  const initRes = {
    getHeader: (k: string) => headers[k.toLowerCase()],
    setHeader: (k: string, v: string | string[]) => { headers[k.toLowerCase()] = v; },
    appendHeader: (k: string, v: string) => {
      const key = k.toLowerCase(), prev = headers[key];
      headers[key] = prev === undefined ? [v] : Array.isArray(prev) ? [...prev, v] : [prev, v];
    },
    once: () => {},
    destroy: () => {},
  } as never;
  sessions.bind(initReq, "control-token", initRes);
  const rawCookie = Array.isArray(headers["set-cookie"]) ? headers["set-cookie"][0]! : String(headers["set-cookie"] ?? "");
  const cookie = rawCookie.split(";")[0]!;
  const proofToken = sessions.pageToken(initReq);
  const apiReq = { method: "POST", url: "/api/host/surface-attention", headers: { host: "127.0.0.1:4173", cookie, [WEB_PAGE_SESSION_HEADER]: proofToken } } as never;
  sessions.bind(apiReq, "control-token");
  const makeOffer = (label: string) => ({
    choices: [{ key: randomUUID(), label, consequence: [], confirm: async () => ({ title: label, result: { ok: true } }) }],
    source: {}, original: () => {},
  });
  withWebSessionRequest(apiReq, () => {
    const first = beginPositionOffer("scope-a")!;
    assert.ok(first);
    const preparedFirst = first.prepare(makeOffer("first"))!;
    // Advance past the former 5-minute WINDOW_TTL (10 minutes) — offer stays valid.
    t.mock.timers.tick(10 * 60 * 1000);
    first.assertCurrent();
    // Opening 4 more offers evicts the oldest idle offer FIFO instead of rejecting new peeks forever.
    const preparedIds: string[] = [preparedFirst.prepared];
    for (let i = 0; i < 4; i++) {
      const next = beginPositionOffer("scope-a");
      assert.ok(next, `offer #${i + 2} is accepted via FIFO eviction`);
      preparedIds.push(next.prepare(makeOffer(`offer-${i}`))!.prepared);
    }
    assert.throws(() => takePositionOffer("scope-a", { intent: "cancel", prepared: preparedFirst.prepared }), { code: "actions.offer_changed" });
    // Revoking the web session immediately invalidates remaining offers.
    revokeWebSession(apiReq);
    assert.throws(() => takePositionOffer("scope-a", { intent: "cancel", prepared: preparedIds.at(-1)! }), { code: "actions.offer_changed" });
  });
});
