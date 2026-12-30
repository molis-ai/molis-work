import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { LIMIT } from "./fixtures/after-write-round.js";
import { asideReply } from "./fixtures/background-calls.js";
import { CODING_OPEN } from "./fixtures/coding-composer.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { STEADY_MS } from "./fixtures/steady-press.js";

// It goes on once the test lets it, so what the page does meanwhile is seen.
const LINT = "until [ -f .go ]; do sleep 0.1; done; file=$(node -p 'JSON.parse(require(\"fs\").readFileSync(0)).tool_input.file_path'); grep -q TODO \"$file\" && { echo \"$file: leaves a TODO\" >&2; exit 1; }; exit 0";
const hooks = JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", name: "Page rules", command: LINT }] }] } });

// 115-3: what a conversation says of the person's checks. The card that asks about the repository's is the shell's own, over a place Coding keeps:
// the framed page names the round and hears what was decided; it holds no command and no switch (S-42).
test("115-3: a repository's checks are asked about after the round and looked at once turned on; a step a broken check held goes on by the person's word", { ...LIMIT, timeout: 300_000 }, async t => {
  const steps = [{ name: "write", input: { path: "src/cap.ts", text: "export const cap = 50; // TODO full\n" } }, "The cap is 50 now.",
    { name: "write", input: { path: "src/full.ts", text: "export const full = 'Full';\n" } }, "Said so on the button.",
    { name: "write", input: { path: "deploy/prod.yml", text: "version: 2\n" } }, "The release config waits.",
    { name: "write", input: { path: "deploy/prod.yml", text: "version: 2\n" } }, "The release config is updated."];
  const home = await codingProductHost(t, request => {
    const aside = asideReply(JSON.stringify(request));
    if (aside) return cogniaModelResponse(aside);
    const step = steps.shift() ?? "Nothing left.";
    return typeof step === "string" ? cogniaModelResponse(step) : cogniaScriptedResponse(step);
  }, { memoryExtractAside: true });
  const project = home.project.project_id, api = "/api/plugins/" + CODING_PLUGIN_ID, checks = `/projects/${project}/api/agent/checks`;
  await mkdir(join(home.directory, ".molis"), { recursive: true });
  await writeFile(join(home.directory, ".molis/hooks.json"), hooks);
  const { session } = await home.web.post<{ session: { session_id: string } }>("/projects/" + project + api + "/sessions", { title: "Signup cap" });
  const adapter = ensureSystemAgentService(home.host, home.home).agentHost.adapter("prologue");
  const list = () => adapter.checks!.read({ project_id: project, workspace_id: home.workspaceId, folder: home.directory, read_only: false });
  const round = async (task: string) => {
    const started = await home.call<{ run: { ref: AgentRunRef } }>(project, api + "/sessions/" + session.session_id + "/runs", { task, intent: "execute", workspace_id: home.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal((await home.ended(started.body.run.ref)).phase, "completed");
    return started.body.run.ref;
  };
  const first = await round("Cap signups at 50.");

  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const shot = async (name: string) => {
      if (!shouldSaveReviewScreenshots()) return;
      for (const theme of ["dark", "light"]) {
        await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: theme }] });
        await page.wait(`getComputedStyle(document.body).colorScheme.includes(${JSON.stringify(theme)})`);
        await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `115-3-${name}-${theme}.png`));
      }
    };
    await page.viewport(1280, 860);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const host = { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const frame = await pluginFrameBrowser(t, host, CODING_PLUGIN_ID), lang = process.env.MOLIS_WORK_SHOT_LANG ?? "en";
    const link = '[data-coding-session="' + session.session_id + '"]', open = async () => {
      await page.command("Page.navigate", { url: home.origin + `/locale?lang=${lang}&next=` + encodeURIComponent("/projects/" + project + "/?openPlugin=" + CODING_PLUGIN_ID) });
      await frame.waitFor(`document.querySelector(${JSON.stringify(link)})?.checkVisibility()`, 90_000);
      await frame.click(link);
      await page.wait(CODING_OPEN, { timeoutMs: 30_000 });
    };
    await open();

    // Nothing of the repository's ran, the round says so, and the platform asks under it with the whole command.
    const area = ".checks-area", control = (name: string) => `${area} [data-framed-control="${name}"]`;
    await page.wait(`!!document.querySelector('${area}')?.checkVisibility()`, { timeoutMs: 30_000 });
    assert.equal(await page.evaluate(`document.querySelector('${area} code').textContent`), LINT);
    assert.equal(await frame.evaluate("document.querySelector('[data-coding-checks]').childElementCount"), 0, "the page holds only the empty place");
    assert.deepEqual((await adapter.read(first)).checks, { runs: [], unseen: 1 });
    await shot("asked");
    // The reader stays open beside the conversation while the repository catches up with this finished turn.
    await page.viewport(1660, 860);
    const say = pageTextForPacks(lang, [shippedPagePack("coding", lang)]);
    const evidence = "document.querySelector('[data-coding-verdict] .coding-verdict-evidence')?.innerText";
    const pending = say("coding.checks.unseen", { count: 1 }), failed = say("coding.checks.failed", { name: "Page rules" });
    const review = async () => {
      await frame.click(`[data-run="${first.run_id}"] [data-coding-after] .mw-made__name[data-coding-change-open]`);
      await frame.waitFor(`${evidence}?.includes(${JSON.stringify(pending)})`, 30_000);
    };
    await review();
    await frame.evaluate("document.querySelector('[data-coding-checks]').scrollIntoView({ block: 'nearest' })");
    // A script cannot press it for the person: only a real press on the whole card, once it has been there to be read, turns anything on.
    await page.evaluate(`document.querySelector('${control("decide:all")}').click()`);
    assert.deepEqual((await list()).checks.map(row => row.on), [false]);
    await page.wait(`!document.querySelector('${control("decide:all")}').matches('[aria-disabled=true]')`);
    await new Promise(resolve => setTimeout(resolve, STEADY_MS + 200));
    await page.click(control("decide:all"));
    // The page is opened again while the check runs: it goes on waiting for it, and what came of it is there.
    const waiting = `document.querySelector('${area} [role=status]')?.checkVisibility()`;
    await page.wait(waiting, { timeoutMs: 30_000 });
    await open();
    await page.wait(waiting, { timeoutMs: 30_000 });
    // Its changes are looked at again too: the open review takes the result in by itself.
    await review();
    await writeFile(join(home.directory, ".go"), "");
    await frame.waitFor("!document.querySelector('[data-coding-checks]') && /Page rules/.test(document.querySelector('[data-reading-key^=\"own-check:\"]')?.textContent ?? '')", 60_000)
      // The frame's own words say nothing of the shell's card or of what the Host did, and one of the two is where this went wrong.
      .catch(async cause => { throw new Error(JSON.stringify({ card: await page.evaluate(`document.querySelector('${area}')?.innerText ?? null`), round: (await adapter.read(first)).checks, on: (await list()).checks.map(row => row.on) }), { cause }); });
    const caught = (await adapter.read(first)).checks!;
    assert.deepEqual([caught.unseen, caught.runs.map(run => [run.display_name, run.state, run.files])], [undefined, [["Page rules", "failed", ["src/cap.ts"]]]]);
    await frame.waitFor(`${evidence}?.includes(${JSON.stringify(failed)})`, 30_000);
    assert.ok(!(await frame.evaluate<string>(evidence)).includes(pending));
    await frame.click("[data-review-do=accepted]");
    await frame.waitFor("document.querySelector('[data-review-do=revisit]')?.checkVisibility()", 30_000);
    assert.ok((await frame.evaluate<string>(evidence)).includes(failed));
    await frame.click("[data-coding-change-close]");
    await page.viewport(1280, 860);
    await shot("caught-up");

    // The person's own check that cannot run holds the step; the card says why, and turning it off there lets the AI go on.
    await home.web.post(checks, { save: { display_name: "Release guard", when: "before-step", steps: "edit", command: "no-such-guard" }, shared: false });
    await home.web.post(checks, { turn: (await list()).checks.find(row => row.display_name === "Release guard")!.check_id, on: false });
    await round("Say when it is full.");
    await home.web.post(checks, { turn: (await list()).checks.find(row => row.display_name === "Release guard")!.check_id, on: true });
    await round("Ship it.");
    await page.wait(`!!document.querySelector('${control("skip")}')?.checkVisibility()`, { timeoutMs: 60_000 });
    await shot("held");
    await new Promise(resolve => setTimeout(resolve, STEADY_MS + 200));
    await page.click(control("skip"));
    const written = async () => (await readFile(join(home.directory, "deploy/prod.yml"), "utf8").catch(() => "")) === "version: 2\n";
    for (let wait = 0; !(await written()); wait += 1) { assert.ok(wait < 300, "the step went on"); await new Promise(resolve => setTimeout(resolve, 100)); }
    assert.deepEqual((await list()).checks.map(row => [row.display_name, row.on]).sort(), [["Page rules", true], ["Release guard", false]]);
    await shot("went-on");
  } finally { await browser.close(); }
});

test("Coding settings: opening and cancelling a check returns focus without saving a command", { timeout: 120_000 }, async t => {
  const home = await codingProductHost(t, () => cogniaModelResponse("OK"));
  const project = home.project.project_id;
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1280, 860);
    await page.command("Page.navigate", { url: `${home.origin}/settings/${CODING_PLUGIN_ID}?project=${project}` });
    const add = '[data-checks] [data-checks-act="new"]';
    await page.wait(`document.querySelector('${add}')?.checkVisibility()`);
    for (const width of [1280, 390]) {
      if (width === 390) await page.viewport(width, 800);
      await page.click(add);
      await page.wait(`document.activeElement.matches('[data-checks-list] [data-checks-field="command"]')`);
      assert.equal(await page.evaluate("document.activeElement.value"), "");
      await page.command("Input.insertText", { text: "pnpm typecheck" });
      assert.equal(await page.evaluate("document.activeElement.value"), "pnpm typecheck");
      await page.click('[data-checks] [data-checks-act="cancel"]');
      await page.wait(`document.activeElement.matches('${add}') && !document.querySelector('[data-checks-form]')`);
      const result = await home.call<{ checks: unknown[] }>(project, "/api/agent/checks");
      assert.equal(result.status, 200);
      assert.deepEqual(result.body.checks, [], `cancel at ${width}px did not add a check`);
    }
  } finally { await browser.close(); }
});
