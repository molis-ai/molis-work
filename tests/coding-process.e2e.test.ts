import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import { openConversation } from "./fixtures/coding-conversation.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

// specs/conversation-execution-ui CUI-06, CUI-10, CUI-12: what a round is doing, in one line and behind it.

test("a failure stays on the round's line while the next command runs, whose last lines show among the steps the person opened", { timeout: 240_000 }, async t => {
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
  const fold = `document.querySelector('[data-run="${ref.run_id}"] > [data-coding-activity]')`, tail = `${fold}.querySelector('.coding-tool-tail:not([hidden])')`;
  await frame.waitFor(`${fold}?.querySelectorAll('.coding-tool').length===2 && ${tail}`, 60_000);
  const live = `document.querySelector('[data-run="${ref.run_id}"] .coding-live')`;
  assert.deepEqual(await frame.evaluate(`[${fold}.open, ${fold}.querySelector('.coding-process-mark').dataset.mwState, ${fold}.querySelector('[data-part=failed]').checkVisibility(), ${live}.checkVisibility(), ${live}.querySelector('[data-mw-state]').dataset.mwState]`), [false, "failed", true, true, "running"],
    "closed, the steps' line says that one did not succeed while the live line says that the next one runs");
  assert.match(await frame.evaluate<string>(`${live}.textContent`), /existsSync/, "and which");
  await frame.evaluate(`window.ring=${fold}.querySelector('.coding-process-mark');0`);
  await frame.click("[data-coding-activity] > summary", 1, "center", 30_000);
  await frame.waitFor(`${tail}.checkVisibility()`);
  const first = await frame.evaluate<string>(`${tail}.textContent`);
  assert.ok(first.split("\n").length <= 3, first);
  await frame.waitFor(`${tail}.textContent!==${JSON.stringify(first)}`, 30_000);

  await writeFile(join(home.directory, "enough"), "");
  await home.ended(ref);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await frame.waitFor(`document.querySelector('[data-run="${ref.run_id}"] .coding-run-card')`, 60_000);
  assert.deepEqual(await frame.evaluate(`[${fold}.open, ${fold}.querySelector('.coding-tool-tail:not([hidden])'), [...${fold}.querySelectorAll('.coding-tool')].map(row=>[row.tagName,row.open])]`), [true, null, [["DETAILS", false], ["DETAILS", false]]],
    "the steps the person opened stay open; the command's output is now behind its row");
  assert.equal(await frame.evaluate(`ring===${fold}.querySelector('.coding-process-mark')`), true, "the round's mark is one ring from its first step to its end");
  assert.match(await frame.evaluate<string>(`${fold}.querySelectorAll('.coding-tool-output')[1].textContent`), /case 1 ok/);

  // The browser's own find reaches a round's folded details and opens them as their chevron does.
  const more = `document.querySelector('[data-run="${ref.run_id}"] .coding-run-more')`;
  assert.equal(await frame.evaluate(`${more}.getAttribute('hidden')`), "until-found");
  await frame.evaluate(`${more}.dispatchEvent(new Event('beforematch',{bubbles:true}))`);
  assert.deepEqual(await frame.evaluate(`[${more}.hidden, document.querySelector('[data-run="${ref.run_id}"] [data-coding-run-more]').getAttribute('aria-expanded')]`), [false, "true"]);
});
