import { publishingProject } from "./fixtures/published-object.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import assert from "node:assert/strict";
import { attentionEntryOfKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { railEntries } from "@molis-ai/molis-work-app-workbench";
import { inspectActionCrossReferences, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { PERSONAL_SPACE_PROJECT_ID, actionResultSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalProjectDatabase, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { openTestHome } from "./fixtures/test-home.js";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { organizedCard } from "./fixtures/knowledge-organize.js";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { installProducers } from "./fixtures/installed-producers.js";
import { LINGGUANG_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-plugin-lingguang";
import { openLingguangStore, openPagesStore, openWorkflowsStore } from "./fixtures/plugin-home-stores.js";
import { buildInboxUiEntries } from "@molis-ai/molis-work-plugin-inbox";
import { WORKFLOWS_CLIENT_FACTORY_SCRIPT, WORKFLOWS_PLUGIN_ID, WORKFLOWS_ACTIONS, applyFunctionRule, directHandoffLink, insertStation, linkReadiness, manualLink, moveStation, newStation, parseChain, removeStation, setLink, workflowsActions, workflowsManifest, type Workflow, type WorkflowChain, type WorkflowInstance, type WorkflowLink } from "@molis-ai/molis-work-plugin-workflows";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { assertPageWords, pageText, withPageText } from "./fixtures/page-text.js";
import { noWorkflowModel } from "./fixtures/workflows-actions.js";

const fn = (body: string, title = ""): WorkflowLink => ({ kind: "function", title_template: title, body_template: body, instructions: "" });
const ai = (instructions: string): WorkflowLink => ({ kind: "ai", title_template: "", body_template: "", instructions });
const plugins = (chain: WorkflowChain) => chain.stations.map((station) => station.plugin);
const kinds = (chain: WorkflowChain) => chain.links.map((link) => link.kind);

test("链的编辑：加站、拿掉、调顺序时，每段衔接跟着它连接的两站走", () => {
  let chain: WorkflowChain = { stations: [], links: [] };
  chain = insertStation(chain, 0, newStation("feed"));
  chain = insertStation(chain, 1, newStation("pages"));
  assert.deepEqual(plugins(chain), ["feed", "pages"]);
  chain = setLink(chain, 0, fn("{body}"));
  // Dropped between the two: the old handoff now reaches the new station, and the new station defaults to direct pass-through (PF-A13).
  chain = insertStation(chain, 1, newStation("inbox"));
  assert.deepEqual(plugins(chain), ["feed", "inbox", "pages"]);
  assert.deepEqual(kinds(chain), ["function", "function"]);
  assert.equal(chain.links[1]?.body_template, "{body}");
  chain = setLink(chain, 1, ai("整理成一页"));
  chain = insertStation(chain, 0, newStation("lingguang"));
  assert.deepEqual(kinds(chain), ["function", "function", "ai"]);
  assert.equal(chain.links[0]?.body_template, "{body}");
  // Removing the first station drops its outgoing handoff; removing a middle one keeps its incoming handoff.
  assert.deepEqual(kinds(removeStation(chain, 0)), ["function", "ai"]);
  assert.deepEqual(plugins(removeStation(chain, 2)), ["lingguang", "feed", "pages"]);
  assert.deepEqual(kinds(removeStation(chain, 2)), ["function", "function"]);
  assert.deepEqual(kinds(removeStation(chain, 3)), ["function", "function"]);
  const moved = moveStation(chain, 0, 4);
  assert.deepEqual(plugins(moved), ["feed", "inbox", "pages", "lingguang"]);
  assert.equal(moved.links.length, 3);
  assert.equal(moveStation(chain, 1, 1), chain);
  assert.equal(parseChain({ stations: Array.from({ length: 13 }, () => ({ plugin: "feed" })) }).stations.length, 13);
  const mapping = Object.fromEntries(Array.from({ length: 41 }, (_, i) => ["input_" + i, { value: "value_" + i }]));
  const action = { ref: { provider_id: "test-provider", capability_id: "example.save" }, mapping };
  const saved = parseChain({ stations: [{ plugin: "feed" }, { plugin: "action", action }] }).stations[1]!.action!;
  assert.deepEqual({ ...saved.mapping }, mapping);
  assert.throws(() => parseChain({ stations: [{ plugin: "action", action: { ...action, mapping: { ...mapping, last: { from: "unknown" } } } }] }),
    { code: "workflows.invalid", text_key: "workflows.error.field-source", text_args: { field: "last" } });
  assert.throws(() => parseChain({ stations: [{ plugin: "../feed" }] }), { code: "workflows.invalid", text_key: "common.error.invalid" });
  assert.deepEqual(kinds(parseChain({ stations: [{ plugin: "feed" }, { plugin: "inbox" }], links: [{ kind: "bogus" }] })), ["manual"]);
});

test("没配好的衔接不算接上：Function 要有规则，AI 要有要求且有模型", () => {
  // A preview shows the reason for this link, including a model service refusal (D4-c).
  const model = { available: true } as const;
  const none = noWorkflowModel;
  const unreadable = { available: false, code: "catalog.unknown_database", reason: "Cannot read settings", text_key: "common.error.unavailable" } as const;
  assert.deepEqual(linkReadiness(manualLink(), none), { ready: true, reason: "" });
  assert.deepEqual(linkReadiness(directHandoffLink(), none), { ready: true, reason: "" }, "PF-A13: direct pass-through handoff is immediately ready without model or judgment rule");
  assert.deepEqual(applyFunctionRule(directHandoffLink(), { title: "标题", body: "原文正文", url: null, source: null }), { title: "标题", body: "原文正文", url: null, source: null }, "PF-A13: direct pass-through keeps title and body unchanged");
  assert.equal(linkReadiness(fn(" "), model).ready, false);
  assert.equal(linkReadiness(fn("{body}"), none).ready, true);
  assert.equal(linkReadiness(ai("整理"), model).ready, true);
  const savedLink = (preset: string, instructions: string) => parseChain({
    stations: [{ plugin: "inbox" }, { plugin: "pages" }],
    links: [{ ...ai(instructions), preset }],
  }).links[0]!;
  const example = savedLink("one-page-brief", "");
  assert.equal(linkReadiness(example, model).ready, true);
  for (const locale of ["zh", "en", "ja"] as const) withPageText(locale, ["workflows"], () => {
    const words = pageText(locale, "workflows");
    assert.deepEqual(linkReadiness(ai(""), model), { ready: false, reason: words("workflows.ready.no-instructions") });
    assert.deepEqual(linkReadiness(ai("整理"), none), { ready: false, reason: words(none.text_key) });
    assert.deepEqual(linkReadiness(example, none), { ready: false, reason: words(none.text_key) });
    assert.deepEqual(linkReadiness(ai("整理"), unreadable), { ready: false, reason: words(unreadable.text_key) }, "unreadable settings are not called no model");
  });
  assert.equal(linkReadiness(savedLink("unknown", ""), model).ready, false);
  assert.deepEqual(savedLink("one-page-brief", "  合同原文  "), ai("  合同原文  "));
});

test("Function 按规则填占位", () => {
  const input = { title: "原标题", body: "正文内容", url: "https://example.com/a", source: "Gmail", source_ref: { kind: "feed_item", id: "item-1" } };
  const out = applyFunctionRule(fn("来源：{source}\n{body}\n{未知}", "{date} {title}"), input, new Date("2026-09-24T08:00:00"));
  assert.equal(out.title, "2026-09-24 原标题");
  assert.equal(out.body, "来源：Gmail\n正文内容\n{未知}");
  assert.equal(out.source_ref, undefined, "transformed content is new content, not the original Feed item");
  assert.equal(applyFunctionRule(fn("{body}"), input).title, "原标题");
  const typed = { title: "标题：確認", body: "一段目\n\n\n二段目 {title}" };
  const copied = applyFunctionRule(fn("{body}", "{title}"), typed);
  assert.equal(copied.title, typed.title);
  assert.equal(copied.body, typed.body);
  const bare = applyFunctionRule(fn("来源：{source}\n链接：{url}\n\n{body}"), { ...input, url: null });
  assert.equal(bare.body, "来源：Gmail\n\n正文内容", "a line whose placeholders are all empty is left out");
  const body = "原文第一行\n\n\n  第二行\r\n  尾行 🟢";
  const filled = applyFunctionRule(fn("前言\n\n\n{body}\n\n\n后记"), { ...input, body });
  assert.equal(filled.body, `前言\n\n${body}\n\n后记`);
});

test("工作流程是分区插件（第 107 批起），排在左边栏，客户端脚本能解析，英文词条齐", () => {
  parsePluginManifest(workflowsManifest);
  assert.deepEqual(inspectActionCrossReferences(WORKFLOWS_ACTIONS), [], "every declared result object is in the output");
  // A write to a run names the run's workflow, the one kind of object Workflows' pages and search know, so pages can skip what did not change.
  const action = (id: string) => WORKFLOWS_ACTIONS.find(definition => definition.capability_id === id)!.action;
  const run = { instance: { instance_id: "run-1", workflow_id: "flow-1" } };
  for (const id of ["workflows.instances.start", "workflows.instances.continue", "workflows.instances.stop", "workflows.runs.undo-step"]) {
    assert.deepEqual(actionResultSubject(action(id), { id: "run-1" }, run)?.subject, { kind: "workflow", id: "flow-1" }, id);
  }
  // Edits to a workflow also change what search indexes for it.
  for (const id of ["workflows.create", "workflows.update", "workflows.delete"]) assert.ok(action(id).invalidates?.includes("search"), id);
  const entry = withPageText("zh", ["workflows"], () => railEntries([builtinPluginUuid("workflows")]).find((item) => item.surface === WORKFLOWS_PLUGIN_ID));
  assert.equal(entry?.label, "工作流程");
  assert.equal(entry?.glyph, "workflow");
  assert.doesNotThrow(() => new Function("return " + WORKFLOWS_CLIENT_FACTORY_SCRIPT));
  assert.doesNotMatch(WORKFLOWS_CLIENT_FACTORY_SCRIPT, /window\.confirm/);
  const used = new Set<string>();
  // The bundle carries its copy as double-quoted stable keys, and every one of them is defined.
  for (const match of WORKFLOWS_CLIENT_FACTORY_SCRIPT.matchAll(/"(workflows\.[a-z.-]+)"/g)) used.add(match[1]!);
  assert.ok(used.size > 80, `found only ${used.size} keys; the pattern no longer matches the client`);
  assertPageWords("workflows", used);
  // Every station a run can reach opens the item handed to it, not just its list.
  assert.match(LINGGUANG_CLIENT_FACTORY_SCRIPT, /molis-work:select-item/);
  assert.match(LINGGUANG_CLIENT_FACTORY_SCRIPT, /onOpenRecord/);
  assert.doesNotThrow(() => new Function("return " + LINGGUANG_CLIENT_FACTORY_SCRIPT));
});

/**
 * A project in a test Home whose Host runs Workflows as its Runtime plugin: every request below is the one the page sends, under the
 * plugin's own `/api/plugins/<id>` route root, and every station is reached through the action directory as the person on the page.
 */
async function withProject(t: test.TestContext, run: (ctx: {
  call: (method: "GET" | "POST", pathname: string, body?: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>;
  db: LocalProjectDatabase;
  home: string;
  prompts: string[];
  projectId: string;
}) => Promise<void>, modelReply = () => JSON.stringify({ title: "给 Pages 的一页", body: "结论：可以推进。\n\n- 背景\n- 要点" })): Promise<void> {
  const prompts: string[] = [];
  const served = await openTestHome(t, { catalogPolicy: false, host: {
    completeText: async (prompt, options) => {
      if (options?.structured?.name === "knowledge_card") return organizedCard;
      assert.equal(options?.structured?.name, "workflow_handoff");
      prompts.push(prompt);
      return modelReply();
    } } });
  const project = await served.createProject("Workflows route", ["feed", "inbox", "pages", "lingguang", "workflows"].map(builtinPluginUuid));
  const projectId = project.project_id;
  const db = new LocalProjectDatabase(project.database_path);
  const feed = createLocalFeedApplication(db.db);
  const source = (await createLocalFeedSourceService(db.db, projectId).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } })).source;
  for (const [id, title] of [["m1", "第一条消息"], ["m2", "第二条消息"]] as const) {
    feed.ingestItem({ source, externalId: id, title, summary: `${title}的摘要`, body: `${title}的正文。`, url: `https://example.com/${id}`, occurredAt: new Date().toISOString(), attention: false });
  }
  const root = `${served.origin}/projects/${projectId}/api/plugins/${WORKFLOWS_PLUGIN_ID}`;
  const call = async (method: "GET" | "POST", pathname: string, body: Record<string, unknown> = {}) => {
    const response = await fetch(root + pathname, { method, headers: { origin: served.origin, "content-type": "application/json",
      "x-molis-work-control-token": served.controlToken, "x-molis-work-idempotency-key": randomUUID() }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  try { await run({ call, db, home: served.home, prompts, projectId }); } finally { db.close(); }
}

test("AI 交接沿用输入标题，结构不合或夹带说明的回答按原文交接", async t => {
  let reply = "";
  await withProject(t, async ({ call, prompts }) => {
    const created = await call("POST", "/workflows", { title: "交接", chain: {
      stations: [{ plugin: "feed" }, { plugin: "pages" }], links: [ai("整理材料")],
    } });
    const { workflow_id } = created.body.workflow as { workflow_id: string };
    const [item] = (await call("GET", "/workflows/stations/feed/items")).body.items as Array<{ item_id: string }>;
    const start = async () => {
      const started = await call("POST", `/workflows/${workflow_id}/instances`, { item_id: item!.item_id });
      assert.equal(started.status, 200, JSON.stringify(started.body));
      return `/workflows/instances/${(started.body.instance as WorkflowInstance).instance_id}`;
    };
    const body = "そのまま引き継ぐ本文";
    const structured = JSON.stringify({ title: "", body });
    const emptyBody = JSON.stringify({ title: "只写了标题", body: "" });
    const wrapped = `  Here is the handoff:\r\n${JSON.stringify({ title: "Inside", body })}\r\nEnd of reply.  `;
    for (const [answer, expectedBody] of [[structured, body], [emptyBody, emptyBody], [wrapped, wrapped]] as const) {
      reply = answer;
      const path = await start();
      const before = prompts.length;
      const delivered = await call("POST", path + "/continue");
      assert.equal(delivered.status, 200, JSON.stringify(delivered.body));
      const saved = (await call("GET", path)).body.instance as WorkflowInstance;
      assert.equal(prompts.length, before + 1);
      assert.equal(saved.status, "done");
      const handoff = saved.steps[0]!.handoff!;
      assert.equal(handoff.output.title, handoff.input.title);
      assert.equal(handoff.output.body, expectedBody);
      const invalid = answer === structured ? undefined : true;
      assert.equal(handoff.json_invalid, invalid);
      assert.equal(handoff.truncated, undefined);
      assert.equal(delivered.body.json_invalid, invalid);
      assert.equal(delivered.body.truncated, undefined);
      assert.deepEqual((delivered.body.instance as WorkflowInstance).steps[0]!.handoff, handoff);
    }
    reply = "  \r\n  ";
    const blank = await call("POST", (await start()) + "/continue");
    assert.equal(blank.body.code, "workflows.invalid", "a blank answer hands nothing over");
    assert.equal(blank.body.text_key, "workflows.error.handoff-empty");
  }, () => reply);
});

test("一次实例按每段衔接走完 Feed → Inbox → Pages → 灵光，各次内容不串，历史能回看", async t => {
  await withProject(t, async ({ call, db, home, prompts, projectId: PROJECT }) => {
    const refused = await call("POST", "/workflows", { title: "x", chain: { stations: [{ plugin: "feed" }, { plugin: "goals" }] } });
    assert.equal(refused.status, 400);

    const created = await call("POST", "/workflows", {
      title: "消息写成一页",
      chain: {
        stations: [{ plugin: "feed" }, { plugin: "inbox" }, { plugin: "pages" }, { plugin: "lingguang" }],
        links: [manualLink(), ai("整理成一页说明"), fn("")],
      },
    });
    assert.equal(created.status, 200);
    const workflow = created.body.workflow as { workflow_id: string; revision: number };

    const feedItems = await call("GET", "/workflows/stations/feed/items");
    assert.equal(feedItems.status, 200, JSON.stringify(feedItems.body));
    const items = feedItems.body.items as Array<{ item_id: string; title: string }>;
    assert.ok(items.length >= 2, "demo board has Feed items to start from");
    assert.equal((await call("POST", `/workflows/${workflow.workflow_id}/instances`, {})).status, 400, "Feed cannot start blank");

    const start = async (itemId: string) => (await call("POST", `/workflows/${workflow.workflow_id}/instances`, { item_id: itemId })).body.instance as WorkflowInstance;
    const first = await start(items[0]!.item_id);
    const second = await start(items[1]!.item_id);
    assert.equal(first.steps[0]!.status, "current");
    assert.equal(first.steps[0]!.item?.title, items[0]!.title);

    // Manual: the person decides what goes over. Unchanged content keeps pointing at the same Feed item.
    const continueFrom = (instance: WorkflowInstance, body: Record<string, unknown>) =>
      call("POST", `/workflows/instances/${instance.instance_id}/continue`, { from: instance.current, updated_at: instance.updated_at, ...body });
    assert.equal((await continueFrom(first, { title: "", body: "" })).status, 400);
    const preview = (await call("POST", `/workflows/instances/${first.instance_id}/preview`, { from: 0 })).body as { input: { title: string; body: string } };
    const manual = await continueFrom(first, { title: preview.input.title, body: preview.input.body });
    assert.equal(manual.status, 200, JSON.stringify(manual.body));
    const afterManual = manual.body.instance as WorkflowInstance;
    assert.equal(afterManual.current, 1);
    assert.equal(afterManual.steps[0]!.handoff?.actor, "person");
    assert.equal(afterManual.steps[1]!.plugin, "inbox");
    assert.equal((await continueFrom(first, { title: "again", body: "again" })).status, 409, "a stale view cannot hand over twice");

    const feed = createLocalFeedApplication(db.db);
    // The Inbox hands on an entry by its owner's key; Feed owns the entry the handoff admitted.
    const handed = attentionEntryOfKey(afterManual.steps[1]!.item!.item_id);
    assert.equal(handed?.owner_plugin_uuid, FEED_PLUGIN_ID);
    const entry = feed.getInboxEntry(PROJECT, handed!.entry_id);
    assert.equal(entry.subject_id, items[0]!.item_id);
    // W4-6-03, W4-6-05: a workflow's handoff is still recorded as the workflow's, now read from the call's audience.
    assert.equal(entry.detail.added_by, "workflow");
    const [ui] = buildInboxUiEntries([entry], () => ({ title: items[0]!.title, source_label: "Feed", available: true, open: null }) as never, pageText("zh", "inbox"));
    assert.equal(ui!.kind_label, "Inbox · 工作流程");
    assert.equal(ui!.reason_label, "工作流程交过来");

    // AI: reads the step, organises it; what it produced stays in the record.
    const afterAi = (await continueFrom(afterManual, {})).body.instance as WorkflowInstance;
    assert.equal(afterAi.current, 2);
    assert.equal(prompts.length, 1);
    const [task, ...materials] = prompts[0]!.split("\n");
    assert.deepEqual(JSON.parse(task!), { from: "inbox", to: "pages", instructions: "整理成一页说明" });
    const fenced = extractFencedMaterials(materials.join("\n"));
    assert.ok(fenced);
    assert.equal(materials.join("\n"), fenced.block);
    const { source: origin, url, body } = afterAi.steps[1]!.handoff!.input;
    assert.deepEqual(fenced.data, { title: items[0]!.title, body, ...(origin ? { source: origin } : {}), ...(url ? { url } : {}) });
    assert.equal(afterAi.steps[1]!.handoff?.actor, "ai");
    assert.equal(afterAi.steps[1]!.handoff?.output.title, "给 Pages 的一页");
    const page = openPagesStore(home, PROJECT);
    try {
      const doc = page.get(afterAi.steps[2]!.item!.item_id);
      assert.equal(doc.title, "给 Pages 的一页");
      assert.match(JSON.stringify(doc.body), /结论：可以推进/);
    } finally { page.close(); }

    // A Function link without a rule is not connected, and says so instead of handing over.
    const blocked = await continueFrom(afterAi, {});
    assert.equal(blocked.status, 400);
    assert.deepEqual([blocked.body.code, blocked.body.text_key], ["workflows.not_ready", "workflows.ready.no-template"]);
    assert.equal(blocked.body.error, pageText("zh", "workflows")("workflows.ready.no-template"));

    // Configuring the link lets the waiting run go on; handoffs it already crossed keep their record.
    const path = `/workflows/${workflow.workflow_id}`;
    const save = async (patch: Record<string, unknown>) => {
      const response = await call("POST", path, patch);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body as { workflow: Workflow; previous?: Workflow };
    };
    const saved = (await call("GET", path)).body.workflow as Workflow;
    const updated = await save({
      chain: { stations: saved.stations, links: [fn("{body}"), saved.links[1], fn("{body}", "{title} · 灵光")] },
    });
    assert.equal(updated.previous, undefined);
    const again = await save({ title: "saved again" });
    assert.equal(again.workflow.title, "saved again", "the last save stands (D6)");
    assert.equal(again.previous, undefined, "a save without a baseline needs no undo receipt");
    const merged = await save({ revision: saved.revision, title: "Concurrent" });
    assert.deepEqual(merged.workflow.links, updated.workflow.links);
    const conflict = await save({ revision: saved.revision, title: "Later" });
    assert.ok(conflict.previous);
    assert.deepEqual([conflict.previous.title, conflict.workflow.title], ["Concurrent", "Later"]);
    const restored = await save({ revision: conflict.workflow.revision, title: conflict.previous.title });
    assert.equal(restored.workflow.title, "Concurrent");
    assert.equal(restored.previous, undefined, "a current revision does not trigger another undo");
    assert.equal(((await call("GET", path)).body.workflow as Workflow).title, "Concurrent");
    const done = (await continueFrom(afterAi, {})).body.instance as WorkflowInstance;
    assert.equal(done.status, "done");
    assert.equal(done.chain.links[0]!.kind, "manual", "a crossed handoff is history");
    assert.equal(done.steps[2]!.handoff?.actor, "function");
    const spark = openLingguangStore(home, PROJECT);
    try {
      assert.equal(spark.get(done.steps[3]!.item!.item_id).title, "给 Pages 的一页 · 灵光");
    } finally { spark.close(); }
    assert.equal((await continueFrom(done, {})).status, 400, "a finished run does not continue");

    // A new run starts from the workflow as it is now.
    const third = await start(items[0]!.item_id);
    assert.equal(third.chain.links[0]!.kind, "function");
    const t1 = (await continueFrom(third, {})).body.instance as WorkflowInstance;
    assert.equal(t1.steps[0]!.handoff?.output.source_ref, undefined, "transformed content becomes its own Feed message");

    // Runs keep their own content; history lists every run, a page at a time, and reopens each one where it stopped.
    const history = (await call("GET", `/workflows/${workflow.workflow_id}/instances`)).body as { items: WorkflowInstance[]; next_cursor: string | null; total: number };
    assert.equal(history.items.length, 3);
    assert.equal(history.next_cursor, null);
    assert.equal(history.items.filter((run) => run.status === "active").length, 2);
    assert.equal(history.items[0]!.instance_id, third.instance_id, "newest run first");
    // Paged: the cursor is the last row's sort key, so a run started between two pages neither repeats nor drops a row.
    const firstPage = (await call("GET", `/workflows/${workflow.workflow_id}/instances?page_size=2`)).body as typeof history;
    assert.deepEqual([firstPage.items.length, firstPage.total], [2, 3]);
    assert.ok(firstPage.next_cursor);
    await start(items[0]!.item_id);
    const secondPage = (await call("GET", `/workflows/${workflow.workflow_id}/instances?page_size=2&cursor=${encodeURIComponent(firstPage.next_cursor!)}`)).body as typeof history;
    assert.deepEqual([...firstPage.items, ...secondPage.items].map(run => run.instance_id).sort(), [first, second, third].map(run => run.instance_id).sort());
    assert.equal(secondPage.next_cursor, null);
    assert.equal(secondPage.total, 4, "the total counts the run started meanwhile");
    assert.equal((await call("GET", `/workflows/${workflow.workflow_id}/instances?cursor=nonsense`)).status, 400, "a cursor that is not one is refused");
    assert.equal((await call("GET", `/workflows/${workflow.workflow_id}`)).body.instances, undefined, "reading the workflow no longer carries its runs");
    const reopenedSecond = (await call("GET", `/workflows/instances/${second.instance_id}`)).body.instance as WorkflowInstance;
    assert.equal(reopenedSecond.current, 0);
    assert.equal(reopenedSecond.steps[0]!.item?.title, items[1]!.title);
    assert.equal(reopenedSecond.steps[1]!.item, null);
    const reopenedFirst = (await call("GET", `/workflows/instances/${first.instance_id}`)).body.instance as WorkflowInstance;
    assert.equal(reopenedFirst.current, 3);
    assert.equal(reopenedFirst.steps[1]!.handoff?.output.body.includes("结论：可以推进"), true);

    const stopped = (await call("POST", `/workflows/instances/${second.instance_id}/stop`)).body.instance as WorkflowInstance;
    assert.equal(stopped.status, "stopped");
    const stations = Array.from({ length: 13 }, (_, index) => ({ plugin: index === 0 ? "feed" : "pages" }));
    await save({ chain: { stations } });
    assert.deepEqual(plugins((await call("GET", path)).body.workflow as Workflow), stations.map(station => station.plugin));
    assert.equal((await call("POST", `/workflows/${workflow.workflow_id}/delete`)).status, 200);
    assert.deepEqual((await call("GET", "/workflows")).body.items, []);
    assert.equal((await call("GET", `/workflows/instances/${first.instance_id}`)).body.workflow_title, "已删除的流程");

    // The list pages the same way: walked one row at a time it gives every workflow once.
    const made: string[] = [];
    for (const title of ["列表一", "列表二", "列表三"]) made.push(((await call("POST", "/workflows", { title })).body.workflow as { workflow_id: string }).workflow_id);
    const walked: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page = (await call("GET", `/workflows?page_size=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)).body as { items: { workflow_id: string }[]; next_cursor: string | null };
      assert.equal(page.items.length, 1);
      walked.push(page.items[0]!.workflow_id); cursor = page.next_cursor;
    }
    assert.deepEqual(walked.sort(), made.sort());
  });
});

test("成果库里的一版可以作为一次运行的起点，带着 owner 预览的正文；成果只能作为第一站", async t => {
  await withProject(t, async ({ call, db, projectId: PROJECT }) => {
    const releasePages = installProducers(db.db, { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", artifact_types: ["io.molis.work.pages.document"] });
    let pinned: ReturnType<ReturnType<typeof openProjectVersionStores>["artifacts"]["commands"]["registerVersion"]>;
    try {
      pinned = openProjectVersionStores(db).artifacts.commands.registerVersion({ project_id: PROJECT, actor_id: "web-user", artifact_id: "pages-brief", version: 1,
        artifact_type_id: "io.molis.work.pages.document", schema_version: 1,
        producer: { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", binding_signature: "official-pages-binding" },
        content: { kind: "inline", payload: { title: "需求说明", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "范围与验收" }] }] } } },
        ...pinnedArtifact("需求说明", { kind: "pages_document", id: "brief" }, "1") });
    } finally { releasePages(); }
    const stations = (await call("GET", "/workflows")).body.stations as Array<{ plugin: string; supported: boolean; receives?: boolean }>;
    assert.deepEqual(stations.find(station => station.plugin === "artifacts"), { plugin: "artifacts", label: "成果", icon: "package", supported: true,
      provider: { kind: "system", provider_id: "system.artifacts", title_text: { owner: "workbench", key: "workbench.provider.artifacts" } },
      can_start_blank: false, receives: false });
    assert.equal(stations.find(station => station.plugin === "pages")?.receives, true);

    // Nothing is handed to the 成果库: it can only start a run.
    const second = await call("POST", "/workflows", { title: "x", chain: { stations: [{ plugin: "pages" }, { plugin: "artifacts" }], links: [manualLink()] } });
    assert.equal(second.status, 400);
    assert.deepEqual([second.body.code, second.body.text_key, second.body.text_args], ["workflows.invalid", "workflows.error.source-first", { station: "成果" }]);
    assert.equal(second.body.error, pageText("zh", "workflows")("workflows.error.source-first", { station: "成果" }));

    const created = await call("POST", "/workflows", { title: "从成果开始", chain: { stations: [{ plugin: "artifacts" }, { plugin: "lingguang" }], links: [manualLink()] } });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const workflow = created.body.workflow as { workflow_id: string };
    const artifactItems = await call("GET", "/workflows/stations/artifacts/items");
    assert.equal(artifactItems.status, 200, JSON.stringify(artifactItems.body));
    const items = artifactItems.body.items as Array<{ item_id: string; title: string; caption: string }>;
    const version = items.find(item => item.title === "需求说明 · v1");
    assert.ok(version, JSON.stringify(items));
    assert.equal(version.caption, "文档");
    assert.equal((await call("POST", `/workflows/${workflow.workflow_id}/instances`, {})).status, 400, "the 成果库 cannot start blank");

    const instance = (await call("POST", `/workflows/${workflow.workflow_id}/instances`, { item_id: version.item_id })).body.instance as WorkflowInstance;
    assert.equal(instance.steps[0]!.item?.title, "需求说明");
    // The run starts with the version's text as its owner previews it, and where the version is.
    const preview = (await call("POST", `/workflows/instances/${instance.instance_id}/preview`, { from: 0 })).body as { input: { title: string; body: string; url: string; source: string } };
    assert.equal(preview.input.title, "需求说明");
    assert.match(preview.input.body, /范围与验收/);
    assert.equal(preview.input.url, `/artifacts/versions/${pinned.artifact.version_uuid}`);
    assert.equal(preview.input.source, "成果库");
    const handed = await call("POST", `/workflows/instances/${instance.instance_id}/continue`, { from: 0, updated_at: instance.updated_at, title: preview.input.title, body: preview.input.body });
    assert.equal(handed.status, 200, JSON.stringify(handed.body));
    assert.equal((handed.body.instance as WorkflowInstance).steps[1]!.plugin, "lingguang");
  });
});

test("内容站选择完整列出当前项目的文稿，不截断前 60 条或混入其他项目", async t => {
  await withProject(t, async ({ call, home, projectId: PROJECT }) => {
    const pages = openPagesStore(home, PROJECT);
    let first = "";
    try {
      for (let index = 0; index < 65; index++) {
        const page = pages.create({ title: `完整选择 ${index}` });
        if (!index) first = page.id;
      }
    } finally { pages.close(); }
    // Another project's Pages library (U2): the station reads only the library of the project it runs in.
    const other = openPagesStore(home, "other-project");
    try { other.create({ title: "另一个项目的私有文稿" }); } finally { other.close(); }
    const items: Array<{ item_id: string; title: string }> = [];
    let cursor: string | null = null, pageCount = 0;
    do {
      const result = await call("GET", "/workflows/stations/pages/items" + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""));
      assert.equal(result.status, 200, JSON.stringify(result.body));
      const page = result.body as unknown as Page<{ item_id: string; title: string }> & { can_start_blank: boolean };
      items.push(...page.items);
      cursor = page.next_cursor;
      pageCount += 1;
    } while (cursor !== null);
    assert.ok(pageCount >= 2, "65 items span more than one default page");
    assert.equal(new Set(items.map(item => item.item_id)).size, items.length, "cursor pages do not repeat items");
    assert.equal(items.filter(item => item.title.startsWith("完整选择")).length, 65);
    assert.ok(items.some(item => item.item_id === first));
    assert.ok(items.every(item => item.title !== "另一个项目的私有文稿"));
  });
});

test("publishing an editable workflow definition creates no run and never overwrites a project edit", async t => {
  const { personal, project, publish, home } = await publishingProject(t, workflowsManifest);
  // An existing workflow whose stations are no longer installed is still a definition the person can publish.
  const store = openWorkflowsStore(home, PERSONAL_SPACE_PROJECT_ID);
  t.after(() => store.close());
  const workflow = store.create({ title: "Review a draft",
    chain: { stations: [newStation("pages"), newStation("lingguang")], links: [manualLink()] } });
  const { file, save } = await publish("workflow", workflow.workflow_id);
  assert.equal(file.data, "Review a draft\npages\nlingguang");
  const id = await save();
  const { workflow: copy } = await project.invoke(workflowsActions.get, { id });
  assert.equal(copy.title, workflow.title);
  assert.deepEqual(plugins(copy), ["pages", "lingguang"]);
  assert.deepEqual(copy.links, workflow.links);
  assert.notEqual(copy.stations[0]!.station_id, workflow.stations[0]!.station_id);
  assert.partialDeepStrictEqual(copy.stations[0], { availability: { available: false } });
  assert.equal((await project.invoke(workflowsActions.instances, { id })).total, 0);
  await project.invoke(workflowsActions.update, { id, title: "Edited in project" });
  assert.equal((await personal.invoke(workflowsActions.get, { id: workflow.workflow_id })).workflow.title, workflow.title);

  const sample = store.create({ title: "Example", chain: {
    stations: [newStation("feed"), newStation("inbox"), newStation("pages")],
    links: [directHandoffLink(), { ...ai(""), preset: "one-page-brief" }],
  } });
  const saved = await (await publish("workflow", sample.workflow_id)).save();
  const restored = (await project.invoke(workflowsActions.get, { id: saved })).workflow;
  assert.deepEqual(restored.links, sample.links);
  assert.equal((await project.invoke(workflowsActions.instances, { id: saved })).total, 0);
});
