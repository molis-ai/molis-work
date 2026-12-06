import { waitForHomeRow } from "./fixtures/home-rows.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import { definePlugin, defineSubjectOffersAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionDefinition, SubjectOffersInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { subjectOfferChoiceKey } from "@molis-ai/molis-work-kernel";
import { withFunctionsService } from "../apps/local-host/dist/judgment-rules-host.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { grantPartitionFixture } from "./fixtures/partition-plugin-fixture-b.js";
import { reviewEvidenceUrl } from "./fixtures/review-evidence.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { AttentionDispositions } from "@molis-ai/molis-work-module-attention-resumption";
const captures = reviewEvidenceUrl("home-offer-actions/");

test("RAC-214: Home renders and executes unknown plugin offers and Inbox status without restoring the retired Talk entry", { timeout: 120_000 }, async t => {
  // What the provider works on, filled in once the browser's project has its materials; the provider reads it only when it is called.
  let material!: { db: SqliteDatabase; projectId: string; itemId: string; entryId: string };
  const read = () => material.db.prepare("SELECT tag, revision FROM fixture_home_tags WHERE id = ?").get(material.itemId) as { tag: string; revision: number };
  const offers = defineSubjectOffersAction("unknown.browser.offers", 1, ["inbox_entry"], "材料标记", ["fixture:read"], [
    { offer_id: "unknown.mark-review", title: "标记待核查", action: { capability_id: "unknown.browser.tag", version: 1 } },
  ]);
  const write: ActionDefinition = { capability_id: "unknown.browser.tag", version: 1, operation: "command", action: {
    title: "标记材料", description: "更新本插件的实际标记", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: ["fixture:write"], subject_kinds: ["inbox_entry"],
    input_schema: { type: "object", properties: { id: { type: "string" }, revision: { type: "integer" }, tag: { type: "string" }, request_id: { type: "string" } }, required: ["id", "revision", "tag", "request_id"] },
    output_schema: { type: "object", properties: { tag: { type: "string" }, revision: { type: "integer" } }, required: ["tag", "revision"] } } };
  let writes = 0;
  let releaseOffers!: () => void;
  const offersReady = new Promise<void>(resolve => { releaseOffers = resolve; });
  const plugin = definePlugin({ manifest: { plugin_uuid: "8ef2c835-ff11-4f44-9482-93c3d9228dd2", version: "1.0.0", name: "材料标记",
    kind: "app", publisher: { publisher_id: "example", signature: "example-browser-offers" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: ["fixture:read", "fixture:write"].map(permission => ({ permission, reason: "处理自己的材料标记" })), capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [offers, write] },
    async start() { return { kind: "app", actions: [{ ...offers, handle: async (_caller, value) => {
      await offersReady;
      const input = value as SubjectOffersInput;
      if (input.subject.id !== material.entryId || read().tag) return { offers: [] };
      return { offers: [{ offer_id: "unknown.mark-review", title: "标记待核查", action: { capability_id: write.capability_id, version: 1 }, input: { id: material.itemId, revision: read().revision, tag: "needs-review", request_id: input.request_id } }] };
    } }, { ...write, handle: (caller, value) => {
      assert.equal(caller.actor_id, "web-user"); assert.equal(caller.project_id, material.projectId);
      const input = value as { id: string; revision: number; tag: string };
      const result = material.db.prepare("UPDATE fixture_home_tags SET tag = ?, revision = revision + 1 WHERE id = ? AND revision = ?").run(input.tag, input.id, input.revision);
      assert.equal(result.changes, 1); writes++; return read();
    } }] }; } });
  // The provider is a plugin of this Host, run in the project like any other (batch 109-3: a project library keeps no install table of its own).
  const browser = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, {}, { project: [plugin] }); if (!browser) return;
  const { localHost, store, projectId, command, sessionId, evaluate, waitFor, click, navigate, origin, reloadPage, web } = browser;
  assert.ok(localHost); assert.ok(projectId);
  const reference = molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId });
  const feed = createLocalFeedApplication(store.db);
  const source = createLocalFeedSourceService(store.db, projectId).register({ kind: "research_library", repository: "molis-ai/research-library", research_source: "offers-browser" }).source;
  const item = feed.ingestItem({ source, externalId: "unknown-offer", title: "新插件可以处理的材料", summary: "检查插件自己的真实结果", body: "未核查的原始材料", occurredAt: new Date().toISOString(), attention: false }).item;
  const taggedEntry = feed.ensureInboxEntryForFeedItem(projectId, item.item_id, "manual").entry;
  const inboxItem = feed.ingestItem({ source, externalId: "inbox-offer", title: "完成这条 Inbox 事项", summary: "更新原始 Inbox 状态", body: "Inbox 正文", occurredAt: new Date().toISOString(), attention: false }).item;
  const entry = feed.ensureInboxEntryForFeedItem(projectId, inboxItem.item_id, "manual").entry;
  // Home names an Inbox entry by its owner's key (the owner plugin's UUID and the entry's id).
  const taggedKey = attentionEntryKey(taggedEntry), entryKey = attentionEntryKey(entry);
  await feed.flushPendingJudgments();
  store.db.exec("CREATE TABLE fixture_home_tags (id TEXT PRIMARY KEY, tag TEXT NOT NULL, revision INTEGER NOT NULL)");
  store.db.prepare("INSERT INTO fixture_home_tags VALUES (?, '', 1)").run(item.item_id);
  material = { db: store.db, projectId, itemId: item.item_id, entryId: taggedKey };
  const { platform, install: installed } = await grantPartitionFixture(localHost, { project_id: projectId, reference }, plugin.manifest.plugin_uuid);
  // Withdrawn in this project the way switching it off does (revoked, then stopped), so no call starts it again until it is enabled.
  const withdraw = async () => { platform.supervisor.revoke(plugin.manifest.plugin_uuid); await platform.runtime.stop(installed.install_id); };
  const restore = async () => assert.equal((await platform.supervisor.enable(plugin.manifest.plugin_uuid)).status, "running");
  // The original Inbox offers and another provider's offer use the same Peek and the same execution gateway.
  const TAG = "[...document.querySelectorAll('[data-home-offer]')].find(button => button.textContent === '标记待核查')";
  const clickTag = async () => click(`[data-home-offer="${await evaluate<string>(`${TAG}.dataset.homeOffer`)}"]`);
  const capture = async (name: string) => { const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId); await writeFile(new URL(name + ".png", captures), Buffer.from(shot.data, "base64")); };
  try {
    await mkdir(captures, { recursive: true });
    await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
    const choiceKey = subjectOfferChoiceKey({ ...offers, provider_id: installed.plugin_id }, offers.action.subject_offer_choices![0]!);
    const draft = withFunctionsService(browser.homeDirectory, service => {
      const created = service.createChoice({ name: "材料核查规则", function_key: "browser_offer_rule" });
      return service.update(created.id, { instructions: "保留原条件", scene_id: "home.dock", subject_kinds: ["inbox_entry"],
        criteria: [{ key: "yes", description: "需要核查" }, { key: "no", description: "稍后核查" }], scene_map: { yes: choiceKey, no: choiceKey } });
    });
    await navigate(() => command("Page.navigate", { url: origin + "/settings/judgment-rules?project=" + projectId + "&rule=" + draft.id }, sessionId));
    await waitFor(`document.querySelector('[data-map-key="yes"]')?.value === '${choiceKey}'`);
    assert.ok(await evaluate(`Array.from(document.querySelector('[data-map-key="yes"]').options).some(option => option.value === '${choiceKey}' && option.textContent === '标记待核查')`));
    await click('[data-functions-step="fn"]');
    await capture("rules-declared-choice");
    await withdraw();
    await reloadPage();
    await waitFor(`document.querySelector('[data-map-key="yes"]')?.selectedOptions[0]?.textContent.includes('原动作不可用')`);
    assert.equal(await evaluate("document.querySelector('[data-map-key=\"yes\"]').value"), choiceKey);
    await click('[data-functions-step="fn"]');
    await capture("rules-missing-choice");
    await evaluate(`(() => { const input = document.querySelector('[data-functions-instructions]'); input.value = '保留原条件，补充一句'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await waitFor("document.querySelector('[data-functions-save-status]')?.textContent.includes('已保存')");
    const preserved = withFunctionsService(browser.homeDirectory, service => service.get(draft.id));
    assert.equal(preserved.instructions, "保留原条件，补充一句");
    assert.deepEqual(preserved.scene_map, draft.scene_map, "editing another field must not silently delete unavailable action references");
    await restore();
    await command("Page.addScriptToEvaluateOnNewDocument", { source: "window.__homeRequests=[]; const originalFetch=window.fetch; window.fetch=(url,options)=>{window.__homeRequests.push(String(url));return originalFetch(url,options)}" }, sessionId);
    await navigate(() => command("Page.navigate", { url: origin + "/projects/" + projectId + "/" }, sessionId));
    await waitForHomeRow(browser, `[data-home-subject-kind="inbox_entry"][data-home-subject-id="${taggedKey}"] .mw-presentation__row-title`, "41df8c2c-f1c7-4cd6-8f20-e59848760bc1");
    await click(`[data-home-subject-kind="inbox_entry"][data-home-subject-id="${taggedKey}"] .mw-presentation__row-title`);
    await waitFor("document.querySelector('[data-home-offers]')?.textContent.includes('正在查找')");
    assert.equal(await evaluate("!!document.querySelector('[data-home-open-talk]')"), false, "The retired Talk entry stays absent while offers load");
    releaseOffers();
    await waitFor(`!!${TAG} && !${TAG}.disabled`);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-home-offer]')].map(button => button.textContent)"), ["做完了", "忽略", "整理成文稿", "标记待核查"]);
    assert.equal(await evaluate("!!document.querySelector('[data-home-open-talk]')"), false, "Loaded offers must not restore the retired Talk entry");
    await capture("desktop-unknown-action");
    // 服务接入 §10.6 ASC-38/39: hold an actual refresh response while the real prepared offer is disabled.
    await evaluate(`(() => {
      const original=window.fetch;
      const held=new Promise(resolve=>{window.releaseOfferRefresh=resolve});
      window.offerExecutes=0;
      window.fetch=async (url, options)=>{
        if(String(url).endsWith('/api/home/actions/execute'))window.offerExecutes++;
        const response=await original(url, options);
        if(String(url).endsWith('/api/home/actions/prepare'))await held;
        return response;
      };
    })()`);
    const projectPath = "/projects/" + projectId;
    await web.post(projectPath + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals", { title: "Refresh Home while an offer is prepared", idempotency_key: "refresh-home-offer" });
    const { observed_event_cursor: cursor } = await web.get<{ observed_event_cursor: number }>(projectPath + "/api/board/cursor");
    await evaluate(`document.dispatchEvent(new CustomEvent("molis-work:attention", {detail:{board_cursor:${cursor}}}))`);
    try {
      await waitFor(`${TAG}?.disabled`);
      await assert.rejects(clickTag(), /Disabled click target/);
      assert.equal(await evaluate("offerExecutes"), 0);
      assert.equal(writes, 0);
    } finally { await evaluate("releaseOfferRefresh()"); }
    await waitFor(`${TAG} && !${TAG}.disabled`);
    await clickTag();
    try { await waitFor(`!!document.querySelector('.home-offers-result') && !${TAG}`); }
    catch { throw new Error(JSON.stringify({ writes, data: read(), ui: await evaluate("document.querySelector('[data-home-offers]')?.textContent"), requests: await evaluate("window.__homeRequests.filter(p=>p.includes('/api/home/actions/'))") })); }
    assert.equal(writes, 1); assert.deepEqual(read(), { tag: "needs-review", revision: 2 });
    await click('.home-offers-result summary'); await capture("desktop-real-result");
    await click('[data-home-close]');
    await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
    await command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 }, sessionId);
    await click(`[data-home-subject-kind="inbox_entry"][data-home-subject-id="${entryKey}"] .mw-presentation__row-title`);
    await waitFor("document.querySelectorAll('[data-home-offer]').length===3 && !document.querySelector('[data-home-offer]').disabled");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-home-offer]')].map(e=>e.textContent)"), ["做完了", "忽略", "整理成文稿"]);
    // Inbox's own drafting offer is listed with the real reason it cannot run here (this fixture has no text model). Pages asks the
    // Runtime's model service, whose reason is the Host's one wording (#598) with no purpose of its own; the offer's title says what it is for.
    assert.equal(await evaluate("document.querySelector('[data-home-offer=\"2\"]').disabled"), true);
    assert.ok((await evaluate<string[]>("[...document.querySelectorAll('[data-home-offers] .home-offers-note')].map(note => note.textContent)")).includes("整理成文稿：请先在「模型设置」里连接文字模型"));
    assert.equal(await evaluate("!!document.querySelector('[data-home-done], [data-home-dismiss]')"), false);
    assert.equal(await evaluate("[...document.querySelectorAll('[data-home-offer]')].every(button=>button.getBoundingClientRect().height>=44)"), true);
    await capture("mobile-inbox-actions");
    await click('[data-home-offer="0"]');
    await waitFor(`!document.querySelector('[data-home-subject-kind="inbox_entry"][data-home-subject-id="${entryKey}"]') && !document.querySelector('[data-home-peek]').open`);
    // The person's handling is the platform's record; the owner's row is not written (S-attention-handling).
    const ownerRow = feed.getInboxEntry(projectId, entry.entry_id), handled = new AttentionDispositions(store.db).get(projectId, entry.owner_plugin_uuid, entry.entry_id);
    assert.deepEqual([ownerRow.status, ownerRow.revision], [entry.status, entry.revision], "the owner's row is as it was");
    assert.deepEqual([handled?.status, handled?.seen_revision], ["done", entry.revision], "the platform records the person's handling of the revision they saw");
    const requests = await evaluate<string[]>("window.__homeRequests");
    assert.ok(requests.some(path => path.endsWith('/api/home/actions/execute')));
    assert.ok(!requests.some(path => path.includes('/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/') && path.endsWith('/status')));
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await capture("mobile-inbox-complete");
    // The owner makes this material actionable again. Lose the next response after the real write.
    store.db.prepare("UPDATE fixture_home_tags SET tag = '', revision = revision + 1 WHERE id = ?").run(item.item_id);
    await reloadPage();
    await waitForHomeRow(browser, `[data-home-subject-kind="inbox_entry"][data-home-subject-id="${taggedKey}"] .mw-presentation__row-title`, "41df8c2c-f1c7-4cd6-8f20-e59848760bc1");
    await click(`[data-home-subject-kind="inbox_entry"][data-home-subject-id="${taggedKey}"] .mw-presentation__row-title`);
    await waitFor(`!!${TAG} && !${TAG}.disabled`);
    // Hold the committed response until the owner is offline. An ordinary background refresh may
    // otherwise reconcile the write while the owner is still available, before the reload under test.
    await evaluate(`(() => {
      const previous = window.fetch;
      window.fetch = async (url, options) => {
        const response = await previous(url, options);
        if (String(url).endsWith('/api/home/actions/execute')) {
          await new Promise(resolve => { window.releaseLostOfferResponse = resolve; });
          throw new TypeError('fixture response lost');
        }
        return response;
      };
    })()`);
    await clickTag();
    await waitFor("typeof window.releaseLostOfferResponse === 'function'");
    assert.equal(writes, 2);
    await withdraw();
    await evaluate("window.releaseLostOfferResponse()");
    await waitFor("document.querySelector('[data-home-offers]')?.textContent.includes('执行结果还没确认')");
    assert.equal(writes, 2); assert.deepEqual(read(), { tag: "needs-review", revision: 4 });
    assert.equal(await evaluate("!!document.querySelector('[data-home-offer]:not(:disabled)')"), false);
    await capture("mobile-response-unknown");
    await reloadPage();
    await waitForHomeRow(browser, `[data-home-subject-kind="inbox_entry"][data-home-subject-id="${taggedKey}"] .mw-presentation__row-title`, "41df8c2c-f1c7-4cd6-8f20-e59848760bc1");
    await click(`[data-home-subject-kind="inbox_entry"][data-home-subject-id="${taggedKey}"] .mw-presentation__row-title`);
    await waitFor("document.querySelector('[data-home-offers]')?.textContent.includes('执行结果还没确认') && !document.querySelector('[data-home-offers]').textContent.includes('正在查找')");
    assert.equal(writes, 2, "stopping the provider never converts uncertainty into a retry");
    assert.equal(await evaluate("!!document.querySelector('[data-home-offers-reload]')"), true, "while the result is unconfirmed the Peek offers to read the item again");
    // Reading it again while the owner is still off asks the Host once more and keeps the uncertainty: nothing is resubmitted.
    const preparesBeforeReload = await evaluate<number>("window.__homeRequests.filter(p=>p.endsWith('/api/home/actions/prepare')).length");
    await click('[data-home-offers-reload]');
    await waitFor(`window.__homeRequests.filter(p=>p.endsWith('/api/home/actions/prepare')).length > ${preparesBeforeReload} && document.querySelector('[data-home-offers]')?.textContent.includes('执行结果还没确认') && !document.querySelector('[data-home-offers]').textContent.includes('正在查找') && !!document.querySelector('[data-home-offers-reload]')`);
    assert.equal(writes, 2, "reading the item again never resubmits the unconfirmed offer");
    // Enabling the owner again makes Home read itself again, and that read refreshes the open Peek's offers (project-home.ts), so the
    // pending result is settled without anyone pressing the button; a click raced that refresh and missed the button on slower runners.
    await restore();
    await waitFor(`!document.querySelector('[data-home-offers]').textContent.includes('执行结果还没确认') && !document.querySelector('[data-home-offers]').textContent.includes('正在查找') && !${TAG}`);
    assert.equal(writes, 2, "the owner confirms the old offer no longer applies without resubmitting it");
    assert.equal(await evaluate("Array.from({length:sessionStorage.length},(_,index)=>sessionStorage.key(index)).filter(key=>key!==null).some(key=>key.startsWith('molis.home-action:'))"), false);
  } finally { releaseOffers(); }
});
