import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { openConversation } from "./fixtures/coding-conversation.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

// specs/conversation-execution-ui CUI-06, CUI-10, CUI-12: what a round is doing, in one line and behind it.

test("what did not pass stays on the round's line while the next command runs, whose last lines show under it, and the opened line stays open to the end", { timeout: 240_000 }, async t => {
  const node = (code: string) => ({ name: "run-command", input: { executable: "node", argv: ["-e", code] } });
  const steps = [
    cogniaScriptedResponse(node("console.error('expiry: expected 7 days');process.exit(1)")),
    cogniaScriptedResponse(node("const fs=require('node:fs');let at=0;const timer=setInterval(()=>{console.log('case '+(++at)+' ok');if(fs.existsSync('enough'))clearInterval(timer);},150)")),
    cogniaScriptedResponse(undefined, "第一次检查没过，后一条跑完了。"),
  ];
  const { home, page, frame, start } = await openConversation(t, () => steps.length > 1 ? steps.shift()! : steps[0]!);
  // The person lets both commands run.
  const reviews = ensureSystemAgentService(home.host, home.home).agentHost.reviews, decided = new Set<string>();
  const approving = setInterval(() => { for (const review of reviews.list(home.project.project_id, "pending")) if (!decided.has(review.review_id)) {
    decided.add(review.review_id); void reviews.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "web-user" }); } }, 50);
  t.after(() => clearInterval(approving));
  const ref = await start("跑两条检查。", "execute");
  const line = `document.querySelector('[data-run="${ref.run_id}"] > [data-coding-process]')`, fold = `${line}.querySelector('details')`, tail = `${line}.querySelector('.mw-process > .mw-process__tail')`;
  await frame.waitFor(`${line}?.querySelectorAll('.mw-process__step:not([data-reading-key=prep])').length===2 && ${tail} && ${line}.querySelector('time')?.textContent`, 60_000);
  const [words, open, mark, time] = await frame.evaluate<[string, boolean, string, string]>(`[${line}.querySelector('.mw-process__words').textContent, ${fold}.open, ${line}.querySelector('.mw-process__line .mw-state-ring').dataset.mwState, ${line}.querySelector('time').textContent]`);
  assert.match(words, /existsSync/, "closed, the line says which command runs"); assert.match(words, /1 项未通过/, "and beside it that one already did not pass (CUI-10)");
  assert.deepEqual([open, mark], [false, "running"]); assert.match(time, /秒/, "and for how long");
  // The last lines of the running command show while the line is closed, and move on.
  const first = await frame.evaluate<string>(`${tail}.textContent`);
  assert.ok(first.split("\n").length <= 3, first);
  await frame.waitFor(`${tail}?.textContent!==${JSON.stringify(first)}`, 30_000);
  await frame.evaluate(`window.line=${line}.querySelector('.mw-process');0`);
  await frame.click("[data-coding-process] summary", 1, "center", 30_000);
  await frame.waitFor(`${fold}.open`);

  await writeFile(join(home.directory, "enough"), "");
  await home.ended(ref);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await frame.waitFor(`document.querySelector('[data-run="${ref.run_id}"]:not([data-live])')`, 60_000);
  assert.deepEqual(await frame.evaluate(`[${fold}.open, ${tail}, line===${line}.querySelector('.mw-process'), ${line}.querySelector('.mw-process').dataset.state]`), [true, null, true, "ended"],
    "the steps the person opened stay open, on the line that was there from the first step");
  assert.match(await frame.evaluate<string>(`${line}.querySelector('.mw-process__text').textContent`), /^运行 2 条命令，1 项未通过$/);
  assert.match(await frame.evaluate<string>(`${line}.querySelectorAll('.coding-step-output')[1].textContent`), /case 1 ok/, "the command's output is behind its step");
  // Nothing was changed, so what did not pass is said by the line alone (decision ②), and nothing stands under the answer.
  assert.equal(await frame.evaluate(`document.querySelector('[data-run="${ref.run_id}"] > [data-coding-after]').hidden`), true);
});
