import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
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
