import assert from "node:assert/strict";
import test from "node:test";
import { boardReport } from "./fixtures/board-report.js";
import { decide, openConversation } from "./fixtures/coding-conversation.js";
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

  const card = `document.querySelector('[data-coding-plan-progress="${ref.run_id}"]')`, steps = `[...${card}.querySelectorAll('li[data-step]')].map(row=>[row.querySelector('strong').textContent,row.dataset.state])`;
  await frame.waitFor(`document.querySelector('[data-run="${ref.run_id}"] [data-coding-plan-record]')`, 60_000);
  await frame.click(`[data-run="${ref.run_id}"] [data-coding-plan-record]`, 1, "center", 30_000);
  await frame.waitFor(`${card}?.checkVisibility() && ${card}.querySelector('[data-step="step-1"]')?.dataset.state==='succeeded'`, 60_000);
  assert.match(await frame.evaluate<string>(`${card}.querySelector('.coding-plan-revision').textContent`), new RegExp(`\\b${plan.revision}\\b`), "which version of the plan this is");

  // What was done at a step is there to read at once, in a tab beside the plan's, and to judge once the round has ended.
  const record = "document.querySelector('[data-coding-record-work]')", judge = (act: string) => `[data-coding-record-work] [data-step-verdict=${act}]`;
  const report = async (accept: boolean) => {
    await frame.click(`[data-step="step-1"] .coding-plan-title`, 1, "center", 30_000);
    await frame.waitFor(`${record}?.checkVisibility() && ${record}.innerText.includes('Three token kinds.')`, 60_000);
    assert.match(await frame.evaluate<string>(`${record}.innerText.replace(/\\s+/g,' ')`), /^Read the parser .*Name the token kinds/, "the step, and what it was to come to");
    if (accept) {
      await frame.waitFor(`document.querySelector(${JSON.stringify(judge("accepted"))})?.checkVisibility()`, 60_000);
      await frame.click(judge("accepted"), 1, "center", 30_000);
      await frame.waitFor(`document.querySelector(${JSON.stringify(judge("none"))})?.checkVisibility() && document.activeElement.matches('[data-step-verdict=none]')`, 60_000);
    } else assert.equal(await frame.evaluate(`document.querySelectorAll('[data-step-verdict]').length`), 0);
    // The plan is one step up from it, and says what the person made of the step.
    await frame.click(`[data-coding-record-path] [data-coding-plan-record]`, 1, "center", 30_000);
    await frame.waitFor(`${card}?.checkVisibility() && Boolean(${card}.querySelector('[data-step="step-1"] [data-verdict=accepted]')) === ${accept}`, 60_000);
  };
  await report(false);

  // A finished step still offers an estimate. Open and cancel it without changing the plan.
  const finished = `${card}.querySelector('[data-step="step-1"]')`;
  const estimate = `${finished}.querySelector('.coding-plan-tools button:not([data-step-change])')`;
  await frame.evaluate(`${finished}.querySelector('.coding-plan-title').focus()`);
  assert.equal(await frame.evaluate(`${estimate}.getBoundingClientRect().height`), 28);
  await frame.evaluate(`${estimate}.click()`);
  assert.deepEqual(await frame.evaluate(`Array.from(${card}.querySelectorAll('.coding-plan-form-actions button'), b => b.getBoundingClientRect().height)`), [28, 28]);
  await frame.click(".coding-plan-form-actions button[type=button]");
  await frame.waitFor(`!${card}.querySelector('.coding-plan-form')`);

  // A step of the person's own, put in at the end of the list while the round runs, and taken on by them in the same place.
  const last = `${card}.querySelector('[data-step="user-1"]')`, write = (selector: string, words: string) =>
    frame.evaluate(`(()=>{const form=${card}.querySelector('${selector}');form.querySelector('textarea').value=${JSON.stringify(words)};form.requestSubmit();})()`);
  await frame.click(`[data-coding-plan-progress="${ref.run_id}"] [data-step-add]`, 1, "center", 30_000);
  await write("[data-step-new]", "Try it on a real file");
  await frame.waitFor(`${card}.querySelectorAll('li[data-step]').length===3 && ${card}.querySelector('.mw-step-said')`, 60_000);
  assert.equal(await frame.evaluate(`${card}.querySelector('[data-step-new] textarea').value`), "");
  assert.deepEqual((await frame.evaluate<string[][]>(steps)).map(([title]) => title), ["Read the parser", "Change the parser", "Try it on a real file"]);
  await frame.evaluate(`${last}.querySelector('.coding-plan-tools button').click()`);
  // Who does it is chosen in the menu under those words: the choice that holds takes no press, so only the other one is offered.
  await frame.waitFor(`${last}.querySelector('[data-step-who="me"]')`, 60_000);
  await frame.evaluate(`${last}.querySelector('[data-step-who="me"]').click()`);
  await frame.waitFor(`${last}.querySelector('[data-step-who="session"]') && !${last}.querySelector('[data-step-who="me"]')`, 60_000);

  finish();
  assert.equal((await home.ended(ref)).phase, "completed");
  await report(true);
  // Another plan drafted in the same conversation is another plan: this one keeps its steps and its version, and is the one to go on with.
  mode = "plan";
  const second = await start("Plan something else.", "plan");
  await home.ended(second);
  await post("/plan", { run_id: second.run_id, expected_revision: plan.revision });
  await frame.waitFor(`document.querySelector('[data-run="${second.run_id}"]') && ${card}.querySelectorAll('li[data-step]').length===3`, 60_000);
  assert.match(await frame.evaluate<string>(`${card}.querySelector('.coding-plan-head').textContent`), new RegExp(`Keep quotes.*\\b${plan.revision}\\b`));
  assert.equal(await frame.evaluate(`Boolean(document.querySelector('[data-run="${ref.run_id}"] [data-coding-continue]'))`), true, "the unfinished plan can still be carried on");
});

// 115-7: what was done at any step is read where it was opened, with what is left of it first, and the person says there what they make of it.
test("a step called done with a command that failed says so first, and goes back to the AI by one press or in the person's own words", { timeout: 240_000 }, async t => {
  const failing = { name: "run-command", input: { executable: "node", argv: ["-e", "console.log('seat is taken');process.exit(3)"] } };
  const steps: (object | string)[] = [{ name: "board-plan", input: { nodes: [{ id: "cap", title: "Cap the signups" }] } }, { name: "board-open", input: { node: "cap" } },
    { name: "write", input: { path: "cap.ts", text: "export const cap = 50;\n" } }, failing, "report", "Capped at 50.", "The check still fails."];
  const { home, page, frame, start, read } = await openConversation(t, async request => {
    const step = steps.shift() ?? "Looked again.";
    if (step !== "report") return typeof step === "string" ? cogniaModelResponse(step) : cogniaScriptedResponse(step as never);
    return cogniaScriptedResponse(boardReport(JSON.stringify(request), "cap", "succeeded", "The cap is 50 now."));
  });
  decide(t, { home });
  /** What the conversation has as said by the person, as it was said. */
  const told = async () => ((await read()).body.runs as { turns: { kind: string; text: string }[] }[]).flatMap(({ turns }) => turns.flatMap(({ kind, text }) => kind === "user" ? [text] : []));
  const ref = await start("Cap the signups.", "execute");
  const ended = await home.ended(ref);
  assert.equal(ended.phase, "completed", JSON.stringify(ended.activity.map(item => [item.name, item.target, item.state, item.error_code])));
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  const record = "document.querySelector('[data-coding-record-work]')", said = `${record}.innerText.replace(/\\s+/g,' ').trim()`, judge = (act: string) => `[data-coding-record-work] [data-step-verdict=${act}]`;
  const shown = (selector: string) => frame.waitFor(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`, 60_000);
  // With no room for the column beside it, the conversation says its tasks in a line of its own.
  await page.viewport(700, 900);
  await shown("[data-coding-tasks-line] button");
  await frame.click("[data-coding-tasks-line] button", 1, "center", 30_000);
  await shown('[data-coding-record-tasks] [data-task="cap"]');
  await frame.click('[data-coding-record-tasks] [data-task="cap"]', 1, "center", 30_000);
  await shown(judge("fix"));
  assert.match(await frame.evaluate<string>(said), /^Cap the signups .*步骤已报告完成，但 node -e .* 未通过。 修改的文件 cap\.ts \+1 运行的命令 node -e .* 失败（退出码 3） seat is taken 报告内容 The cap is 50 now\. 验收 继续修复 仍然验收$/, "what is left is open to read at once");
  assert.equal(await frame.evaluate("document.querySelector('[data-coding-turns]').checkVisibility()"), false, "the record stands alone");
  // Accepted all the same, and taken back: the same step is theirs to judge again.
  await frame.click(judge("accepted"), 1, "center", 30_000);
  await shown(judge("none"));
  await frame.click(judge("none"), 1, "center", 30_000);
  await shown(judge("fix"));
  await frame.click(judge("fix"), 1, "center", 30_000);
  await frame.waitFor(`${said}.includes('已交给 AI')`, 60_000);
  await until(async () => (await told()).some(one => /「Cap the signups」：node -e [^]*未通过，请继续修复。/u.test(one)) || undefined);
  // In their own words: put away, what they wrote waits for them; Enter hands it over, once.
  const field = "document.querySelector('[data-coding-record-work] [data-step-say] textarea')", type = (words: string) => page.command("Input.insertText", { text: words });
  const press = async (key: string, windowsVirtualKeyCode: number) => { for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode }); };
  await shown(judge("say"));
  await frame.click(judge("say"), 1, "center", 30_000);
  await frame.waitFor(`document.activeElement===${field}`, 30_000);
  await type("满 50 人后\n还能报");
  await press("Escape", 27);
  await frame.waitFor(`!${field}`, 30_000);
  await frame.click(judge("say"), 1, "center", 30_000);
  await frame.waitFor(`${field}?.value==='满 50 人后\\n还能报'`, 30_000);
  await frame.click(judge("back"), 1, "center", 30_000);
  await frame.waitFor(`!${field}`, 30_000);
  await frame.click(judge("say"), 1, "center", 30_000);
  await frame.waitFor(`document.activeElement===${field}`, 30_000);
  await press("Enter", 13);
  await frame.waitFor(`!${field}&&${said}.includes('满 50 人后 还能报 已交给 AI')`, 60_000);
  await until(async () => (await told()).some(one => one.includes("「Cap the signups」：满 50 人后\n还能报")) || undefined);
  assert.equal((await told()).filter(one => one.includes("满 50 人后")).length, 1);
  assert.equal(await frame.evaluate(`Boolean(document.querySelector('dialog[open]'))`), false);
});
