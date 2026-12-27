import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService, molisWorkHostProjectReference, recordInstallConsent, workspaceRefFor } from "@molis-ai/molis-work-app-local-host/testing";
import { gitManifest } from "@molis-ai/molis-work-plugin-git";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectDirectoryActions, type ProjectDirectories, type ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";

type HostOptions = NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]>;

/**
 * A Host over an isolated Home with the Home's project catalog bound, as the web server binds it, and one project whose output is a fresh
 * Git repository (`README.md` committed as "fixture\n"). This is what Git's platform services are a Home's (batch 109-2): the project's folders
 * from `projects.directories.get@1`, the restricted executor (`services.vcs`) and the review queue (`services.reviews`) of the Home's one
 * Agent service. The output is set the way the person sets it (`projects.directories.set_default@1`); Git is on in the project, as the person
 * adds it. `readWorkspaces` sees each read of the project's folders the Host makes (a test runs something inside one), `prepared` each time a
 * caller asked whether a folder is there (`read`) or to make it (`write`). With `output: false` the project keeps its default output directory,
 * which is not made yet. `project(name)` adds another project to the same Home the same way, its output a fresh repository of its own.
 */
export async function gitHomeHost(t: TestContext, options: {
  readonly plugins?: readonly string[];
  readonly pluginManifests?: readonly PluginManifest[];
  readonly readWorkspaces?: (read: () => Promise<ProjectWorkspaceRef[]>) => Promise<ProjectWorkspaceRef[]>;
  readonly output?: boolean;
  readonly host?: Omit<HostOptions, "homeDirectory" | "workspacesFor" | "workspaceFor" | "directoriesFor" | "prepareDirectory">;
} = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "git-home-")));
  const home = join(root, "home");
  /** A fresh repository at `root/<name>` with `README.md` committed as "fixture\n", and a runner of git in it. */
  const repository = async (name: string) => {
    const repo = join(root, name);
    await mkdir(repo);
    await writeFile(join(repo, "README.md"), "fixture\n");
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    git("add", "README.md");
    git("commit", "-q", "-m", "fixture");
    return { repo, git };
  };
  const prepared: string[] = [];
  const list = (projectId: string) => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId));
  const open = () => {
    const opened: MolisWorkLocalHost = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, ...options.host,
      workspacesFor: projectId => options.readWorkspaces ? options.readWorkspaces(() => list(projectId)) : list(projectId),
      workspaceFor: projectId => withCatalog({ homeDirectory: home }, catalog => workspaceRefFor(catalog, projectId)),
      directoriesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.projectDirectories(projectId)),
      prepareDirectory: (projectId, workspaceId, mode) => {
        prepared.push(`${mode} ${workspaceId}`);
        return withCatalog({ homeDirectory: home }, catalog => catalog.prepareWorkspaceDirectory(projectId, workspaceId, mode));
      } });
    return { opened, catalog: opened.configurePersonalPlanning(home, withMolisWorkProjectCatalog) };
  };
  let { opened: host, catalog: withCatalog } = open();
  t.after(async () => { await host.close(); await rm(root, { recursive: true, force: true }); });
  /** Another project of this Home, with `plugins` on and, unless `output` is false, a fresh repository `root/<name>` set as its output. */
  const project = async (name: string, projectOptions: { readonly plugins?: readonly string[]; readonly pluginManifests?: readonly PluginManifest[]; readonly output?: boolean } = {}) => {
    const { repo, git } = await repository(name);
    const gitId = builtinPluginUuid("git");
    const plugins = projectOptions.plugins ?? [gitId];
    const created = await withCatalog({ homeDirectory: home }, async catalog => {
      const made = await catalog.createProject({ display_name: name === "repo" ? "Git fixture" : name, actor_id: LOCAL_PERSON_ACTOR_ID });
      for (const plugin_id of plugins) catalog.addProjectPlugin({ project_id: made.project_id, plugin_id, actor_id: LOCAL_PERSON_ACTOR_ID });
      return made;
    });
    const projectId = created.project_id;
    // Turning plugins on is the person's agreement to what they use only on a stored allow (batch 113 P3), as the membership action records it.
    const service = host.permissions?.service;
    const caller = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: projectId };
    if (service && plugins.includes(gitId)) {
      await recordInstallConsent(service, gitManifest, projectId, caller);
    }
    if (service && projectOptions.pluginManifests?.length) {
      for (const manifest of projectOptions.pluginManifests) await recordInstallConsent(service, manifest, projectId, caller);
    }
    const reference = molisWorkHostProjectReference({ databasePath: created.database_path, projectId });
    const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["projects:settings"] };
    const client = host.actionClient(reference);
    const read = await client.invoke(person, projectDirectoryActions.get, {}) as ProjectDirectories;
    const directories = projectOptions.output === false ? read
      : await client.invoke(person, projectDirectoryActions.setDefault, { workspace_path: repo, expected_revision: read.revision }) as ProjectDirectories;
    const output = directories.directories.find(row => row.default);
    assert.ok(output && (projectOptions.output === false || output.canonical_path === repo), "the repository is the project's output");
    return { repo, git, projectId, reference, person, workspaceId: output.workspace_id, output,
      worktrees: () => git("worktree", "list", "--porcelain").split("\n").filter(line => line.startsWith("worktree ")).length };
  };
  const first = await project("repo", { ...(options.plugins ? { plugins: options.plugins } : {}), ...(options.pluginManifests ? { pluginManifests: options.pluginManifests } : {}), ...(options.output === false ? { output: false } : {}) });
  const agent = ensureSystemAgentService(host, home);
  /**
   * Closes this Host and opens another over the same Home, as the next start of the computer does: the projects, their folders and
   * everything the Home keeps stay; what ran in the closed one does not. Returns the new Host, its catalog and its Agent service.
   */
  const restart = async () => {
    await host.close();
    ({ opened: host, catalog: withCatalog } = open());
    return { host, withCatalog, agent: ensureSystemAgentService(host, home) };
  };
  return { root, home, host, withCatalog, agent, prepared, project, restart, ...first };
}
