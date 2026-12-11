import assert from "node:assert/strict";
import test from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { OPEN_DETAILS } from "./fixtures/assistant-current-work.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openTestHome } from "./fixtures/test-home.js";

test("the person stops a job's open-ended follow-up from its card after the work is idle", async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const project = await home.createProject("Background follow-up");
  const agents = ensureSystemAgentService(home.host, home.home);
  await agents.ready;
  const adapter = agents.agentHost.adapter("prologue"), boards = adapter.collaboration!.boards!;
  const session = await adapter.createSession({ project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
    install_id: "fixture", title: "Research", workspace: "business", role_id: "assistant" });
  const store = home.host.assistantStore!();
  const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "Research", scope: { kind: "project", project_id: project.project_id }, project_ref: project.reference, origin: null });
  const { taskboard_id } = await boards.open({ session_id: session.session_id, title: work.title });
  store.update(LOCAL_PERSON_ACTOR_ID, work.work_id, null, { taskboard_id, session_id: session.session_id });
  const { node_id } = await boards.follow({ taskboard_id, key: `${work.work_id}.0123456789abcdef`, job_id: "research", title: "Research results",
    every: { first_ms: 300_000, max_ms: 300_000 }, query: { action: { capability_id: "fixture.jobs.status", provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278" },
      input: { id: "research" }, path: ["state"], done: ["done"], failed: ["failed"] } });
  const jobView = await home.web.get<AssistantWorkView>(`/projects/${project.project_id}/api/assistant/works/${work.work_id}`);
  assert.deepEqual(jobView.jobs?.map(job => [job.node_id, job.state]), [[node_id, "running"]]);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.command("Page.navigate", { url: home.origin + "/projects/" + project.project_id + "/" });
    await page.wait("document.readyState === 'complete' && document.querySelector('[data-assistant-composer] .mw-composer__input')");
    await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(work.work_id)} } }))`);
    const block = '[data-assistant-block="background"]';
    const stop = block + " button.assistant-side-action";
    await page.wait(`document.querySelector(${JSON.stringify(stop)})`, { describe: "JSON.stringify([document.querySelector('[data-assistant-work-title]')?.textContent, document.querySelector('[data-assistant-block=background]')?.innerHTML, document.querySelector('[data-assistant-problem]')?.textContent])" });
    await page.evaluate(OPEN_DETAILS);
    if (!await page.evaluate(`document.querySelector('${block} details').open`)) await page.click(block + " summary");
    await page.click(stop);
    await page.wait(`!document.querySelector(${JSON.stringify(stop)})`);
    const ended = (await boards.read(taskboard_id)).find(step => step.node_id === node_id);
    assert.equal(ended?.state, "cancelled");
    assert.ok(ended.ended_by_person);
  } finally { await browser.close(); }
});
