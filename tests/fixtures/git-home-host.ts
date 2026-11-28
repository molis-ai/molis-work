import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, ensureSystemAgentService, molisWorkHostProjectReference, workspaceRefFor } from "@molis-ai/molis-work-app-local-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectDirectoryActions, type ProjectDirectories, type ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";

type HostOptions = NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]>;

/**
 * A Host over an isolated Home with the Home's project catalog bound, as the web server binds it, and one project whose output is a fresh
 * Git repository (`README.md` committed as "fixture\n"). This is what Git's platform services are a Home's (batch 109-2): the project's folders
 * from `projects.directories.get@1`, the restricted executor (`services.vcs`) and the review queue (`services.reviews`) of the Home's one
 * Agent service. The output is set the way the person sets it (`projects.directories.set_output@1`); Git is on in the project, as the person
 * adds it. `readWorkspaces` sees each read of the project's folders the Host makes (a test runs something inside one), `prepared` each time a
 * caller asked whether a folder is there (`read`) or to make it (`write`). With `output: false` the project keeps its default output directory,
 * which is not made yet.
 */
export async function gitHomeHost(t: TestContext, options: {
  readonly plugins?: readonly string[];
  readonly readWorkspaces?: (read: () => Promise<ProjectWorkspaceRef[]>) => Promise<ProjectWorkspaceRef[]>;
  readonly output?: boolean;
  readonly host?: Omit<HostOptions, "homeDirectory" | "workspacesFor" | "workspaceFor" | "directoriesFor" | "prepareDirectory">;
} = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "git-home-")));
  const home = join(root, "home"), repo = join(root, "repo");
  await mkdir(repo);
  await writeFile(join(repo, "README.md"), "fixture\n");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("add", "README.md");
  git("commit", "-q", "-m", "fixture");
  const prepared: string[] = [];
  const list = (projectId: string) => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId));
  const host: MolisWorkLocalHost = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, ...options.host,
    workspacesFor: projectId => options.readWorkspaces ? options.readWorkspaces(() => list(projectId)) : list(projectId),
    workspaceFor: projectId => withCatalog({ homeDirectory: home }, catalog => workspaceRefFor(catalog, projectId)),
    directoriesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.projectDirectories(projectId)),
    prepareDirectory: (projectId, workspaceId, mode) => {
      prepared.push(`${mode} ${workspaceId}`);
      return withCatalog({ homeDirectory: home }, catalog => catalog.prepareWorkspaceDirectory(projectId, workspaceId, mode));
    } });
  const withCatalog: ReturnType<MolisWorkLocalHost["configurePersonalPlanning"]> = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  t.after(async () => { await host.close(); await rm(root, { recursive: true, force: true }); });
  const project = await withCatalog({ homeDirectory: home }, async catalog => {
    const created = await catalog.createProject({ display_name: "Git fixture", actor_id: LOCAL_PERSON_ACTOR_ID });
    for (const plugin_id of options.plugins ?? ["git"]) catalog.addProjectPlugin({ project_id: created.project_id, plugin_id, actor_id: LOCAL_PERSON_ACTOR_ID });
    return created;
  });
  const projectId = project.project_id;
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId });
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user" as const, permissions: ["projects:settings"] };
  const client = host.actionClient(reference);
  const read = await client.invoke(person, projectDirectoryActions.get, {}) as ProjectDirectories;
  const directories = options.output === false ? read
    : await client.invoke(person, projectDirectoryActions.setOutput, { workspace_path: repo, expected_revision: read.revision }) as ProjectDirectories;
  const output = directories.directories.find(row => row.roles.includes("output"));
  assert.ok(output && (options.output === false || output.canonical_path === repo), "the repository is the project's output");
  const agent = ensureSystemAgentService(host, home);
  return { root, home, repo, git, host, withCatalog, projectId, reference, workspaceId: output.workspace_id, output, agent, prepared, person,
    worktrees: () => git("worktree", "list", "--porcelain").split("\n").filter(line => line.startsWith("worktree ")).length };
}
