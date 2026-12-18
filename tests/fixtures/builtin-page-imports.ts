import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SourceTextModule } from "node:vm";

// No static application imports here. Even a rejected import counts, including one during catalog initialization.
const imports = new Set<string>();
const intercepted = new Error("Browser entry intercepted before execution");
let control: string | undefined;
const hooks = registerHooks({
  load(url, context, next) {
    if (url.startsWith("file:")) imports.add(url.split(/[?#]/u)[0]!);
    if (url === control) throw intercepted;
    return next(url, context);
  },
});

const home = await mkdtemp(join(tmpdir(), "builtin-pages-"));
process.env.MOLIS_WORK_HOME = home;
try {
  const { serveTestHost } = await import("./test-home.js");
  const served = await serveTestHost(null, { home });
  const clients = new Set<string>();
  let pagesClient: string | undefined;
  try {
    // Check what starting the server loaded before importing its catalog ourselves.
    assert.ok(imports.has(import.meta.resolve("@molis-ai/molis-work-app-local-host")));
    const startup = new Set(imports);
    // This child also exercises the developer-only board, which used to import page renderers as soon as it opened.
    const board = served.origin + "/__ui/catalog/conditions?part=rows&lang=en&text=mixed";
    delete process.env.MOLIS_WORK_DEVELOPER_MODE;
    assert.equal((await fetch(board)).status, 404);
    process.env.MOLIS_WORK_DEVELOPER_MODE = "1";
    const rows = await fetch(board);
    assert.equal(rows.status, 200);
    await rows.text();
    const { BUILTIN_PLUGIN_CATALOG } = await import("@molis-ai/molis-work-app-workbench");
    const { builtinPluginUuid } = await import("./builtin-plugin-uuids.js");
    const goals = builtinPluginUuid("goals"), pages = builtinPluginUuid("pages");
    const coding = builtinPluginUuid("coding");
    const { project_id } = await served.createProject("Browser pages", [goals, pages, coding]);
    const prefix = "/projects/" + project_id;
    const { goal } = await served.web.post<{ goal: { goal_id: string } }>(prefix + "/api/plugins/" + goals + "/goals",
      { title: "Read back this Goal", idempotency_key: "new-goal" });
    for (const [path, plugin] of [["/?openPlugin=" + pages, pages], ["/goals/" + goal.goal_id, goals]] as const) {
      const response = await fetch(served.origin + prefix + path);
      assert.equal(response.status, 200, path);
      assert.ok((await response.text()).includes('data-desktop-surface="' + plugin + '"'), path);
    }
    const comments = await fetch(served.origin + prefix + "/side/" + pages + "/comments");
    assert.equal(comments.status, 200);
    assert.ok((await comments.text()).includes('data-side-view="' + pages + '/comments"'));
    const settings = await fetch(served.origin + "/settings/" + coding + "?project=" + project_id);
    assert.equal(settings.status, 200);
    const { settingsFrameInitial } = await import("./plugin-settings-frame.js");
    assert.equal(settingsFrameInitial(await settings.text()).settings?.project?.project_id, project_id);

    const stage = await fetch(served.origin + prefix + "/api/stage/" + goals + "?goal_id=" + encodeURIComponent(goal.goal_id));
    assert.equal(stage.status, 200);
    assert.equal(stage.headers.get("content-type")?.split(";")[0], "application/json");
    const { page } = await stage.json() as { page: { data: { selected: { goal_id: string } } } };
    assert.equal(page.data.selected.goal_id, goal.goal_id);

    // Link each actual HTTP response as an ES module, without evaluating any browser code.
    for (const { manifest, package_name, workbench } of BUILTIN_PLUGIN_CATALOG) {
      assert.ok(startup.has(import.meta.resolve(package_name + "/registration")), package_name);
      const asset = await fetch(served.origin + "/assets/molis-work-plugins/" + manifest.plugin_uuid + ".js", { headers: { origin: "null" } });
      assert.equal(asset.status, 200, package_name);
      assert.equal(asset.headers.get("access-control-allow-origin"), "null", package_name);
      assert.equal(asset.headers.get("content-type")?.split(";")[0], "text/javascript", package_name);
      const module = new SourceTextModule(await asset.text(), { identifier: asset.url });
      await module.link(specifier => { throw new Error(package_name + " needs an unbundled module " + specifier); });
      assert.ok(Reflect.ownKeys(module.namespace).includes("default"), package_name);
      assert.ok(workbench.clientFactory instanceof URL, package_name);
      clients.add(workbench.clientFactory.href);
      if (manifest.plugin_uuid === pages) pagesClient = workbench.clientFactory.href;
    }
  } finally {
    await served.close();
  }

  // ui.js carries the declarations. The browser entries, editor and document renderers belong in the frame.
  const native = new URL("../../plugins/native/", import.meta.url).href;
  const pageImports = () => [...imports].filter(url => {
    if (clients.has(url) || url.endsWith("/board-specimens.js")) return true;
    if (!url.startsWith(native)) return false;
    const file = url.slice(native.length);
    return file.includes("/browser/") || file.includes("/page/") || file.endsWith("-ui.js") || file.endsWith("/editor-browser.js");
  });
  assert.deepEqual(pageImports(), []);

  // Check the same hook on a served bundle, a document, page helpers and browser-only code.
  assert.ok(pagesClient);
  const controls = [pagesClient, import.meta.resolve("@molis-ai/molis-work-plugin-coding/board-specimens"), import.meta.resolve("@molis-ai/molis-work-plugin-goals/page"),
    new URL("../../plugins/native/coding/src/browser/main/code-paint.ts", import.meta.url).href,
    new URL("./page/timeline.js", import.meta.resolve("@molis-ai/molis-work-plugin-coding")).href,
    new URL("./page/recovery-parts.js", import.meta.resolve("@molis-ai/molis-work-plugin-coding")).href,
  ];
  for (const entry of controls) {
    control = entry;
    await assert.rejects(import(entry), error => error === intercepted);
  }
  assert.deepEqual(pageImports(), controls);
} finally {
  hooks.deregister();
  await rm(home, { recursive: true, force: true });
}
