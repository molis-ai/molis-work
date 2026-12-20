import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { WORKFLOWS_ACTION_PERMISSIONS, workflowsActions as w } from "@molis-ai/molis-work-plugin-workflows";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { MolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import type { FunctionsHostOptions } from "../apps/local-host/dist/judgment-rules-host.js";
import { withFunctionsServiceAsync } from "./fixtures/functions-service.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { workflowChoices } from "./fixtures/workflows-actions.js";

const PROJECT = "project-judgment-link";

test("a judgment link hands content on only for the ticked results and records why a run stopped", { timeout: 120_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "workflows-judgment-"));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const dbPath = join(home, "project.db");
  seedDemoBoard(dbPath, PROJECT);
  const db = new LocalProjectDatabase(dbPath);
  const feed = createLocalFeedApplication(db.db);
  const source = (await createLocalFeedSourceService(db.db, PROJECT).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } })).source;
  feed.ingestItem({ source, externalId: "urgent", title: "客户投诉", summary: "需要处理", body: "需要今天处理的投诉", occurredAt: new Date().toISOString(), attention: false });
  feed.ingestItem({ source, externalId: "noise", title: "例行通知", summary: "无关", body: "例行的系统通知", occurredAt: new Date().toISOString(), attention: false });
  const judged: string[] = [];
  const handle = "handle." + "x".repeat(57); // The ninth result uses both a dot and the full 64-character choice key.
  // What the rule answers for content it would skip: changed below, as if the content had been fixed, to retry the stopped station.
  let routine = "skip";
  const functions: FunctionsHostOptions = { env: { TYPESAFE_API_KEY: "fixture-only" }, provider: { async evaluate(_key, record, input) {
    judged.push(input);
    const choice = input.includes("需要") ? handle : routine;
    return { primitive: "choice", choice, noul: null, score: null, legend: null, probabilities: { [choice]: 0.9 }, confidence: 0.9, model: record.model };
  } } };
  const extra = Array.from({ length: 7 }, (_, i) => "other" + i);
  const published = await withFunctionsServiceAsync(home, async service => {
    const draft = service.create({ primitive: "choice", name: "要不要处理" });
    await service.update(draft.id, { instructions: "这条内容今天需要人处理吗", criteria: [...extra.map(key => ({ key, description: key })), { key: handle, description: "需要处理" }, { key: "skip", description: "不需要" }] });
    await service.preview(draft.id, "需要处理的样例");
    return service.get(draft.id);
  }, functions);
  judged.length = 0;
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", functions, completeText: null });
  const reference = molisWorkHostProjectReference({ databasePath: dbPath, projectId: PROJECT });
  const caller = { actor_id: "test-user", project_id: PROJECT, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...WORKFLOWS_ACTION_PERMISSIONS, ...(await host.localPersonContext(reference)).permissions, "functions:invoke"] };
  const actions = bindActionClient(host.actionClient(reference), () => caller);
  const pages = () => { const store = openPagesStore(home, PROJECT); try { return store.list(); } finally { store.close(); } };
  try {
    // The rule list comes from the caller's own directory, with the rule's finite answers.
    const judgments = await workflowChoices(cursor => actions.invoke(w.judgments, { cursor }));
    const rule = judgments.find(row => row.ref.capability_id === `functions.rule.${published.function_key}`)!;
    assert.ok(rule, JSON.stringify(judgments));
    assert.deepEqual([...rule.choices].sort(), [handle, ...extra, "skip"]);
    const hidden = await bindActionClient(host.actionClient(reference), () => ({ ...caller, permissions: caller.permissions.filter(p => p !== "functions:invoke") })).invoke(w.judgments, {});
    assert.equal(hidden.items.length, 0, "rules the caller may not run are not offered");

    const judgmentLink = (pass: string[]) => ({ kind: "judgment", title_template: "", body_template: "", instructions: "", judgment: { ...rule.ref, title: rule.title }, pass });
    const { workflow } = await actions.invoke(w.create, { title: "只交要处理的", chain: { stations: [{ plugin: "feed" }, { plugin: "pages" }], links: [judgmentLink([])] } });
    const items = (await actions.invoke(w.stationItems, { plugin: "feed" })).items;
    const start = async (title: string) => (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: items.find(item => item.title === title)!.item_id })).instance;

    const unticked = await start("客户投诉");
    await assert.rejects(actions.invoke(w.continue, { id: unticked.instance_id }), { code: "workflows.not_ready" });
    assert.equal(judged.length, 0, "a link without passing results never asks the rule");
    await actions.invoke(w.update, { id: workflow.workflow_id, chain: { stations: [...workflow.stations], links: [judgmentLink([handle])] } });

    const passed = (await actions.invoke(w.continue, { id: unticked.instance_id })).instance;
    assert.equal(passed.status, "done");
    assert.equal(passed.steps[0]!.handoff?.actor, "judgment");
    assert.equal(passed.steps[0]!.handoff?.verdict?.choice, handle);
    assert.equal(passed.steps[0]!.handoff?.output.body, passed.steps[0]!.handoff?.input.body, "the step's own content goes on");
    assert.ok(pages().some(page => page.id === passed.steps[1]!.item?.item_id));

    const before = pages().length;
    const held = (await actions.invoke(w.continue, { id: (await start("例行通知")).instance_id })).instance;
    assert.equal(held.status, "stopped");
    assert.equal(held.stopped?.from, 0);
    assert.equal(held.stopped?.verdict?.choice, "skip");
    assert.equal(held.stopped?.reason, "judgment");
    // The reason is a fact of the run, not of that one reply: reading the run again gives it back.
    const reread = (await actions.invoke(w.instance, { id: held.instance_id })).instance;
    assert.deepEqual(reread.stopped, held.stopped);
    assert.equal(pages().length, before, "held content reaches nothing");
    assert.equal(judged.length, 2);

    // BP workflows retry stopped station: the stopped run goes on only through the person's own retry, which runs that station's
    // judgment again through the same path as 「交给下一站」.
    assert.deepEqual(w.retry.action.audiences, ["user"], "started by the person only");
    await assert.rejects(actions.invoke(w.continue, { id: held.instance_id }), { code: "workflows.invalid" }, "「交给下一站」 does not move a stopped run");
    assert.equal(judged.length, 2, "and asks no rule");
    assert.equal((await actions.invoke(w.instance, { id: held.instance_id })).instance.updated_at, held.updated_at, "the stop wrote nothing more");
    await assert.rejects(actions.invoke(w.retry, { id: held.instance_id, updated_at: "2000-01-01T00:00:00.000Z" }), { code: "workflows.conflict" }, "an old view is refused");
    const again = (await actions.invoke(w.retry, { id: held.instance_id, updated_at: held.updated_at })).instance;
    assert.equal(judged.length, 3, "the retried station ran its judgment again");
    assert.deepEqual([again.status, again.stopped?.from, again.stopped?.verdict?.choice], ["stopped", 0, "skip"], "the same answer stops it again, with why");
    assert.equal(pages().length, before);
    routine = handle;
    const resumed = (await actions.invoke(w.retry, { id: held.instance_id })).instance;
    assert.equal(judged.length, 4);
    assert.equal(resumed.status, "done", "the retried station handed on");
    assert.equal(resumed.stopped, undefined);
    assert.equal(resumed.steps[0]!.held, undefined, "the hold is gone with the retry");
    assert.deepEqual([resumed.steps[0]!.handoff?.actor, resumed.steps[0]!.handoff?.verdict?.choice], ["judgment", handle]);
    assert.ok(pages().some(page => page.id === resumed.steps[1]!.item?.item_id), "the next station received it");
    await assert.rejects(actions.invoke(w.retry, { id: held.instance_id }), { code: "workflows.invalid" }, "a finished run has nothing to retry");
    // A run the person ended themselves is not a judgment's stop: there is nothing to retry.
    routine = "skip";
    const ended = (await actions.invoke(w.stop, { id: (await start("例行通知")).instance_id })).instance;
    assert.equal(ended.status, "stopped");
    await assert.rejects(actions.invoke(w.retry, { id: ended.instance_id }), { code: "workflows.invalid" });
    assert.equal(judged.length, 4);
    const all = [...extra, "skip", handle];
    await actions.invoke(w.update, { id: workflow.workflow_id, chain: { stations: [...workflow.stations], links: [judgmentLink(all)] } });
    assert.deepEqual((await actions.invoke(w.get, { id: workflow.workflow_id })).workflow.links[0]!.pass, all);
    const ninth = await start("客户投诉");
    const completed = (await actions.invoke(w.continue, { id: ninth.instance_id })).instance;
    assert.equal(completed.status, "done");
    assert.equal(completed.steps[0]!.handoff?.verdict?.choice, handle);
    assert.ok(pages().some(page => page.id === completed.steps[1]!.item?.item_id));
  } finally {
    await host.close(); db.close();
    rmSync(home, { recursive: true, force: true });
  }
});
