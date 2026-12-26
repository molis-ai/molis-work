import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { homePrompts, molisWorkHostProjectReference, seedDemoBoard, DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host/testing";
import { AttentionDispositions } from "@molis-ai/molis-work-service-attention";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { bindActionClient, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { contextualCandidates } from "../apps/local-host/dist/contextual/ranking.js";
import { GOALS_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-goals";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { HOME_DOCK_INSTRUCTIONS } from "@molis-ai/molis-work-module-judgment-rules";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { homeActions, HOME_ACTION_PERMISSIONS } from "../apps/local-host/dist/home-actions.js";
import { prepareSubjectOffers } from "../apps/local-host/dist/contextual/contextual-service.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";

/**
 * One set of recommendations (specs/archive/contextual-interaction §6.4.3): on the same Feed and Inbox items, what the Home /
 * Dock prepares, recommends and runs is what the contextual service prepares — the same offers under the same keys —
 * and the rule's recommendation lands on those keys. Run before and after moving the Dock onto the service.
 */
test("the Dock and the contextual service see one set: same offers and keys, the rule recommends among them, the run is the same", async t => {
  const home = await mkdtemp(join(tmpdir(), "contextual-dock-parity-"));
  const databasePath = join(home, "project.db");
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  // A Feed item's context is its retained text, which Feed's subject reader decrypts through the platform (`evidence:read`, FI-6 4e-2f): the
  // person holds it, and so does this caller, or the item and the Inbox entry on it have no context to offer from.
  const caller: ActionCallContext = { actor_id: "owner", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...HOME_ACTION_PERMISSIONS, "inbox:read", "inbox:write", "judgments:write", "attention:write", "feed:read", "evidence:read", ...GOALS_ACTION_PERMISSIONS] };
  const sent: { content: string; offers: { offer_id: string; recommendation_key: string }[] }[] = [];
  const endpoint = await loopbackModel(t, (_url, request) => {
    const { questions, state } = JSON.parse(request.body);
    const question = questions.system_pick_home_dock;
    assert.equal(question.instructions, HOME_DOCK_INSTRUCTIONS.body);
    assert.deepEqual(Object.keys(question.criteria).sort(), ["inbox.dismiss", "inbox.done"]);
    const evidence = extractFencedMaterials(state)?.data as { source: string; state: string };
    assert.equal(evidence.source, "system_pick_home_dock");
    sent.push(JSON.parse(evidence.state));
    return Response.json({ answers: { system_pick_home_dock: { choice: "inbox.done", probabilities: { "inbox.done": 1 }, confidence: 1 } } });
  });
  await seedConfiguredModels(home, [{ provider_id: "select", model_id: "jev-latest" }], new URL(endpoint).origin, withCatalog);
  await withCatalog({ homeDirectory: home }, catalog => {
    catalog.models.upsert({ ...catalog.models.get("select")!, api_format: "typesafe" });
  });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
  seedDemoBoard(databasePath);
  try {
    const runtime = await host.withProject(reference, runtime => runtime);
    const feed = createLocalFeedApplication(runtime.store.db);
    const source = (await createLocalFeedSourceService(runtime.store.db, reference.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "parity" } })).source;
    const items = [1, 2, 3].map(n => feed.ingestItem({ source, externalId: `parity-${n}`, title: `材料 ${n}`, summary: `摘要 ${n}`, body: `正文 ${n}`,
      occurredAt: new Date().toISOString(), attention: false }).item);
    const entries = items.slice(0, 2).map(item => feed.ensureInboxEntryForFeedItem(reference.project_id, item.item_id, "manual").entry);
    const client = host.actionClient(reference);
    const actions = bindActionClient(client, () => caller);
    const directory = { discover: () => client.discover(caller), invoke: (target: ActionReference, input: unknown) => client.invoke(caller, target, input) };
    const subjects = [...items.map(item => ({ kind: "feed_item", id: item.item_id })), ...entries.map(entry => ({ kind: "inbox_entry", id: attentionEntryKey(entry) }))];

    // Preparing: the Dock's route and the service give the same offers, keys, issues and sources, item by item.
    for (const [index, subject] of subjects.entries()) {
      const request_id = `parity-${index}`;
      const dock = await actions.invoke(homeActions.offers, { subject, request_id });
      const service = await prepareSubjectOffers(directory, { subject, request_id });
      assert.deepEqual(service, dock, `${subject.kind} ${subject.id}`);
      assert.ok(dock.offers.some(offer => offer.recommendation_key), `${subject.kind} has declared offers`);
      // The same identities are the contextual candidates of the whole object: the row, the starters and the rules pick among one set.
      const focus: SurfaceFocus = { context_id: `start:${subject.kind}:${subject.id}:`, plugin_id: "fixture", activity: "browsing", granularity: "object",
        object: subject, targets: [{ kind: "object", role: "object", text: "" }] };
      const keys = new Set(contextualCandidates(await client.discover(caller), focus).filter(item => item.origin === "subject").map(item => item.key));
      for (const offer of dock.offers.filter(item => item.recommendation_key)) assert.ok(keys.has(offer.recommendation_key!), `${offer.title} is a contextual candidate under the rule's key`);
    }

    // Judging with the bound rule: it recommends one of those keys, and reading the recommendations gives it back.
    await actions.invoke(homeActions.writeJudgment, { function_key: "system_pick_home_dock" });
    const inboxSubjects = entries.map(entry => ({ kind: "inbox_entry", id: attentionEntryKey(entry) }));
    const evaluate = (locale: "zh" | "en" | "ja") => runWithLocale(locale, () => actions.invoke(homeActions.evaluate, { subjects: inboxSubjects }));
    await evaluate("zh");
    await evaluate("en");
    const judged = await evaluate("ja");
    assert.equal(sent.length, 6);
    assert.deepEqual(sent.slice(2, 4), sent.slice(0, 2));
    assert.deepEqual(sent.slice(4), sent.slice(0, 2));
    assert.equal(homePrompts(home).uses("system:judgment-rules/home.dock").length, sent.length);
    assert.equal(judged.judgments.length, 2);
    for (const judgment of judged.judgments) {
      const { offers } = await prepareSubjectOffers(directory, { subject: { kind: judgment.subject.kind, id: judgment.subject.id }, request_id: "after-judgment" });
      const index = inboxSubjects.findIndex(subject => subject.id === judgment.subject.id);
      const item = sent.find(row => row.content.includes(`正文 ${index + 1}`));
      assert.ok(item, "the original text reached the judgment service");
      assert.deepEqual(item.offers, offers.filter(offer => ["inbox.done", "inbox.dismiss"].includes(offer.offer_id))
        .map(({ offer_id, recommendation_key }) => ({ offer_id, recommendation_key })));
      const done = offers.find(offer => offer.offer_id === "inbox.done")!;
      assert.deepEqual(judgment.suggested_behavior_ids, [done.recommendation_key], "the rule's pick is the service's key for 标记已处理");
    }
    const recommended = (await actions.invoke(homeActions.recommendations, {})).judgments;
    assert.deepEqual(recommended.map(judgment => judgment.judgment_id).sort(), judged.judgments.map(judgment => judgment.judgment_id).sort());

    // Running the recommended offer through the Dock's execute does exactly what the prepared offer says.
    const target = entries[0]!;
    const request_id = "parity-run";
    const { offers } = await prepareSubjectOffers(directory, { subject: { kind: "inbox_entry", id: attentionEntryKey(target) }, request_id });
    const done = offers.find(offer => offer.offer_id === "inbox.done")!;
    const { availability: _availability, ...offer } = done;
    const ran = await actions.invoke(homeActions.execute, { subject: { kind: "inbox_entry", id: attentionEntryKey(target) }, request_id, offer });
    assert.equal(ran.title, "Mark as handled");
    // The person's handling is the platform's record; the owner's rows are not written (S-attention-handling).
    const dispositions = new AttentionDispositions(runtime.store.db);
    assert.equal(feed.getInboxEntry(reference.project_id, target.entry_id).status, target.status, "the owner's row is as it was");
    assert.equal(dispositions.get(reference.project_id, target.owner_plugin_uuid, target.entry_id)?.status, "done", "the platform records 标记已处理");
    assert.equal(dispositions.get(reference.project_id, entries[1]!.owner_plugin_uuid, entries[1]!.entry_id), null, "only the chosen item changed");
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});
