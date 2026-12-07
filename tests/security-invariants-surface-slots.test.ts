import assert from "node:assert/strict";
import test from "node:test";
import { LocalProjectDatabase, pluginPagesFor, rereadSurfaceFallback } from "@molis-ai/molis-work-app-local-host";
import { ActionError, defineSubjectContextAction, subjectContext, type ActionCallContext, type ActionClient, type ActionProviderRegistration, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { addProjectPlugin, LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

type Receipt = { slot: string; heights: { narrow: number; wide: number } };
type View = { render: string; display: SurfaceHomeDisplay; controls: { key: string; kind: string; label: string }[] };
async function read<T>(response: Response, status = 200): Promise<T> {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
}

test("IUI-07 IUI-08 IUI-10 IUI-13: Inbox's real mount has one current trusted render and confirms a Feed offer once", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Inbox presents the Feed origin"), other = await f.project("Other project");
  const web = new LocalHostHttpClient({ origin: f.origin, controlToken: f.token });
  for (const plugin of ["feed", "inbox"]) await addProjectPlugin(web, project.project_id, plugin);
  const prefix = "/projects/" + project.project_id, endpoint = prefix + "/api/contextual/surface-slot", pages = prefix + "/api/host/plugin-pages";
  const store = new LocalProjectDatabase(project.database_path, { existingOnly: true });
  t.after(() => store.close());
  const feed = createLocalFeedApplication(store.db), sources = createLocalFeedSourceService(store.db, project.project_id);
  const source = sources.register({ kind: "research_library", repository: "molis-ai/research-library", research_source: "inbox-origin-slot" }).source;
  const material = feed.ingestItem({ source, externalId: "inbox-origin-slot", title: "The original report", summary: "Source summary",
    occurredAt: new Date().toISOString(), attention: false }).item;
  feed.ensureInboxEntryForFeedItem(project.project_id, material.item_id, "manual");
  assert.equal((await f.request(prefix + "/")).status, 200);

  const mount = { contribution_id: "io.molis.work.native.inbox.ui.v1", surface: "workbench", target_slot_id: "workbench.main" };
  const issue = (selection?: typeof mount, producer?: string) => f.request(pages, { method: "POST",
    body: { plugin_id: "41df8c2c-f1c7-4cd6-8f20-e59848760bc1", ...(selection ? { mount: selection } : {}), ...(producer ? { producer } : {}) } });
  await read(await issue({ ...mount, contribution_id: "io.molis.work.native.feed.ui.v1" }), 403);
  await read(await issue(mount, "an-old-runtime"), 409);
  const unbound = await read<{ page_id: string }>(await issue());
  let page = await read<{ page_id: string }>(await issue(mount));
  const trusted = { "x-molis-context-page": page.page_id }, child = { "x-molis-plugin-page": page.page_id };
  const post = (body: unknown, headers: Record<string, string> = trusted, path = endpoint) => f.request(path, { method: "POST", headers: { ...headers, connection: "close" }, body });
  const reserve = { intent: "reserve", mount_id: 1, slot_id: "inbox.origin", subjects: [{ kind: "feed_item", id: material.item_id }] };
  for (const headers of [{}, child, { ...trusted, ...child }, { "x-molis-context-page": unbound.page_id }]) await read(await post(reserve, headers), 403);
  await read(await post(reserve, trusted, "/projects/" + other.project_id + "/api/contextual/surface-slot"), 403);
  await read(await post({ ...reserve, slot_id: "another-contribution.slot" }), 403);
  await read(await post({ ...reserve, actor: "fake" }), 400);
  await read(await post({ ...reserve, subjects: [{ ...reserve.subjects[0], label: "fake" }] }), 400);
  let slot = await read<Receipt>(await post(reserve));
  assert.deepEqual(Object.keys(slot).sort(), ["heights", "slot"]);
  await read(await post(reserve), 403);
  const empty = await read<Receipt>(await post({ ...reserve, mount_id: 2, subjects: [] }));
  const absent = await read<Receipt>(await post({ ...reserve, mount_id: 3, subjects: [{ kind: "feed_item", id: "not-in-this-project" }] }));
  // One page may keep twenty object cells, not four: the risk page can hold twenty links and already has three here.
  const many = [];
  for (let mountId = 4; mountId <= 8; mountId += 1) many.push(await read<Receipt>(await post({ ...reserve, mount_id: mountId })));
  for (const record of many) await read(await post({ intent: "close", slot: record.slot }));
  assert.deepEqual(empty.heights, slot.heights);
  assert.deepEqual(absent.heights, slot.heights);
  for (const record of [empty, absent]) {
    const value = await read<View>(await post({ intent: "read", slot: record.slot }));
    assert.equal(value.display.display.rows.some(row => row.read.state === "ok"), false);
    assert.deepEqual(value.controls, []);
    await read(await post({ intent: "close", slot: record.slot }));
  }

  const display = () => post({ intent: "read", slot: slot.slot }).then(response => read<View>(response));
  const activate = (view: View, label: string) => {
    const control = view.controls.find(control => control.label === label);
    assert.ok(control, JSON.stringify(view.controls));
    return post({ intent: "activate", slot: slot.slot, render: view.render, control: control.key });
  };
  const first = await display();
  assert.equal(first.display.groups[0]?.items[0]?.form, "card");
  assert.equal(first.display.display.rows[0]?.read.state === "ok" && first.display.display.rows[0].read.values?.title, material.title);
  const { result } = await read<{ result: { item_id: string } }>(await activate(first, "打开"));
  assert.equal(result.item_id, material.item_id, "the original read HTTP request has finished; its exact registration still resolves");
  const initialOffers = await read<{ choices: View["controls"] }>(await activate(first, "更多操作"));
  assert.ok(!initialOffers.choices.some(choice => choice.label === "加入 Inbox"), "an unavailable offer is not proposed for an item already in Inbox");
  const prepareOffer = async (view: View, label: string) => {
    const { choices } = await read<{ choices: View["controls"] }>(await activate(view, "更多操作"));
    return read<{ preparation: string }>(await activate({ ...view, controls: choices }, label));
  };
  const prep = await prepareOffer(first, "保存为资料");
  const confirm = (view: View, preparation: string) => post({ intent: "confirm", slot: slot.slot, render: view.render, preparation });
  const currentItem = () => feed.getFeedItem(project.project_id, material.item_id);
  await read(await post({ intent: "cancel", slot: slot.slot, preparation: prep.preparation }));
  await read(await confirm(first, prep.preparation), 409);
  assert.equal(currentItem().revision, material.revision);
  const old = await prepareOffer(first, "保存为资料");
  const fresh = await display();
  await read(await confirm(first, old.preparation), 409);
  assert.equal(currentItem().revision, material.revision);
  const prepared = await prepareOffer(fresh, "保存为资料");
  const concurrent = await Promise.all([confirm(fresh, prepared.preparation), confirm(fresh, prepared.preparation)]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409]);
  for (const response of concurrent) await response.arrayBuffer();
  assert.equal(currentItem().disposition, "saved");
  assert.equal(currentItem().revision, material.revision + 1);
  const home = await read<SurfaceHomeDisplay>(await f.request(prefix + "/api/host/surface-home", { method: "POST", body: {} }));
  assert.ok(home.display.rows.some(row => row.subject.id === material.item_id && "revision" in row.read && row.read.revision.startsWith(String(material.revision + 1))));

  const original = f.host.callLog!.record;
  async function closeAt(actionId: string, run: () => Promise<Response>) {
    let closed = false;
    f.host.callLog!.record = function (caller, action, outcome) {
      if (!closed && outcome.ok && action.capability_id === actionId) {
        closed = true; pluginPagesFor(f.home).close(page.page_id);
      }
      return original.call(this, caller, action, outcome);
    };
    try {
      const response = await run();
      assert.ok(closed, "the real owner finished the awaited operation");
      return response;
    } finally { f.host.callLog!.record = original; }
  }
  const beforeLoss = await display();
  const beforeArchive = await prepareOffer(beforeLoss, "忽略");
  const withdrawn = await closeAt("feed.items.offers", () => confirm(beforeLoss, beforeArchive.preparation));
  assert.ok(!withdrawn.ok, await withdrawn.text());
  assert.equal(currentItem().disposition, "saved");
  assert.equal(currentItem().revision, material.revision + 1, "an offer that loses its original page while checking cannot write");
  await read(await post({ intent: "read", slot: slot.slot }), 403);

  page = await read<{ page_id: string }>(await issue(mount));
  trusted["x-molis-context-page"] = page.page_id;
  slot = await read<Receipt>(await post(reserve));
  const newPage = await display(), afterArchive = await prepareOffer(newPage, "忽略");
  const unknown = await closeAt("feed.items.disposition", () => confirm(newPage, afterArchive.preparation));
  assert.ok(!unknown.ok, await unknown.text());
  assert.equal(currentItem().disposition, "archived");
  await read(await confirm(newPage, afterArchive.preparation), 403);
  assert.equal(currentItem().revision, material.revision + 2, "a late loss leaves the committed fact, and a retry does not write again");
});

test("IUI-07 IUI-13: a kept control's Open re-reads its one object with no page deadline; a timeout says so, and no proof never opens", async t => {
  const kind = "kept_object", subject = { kind, id: "kept-1" }, caller: ActionCallContext = { actor_id: "local-person", project_id: "project-a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  const definition = defineSubjectContextAction("kept.read", 1, kind, "Kept", []);
  const reader: ActionView = { ...definition, action: { ...definition.action, execution: { cost: "none" } }, availability: { available: true },
    provider: { provider_id: "kept-owner", plugin_install_id: "kept-owner", plugin_id: "kept-owner", title: "Kept", kind: "plugin", project_id: "project-a" } };
  // The owner answers when the test says so: each read waits on a promise the test settles.
  let owner = { answer: (_value: unknown) => {}, fail: (_error: unknown) => {} }, reads = 0;
  const client: ActionClient = { discover: () => [reader], discoverOne: () => reader,
    invoke: () => { reads++; return new Promise((answer, fail) => { owner = { answer, fail }; }); } };
  // The page's own check: a revoked call or expired page throws its own refusal, which the read reports as it is.
  let expired: Error | undefined;
  const current = () => { if (expired) throw expired; };
  const reread = (signal = new AbortController().signal) => rereadSurfaceFallback(reader, subject, client, caller, { signal, beforeEffect: async () => {} }, current);
  const proof = subjectContext({ subject, title: "Kept title", content: "", revision: "r1", open: { surface: "workbench", id: subject.id } });
  const started = async () => { for (let turn = 0; turn < 10; turn++) await Promise.resolve(); };

  // Any platform clock would fire when the timers pass the old page budget (3 s); the press still gets its one proof after.
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const late = reread();
  await started();
  t.mock.timers.tick(60_000);
  owner.answer(proof);
  assert.deepEqual(await late, { title: "Kept title", revision: "r1", open: { surface: "workbench", id: subject.id } });
  assert.equal(reads, 1, "one press, one read");
  t.mock.timers.reset();

  // A read that times out at the owner's own gateway is reported as that timeout, not as a changed home, in the platform's words:
  // the owner's message and details stay with the owner.
  const timedOut = reread();
  await started();
  owner.fail(new ActionError("actions.timeout", "owner words: /private/path", { details: { owner_detail: "secret" } }));
  await assert.rejects(timedOut, (error: unknown) => error instanceof ActionError && error.code === "actions.timeout"
    && !error.message.includes("owner words") && !JSON.stringify(error.details ?? {}).includes("secret"));

  // A call revoked, or a page gone stale, while the read runs is reported as that refusal, not as a changed home.
  const revoked = reread();
  await started();
  expired = new ActionError("actions.forbidden", "revoked while reading");
  owner.fail(new Error("the owner stopped too"));
  await assert.rejects(revoked, (error: unknown) => error === expired);
  await assert.rejects(reread(), (error: unknown) => error === expired, "a revoked call does not even read");
  assert.equal(reads, 3, "the revoked call sent no read");
  expired = undefined;

  // Any other refusal by the owner proves nothing, as before: the home changed, and its words do not reach the page.
  const refused = reread();
  await started();
  owner.fail(new Error("The owner no longer holds this object"));
  await assert.rejects(refused, (error: unknown) => error instanceof ActionError && error.code === "actions.provider_changed");

  // An answer that proves nothing (another object, or no revision) still means the home changed, and nothing opens.
  for (const wrong of [{ ...proof, subject: { kind, id: "someone-else" } }, { ...proof, revision: "" }]) {
    const pending = reread();
    await started();
    owner.answer(wrong);
    await assert.rejects(pending, (error: unknown) => error instanceof ActionError && error.code === "actions.provider_changed");
  }

  // Leaving the page or pressing again cancels the read through its own request, and a late answer opens nothing.
  const leave = new AbortController(), cancelled = reread(leave.signal);
  await started();
  leave.abort(new DOMException("Left", "AbortError"));
  owner.answer(proof);
  await assert.rejects(cancelled, (error: unknown) => error instanceof ActionError && error.code === "actions.cancelled");
});

// S-surface-slots IUI-10 (folded from tests/surface-cross-positions.e2e.test.ts):
// When a native Inbox offer commits and its reply is lost (`actions.outcome_unknown`), the committed write happens once,
// the preparation cannot be replayed, and reopening a fresh Inbox slot keeps the exact label-independent command identity.
test("S-surface-slots IUI-10: a native Inbox offer with a lost reply cannot execute again after reopening", { timeout: 60_000 }, async t => {
  let committed = 0;
  const register = ActionService.prototype.registerProvider;
  t.mock.method(ActionService.prototype, "registerProvider", function (this: ActionService, registration: ActionProviderRegistration) {
    return register.call(this, {
      ...registration,
      handlers: registration.handlers.map(handler => handler.capability_id !== "feed.items.disposition" ? handler : {
        ...handler,
        async handle(caller, input) {
          await handler.handle(caller, input);
          committed++;
          throw new ActionError("actions.forbidden", "The actual operation committed but its reply was denied");
        },
      }),
    });
  });

  const f = await serveHomeRuntime(t), project = await f.project("Inbox lost reply IUI-10");
  const web = new LocalHostHttpClient({ origin: f.origin, controlToken: f.token });
  for (const plugin of ["feed", "inbox"]) await addProjectPlugin(web, project.project_id, plugin);
  const prefix = "/projects/" + project.project_id, endpoint = prefix + "/api/contextual/surface-slot", pages = prefix + "/api/host/plugin-pages";
  const store = new LocalProjectDatabase(project.database_path, { existingOnly: true });
  t.after(() => store.close());
  const feed = createLocalFeedApplication(store.db), sources = createLocalFeedSourceService(store.db, project.project_id);
  const source = sources.register({ kind: "research_library", repository: "molis-ai/research-library", research_source: "iui-10-lost-reply" }).source;
  const material = feed.ingestItem({
    source, externalId: "iui-10-lost-reply", title: "Report for IUI-10 lost reply", summary: "The original report",
    occurredAt: new Date().toISOString(), attention: false,
  }).item;
  feed.ensureInboxEntryForFeedItem(project.project_id, material.item_id, "manual");
  assert.equal((await f.request(prefix + "/")).status, 200);

  const mount = { contribution_id: "io.molis.work.native.inbox.ui.v1", surface: "workbench", target_slot_id: "workbench.main" };
  const issuePage = () => f.request(pages, { method: "POST", body: { plugin_id: "41df8c2c-f1c7-4cd6-8f20-e59848760bc1", mount } })
    .then(r => read<{ page_id: string }>(r));
  const reserve = { intent: "reserve", mount_id: 1, slot_id: "inbox.origin", subjects: [{ kind: "feed_item", id: material.item_id }] };
  type RichControl = { key: string; kind: string; label: string; owner: string; subject: { kind: string; id: string }; command?: string };
  type RichView = { render: string; display: SurfaceHomeDisplay; controls: RichControl[] };

  const page1 = await issuePage();
  const post1 = (body: unknown) => f.request(endpoint, { method: "POST", headers: { "x-molis-context-page": page1.page_id, connection: "close" }, body });
  const slot1 = await read<Receipt>(await post1(reserve));
  const first = await read<RichView>(await post1({ intent: "read", slot: slot1.slot }));
  const moreControl1 = first.controls.find(c => c.kind === "offers");
  assert.ok(moreControl1?.command, `offers control exposes stable command identity: ${JSON.stringify(first.controls)}`);
  const { choices } = await read<{ choices: RichControl[] }>(await post1({ intent: "activate", slot: slot1.slot, render: first.render, control: moreControl1.key }));
  const saveChoice = choices.find(c => c.label === "保存为资料");
  assert.ok(saveChoice);
  const prep = await read<{ preparation: string }>(await post1({ intent: "activate", slot: slot1.slot, render: first.render, control: saveChoice.key }));

  // Confirm commits once then loses its reply (`actions.outcome_unknown` 500 or refusal); preparation is spent once.
  const confirmResp = await post1({ intent: "confirm", slot: slot1.slot, render: first.render, preparation: prep.preparation });
  assert.equal(confirmResp.ok, false, "post-commit lost reply does not return 200");
  const confirmErr = await confirmResp.json() as { code?: string };
  assert.ok(confirmErr.code === "actions.outcome_unknown" || confirmErr.code === "actions.forbidden", JSON.stringify(confirmErr));
  assert.deepEqual([feed.getFeedItem(project.project_id, material.item_id).disposition, feed.getFeedItem(project.project_id, material.item_id).revision],
    ["saved", material.revision + 1]);
  assert.equal(committed, 1);

  // Replaying the same preparation is refused with 409 and never invokes the owner again.
  await read(await post1({ intent: "confirm", slot: slot1.slot, render: first.render, preparation: prep.preparation }), 409);
  assert.equal(committed, 1);

  // Even after restoring the item and reopening on a brand-new page/slot in another language, the offers control keeps the
  // exact same [slot_id, owner, subject.kind, subject.id, command] identity used by `unsettledSurfaceActions` in surface-slot-parent.ts.
  const restored = feed.restoreToFeed(project.project_id, material.item_id);
  const page2 = await issuePage();
  const post2 = (body: unknown) => f.request(endpoint, { method: "POST", headers: { "x-molis-context-page": page2.page_id, connection: "close" }, body });
  const slot2 = await read<Receipt>(await post2(reserve));
  const reopened = await read<RichView>(await post2({ intent: "read", slot: slot2.slot }));
  const moreControl2 = reopened.controls.find(c => c.kind === "offers");
  assert.ok(moreControl2?.command);
  const identityOf = (c: RichControl) => JSON.stringify(["inbox.origin", c.owner, c.subject.kind, c.subject.id, c.command]);
  assert.equal(identityOf(moreControl2), identityOf(moreControl1),
    "changed wording/locale or reopening preserves the pending command identity so unsettledSurfaceActions suppresses replay");
  assert.equal(feed.getFeedItem(project.project_id, material.item_id).revision, restored.revision);
  assert.equal(committed, 1);
});
