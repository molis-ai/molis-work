import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import type { ProjectPluginRegistry } from "@molis-ai/molis-work-contracts/modules/projects";
import { ProjectsModule, createProjectsSchema } from "@molis-ai/molis-work-module-projects";

/** What Projects is told exists: five plugins, and Inbox enabled with Feed (the Host derives the real registry from its catalog). */
const shipped: ProjectPluginRegistry = {
  has: (pluginId) => ["goals", "todo", "inbox", "feed"].map(builtinPluginUuid).includes(pluginId),
  companions: (pluginId) => pluginId === builtinPluginUuid("feed") ? [builtinPluginUuid("inbox")] : [],
};

function openProjects(directory: string, plugins: ProjectPluginRegistry = shipped) {
  const db = openTestSqlite(join(directory, "catalog.db"));
  createProjectsSchema(db);
  const projects = new ProjectsModule({
    db,
    projects_directory: directory,
    outputs_directory: join(directory, "outputs"),
    plugins,
  });
  return { db, projects };
}

function createProject(projects: ProjectsModule, _directory: string, name: string) {
  const draft = projects.lifecycle.prepareRecord({
    display_name: name,
    data_class: "user",
  });
  projects.lifecycle.register(draft, "project.created", "tester");
  return draft;
}

test("a Plugin the registry knows can be enabled without touching the schema", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-registry-"));
  try {
    // A registry that also knows a Plugin this build never compiled into a literal set.
    const registry: ProjectPluginRegistry = {
      has: (pluginId) => shipped.has(pluginId) || pluginId === builtinPluginUuid("coding"),
      companions: (pluginId) => shipped.companions(pluginId),
    };
    const { db, projects } = openProjects(directory, registry);
    const project = createProject(projects, directory, "编码项目");

    const enabled = projects.commands.addProjectPlugin({
      project_id: project.project_id,
      plugin_id: builtinPluginUuid("coding"),
      actor_id: "tester",
    });
    assert.ok(enabled.includes(builtinPluginUuid("coding")), "注册表认识的插件应该能启用");
    assert.deepEqual(projects.query.listProjectPlugins(project.project_id).sort(), [builtinPluginUuid("coding")]);
    db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a Plugin the registry does not know is still refused", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-registry-unknown-"));
  try {
    const { db, projects } = openProjects(directory);
    const project = createProject(projects, directory, "普通项目");
    assert.throws(
      () => projects.commands.addProjectPlugin({
        project_id: project.project_id,
        plugin_id: builtinPluginUuid("coding"),
        actor_id: "tester",
      }),
      (error: unknown) => (error as { code?: string }).code === "catalog.plugin_not_found",
    );
    assert.deepEqual(projects.query.listProjectPlugins(project.project_id), []);
    db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("enabling a Plugin still pulls in the companions it cannot appear without", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-registry-companion-"));
  try {
    const { db, projects } = openProjects(directory);
    const project = createProject(projects, directory, "带 Feed 的项目");
    const enabled = projects.commands.addProjectPlugin({
      project_id: project.project_id,
      plugin_id: builtinPluginUuid("feed"),
      actor_id: "tester",
    });
    assert.deepEqual(enabled.sort(), ["feed", "inbox"].map(builtinPluginUuid).sort());
    db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
