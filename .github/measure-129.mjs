// One-off comparison, executed only by this integration branch's Linux Actions job.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

assert.equal(process.env.GITHUB_ACTIONS, "true");
const homeDirectory = process.env.MOLIS_WORK_HOME;
assert.ok(homeDirectory && homeDirectory.startsWith(process.env.RUNNER_TEMP + "/comparison-"));
const [mode, build, round] = process.argv.slice(2);
const result = { mode, build, round: Number(round) };
const start = performance.now();
const elapsed = (t) => +(performance.now() - t).toFixed(2);

async function measure() {
  const { createMolisWorkNpmPackageDirectory } = await import("@molis-ai/molis-work-app-local-host");
  if (mode === "package") {
    const destination = join(homeDirectory, "release");
    const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    await createMolisWorkNpmPackageDirectory({ sourceDirectory: process.cwd(), destinationDirectory: destination, sourceRevision: revision });
    const [packed] = JSON.parse(execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--cache", join(homeDirectory, "cache")],
      { cwd: destination, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
    assert.ok(packed.size && packed.unpackedSize);
    Object.assign(result, { revision, archiveBytes: packed.size, unpackedBytes: packed.unpackedSize });
    return;
  }
  await import("@molis-ai/molis-work-app-desktop");
  result.importMs = elapsed(start);
  const { serveHomeRuntime, person } = await import("../tests/fixtures/home-runtime.ts");
  const finish = [];
  const t = { after: (fn) => finish.push(fn) };
  try {
    const listen = performance.now();
    const home = await serveHomeRuntime(t, { homeDirectory });
    result.listenMs = elapsed(listen);
    async function html(path, marker) {
      const before = performance.now();
      const response = await fetch(home.origin + path);
      const body = await response.text();
      const time = elapsed(before);
      assert.equal(response.status, 200);
      assert.ok(body.includes(marker), "missing " + marker);
      return time;
    }
    result.firstHomeMs = await html("/", "molis-work-page-session");
    result.startupMs = +(result.importMs + result.listenMs + result.firstHomeMs).toFixed(2);
    result.repeatHomeMs = await html("/", "molis-work-page-session");
    const { bindActionClient } = await import("@molis-ai/molis-work-contracts/platform/actions");
    const { WORK_BRIEF_PLUGIN_ID: plugin, workBriefActions, WORK_BRIEF_WRITE } = await import("@molis-ai/molis-work-plugin-work-brief");
    const project = await home.project("Winter orders", [plugin]);
    const prefix = "/projects/" + project.project_id;
    const shell = prefix + "/?openPlugin=" + plugin;
    const marker = 'data-work-surface="' + plugin + '"';
    result.projectMs = await html(shell, marker);
    result.repeatProjectMs = await html(shell, marker);
    result.settingsMs = await html(prefix + "/settings/plugins?embed=1", "data-plugin-trust-settings");
    result.repeatSettingsMs = await html(prefix + "/settings/plugins?embed=1", "data-plugin-trust-settings");
    console.info("HTTP comparison", JSON.stringify(result));
    const action = bindActionClient(home.host.actionClient(project.reference), () => person([...WORK_BRIEF_WRITE], project.project_id));
    await action.invoke(workBriefActions.save, { request_id: "first", draft: { claims: [{ text: "On track" }] } });
    const { ChromeHarness } = await import("@molis-ai/molis-work-test-kit/browser");
    const { requiredHeadlessTestBrowser } = await import("../tests/fixtures/dedicated-headless-browser.ts");
    const { pluginFrameBrowser } = await import("../tests/fixtures/plugin-frame-browser.ts");
    const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
    assert.ok(browser);
    t.after(() => browser.close());
    const page = await browser.page();
    await page.viewport(1440, 900);
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: expression => page.evaluate(expression) }, plugin);
    const nav = performance.now();
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=en&next=" + encodeURIComponent(prefix + "/") });
    await page.wait("document.querySelector('[data-plugin-strip]') && window.molisShellStreams?.size");
    result.browserProjectMs = elapsed(nav);
    await page.click("[data-bar-menu=plugins]");
    const open = performance.now();
    await page.click('[data-plugin-strip] [data-plugin-id="' + plugin + '"]');
    await frame.waitFor("document.querySelector('.wb-claim__text')?.textContent.includes('On track')", 30_000);
    result.browserBriefMs = elapsed(open);
  } finally {
    const errors = [];
    for (const callback of finish.reverse()) try { await callback(); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, "comparison cleanup");
  }
}
await measure();
console.info("RESULT129", JSON.stringify(result));
appendFileSync(join(process.env.RUNNER_TEMP, "comparison.jsonl"), JSON.stringify(result) + "\n");
