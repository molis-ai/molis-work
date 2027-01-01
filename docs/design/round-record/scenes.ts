// 115-7 第 3 步的样稿内容。一轮的过程、产出和结果由 Coding 自己的代码按记录画出来，「改后」只换要改的那几处。对话、文件和输出都是编的。
import { escapeHtml, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentHostNoticeText } from "@molis-ai/molis-work-contracts/services/agent-host";
import { renderMadeList, renderProcessLine, type MwMadeRow } from "@molis-ai/molis-work-plugin-sdk/ui";
import { command, drawRound, ended, readRound, step, wrote } from "../../../tests/fixtures/coding-round.js";
import { pageTextForPacks, shippedPagePack } from "../../../tests/fixtures/page-text-packs.js";

const say = pageTextForPacks("zh", ["workbench", "coding"].map(owner => shippedPagePack(owner, "zh")));
const ASK = "把报名上限改成 50，满了就不让再报，再补上测试。";
const FIRST = "上限改成 50 了。报满以后按钮变成「已满」，不能再点；后端也会拦下第 51 个。测试补在 signup.test.ts 里。";
const LAST = "上限改成 50 了。报满以后按钮变成「已满」，不能再点；后端也会拦下第 51 个。\n\n测试补了 3 条。第一遍有一条没过，是满员时少了一句提示，已经补上，现在 3 条都过。";
const ERROR = "FAIL  tests/signup.test.ts > 满员以后不能再报\nAssertionError: expected '报名' to equal '已满'\n  at tests/signup.test.ts:31:24";
const TYPES = "src/signup.ts:42 “session.max”可能为“未定义”。 (18048)";

const activity = (last: number) => [
  step("r1", "read", "src/signup.ts"), step("r2", "read", "src/session.ts"), wrote("w1", "src/session.ts"), wrote("w2", "src/signup.ts"),
  step("s1", "subagent", "补测试", "completed"), command("t1", "pnpm test signup", 1, { output: ERROR }),
  ...(last === 0 ? [wrote("w3", "src/signup.ts"), command("t2", "pnpm test signup", 0, { output: "3 passed" })] : []),
];
const LINES = { lines: { added: 31, removed: 6 } };
const reminder = { kind: "notice", text: "", notice: "execution-reminder", reminder: { kind: "unsettled", items: [{ what: "command", command: "pnpm test signup", end: 1 }] } };
const notice = `<article class="coding-turn" data-kind="notice"><p>${escapeHtml(agentHostNoticeText(reminder as never, say as never) ?? "").replaceAll("\n", "<br>")}</p></article>`;
const turn = (kind: "user" | "assistant", text: string) => `<article class="coding-turn" data-kind="${kind}">${text.split("\n\n").map(one => `<p>${escapeHtml(one)}</p>`).join("")}</article>`;
const reading = (html: string, after = false) => html ? `<div class="coding-reading${after ? " coding-reading--after" : ""}">${html}</div>` : "";
const thread = (...parts: string[]) => `<div class="coding-turns rr-thread"><section data-run="r1">${parts.join("")}</section></div>`;
const button = (label: string, variant: "secondary" | "ghost" = "secondary", attrs: Record<string, string> = {}) => ({ label, variant, attrs });
const output = (id: string, text: string) => ({ id, label: "查看输出", closeLabel: "收起输出", html: `<pre class="mw-process__tail coding-step-output" translate="no" tabindex="0">${escapeHtml(text)}</pre>` });
const diff = (id: string, lines: string) => ({ id, label: "查看改动", closeLabel: "收起改动", html: `<pre class="rr-diff" translate="no">${lines.split("\n").map(line => `<span data-k="${line[0]}">${escapeHtml(line)}</span>`).join("")}</pre>` });
const fix = (what: string) => button("让 AI 修", "secondary", { "data-fix": what });

/* ① 一轮的收尾：提醒过以后，最后那段回答才是答复 */
function ending() {
  const run = ended(activity(0)), drawn = drawRound(run, LINES), read = readRound(run, LINES);
  const now = thread(turn("user", ASK), reading(drawn.process), turn("assistant", FIRST), notice, turn("assistant", LAST), reading(drawn.after, true));
  const line = read.process!, steps = [...line.steps], at = steps.findIndex(one => /pnpm test/.test(one.text)) + 1;
  steps.splice(at, 0, { icon: "clock", text: "它准备结束，平台提醒还有 1 处没落实", note: "「pnpm test signup」没有成功", detail: `<details class="rr-earlier"><summary>看它当时的回答</summary><p>${escapeHtml(FIRST)}</p></details>` } as never);
  const then = thread(turn("user", ASK), reading(renderProcessLine({ ...line, steps })), turn("assistant", LAST), reading(drawn.after, true));
  return { now, then };
}

/* ② 结果：谁跑的写清楚，没过的都能交回去修 */
function results() {
  const run = ended(activity(1), { checks: { runs: [{ run_id: "k", check_id: "language-server", display_name: "tsserver", when: "after-changes", origin: "platform", pace: "batch", files: ["src/signup.ts"], state: "failed", output: TYPES, call_id: "w2", at: "2027-01-01T00:00:00Z" }] } });
  // 现在子任务跑的命令不在这里，本人只看得到「补测试」做完了。
  const own = ended(activity(1).filter(one => one.call_id !== "t1"), { checks: run.checks }), drawn = drawRound(own, LINES), read = readRound(run, LINES);
  const answer = "上限改成 50 了，后端也会拦下第 51 个。还有一条测试没过：满员时按钮的字没变，我没找到原因。";
  const now = thread(turn("user", ASK), reading(drawn.process), turn("assistant", answer), reading(drawn.after, true));
  const mine: MwMadeRow[] = [
    { mark: "failed", attention: true, name: "pnpm test signup", meta: "没过 · 退出码 1 · 子任务「补测试」跑的", changes: output("o1", ERROR), actions: [fix("pnpm test signup")] },
    { mark: "failed", attention: true, name: "「代码错误检查」没过", meta: "src/signup.ts 有 1 处", changes: output("o2", TYPES), actions: [fix("代码错误检查")] },
    { mark: "failed", attention: true, name: "pnpm lint", meta: "没过 · 退出码 1 · 改之前就没过", changes: output("o3", "src/legacy/pay.ts:12  no-unused-vars  'total' is assigned but never used"), actions: [fix("pnpm lint")] },
  ];
  const then = thread(turn("user", ASK), reading(drawn.process), turn("assistant", answer), reading(renderMadeList({ rows: read.made, label: "做出来的" }) + renderMadeList({ rows: mine, label: "结果" }), true));
  return { now, then };
}

/* ③ 步骤回报与验收：先看它真的做了什么，再听它怎么说 */
const foot = (rework: boolean) => `<footer class="mw-form__footer">${renderButton({ label: "验收通过", attrs: { "data-verdict": "accepted" } })}${renderButton({ label: "要求返工", variant: "secondary", attrs: { "data-verdict": "rework" } })}${rework ? renderButton({ label: "据此调整计划", variant: "secondary", disabled: true, attrs: { "data-rework": "" } }) : ""}</footer>`;
const shell = (body: string, footer: string) => `<div class="rr-stage"><div class="mw-dialog mw-dialog--form rr-dialog" role="dialog" aria-label="步骤回报与验收"><div class="mw-form mw-dialog__shell"><header class="mw-form__header"><h2>步骤回报与验收</h2>${renderButton({ label: "关闭", variant: "ghost", attrs: { "data-close": "" } })}</header><section class="mw-form__body">${body}</section>${footer}</div></div></div>`;
const notes = (label: string) => `<label class="mw-field"><span>${label}</span><textarea class="mw-input" rows="3" data-notes></textarea></label><p role="status" data-status></p>`;
const block = (title: string, html: string, meta = "") => `<section class="rr-block"><h4>${title}${meta ? `<small>${meta}</small>` : ""}</h4><div class="coding-reading coding-reading--after">${html}</div></section>`;
function stepNow() {
  return shell(`<div data-coding-step-detail><p>原执行 run-7f31c2 · 采用的计划版本 2</p><h3>满员以后不让再报</h3><p>完成条件：第 51 个人报名会被拦下，按钮显示「已满」</p><p>步骤状态为成功，验收结果另列。</p><p>负责：Coding</p><ol><li>上限改成 50，满员时按钮变成「已满」，后端也会拦下。</li></ol><p>你还没评价。</p></div><p>模型报告成功不代表用户验收通过。请核对原轮次的实际操作和结果后评价。</p>${notes("评价与返工说明")}<p>原执行已经结束；步骤回报保留原状态，请分别核对。</p>`,
    `<footer class="mw-form__footer">${renderButton({ label: "重新读取回报", variant: "secondary" })}${renderButton({ label: "验收通过", attrs: { "data-verdict": "accepted" } })}${renderButton({ label: "要求返工", variant: "secondary", attrs: { "data-verdict": "rework" } })}${renderButton({ label: "据此调整计划", variant: "secondary", disabled: true })}</footer>`);
}
const head = (title: string, done: string, state: string) => `<div class="rr-head"><h3>${title}</h3><p>${done}</p><p class="rr-state">${state}</p></div>`;
function stepThen() {
  const files: MwMadeRow[] = [
    { name: "src/session.ts", meta: "+4 −1", changes: diff("d1", "-export const MAX = 30;\n+export const MAX = 50;\n+export function isFull(taken: number) {\n+  return taken >= MAX;\n+}") },
    { name: "src/signup.ts", meta: "+12 −5", changes: diff("d2", "-  if (!session) return;\n+  if (!session || isFull(session.taken)) {\n+    return refuse(\"已满\");\n+  }") },
    { name: "tests/signup.test.ts", meta: "+15 · 子任务「补测试」写的", changes: diff("d3", "+test(\"满员以后不能再报\", async () => {\n+  await fill(50);\n+  expect(button()).toBe(\"已满\");\n+});") },
  ];
  const runs: MwMadeRow[] = [
    { mark: "done", name: "pnpm test signup", meta: "通过 · 第 2 次跑，第 1 次没过", changes: output("o4", "✓ tests/signup.test.ts (3)\n  3 passed") },
    { mark: "done", name: "pnpm typecheck", meta: "通过 · 你设的检查", changes: output("o5", "没有输出") },
  ];
  return shell(`${head("满员以后不让再报", "第 51 个人报名会被拦下，按钮显示「已满」", "Coding 说做完了 · 你还没验收")}${block("改了 3 个文件", renderMadeList({ rows: files, label: "这一步改的文件" }))}${block("跑了 2 条命令", renderMadeList({ rows: runs, label: "这一步跑的命令" }))}${block("它怎么说", `<p>上限改成 50，满员时按钮变成「已满」，后端也会拦下。</p>`)}${notes("哪里不对、要怎么改（要求返工时写）")}`, foot(true));
}
function stepBare() {
  return shell(`${head("核对报名页文案", "按钮、提示和邮件里的说法一致", "Coding 说做完了 · 你还没验收")}${block("没有改动和命令的记录", `<p class="rr-quiet">这一步没有改文件，也没有跑命令，只有它自己的说法。</p>`)}${block("它怎么说", `<p>按钮和提示一致，邮件里没有提到上限，不用改。</p>`)}${notes("哪里不对、要怎么改（要求返工时写）")}`, foot(true));
}
function stepOpen() {
  const runs: MwMadeRow[] = [{ mark: "failed", attention: true, name: "pnpm test signup", meta: "没过 · 退出码 1", changes: output("o6", ERROR), actions: [fix("pnpm test signup")] }];
  const files: MwMadeRow[] = [{ name: "src/signup.ts", meta: "+12 −5 · 跑完测试以后又改过", changes: diff("d4", "-  if (!session) return;\n+  if (!session || isFull(session.taken)) {\n+    return refuse(\"已满\");\n+  }") }];
  return shell(`${head("满员以后不让再报", "第 51 个人报名会被拦下，按钮显示「已满」", "Coding 说做完了 · 最近一次测试没过")}${block("改了 1 个文件", renderMadeList({ rows: files, label: "这一步改的文件" }))}${block("跑了 1 条命令", renderMadeList({ rows: runs, label: "这一步跑的命令" }))}${block("它怎么说", `<p>上限改成 50，满员时按钮变成「已满」。</p>`)}${notes("哪里不对、要怎么改（要求返工时写）")}`, foot(true));
}

export const scenes = () => [
  { id: "ending", name: "① 一轮怎么收尾", why: "它说完成后被提醒、又修好了。现在两段回答叠着，差不多的话要读两遍；改后只留最后一段，先前那段收进过程，点开还能看。", ...ending() },
  { id: "results", name: "② 结果里的命令", why: "现在看不到子任务跑的命令，没过的命令也没有「让 AI 修」。改后都列出来，写明是谁跑的，按一下就把命令和输出交回给 AI。", ...results() },
  { id: "step", name: "③ 步骤验收", why: "现在只有它自己的说法，让你「核对实际操作」却没给看的地方。改后先列真实改的文件和跑的命令，再是它的说法。", now: stepNow(), then: stepThen() },
  { id: "failed", name: "③ 说做完但测试没过", why: "它报了完成，最近一次测试其实没过，直接写在状态里。", now: stepNow(), then: stepOpen() },
  { id: "bare", name: "③ 没有记录", why: "没改文件也没跑命令时照实说，不留空白。", now: stepNow(), then: stepBare() },
];
