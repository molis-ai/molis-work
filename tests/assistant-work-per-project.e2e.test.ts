import assert from "node:assert/strict";
import test from "node:test";
import { createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { openWork, putInput, readWork, seedWork, sendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";

// specs/proactive-assistant §12.1 「默认跟随当前项目，允许固定查看某项工作，固定状态与工作归属必须明显」. Before, the work in front was
// one key for the whole Home: a work opened in project A stayed on the bar in project B, and a line typed there reached A's round.
test("§12.1: each project keeps its own work in the bar, and a work opened from elsewhere names where it belongs", { timeout: 180_000 }, async t => {
  const browser = await sendBrowser(t); if (!browser) return;
  const { evaluate, waitFor, navigate, command, sessionId, origin, projectId, web, click } = browser;
  const other = (await createProject(web, "另一个项目")).project_id;
  const visit = async (id: string) => {
    await navigate(() => command("Page.navigate", { url: `${origin}/projects/${id}` }, sessionId));
    await waitFor("!!document.querySelector('[data-assistant-island]') && !!document.querySelector('.workbench-bar')", 20_000);
  };
  // K3: the composer's receiver row reads 「发给：」 before the work's name (#1919: its place first when it is not this page's); a new
  // work is the Assistant, with no mark to start one instead.
  const chip = () => evaluate<string | null>(`(() => { const wrap = document.querySelector('[data-assistant-composer] .mw-composer__to');
    return !wrap || !wrap.querySelector('[data-tag-remove]') ? null : wrap.querySelector('[data-composer-receiver]').textContent; })()`);
  const typed = () => evaluate<string>("document.querySelector('[data-assistant-composer] .mw-composer__input').value");
  const TITLE = "A 项目的工作";

  const work = await seedWork(browser, TITLE);
  await visit(projectId);
  await openWork(browser, work);
  assert.equal(await chip(), `${TITLE}`, "in its own project the work needs no place named");

  // Another project starts from its own: nothing of A's on the bar, in the tabs or waiting to be sent to.
  await visit(other);
  assert.equal(await evaluate(CURRENT_WORK), null);
  await waitFor("!document.querySelector('[data-assistant-composer] .mw-composer__to [data-tag-remove]')");
  assert.equal(await chip(), null, "A's work does not follow the person into B");
  assert.ok(!String(await evaluate(`localStorage.getItem(${JSON.stringify(`molis.assistant.tabs:${other}`)})`)).includes(work), "nor do its tabs");

  // What is said here starts a work here, and A's work does not hear it.
  const before = (await readWork(browser, work)).rounds.length;
  await putInput(browser, "在 B 里说的一句");
  await click("[data-assistant-composer] [data-composer-send]");
  await waitFor(`!!${CURRENT_WORK}`, 15_000);
  const inOther = await evaluate<string>(CURRENT_WORK);
  assert.notEqual(inOther, work);
  const said = await waitWork(browser, inOther, view => view.work.state === "completed");
  assert.deepEqual(said.work.scope, { kind: "project", project_id: other });
  assert.equal((await readWork(browser, work)).rounds.length, before, "A's work has no new round");

  // Back in A, the person is where they left it.
  await visit(projectId);
  await waitFor(`${CURRENT_WORK} === ${JSON.stringify(work)} && document.querySelector('[data-assistant-composer] [data-composer-receiver]').textContent.includes(${JSON.stringify(TITLE)})`);
  assert.equal(await chip(), `${TITLE}`);

  // Opening A's work from B on purpose is allowed, and the bar says where the next line goes: before the title, which may be cut off.
  await visit(other);
  await openWork(browser, work);
  const place = (await readWork(browser, work)).work.scope_title;
  assert.ok(place);
  await waitFor(`document.querySelector('[data-assistant-composer] [data-composer-receiver]').textContent === ${JSON.stringify(`${place} · ${TITLE}`)}`);
  await evaluate("document.querySelector('[data-assistant-composer] .mw-composer__to [data-tag-remove]').click()");
  await waitFor("!document.querySelector('[data-assistant-composer] .mw-composer__to [data-tag-remove]')");

  // The words of a new work stay in the project they were written in (UIC-14: one home draft per project, so switching projects
  // neither loses nor mixes them).
  await visit(projectId);
  // The shell mounts before loadWorks/reload restores the receiver; wait for the actual remembered work before dismissing it.
  await waitFor(`${CURRENT_WORK} === ${JSON.stringify(work)} && document.querySelector('[data-assistant-composer] .mw-composer__to [data-tag-remove]') && document.querySelector('[data-assistant-composer] [data-composer-receiver]').textContent === ${JSON.stringify(TITLE)}`);
  await evaluate("document.querySelector('[data-assistant-composer] .mw-composer__to [data-tag-remove]').click()");
  await putInput(browser, "只想在 A 里新开的一件事");
  await waitFor(`localStorage.getItem(${JSON.stringify(`molis.assistant.new-draft:${projectId}`)}) === '只想在 A 里新开的一件事'`);
  await visit(other);
  assert.equal(await typed(), "", "they do not come along");
  await visit(projectId);
  assert.equal(await typed(), "只想在 A 里新开的一件事", "and are there on the way back");

  // The chooser, where the project in view changes without a new page, follows the same memory.
  await openWork(browser, work);
  await navigate(() => command("Page.navigate", { url: `${origin}/` }, sessionId));
  await waitFor("!!document.querySelector('.chooser')");
  await click(`#row-${projectId}`);
  await waitFor(`document.querySelector('[data-assistant-composer] [data-composer-receiver]').textContent === ${JSON.stringify(`${TITLE}`)}`);
  await click(`#row-${other}`);
  // B keeps what was last chosen there: A's work was taken off its bar above, and no conversation stands in for it.
  await waitFor(`${CURRENT_WORK} === null && !document.querySelector('[data-assistant-composer] .mw-composer__to [data-tag-remove]')`);
  assert.notEqual(await chip(), TITLE, "selecting another project takes A's work off the bar");
});

test("§12.1: a personal work started on a project page stays that project's, and says it is personal", { timeout: 120_000 }, async t => {
  const browser = await sendBrowser(t); if (!browser) return;
  const { waitFor, navigate, command, sessionId, origin, projectId, evaluate } = browser;
  const work = await seedWork(browser, "我个人的一件事", "personal");
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}` }, sessionId));
  await waitFor("!!document.querySelector('[data-assistant-island]') && !!document.querySelector('.workbench-bar')", 20_000);
  await openWork(browser, work);
  await waitFor(`document.querySelector('[data-assistant-composer] [data-composer-receiver]').textContent === '个人 · 我个人的一件事'`);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}` }, sessionId));
  await waitFor("!!document.querySelector('[data-assistant-island]')", 20_000);
  assert.equal(await evaluate(CURRENT_WORK), work, "a reload keeps it in front");
});
