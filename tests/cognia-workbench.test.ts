import { pluginDocuments } from "./fixtures/plugin-documents.js";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { pluginWorkbenchClientAsset } from "@molis-ai/molis-work-app-workbench";
import { renderMolisWorkWorkbenchClientScript } from "./workbench-renderer-fixture.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

test("RAC-43: the Host keeps one Cognia Runtime surface and loads its registered client on demand", async t => {
  // Cognia is a partition plugin (batch 108): it shows in a project that has it and goes when the project takes it out.
  const f = await serveHomeRuntime(t), project = await f.project("One knowledge stage", ["cognia"]);
  const membership = async (method: "POST" | "DELETE") => {
    const { projects } = await (await f.request("/api/settings/project-plugins")).json() as { projects: Array<{ project_id: string; revision: string }> };
    const expected_revision = projects.find(row => row.project_id === project.project_id)!.revision;
    return f.request(`/api/settings/projects/${project.project_id}/plugins`, { method, body: { plugin_id: "cognia", expected_revision } });
  };
  const page = async (surfaces = 1) => {
    const response = await f.request(`/projects/${project.project_id}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.equal([...html.matchAll(/data-work-surface="cognia"/g)].length, surfaces);
    return html + pluginDocuments(html).join("\n");
  };
  const html = await page();
  assert.match(html, /data-cognia="workbench"/);
  assert.match(html, /data-work-surface="cognia"/);
  assert.match(html, /data-cognia-action="import"/);
  assert.match(html, /data-cognia-workspace/);
  assert.equal((await membership("DELETE")).status, 200);
  assert.doesNotMatch(await page(0), /data-cognia="workbench"/, "taken out of the project, its surface goes too");
  assert.equal((await membership("POST")).status, 200);
  assert.match(await page(), /data-cognia="workbench"/);
  const script = renderMolisWorkWorkbenchClientScript();
  assert.doesNotMatch(script, /data-cognia=workbench/);
  assert.match(script, /\/assets\/molis-work-plugins\//);
  const client = pluginWorkbenchClientAsset("cognia");
  assert.ok(client, "the registered surface must have a loadable client asset");
  assert.match(client, /data-cognia=workbench/);
  // The built client asks the Host for its route and never names the plugin; the form of the call is read from the source, not from
  // what the minifier made of it.
  assert.match(client, /\.pluginRoute\(/);
  assert.doesNotMatch(client, /1057ecf4-58a6-4c70-9d49-8f55c16483f6/);
  const browser = "plugins/native/cognia/src/browser";
  assert.match(readFileSync(join(browser, "request.ts"), "utf8"), /host\.pluginRoute\(\s*"\/library"/, "library requests are built from the Host's own plugin route");
  assert.deepEqual(readdirSync(browser).filter(file => /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|\/api\/plugins/u.test(readFileSync(join(browser, file), "utf8"))), [], "no browser module writes the plugin id or a plugin route");
});

test("directory_preview@3: the Cognia page sends the granted directory root as a stable local: locator", () => {
  // ac-review 6380443185: the action contract alone does not guard this line — the page is the only caller that
  // sends a locator. It asks the Host for a directory grant, then previews the grant's root as `local:<root>` so the
  // imported source keeps its identity across grants. Assert the served client asset (the inline script today, the
  // bundled client after #1167): dropping the line has to go red.
  const client = pluginWorkbenchClientAsset("cognia");
  assert.ok(client, "the Cognia surface must have a loadable client asset");
  assert.match(client, /\/api\/host\/directory-grants/, "the page asks the Host for a directory grant first");
  assert.match(
    client,
    /locator\s*:\s*["']local:["']\s*\+\s*[A-Za-z_$][\w$.]*\.root/,
    "the preview request carries the grant root as a stable local: locator",
  );
  assert.match(
    client,
    /grant_id\s*:[^,}]*,\s*path\s*:\s*["']\.["']\s*,\s*locator\s*:/,
    "the directory preview request carries grant_id, path and locator together",
  );
});
