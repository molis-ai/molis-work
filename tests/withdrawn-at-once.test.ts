import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { conversation, holds, type Step, type Who } from "./fixtures/ai-conversation.js";

// Decided 2026-12-26: what the person takes back while a round works is in no request of it from the next one on, nor what was read of it by then; the round goes on.

const clauses = (length: number) => Array.from({ length }, (_, n) => `Clause ${n}: THE_TERMS_${n} are thirty days.`).join("\n"), LONG = clauses(1200), LATE = "THE_TERMS_1150 ";
const TAKEN_BACK = "What it read was taken back or has expired";
const looks: Step = () => ({ name: "find-capabilities", input: { query: "tasks" } });

for (const who of ["Coding", "the Assistant"] as Who[]) {
  test(`${who}: a document kept from the AI while the round works is not in its next request, and the round goes on without`, { timeout: 90_000 }, async t => {
    const { say, shelved, requests } = await conversation(t, who, [looks, async said => { await terms.exclude(); return looks(said); }, () => "Done.", () => "Yes."]);
    const terms = await shelved("terms.md", "THE_TERMS are thirty days.", "Terms");
    await say("Go by the terms.", { materials: [terms.pick] });
    assert.deepEqual(requests.map(one => holds(one, "THE_TERMS")), [true, true, false], "asked again before each request, it stands until it is kept from the AI");
    await say("And now?");
    assert.ok(!holds(requests.at(-1)!, "THE_TERMS"));
  });

  for (const when of ["while the round works", "between two rounds"]) test(`${who}: what it read on of a long document goes with it, kept from the AI ${when}`, { timeout: 90_000 }, async t => {
    const during = when === "while the round works";
    const readOn: Step = () => ({ name: "read-capability", input: { capability_id: "knowledge.read", provider_id: "system.knowledge", input: { subject: terms.subject, offset: LONG.indexOf(LATE) } } });
    const { say, shelved, requests } = await conversation(t, who, [readOn, async said => { if (during) await terms.exclude(); return looks(said); }, () => "Done.", () => "Yes."]);
    const terms = await shelved("terms.md", LONG, "Terms");
    await say("Go by the terms.", { materials: [terms.pick] });
    assert.deepEqual(requests.map(one => [holds(one, "THE_TERMS_1 "), holds(one, LATE), holds(one, TAKEN_BACK)]), [[true, false, false], [true, true, false], during ? [false, false, true] : [true, true, false]]);
    if (!during) await terms.exclude();
    await say("And now?");
    assert.deepEqual([holds(requests.at(-1)!, "THE_TERMS"), holds(requests.at(-1)!, TAKEN_BACK)], [false, true], "the call stays, its words do not");
  });
}

test("the pages read of a Goal too long to send go with it, archived while the round works, and it is read no further", { timeout: 90_000 }, async t => {
  const page = (offset: number): Step => () => ({ name: "read-round-text", input: { id: "coding-goal", offset, length: 4000 } });
  const c = await conversation(t, "Coding", [page(9_000), async said => { await goal.archive(true); return looks(said); }, page(0), () => "Done.", () => "Yes."], { plugins: ["coding", "goals"].map(builtinPluginUuid) });
  const goal = await c.goal("printer", clauses(3000));
  await c.say("Work for the Goal.");
  assert.deepEqual(c.requests.map(one => [holds(one, "THE_TERMS_2"), holds(one, TAKEN_BACK)]), [[false, false], [true, false], [false, true], [false, true]]);
});

test("whichever way the AI read a document it was given, what that answered goes with it; what it read of another stays", { timeout: 120_000 }, async t => {
  const reads = (capability_id: string, provider_id: string, input: () => object): Step => () => ({ name: "read-capability", input: { capability_id, provider_id, input: input() } });
  const { f, project, say, shelved, requests } = await conversation(t, "Coding", [reads("knowledge.search", "system.knowledge", () => ({ query: "ALPHA_BODY" })), reads("knowledge.grep", "system.knowledge", () => ({ pattern: "ALPHA_BODY" })),
    reads("artifacts.subject.read", "system.artifacts", () => ({ subject_id: alpha.subject.id })), reads("knowledge.read", "system.knowledge", () => ({ subject: beta.subject })),
    async said => { await alpha.exclude(); return looks(said); }, () => "Done.", () => "Yes."]);
  const alpha = await shelved("a.md", "ALPHA_BODY is thirty days.", "Alpha"), beta = await shelved("b.md", "BETA_BODY is thirty days.", "Beta");
  await f.call(project, "/api/knowledge/states");
  await say("Go by the first.", { materials: [alpha.pick] });
  const times = (one: (typeof requests)[number], text: string) => JSON.stringify(one).split(text).length - 1;
  assert.ok(times(requests[4]!, "ALPHA_BODY is thirty") >= 4, "given once, and in three answers");
  await say("And now?");
  for (const one of requests.slice(5)) assert.deepEqual([times(one, "ALPHA_BODY is thirty"), times(one, TAKEN_BACK), holds(one, "BETA_BODY is thirty")], [0, 3, true]);
});

test("a page whose object nobody can read, and one the person had kept from the AI before, are said for the whole round", { timeout: 120_000 }, async t => {
  const beside = (kind: string, id: string, title: string) => ({ context: { source: { surface: "probe", title: "Probe" }, object: { kind, id, title }, captured_at: new Date().toISOString() } });
  const { say, shelved, requests } = await conversation(t, "the Assistant", [looks, () => "Done.", looks, () => "Done."]);
  await say("What is this?", beside("git", "folder-1", "PAGE_TITLE"));
  const doc = await shelved("terms.md", "THE_TERMS are thirty days.", "Terms");
  await doc.exclude();
  await say("And this?", beside(doc.subject.kind, doc.subject.id, "KEPT_TITLE"));
  assert.deepEqual(requests.map(one => [holds(one, "PAGE_TITLE"), holds(one, "KEPT_TITLE")]), Array(4).fill([true, false]), "of the one kept from the AI not even its title");
  assert.ok(requests.slice(2).every(one => holds(one, "The person keeps this from AI") && !holds(one, "THE_TERMS")));
});

test("taken back while its owner no longer answers: the next request waits for it, a while at most, and is sent without", { timeout: 180_000 }, async t => {
  let silent: string | undefined;
  const waiting: Array<(closed: Error) => void> = [], answerAll = () => { silent = undefined; for (const refuse of waiting.splice(0)) refuse(new Error("Closed")); };
  t.after(answerAll);
  const invoke = ActionService.prototype.invoke;
  t.mock.method(ActionService.prototype, "invoke", function (this: ActionService, ...args: Parameters<typeof invoke>) {
    return silent && args[1].capability_id.startsWith(silent) ? new Promise<never>((_, refuse) => { waiting.push(refuse); }) : invoke.apply(this, args);
  });
  const c = await conversation(t, "Coding", [async said => { await terms.exclude(); silent = "artifacts."; return looks(said); }, async said => { answerAll(); await goal.archive(true); silent = "goals."; return looks(said); }, () => "Done."],
    { plugins: ["coding", "goals"].map(builtinPluginUuid) });
  const terms = await c.shelved("terms.md", "THE_TERMS are thirty days.", "Terms"), goal = await c.goal("printer", "PRINT_IN_BLUE");
  await c.say("Go by both.", { materials: [terms.pick] });
  answerAll();
  assert.deepEqual(c.requests.map(one => [holds(one, "THE_TERMS"), holds(one, "PRINT_IN_BLUE")]), [[true, true], [false, true], [false, false]], "kept from the AI is the platform's own record; archived, only its owner knows");
});

test("kept from the AI while the request waits for another owner, a document is not in that request either", { timeout: 180_000 }, async t => {
  let slow = false;
  const invoke = ActionService.prototype.invoke, kept = Promise.withResolvers<void>();
  t.mock.method(ActionService.prototype, "invoke", async function (this: ActionService, ...args: Parameters<typeof invoke>) {
    if (slow && args[1].capability_id.startsWith("goals.")) await new Promise(answers => setTimeout(answers, 5_000));
    return invoke.apply(this, args);
  });
  const c = await conversation(t, "Coding", [said => { slow = true; setTimeout(() => terms.exclude().then(kept.resolve, kept.reject), 2_000); return looks(said); }, async () => { slow = false; await kept.promise; return "Done."; }], { plugins: ["coding", "goals"].map(builtinPluginUuid) });
  const terms = await c.shelved("terms.md", "THE_TERMS are thirty days.", "Terms");
  await c.goal("printer", "PRINT_IN_BLUE");
  await c.f.call(c.project, "/api/knowledge/states");
  await c.say("Go by both.", { materials: [terms.pick] });
  assert.deepEqual(c.requests.map(one => [holds(one, "THE_TERMS"), holds(one, "PRINT_IN_BLUE")]), [[true, true], [false, true]]);
});
