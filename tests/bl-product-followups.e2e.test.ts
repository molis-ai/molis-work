import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { searchActions } from "@molis-ai/molis-work-contracts/services/search";
import { molisWorkHostProjectReference, LOCAL_OWNER_PERMISSIONS } from "@molis-ai/molis-work-app-local-host/testing";
import { riskActions } from "@molis-ai/molis-work-plugin-risk";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { confirmWhenAsked } from "./fixtures/git-edit-drafts.js";

const chrome = sharedGoalChrome();
const evidence = process.env.BL_SCREENSHOT_DIR;
async function screenshot(b: NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>, name: string) {
  if (!evidence) return;
  await mkdir(evidence, { recursive: true });
  const result = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, b.sessionId);
  await writeFile(join(evidence, name + ".png"), Buffer.from(result.data, "base64"));
}

test("BL Goals: generic search, selection, persisted references and visible owner names across viewports, locales and themes", { timeout: 180_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["goals", "risk"] });
  assert.ok(b, "isolated test Chrome is required");
  t.after(async () => { await screenshot(b, "goals-final").catch(() => {}); });
  await b.setViewport(1440, 1000);
  const prefix = `/projects/${b.projectId}`, goalsApi = prefix + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals";
  const goalId = "bl-citation-goal";
  await b.web.post(goalsApi, { goal_id: goalId, title: "交付可追踪的试用版本", outcome: "问题有来源，决定有依据", why: "验证引用闭环", business_logic: "把风险挂到目标", priority: 10, acceptance_criteria: [] });
  const client = b.localHost!.actionClient(molisWorkHostProjectReference({ projectId: b.projectId!, databasePath: b.databasePath }));
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: b.projectId!, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...LOCAL_OWNER_PERMISSIONS, "risk:read", "risk:write", "search:manage"] };
  const { risk } = await client.invoke(person, riskActions.create, { title: "供应商交付延期", statement: "演示设备晚两周到货", impact: "high", likelihood: "medium" }) as { risk: { risk_id: string } };
  await client.invoke(person, searchActions.rebuild, {});
  const route = prefix + "/goals/" + goalId + `?openPlugin=${builtinPluginUuid("goals")}&openItem=` + goalId + "&openView=work";
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=zh&next=" + encodeURIComponent(route) }, b.sessionId));
  await b.openGoalWork(goalId);
  const g = b.goals;
  const openConcernPicker = async (capture?: string) => {
    await g.click("[data-record-menu] > summary");
    // Check the whole menu before the click helper scrolls its target into view.
    const menu = await g.evaluate<{ left: number; top: number; right: number; bottom: number; frameWidth: number; frameHeight: number } | null>(`(() => {
      const options = document.querySelector("[data-record-menu][open] .timeline-compose-options");
      if (!options?.checkVisibility()) return null;
      const { left, top, right, bottom } = options.getBoundingClientRect();
      return { left, top, right, bottom, frameWidth: innerWidth, frameHeight: innerHeight };
    })()`);
    assert.ok(menu && menu.right > menu.left && menu.bottom > menu.top && menu.left >= 0 && menu.right <= menu.frameWidth && menu.top >= 0 && menu.bottom <= menu.frameHeight,
      "The open record menu must fit inside the Goals frame " + JSON.stringify(menu));
    if (capture) await screenshot(b, capture);
    await g.click('[data-record-menu][open] [data-event-form-open="concern"]');
    await g.waitFor("document.querySelector('[data-reference-kind]')?.options.length > 0");
  };
  await openConcernPicker();
  await g.evaluate(`(() => { const kind = document.querySelector('[data-reference-kind]'); kind.value='risk'; kind.dispatchEvent(new Event('change',{bubbles:true})); const query=document.querySelector('[data-reference-query]'); query.value='供应商'; query.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  assert.equal(await g.evaluate("document.querySelector('[data-reference-kind] option[value=risk]').textContent"), "风险");
  await g.click("[data-reference-search]");
  await g.waitFor("document.querySelector('[data-reference-results]').textContent.includes('供应商交付延期')", 20000);
  await g.click("[data-reference-results] button");
  assert.equal(await g.evaluate("document.querySelectorAll('[data-cited-selection]').length"), 1);
  await g.evaluate("document.querySelector('[data-reference-query]').value='不存在的风险';document.querySelector('[data-reference-query]').dispatchEvent(new Event('input',{bubbles:true}))");
  await g.click("[data-reference-search]");
  await g.waitFor("document.querySelector('[data-reference-status]').textContent.includes('没有')");
  await g.click("[data-reference-selected] button");
  assert.equal(await g.evaluate("document.querySelectorAll('[data-reference-results] button').length"), 0, "removing an old selection cannot restore an old query");
  await g.evaluate("document.querySelector('[data-reference-query]').value='供应商'");
  await g.click("[data-reference-search]");
  await g.waitFor("document.querySelectorAll('[data-reference-results] button').length===1");
  assert.equal(await g.evaluate("document.querySelectorAll('[data-cited-selection]').length"), 0);
  await g.click("[data-reference-results] button");
  await g.evaluate(`(() => { const form=document.querySelector('[data-event-form="concern"]'); for(const [name,value] of Object.entries({title:'交付依赖需要跟进',statement:'请依据这条风险调整演示安排',scope_action:'complete'})){const input=form.elements.namedItem(name);input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));} form.elements.namedItem('blocks_closure').checked=false; })()`);
  await screenshot(b, "goals-picker-zh-light-1440");
  // A reload in between: the form comes back with the object it cites.
  await g.evaluate("document.querySelector('[data-event-form=concern] [name=blocks_closure]').dispatchEvent(new Event('change', { bubbles: true }))");
  await b.reloadPage();
  await b.openGoalWork(goalId);
  await openConcernPicker();
  await g.waitFor("document.querySelector('[data-event-form=concern] [data-form-draft-clear]')?.checkVisibility()");
  assert.deepEqual(await g.evaluate("[document.querySelector('[data-cited-selection] > span')?.textContent, document.querySelector('[data-event-form=concern] [name=title]').value, document.querySelector('[data-event-form=concern] [name=blocks_closure]').checked]"),
    ["供应商交付延期", "交付依赖需要跟进", false]);
  await g.click('[data-event-form="concern"] [type="submit"]');
  await g.waitFor("!document.querySelector('[data-event-form=" + '"concern"' + "]')?.checkVisibility()", 20000);
  const state = await b.web.get<{ concerns: { cited_subjects: unknown; title: string }[] }>(goalsApi + "/" + goalId + "/event-state");
  assert.deepEqual(state.concerns.find(row => row.title === "交付依赖需要跟进")?.cited_subjects, [{ kind: "risk", id: risk.risk_id }]);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + route }, b.sessionId));
  await b.openGoalWork(goalId);
  await g.click("[data-timeline-item]");
  await g.waitFor("Boolean(document.querySelector('[data-goal-cited]'))");
  try { await b.waitFor("document.body.textContent.includes('供应商交付延期')", 20000); } catch(error) { await screenshot(b, "goals-name-failure"); t.diagnostic(await g.evaluate("document.body.innerText")); throw error; }
  await g.evaluate("document.querySelector('[data-goal-cited]').scrollIntoView({block:'center'})");
  await b.waitFor("[...document.querySelectorAll('.surface-slot-body')].some(n => n.textContent.includes('供应商交付延期') && getComputedStyle(n).visibility === 'visible')");
  await screenshot(b, "goals-citation-name");
  for (const locale of ["zh", "en"]) for (const theme of ["light", "dark"]) for (const width of [390, 1024, 1440]) {
    await b.setViewport(width, 1000);
    await b.evaluate(`localStorage.setItem('molis-work:theme','${theme}')`);
    await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=" + locale + "&next=" + encodeURIComponent(route) }, b.sessionId));
    await b.openGoalWork(goalId);
    await openConcernPicker(`goals-entry-menu-${locale}-${theme}-${width}`);
    await g.evaluate("document.querySelector('[data-reference-kind]').value='risk';document.querySelector('[data-reference-query]').value='供应商'");
    await g.click("[data-reference-search]");
    await g.waitFor("document.querySelectorAll('[data-reference-results] button').length===1");
    await g.evaluate("document.querySelector('[data-concern-references]').scrollIntoView({block:'center'})");
    assert.equal(await g.evaluate("document.documentElement.scrollWidth <= innerWidth + 2"), true, "picker fits " + width);
    await screenshot(b, `goals-picker-${locale}-${theme}-${width}`);
  }
});

// Only the OS chooser is replaced: the page, one-shot grant, preview, signed package install and catalog are real.
test("BL Skills: directory choice, preview and confirmed snapshot in the real settings page", { timeout: 180_000 }, async t => {
  const { SkillImportDirectories } = await import("@molis-ai/molis-work-app-local-host/testing");
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome }); assert.ok(b);
  const root = join(b.homeDirectory, "chosen-skills"); await mkdir(join(root, "release-check"), { recursive: true });
  const skillFile = join(root, "release-check", "SKILL.md");
  await writeFile(skillFile, "---\nname: release-check\ndescription: Check a release before sharing it.\napplies_to: both\n---\nRead the release notes and verify the package.\n");
  const select = SkillImportDirectories.prototype.select;
  t.mock.method(SkillImportDirectories.prototype, "select", function (this: InstanceType<typeof SkillImportDirectories>, ...args: Parameters<typeof select>) { (this as unknown as { pick: () => Promise<unknown> }).pick = async () => ({ status: "picked", path: root }); return select.apply(this, args); });
  const route = `/projects/${b.projectId}/settings/kit`;
  for (const locale of ["zh", "en"]) {
    await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=" + locale + "&next=" + encodeURIComponent(route) }, b.sessionId));
    await b.waitFor("!!document.querySelector('[data-kit-act=import-local]')");
    await b.click("[popovertarget=kit-import-menu]");
    await b.click("[data-kit-act=import-local]");
    await b.evaluate("document.querySelector('[data-kit-local-import] select').value='project_directory'");
    await b.click("[data-kit-local-import] > button");
    try { await b.waitFor("document.querySelector('[data-kit-local-import]').textContent.includes('release-check')", 20000); } catch(error) { t.diagnostic(await b.evaluate("document.querySelector('[data-kit-local-import]').innerText")); throw error; }
    for (const theme of ["light", "dark"]) for (const width of [390, 1024, 1440]) {
      await b.setViewport(width, 1000);
      await b.evaluate(`document.documentElement.dataset.theme='${theme}';document.documentElement.dataset.resolvedTheme='${theme}'`);
      await screenshot(b, `skills-preview-${locale}-${theme}-${width}`);
    }
  }
  await writeFile(skillFile, "changed after preview\n");
  await b.click("[data-kit-local-import] .mw-btn--primary");
  await b.waitFor("document.querySelector('[data-kit-local-import]').textContent.includes('release-check') && !document.querySelector('[data-kit-local-import] select')", 20000);
  await screenshot(b, "skills-installed");
  const catalog = await b.web.post<{ skills: { name: string; pack: { plugin_id: string } }[] }>(`/projects/${b.projectId}/api/skills/list`, {});
  assert.ok(catalog.skills.some(s => s.name === "release-check"));
  const savedChoice = async (container: string, state: string) => {
    const field = `${container} input[value="${state}"]`;
    await b.waitFor(`document.querySelector('${field}:checked')?.closest('fieldset')?.matches(':enabled:not([aria-busy=true])')`);
    assert.ok(await b.evaluate(`document.activeElement.matches('${field}')`), "keep keyboard focus on the saved option");
  };
  const press = async (key: string, code: string, windowsVirtualKeyCode: number) => {
    for (const type of ["keyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode }, b.sessionId);
  };
  await b.evaluate("document.querySelector('[data-kit-local-import] input[value=manual]').focus()");
  await press(" ", "Space", 32);
  await savedChoice("[data-kit-local-import]", "manual");
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + route }, b.sessionId));
  const skill = ".kit-rows [data-kit-act=item]";
  await b.waitFor(`!!document.querySelector('${skill}')`);
  await b.evaluate("document.querySelector('[data-kit-search]').focus()");
  await b.command("Input.insertText", { text: "release-check" }, b.sessionId);
  await b.waitFor(`document.querySelector('${skill}')?.innerText.includes('release-check')`);
  await b.click(skill);
  assert.ok(await b.evaluate("document.activeElement.matches('.kit-detail h3')"), "opening a skill focuses its heading");
  await b.waitFor("document.querySelector('[data-kit-skill] input[value=manual]')?.checked");
  await b.evaluate("document.querySelector('[data-kit-skill] input:checked').focus()");
  await press("ArrowLeft", "ArrowLeft", 37);
  await savedChoice("[data-kit-skill]", "auto");
  // Hold only the reply. The change goes through the normal service before the person continues to Read full text.
  await b.evaluate(`{
    const send = window.fetch.bind(window);
    window.fetch = async (url, options) => {
      const response = await send(url, options);
      if (String(url?.url ?? url).endsWith('/api/skills/set')) {
        window.fetch = send;
        await new Promise(resolve => { window.releaseSkillSave = resolve; });
      }
      return response;
    };
  }`);
  await press("ArrowRight", "ArrowRight", 39);
  await b.waitFor("!!window.releaseSkillSave");
  await press("Tab", "Tab", 9);
  const reading = "document.activeElement.matches('[data-kit-skill] [data-sk-body]')";
  assert.ok(await b.evaluate(reading), "Tab reaches Read full text while saving");
  await b.evaluate("releaseSkillSave()");
  await b.waitFor("document.querySelector('[data-kit-skill] input[value=manual]:checked')?.closest('fieldset')?.matches(':enabled:not([aria-busy=true])')");
  assert.ok(await b.evaluate(reading), "saving must not pull focus back from Read full text");
  await b.evaluate("document.querySelector('[data-kit-skill] input:checked').focus()");
  await press("ArrowLeft", "ArrowLeft", 37);
  await savedChoice("[data-kit-skill]", "auto");
  await press("ArrowLeft", "ArrowLeft", 37);
  await savedChoice("[data-kit-skill]", "off");
  await screenshot(b, "skills-keyboard");
  await b.setViewport(390, 844);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + route }, b.sessionId));
  await b.waitFor(`document.querySelector('${skill}')?.checkVisibility()`);
  await b.click(skill);
  assert.ok(await b.evaluate("document.activeElement.matches('.kit-detail h3')"), "enter the detail when it replaces the list");
  await b.click(".kit-detail [data-kit-act=up]");
  assert.ok(await b.evaluate(`document.activeElement.matches('${skill}')`), "return to the selected skill");
});

test("BL Coding: create, inspect dirty removal, confirm and refresh an owned worktree", { timeout: 180_000 }, async t => {
  const { execFileSync } = await import("node:child_process");
  const { access } = await import("node:fs/promises");
  const { openCoding } = await import("./fixtures/coding-browser.js"), { CODING_ON_SHOW } = await import("./fixtures/coding-composer.js");
  const c = await openCoding(t); assert.ok(c); const b = c.owner;
  const repo = join(b.homeDirectory, "coding-first-read");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd: repo, encoding: "utf8" });
  git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "fixture");
  const openDirectories = async () => {
    await c.waitFor("!document.querySelector('[data-coding-worktrees-create]').disabled && !document.querySelector('[data-coding-worktrees-list] section > button:disabled')");
    const shown = () => c.waitFor("document.querySelector('[data-coding-worktrees-dialog]').open");
    await c.click("#coding-head-more-button");
    await c.waitFor("document.querySelector('[data-coding-worktrees-open]').checkVisibility()");
    // The page may still scroll to what the last press did, which puts a menu away: the item is pressed at once.
    await c.evaluate("document.querySelector('[data-coding-worktrees-open]').click()");
    await shown();
  };
  t.after(async () => { await screenshot(b, "coding-final").catch(() => {}); });
  const owner = await c.start("检查独立工作树移除");
  // The footer moves when the first read fills the blank list, even when there are no worktrees.
  const empty = () => c.waitFor("!!document.querySelector('[data-coding-worktrees-list] > p:only-child')", 20000);
  await openDirectories();
  await empty();
  // Where the card sits in the results panel on every frame it shows: nothing may come in above it once it can be pressed.
  await c.evaluate(`(() => { const card = document.querySelector('[data-coding-worktree-reviews]'), at = window.__cardAt = [];
    const frame = () => { if (card.checkVisibility() && card.offsetHeight && at.at(-1) !== card.offsetTop) at.push(card.offsetTop); requestAnimationFrame(frame); }; frame(); })()`);
  await c.click("[data-coding-worktrees-create]");
  const approve =async (phase = "done") => {
    await c.evaluate("document.querySelector('[data-coding-worktree-reviews]').scrollIntoView({block:'center'})");
    await b.waitFor("[...document.querySelectorAll('[data-host-review-slot] [data-agent-review-approve]')].some(n => getComputedStyle(n).visibility === 'visible' && n.getBoundingClientRect().height > 0)", 20000);
    const reviewId = await b.evaluate<string>("[...document.querySelectorAll('[data-host-review-slot] [data-agent-review-approve]')].find(n => getComputedStyle(n).visibility === 'visible').dataset.agentReviewApprove");
    await b.click(`[data-agent-review-approve="${reviewId}"]`);
    await confirmWhenAsked(b, `[data-agent-review-approve="${reviewId}"]`);
    try { await b.waitFor(`document.querySelector('[data-agent-review-item="${reviewId}"]')?.dataset.agentReviewPhase === '${phase}'`, 20000); } catch (error) { t.diagnostic(await b.evaluate("[...document.querySelectorAll('[data-host-review-slot]')].map(n=>n.innerText).join(String.fromCharCode(10))")); throw error; }
  };
  await approve();
  const cardAt = await c.evaluate<number[]>("window.__cardAt");
  assert.equal(cardAt.length, 1, "the review card moved while it could be pressed: " + cardAt.join(", "));
  await openDirectories();
  await c.waitFor("document.querySelectorAll('[data-coding-worktrees-list] section').length===1", 20000);
  const tree = await c.evaluate<string>("document.querySelector('[data-coding-worktrees-list] section p').textContent");
  await writeFile(join(tree, "unfinished.txt"), "preserve until confirmed\n");
  const route = `/projects/${b.projectId}/?openPlugin=${builtinPluginUuid("coding")}&openItem=${owner}`;
  for (const locale of ["zh", "en"]) {
    await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=" + locale + "&next=" + encodeURIComponent(route) }, b.sessionId));
    await b.surfaceReady(builtinPluginUuid("coding"));
    await c.waitFor(`${CODING_ON_SHOW} === ${JSON.stringify(owner)} && document.querySelector('[data-coding-workspace-label]')?.textContent.includes('coding-first-read') && document.querySelector('[data-coding-welcome]')?.textContent.includes('coding-first-read')`);
    await openDirectories();
    try { await c.waitFor("document.querySelectorAll('[data-coding-worktrees-list] section').length===1"); } catch (error) { t.diagnostic(await c.evaluate("document.querySelector('[data-coding-worktrees-dialog]').innerText")); throw error; }
    for (const theme of ["light", "dark"]) for (const width of [390, 1024, 1440]) {
      await b.setViewport(width, 1000);
      await b.evaluate(`document.documentElement.dataset.theme='${theme}';document.documentElement.dataset.resolvedTheme='${theme}'`);
      assert.equal(await c.evaluate("[...document.querySelectorAll('[data-coding-worktrees-dialog], [data-coding-worktrees-dialog] .mw-form__body, [data-coding-worktrees-dialog] .mw-form__footer')].every(n => n.scrollWidth <= n.clientWidth + 2)"), true, "worktree dialog fits " + width);
      await c.evaluate("document.querySelector('[data-coding-worktrees-list]').scrollIntoView({block:'start'})");
      await screenshot(b, `coding-worktree-${locale}-${theme}-${width}`);
    }
  }
  await c.click("[data-coding-worktrees-list] section > button");
  await b.waitFor("[...document.querySelectorAll('[data-host-review-slot]')].some(n => n.textContent.includes('uncommitted') && n.textContent.includes('unfinished.txt') && getComputedStyle(n).visibility === 'visible')", 20000);
  await access(tree);
  await screenshot(b, "coding-dirty-removal-review");
  await approve();
  await openDirectories();
  await empty();
  await assert.rejects(access(tree), { code: "ENOENT" });
  await screenshot(b, "coding-worktree-removed");
  // A's historical receipt cannot announce success for a different B that is still pending or failed.
  await c.click("[data-coding-worktrees-create]");
  await approve();
  await openDirectories();
  await c.waitFor("document.querySelectorAll('[data-coding-worktrees-list] section').length===1");
  const secondTree = await c.evaluate<string>("document.querySelector('[data-coding-worktrees-list] section p').textContent");
  await c.click("[data-coding-worktrees-list] section > button");
  await b.waitFor("!!document.querySelector('[data-host-review-slot] [data-agent-review-reject]')", 20000);
  await openDirectories();
  await c.waitFor("document.querySelectorAll('[data-coding-worktrees-list] section').length===1");
  assert.notEqual(await c.evaluate("document.querySelector('[data-coding-worktrees-status]').textContent"), "Worktree removed", "A's old success is silent while B is pending");
  await writeFile(join(secondTree, "arrived-later.txt"), "changed since the clean removal proposal\n");
  await c.click("[data-coding-worktrees-close]");
  await approve("failed");
  await openDirectories();
  await c.waitFor("document.querySelectorAll('[data-coding-worktrees-list] section').length===1");
  assert.notEqual(await c.evaluate("document.querySelector('[data-coding-worktrees-status]').textContent"), "Worktree removed", "A's old success is silent after B fails");
});
