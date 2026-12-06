import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import type { DirectoryAccess, ProjectDirectories, ProjectDirectory } from "@molis-ai/molis-work-contracts/modules/projects";

/**
 * A project's folders changed over HTTP as the settings page changes them: `GET|POST /api/project-settings/directories`, each change one of
 * `projects.directories.*`, committed from the revision read just before it. A folder added is read-write unless set read-only; writing,
 * running a terminal or a Character in it needs it read-write, and what names no folder goes to the one default directory (batch 113 D-10).
 */
export interface DirectoriesWeb {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
}

export type DirectoryChangeName = "add" | "remove" | "set_access" | "set_default" | "repair" | "map_source" | "unmap_source" | "set_instructions";

type Reply = { status: number; body: unknown };

/** A `DirectoriesWeb` over a test's own `request(url, method, body)`, which answers status and body: a refusal fails the test. */
export function directoriesWebOf(request: (url: string, method?: string, body?: unknown) => Promise<Reply>): DirectoriesWeb {
  const ok = async <T>(reply: Promise<Reply>, what: string) => {
    const { status, body } = await reply;
    assert.equal(status, 200, `${what}: ${JSON.stringify(body)}`);
    return body as T;
  };
  return {
    get: <T>(path: string) => ok<T>(request(path), `GET ${path}`),
    post: <T>(path: string, body: unknown) => ok<T>(request(path, "POST", body), `POST ${path} ${JSON.stringify(body)}`),
  };
}

export const projectDirectoriesPath = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/api/project-settings/directories`;

export const readProjectDirectories = (web: DirectoriesWeb, projectId: string) => web.get<ProjectDirectories>(projectDirectoriesPath(projectId));

/** One change from the revision read now, as the settings page makes it. */
export async function changeProjectDirectories(web: DirectoriesWeb, projectId: string, change: DirectoryChangeName, input: Record<string, unknown>): Promise<ProjectDirectories> {
  const { revision } = await readProjectDirectories(web, projectId);
  return web.post<ProjectDirectories>(projectDirectoriesPath(projectId), { change, input: { ...input, expected_revision: revision } });
}

/** The project's one default working directory. */
export function projectDefaultOf(directories: ProjectDirectories): ProjectDirectory {
  const chosen = directories.directories.filter(item => item.default);
  assert.equal(chosen.length, 1, JSON.stringify(directories));
  return chosen[0]!;
}

/** The folder at `workspacePath` among the project's directories. */
export async function projectFolderAt(directories: ProjectDirectories, workspacePath: string): Promise<ProjectDirectory> {
  const canonical = await realpath(workspacePath);
  const folder = directories.directories.find(item => item.canonical_path === canonical);
  assert.ok(folder, `${canonical} is one of the project's directories: ${JSON.stringify(directories)}`);
  return folder;
}

/** Makes the folder at `workspacePath` the project's default directory (linking it if it is not yet one of its folders) and answers it. */
export async function setProjectDefaultFolder(web: DirectoriesWeb, projectId: string, workspacePath: string): Promise<ProjectDirectory> {
  const after = await changeProjectDirectories(web, projectId, "set_default", { workspace_path: workspacePath });
  const chosen = projectDefaultOf(after);
  assert.equal(chosen.canonical_path, await realpath(workspacePath), JSON.stringify(after));
  return chosen;
}

/** Adds the folder at `workspacePath` (read-write unless `access` says read-only) and answers it. */
export async function addProjectFolder(web: DirectoriesWeb, projectId: string, workspacePath: string, access: DirectoryAccess = "read_write"): Promise<ProjectDirectory> {
  const folder = await projectFolderAt(await changeProjectDirectories(web, projectId, "add", { workspace_path: workspacePath, ...(access === "read" ? { access } : {}) }), workspacePath);
  assert.equal(folder.access, access, JSON.stringify(folder));
  return folder;
}

/** Sets the folder at `workspacePath`, one of the project's, read-only or read-write and answers it. */
export async function setProjectFolderAccess(web: DirectoriesWeb, projectId: string, workspacePath: string, access: DirectoryAccess): Promise<ProjectDirectory> {
  const folder = await projectFolderAt(await readProjectDirectories(web, projectId), workspacePath);
  const after = await projectFolderAt(await changeProjectDirectories(web, projectId, "set_access", { workspace_id: folder.workspace_id, access }), workspacePath);
  assert.equal(after.access, access, JSON.stringify(after));
  return after;
}
