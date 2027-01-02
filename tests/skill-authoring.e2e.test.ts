import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import type { HostTextRequestOptions } from "@molis-ai/molis-work-service-models";
import { SKILL_AUTHORED_PLUGIN_UUIDS, type SkillAuthoredSource, type SkillCase, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { extractFencedMaterials, parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { chinesePagePacks, pageTextForPacks } from "./fixtures/page-text-packs.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// Batches 41 and 42 and decision 70 (定样 docs/design/skill-authoring scheme B; docs/design/skill-improvement scheme B): on 「技能」 a
// Skill is written in a form — a new one from one sentence, a change, a copy of a general one — on the left and tried on the right;
// it is tried against a known answer and compared, and saving it takes effect at once. Leaving the form leaves what was typed; deleting
// is taken back from the notice. Through the actual browser and Host.

const SHOTS = join(process.cwd(), ".impeccable/qa/review/skill-authoring");
/** The try's judge: a result that says `differs` differs from the known answer, the others match. */
const judge = (prompt: string) => {
  const { results } = parseFencedMaterials<{ results: Array<{ index: number; output: string }> }>(prompt);
  return JSON.stringify({ results: results.map(({ index, output }) => output.includes("two-differs")
    ? { index, verdict: "differs", differences: ["少了按负责人分组", "少了截止日期"] }
    : output.includes("differs")
      ? { index, verdict: "differs", differences: ["少了按负责人分组"] }
      : { index, verdict: "match", differences: [] }) });
};

test("SKP-11 PWA-14 PWA-103 SKL-41-2-AU-10 B42-F02 B42-F06 B42-F07 Skill authorship on the 「技能」 page", { timeout: 300_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis42-improve-"));
  let browser: ChromeHarness | undefined;
  t.after(async () => { try { await browser?.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  const answers: string[] = [];
  const zh = pageTextForPacks("zh", chinesePagePacks());
  /** An answer that never arrives: the model call itself fails. An answer that did arrive is always handed back (decision 70, D-34). */
  const MODEL_FAILS = "\u0000model-fails";
  let judgeAnswer: string | undefined;
  const completeText = async (text: string, options?: HostTextRequestOptions) => {
    if (options?.structured?.name === "skill_trial_judge") return judgeAnswer ?? judge(text);
    const trial = extractFencedMaterials(text)?.data as { skill?: { body: string }; task?: string } | undefined;
    if (trial?.skill && typeof trial.task === "string") {
      if (trial.task.includes("纯一致样本")) return "周报：按负责人分组。";
      return trial.skill.body.includes("改过的做法") ? "周报：A 完成。（two-differs）" : "周报：按负责人分组。";
    }
    const answer = answers.shift() ?? "";
    if (answer === MODEL_FAILS) throw new Error("the model call failed");
    return answer;
  };
  const f = await serveHomeRuntime(t, { completeText }), project = await f.project("Skill authoring");
  browser = await ChromeHarness.start(directory, { executable: requiredHeadlessTestBrowser() });
  const page = await browser.page();
  await page.command("Runtime.enable");
  const size = (width: number, height: number) => page.command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await size(1440, 900);
  const shot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    await mkdir(SHOTS, { recursive: true });
    const image = await page.command<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    await writeFile(join(SHOTS, `${name}.png`), Buffer.from(image.data, "base64"));
  };
  const api = async <T>(path: string, body: object = {}) => (await (await f.request(`/projects/${project.project_id}/api/skills/${path}`, { method: "POST", body })).json()) as T;
  const all = async () => (await api<{ skills: SkillCatalogEntry[] }>("list")).skills;
  const mine = async () => (await all()).filter(skill => skill.pack.plugin_id === SKILL_AUTHORED_PLUGIN_UUIDS.project);
  // The installed Skill's body, as the authoring read gives it (Skills are versionless, decision 70).
  const bodyOf = async (skill: SkillCatalogEntry | undefined) => skill && (await api<SkillAuthoredSource>("source", { ref: skill.ref })).body;
  const text = (selector: string) => page.evaluate<string>(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ""`);
  const state = "JSON.stringify({ href: location.href, notice: document.querySelector('[data-kit-notice]')?.innerText, work: document.querySelector('[data-sk-work]')?.innerText.slice(0, 600), detail: document.querySelector('.kit-detail')?.innerText.slice(0, 400) })";
  const act = (name: string, value?: string) => `[data-kit-settings] [data-kit-act="${name}"]${value ? `[data-kit-v="${value}"]` : ""}`;
  const save = `[data-sk-bar] [data-kit-act="sk-save"]`;
  const noticeHas = (words: string) => `document.querySelector('[data-kit-notice]')?.innerText.includes(${JSON.stringify(words)})`;
  const kitPath = `${f.origin}/projects/${project.project_id}/settings/kit`;
  /** A catalog entry opened by its link, as a receipt or a search result opens it. */
  const linkTo = (entry: SkillCatalogEntry) => `${kitPath}?install=${entry.ref.install_id}&skill=${entry.ref.skill_id}`;

  await page.command("Page.navigate", { url: kitPath });
  await page.wait("!!document.querySelector('[data-kit-body] .kit-row')");
  const setup = (await all()).find(entry => entry.ref.skill_id === "space-setup")!;
  const viewSetup = () => page.evaluate(`document.dispatchEvent(new CustomEvent("molis-work:open-settings-path",
    { cancelable: true, detail: { href: ${JSON.stringify(linkTo(setup))} } }))`);
  await viewSetup();
  await page.wait(`document.querySelector('[data-kit-skill] h3')?.innerText === ${JSON.stringify(setup.name)}`, { describe: state });
  await page.click(act("overview"));

  // 新建 → 先说一句：起草失败留在原处；再起草，表单在左边改、右边试的工作区里打开，列表收起；保存之前它不在列表里。
  await page.click(act("skill-new"));
  await page.wait("document.activeElement?.dataset.auField === 'intent'");
  assert.equal(await page.evaluate(`document.querySelector('${act("au-draft")}').disabled`), true, "nothing to draft from yet");
  await page.fill("[data-au-field=intent]", "每周五把一周的进展整理成周报");
  await viewSetup();
  const cancel = "dialog[data-page-dialog=confirm][open] button[type=button]";
  await page.wait(`!!document.querySelector('${cancel}')`, { describe: state });
  await page.click(cancel);
  await page.wait("document.querySelector('[data-au-field=intent]')?.checkVisibility()", { describe: state });
  answers.push(MODEL_FAILS);
  await page.click(act("au-draft"));
  await page.wait("!!document.querySelector('.au-ask .au-failure')", { describe: state });
  assert.equal(await page.evaluate("document.querySelector('[data-au-field=intent]').value"), "每周五把一周的进展整理成周报", "the sentence stays");
  answers.push(JSON.stringify({ name: "每周周报", description: "要把一周的进展整理成周报时用。", when_not_to_use: "只想看某一天做了什么。", applies_to: "assistant", body: "# 每周周报\n\n1. 列出完成的事。\n2. 列出卡住的事。" }));
  // QEA-126: the shared renderer still drives the sentence's choices and their selected state.
  await page.click(act("au-scope", "home"));
  assert.equal(await page.evaluate(`document.querySelector('${act("au-scope", "home")}').getAttribute('aria-pressed')`), "true");
  await page.click(act("au-scope", "project"));
  await page.click(act("au-draft"));
  await page.wait("document.querySelector('#au-name')?.value === '每周周报' && document.activeElement?.id === 'sk-title'", { describe: state });
  assert.equal(await page.evaluate("!!document.querySelector('[data-kit-body] .kit-rows')"), false, "the list folds away while the form is open");
  assert.ok((await text(".sk-work__live")).includes(zh("workbench.skill-improve.live-new")));
  assert.match(await text("[data-au-count]"), /4 行/);
  assert.match(await text("[data-sk-bar]"), /保存/);
  assert.deepEqual(await mine(), [], "nothing is saved before the person saves");
  await page.click(act("au-applies", "both"));
  assert.equal(await page.evaluate(`document.querySelector('${act("au-applies", "both")}').getAttribute('aria-pressed')`), "true");
  await page.click(act("au-applies", "assistant"));
  await shot("form-new-1440");
  // The form rises into place (250 ms); where the bar sits is read once nothing is moving.
  await page.wait("[...document.querySelectorAll('.sk-work, .sk-work *')].every(node => node.getAnimations().every(animation => animation.playState !== 'running'))", { describe: state });
  const gap = await page.evaluate<number>("document.querySelector('.settings-content').getBoundingClientRect().bottom - document.querySelector('[data-sk-bar]').getBoundingClientRect().bottom");
  assert.ok(Math.abs(gap) <= 1, `the save bar sits on the edge, nothing shows under it (gap ${gap}px)`);

  // 缺项在保存时就地提示，焦点落在那一处；改了就消失。
  await page.fill("#au-name", "");
  await page.click(save);
  await page.wait("document.activeElement?.id === 'au-name' && document.activeElement.getAttribute('aria-invalid') === 'true'", { describe: state });
  assert.equal(await text('[data-au-error="name"]'), zh("workbench.skill-authoring.error-name"));
  await page.fill("#au-name", "每周周报");
  assert.equal(await page.evaluate("!!document.querySelector('[data-au-error]')"), false);

  // 保存：回到详情，已经在用（用户 12-05 决定「保存就打开」）。
  await page.click(save);
  await page.wait(noticeHas(zh("workbench.skill-improve.saved-new", { n: "每周周报" })), { describe: state });
  let [skill] = await mine();
  assert.deepEqual([skill?.name, skill?.state, await bodyOf(skill)], ["每周周报", "auto", "# 每周周报\n\n1. 列出完成的事。\n2. 列出卡住的事。"]);

  // 修改：在表单里改，保存前 AI 照旧用现在的；已知答案跟着已保存的技能，加了就记下。
  await page.click(act("skill-edit"));
  await page.wait("document.querySelector('#sk-title')?.innerText.includes('编辑「每周周报」')", { describe: state });
  assert.match(await text(".sk-work__live"), /保存后立即生效/);
  await page.fill("#au-body", "# 每周周报\n\n改过的做法。");
  assert.match(await text("[data-sk-bar] [data-save-status]"), /有未保存的修改/);
  assert.equal(await bodyOf((await mine())[0]), "# 每周周报\n\n1. 列出完成的事。\n2. 列出卡住的事。", "a change is not in use until it is saved");
  await page.click(act("sk-case-add"));
  await page.wait("document.activeElement?.id === 'sk-case-title'");
  await page.fill("#sk-case-title", "上周的周报");
  await page.fill("#sk-case-task", "整理 11 月第二周的进展");
  await page.fill("#sk-case-expected", "周报：按负责人分组。");
  await page.click("[data-sk-case-form] [type=submit]");
  await page.wait("document.querySelectorAll('.sk-case').length === 1", { describe: state });
  assert.deepEqual((await api<{ cases: SkillCase[] }>("cases/list", { scope: "project", skill_id: skill!.ref.skill_id })).cases.map(item => item.title), ["上周的周报"],
    "a saved Skill's known answer is kept at once");
  assert.ok((await text(".sk-try")).includes(zh("workbench.skill-improve.replay-cost", { n: 3 })));

  await page.click(act("sk-case-add"));
  await page.wait("document.activeElement?.id === 'sk-case-title'");
  await page.fill("#sk-case-title", "纯一致的周报");
  await page.fill("#sk-case-task", "整理纯一致样本的进展");
  await page.fill("#sk-case-expected", "周报：按负责人分组。");
  await page.click("[data-sk-case-form] [type=submit]");
  await page.wait("document.querySelectorAll('.sk-case').length === 2", { describe: state });

  // 回放并排展示两个版本。试用单独计入模型用量，不会覆盖已保存的做法。
  await page.evaluate("document.querySelectorAll('.sk-case')[0].querySelector('[data-kit-act=sk-run]').click()");
  await page.wait("!!document.querySelector('[data-sk-replay] .mw-replay-grid')", { describe: state });
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.mw-replay-cell')].map(cell => cell.dataset.verdict)"), ["match", "differs"]);
  await shot("replayed-1440");
  await page.click(act("sk-out", "assistant:editing"));
  await page.wait("!!document.querySelector('.sk-compare .sk-diff')", { describe: state });
  assert.equal(await page.evaluate("document.querySelector('.sk-side-tabs [aria-selected=true]').id"), "sk-side-compare");
  assert.equal(await page.evaluate("document.querySelector('.sk-panel').getAttribute('aria-labelledby')"), "sk-side-compare");
  assert.match(await text(".sk-what"), /编辑中 · 助理 的结果 → 预期结果/);
  await page.click(act("sk-compare", "how"));
  await page.wait("document.querySelector('.sk-what')?.innerText.includes('当前生效 → 编辑中')", { describe: state });
  await shot("compare-1440");
  await page.click(act("sk-side", "try"));
  await page.wait("document.querySelectorAll('.sk-case [data-kit-act=sk-run]').length === 2", { describe: state });
  await page.evaluate("document.querySelectorAll('.sk-case')[1].querySelector('[data-kit-act=sk-run]').click()");
  await page.wait("document.querySelectorAll('.sk-case')[1].querySelector('[data-kit-act=sk-run]')?.innerText.includes('重新测试')", { describe: state });
  judgeAnswer = '请核对 <原文>\n{"results":[]}\n这是我的判断。';
  await page.evaluate("document.querySelectorAll('.sk-case')[1].querySelector('[data-kit-act=sk-run]').click()");
  await page.wait("!!document.querySelector('[data-sk-replay] [data-slot=alert] p')", { describe: state });
  assert.equal(await text("[data-sk-replay] [data-slot=alert] p"), judgeAnswer);
  assert.ok(await page.evaluate("[...document.querySelectorAll('.mw-replay-cell')].every(cell => cell.dataset.verdict === 'unknown')"));
  judgeAnswer = undefined;
  assert.equal(await bodyOf((await mine())[0]), "# 每周周报\n\n1. 列出完成的事。\n2. 列出卡住的事。", "a replay leaves the saved Skill unchanged");
  await page.click(save);
  await page.wait(noticeHas("已保存，下次调用时将使用新内容。"), { describe: state });
  [skill] = await mine();
  assert.deepEqual([await bodyOf(skill), skill?.state], ["# 每周周报\n\n改过的做法。", "auto"], "saving keeps the person's choice of state");

  // 只留最新版（决定 70）：详情里没有版本列表，也没有恢复旧版的入口；没有草稿。
  assert.equal(await page.evaluate("!!document.querySelector('[data-sk-versions], [data-kit-act^=sk-version], [data-kit-act=sk-open], [data-kit-act=sk-undiscard]')"), false);

  // 有没保存的改动时，离开前先问一次：取消就留在原处、草稿还在，确认才丢掉；哪种都不写。
  await page.click(act("skill-edit"));
  await page.wait("!!document.querySelector('[data-sk-work]')");
  await page.fill("#au-body", "# 不要了的改动");
  const asked = `[data-page-dialog="confirm"]`;
  const answer = async (choice: "button" | "submit") => {
    await page.wait(`!!document.querySelector('${asked}')`, { describe: state });
    await page.click(`${asked} button[type="${choice}"]`);
    await page.wait(`!document.querySelector('${asked}')`, { describe: state });
  };
  await page.click(act("sk-close"));
  await answer("button");
  assert.equal(await page.evaluate("document.querySelector('#au-body').value"), "# 不要了的改动", "staying keeps the draft");
  await page.click(act("sk-close"));
  await answer("submit");
  await page.wait("!document.querySelector('[data-sk-work]') && !!document.querySelector('[data-kit-skill]')", { describe: state });
  assert.equal(await bodyOf((await mine())[0]), "# 每周周报\n\n改过的做法。", "leaving the form writes nothing");

  // B42-F06 / B42-F07: the receipt of a deletion describes exactly what can be restored.
  await page.click(act("skill-delete"));
  await answer("submit");
  await page.wait(noticeHas("已删除「每周周报」"), { describe: state });
  assert.deepEqual(await mine(), []);
  assert.match(await text("[data-kit-notice]"), /撤销删除可恢复技能内容.*测试示例和与原技能的关联无法找回/);
  assert.equal((await text('[data-kit-notice] [data-kit-act="au-undelete"]')).trim(), "仅恢复内容");
  await page.click(`[data-kit-notice] [data-kit-act="au-undelete"]`);
  await page.wait(noticeHas("已恢复「每周周报」的内容"), { describe: state });
  [skill] = await mine();
  assert.deepEqual([skill?.name, skill?.state, await bodyOf(skill), skill?.based_on], ["每周周报", "auto", "# 每周周报\n\n改过的做法。", undefined]);
  assert.deepEqual((await api<{ cases: SkillCase[] }>("cases/list", { scope: "project", skill_id: skill!.ref.skill_id })).cases, [], "the deleted Skill's known answers were not restored");

  // The later save wins: a save made elsewhere while the form is open is followed by the form's, not refused.
  await page.click(act("skill-edit"));
  await page.wait("!!document.querySelector('[data-sk-work]')");
  await page.fill("#au-body", "# 页面里保存");
  await page.evaluate("document.addEventListener('molis-work:plugins-changed', () => { window.__followed = true; }, { once: true })");
  const elsewhere = await f.request(`/projects/${project.project_id}/api/plugin-trust/skills/authored/save`, { method: "POST",
    body: { scope: "project", skill_id: skill!.ref.skill_id, fields: { name: "每周周报", description: "要把一周的进展整理成周报时用。", applies_to: "assistant", body: "# 别处保存的做法" } } });
  assert.equal(elsewhere.status, 200);
  // The shell follows that change while the person is typing: the field keeps the focus and the caret, and the typing goes on.
  await page.wait("window.__followed === true", { describe: state });
  assert.equal(await page.evaluate("document.activeElement?.id"), "au-body", "the refresh does not take the focus from the field being typed in");
  await page.command("Input.insertText", { text: "的做法" });
  await page.click(save);
  await page.wait(noticeHas("已保存，下次调用时将使用新内容。"), { describe: state });
  [skill] = await mine();
  assert.equal((await api<SkillAuthoredSource>("source", { ref: skill!.ref })).body, "# 页面里保存的做法");

  // 复制通用技能，编辑副本的占位符，保存时关闭原技能。
  await page.click(act("overview"));
  await page.fill("[data-kit-search]", "分析与决策");
  const systemSkill = "[...document.querySelectorAll('.kit-row')].find(node => node.querySelector('strong').textContent === '分析与决策')";
  await page.wait(`!!${systemSkill}`, { describe: state });
  await page.evaluate(`${systemSkill}.click()`);
  await page.wait("!!document.querySelector('.au-readonly')", { describe: state });
  assert.ok((await text(".au-readonly")).includes(zh("workbench.skill-authoring.read-only")));
  await page.click(act("skill-copy"));
  await page.wait(`document.querySelector('#sk-title')?.innerText.includes(${JSON.stringify(zh("workbench.skill-improve.title-copy", { n: "分析与决策" }))})`, { describe: state });
  const originalBody = await page.evaluate<string>("document.querySelector('#au-body').value");
  assert.ok(originalBody.length > 100, "the copy starts from the original's body");
  assert.equal(await page.evaluate("document.querySelector('[data-sk-turn-off]').checked"), true);
  assert.deepEqual((await mine()).length, 1, "opening a copy saves nothing");
  await page.fill("#au-body", `${await page.evaluate<string>("document.querySelector('#au-body').value")}\n\n结论发到 ~~聊天工具，任务记进 ~~项目管理工具，别改项目进度。`);
  await page.click(act("sk-side", "compare"));
  await page.wait("document.querySelectorAll('[data-sk-placeholder]').length === 2", { describe: state });
  // Typing character by character with characters already present in the body must never rewrite unrelated text.
  for (const step of ["项", "项目", "项目群", "", "工", "工具"]) await page.fill('[data-sk-placeholder="~~聊天工具"]', step);
  // While ~~项目管理工具 is still unreplaced, rebuilding placeholderBase after manual edits must protect ~~项目管理工具 from "工具".
  const descBefore = await page.evaluate<string>("document.querySelector('#au-description').value");
  await page.fill("#au-description", `${descBefore} `);
  await page.fill("#au-description", descBefore);
  await page.fill('[data-sk-placeholder="~~聊天工具"]', "飞书");
  assert.match(await page.evaluate<string>("document.querySelector('#au-body').value"), /结论发到 飞书，任务记进 ~~项目管理工具，别改项目进度。/);
  // Rebuilding body template after a direct body edit also protects unreplaced ~~项目管理工具 when another placeholder equals "工具".
  await page.fill('[data-sk-placeholder="~~聊天工具"]', "工具");
  const bodyBeforeCount = await page.evaluate<string>("document.querySelector('[data-au-count] .mw-text-count__n').textContent");
  await page.fill("#au-body", `${await page.evaluate<string>("document.querySelector('#au-body').value")}`);
  await page.fill('[data-sk-placeholder="~~聊天工具"]', "企业微信测试群");
  assert.match(await page.evaluate<string>("document.querySelector('#au-body').value"), /结论发到 企业微信测试群，任务记进 ~~项目管理工具，别改项目进度。/);
  assert.notEqual(
    await page.evaluate<string>("document.querySelector('[data-au-count] .mw-text-count__n').textContent"),
    bodyBeforeCount,
    "body character count updates immediately when typing a placeholder",
  );
  // IME composing input must not rewrite body prematurely; compositionend commits the final replacement.
  await page.evaluate(`(() => {
    const input = document.querySelector('[data-sk-placeholder="~~聊天工具"]');
    input.value = "gongju";
    input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true, data: "gongju" }));
  })()`);
  assert.match(
    await page.evaluate<string>("document.querySelector('#au-body').value"),
    /结论发到 企业微信测试群，任务记进 ~~项目管理工具，别改项目进度。/,
    "composing input does not rewrite body before compositionend",
  );
  await page.evaluate(`(() => {
    const input = document.querySelector('[data-sk-placeholder="~~聊天工具"]');
    input.value = "工具";
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "工具" }));
  })()`);
  assert.match(await page.evaluate<string>("document.querySelector('#au-body').value"), /结论发到 工具，任务记进 ~~项目管理工具，别改项目进度。/);
  await page.fill('[data-sk-placeholder="~~项目管理工具"]', "Linear");
  assert.match(await page.evaluate<string>("document.querySelector('#au-body').value"), /结论发到 工具，任务记进 Linear，别改项目进度。/);
  // Rebuild placeholderBase after a manual wording edit: single-pass restore keeps "工具" from mutating inside "~~项目管理工具".
  const desc = await page.evaluate<string>("document.querySelector('#au-description').value");
  await page.fill("#au-description", `${desc} `);
  await page.fill("#au-description", desc);
  // Two placeholders given the same value survive manual body edits without losing the second slot.
  await page.fill('[data-sk-placeholder="~~聊天工具"]', "飞书");
  await page.fill('[data-sk-placeholder="~~项目管理工具"]', "飞书");
  assert.match(await page.evaluate<string>("document.querySelector('#au-body').value"), /结论发到 飞书，任务记进 飞书，别改项目进度。/);
  const bodyWithSameValues = await page.evaluate<string>("document.querySelector('#au-body').value");
  await page.fill("#au-body", `${bodyWithSameValues}\n补充说明。`);
  await page.fill('[data-sk-placeholder="~~项目管理工具"]', "Linear");
  assert.match(await page.evaluate<string>("document.querySelector('#au-body').value"), /结论发到 飞书，任务记进 Linear，别改项目进度。\n补充说明。/);
  // Replacing one placeholder with another placeholder's literal survives manual body edits without dropping either slot.
  await page.fill('[data-sk-placeholder="~~项目管理工具"]', "");
  await page.fill('[data-sk-placeholder="~~聊天工具"]', "~~项目管理工具");
  assert.match(await page.evaluate<string>("document.querySelector('#au-body').value"), /结论发到 ~~项目管理工具，任务记进 ~~项目管理工具，别改项目进度。\n补充说明。/);
  await page.fill("#au-body", (await page.evaluate<string>("document.querySelector('#au-body').value")).replace(/\n补充说明。$/u, ""));
  await page.fill('[data-sk-placeholder="~~项目管理工具"]', "Jira");
  await page.fill('[data-sk-placeholder="~~聊天工具"]', "Slack");
  assert.match(await page.evaluate<string>("document.querySelector('#au-body').value"), /结论发到 Slack，任务记进 Jira，别改项目进度。/);
  assert.doesNotMatch(await page.evaluate<string>("document.querySelector('#au-body').value"), /项目群进度|~~聊天工具进度|~~项目管理/);
  assert.equal(await page.evaluate(`document.querySelector('[data-sk-placeholder="~~聊天工具"]').getAttribute('aria-label')`), "将 ~~聊天工具 替换为");
  await shot("copy-1440");
  await page.click(".au-more summary");
  await page.fill("#au-argument_hint", "补充目标");

  // QEA-129: actual completed operations can have a late HTTP receipt. Every editor control follows the same busy state.
  const holdReceipt = (route: string) => page.evaluate(`(() => {
    const send = window.fetch.bind(window);
    window.__qeaCopyReceipt = { status: 0 };
    const release = new Promise(done => { window.__qeaCopyReceipt.release = done; });
    window.fetch = async (url, options) => {
      const response = await send(url, options);
      if (String(url).endsWith(${JSON.stringify(route)})) {
        window.fetch = send;
        window.__qeaCopyReceipt.status = response.status;
        await release;
      }
      return response;
    };
  })()`);
  const copyControls = () => page.evaluate<boolean[]>(`['[data-sk-placeholder]', '[data-sk-turn-off]'].map(selector => document.querySelector(selector).disabled)`);
  const formNow = await page.evaluate<{ name: string; description: string; body: string }>("({ name: document.querySelector('#au-name').value, description: document.querySelector('#au-description').value, body: document.querySelector('#au-body').value })");
  await holdReceipt("/api/skills/revise");
  answers.push(JSON.stringify({ ...formNow, when_not_to_use: "只想抄录原文时。" }));
  await page.fill("[data-sk-ask-input]", "补一句什么时候不适用");
  let duringRevise: boolean[];
  try {
    await page.click("[data-sk-ask] [type=submit]");
    await page.wait("window.__qeaCopyReceipt.status === 200", { describe: state });
    duringRevise = await copyControls();
  } finally { await page.evaluate("window.__qeaCopyReceipt.release()"); }
  await page.wait("document.querySelector('#au-when_not_to_use')?.value === '只想抄录原文时。' && !document.querySelector('[data-sk-placeholder]').disabled", { describe: state });
  assert.equal(await page.evaluate("document.querySelector('[data-sk-placeholder]').value"), "Slack");
  assert.deepEqual((await mine()).length, 1, "「告诉助理怎么改」 saves nothing");
  await holdReceipt("/api/plugin-trust/skills/authored/save");
  let duringSave: boolean[];
  try {
    await page.click(save);
    await page.wait("window.__qeaCopyReceipt.status === 200", { describe: state });
    duringSave = await copyControls();
    assert.equal(await page.evaluate("document.querySelector('[data-sk-ask-input]').readOnly && document.querySelector('[data-sk-ask] [type=submit]').disabled"), true,
      "saving also holds the next rewrite instruction");
  } finally { await page.evaluate("window.__qeaCopyReceipt.release()"); }
  await page.wait(noticeHas(zh("workbench.skill-improve.saved-copy", { n: "分析与决策" })), { describe: state });
  assert.equal((await mine()).length, 2);
  assert.equal((await all()).find(item => item.name === "分析与决策" && item.pack.plugin_id !== SKILL_AUTHORED_PLUGIN_UUIDS.project)?.state, "off", "the original is off");
  const copy = (await mine()).find(item => item.name === "分析与决策");
  assert.ok(copy?.based_on, "the copy remembers where it came from");
  const installedCopy = await api<SkillAuthoredSource>("source", { ref: copy.ref });
  assert.equal(installedCopy.when_not_to_use, "只想抄录原文时。");
  assert.equal(installedCopy.argument_hint, "补充目标");
  assert.match(installedCopy.body, /结论发到 Slack，任务记进 Jira，别改项目进度。/);
  assert.deepEqual([duringRevise, duringSave], [[true, true], [true, true]], "companion fields are protected for the same operation as the main fields");

  // B42-F02 / decision 70: a newer switch setting arrives before the page turns the original off; no single-user CAS blocks turning it off.
  const original = (await all()).find(item => item.name === "分析与决策" && item.pack.plugin_id !== SKILL_AUTHORED_PLUGIN_UUIDS.project)!;
  const changeOriginal = (entry: SkillCatalogEntry, state: "auto" | "manual") => api<SkillCatalogEntry>("set", {
    scope: "project", install_id: entry.ref.install_id, skill_id: entry.ref.skill_id, state,
  });
  const enabled = await changeOriginal(original, "auto");
  await page.command("Page.navigate", { url: linkTo(enabled) });
  await page.wait("!!document.querySelector('.au-readonly')", { describe: state });
  await page.click(act("skill-copy"));
  await page.wait("!!document.querySelector('[data-sk-work]')", { describe: state });
  await page.fill("#au-name", "另一份分析方法");
  await holdReceipt("/api/plugin-trust/skills/authored/save");
  try {
    await page.click(save);
    await page.wait("window.__qeaCopyReceipt.status === 200", { describe: state });
    assert.equal((await changeOriginal(enabled, "manual")).state, "manual");
  } finally { await page.evaluate("window.__qeaCopyReceipt.release()"); }
  await page.wait(noticeHas(zh("workbench.skill-improve.saved-copy", { n: "另一份分析方法" })), { describe: state });
  assert.ok((await mine()).some(item => item.name === "另一份分析方法"));
  assert.equal((await all()).find(item => item.ref.install_id === original.ref.install_id && item.ref.skill_id === original.ref.skill_id)?.state, "off");

  // 1024 与 390、深色：1024 时两栏变成页签；390 没有横向滚动。
  await page.command("Page.navigate", { url: linkTo(copy) });
  await page.wait("!!document.querySelector('[data-kit-act=skill-edit]')", { describe: state });
  await size(390, 844);
  assert.ok(await page.evaluate(`(() => {
    const bounds = selector => document.querySelector(selector).getBoundingClientRect();
    const mode = bounds(".skill-segments"), source = bounds("[data-sk-body]");
    const edit = bounds("[data-kit-act=skill-edit]"), remove = bounds("[data-kit-act=skill-delete]");
    return Math.abs(mode.left - source.left) <= 1 && Math.abs(mode.right - remove.right) <= 1
      && Math.abs(source.top - edit.top) <= 1 && Math.abs(edit.top - remove.top) <= 1
      && source.right < edit.left && edit.right < remove.left && remove.right <= innerWidth;
  })()`), "source, edit and delete fit on one row aligned with the usage control");
  await shot("own-detail-390");
  await size(1440, 900);
  await page.click(act("skill-edit"));
  await page.wait("!!document.querySelector('[data-sk-work]')", { describe: state });
  await size(1024, 800);
  await page.wait("getComputedStyle(document.querySelector('.sk-narrow-tabs')).display !== 'none'", { describe: state });
  await shot("form-1024");
  await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await size(390, 844);
  assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "no sideways scroll at 390");
  await shot("form-390-dark");
  await page.click(act("sk-tab", "try"));
  await page.wait("getComputedStyle(document.querySelector('.sk-col--edit')).display === 'none' && !!document.querySelector('.sk-try')", { describe: state });
  assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "no sideways scroll on the try tab");
  await shot("try-390-dark");

  // Save through the actual editor, then follow installation links in the same Home.
  // Locale and appearance apply to the controls, never to either body or the author's title.
  await size(1440, 900);
  const longBody = "# 私の決め方\n\n" + "按证据核实。Keep the original. 確認する。\n".repeat(820) + "最後の一文を残す。";
  await page.wait("document.querySelector('#au-body')?.offsetWidth > 0");
  await page.fill("#au-body", longBody);
  await page.click(save);
  await page.wait(noticeHas("已保存，下次调用时将使用新内容。"), { describe: state });
  assert.equal(await bodyOf(copy), longBody);
  const visit = async (lang: string, entry: SkillCatalogEntry, action: string) => {
    const to = new URL(linkTo(entry));
    await page.evaluate("globalThis.oldKit = true");
    await page.command("Page.navigate", { url: `${f.origin}/locale?lang=${lang}&next=${encodeURIComponent(to.pathname + to.search)}` });
    await page.wait(`!globalThis.oldKit && document.readyState === 'complete' && !!document.querySelector(${JSON.stringify(act(action))})`, { describe: state });
    await page.click(act(action));
    await page.wait("!!document.querySelector('#au-body')?.value", { describe: state });
    return page.evaluate<{ name: string; body: string }>("({ name: document.querySelector('#au-name').value, body: document.querySelector('#au-body').value })");
  };
  for (const [lang, name] of [["zh", "分析与决策"], ["en", "Analyze and decide"], ["ja", "分析と意思決定"]] as const) {
    await size(1440, 900);
    const shipped = await visit(lang, original, "skill-copy");
    assert.equal(shipped.name, name);
    assert.equal(shipped.body, originalBody);
    const saved = await visit(lang, copy, "skill-edit");
    assert.deepEqual(saved, { name: copy.name, body: longBody });
    for (const [theme, width] of [["light", 1440], ["dark", 390]] as const) {
      await size(width, 890);
      await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await page.wait(`getComputedStyle(document.body).colorScheme.includes(${JSON.stringify(theme)})`);
      assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true, `${lang} ${theme} ${width}`);
      await page.evaluate(`(() => {
        const field = document.querySelector('#au-body');
        field.scrollIntoView({ block: 'center', behavior: 'instant' });
        field.scrollTop = field.scrollHeight;
      })()`);
      await page.wait(`(() => {
        const field = document.querySelector('#au-body'), rect = field.getBoundingClientRect();
        return field.scrollTop + field.clientHeight >= field.scrollHeight - 1 &&
          document.elementFromPoint(rect.left + 20, rect.bottom - 16) === field;
      })()`, { describe: state });
      assert.equal(await page.evaluate("document.querySelector('#au-body').value === " + JSON.stringify(longBody)), true);
      await shot(`long-${lang}-${theme}-${width}`);
    }
  }
});
