import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openConversation, TASK_COLUMN_SHOWN } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";

// 115-10: one plan, one page, beside its conversation: read, changed, sent back, run, answered and kept as a document there.

const PLAN = `[data-side-body="plugin:${CODING_PLUGIN_ID}/plan"]`;
const FILES: Record<string, string> = {
  "src/screenings.ts": `// Which shows there are.\nexport const saturday = {\n  show: "19:00",\n};\n`,
  "src/signup.tsx": `import { saturday } from "./screenings.js";\nexport const Signup = () => (\n  <SignupForm onSubmit={save} />\n);\n`,
};
const STEPS = [
  { title: "Keep the sessions in one place", acceptance: "14:00, 17:00 and 19:00 are written in this one file only.", code: [{ path: "src/screenings.ts", from: 2, to: 4, instead: `export const saturday = {\n  sessions: ["14:00", "17:00", "19:00"],\n};` }] },
  { title: "Add a session picker to the signup page", acceptance: "The confirmation names the session that was picked.", code: [{ path: "src/signup.tsx", from: 3, to: 3, instead: `  <SignupForm session={picked} onSubmit={save} />` }] },
  { title: "Handle a full session", acceptance: "Person 51 joins a queue.", code: [{ path: "src/waitlist.ts" }], questions: [{ prompt: "What happens when a session is full?", why: "Nothing in the code says.", options: [{ label: "Take a waiting list", description: "People move up in order when someone cancels.", recommended: true }, { label: "Close signup", description: "The smallest change." }] }] },
  { title: "Keep old addresses", questions: [{ prompt: "Should old addresses still open?", options: [{ label: "Yes, send them on" }, { label: "No, let them go" }] }] },
  { title: "Add tests" },
];

async function planned(t: TestContext, respond: (body: string, turn: number) => object | string | Promise<object | string>, more: Parameters<typeof openConversation>[3] = {}) {
  let handed: object[] = [], turn = 0;
  const talk = await openConversation(t, async request => {
    const body = JSON.stringify(request);
    if (handed.length) return cogniaScriptedResponse({ name: "submit-result", input: handed.shift()! });
    if (!body.includes("Confirmed plan on conversation board")) return cogniaModelResponse("It touches three files, plus tests. What happens when a session is full is yours to decide.");
    const next = await respond(body, ++turn);
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next as never);
  }, "", more);
  const { home, page, frame } = talk;
  for (const [path, text] of Object.entries(FILES)) { await mkdir(dirname(join(home.directory, path)), { recursive: true }); await writeFile(join(home.directory, path), text); }
  const shot = async (name: string) => {
    if (!process.env.MOLIS_WORK_TEST_OUTPUT) return;
    const { data } = await page.command<{ data: string }>("Page.captureScreenshot", { format: "png" });
    await writeFile(join(process.env.MOLIS_WORK_TEST_OUTPUT, `plan-${name}.png`), Buffer.from(data, "base64"));
  };
  const plan = async () => (await home.call<{ plan: any }>(home.project.project_id, `/api/plugins/${CODING_PLUGIN_ID}/sessions/${talk.id}/plan`)).body.plan;
  return { ...talk, shot, plan, hand: (...plans: object[]) => { handed = plans; },
    async write(task: string) { const ref = await talk.start(task, "plan"); await home.ended(ref); await frame.waitFor(`document.querySelector('[data-run="${ref.run_id}"] [data-coding-plan-open]')?.checkVisibility()`, 60_000); return ref; },
    async beside() { await page.wait(`document.querySelector(${JSON.stringify(PLAN)})?.checkVisibility() === true`, { timeoutMs: 30_000 }); const side = await talk.column(PLAN); await side.waitFor("document.querySelector('.coding-plan-page')", 30_000); return side; } };
}

test("a plan is read and changed beside its conversation, and sent back with what was written on it", { timeout: 240_000 }, async t => {
  const { home, page, frame, shot, plan, hand, write, beside } = await planned(t, () => "unused");
  hand({ title: "Let people pick a session", summary: "The signup page only knows the 19:00 show. After this, people can pick any of three.", steps: STEPS });
  const first = await write("Let people pick a session on the signup page.");
  await frame.waitFor(`document.querySelector('.coding-plan-way').innerText.includes('5 步，2 处要你定')`, 30_000);
  await shot("1-written");
  await frame.click(`[data-run="${first.run_id}"] [data-coding-plan-open]`, 1, "center", 30_000);
  const side = await beside();
  await shot("2-beside");
  assert.equal(await page.evaluate("Number(document.querySelector('.side-panel-divider').getAttribute('aria-valuenow'))"), 720, "half the window");
  const titles = "[...document.querySelectorAll('.coding-plan-title b')].map(one => one.textContent)";
  assert.deepEqual(await side.evaluate(titles), STEPS.map(step => step.title));

  // What stands there now is read from the file, beside what the AI would make of it.
  await side.click('[data-plan-step="step-1"] .coding-plan-title', 1, "center", 30_000);
  await side.waitFor("document.querySelector('.coding-plan-code [data-kind=delete]')?.textContent.includes('19:00')", 30_000);
  assert.deepEqual(await side.evaluate("[...document.querySelectorAll('.coding-plan-code code > span')].map(one => one.dataset.kind)"), ["equal", "delete", "insert", "equal"]);
  await shot("3-open");

  // Each change is kept as it is made, with no press to save it; what is typed stays typed while the page is drawn anew.
  const type = (words: string) => page.command("Input.insertText", { text: words }), key = async (key: string, windowsVirtualKeyCode: number, modifiers = 0) => { for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode, modifiers }); };
  await side.click('[data-plan-step="step-3"] .coding-plan-title', 1, "center", 30_000);
  await side.click('[data-plan-field="note:step-3"]', 1, "center", 30_000);
  await type("Don't text people yet.");
  await side.waitFor("document.querySelector('.coding-plan-foot [data-plan=revise]')", 10_000);
  assert.equal(await side.evaluate("document.activeElement.value"), "Don't text people yet.");
  await until(async () => (await plan()).content.steps[2].note === "Don't text people yet." || undefined);
  await side.click('[data-plan-skip="step-5"]', 1, "center", 30_000);
  await side.click('[data-plan-step="step-3"] [data-plan=name]', 1, "center", 30_000);
  await page.command("Input.insertText", { text: "When a session is full" });
  await key("Enter", 13);
  await side.waitFor(`${titles}[2] === 'When a session is full'`, 10_000);
  await key("ArrowUp", 38, 1);
  await side.waitFor(`${titles}[1] === 'When a session is full'`, 10_000);
  assert.equal(await side.evaluate("document.activeElement.textContent.startsWith('When a session is full')"), true, "the keyboard goes with the step");
  await side.click("[data-plan=add]", 1, "center", 30_000);
  await type("Try it on a phone"); await key("Enter", 13);
  await side.click('[data-plan-pick="ask-1"][value="1"]', 1, "center", 30_000);
  await until(async () => (await plan()).content.steps.flatMap((step: any) => step.questions ?? [])[0].answer?.option === 1 || undefined);
  await frame.waitFor(`document.querySelector('.coding-plan-way').innerText.includes('5 步，1 处要你定')`, 30_000);
  await shot("4-changed");
  const kept = (await plan()).content;
  assert.deepEqual(kept.steps.map((step: any) => [step.id, step.title, step.skipped ?? false]), [["step-1", STEPS[0]!.title, false], ["step-3", "When a session is full", false], ["step-2", STEPS[1]!.title, false], ["step-4", STEPS[3]!.title, false], ["step-5", "Add tests", true], ["step-6", "Try it on a phone", false]]);

  // Sent back, the AI starts from the plan as the person left it, and says what it did with each note.
  hand({ title: "Let people pick a session", summary: "As before, and nobody is texted.", steps: [{ id: "step-1", ...STEPS[0]! }, { id: "step-3", title: "When a session is full", acceptance: "Person 51 joins a queue. No text is sent.", reply: "No texts are sent. The list shows in the signup table.", questions: [{ id: "ask-1", ...STEPS[2]!.questions![0]! }] },
    { id: "step-2", ...STEPS[1]! }, { id: "step-5", title: "Add tests" }, { id: "step-6", title: "Try it on a phone" }] });
  // What was only just typed goes along with the press.
  await side.click('[data-plan-field="note:step-3"]', 1, "center", 30_000);
  await key("End", 35);
  await type(" Later, perhaps.");
  await side.click("[data-plan=revise]", 1, "center", 30_000);
  await side.waitFor("document.querySelector('.coding-plan-reply')", 60_000);
  await shot("5-revised");
  const page5 = await side.evaluate<string>("document.querySelector('.coding-plan-page').innerText");
  for (const part of ["改了第 2 步", "Keep old addresses", "No texts are sent.", "Don't text people yet. Later, perhaps."]) assert.ok(page5.includes(part), `${part}\n${page5}`);
  const asked = (await home.call<{ runs: any[] }>(home.project.project_id, `/api/plugins/${CODING_PLUGIN_ID}/sessions/${(await plan()).source.session_id}`)).body.runs.at(-1);
  assert.equal(asked.round.request, "按批注修改计划。\n第 2 步：Don't text people yet. Later, perhaps.");
  assert.deepEqual((await plan()).content.steps.map((step: any) => [step.id, step.skipped ?? false]), [["step-1", false], ["step-3", false], ["step-2", false], ["step-5", true], ["step-6", false]]);

  // The code changed since: the page says at which step, and stops nothing.
  await writeFile(join(home.directory, "src/signup.tsx"), FILES["src/signup.tsx"]!.replace("onSubmit={save}", "onSubmit={store}"));
  await page.evaluate(`document.querySelector(${JSON.stringify(PLAN)}).closest('[data-side-block]').querySelector('[data-side-close]').click()`);
  await frame.click(`[data-run="${(await plan()).source.run_id}"] [data-coding-plan-open]`, 1, "center", 30_000);
  const again = await beside();
  await again.waitFor("document.querySelector('.coding-plan-standing [data-plan=again]') && document.querySelector('.coding-plan-standing').innerText.includes('src/signup.tsx')", 30_000);
  assert.equal(await again.evaluate("document.querySelector('[data-plan=run]').disabled"), false);
  await shot("6-moved");
  // The plan written before it is there to read, and nothing more.
  await frame.click(`[data-run="${first.run_id}"] [data-coding-plan-open]`, 1, "center", 30_000);
  await again.waitFor("document.querySelector('.coding-plan-page').dataset.stand === 'past'", 30_000);
  assert.deepEqual([await again.evaluate(titles), await again.evaluate("document.querySelectorAll('.coding-plan-page :is(input,textarea,footer)').length")], [STEPS.map(step => step.title), 0]);
});

test("a plan runs by one press, asks where only the person can answer, goes on by itself once they have, and can be kept as a document", { timeout: 240_000 }, async t => {
  const { page, frame, shot, plan, hand, write, beside, at } = await planned(t, (body, turn) => {
    const { board, prefix } = { board: /Confirmed plan on conversation board (\S+?):/.exec(body)![1]!, prefix: /cells (plan-\d+)\./.exec(body)![1]! }, version = Number([...body.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] ?? 1);
    const open = (id: string) => ({ name: "board-open", input: { node: `${prefix}.${id}` } }), done = (id: string, note: string) => ({ name: "board-report", input: { board, node: `${prefix}.${id}`, state: "succeeded", note, version } });
    return [open("step-1"), done("step-1", "Three sessions in one file."), "The next step needs your answer.", open("step-2"), done("step-2", "Old addresses are sent on."), open("user-1"), done("user-1", "It opens on a phone."), "All done."][turn - 1] ?? "Done.";
  }, { plugins: [builtinPluginUuid("coding"), builtinPluginUuid("pages")] });
  hand({ title: "Replace the poster page", summary: "Written in 2019 and touched by one person.", steps: [STEPS[0]!, STEPS[3]!] });
  const first = await write("Replace the old poster page.");
  await frame.click(`[data-run="${first.run_id}"] [data-coding-plan-open]`, 1, "center", 30_000);
  const side = await beside();
  assert.match(await side.evaluate<string>("document.querySelector('.coding-plan-foot').innerText"), /做到第 2 步会停下来问你/u);
  await side.click("[data-plan=run]", 1, "center", 30_000);
  await side.waitFor("document.querySelector('.coding-plan-page')?.dataset.stand === 'stopped'", 60_000);
  await frame.waitFor(`document.querySelector('[data-coding-plan-open="${(await plan()).run_id}"]')?.checkVisibility()`, 30_000);
  await shot("7-asks");
  const told = await frame.evaluate<string>("document.body.innerText");
  assert.ok(told.includes("计划等你决定") && !told.includes("继续计划"), "until it is answered there is nothing to go on with");
  assert.match(await side.evaluate<string>("document.querySelector('.coding-plan-foot').innerText"), /停在第 2 步/u);
  assert.equal(await page.evaluate(TASK_COLUMN_SHOWN), false, "the tasks do not push the plan aside");
  // While it stands still, what is still to come can be changed: a step the person adds goes last.
  await side.click("[data-plan=add]", 1, "center", 30_000);
  await page.command("Input.insertText", { text: "Try it on a phone" });
  for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await side.waitFor("document.querySelector('[data-plan-step=\"user-1\"] .coding-plan-title')?.textContent.startsWith('Try it on a phone')", 30_000);
  await side.click('[data-plan-pick="ask-1"][value="0"]', 1, "center", 30_000);
  await side.click("[data-plan=settle]", 1, "center", 30_000);
  await side.waitFor("document.querySelector('.coding-plan-page')?.dataset.stand === 'done'", 60_000);
  await shot("8-done");
  assert.match(await side.evaluate<string>(`document.querySelector('[data-plan-step="step-2"]').innerText`), /Should old addresses still open\?\s+Yes, send them on$/u, "what they chose, in no other words");

  await side.click("[data-plan=save-document]", 1, "center", 30_000);
  await side.waitFor("document.querySelector('[data-plan=open-document]') && !document.querySelector('[data-plan=save-document]')", 60_000);
  await shot("9-saved");
  await side.click("[data-plan=open-document]", 1, "center", 30_000);
  await page.wait(`document.querySelector('[data-plugin-stage]')?.innerText !== undefined && !document.querySelector(${JSON.stringify(PLAN)})?.checkVisibility()`, { timeoutMs: 30_000 });
  const document = await at(`[data-work-surface="${builtinPluginUuid("pages")}"]`);
  await document.waitFor("document.body.innerText.includes('Should old addresses still open?')", 30_000);
  const kept = await document.evaluate<string>("document.body.innerText");
  for (const part of ["Replace the poster page", "Yes, send them on", "Keep the sessions in one place", "src/screenings.ts"]) assert.ok(kept.includes(part), `${part}\n${kept}`);
  assert.ok(!kept.includes("sessions: ["), "no code goes along");
  await shot("10-document");
});

test("an answer that only shows what a plan looks like is no plan", { timeout: 120_000 }, async t => {
  const { home, frame, start, plan } = await planned(t, () => "unused");
  const ref = await start("Show me a plan as an example.", "plan");
  await home.ended(ref);
  await frame.waitFor(`document.querySelector('[data-run="${ref.run_id}"] .coding-plan-way p')?.checkVisibility()`, 60_000);
  assert.deepEqual([await plan(), await frame.evaluate("document.querySelectorAll('[data-coding-plan-open]').length")], [null, 0]);
});

test("a plan run long ago still says how far it got and opens what was done at a step; where there is no room beside the conversation it has a tab there", { timeout: 240_000 }, async t => {
  const talk = await planned(t, (body, turn) => {
    const at = { board: /Confirmed plan on conversation board (\S+?):/.exec(body)![1]!, node: `${/cells (plan-\d+)\./.exec(body)![1]!}.step-1`, version: Number([...body.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] ?? 1) };
    return turn === 1 ? { name: "board-open", input: { node: at.node } } : turn === 2 ? { name: "board-report", input: { ...at, state: "succeeded", note: "Three sessions in one file." } } : "Done.";
  }), { home, page, frame, id, start, another, open, shot, hand, write, beside } = talk;
  hand({ title: "Keep the sessions", summary: "All three in one file.", steps: [STEPS[0]!] });
  const first = await write("Keep the sessions in one place.");
  await frame.click(`[data-run="${first.run_id}"] [data-coding-plan-open]`, 1, "center", 30_000);
  let side = await beside();
  await side.click("[data-plan=run]", 1, "center", 30_000);
  await side.waitFor("document.querySelector('.coding-plan-page')?.dataset.stand === 'done'", 60_000);
  await page.evaluate(`document.querySelector(${JSON.stringify(PLAN)}).closest('[data-side-block]').querySelector('[data-side-close]').click()`);
  const other = await another("Another one");
  for (let round = 0; round < 7; round++) await home.ended(await start("And note this.", "discuss"));
  for (const session of [other, id]) await open(session);
  await frame.waitFor("document.querySelector('[data-coding-turns] > [data-coding-earlier]')", 30_000);
  // Opened by its own tool, with the round that ran it not on the page.
  await page.evaluate(`document.querySelector('[data-side-tool="plugin:${CODING_PLUGIN_ID}/plan"]').click()`);
  side = await beside();
  await side.waitFor("document.querySelector('.coding-plan-page').dataset.stand === 'done'", 30_000);
  await side.click('[data-plan-step="step-1"] .coding-plan-title', 1, "center", 30_000);
  await frame.waitFor("document.querySelector('[data-coding-record-work]')?.checkVisibility() && document.body.innerText.includes('Three sessions in one file.')", 30_000);
  await shot("11-record");

  await page.evaluate(`document.querySelector(${JSON.stringify(PLAN)}).closest('[data-side-block]').querySelector('[data-side-close]').click()`);
  await frame.evaluate("document.querySelector('[data-coding-records] [data-record-tab=\"\"]')?.click()");
  await page.viewport(390, 844);
  await frame.waitFor("innerWidth < 500", 30_000);
  const way = `[data-run="${first.run_id}"] [data-coding-plan-open]`;
  await frame.waitFor(`document.querySelector('${way}')`, 30_000);
  await frame.click(way, 1, "center", 30_000);
  await frame.waitFor("document.querySelector('[data-coding-record-plan] .coding-plan-page')?.checkVisibility()", 30_000);
  await shot("12-narrow");
  assert.equal(await frame.evaluate("document.querySelector('[data-coding-record-plan]').scrollWidth <= document.querySelector('[data-coding-record-plan]').clientWidth"), true);
  // Room again: it stands beside the conversation once more.
  await page.viewport(1440, 900);
  await page.wait(`document.querySelector(${JSON.stringify(PLAN)})?.checkVisibility() === true`, { timeoutMs: 30_000 });
  await frame.waitFor("!document.querySelector('[data-coding-record-plan]')?.checkVisibility()", 30_000);
});

test("what the person writes is never lost on the way, and a plan that stands still says so only where it does", { timeout: 240_000 }, async t => {
  const working = Promise.withResolvers<void>(), over = Promise.withResolvers<void>();
  t.after(() => over.resolve());
  const { page, frame, id, another, open, shot, plan, hand, write, beside, read, post } = await planned(t, async (body, turn) => {
    if (turn === 2) { working.resolve(); await over.promise; }
    const at = (step: string) => ({ board: /Confirmed plan on conversation board (\S+?):/.exec(body)![1]!, node: `${/cells (plan-\d+)\./.exec(body)![1]!}.${step}`, version: Number([...body.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] ?? 1) });
    const take = (step: string) => ({ name: "board-open", input: { node: at(step).node } }), done = (step: string) => ({ name: "board-report", input: { ...at(step), state: "succeeded", note: "Done." } });
    return [take("step-1"), "Cut off.", take("step-1"), done("step-1"), take("step-3"), done("step-3"), "All done."][turn - 1] ?? "Done.";
  });
  const type = (words: string) => page.command("Input.insertText", { text: words });
  const press = async (key: string, windowsVirtualKeyCode: number, more = {}) => { for (const type of ["keyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode, ...(type === "keyDown" ? more : {}) }); };
  hand({ title: "Replace the poster page", summary: "Written in 2019 and touched by one person.", steps: [STEPS[0]!, STEPS[3]!, STEPS[4]!] });
  const first = await write("Replace the old poster page.");
  await frame.click(`[data-run="${first.run_id}"] [data-coding-plan-open]`, 1, "center", 30_000);
  const side = await beside();

  // The server cannot be reached for a while: the words stay where they were typed, and nothing is started without them.
  const through = `document.querySelector(${JSON.stringify(PLAN + " iframe")}).contentWindow`;
  await page.evaluate(`(()=>{const page=${through},real=page.fetch;page.back=()=>{page.fetch=real;};page.fetch=(input,init)=>/\\/plan$/.test(new URL(String(input?.url??input),location.href).pathname)&&(init?.method??input?.method)==='POST'?Promise.reject(new TypeError('offline')):real.call(page,input,init);})()`);
  await side.click('[data-plan-step="step-1"] .coding-plan-title', 1, "center", 30_000);
  await side.click('[data-plan-field="note:step-1"]', 1, "center", 30_000);
  await type("Leave the changelog alone.");
  await side.waitFor("document.querySelector('.coding-plan-foot [data-plan=revise]')", 10_000);
  await side.click("[data-plan=revise]", 1, "center", 30_000);
  await side.waitFor("!document.querySelector('.coding-plan-page[aria-busy]')", 30_000);
  assert.equal(await side.evaluate(`document.querySelector('[data-plan-field="note:step-1"]').value`), "Leave the changelog alone.");
  assert.deepEqual([(await plan()).content.steps[0].note, (await read()).body.runs.length], [undefined, 1]);
  await page.evaluate(through + ".back()");
  await side.click('[data-plan-field="note:step-1"]', 1, "center", 30_000);
  await type(" Please.");
  await until(async () => (await plan()).content.steps[0].note === "Leave the changelog alone. Please." || undefined);
  // An answer of their own that is taken back is taken back where it counts.
  await side.click('[data-plan-pick="ask-1"][value="own"]', 1, "center", 30_000);
  await type("Ask me later");
  await until(async () => (await plan()).content.steps[1].questions[0].answer?.words === "Ask me later" || undefined);
  await side.evaluate("(()=>{const field=document.querySelector('[data-plan-field=\"own:ask-1\"]');field.focus();field.select();})()");
  await press("Backspace", 8);
  await until(async () => (await plan()).content.steps[1].questions[0].answer === undefined || undefined);

  // Started from the keyboard, which is not left nowhere.
  await side.evaluate("document.querySelector('[data-plan=run]').focus()");
  await press("Enter", 13, { text: "\r" });
  await working.promise;
  await side.waitFor("document.querySelector('.coding-plan-page')?.dataset.stand === 'running'", 60_000);
  await post("/control", { run_id: (await plan()).run_id, kind: "stop" });
  over.resolve();
  await side.waitFor("document.querySelector('.coding-plan-page')?.dataset.stand === 'stopped'", 60_000);
  assert.equal(await side.evaluate("document.activeElement !== document.body"), true);
  // It stands at the first step, not at the question of the second.
  await side.waitFor("document.querySelector('.coding-plan-foot [data-plan=go-on]')", 30_000);
  assert.equal(await side.evaluate(`document.querySelector('[data-plan-step="step-2"] .coding-plan-tag').textContent`), "");

  // What is being written for a step is there when they come back from another conversation.
  await side.click('[data-plan-step="step-3"] .coding-plan-title', 1, "center", 30_000);
  await side.click('[data-plan-field="say:step-3"]', 1, "center", 30_000);
  await type("Only the signup page");
  const other = await another("Another one");
  await open(other);
  await side.waitFor("!document.querySelector('.coding-plan-page')", 30_000);
  await open(id);
  await side.waitFor(`document.querySelector('[data-plan-field="say:step-3"]')?.value === 'Only the signup page'`, 30_000);

  // In other words, a step keeps its question; left out, it takes it along, and the plan comes to its end.
  await side.click('[data-plan-step="step-2"] .coding-plan-title', 1, "center", 30_000);
  await side.click('[data-plan-step="step-2"] [data-plan=name]', 1, "center", 30_000);
  await type("Old addresses");
  await press("Enter", 13);
  const reworded = `[...document.querySelectorAll('[data-plan-step]')].find(one => one.querySelector('b')?.textContent === 'Old addresses')`;
  await side.waitFor(`${reworded}?.querySelector('[data-plan-ask="ask-1"]')`, 30_000);
  assert.deepEqual(await side.evaluate("[...document.querySelectorAll('.coding-plan-title b')].map(one => one.textContent)"), [STEPS[0]!.title, "Old addresses", "Add tests"]);
  const renamed = await side.evaluate<string>(`${reworded}.dataset.planStep`);
  await shot("13-reworded");
  if (!await side.evaluate(`Boolean(document.querySelector('[data-plan-step="${renamed}"] [data-plan=skip]'))`)) await side.click(`[data-plan-step="${renamed}"] .coding-plan-title`, 1, "center", 30_000);
  await side.click(`[data-plan-step="${renamed}"] [data-plan=skip]:enabled`, 1, "center", 30_000);
  await side.waitFor("!document.querySelector('[data-plan-ask]')", 30_000);
  await side.click("[data-plan=go-on]:enabled", 1, "center", 30_000);
  await side.waitFor("document.querySelector('.coding-plan-page')?.dataset.stand === 'done'", 60_000);
  await shot("14-left-out");
  assert.match(await side.evaluate<string>("document.querySelector('.coding-plan-standing').innerText"), /有 1 步没做/u);
});
