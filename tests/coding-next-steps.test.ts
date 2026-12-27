import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { NEXT_STEP, pluginInteraction, pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { codingInteractionData, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import type { InteractionOperationView, InteractionStepRow } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderInteractionOperation } from "@molis-ai/molis-work-plugin-sdk/ui";
import { stepRow } from "../plugins/native/coding/dist/browser/run-parts.js";
import { pageText } from "./fixtures/page-text.js";
import type { ActionCard } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionLocale } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";

// specs/ai-interaction-experience AC-25 (first part): Coding's next steps beside its composer are its round's questions and cards, each
// one a press of a control already on screen (specs/context-program FLOW-01). What follows a round is the main button of its own card,
// right above the row, and is not said twice (conversation-execution-ui 91-4).
// PG062-12: Coding draws the steps prepared by the platform in its page.
type Run = { ref: { run_id: string }; phase: string; activity?: unknown[]; awaiting_input: AgentPendingQuestion[] };
type Card = ActionCard & { run_id: string };
type Drawn = { runs: Array<Run & { turns: unknown[]; cards: Array<Card & { view?: InteractionOperationView }>; next_steps?: InteractionStepRow }> };
const wrote = (target: string, state = "completed") => ({ name: "edit", activity_kind: "file-change" as const, state, target });
const run = (phase: string, extra: Partial<Run> = {}): Run => ({ ref: { run_id: "run-1" }, phase, awaiting_input: [], activity: [], ...extra });
const question = (questions: AgentPendingQuestion["questions"]): AgentPendingQuestion =>
  ({ pending_id: "p1", pending_revision: 2, kind: "questionnaire", prompt: "先修哪一个？", options: [], allows_free_text: false, questions });
const pick = { index: 0, prompt: "先修哪一个？", type: "choice" as const, required: true, multiple: false, allow_other: false,
  options: [{ index: 0, label: "登录", recommended: true }, { index: 1, label: "导出" }] };

/** A round as Coding's route answers its page: Coding's round and cards, drawn by the platform in the page's language. */
async function drawn(round: Run, cards: Card[] = [], locale: ActionLocale = "zh") {
  installHostUiText();
  const words = pluginPackageText(codingManifest);
  assert.ok(words);
  const body: Drawn = { runs: [{ ...structuredClone(round), turns: [], cards: structuredClone(cards) }] };
  return (await runWithLocale(locale, () => runWithRegisteredText(words, () => codingInteractionData(body, pluginInteraction)))).runs[0]!;
}
const codingStepRow = async (round: Run, cards: Card[] = [], locale: ActionLocale = "zh") => stepRow((await drawn(round, cards, locale)).next_steps);
const unescape = (value: string) => value.replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** The steps the row draws, by their ids, in order. */
const ids = (html: string) => [...html.matchAll(/data-ix-step-id="([^"]*)"/g)].map(match => unescape(match[1]!));
const codingNextSteps = async (round: Run, cards: Card[] = []) => ids(await codingStepRow(round, cards));

test("AC-25: a waiting round's steps are its question, derived as the Assistant's are", async () => {
  assert.deepEqual(await codingNextSteps(run("awaiting-input", { awaiting_input: [question([pick])] })),
    [NEXT_STEP.choose("p1", "q0", "0"), NEXT_STEP.choose("p1", "q0", "1")], "one single choice is answered from the row");
  const round = run("awaiting-input", { awaiting_input: [question([pick, { ...pick, index: 1, required: false }])] });
  for (const locale of ["zh", "en", "ja"] as const) {
    const two = await codingStepRow(round, [], locale);
    assert.deepEqual(ids(two), [NEXT_STEP.question("p1")], "multiple questions only lead to the card");
    const label = pageText(locale)("workbench.agent-next-steps.answer-questions", { count: 2 });
    assert.ok(label.includes("2") && two.includes(label), "the question count includes the optional one");
  }
});

test("AC-25, 91-4: what follows an ended round is on its card alone, and a live round has nothing to follow yet", async () => {
  for (const phase of ["completed", "reconcile-required", "failed", "stopped", "cancelled", "running"]) assert.equal(await codingStepRow(run(phase, { activity: [wrote("src/a.ts")] })), "", phase);
});

// specs/ai-interaction-experience §15.11 (AC-06, H4): the result of the round's card that ran last, in Coding's row.
const ranCard = (id: string, status: ActionCard["status"], at: string): Card => ({ card_id: id, revision: 1, run_id: "run-1", title: "新建待办",
  summary: "把「报销」记成待办", provider: "待办", capability_title: "新建待办", effect: "local_write", reference: { capability_id: "todo.items.create", provider_id: "todo" },
  input: {}, input_schema: {}, editable: [], missing: [], status,
  ...(status === "done" ? { presentation: { summary: "已建好", title: "报销", link: { label: "打开待办", href: "/todo?item=t1" } } } : {}),
  created_at: "2026-10-13T00:00:00.000Z", updated_at: at });

test("AC-06-5: once the round is over, the card that ran last offers its result, by the selector of its 「打开」", async () => {
  const cards = [ranCard("c1", "done", "2026-10-13T01:05:00.000Z"), ranCard('c"2', "done", "2026-10-13T01:09:00.000Z")];
  const round = await drawn(run("completed", { activity: [wrote("src/a.ts")] }), cards);
  assert.deepEqual(ids(stepRow(round.next_steps)), ['[data-card="c\\"2"] [data-ix-press="open"]'], "the later card; a card id cannot end its attribute");
  assert.match(stepRow(round.next_steps), /打开「报销」/);
  assert.match(renderInteractionOperation(round.cards[0]!.view!), /<a href="\/todo\?item=t1"[^>]*data-ix-press="open"/, "the control the selector names is drawn on the card Coding shows");
  for (const phase of ["running", "awaiting-input", "reconcile-required"]) assert.deepEqual((await codingNextSteps(run(phase), cards)).filter(id => id.startsWith("[data-card")), [], phase);
  assert.deepEqual((await codingNextSteps(run("failed"), cards)).filter(id => id.startsWith("[data-card")), ['[data-card="c\\"2"] [data-ix-press="open"]'],
    "Coding's row has no retry, so a failed round still offers the card's result (§15.11)");
  assert.deepEqual(await codingNextSteps(run("completed"), [ranCard("c1", "done", "2026-10-13T01:05:00.000Z"), ranCard("c2", "failed", "2026-10-13T01:09:00.000Z")]),
    [NEXT_STEP.card("c2")], "the card that ran last failed: it is reached among what waits, and has no result step");
});
