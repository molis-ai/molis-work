import assert from "node:assert/strict";
import test from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { installedAppearanceChoices } from "@molis-ai/molis-work-service-appearance";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { OPEN_DETAILS } from "./fixtures/assistant-current-work.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openTestHome } from "./fixtures/test-home.js";

function luminance([red, green, blue]: number[]) {
  const channel = (n: number) => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  return 0.2126 * channel(red / 255) + 0.7152 * channel(green / 255) + 0.0722 * channel(blue / 255);
}

test("the person stops a job's open-ended follow-up from its card after the work is idle", async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const project = await home.createProject("Background follow-up");
  const agents = ensureSystemAgentService(home.host, home.home);
  await agents.ready;
  const adapter = agents.agentHost.adapter("prologue"), boards = adapter.collaboration!.boards!;
  const session = await adapter.createSession({ project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, plugin_id: ASSISTANT_PLUGIN_ID,
    install_id: ASSISTANT_INSTALL_ID, title: "Research", role_id: "assistant" });
  const store = home.host.assistantStore!();
  const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "Research", scope: project.project_id, project_ref: project.reference, origin: null });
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
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.command("Page.navigate", { url: home.origin + "/projects/" + project.project_id + "/" });
    await page.wait("document.readyState === 'complete' && document.querySelector('[data-assistant-composer] .mw-composer__input')");
    await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(work.work_id)} } }))`);
    const block = '[data-assistant-block="background"]';
    const stop = block + " button.assistant-side-action";
    await page.wait(`document.querySelector(${JSON.stringify(stop)})`, { describe: "JSON.stringify([document.querySelector('[data-assistant-work-title]')?.textContent, document.querySelector('[data-assistant-block=background]')?.innerHTML, document.querySelector('[data-assistant-problem]')?.textContent])" });
    await page.evaluate(OPEN_DETAILS);
    if (!await page.evaluate(`document.querySelector('${block} details').open`)) await page.click(block + " summary");
    await page.wait(`document.querySelector('${stop}')?.checkVisibility()`);
    // Apply the optional stylesheet just to this card, without saving a preference or replacing the actual button.
    const skins = installedAppearanceChoices().skins.map(({ ref }) => `${ref.id}@${ref.revision}`);
    assert.ok(skins.length >= 5);
    const samples = await page.evaluate<{ name: string; paper: number[]; ink: number[] }[]>(`(async () => {
      const sheet = document.createElement("link");
      sheet.rel = "stylesheet";
      sheet.href = "/assets/ui-skin/folio-1.css";
      const button = document.querySelector('${stop}'), card = button.closest(".assistant-item");
      const ctx = document.createElement("canvas").getContext("2d");
      const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
      const pixel = () => Array.from(ctx.getImageData(0, 0, 1, 1).data);
      const samples = [];
      try {
        await new Promise((resolve, reject) => { sheet.onload = resolve; sheet.onerror = reject; document.head.append(sheet); });
        for (const skin of ${JSON.stringify(skins)}) for (const theme of ["light", "dark"]) {
          card.dataset.uiSkin = skin;
          card.dataset.resolvedTheme = theme;
          ctx.clearRect(0, 0, 1, 1);
          for (const layer of [card, button.parentElement, button]) paint(getComputedStyle(layer).backgroundColor);
          const paper = pixel();
          paint(getComputedStyle(button).color);
          samples.push({ name: skin + " " + theme, paper, ink: pixel() });
        }
        return samples;
      } finally {
        delete card.dataset.uiSkin;
        delete card.dataset.resolvedTheme;
        sheet.remove();
      }
    })()`);
    assert.equal(new Set(samples.map(({ paper, ink }) => JSON.stringify([paper, ink]))).size, skins.length * 2, "all light and dark palettes applied");
    for (const { name, paper, ink } of samples) {
      assert.equal(paper[3], 255, name);
      const a = luminance(paper), b = luminance(ink);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      assert.ok(ratio >= 4.5, `${name} stop-following contrast ${ratio}:1`);
    }
    await page.click(stop);
    await page.wait(`!document.querySelector(${JSON.stringify(stop)})`);
    const ended = (await boards.read(taskboard_id)).find(step => step.node_id === node_id);
    assert.equal(ended?.state, "cancelled");
    assert.ok(ended.ended_by_person);
  } finally { await browser.close(); }
});
