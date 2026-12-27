import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, pluginPackageText, NEXT_STEP, agentQuestionHtml, assistantCardHtml, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithRegisteredText, runWithLocale, readText } from "@molis-ai/molis-work-host-base";
import { stepRow, skillLine } from "../plugins/native/coding/dist/browser/run-parts.js";
import type { InteractionOperationView, InteractionQuestionView, InteractionStepRow } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderInteractionOperation, renderInteractionQuestion } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingManifest, codingRouteActions } from "@molis-ai/molis-work-plugin-coding";
import { actionCardView, type ActionCard } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionLocale, ActionView, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentHostCapabilities as agent, type AgentRunOffer, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";

// specs/archive/repository-anti-corruption PG-062 (C7, plugin half), slice 4b: Coding's round questions, its suggestions' cards and the
// row beside its composer use the public SDK with the data returned by the route.
// The server here runs no Coding route hooks, so nothing else could have drawn them.
const WRITE: ActionView = { capability_id: "fixture.notes.write", operation: "command",
  provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, availability: { available: true },
  action: { title: "Save a note", description: "Store a note", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: { text: { type: "string", title: "Text" } }, required: ["text"] } } };
const reference: ExactActionReference = { capability_id: WRITE.capability_id, provider_id: WRITE.provider.provider_id };
const offer: AgentRunOffer = { offer_id: "offer-1", offered_at: "2026-10-23T00:00:30.000Z", title: "Save <b>this</b> note", summary: "Store the minutes",
  reference, input: { text: "send the minutes" }, editable: ["text"], action_digest: "digest" };
const question: AgentPendingQuestion = { pending_id: "p1", kind: "plan-choice", prompt: "Retry <i>three</i> times or fail at once?",
  options: [{ value: "retry", label: "Retry" }, { value: "fail", label: "Fail" }], allows_free_text: true };

const run = (run_id: string, phase: AgentRunView["phase"], extra: Partial<AgentRunView> = {}): AgentRunView => ({
  ref: { session_id: "sdk", run_id }, phase, started_at: "2026-10-23T00:00:00Z", ended_at: phase === "awaiting-input" ? null : "2026-10-23T00:01:00Z",
  frozen: { role_id: "builder", execution: "read-only", model_id: "fixture-model", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null, action_gateway: true },
  turns: [{ turn_id: `${run_id}-0`, kind: "user", text: "fix it", at: null }], activity: [], usage: { tokens: { input: 0, output: 0 } }, awaiting_input: [], ...extra,
} as AgentRunView);

const skillRef = (id: string) => ({ source: { kind: "plugin" as const, plugin_id: "b74e75a3-04d1-43c9-a8d9-9a8a1cffee0a" },
  skill_id: id, install_id: "install-1" });
const lineNames = (html: string) => [...html.matchAll(/<button[^>]*data-skill-pick="(\d*)"[^>]*>([\s\S]*?)<\/button>/g)].map(match => [match[1], match[2]!.replace(/<[^>]*>/g, "").trim()]);

type Round = { ref: { run_id: string }; skill_picks?: Parameters<typeof skillLine>[1]; awaiting_input: Array<AgentPendingQuestion & { view?: InteractionQuestionView }>; cards: Array<ActionCard & { run_id: string; view?: InteractionOperationView }>; next_steps?: InteractionStepRow };
type ReadBody = { runs: Round[] };
const ids = (html: string) => [...html.matchAll(/data-ix-step-id="([^"]*)"/g)].map(match => match[1]!.replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
const strip = <T extends object>(value: T) => { const { view: _view, ...rest } = value as T & { view?: unknown }; return rest; };

test("PG062-11, PG062-12: Coding renders localized cards and steps from page data, direct action reads contain only facts", async () => {
  const home = mkdtempSync(join(tmpdir(), "coding-interaction-html-")), dbPath = join(home, "board.db");
  await seedConfiguredModels(home); seedDemoBoard(dbPath);
  const store = new LocalProjectDatabase(dbPath), sessions = codingSessions(home, DEMO_PROJECT_ID), actions = pluginActions(store, DEMO_PROJECT_ID);
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "app", title: "cards", runtime_id: "prologue", at: "2026-10-23T00:00:00Z" });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "app", "sdk", "2026-10-23T00:00:00Z");
  const runs = [
    run("ask", "awaiting-input", { awaiting_input: [question], offers: [offer] }),
    run("fixed", "reconcile-required", { activity: [{ call_id: "w1", name: "edit", activity_kind: "file-change", target: "src/a.ts", state: "completed", summary: "", at: null }] } as Partial<AgentRunView>),
    // SKL-11: a round the person named one catalog Skill for, that read a second one by itself (and the named one again: said once).
    run("skilled", "completed", { skill_reads: [{ ref: skillRef("notes"), name: "会议纪要" }, { ref: skillRef("weekly"), name: "周报 <b>" }],
      frozen: { ...run("x", "completed").frozen, skills: [
        { ref: { owner_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", skill_id: "own", version: 1 }, origin: "own", name: "自带", tools: [], named: false, body: "" },
        { ref: skillRef("notes"), origin: "catalog", name: "会议纪要", tools: [], named: true, body: "" }] } } as never),
    run("plain", "completed"),
  ];
  const host = () => ({ store, ...openProjectVersionStores(store), homeDirectory: home, projectId: DEMO_PROJECT_ID, actions, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost: { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
      const values = args as ReadonlyArray<{ session_id?: string; run_id?: string }>;
      if (definition.capability_id === agent.readSession.capability_id) return { runs: runs.map(entry => entry.ref) } as Output;
      if (definition.capability_id === agent.readRun.capability_id) return structuredClone(runs.find(entry => entry.ref.run_id === values[1]?.run_id)) as Output;
      if (definition.capability_id === agent.listSubagents.capability_id) return [] as Output;
      if (definition.capability_id === agent.listActions.capability_id) return [WRITE] as Output;
      throw new Error(`Unexpected capability ${definition.capability_id}`);
    } },
  });
  // The HTTP response carries the exact values used by the page.
  const server = createServer((request, response) => {
    const locale = request.headers["x-page-locale"] === "en" ? "en" : "zh";
    void runWithLocale(locale, () => handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), withFakeAgentHost(host()))).catch(error => {
      response.writeHead(500); response.end(String(error));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const read = async (locale: ActionLocale): Promise<ReadBody> => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/app`, { headers: { "x-page-locale": locale } });
    const body = await response.json() as ReadBody;
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  };
  try {
    const drawnIn: Partial<Record<ActionLocale, string>> = {};
    for (const locale of ["zh", "en"] as const) {
      const page = await read(locale);
      const draw = (fn: () => string) => runWithLocale(locale, () => runWithRegisteredText(pluginPackageText(codingManifest)!, fn));
      const skills = (round: Round) => draw(() => skillLine(round.ref.run_id, round.skill_picks));
      for (const run of page.runs) {
        assert.ok(!("skills_html" in run) && !("next_html" in run));
        assert.ok([...run.awaiting_input, ...run.cards].every(item => !("html" in item)));
      }
      const ask = page.runs.find(entry => entry.ref.run_id === "ask")!, fixed = page.runs.find(entry => entry.ref.run_id === "fixed")!;
      // PG062-11: the question card the Assistant shows, asked again on Coding's page; the suggestion's card as the Assistant draws it.
      const [asked] = ask.awaiting_input, [card] = ask.cards;
      const questionMarkup = draw(() => renderInteractionQuestion(asked!.view!));
      const cardMarkup = draw(() => renderInteractionOperation(card!.view!));
      drawnIn[locale] = questionMarkup;
      assert.equal(questionMarkup, runWithLocale(locale, () => agentQuestionHtml(strip(asked!) as AgentPendingQuestion, readText, undefined, undefined, true)), `the question card (${locale})`);
      assert.match(questionMarkup, /Retry &lt;i&gt;three&lt;\/i&gt;/); assert.doesNotMatch(questionMarkup, /<i>three/, "the question is escaped");
      assert.equal(cardMarkup, runWithLocale(locale, () => assistantCardHtml(actionCardView(strip(card!) as ActionCard & { run_id: string }), readText, undefined, false)), `the card (${locale})`);
      assert.match(cardMarkup, /Save &lt;b&gt;this&lt;\/b&gt; note/); assert.doesNotMatch(cardMarkup, /<b>this/, "the card is escaped");
      assert.deepEqual(fixed.cards, [], "a round without suggestions has no cards");
      // SKL-11, SKL-01: the Skills a round used, one line above its reply — the person's first, then what the AI read by itself, each
      // said once with who chose it; the role's own Skills are not picks. A round that used none says nothing (POLISH-19), as the Assistant's.
      const skilled = page.runs.find(entry => entry.ref.run_id === "skilled")!;
      assert.deepEqual(lineNames(skills(skilled)), locale === "zh" ? [["0", "会议纪要 · 手动指定"], ["1", "周报 &lt;b&gt; · AI 自动选择"]] : [["0", "会议纪要 · Selected by you"], ["1", "周报 &lt;b&gt; · Selected by AI"]], `the line (${locale})`);
      assert.match(skills(skilled), /data-skill-round="skilled"/);
      const carried = JSON.parse(skills(skilled).match(/data-skill-picks="([^"]*)"/)![1]!.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")) as Array<{ ref: unknown; picked: string }>;
      assert.deepEqual(carried.map(pick => [pick.ref, pick.picked]), [[skillRef("notes"), "named"], [skillRef("weekly"), "auto"]], "the line carries the exact references the panel opens with");
      const plain = page.runs.find(entry => entry.ref.run_id === "plain")!;
      for (const none of [plain, ask, fixed]) assert.equal(none.skill_picks, undefined, none.ref.run_id);
      assert.equal(skills(plain), "", "a round that used none, ended or not, says nothing");
      // PG062-12: each round's row: the waiting round's question and card. What follows an ended round is on its own card alone (91-4).
      assert.equal(card!.card_id, "card-offer-1");
      assert.deepEqual(ids(stepRow(ask.next_steps)), [NEXT_STEP.choose("p1", "pick", "retry"), NEXT_STEP.choose("p1", "pick", "fail"), NEXT_STEP.run("card-offer-1")],
        `the question's options, then the card that waits (${locale})`);
      assert.equal(stepRow(fixed.next_steps), "");
    }
    assert.notEqual(drawnIn.zh, drawnIn.en, "the language is the page's");

    // A model, a workflow or MCP reading the same action gets the round and its question, nothing drawn. (Without the suggestion,
    // so this read lands no card: what a call may write is coding-action-cards' to say.)
    delete runs[0]!.offers;
    const caller = { actor_id: "web-user", project_id: DEMO_PROJECT_ID, audience: "agent" as const, principal: { kind: "assistant" as const }, permissions: ["artifact:read"] };
    const direct = await actions.client.invoke(caller, codingRouteActions["coding.read-session"]!.definition, { session_id: "app", window: 5 }) as ReadBody;
    assert.equal(direct.runs.length, 4);
    for (const round of direct.runs) {
      assert.equal(round.next_steps, undefined, round.ref.run_id); assert.equal(round.skill_picks, undefined, round.ref.run_id);
      assert.ok(!("next_html" in round) && !("skills_html" in round));
      assert.ok((round.awaiting_input ?? []).every(entry => entry.view === undefined && !("html" in entry)) && (round.cards ?? []).every(entry => entry.view === undefined && !("html" in entry)), round.ref.run_id);
    }
    assert.equal(direct.runs.find(entry => entry.ref.run_id === "ask")!.awaiting_input.length, 1, "the question itself is there");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(home, { recursive: true, force: true });
  }
});
