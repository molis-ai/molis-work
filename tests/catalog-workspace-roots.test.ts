import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import test from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { catalogWorkspaceRoots } from "../apps/local-host/dist/catalog-lookup.js";

// The permission service takes a folder as a root only when it is already its own real path, in the disk's letter case (`C-03`). A
// project's own output folder is listed the way the catalog writes it, however the Home was spelled when it was opened.
test("C-03 a project's output folder is listed under the Home's real path when the Home is opened through a link", async t => {
  const root = await mkdtemp(join(tmpdir(), "workspace-roots-link-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home"), link = join(root, "link");
  mkdirSync(home);
  symlinkSync(home, link);
  const project = await withMolisWorkProjectCatalog({ homeDirectory: home },
    catalog => catalog.createProject({ display_name: "Link", actor_id: LOCAL_PERSON_ACTOR_ID }));
  const roots = catalogWorkspaceRoots(link)(project.project_id);
  const outputs = join(realpathSync.native(home), "outputs") + sep;
  assert.ok(roots.some(path => path.startsWith(outputs)), `the project's own output folder is listed: ${roots.join(", ")}`);
  for (const path of roots) assert.ok(!path.startsWith(join(link, "outputs")), `no root goes through the link: ${path}`);
});

test("C-03 a project's output folder is listed in the disk's letter case when the Home is spelled in another", async t => {
  const root = await mkdtemp(join(tmpdir(), "workspace-roots-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "CaseHome");
  mkdirSync(home);
  const typed = join(root, "casehome");
  if (!existsSync(typed)) return t.skip("this disk tells letter cases apart");
  const project = await withMolisWorkProjectCatalog({ homeDirectory: home },
    catalog => catalog.createProject({ display_name: "Case", actor_id: LOCAL_PERSON_ACTOR_ID }));
  const roots = catalogWorkspaceRoots(typed)(project.project_id);
  const outputs = join(realpathSync.native(home), "outputs") + sep;
  assert.ok(roots.some(path => path.startsWith(outputs)), `the project's own output folder is listed: ${roots.join(", ")}`);
  for (const path of roots) assert.ok(!path.startsWith(join(typed, "outputs")), `no root keeps the typed spelling: ${path}`);
});
