import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { releaseProfile } from "@molis-ai/molis-work-app-local-host";
import { BUILTIN_PLUGIN_REGISTRY, defaultProjectPluginUuids, PREINSTALLED_LIST } from "@molis-ai/molis-work-app-local-host/testing";
import { createProjectsSchema, defaultInitialProjectPluginIds, ProjectsModule } from "@molis-ai/molis-work-module-projects";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";

/** A new project created with a registry whose initial list is `uuids`; returns the plugins it starts with. */
function startingPlugins(uuids: readonly string[]): string[] {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "molis-work-default-plugins-")));
  const db = openTestSqlite(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    createProjectsSchema(db);
    const projects = new ProjectsModule({
      db, projects_directory: directory, outputs_directory: join(directory, "outputs"),
      plugins: {
        has: id => PREINSTALLED_LIST.some(entry => entry.manifest.plugin_uuid === id),
        companions: () => [],
        initial: () => defaultInitialProjectPluginIds(PREINSTALLED_LIST, uuids),
      },
    });
    const record = projects.lifecycle.prepareRecord({ display_name: "新项目" });
    projects.lifecycle.register(record, "project.created", "user-1");
    return projects.query.listProjectPlugins(record.project_id);
  } finally {
    db.close();
  }
}

test("Q5: a new project under the release profile starts with Schedule", () => {
  assert.deepEqual(startingPlugins(defaultProjectPluginUuids(releaseProfile("release"))), [builtinPluginUuid("schedule")]);
});

test("Q5: dev and test profiles that need Schedule still get it", () => {
  for (const name of ["dev", "test"]) assert.deepEqual(startingPlugins(defaultProjectPluginUuids(releaseProfile(name))), [builtinPluginUuid("schedule")], name);
});

test("Q5: the Host's built-in registry reads its initial list from the active release profile", () => {
  assert.deepEqual(BUILTIN_PLUGIN_REGISTRY.initial?.("any-project"), [builtinPluginUuid("schedule")]);
});

test("Q5: a profile without the field gives no defaults, and a new project starts with none", () => {
  assert.deepEqual(defaultProjectPluginUuids({}), []);
  assert.deepEqual(startingPlugins(defaultProjectPluginUuids({})), []);
});
