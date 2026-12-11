import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { GOALS_PLUGIN_ID, goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { bindActionClient, type ActionCallContext, type FragmentOffersInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { GoalTreeProposalRecord } from "@molis-ai/molis-work-plugin-goals/contract";
import { pageText } from "./fixtures/page-text.js";
import { callerPlugin, projectPluginCaller } from "./fixtures/plugin-callers.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { webGoalReviews } from "./fixtures/project-review-entry.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";

test("a fragment offers progress and a split without inference; only the chosen split drafts steps for approval", async t => {
  const home = await mkdtemp(join(tmpdir(), "goals-split-"));
  const previousZone = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  t.after(async () => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });
  const reader = callerPlugin("fieldnotes", { "goals:read": true });
  const titles = ["試作品を準備する", "利用者を招待する", "反応をまとめる"];
  const valid = JSON.stringify({ steps: titles.map(title => ({ title })) });
  let response = valid;
  const prompts: string[] = [];
  const host = new MolisWorkLocalHost({ homeDirectory: home, pluginFixtures: { project: [reader.definition] },
    completeText: async (prompt, options) => {
      prompts.push(prompt);
      assert.ok(options?.structured?.name && options.structured.schema);
      return response;
    } });
  const served = await serveTestHost(t, { home, host });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const project = await served.createProject("Offers", [builtinPluginUuid("goals")]);
  const ref = project.reference;
  const caller: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, locale: "ja", audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: ["goals:read", "goals:write", "attention:write", "model:invoke"] };
  const client = host.actionClient(ref), bound = bindActionClient(client, () => caller);
  const root = "pilot";
  await bound.invoke(goalsActions.create, { goal_id: root, title: "先行テスト", idempotency_key: "root" });
  const fragment: FragmentOffersInput["fragment"] = {
    object: { kind: "field_note", id: "report", title: "週報" }, granularity: "block",
    belongs_to: { plugin_id: GOALS_PLUGIN_ID, kind: "goal", id: root, title: "先行テスト" },
    targets: [{ kind: "block", role: "task", text: "1. 😀 試作品を見せ、反応を聞く。\n" + "繰り返して確かめる；".repeat(300) },
      { kind: "block", role: "paragraph", text: "  結果を次回に生かす。  " }],
  };
  const installedReader = await projectPluginCaller(host, ref, reader, ["goals:read"], { locale: "ja" });
  const prepare = (request_id: string) => bindActionClient(client, () => installedReader).invoke(goalsActions.fragmentOffers, { fragment, request_id });
  const { offers } = await prepare("chosen");
  const split = offers.find(item => item.action.capability_id === goalsActions.fragmentSplit.capability_id)!;
  const progress = offers.find(item => item.action.capability_id === goalsActions.progress.capability_id)!;
  const words = pageText("ja", "goals");
  assert.equal(split.title, words("goals.actions.fragment-split.title"));
  assert.equal(progress.title, words("goals.event-document-model.record-progress"));
  assert.ok(!(await client.discover(installedReader)).some(item => item.capability_id === split.action.capability_id));
  await client.invoke(caller, progress.action, progress.input);
  const state = await bound.invoke(goalsActions.state, { goal_id: root });
  assert.ok(state.progress_summary?.summary.includes(fragment.targets[0]!.text));
  const snapshot = () => bound.invoke(goalsActions.snapshot, {});
  const before = await snapshot();
  assert.equal(prompts.length, 0);

  const runSplit = () => client.invoke(caller, split.action, split.input) as Promise<{ proposal: GoalTreeProposalRecord; replayed: boolean }>;
  const [submitted, duplicate] = await Promise.all([runSplit(), runSplit()]);
  assert.equal(submitted.proposal.proposal_id, duplicate.proposal.proposal_id);
  assert.notEqual(submitted.replayed, duplicate.replayed);
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0]!.includes(JSON.stringify(fragment.targets.map(target => target.text))));
  const pending = (await bound.invoke(goalsActions.treeRead, { proposal_id: submitted.proposal.proposal_id })).proposals[0]!;
  assert.equal(pending.state, "pending");
  assert.equal(pending.root_goal_id, root);
  assert.deepEqual(pending.items.filter(item => item.kind === "goal").map(item => item.payload.title), titles);
  assert.deepEqual((await snapshot()).goals, before.goals);
  assert.deepEqual((await snapshot()).relations, before.relations);
  const replay = await client.invoke(caller, split.action, split.input) as { replayed: boolean; proposal: GoalTreeProposalRecord };
  assert.equal(replay.replayed, true);
  assert.equal(replay.proposal.proposal_id, pending.proposal_id);
  assert.equal(prompts.length, 1);

  const invalid = (await prepare("with-prose")).offers.find(item => item.offer_id === split.offer_id)!;
  response = "ご提案です。\n" + valid + "\n" + "補足します。".repeat(600) + "\n";
  const unchanged = await snapshot();
  const cards = "/projects/" + project.project_id + "/api/assistant";
  const placed = await served.web.post<{ work_id: string; card: { card_id: string; revision: number } }>(cards + "/cards", {
    message_id: "split-invalid-reply", source: { surface: reader.id },
    card: { title: invalid.title, summary: invalid.summary, reference: { ...invalid.action, provider_id: GOALS_PLUGIN_ID }, input: invalid.input },
  });
  assert.equal(prompts.length, 1, "showing the ready card is free");
  const ran = await served.web.post<{ status: string; presentation?: { text?: string; link?: unknown } }>(
    cards + "/works/" + placed.work_id + "/cards/" + placed.card.card_id + "/run", { revision: placed.card.revision, values: {} });
  assert.equal(prompts.length, 2);
  assert.equal(ran.status, "done");
  assert.equal(ran.presentation?.text, response);
  assert.equal(ran.presentation?.link, undefined);
  assert.deepEqual(await snapshot(), unchanged);

  const review = webGoalReviews(served.web, project.project_id);
  await review.submit(await review.prepare(goalsActions.treeDecide, { proposal_id: pending.proposal_id, confirm_all_pending: true, idempotency_key: "confirm" }));
  const confirmed = await snapshot();
  assert.deepEqual(confirmed.goals.filter(goal => goal.goal_id !== root).map(goal => goal.title).sort(), [...titles].sort());
  assert.equal(confirmed.relations.filter(relation => relation.type === "part_of" && relation.to_goal_id === root).length, titles.length);
  assert.equal(prompts.length, 2);
  const retryable = (await prepare("prose-retry")).offers.find(item => item.offer_id === split.offer_id)!;
  const raw = await client.invoke(caller, retryable.action, retryable.input);
  assert.deepEqual(raw, { json_invalid: true, text: response });
  assert.deepEqual(await client.invoke(caller, retryable.action, retryable.input), raw);
  assert.equal(prompts.length, 3, "retrying the same invalid result keeps the paid response");
  await served.close();
});
