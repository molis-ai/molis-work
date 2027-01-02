import assert from "node:assert/strict";
import test from "node:test";
import { boardReport } from "./fixtures/board-report.js";
import { decide, openConversation } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";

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
  assert.match(await frame.evaluate<string>(said), /^Cap the signups .*它说做完了，但 node -e .* 未通过。 改了 cap\.ts \+1 跑了 node -e .* 失败（退出码 3） seat is taken 它说 The cap is 50 now\. 你 让它接着修 仍然验收$/, "what is left is open to read at once");
  assert.equal(await frame.evaluate("document.querySelector('[data-coding-turns]').checkVisibility()"), false, "the record stands alone");
  // Accepted all the same, and taken back: the same step is theirs to judge again.
  await frame.click(judge("accepted"), 1, "center", 30_000);
  await shown(judge("none"));
  await frame.click(judge("none"), 1, "center", 30_000);
  await shown(judge("fix"));
  await frame.click(judge("fix"), 1, "center", 30_000);
  await frame.waitFor(`${said}.includes('已交给它')`, 60_000);
  await until(async () => (await told()).some(one => /「Cap the signups」：node -e [^]*未通过，接着修。/u.test(one)) || undefined);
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
  await frame.waitFor(`!${field}&&${said}.includes('满 50 人后 还能报 已交给它')`, 60_000);
  await until(async () => (await told()).some(one => one.includes("「Cap the signups」：满 50 人后\n还能报")) || undefined);
  assert.equal((await told()).filter(one => one.includes("满 50 人后")).length, 1);
  assert.equal(await frame.evaluate(`Boolean(document.querySelector('dialog[open]'))`), false);
});
