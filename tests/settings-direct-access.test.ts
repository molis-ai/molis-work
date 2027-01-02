import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { hostInstaller } from "@molis-ai/molis-work-app-local-host";
import { PLATFORM_SETTINGS_REGISTRY } from "@molis-ai/molis-work-app-workbench/testing";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { Session } from "node:inspector/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

// Settings are part of the workbench (specs/artifact-positioning S6). A settings address a person opens directly (the
// address bar, a bookmark, a reload: a page navigation) opens a project's workbench with that page in its settings;
// the workbench and its scripts read the same addresses with fetch and still get the page itself.
const NAVIGATION = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

async function server(t: test.TestContext, projectCount: number) {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-settings-direct-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: directory });
  const projects = [];
  for (let index = 0; index < projectCount; index++) projects.push(await catalog.createProject({ display_name: `设置直达 ${index + 1}`, actor_id: "fixture-user" }));
  catalog.close();
  const webServiceManager = hostInstaller.webService({ homeDirectory: directory, userHomeDirectory: directory, platform: "linux" });
  const detect = t.mock.method(webServiceManager, "detect");
  const runtimeIntegrationService = hostInstaller.runtimeIntegrations({
    homeDirectory: directory, userHomeDirectory: directory,
    runtimeExecutables: { codex: null, "claude-code": null, opencode: null, "pi-agent": null, "grok-build": null },
  });
  const web = createMolisWorkWebServer({ homeDirectory: directory, webServiceManager, runtimeIntegrationService, controlToken: "settings-direct-test-control-token-0123456789" });
  await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => web.close((error) => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  const address = web.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  // node:http, because fetch will not send the Sec-Fetch-* headers a browser sets on a page navigation.
  const open = (path: string, headers: Record<string, string> = NAVIGATION) => new Promise<Answer>((resolve, reject) => {
    request(origin + path, { headers }, (response) => {
      let text = ""; response.setEncoding("utf8");
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, location: response.headers.location ?? null, text }));
    }).on("error", reject).end();
  });
  return { projects, open, detect };
}

interface Answer { status: number; location: string | null; text: string }

const landing = (answer: Answer) => {
  assert.equal(answer.status, 302);
  const url = new URL(answer.location!, "http://x");
  return { pathname: url.pathname, settingsPath: url.searchParams.get("settingsPath") };
};

test("a project's settings page opened directly opens its workbench on that page; fetches still get the page", async t => {
  const { projects: [project], open } = await server(t, 1);
  const prefix = `/projects/${project!.project_id}`;
  assert.deepEqual(landing(await open(`${prefix}/settings/guidance`)), { pathname: `${prefix}/`, settingsPath: `${prefix}/settings/guidance` });
  assert.deepEqual(landing(await open(`${prefix}/settings/planning/new`)), { pathname: `${prefix}/`, settingsPath: `${prefix}/settings/planning/new` });
  const fetched = await open(`${prefix}/settings/guidance`, {});
  assert.equal(fetched.status, 200);
  assert.match(fetched.text, /data-guidance-form/);
  const embedded = await open(`${prefix}/settings/guidance?embed=1`);
  assert.equal(embedded.status, 200, "the workbench's own fragment request is never sent away");
  const retiredRules = await open(`${prefix}/settings/rules`, {});
  assert.equal(retiredRules.status, 302);
  assert.equal(retiredRules.location, `/settings/authorizations?view=project-rules&project=${encodeURIComponent(project!.project_id)}`);
});

test("a global settings page opened directly opens the named project's workbench, or else one there is", async t => {
  const { projects: [first, second], open } = await server(t, 2);
  assert.deepEqual(landing(await open(`/settings/appearance?project=${second!.project_id}`)),
    { pathname: `/projects/${second!.project_id}/`, settingsPath: "/settings/appearance" });
  // The personal space every Home has (batch 106) is a place a settings page may name too; one nobody named or opened is not the landing.
  assert.deepEqual(landing(await open(`/settings/appearance?project=${PERSONAL_SPACE_PROJECT_ID}`)),
    { pathname: `/projects/${PERSONAL_SPACE_PROJECT_ID}/`, settingsPath: "/settings/appearance" });
  const unnamed = landing(await open("/settings/runtimes"));
  assert.equal(unnamed.settingsPath, "/settings/runtimes", "a global page stays global inside the project's workbench");
  assert.ok([first, second].some((project) => unnamed.pathname === `/projects/${project!.project_id}/`));
  const fetched = await open("/settings/appearance", {});
  assert.equal(fetched.status, 200);
  // 全部能力 is a settings page too; its `project` is the scope the page shows, so it stays in the page's address.
  assert.deepEqual(landing(await open(`/settings/library?project=${first!.project_id}&q=functions`)),
    { pathname: `/projects/${first!.project_id}/`, settingsPath: `/settings/library?project=${first!.project_id}&q=functions` });
});

// Count calls in the actual HTTP process, including helpers that can return before opening the catalog.
// Each snapshot resets V8's counters. Standalone requests below exercise both discovery paths as controls.
async function settingsCalls(t: test.TestContext) {
  const session = new Session();
  session.connect();
  t.after(() => session.disconnect());
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true });
  const names = new Set(["settingsProjects", "pluginMembership", "projectShownJudge", "discoverDynamicSettingsPlugins", "discoverHomeSettingsPlugins"]);
  return async () => {
    const { result } = await session.post("Profiler.takePreciseCoverage");
    const called = new Set<string>();
    for (const script of result) {
      if (!script.url.endsWith("/web-plugin-settings.js") && !script.url.endsWith("/web-project-settings.js")) continue;
      for (const { functionName, ranges } of script.functions) {
        if (names.has(functionName) && ranges[0]!.count > 0) called.add(functionName);
      }
    }
    return called;
  };
}

test("only project-independent platform embeds skip the project list, and only diagnostics detects the service", async t => {
  const { projects: [project], open, detect } = await server(t, 1);
  const projectId = project!.project_id;
  const calls = await settingsCalls(t);
  const read = async (path: string, expected: string[], detections = 0) => {
    detect.mock.resetCalls();
    const page = await open(path, {});
    assert.deepEqual(await calls(), new Set(expected), path);
    assert.equal(detect.mock.callCount(), detections, path);
    assert.equal(page.status, 200, path);
    const content = page.text.split('class="settings-content">')[1]?.split("</main>")[0];
    assert.ok(content, path);
    return { html: page.text, content };
  };
  const projectNav = ["settingsProjects", "pluginMembership", "projectShownJudge", "discoverDynamicSettingsPlugins"];
  const homeNav = ["settingsProjects", "pluginMembership", "discoverHomeSettingsPlugins"];
  for (const [section, marker] of [["models", "data-model-settings"], ["subscription", "data-subscription-settings"]] as const) {
    const path = `/settings/${section}`;
    const standalone = await read(path, homeNav);
    assert.match(standalone.html, /<nav class="settings-navigation/);
    assert.ok(standalone.content.includes(marker));
    const scoped = await read(`${path}?project=${projectId}&embed=0`, projectNav);
    assert.ok(scoped.html.includes(`href="/settings/appearance?project=${projectId}"`));
    const embedded = await read(path + "?embed=1", []);
    assert.equal(embedded.content.trim(), standalone.content.trim(), "the workbench receives the same panel, including its help");
    const shell = embedded.html.replace(embedded.content, ""); // The panel itself carries help as JSON.
    assert.doesNotMatch(shell, /<nav\b|<script\b/, "no second navigation or page boot in the panel response");
  }
  const independent = new Map([
    ["models", "data-model-settings"], ["subscription", "data-subscription-settings"], ["appearance", "data-ui-language"],
    ["sync", "data-sync-settings"], ["notifications", "data-notification-data"], ["prompts", "data-prompt-settings"], ["kit", "data-kit-settings"],
  ]);
  for (const { id } of PLATFORM_SETTINGS_REGISTRY) {
    await t.test(id, async () => {
      const marker = independent.get(id);
      const { html, content } = await read(`/settings/${id}?embed=1&project=${projectId}`,
        marker ? [] : ["settingsProjects"], id === "diagnostics" ? 1 : 0);
      if (marker) assert.ok(content.includes(marker));
      const body = html.match(/<body[^>]*>/)?.[0];
      assert.ok(body);
      assert.equal(body.includes(`data-project-id="${projectId}"`), !independent.has(id));
      if (id === "storage") assert.ok(content.includes(`href="/projects/${projectId}/settings/plugins"`));
      if (id === "usage") {
        const names = JSON.parse(content.match(/data-usage-names="([^"]+)"/)![1]!.replaceAll("&quot;", '"'));
        assert.ok(names.project.some(([key, name]: string[]) => key === projectId && name === project!.display_name));
      }
      if (id === "assistant") assert.ok(content.includes(`href="/settings/usage?project=${projectId}"`));
      if (id === "history") assert.ok(content.includes(`href="/settings/diagnostics?project=${projectId}"`));
      if (id === "library" || id === "history") assert.ok(content.includes(`<option value="${projectId}" selected>`));
      if (id === "diagnostics") assert.match(content, /id="web-service-state"/);
    });
  }
  const plugin = await read(`/settings/${SHELF_PLUGIN_ID}?embed=1&project=${projectId}`, projectNav);
  assert.match(plugin.content, /data-plugin-slot="workbench\.settings"/);
});

// SDIR-02
test("global settings links open their own pages in the selected project, with no intermediate page", async t => {
  const { projects: [project], open } = await server(t, 1);
  const scope = `?project=${project!.project_id}`;
  const directory = await open(`/settings/appearance${scope}`, {});
  const nav = (page: Answer) => page.text.split('class="settings-nav-body">')[1]?.split("</nav>")[0] ?? "";
  const links = nav(directory);
  const device = ["sync", "storage", "deleted", "history", "diagnostics", "update"];
  assert.deepEqual([...links.matchAll(/href="\/settings\/([a-z-]+)\?/gu)].map(match => match[1]).filter(id => device.includes(id!)), device);
  for (const id of ["sync", "storage", "deleted", "update", "work-records", "prompts", "library", "judgment-rules", "evaluation", "history", "diagnostics", "kit", "tools", "mcp", "scenes"]) {
    const path = `/settings/${id}${scope}`;
    assert.ok(links.includes(`href="${path}"`), path);
    // A navigation opens this project's workbench. Only pages that filter their data by project keep it in the inner address.
    const settingsPath = ["library", "judgment-rules", "history"].includes(id) ? path : `/settings/${id}`;
    assert.deepEqual(landing(await open(path)), { pathname: `/projects/${project!.project_id}/`, settingsPath });
    const page = await open(path, {});
    assert.equal(page.status, 200, path);
    const selected = nav(page).match(/<a [^>]*aria-current="page"[^>]*>/g);
    assert.equal(selected?.length, 1, path);
    assert.ok(selected![0]!.includes(`href="${path}"`), path);
    assert.ok(!page.text.includes('class="settings-breadcrumb"'), path);
    if (["kit", "tools", "mcp", "scenes", "library"].includes(id)) {
      assert.ok(page.text.includes(`data-kit-section="${id}"`), path);
      assert.equal(page.text.includes('data-kit-act="skill-new"'), id === "kit", path);
    }
    if (id === "history") assert.ok(page.text.split('class="settings-content">')[1]?.includes(`href="/settings/diagnostics${scope}"`));
  }
  assert.equal((await open("/settings/developer?embed=1", {})).status, 404);
});

test("embedded capability pages refuse a missing project and direct navigation still opens the workbench", async t => {
  const { projects: [project], open } = await server(t, 1);
  for (const section of ["library", "history"]) {
    const reply = await open(`/settings/${section}?embed=1&project=missing`, {});
    assert.equal(reply.status, 404);
    assert.equal(JSON.parse(reply.text).code, "actions.missing");
  }
  for (const section of ["models", "subscription"]) {
    assert.deepEqual(landing(await open(`/settings/${section}?project=${project!.project_id}`)),
      { pathname: `/projects/${project!.project_id}/`, settingsPath: `/settings/${section}` });
  }
});

test("with no project yet, a global settings page is shown as it is", async t => {
  const { open } = await server(t, 0);
  const page = await open("/settings/appearance");
  assert.equal(page.status, 200);
  assert.match(page.text, /<body class="settings-page/);
});

// Batch 106: every Home has the personal space. Pages opened from it resolve and label it; the person's own project list does not show it.
test("the personal space is a place settings pages name and show, but not a row of the person's project list", async t => {
  const { open } = await server(t, 0);
  const library = await open(`/settings/library?project=${PERSONAL_SPACE_PROJECT_ID}`, {});
  assert.equal(library.status, 200);
  assert.match(library.text, new RegExp(`<option value="${PERSONAL_SPACE_PROJECT_ID}" selected>`), "the scope picker keeps the personal space chosen");
  const projects = await open("/settings/projects", {});
  assert.equal(projects.status, 200);
  assert.doesNotMatch(projects.text, new RegExp(`data-project-row="${PERSONAL_SPACE_PROJECT_ID}"`), "the personal space is not one of the person's projects");
  assert.match(projects.text, /data-project-pane="create" aria-labelledby/, "with no project of their own, creating one is what the page shows");
  assert.doesNotMatch(projects.text, /data-demo-action="create"/);

  // Batch 110-1e: the personal space is a plain partition with its own layer, so authorizations lists it as a space;
  // "home" stays the person-level layer that follows the person.
  const authEmpty = await open("/settings/authorizations", {});
  assert.equal(authEmpty.status, 200);
  assert.match(authEmpty.text, /<option value="home"/);
  assert.match(authEmpty.text, new RegExp(`<option value="${PERSONAL_SPACE_PROJECT_ID}"`), "the personal space is listed as its own space");
  const authFromPersonal = await open(`/settings/authorizations?project=${PERSONAL_SPACE_PROJECT_ID}`, {});
  assert.equal(authFromPersonal.status, 200);
  assert.match(authFromPersonal.text, new RegExp(`<option value="${PERSONAL_SPACE_PROJECT_ID}" selected>`), "opening authorizations from the personal space selects that space");
  assert.doesNotMatch(authFromPersonal.text, /<option value="home" selected>/, "the person layer is not the personal space");
  const rulesEmpty = await open("/settings/authorizations?view=project-rules", {});
  assert.equal(rulesEmpty.status, 200);
  assert.match(rulesEmpty.text, new RegExp(`<option value="${PERSONAL_SPACE_PROJECT_ID}" selected>`), "with no project of their own, project rules shows the personal space");
  const memoryEmpty = await open("/settings/memory", {});
  assert.equal(memoryEmpty.status, 200);
  assert.deepEqual(memoryProjects(memoryEmpty.text), [], "there is no project to pick from yet, and the personal space is a choice of its own");
});

test("authorizations and project rules list every space, the personal space included, and memory the projects to pick from", async t => {
  const { projects: [first], open } = await server(t, 1);
  const auth = await open("/settings/authorizations", {});
  assert.equal(auth.status, 200);
  assert.match(auth.text, new RegExp(`<option value="${PERSONAL_SPACE_PROJECT_ID}"`));
  assert.match(auth.text, new RegExp(`<option value="${first!.project_id}"`));

  const rules = await open("/settings/authorizations?view=project-rules", {});
  assert.equal(rules.status, 200);
  assert.match(rules.text, new RegExp(`<option value="${PERSONAL_SPACE_PROJECT_ID}"`));
  assert.match(rules.text, new RegExp(`<option value="${first!.project_id}"`));

  const memory = await open("/settings/memory", {});
  assert.equal(memory.status, 200);
  assert.deepEqual(memoryProjects(memory.text), [first!.project_id], "the projects to pick from; the personal space is a choice of its own");
});

function memoryProjects(html: string): string[] {
  const matched = /data-memory-projects="([^"]*)"/u.exec(html);
  assert.ok(matched, "the memory page lists the projects a memory can be used in");
  return (JSON.parse(matched[1]!.replaceAll("&quot;", '"').replaceAll("&amp;", "&")) as Array<{ project_id: string }>).map(item => item.project_id);
}
