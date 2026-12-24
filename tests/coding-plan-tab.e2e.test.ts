import assert from "node:assert/strict";
import test from "node:test";
import { openConversation } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";

// specs/conversation-execution-ui 91-4: the plan a round carries out keeps its own version, reports, changes, verdicts and way to go on.

test("a fixed plan is read, changed, judged and carried on from its own tab, whatever is planned next", { timeout: 240_000 }, async t => {
  let mode: "plan" | "run" = "plan", planned = 0, at = 0, place = { board: "", prefix: "" }, finish = () => {};
  const held = new Promise<void>(resolve => { finish = resolve; });
  t.after(() => finish());
  const titles = [["Read the parser", "Name the token kinds"], ["Change the parser", "Quotes are kept"]];
  const { home, frame, start, post } = await openConversation(t, async request => {
    const body = JSON.stringify(request);
    if (mode === "plan") {
      if (planned++ % 2) return cogniaModelResponse("The plan is ready.");
      return cogniaScriptedResponse({ name: "submit-result", input: { title: planned === 1 ? "Keep quotes" : "Another idea", steps: titles.map(([title, acceptance]) => ({ title, acceptance })), blockers: [] } });
    }
    place = place.board ? place : { board: /Confirmed plan on conversation board (\S+?):/.exec(body)![1]!, prefix: /cells (plan-\d+)\./.exec(body)![1]! };
    const node = `${place.prefix}.step-1`, next = `${place.prefix}.step-2`, version = Number([...body.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] ?? 1);
    switch (++at) {
      case 1: return cogniaScriptedResponse({ name: "board-open", input: { node } });
      case 2: return cogniaScriptedResponse({ name: "board-read", input: { board: place.board } });
      case 3: return cogniaScriptedResponse({ name: "board-report", input: { board: place.board, node, state: "succeeded", note: "Three token kinds.", version } });
      // The round is kept to its plan: it leaves the next step unfinished by saying what that step waits for.
      case 4: await held; return cogniaScriptedResponse({ name: "board-open", input: { node: next } });
      case 5: return cogniaScriptedResponse({ name: "board-report", input: { board: place.board, node: next, state: "blocked", note: "Waiting for a go-ahead on the change.", version } });
      default: return cogniaModelResponse("The first step is done.");
    }
  });
  const first = await start("Plan how to keep quotes.", "plan");
  assert.equal((await home.ended(first)).phase, "completed");
  const draft = await post<{ plan: { revision: number } }>("/plan", { run_id: first.run_id, expected_revision: 0 });
  const { plan } = await post<{ plan: { revision: number; confirmed: { version_uuid: string } } }>("/plan/confirm", { expected_revision: draft.plan.revision });
  mode = "run";
  const ref = await start("Carry out the plan.", "execute", { plan_revision: plan.revision, plan_version_uuid: plan.confirmed.version_uuid });
  await until(() => at >= 4 || undefined);

  const card = `document.querySelector('[data-coding-plan-progress="${ref.run_id}"]')`, steps = `[...${card}.querySelectorAll('[data-step]')].map(row=>[row.querySelector('strong').textContent,row.dataset.state])`;
  await frame.waitFor(`document.querySelector('[data-run="${ref.run_id}"] [data-coding-plan-record]')`, 60_000);
  await frame.click(`[data-run="${ref.run_id}"] [data-coding-plan-record]`, 1, "center", 30_000);
  await frame.waitFor(`${card}?.checkVisibility() && ${card}.querySelector('[data-step="step-1"]')?.dataset.state==='succeeded'`, 60_000);
  assert.match(await frame.evaluate<string>(`${card}.querySelector('.coding-plan-revision').textContent`), new RegExp(`\\b${plan.revision}\\b`), "which version of the plan this is");

  // The step's reports are open to read at once, and to judge once the round has ended.
  const report = async (accept: boolean) => {
    await frame.click(`[data-step="step-1"] .coding-plan-title`, 1, "center", 30_000);
    await frame.waitFor(`document.querySelector('[data-coding-step-detail]')?.textContent.includes('Three token kinds.') && !document.querySelector('[data-coding-step-refresh]').disabled`, 60_000);
    assert.equal(await frame.evaluate("document.querySelector('[data-coding-step-accept]').disabled"), !accept);
    if (accept) await frame.click("[data-coding-step-accept]", 1, "center", 30_000);
    if (accept) await frame.waitFor(`${card}.querySelector('[data-step="step-1"] [data-verdict=accepted]')`, 60_000);
    await frame.evaluate("document.querySelector('[data-coding-step-dialog]').close()");
  };
  await report(false);

  // A step of the person's own, put in while the round runs.
  await frame.evaluate(`[...${card}.querySelectorAll('[data-step="step-2"] .coding-plan-tools button')].find(button=>button.querySelector('use[href="#icon-plus"]')).click()`);
  await frame.evaluate(`(()=>{const form=${card}.querySelector('.coding-plan-form');form.elements.title.value='Try it on a real file';form.elements.acceptance.value='The file reads the same';form.querySelector('input[type=checkbox]').checked=true;form.requestSubmit();})()`);
  await frame.waitFor(`${card}.querySelectorAll('[data-step]').length===3`, 60_000);
  assert.deepEqual((await frame.evaluate<string[][]>(steps)).map(([title]) => title), ["Read the parser", "Change the parser", "Try it on a real file"]);

  finish();
  assert.equal((await home.ended(ref)).phase, "completed");
  await report(true);
  // Another plan drafted in the same conversation is another plan: this one keeps its steps and its version, and is the one to go on with.
  mode = "plan";
  const second = await start("Plan something else.", "plan");
  await home.ended(second);
  await post("/plan", { run_id: second.run_id, expected_revision: plan.revision });
  await frame.waitFor(`document.querySelector('[data-run="${second.run_id}"]') && ${card}.querySelectorAll('[data-step]').length===3`, 60_000);
  assert.match(await frame.evaluate<string>(`${card}.querySelector('.coding-plan-head').textContent`), new RegExp(`Keep quotes.*\\b${plan.revision}\\b`));
  assert.equal(await frame.evaluate(`Boolean(document.querySelector('[data-run="${ref.run_id}"] [data-coding-continue]'))`), true, "the unfinished plan can still be carried on");
});
