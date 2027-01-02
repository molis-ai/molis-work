import { pageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { CODING_PLUGIN_ID, SESSION_PAGE, SESSION_WINDOW } from "@molis-ai/molis-work-plugin-coding";
import { CODING_BOX } from "./fixtures/coding-composer.js";
import { decide, openConversation } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

/**
 * 134-5 (specs/conversation-execution-ui, CUI-25 to CUI-29): a Coding round read on the real page, from a real Host, workspace and repository. Only the
 * model's answers are scripted; what the conversation says of a round comes from the round's own records.
 */
const exec = promisify(execFile), EVIDENCE = process.env.MOLIS_TURN_SHOTS;
type Conversation = Awaited<ReturnType<typeof openConversation>>;
async function shot({ page }: Pick<Conversation, "page">, name: string) {
  if (!EVIDENCE) return;
  await mkdir(EVIDENCE, { recursive: true });
  const image = await page.command<{ data: string }>("Page.captureScreenshot", { format: "png" });
  await writeFile(join(EVIDENCE, name + ".png"), Buffer.from(image.data, "base64"));
}
const node = (code: string) => ({ name: "run-command", input: { executable: "node", argv: ["-e", code] } });
const run = (executable: string, ...argv: string[]) => ({ name: "run-command", input: { executable, argv } });

const back = ({ page }: Pick<Conversation, "page">) => page.evaluate("window.dispatchEvent(new Event('focus'))");
async function writesOf({ home, id }: Conversation, run: string) {
  const result = await home.call<{ change: { files: { path: string; review: { review_id: string; execution: string } }[] } }>(
    home.project.project_id, "/api/plugins/" + CODING_PLUGIN_ID + "/sessions/" + id + "/runs/" + run + "/changeset");
  assert.equal(result.status, 200);
  return result.body.change.files;
}
/** How far the page around the conversation could be, or has been, scrolled away. */
const STILL = "(()=>{const page=document.querySelector('[data-coding-workbench]');return [Math.max(document.body.scrollTop,page.scrollTop),Math.max(0,document.body.scrollHeight-document.body.clientHeight-1,page.scrollHeight-page.clientHeight-1)]})()";
const words = (selector: string) => `document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/g,' ').trim() ?? null`;

test("one round: what it did in a line, then its answer, its files, the commit, its checks; each opens in place and leads back", { timeout: 300_000 }, async t => {
  const steps = [
    cogniaScriptedResponse(node("process.exit(1)")),
    cogniaScriptedResponse({ name: "write", input: { path: "draft-store.ts", text: "export const keep = 1;\nexport const drop = 2;\n" } }),
    cogniaScriptedResponse({ name: "write", input: { path: "composer.ts", text: "export const send = true;\n" } }),
    cogniaScriptedResponse(node("console.log('E2 one failing');process.exit(2)")),
    cogniaScriptedResponse(node("console.log('all green')")),
    cogniaScriptedResponse(run("git", "push", "origin", "main")),
    cogniaModelResponse("草稿丢失修好了：切换会话前先存下没发出的字。全部检查都通过了。推送没有执行。"),
  ];
  let where = "", committed = false;
  const git = (...args: string[]) => exec("git", args, { cwd: where });
  const conversation = await openConversation(t, async () => {
    // A command in the sandbox cannot write to the repository: whoever commits while the round runs does it from outside, as the person does here.
    const next = steps.length > 1 ? steps.shift()! : steps[0]!;
    if (steps.length === 1 && !committed) { committed = true; await git("add", "-A"); await git("commit", "-m", "切换会话时保住草稿"); }
    return next.clone();
  }), { home, page, frame, start } = conversation;
  where = home.directory;
  await git("init", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  await writeFile(join(home.directory, "README.md"), "# base\n"); await git("add", "."); await git("commit", "-m", "base");
  decide(t, conversation, "push");
  const picks = [];
  for (const [path, text] of [["说明.md", "草稿要保住。\n"], ["附录.md", "附录。\n"]] as const) {
    await writeFile(join(home.directory, path), text);
    picks.push({ ref: { subject: { kind: "workspace_file", id: `${home.workspaceId}:${path}` }, pin: { mode: "current", read_revision: createHash("sha256").update(text).digest("hex") } }, title: path });
  }
  const ref = await start("修一下切换会话丢草稿的问题，然后提交、推送。", "execute", { materials: picks });
  const ended = await home.ended(ref);
  assert.equal(ended.phase, "completed", JSON.stringify(ended.activity.map(item => [item.name, item.target, item.state, item.error_code])));
  await back(conversation);
  const at = `[data-run="${ref.run_id}"]`, within = (selector: string) => `${at} ${selector}`;
  await frame.waitFor(`document.querySelectorAll('${within("[data-coding-after] .mw-turn-end__fact")}').length >= 3`, 60_000).catch(async error => {
    throw new Error(await frame.evaluate<string>(words(at)) + JSON.stringify(ended.activity.map(item => [item.name, item.target, item.state, item.command_end, item.error_code, item.output?.slice(-300)])), { cause: error });
  });
  const each = (selector: string) => frame.evaluate<string[]>(`[...document.querySelectorAll('${within("[data-coding-after] " + selector)}')].map(node=>node.innerText.replace(/\\s+/g,' ').trim())`);

  // How many lines is read once the round is over, and said when it is known.
  await frame.waitFor(`document.querySelector('${within("[data-coding-after] .mw-turn-end__fact")}').innerText.includes('+3')`, 30_000);

  // CUI-28, decision ②: the look before the change is only counted; what ran after it is told of, and the refusal is the person's own.
  const line = await frame.evaluate<string>(words(within(".mw-process__line")));
  assert.match(line, /运行 \d+ 条命令，评审过，1 项未通过/); assert.match(line, /已拒绝「.*git push.*」，未执行/);
  // 115-7: what is left stands out, with one thing to press; the rest is one line of words. Decision ③: nobody is said to have made the commit.
  assert.equal((await each(".mw-turn-end__item")).length, 1); assert.match((await each(".mw-turn-end__item"))[0]!, /未通过 退出码 2$/);
  assert.deepEqual(await each(".mw-turn-end__act"), ["让它接着修"]);
  const facts = await each(".mw-turn-end__fact");
  assert.deepEqual(facts.slice(0, 2), ["2 个文件 +3", "本轮新增 1 个提交"]); assert.match(facts.slice(2).join(" "), / 通过/);
  assert.equal(await frame.evaluate(`document.querySelectorAll('${within(".mw-unsettled")}').length`), 0);
  // CUI-25: what the model was sent beside the words is not in the conversation; what the person attached is, by name.
  const said = await frame.evaluate<string>(words(at));
  assert.doesNotMatch(said, /Untrusted context|run-command|EFFECT_|call-/);
  assert.deepEqual(await frame.evaluate(`[...document.querySelectorAll('${within(".coding-given__item")}')].map(item=>[item.querySelector("span").textContent,item.querySelector("[data-coding-use]")?.textContent])`), [["说明.md", "全文带入"], ["附录.md", "全文带入"]], "each by name, with what became of it now that the round is over");
  // The host's empty memory slot passes checkVisibility() even when it occupies no space.
  const visibleRows = await frame.evaluate<string[]>(`[...document.querySelector('${at}').children]
    .filter(node => node.checkVisibility() && node.getBoundingClientRect().height > 0)
    .map(node => node.dataset.kind ?? Object.keys(node.dataset)[0])`);
  assert.deepEqual(visibleRows, ["user", "codingGiven", "codingProcess", "assistant", "codingAfter", "codingForkLine"], "top to bottom; only its last answer stands there (115-7)");
  await shot(conversation, "round-1440");

  // It was told of the command as it was about to end: that, and what it had said by then, is read among its steps, and its reply is not put away.
  await frame.click(within(".mw-process__line"), 1, "center", 30_000);
  assert.match(await frame.evaluate<string>(words(within("[data-reading-key^=reminded]"))), /已提醒 AI 处理：.*没有成功 它当时怎么说/);
  await frame.click(within("[data-reading-key^=reminded] summary"), 1, "center", 30_000);
  assert.match(await frame.evaluate<string>(words(within("[data-reading-key^=reminded]"))), /全部检查都通过了。/);
  await shot(conversation, "round-process");
  await frame.click(within(".mw-process__line"), 1, "center", 30_000);
  assert.equal(await frame.evaluate(`document.querySelectorAll('${within("[data-reading-original]")}').length`), 0);

  const output = within("[data-made-changes^='behind:check:']");
  await frame.click(output, 1, "center", 30_000);
  await frame.waitFor(`document.querySelector('${within(".mw-did__behind:not([hidden]) pre")}')?.innerText.includes('E2 one failing')`, 30_000);
  await frame.click(output, 1, "center", 30_000);

  // Each file opens under its own row, the focus stays on what was pressed, and pressed again it closes.
  const files = within("[data-made-changes^='behind:made:']"), file = within("[data-coding-file='draft-store.ts']"), diff = `document.querySelector('${within(".mw-did [data-coding-file] + .mw-did__behind:not([hidden])")}')?.innerText.includes('export const keep = 1;')`;
  await frame.click(files, 1, "center", 30_000);
  assert.deepEqual(await each(".mw-did__row[data-coding-file]"), ["draft-store.ts +2", "composer.ts +1"]);
  await frame.click(file, 1, "center", 30_000);
  await frame.waitFor(diff, 30_000);
  assert.deepEqual(await frame.evaluate(`[document.activeElement===document.querySelector(${JSON.stringify(file)}), document.querySelector(${JSON.stringify(file)}).getAttribute('aria-expanded')]`), [true, "true"]);
  await back(conversation);
  await frame.evaluate("new Promise(resolve => setTimeout(() => resolve(true), 400))");
  assert.equal(await frame.evaluate(diff), true, "a read of the session leaves what is being read");
  await shot(conversation, "round-changes");
  await frame.click(file, 1, "center", 30_000);
  assert.notEqual(await frame.evaluate(diff), true);
  // Another word of the line takes the place of the one that is open.
  await frame.click(within("[data-made-changes^='behind:commits:']"), 1, "center", 30_000);
  assert.match(await frame.evaluate<string>(words(within(".coding-round-commits"))), /^[0-9a-f]{7} 切换会话时保住草稿$/);
  assert.deepEqual(await frame.evaluate(`[...document.querySelectorAll('${within(".mw-turn-end__fact[aria-expanded=true]")}')].map(node=>node.innerText)`), ["本轮新增 1 个提交"]);

  // What else can be done with the files is behind them; the full comparison comes back to the same place.
  await frame.click(files, 1, "center", 30_000);
  const more = within("[data-coding-round-more]");
  await frame.click(more, 1, "center", 30_000);
  await frame.waitFor("document.querySelector('#coding-round-menu').matches(':popover-open')", 30_000);
  assert.match(await frame.evaluate<string>(words("#coding-round-menu")), /并排查看全部改动.*去提交.*执行报告.*回到改动之前/);
  const top = await frame.evaluate<number>(`Math.round(document.querySelector('${more}').getBoundingClientRect().top)`);
  await frame.click("#coding-round-menu [data-coding-change-open]", 1, "center", 30_000);
  await frame.waitFor("document.querySelector('[data-coding-change-reader]')?.checkVisibility() && document.querySelector('[data-coding-change-reader]').innerText.includes('draft-store.ts')", 30_000);
  await frame.click("[data-coding-change-close]", 1, "center", 30_000);
  await frame.waitFor(`document.querySelector('${more}').checkVisibility()`, 30_000);
  assert.ok(Math.abs(await frame.evaluate<number>(`Math.round(document.querySelector('${more}').getBoundingClientRect().top)`) - top) <= 2, "the round is where the person left it");

  // The report judges the round as the page does, and closing it returns keyboard focus to the round menu button that opened it.
  await frame.evaluate(`document.querySelector('${more}').click()`);
  await frame.click("#coding-round-menu [data-coding-report-open]", 1, "center", 30_000);
  await frame.waitFor("document.querySelector('[data-coding-report-body]')?.innerText.includes('未通过 · 退出码 2')", 30_000);
  await frame.click("[data-coding-report-close]", 1, "center", 30_000);
  await frame.waitFor(`document.activeElement===document.querySelector('${more}')`, 30_000);

  // 「每轮成果」 names what the round was given, and leads back to it.
  steps[0] = cogniaModelResponse("不客气。");
  const later = await start("谢谢", "discuss"); await home.ended(later); await back(conversation);
  await frame.waitFor(`document.querySelector('[data-run="${later.run_id}"]:not([data-live])')`, 60_000);
  assert.match(await frame.evaluate<string>(words(`[data-run="${later.run_id}"]`)), /不客气。/, "a previous failure never hides a later answer");
  assert.equal(await frame.evaluate(`document.querySelector('[data-run="${later.run_id}"] > [data-coding-after]').hidden`), true, "a round that made nothing says nothing of what an earlier one made (CUI-27)");
  const outline = 'nav[aria-label="对话目录"]';
  await frame.waitFor(`document.querySelector('${outline} button')?.checkVisibility()`, 30_000);
  assert.equal(await frame.evaluate("getComputedStyle(document.querySelector('[data-coding-turns]')).scrollbarWidth"), "none");
  await frame.evaluate(`document.querySelector('${outline} button:last-child').focus()`);
  assert.match(await frame.evaluate<string>(words(outline)), /谢谢.*不客气。/);
  await frame.evaluate(`document.querySelector('${outline} button:first-child').focus()`);
  const first = await frame.evaluate<string>(words(outline));
  assert.match(first, /修一下切换会话丢草稿的问题/);
  assert.match(first, /草稿丢失修好了/, "what the conversation has of the round, the outline has");
  await frame.click(outline + " button:first-child", 1, "center", 30_000);
  await frame.waitFor(`document.activeElement===document.querySelector('${at}')`, 30_000);
  await frame.click("[data-coding-results-open]", 1, "center", 30_000);
  const outcome = `[data-coding-outcome="${ref.run_id}"]`;
  await frame.waitFor(`document.querySelector('${outcome}')?.checkVisibility()`, 30_000);
  assert.deepEqual(await frame.evaluate(`Array.from(document.querySelector('${outcome}').querySelectorAll('[data-coding-change-open], [data-coding-report-open]'), b => b.getBoundingClientRect().height)`), [28, 28]);
  assert.match(await frame.evaluate<string>(words(outcome + " .coding-outcome-given")), /说明\.md.*附录\.md/);
  await frame.click(outcome + " [data-coding-outcome-round]", 1, "center", 30_000);
  await frame.waitFor(`document.activeElement===document.querySelector('${at}')`, 30_000);
  await frame.click("[data-coding-results-close]", 1, "center", 30_000);
  // Where the panel takes the conversation's place, it gives it back first.
  await page.viewport(1024, 900);
  await frame.click("[data-coding-results-open]", 1, "center", 30_000);
  await frame.waitFor(`document.querySelector('${outcome}')?.checkVisibility() && !document.querySelector('${at}').checkVisibility()`, 30_000);
  await frame.click(outcome + " [data-coding-outcome-round]", 1, "center", 30_000);
  await frame.waitFor(`document.querySelector('${at}').checkVisibility() && document.activeElement===document.querySelector('${at}')`, 30_000);
  // So does a report asked for there: it is read where the conversation is.
  await frame.click("[data-coding-results-open]", 1, "center", 30_000);
  await frame.click(outcome + " [data-coding-report-open]", 1, "center", 30_000);
  await frame.waitFor("document.querySelector('[data-coding-report-reader]').checkVisibility() && document.querySelector('[data-coding-report-body]').innerText.includes('未通过 · 退出码 2')", 30_000);
  await frame.click("[data-coding-report-close]", 1, "center", 30_000);
  await frame.waitFor(`document.querySelector('${at}').checkVisibility()`, 30_000);
  assert.deepEqual(await frame.evaluate(STILL), [0, 0], "only the conversation scrolls: the page around it, with its heading, stays where it is");

  // Every width, light and dark, by touch: nothing runs past the edge, and what is pressed is large enough.
  for (const [width, scheme] of [[1024, "dark"], [600, "light"], [390, "dark"], [320, "light"]] as const) {
    await page.viewport(width, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: scheme }] });
    await page.command("Emulation.setTouchEmulationEnabled", { enabled: width < 1024 });
    await frame.evaluate(`document.querySelector('${at}').scrollIntoView({block:'start'}); new Promise(resolve => setTimeout(() => resolve(true), 300))`);
    const wide = await frame.evaluate<string[]>(`[...document.querySelectorAll('${at} *')].filter(node=>node.checkVisibility()&&!node.closest('pre,.mw-diff-rows,[class*=diff]')&&node.getBoundingClientRect().right>document.querySelector('[data-coding-turns]').getBoundingClientRect().right+1).map(node=>node.className||node.localName).slice(0,5)`);
    assert.deepEqual(wide, [], `${width}: nothing past the edge`);
    if (width < 1024) assert.deepEqual(await frame.evaluate(`matchMedia('(pointer: coarse)').matches ? [...document.querySelectorAll('${within(".coding-reading :is(button,summary)")}')].filter(node=>node.checkVisibility()&&node.getBoundingClientRect().height<43.5).map(node=>node.innerText||node.ariaLabel) : []`), [], `${width}: 44px by touch`);
    await shot(conversation, `round-${width}-${scheme}`);
  }
});

test("115-7: a test left in the background that failed is left under the answer, and still is after a round that was to put it right and did not", { timeout: 240_000 }, async t => {
  const argv = ["-e", "process.exit(3)"], tests = (name: string) => cogniaScriptedResponse({ name, input: { executable: "node", argv } }), write = (text: string) => cogniaScriptedResponse({ name: "write", input: { path: "leap.ts", text } });
  const steps: ((request: string) => Response)[] = [() => write("export const leap = 1;\n"), () => tests("start-command"), request => cogniaScriptedResponse({ name: "await-commands", input: { handles: [/started (\S+) in the background/u.exec(request)![1]!] } }), () => cogniaModelResponse("写好了。"), () => cogniaModelResponse("测试还没过。"),
    // It looks first: what the round before broke is no failure from before.
    () => tests("run-command"), () => cogniaScriptedResponse({ name: "read", input: { path: "leap.ts" } }), () => write("export const leap = 2;\n"), () => tests("run-command"), () => cogniaModelResponse("改了一处。"), () => cogniaModelResponse("还是没过。")];
  const conversation = await openConversation(t, async request => (steps.shift() ?? (() => cogniaModelResponse("没有了。")))(JSON.stringify(request.messages))), { home, frame, start } = conversation;
  decide(t, conversation, "git push");
  const ref = await start("补上闰年。", "execute"), first = await home.ended(ref);
  assert.deepEqual([first.phase, first.activity.find(item => item.name === "start-command")?.command_end], ["completed", 3]);
  await back(conversation);
  const left = (run: string) => frame.evaluate<string[][]>(`[".mw-turn-end__item", ".mw-turn-end__act"].map(part => [...document.querySelectorAll('[data-run="${run}"] [data-coding-after] ' + part)].map(node => node.innerText.replace(/\\s+/g, ' ').trim()))`);
  const expected = [["node -e 'process.exit(3)' 未通过 退出码 3"], ["让它接着修"]], press = `[data-run="${ref.run_id}"] [data-coding-fix-run]`;
  await frame.waitFor(`document.querySelector('${press}')?.checkVisibility()`, 60_000);
  assert.deepEqual(await left(ref.run_id), expected);
  await frame.click(press, 1, "center", 30_000);
  const newest = "[...document.querySelectorAll('[data-run]')].at(-1)?.dataset.run";
  await frame.waitFor(`${newest} !== "${ref.run_id}"`, 60_000);
  const next = await frame.evaluate<string>(newest);
  assert.equal((await home.ended({ ...ref, run_id: next })).phase, "completed");
  await back(conversation);
  await frame.waitFor(`document.querySelector('[data-run="${next}"] [data-coding-fix-run]')?.checkVisibility()`, 60_000);
  assert.deepEqual(await left(next), expected);
  assert.deepEqual(await left(ref.run_id), [[], []], "the round before asks for nothing any more");
  await shot(conversation, "round-still-left");
});

test("CUI-10: a long answer keeps saying at its end what is going on, and that a command already did not pass; at the round's end that line is gone", { timeout: 240_000 }, async t => {
  const long = Array.from({ length: 60 }, (_, at) => `第 ${at + 1} 段：先看清楚切换会话时哪一步把字清掉了。`).join("\n\n");
  const steps = [
    cogniaScriptedResponse(node("process.exit(3)")),
    cogniaScriptedResponse([undefined, node("const fs=require('node:fs');const timer=setInterval(()=>{if(fs.existsSync('enough'))clearInterval(timer);},100)")], long),
    cogniaModelResponse("看完了。"),
  ];
  const conversation = await openConversation(t, () => steps.length > 1 ? steps.shift()! : steps[0]!), { home, frame, start } = conversation;
  decide(t, conversation);
  const ref = await start("查一下为什么丢草稿。"), at = `[data-run="${ref.run_id}"]`, now = `document.querySelector('${at} > [data-coding-now] > .coding-now-line')`;
  await frame.waitFor(`${now}?.checkVisibility()`, 60_000);
  assert.match(await frame.evaluate<string>(`${now}.textContent`), /正在运行 node.*1 项未通过/);
  const seen = () => frame.evaluate<boolean>(`(box=>box.bottom>0&&box.top<innerHeight)(document.querySelector('${at} > [data-coding-process]').getBoundingClientRect())`);
  assert.equal(await seen(), false, "the round's own line is far above");
  await shot(conversation, "long-answer-now");
  // Back at the line itself, the end does not say it twice.
  await conversation.page.command("Input.dispatchMouseEvent", { type: "mouseWheel", x: 800, y: 400, deltaX: 0, deltaY: -30_000 });
  await frame.waitFor(`${now}.hidden`, 30_000); assert.equal(await seen(), true);
  await writeFile(join(home.directory, "enough"), "");
  await home.ended(ref); await back(conversation);
  await frame.waitFor(`document.querySelector('${at}:not([data-live]) > [data-coding-now]')?.hidden`, 60_000);
});

test("CUI-26: a write nobody saw end is asked about by itself, in place, once, and nothing is sent again; the way on closes the round first", { timeout: 240_000 }, async t => {
  // The round is a real one. What a cut-off process leaves is written over its record on the way to the page, where the Host would have kept it.
  const before = `(()=>{const original=fetch.bind(window);window.sent=[];window.fetch=async(url,init)=>{const path=new URL(String(url?.url||url),location.href).pathname,method=init?.method||'GET';
    if(path.endsWith('/outcomes')){sent.push('outcomes');await new Promise(done=>{window.letAnswer=done;});return Response.json({steps:window.outcome?[{call_id:'cut',outcome:window.outcome}]:[]});}
    if(method!=='GET')sent.push(method+' '+path);
    const response=await original(url,init);if(!window.cut||method!=='GET'||!/\\/sessions\\/[^/]+$/.test(path)||!response.ok)return response;
    const value=await response.json();value.runs=(value.runs||[]).map(run=>{const {fingerprint,...rest}=run;return {...rest,phase:'reconcile-required',activity:[...run.activity,{call_id:'cut',name:'write',activity_kind:'file-change',target:'composer.ts',state:'started',summary:'',at:null,sequence:900}]};});return Response.json(value);};})()`;
  const conversation = await openConversation(t, () => cogniaModelResponse("先改 composer.ts。"), before), { home, page, frame, start } = conversation;
  const ref = await start("改一下发送。"), at = `[data-run="${ref.run_id}"]`, strip = `${at} .mw-unsettled`, check = `${strip} [data-coding-check-step]`;
  await home.ended(ref); await page.evaluate("window.cut=true;0"); await back(conversation);
  await frame.waitFor(`document.querySelector('${check}')`, 60_000);
  assert.match(await frame.evaluate<string>(words(strip)), /「写入 composer\.ts」的执行结果还未确认 核对/);
  assert.ok(await frame.evaluate(`Boolean(document.querySelector('${at} [data-coding-recover-continue]'))`), "going on closes the round first");
  await shot(conversation, "cut-off");
  await page.evaluate("sent.length=0;window.outcome=undefined;0");
  const ask = async (outcome: string | undefined) => {
    await page.evaluate(`window.outcome=${JSON.stringify(outcome) ?? "undefined"};0`);
    await frame.click(check, 1, "center", 30_000);
    await frame.waitFor(`document.querySelector('${strip}').dataset.state==='checking'`, 30_000);
    await page.wait("typeof window.letAnswer==='function'"); await page.evaluate("letAnswer();delete window.letAnswer;0");
  };
  await ask(undefined);
  const what = "写入 composer.ts";
  await frame.waitFor(`document.querySelector('${strip}')?.innerText.includes(${JSON.stringify(pageText("zh")("common.reading.no-word", { what }))}) && document.querySelector('${check}')`, 30_000);
  await ask("not-dispatched");
  await frame.waitFor(`document.querySelector('${strip}')?.dataset.state==='settled'`, 30_000);
  assert.match(await frame.evaluate<string>(words(strip)), /已核对，未执行 · 写入 composer\.ts$/);
  assert.deepEqual(await page.evaluate("sent.filter(one=>one!=='outcomes'&&/\\/(runs|recover|control)/.test(one))"), [], "nothing is sent, closed or done again");
  assert.equal(await page.evaluate("sent.filter(one=>one==='outcomes').length"), 2, "asked once a press");
  assert.match(await frame.evaluate<string>(words(`${at} > [data-coding-after]`)), /可从中断处继续/, "nothing is left to check first");
  await shot(conversation, "cut-off-settled");
});

test("120-3: a file never opened in its round is no longer called so once a later round read files of the folder", { timeout: 240_000 }, async t => {
  const steps = [cogniaModelResponse("先看目录。"), cogniaScriptedResponse({ name: "read", input: { path: "30.md" } }), cogniaModelResponse("看过了。")];
  const conversation = await openConversation(t, () => (steps.length > 1 ? steps.shift()! : steps[0]!).clone()), { home, frame, start } = conversation;
  const materials = [];
  // The first 30 go with their text; the 31st is only listed for the AI to open.
  for (let at = 0; at <= 30; at++) {
    const path = `${at}.md`, text = `第 ${at} 份。\n`;
    await writeFile(join(home.directory, path), text);
    materials.push({ ref: { subject: { kind: "workspace_file", id: `${home.workspaceId}:${path}` }, pin: { mode: "current", read_revision: createHash("sha256").update(text).digest("hex") } }, title: path });
  }
  const first = await start("先看看这些。", "discuss", { materials });
  await home.ended(first); await back(conversation);
  const use = (at: number) => `[...document.querySelectorAll('[data-run="${first.run_id}"] .coding-given__item')][${at}]?.querySelector('[data-coding-use]')?.textContent ?? null`;
  await frame.waitFor(`(${use(30)}) === '未读取'`, 60_000);
  assert.equal(await frame.evaluate(use(0)), "全文带入");
  const later = await start("把最后一份也看了。", "discuss"), ended = await home.ended(later); await back(conversation);
  assert.deepEqual(ended.activity.filter(item => item.activity_kind === "file-read").map(item => item.state), ["completed"], JSON.stringify(ended.activity));
  await frame.waitFor(`(${use(30)}) === null`, 60_000);
  assert.equal(await frame.evaluate(use(0)), "全文带入", "what was given whole stays said");
});

test("Coding file review follows the recorded round, survives reopening and returns to a draft without sending it", { timeout: 240_000 }, async t => {
  const search = `export function matches(pages, query) {
  const term = query.trim().toLowerCase();
  if (!term) return pages;
  return pages.filter(page => {
    const title = page.title.toLowerCase();
    if (title.includes(term)) return true;
    return page.tags.some(tag =>
      tag.toLowerCase().includes(term)
    );
  });
}

export function firstMatch(pages, query) {
  const results = matches(pages, query);
  return results[0] ?? null;
}
`;
  const replies = [
    cogniaScriptedResponse({ name: "write", input: { path: "search.js", text: search } }),
    cogniaModelResponse("已补上搜索前的清理。"),
  ];
  const conversation = await openConversation(t, async () => replies.shift() ?? cogniaModelResponse("没有其他修改。"));
  const { page, frame, home, start, id, open, another, read } = conversation;
  decide(t, conversation);
  const visible = (selector: string) => frame.waitFor(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`, 40_000);
  const draft = "保留键盘焦点，再补一个回归测试。";
  await page.fill(CODING_BOX, draft);
  await visible("[data-coding-turns] .coding-start-draft");
  assert.equal(await frame.evaluate('document.querySelector("[data-coding-turns] [data-coding-prompt]").checkVisibility()'), false);
  await page.fill(CODING_BOX, "");
  await visible("[data-coding-turns] [data-coding-prompt]");
  const ref = await start("让搜索忽略首尾空白。");
  assert.equal((await home.ended(ref)).phase, "completed");
  await back(conversation);
  const row = `[data-run="${ref.run_id}"] [data-coding-after]`;
  const review = row + " .mw-turn-end__foot [data-coding-change-open]";
  await visible(row + " .mw-turn-end__fact");
  await frame.click(row + " [data-made-changes^='behind:made:']");
  await visible(review);
  assert.equal(await frame.evaluate(`!!document.querySelector('${row} [data-coding-commit-round]')`), false);
  await page.fill(CODING_BOX, draft);
  await frame.click(review);
  await visible("[data-review-do=needs-work]");
  await frame.click("[data-review-do=needs-work]");
  // The conversation remains visible alongside the reader on desktop. Wait for the saved verdict itself.
  await frame.waitFor(`document.querySelector("[data-coding-change-reader]").hidden && (${words(row)}).includes("已退回修改")`, 30_000);
  await visible(review);
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(CODING_BOX)}).value`), draft);
  const returned = await read();
  assert.equal(returned.body.runs.length, 1, "returning the work never sent the draft");
  assert.equal((returned.body.runs[0] as { file_review?: { status: string } }).file_review?.status, "needs-work");
  await page.viewport(390, 844);
  await frame.click(review);
  await visible("[data-review-do=revisit]");
  await frame.click("[data-review-do=revisit]");
  await visible("[data-review-do=accepted]");
  for (const width of [600, 390]) {
    await page.viewport(width, 844);
    await frame.waitFor(`innerWidth <= ${width} && innerWidth > ${width - 80}`, 15_000);
    await shot(conversation, "review-" + width);
    assert.ok(await frame.evaluate(`(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const close = box("[data-coding-change-close]"), title = box("#coding-change-title");
      const action = box("[data-review-do=accepted]");
      return close.top <= title.bottom && close.bottom >= title.top && action.bottom <= innerHeight
        && action.top >= box(".coding-change-head").bottom && action.right <= innerWidth;
    })()`), "the close button sits with the title and the decision fits above the composer");
  }
  await frame.click("[data-review-do=accepted]");
  await visible("[data-review-do=revisit]");
  await frame.click("[data-coding-change-close]");
  await visible(row + " [data-coding-commit-round]");
  await open(await another("独立对话"));
  await open(id);
  await visible(row + " [data-coding-commit-round]");
  const accepted = await read();
  assert.equal(accepted.body.runs.length, 1);
  const decision = (accepted.body.runs[0] as { file_review: { revision: number; status: string } }).file_review;
  assert.deepEqual([decision.revision, decision.status], [2, "accepted"]);
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(CODING_BOX)}).value`), draft);

  // A second reader returns the same change while this one is still open. Re-read just that round.
  await frame.click(row + " .mw-turn-end__fact[data-coding-change-open]");
  await visible("[data-review-do=revisit]");
  await frame.click("[data-review-do=revisit]");
  const path = "/runs/" + ref.run_id;
  const shown = await writesOf(conversation, ref.run_id);
  await conversation.post(path + "/file-review", { revision: 2, reviews: shown.map(file => file.review.review_id), action: "needs-work" });
  await frame.click("[data-review-do=accepted]");
  await visible("[data-review-do=verify]");
  await frame.click("[data-review-do=verify]");
  await visible("[data-review-do=revisit]");
  assert.match(await frame.evaluate<string>(words("[data-coding-verdict]")), /已退回修改/);
  await frame.click("[data-coding-change-close]");
  await visible(row + " .mw-turn-end__fact[data-coding-change-open]");
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(CODING_BOX)}).value`), draft);
});

test("reviewing an older turn from results leaves the conversation paged and returns to the draft on a narrow screen", { timeout: 300_000 }, async t => {
  let wrote = false;
  const conversation = await openConversation(t, async () => {
    if (wrote) return cogniaModelResponse("本轮记录了搜索索引的更新。\n\n".repeat(35));
    wrote = true;
    return cogniaScriptedResponse({ name: "write", input: { path: "index.ts", text: "export const firstIndex = 1;\n" } });
  });
  decide(t, conversation);
  const { home, page, frame, start, open, another, id, read } = conversation;
  await open(await another("临时切换"));
  const first = await start("添加搜索索引");
  assert.equal((await home.ended(first)).phase, "completed");
  for (let n = 1; n <= SESSION_WINDOW; n++) {
    assert.equal((await home.ended(await start("检查第 " + n + " 个索引"))).phase, "completed");
  }
  await page.viewport(390, 844);
  // The earlier-page observer can fire as soon as the conversation opens. Hold the real
  // response in the workbench before opening the tab, whether scrolling or a click starts it.
  const delay = (kind: "page" | "return") => page.evaluate(`(() => {
    const send = window.fetch;
    window.fetch = async (input, init) => {
      const url = new URL(input.url ?? input, location.href);
      const matches = ${kind === "page"} ? url.pathname.endsWith("/runs") && url.searchParams.get("before") === "1"
        && url.searchParams.get("limit") === "${SESSION_PAGE}" : url.pathname.endsWith("/file-review");
      if (!matches) return send(input, init);
      window.fetch = send;
      const response = await send(input, init);
      await new Promise(resolve => { window.resumeReview = resolve; });
      return response;
    };
  })()`);
  const release = () => page.evaluate("window.resumeReview(); delete window.resumeReview");
  await delay("page");
  await open(id);
  const draft = "保留这句，稍后补索引测试";
  await page.fill(CODING_BOX, draft);
  const visible = (selector: string) => frame.waitFor(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`, 40_000);
  const turn = `[data-run="${first.run_id}"]`, changes = `[data-coding-outcome="${first.run_id}"] [data-coding-change-open]`;
  await visible("[data-coding-earlier]");
  assert.equal(await frame.evaluate(`!!document.querySelector('${turn}')`), false);
  await frame.evaluate("document.querySelector('[data-coding-earlier]').click()", undefined, "person");
  await page.wait("!!window.resumeReview", { timeoutMs: 40_000 });
  await frame.click("[data-coding-results-open]");
  await visible(changes);
  await frame.click(changes);
  await visible("[data-review-do=needs-work]");
  assert.match(await frame.evaluate<string>(words("#coding-change-title")), /第 1 轮/);
  await visible("[data-review-do=source]");
  assert.equal(await frame.evaluate(`!!document.querySelector('${turn}')`), false, "opening the review did not insert a turn from its summary");
  await frame.click("[data-review-do=needs-work]");
  await visible("[data-coding-dialogue]");
  await visible("[data-coding-earlier]");
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(CODING_BOX)}).value`), draft);
  const saved = await read();
  assert.equal(saved.body.runs.length, SESSION_WINDOW + 1);
  assert.equal((saved.body.runs[0] as { file_review?: { status: string } }).file_review?.status, "needs-work");
  await release();
  await frame.waitFor(`(${words(turn + " [data-coding-after]")})?.includes("已退回修改")`, 40_000);

  // Another reader revises the already loaded older turn. The latest window no longer includes it.
  const path = "/runs/" + first.run_id;
  const other = await writesOf(conversation, first.run_id);
  const accept = (revision: number) => conversation.post(path + "/file-review", { revision, reviews: other.map(file => file.review.review_id), action: "accepted" });
  const openFirst = () => frame.click(turn + " [data-coding-after] .mw-turn-end__fact[data-coding-change-open]");
  await accept(1);
  await openFirst();
  await visible("[data-review-do=revisit]");
  assert.match(await frame.evaluate<string>(words("[data-coding-verdict]")), /已验收/);

  // A late return response belongs to the closed reader. It cannot close a new one or undo a newer acceptance.
  await frame.click("[data-review-do=revisit]");
  await delay("return");
  await frame.click("[data-review-do=needs-work]");
  await page.wait("!!window.resumeReview", { timeoutMs: 40_000 });
  await frame.click("[data-coding-change-close]");
  await accept(3);
  await openFirst();
  await visible("[data-review-do=revisit]:disabled");
  await release();
  await visible("[data-review-do=revisit]:enabled");
  assert.match(await frame.evaluate<string>(words("[data-coding-verdict]")), /已验收/);
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(CODING_BOX)}).value`), draft);
});

test("an applied file stays readable when another change was declined, without accepting the whole turn", { timeout: 180_000 }, async t => {
  const replies = [
    cogniaScriptedResponse({ name: "write", input: { path: "kept.ts", text: "export const keptValue = 42;\n" } }),
    // A writable folder authorizes ordinary edits, but project instructions still need a personal decision.
    cogniaScriptedResponse({ name: "write", input: { path: "AGENTS.md", text: "# Project notes\n" } }),
  ];
  const conversation = await openConversation(t, async () => replies.shift() ?? cogniaModelResponse("仅保存了一个文件。"));
  decide(t, conversation, "AGENTS.md");
  const { home, page, frame, start } = conversation;
  const ref = await start("更新示例文件和项目说明");
  await home.ended(ref);
  assert.deepEqual((await writesOf(conversation, ref.run_id)).map(file => [file.path, file.review.execution]),
    [["kept.ts", "applied"], ["AGENTS.md", "not-applied"]]);
  await back(conversation);
  const visible = (selector: string) => frame.waitFor(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`, 40_000);
  await frame.click("[data-coding-results-open]", 1, "center", 30_000);
  const changes = `[data-coding-outcome="${ref.run_id}"] [data-coding-change-open]`;
  await visible(changes);
  await frame.click(changes);
  await visible("[data-review-do=source]");
  const forbidden = "[data-review-do=accepted],[data-review-do=needs-work]";
  assert.equal(await frame.evaluate(`!!document.querySelector('${forbidden}')`), false);
  await frame.click("[data-coding-change-index='1']");
  await visible("[data-coding-change-index='1'][aria-pressed=true]");
  assert.equal(await frame.evaluate(`!!document.querySelector('${forbidden},[data-review-do=source]')`), false);
  await frame.click("[data-coding-change-index='0']");
  await visible("[data-review-do=source]");
  await frame.click("[data-review-do=source]");
  await page.wait("document.querySelector('[data-side-body=files]')?.innerText.includes('keptValue')", { timeoutMs: 30_000 });
});
