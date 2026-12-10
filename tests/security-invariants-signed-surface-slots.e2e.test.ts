import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { molisWorkHostProjectReference, pluginControlActions, pluginInstallActions } from "@molis-ai/molis-work-app-local-host";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginPackageDigest } from "@molis-ai/molis-work-plugin-runtime";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { person, ref } from "./fixtures/home-sandbox.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { projectInstallation } from "./fixtures/installed-package-host.js";
import { SLOT_ACTIONS, SLOT_ELEMENT, signedObjectSlot } from "./fixtures/signed-surface-slot.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { AttentionDispositions } from "@molis-ai/molis-work-module-attention-resumption";

test("IUI-07 IUI-08 IUI-13: an externally packed project stage mounts a stored Inbox reference in the trusted parent", { timeout: 150_000 }, async t => {
  // A project with the two plugins the slot's object comes from, as the person added them. With every shipped plugin, the page's first
  // slot read composed and read through some 990 actions while the rest of the page loaded; on a loaded CI runner that ran past the
  // read's own 3 s budget, the row came back unreadable and nothing read it again. The board is made without a Host of its own.
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["feed", "inbox"] });
  if (!b) return;
  const { projectId, localHost, store } = b;
  assert.ok(projectId && localHost);
  const prefix = "/projects/" + projectId, client = localHost.actionClient(molisWorkHostProjectReference({ projectId, databasePath: b.databasePath }));
  const caller = person(projectId);
  const feed = createLocalFeedApplication(store.db), sources = createLocalFeedSourceService(store.db, projectId);
  const source = sources.register({ kind: "research_library", repository: "molis-ai/research-library", research_source: "signed-mount" }).source;
  const request = (path: string, body?: unknown, page?: string, contextual = false) => fetch(b.origin + path, { method: body === undefined ? "GET" : "POST",
    headers: { origin: b.origin, "content-type": "application/json", "x-molis-work-control-token": b.controlToken, "x-molis-work-idempotency-key": randomUUID(),
      ...(page ? { [contextual ? "x-molis-context-page" : "x-molis-plugin-page"]: page } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  await b.setViewport(1440, 900);
  await b.command("Network.setCookie", { name: "molis_work_locale", value: "zh", url: b.origin }, b.sessionId);
  // A signed package is installed into a project: the Home runs no plugin of its own since batch 109-3 (#2371), so there is no Home stage.
  const id = "5f0c2b8e-6a43-4f61-9d2e-1b7a3c9e4d50", title = "Original Inbox item for the project slot";
  const { item } = feed.ingestItem({ source, externalId: "project", title, summary: "Original summary", occurredAt: new Date().toISOString(), attention: false });
  const { entry } = feed.ensureInboxEntryForFeedItem(projectId, item.item_id, "manual");
  const bundle = signedObjectSlot(id, "inbox_entry");
  // The page that reserves the slot is part of what the publisher signed: a changed page is not the signed package.
  const changed = structuredClone(bundle);
  changed.payload.files.find(file => file.path === PLUGIN_PACKAGE_FILES.client)!.content_base64 = Buffer.from("export default () => {};\n").toString("base64");
  assert.notEqual(pluginPackageDigest(changed.payload), pluginPackageDigest(bundle.payload), "the reviewed page bytes are part of the package digest");
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string; runtime_scope: string };
  assert.equal(preview.runtime_scope, "project");
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const framed = await request(prefix + "/plugins/" + id + "?frame=workbench"), html = await framed.text();
  assert.equal(framed.status, 200, html.slice(0, 200));
  const page = /"page_id":"([^"]+)"/u.exec(html)?.[1];
  assert.ok(page);
  const endpoint = prefix + "/api/contextual/surface-slot";
  const reserve = { intent: "reserve", mount_id: 1, slot_id: "references.originals", subjects: [{ kind: "inbox_entry", id: attentionEntryKey(entry) }] };
  assert.equal((await request(endpoint, reserve, page)).status, 403, "the ordinary child transport cannot call a trusted slot");
  const foreign = await request(endpoint, { ...reserve, slot_id: "inbox.origin" }, page, true);
  assert.equal(foreign.status, 403, "the actual signed stage cannot borrow another contribution's declaration");
  const originalSlot = await request(endpoint, { ...reserve, mount_id: 2 }, page, true);
  assert.equal(originalSlot.status, 200);
  const { slot } = await originalSlot.json() as { slot: string };
  assert.equal(await client.invoke({ ...caller, permissions: ["storage:private"] }, ref({ capability_id: SLOT_ACTIONS.save }), { id: attentionEntryKey(entry) }), true,
    "the original signed package stores the reference");
  // The workbench opens an installed package's stage under its plugin UUID.
  const surfaceId = id;

  const requests = new Map<string, { path: string; status: number; mode?: string }>();
  const documents: string[] = [];
  t.after(b.on("Network.requestWillBeSent", params => {
    const request = params.request as { url: string; postData?: string };
    const path = new URL(request.url).pathname;
    if (params.type === "Document" && new URL(request.url).origin === b.origin) documents.push(path);
    if (!/surface-slot|plugin-page-actions|workbench-plugin-frame/u.test(path)) return;
    const data = request.postData ? JSON.parse(request.postData) : undefined;
    requests.set(String(params.requestId), { path, status: 0, mode: data?.intent ?? data?.mode });
  }));
  t.after(b.on("Network.responseReceived", params => {
    const seen = requests.get(String(params.requestId));
    if (seen) seen.status = (params.response as { status: number }).status;
  }));
  await b.command("Network.enable", {}, b.sessionId);
  // The installed stage mounts the package's opaque frame itself; the slot's trusted area is drawn in the workbench document beside it.
  const stage = '[data-work-surface="' + surfaceId + '"][data-installed-plugin="' + id + '"]', frames = stage + " iframe[data-plugin-frame]";
  const child = await pluginFrameBrowser(t, b, surfaceId);
  let navigation: { loaderId?: string; errorText?: string } | undefined;
  try { await b.navigate(async () => { navigation = await b.command<typeof navigation>("Page.navigate", { url: b.origin + prefix + "/plugins/" + id }, b.sessionId); }); }
  catch (cause) { throw new Error(JSON.stringify({ navigation, documents: documents.slice(-15) }), { cause }); }
  const doc = "document.querySelector(" + JSON.stringify(stage) + ")";
  const area = '[data-framed-area] .surface-slot-body';
  const one = (selector: string) => doc + "?.querySelector(" + JSON.stringify(selector) + ")";
  const content = area + ' [data-home-subject-id="' + attentionEntryKey(entry) + '"]';
  try { await b.waitFor(`${one(content)}?.innerText.includes(${JSON.stringify(title)})`, 10_000); }
  catch (cause) {
    const state = await b.evaluate(`(() => {const holder = document.querySelector(${JSON.stringify(stage)});
      return {url: location.pathname + location.search, stage: holder?.dataset.workSurface, hidden: !!holder?.closest('[hidden]'), client: holder?.dataset.uiClientState,
        frames: [...document.querySelectorAll('[data-installed-plugin]')].map(section => ({id: section.dataset.installedPlugin, surface: section.dataset.workSurface})),
        opaque: holder?.querySelector('[data-plugin-frame]')?.dataset.pluginFrame, slot: holder?.querySelector('[data-framed-area]')?.innerText.slice(0, 300)};})()`);
    throw new Error(JSON.stringify({ state, requests: [...requests.values()] }), { cause });
  }
  assert.deepEqual(await b.evaluate(`[document.querySelectorAll(${JSON.stringify(stage)}).length, document.querySelectorAll(${JSON.stringify(frames)}).length]`), [1, 1],
    "the original signed stage is drawn only once");
  assert.equal(await b.evaluate(`location.pathname + location.search`), prefix + "/", "the direct address opens that workbench stage");
  assert.ok([...requests.values()].some(item => item.mode === "reserve" && item.status === 200)
    && [...requests.values()].some(item => item.mode === "read" && item.status === 200), "the browser reserved and read a trusted area");
  await child.waitFor(`document.querySelector(${JSON.stringify(SLOT_ELEMENT)})?.getBoundingClientRect().height > 0`);
  assert.deepEqual(await child.evaluate(`({ children: document.querySelector(${JSON.stringify(SLOT_ELEMENT)}).childElementCount,
    title: document.body.innerText.includes(${JSON.stringify(title)}), controls: !!document.querySelector('[data-presentation-action]') })`), { children: 0, title: false, controls: false });
  const pick = (label: string) => `[...(${doc}?.querySelectorAll(${JSON.stringify(area + ' [data-presentation-action]')}) ?? [])].find(button => button.textContent.trim() === ${JSON.stringify(label)})`;
  const press = async (expression: string) => {
    await b.waitFor(`!!(${expression})?.checkVisibility() && !(${expression}).hasAttribute('aria-disabled') && !(${expression}).closest('[data-unready]')`);
    const point = await b.evaluate<{ x: number; y: number }>(`(() => {
      const button = (${expression}); button.scrollIntoView({block:'nearest'}); const box = button.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await b.command("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point }, b.sessionId);
  };
  const choose = async (label: string) => {
    await b.waitFor(`!!(${pick(label)})`);
    if (!await b.evaluate(`!!(${pick(label)})?.checkVisibility()`)) await press(one(area + " .mw-presentation__more summary"));
    await press(pick(label));
  };
  const status = "done";
  // IUI-07: a pressed control stays busy until its answer, and pressing it again starts no second request. The answer is held
  // at the network until both presses are in, so the second one lands while the first is still waiting.
  await b.waitFor(`!!(${pick("更多操作")})`);
  if (!await b.evaluate(`!!(${pick("更多操作")})?.checkVisibility()`)) await press(one(area + " .mw-presentation__more summary"));
  const activations = () => [...requests.values()].filter(event => event.mode === "activate").length, sent = activations();
  await b.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/contextual/surface-slot", requestStage: "Request" }] }, b.sessionId);
  try {
    await press(pick("更多操作"));
    await b.waitFor(`(${pick("更多操作")})?.getAttribute('aria-busy') === 'true' && (${pick("更多操作")}).hasAttribute('data-loading')`);
    const point = await b.evaluate<{ x: number; y: number }>(`(() => { const box = (${pick("更多操作")}).getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await b.command("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point }, b.sessionId);
    assert.equal(activations(), sent + 1, "two presses while the first waits send one request");
    assert.equal(await b.evaluate(`(${pick("更多操作")})?.getAttribute('aria-busy')`), "true", "the control is still busy");
  } finally { await b.command("Fetch.disable", {}, b.sessionId); }
  await choose("做完了");
  assert.equal(feed.getInboxEntry(projectId, entry.entry_id).revision, entry.revision);
  await press(one(area + ' [data-framed-control="confirm"]'));
  try {
    // The file's slow-runner wait: on a loaded CI Mac the page had already shown 已完成 when a 5 s wait ran out.
    await b.waitFor(`${one(area)}?.textContent.includes('已完成') && !${one(content)} && !${one(area + ' [data-framed-control="confirm"]')}`, 15_000);
  } catch (cause) {
    const confirmation = [...requests].findLast(([, event]) => event.mode === "confirm");
    const answer = confirmation && await b.command<{ body: string }>("Network.getResponseBody", { requestId: confirmation[0] }, b.sessionId).catch(() => null);
    const state = await b.evaluate(`${one(area)}?.innerText.slice(-400)`);
    const { status: actual, revision } = feed.getInboxEntry(projectId, entry.entry_id);
    throw new Error(JSON.stringify({ state, actual, revision, answer: answer?.body?.slice(0, 250), requests: [...requests.values()] }), { cause });
  }
  // The person's handling is the platform's record, read through the platform's own reader; the owner's row is not written
  // (S-attention-handling: the handling lives only in attention_dispositions).
  const handling = () => { const record = new AttentionDispositions(store.db).get(projectId, entry.owner_plugin_uuid, entry.entry_id); return record && [record.status, record.seen_revision]; };
  const ownerRow = () => { const row = feed.getInboxEntry(projectId, entry.entry_id); return [row.status, row.revision]; };
  assert.deepEqual(ownerRow(), [entry.status, entry.revision], "the owner's row is as it was");
  assert.deepEqual(handling(), [status, entry.revision], "the platform records the person's handling of the revision they saw");

  const carrier = new URL(await b.evaluate<string>("document.querySelector(" + JSON.stringify(stage) + ").dataset.pluginPageSource"), b.origin);
  const originalInstallation = JSON.parse(carrier.searchParams.get("installation")!);
  carrier.searchParams.set("installation", JSON.stringify({ ...originalInstallation, scope: "home" }));
  assert.equal((await request(carrier.pathname + carrier.search)).status, 409, "the original carrier cannot change its scope");
  await client.invoke(caller, ref(pluginControlActions.disable), { plugin_id: id });
  const { plugins } = await client.invoke(caller, ref(pluginInstallActions.installed), {}) as { plugins: ProjectPluginInstalledView[] };
  const disabled = plugins.find(plugin => plugin.plugin_id === id);
  assert.equal(disabled?.state, "disabled");
  await client.invoke(caller, ref(pluginControlActions.enable), { plugin_id: id, expected_installation: projectInstallation(disabled!) });
  const retired = await request(endpoint, { intent: "read", slot }, page, true);
  assert.ok(retired.status === 403 || retired.status === 409, "an old page or activation cannot read after the original install restarts");
  assert.doesNotMatch(await retired.text(), new RegExp(title, "u"));
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + prefix + "/" }, b.sessionId));
  await b.click("[data-plugin-picker-toggle]");
  await b.click('[data-plugin-picker-popover] [data-work-surface-open="' + surfaceId + '"]');
  await b.waitFor(`${one(area)}?.textContent.includes('暂时读不到') && !${one(content)}`, 15_000);
  assert.deepEqual(await b.evaluate(`[document.querySelectorAll(${JSON.stringify(stage)}).length, document.querySelectorAll(${JSON.stringify(frames)}).length]`), [1, 1],
    "the switcher reopens the same single original stage");
  assert.deepEqual(ownerRow(), [entry.status, entry.revision], "the owner's row is still as it was");
  assert.deepEqual(handling(), [status, entry.revision], "the person's handling is still the platform's record");
  const inbox = await pluginFrameBrowser(t, b, "inbox");
  await b.click('[data-plugin-strip] [data-plugin-id="inbox"]');
  const inboxEntry = '[data-inbox-row][data-inbox-entry-key=\"' + attentionEntryKey(entry) + '\"]';
  await inbox.waitFor(`document.querySelector(${JSON.stringify(inboxEntry)})?.dataset.inboxStatus === ${JSON.stringify(status)}`);
  // Recording only, installed in the mounted page before the press (no served asset changes, so no timing changes): on CI since
  // 12-10 the pressed entry's detail was sometimes hidden again before Open could be pressed. This names what hid it.
  await inbox.evaluate(`(() => {
    const trace = window.molisInboxTrace = [], note = (what, extra) => trace.push({ what, at: Math.round(performance.now()), ...extra });
    const hidden = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "hidden");
    Object.defineProperty(HTMLElement.prototype, "hidden", { ...hidden, set(value) {
      if (value && !this.hidden && this.matches("[data-inbox-stage-workspace]")) note("workspace-hidden", { stack: String(new Error().stack).split("\\n").slice(2, 9).join(" | ") });
      hidden.set.call(this, value);
    } });
    document.addEventListener("molis-work:select-item", event => note("select-item", { detail: JSON.stringify(event.detail ?? null) }), true);
    document.addEventListener("pointerdown", event => { if (event.isTrusted) note("press", { row: event.target.closest?.("[data-inbox-entry-key]")?.dataset.inboxEntryKey ?? event.target.tagName }); }, true);
  })()`);
  await inbox.click(inboxEntry);
  try { await inbox.click('[data-inbox-detail="' + attentionEntryKey(entry) + '"] [data-inbox-action="open"]'); }
  catch (cause) {
    const page = await inbox.evaluate(`({ trace: window.molisInboxTrace ?? "a different document than the one pressed", expanded: document.querySelector("[data-inbox-stage-shell]")?.dataset.expanded,
      selected: [...document.querySelectorAll("[data-inbox-row].is-selected")].map(row => row.dataset.inboxEntryKey) })`).catch(error => String(error));
    const frames = await b.evaluate(`[...document.querySelectorAll('iframe[data-plugin-frame="inbox"]')].map(frame => ({ hidden: !!frame.closest("[hidden]"),
      expanded: frame.parentElement?.dataset.expanded, client: frame.parentElement?.dataset.uiClientState }))`);
    throw new Error(JSON.stringify({ page, frames }), { cause });
  }
  await inbox.waitFor(`document.querySelector(${JSON.stringify(inboxEntry)})?.dataset.inboxStatus === "open"`);
  assert.deepEqual(ownerRow(), [entry.status, entry.revision], "reopening from the Inbox does not write the owner's row either");
  assert.deepEqual(handling(), ["open", entry.revision], "the platform records the reopening");
  await b.reloadPage();
  await b.click("[data-plugin-picker-toggle]");
  await b.click('[data-plugin-picker-popover] [data-work-surface-open="' + surfaceId + '"]');
  await b.waitFor(`${one(content)}?.innerText.includes(${JSON.stringify(title)})`, 15_000);
});

test("IUI-02 IUI-13: an installed free reader displays its fallback only in the original trusted slot", { timeout: 90_000 }, async t => {
  // The signed package is the slot's only owner here: a project with no shipped plugin keeps its slot read to that package (see IUI-07).
  const b = await openGoalBrowser(t, "user", seedBoard, null);
  if (!b) return;
  const { projectId, localHost } = b;
  assert.ok(projectId && localHost);
  const prefix = "/projects/" + projectId, caller = person(projectId);
  const client = localHost.actionClient(molisWorkHostProjectReference({ projectId, databasePath: b.databasePath }));
  const id = "76b28ad8-1041-4042-ba58-6832700e540a", kind = "signed_fallback_object";
  const title = "Current signed object title", content = "Private signed context body", invalidOpenId = "no-valid-stage";
  const bundle = signedObjectSlot(id, kind, { title, content, invalidOpenId });
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const request = (path: string, body?: unknown, page?: string, contextual = false) => fetch(b.origin + path, {
    method: body === undefined ? "GET" : "POST", headers: { origin: b.origin, "content-type": "application/json",
      "x-molis-work-control-token": b.controlToken, "x-molis-work-idempotency-key": randomUUID(),
      ...(page ? { [contextual ? "x-molis-context-page" : "x-molis-plugin-page"]: page } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = async <T>(response: Response): Promise<T> => {
    const value = await response.json();
    assert.equal(response.status, 200, JSON.stringify(value));
    return value;
  };
  const framed = await request(prefix + "/plugins/" + id + "?frame=workbench"), html = await framed.text();
  assert.equal(framed.status, 200, html.slice(0, 200));
  const page = /"page_id":"([^"]+)"/u.exec(html)?.[1];
  assert.ok(page);
  const save = (subjectId: string) => client.invoke({ ...caller, permissions: ["storage:private"] }, ref({ capability_id: SLOT_ACTIONS.save }), { id: subjectId });
  const subject = { kind, id: "original-signed-object" };
  await save(subject.id);
  const endpoint = prefix + "/api/contextual/surface-slot";
  const reserve = (mount_id: number, subjectId: string) => ({ intent: "reserve", mount_id, slot_id: "references.originals", subjects: [{ kind, id: subjectId }] });
  const ask = (body: unknown) => request(endpoint, body, page, true);
  assert.equal((await request(endpoint, reserve(1, subject.id), page)).status, 403);
  const { slot } = await json<{ slot: string }>(await ask(reserve(2, subject.id)));

  const log = localHost.callLog!, record = log.record;
  let reads = 0;
  log.record = function (caller, action, result) {
    if (action.capability_id === SLOT_ACTIONS.context && result.ok) reads++;
    return record.call(this, caller, action, result);
  };
  try {
    type Rendered = { display: SurfaceHomeDisplay; render: string; controls: Array<{ key: string; kind: string }> };
    const read = await json<Rendered>(await ask({ intent: "read", slot }));
    assert.equal(reads, 1);
    const [row] = read.display.display.rows;
    assert.deepEqual([row?.owner, row?.subject, row?.fallback, row?.read], [id, subject, true, { revision: "1", state: "ok", values: { title } }]);
    assert.doesNotMatch(JSON.stringify(read), new RegExp(content, "u"));
    assert.deepEqual(read.controls.map(control => control.kind), ["open"]);
    const opened = await json<{ result: { kind: string; owner_plugin_id: string; item_id: string; frame_path: string } }>(await ask({
      intent: "activate", slot, render: read.render, control: read.controls[0]!.key,
    }));
    assert.equal(reads, 2, "the original retained control must read again on the new request");
    assert.deepEqual([opened.result.kind, opened.result.owner_plugin_id, opened.result.item_id], ["stage", id, subject.id]);
    const target = new URL(opened.result.frame_path, b.origin);
    assert.equal(target.pathname, prefix + "/plugins/" + id);
    assert.deepEqual(JSON.parse(target.searchParams.get("installation")!), row!.installation);

    await save(invalidOpenId);
    const unavailable = await ask({ intent: "activate", slot, render: read.render, control: read.controls[0]!.key });
    assert.equal(unavailable.status, 409);
    assert.doesNotMatch(await unavailable.text(), new RegExp(title + "|" + content + "|" + subject.id, "u"));
    const wrong = await json<{ slot: string }>(await ask(reserve(3, invalidOpenId)));
    const noOpening = await json<Rendered>(await ask({ intent: "read", slot: wrong.slot }));
    assert.deepEqual(noOpening.display.display.rows.map(row => row.read.state === "ok" && row.read.values?.title), [title]);
    assert.deepEqual(noOpening.controls, []);
    await save(subject.id);
  } finally { log.record = record; }

  b.setFrameInitScript(`
    window.slotMessages = [];
    const listen = MessagePort.prototype.addEventListener, observed = new WeakSet();
    MessagePort.prototype.addEventListener = function(type, callback, options) {
      if (type === "message" && !observed.has(this)) {
        observed.add(this);
        listen.call(this, type, event => {
          if (event.data?.type?.startsWith("surface-slot-")) window.slotMessages.push(event.data);
        });
      }
      return listen.call(this, type, callback, options);
    };
  `);
  await b.setViewport(1440, 900);
  const stage = '[data-work-surface="' + id + '"][data-installed-plugin="' + id + '"]';
  const child = await pluginFrameBrowser(t, b, id);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + prefix + "/plugins/" + id }, b.sessionId));
  const area = `document.querySelector(${JSON.stringify(stage)})?.querySelector('[data-framed-area] .surface-slot-body')`;
  await b.waitFor(`${area}?.innerText.includes(${JSON.stringify(title)})`, 15_000);
  assert.doesNotMatch(await b.evaluate<string>(`${area}.innerText`), new RegExp(content, "u"));
  await child.waitFor(`document.querySelector(${JSON.stringify(SLOT_ELEMENT)})?.getBoundingClientRect().height > 0 && window.slotMessages.length > 0`);
  assert.equal(await child.evaluate(`document.querySelector(${JSON.stringify(SLOT_ELEMENT)}).childElementCount`), 0);
  assert.doesNotMatch(await child.evaluate<string>("document.body.innerText"), new RegExp(title + "|" + content, "u"));
  const messages = await child.evaluate<Array<Record<string, unknown>>>("window.slotMessages");
  assert.ok(messages.some(message => message.type === "surface-slot-ready"));
  for (const message of messages) {
    assert.ok(message.type === "surface-slot-ready" || message.type === "surface-slot-size");
    assert.deepEqual(Object.keys(message).sort(), message.type === "surface-slot-ready" ? ["id", "type"] : ["height", "id", "type"]);
  }
});
