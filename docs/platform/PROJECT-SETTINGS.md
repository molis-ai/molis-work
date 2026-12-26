# Current project settings

Project settings manage the configuration the whole project shares. A project's folders follow a two-layer model: a folder the operating system has granted is readable by default, and each folder linked to the project has one switch, **read-only** or **read-write**. A folder the person adds is read-write by default. A folder a tool brought in, which the person has not confirmed yet, is read-only by default and follows the person's choice once confirmed. There is no single output folder and no limit on the number of folders; one folder can be linked to several projects at once (another project's default location included). Every project has exactly one **default working folder**: a task (a turn), a terminal or a write that names no folder goes there. It is always read-write (it cannot be made read-only; pick another default working folder first) and cannot be removed. The default working folder starts as the project's **default location** `<Home>/outputs/<project_id>`, which is created the first time something is written or run in it. When another default working folder is picked, the previous one stays in the project. Folders are viewed and changed in “Project settings › Folders”. The platform's materials service and Git look at the default working folder when no folder is named. Which of several folders a page is looking at is the page's own state. The project records no "browsing folder", so there is no browsing choice and no "preferred workspace".

## Reading from a plugin

The `projectDirectoryActions` contract in `@molis-ai/molis-work-contracts/modules/projects` exposes the project's folders.

| Setting | Capability ID | Returns |
| --- | --- | --- |
| The project's folders | `projects.directories.get` | `ProjectDirectories`: `directories` (each a `ProjectWorkspaceRef` plus `access`, `default` and `state`), `source_links`, `instructions`, `revision` |

Each folder appears exactly once in `directories`. `access` is `read` (read-only) or `read_write` (read-write). Exactly one item has `default: true` (the default working folder, always `read_write`); a project with no local folder has one too (the default location). `state` is `ok`, `missing` (the path cannot be verified) or `not_created` (the default location is not created yet; it is created on first use, reading does not create it, and it lists as empty). `source_links` holds ids only, no paths: which folder on this device matches a folder on another device is stored only on this machine and is not synced. `revision` is the version that was read; send it as `expected_revision` when changing folders.

Reads go through `services.actions`, and whether a call is allowed is asked only of the Unified Permission Service (UPS); the Manifest does not list these reads. Pass an empty object to `projects.directories.get` using `context.services.actions.invoke(definition, input, control)`. A plugin may check first, read-only, with `context.services.actions.availability(definition)`. A read that UPS does not allow is refused; a read the Host has not assembled returns unavailable. There is no read of all settings, no wildcard grant and no query by arbitrary key. A call takes no project id: the Host answers for the project of the current runtime and never returns another project's folders.

```ts
import { projectDirectoryActions } from '@molis-ai/molis-work-contracts/modules/projects';
// In start(context) or a route handler:
const { directories } = await context.services!.actions!.invoke(projectDirectoryActions.get, {});
const defaultFolder = directories.find(item => item.default);
const writable = directories.filter(item => item.access === 'read_write');
```

Reading the folders is not a grant to read or write files. Reading files, Git and running still go through their own Host actions, which check the project's folders and switches again before they touch the disk. **A read-only folder is read-only for everyone**: writing or starting a process in a read-only folder is refused (`projects.directory_read_only`) until the person makes it read-write. That covers Git stage, commit, branch, push and pull request, terminals, Agent sessions and turns, native Characters, and MCP servers that run as local processes. Reading is always allowed, and Skills can still read a read-only folder. A read-only terminal (one that opens in a read-only folder but cannot write) is not implemented yet; today terminals still refuse read-only folders. The switch is stored in UPS (the project partition's space grant `dir:write:<workspace_id>`, allow or deny). Reads, writes and runs that name no folder land in the default working folder; an AI a plugin has work (`services.agents.start`) without a `workspace_id` also runs in the default working folder. The separate worktrees a Coding session may work in are created by the Host and identified by `worktree_id`; they are not project folders. Project guidance is not part of this protocol.

Recent use and origins of materials have the same provider as the folders (`system.project-workspaces`): `materials.recent`, `materials.recent.record` and `materials.origins`. Their contract is in `platform/project-materials`.

## Changing folders

Changing folders is something the person does in project settings. These actions are for `user` only and need the permission `projects:settings`. Each one carries the `expected_revision` it read: if another change has moved the version on, the change is refused with `actions.conflict`, and the caller reads again and retries. Plugins, Agents and MCP cannot call them.

| Action | What it does |
| --- | --- |
| `projects.directories.add` | Links a local folder to the project (`workspace_path`, optional `access`, read-write by default). Refused when the path cannot be verified. Adding a folder a tool brought in once more is the person's confirmation that links it |
| `projects.directories.remove` | Unlinks a folder from the project; the files on disk stay untouched. The default working folder cannot be removed |
| `projects.directories.set_access` | Makes a folder read-only or read-write (`workspace_id`, `access`). The default working folder cannot be made read-only |
| `projects.directories.set_default` | Changes the default working folder. Give exactly one of `workspace_id` (a folder the project already has), `workspace_path` (a local path) or `default_output: true` (back to the default location). Refused when the target is a folder the person set to read-only (any other folder becomes read-write when picked: picking it is consent). The previous default working folder stays in the project; only the project's own default location leaves the project (nobody picked it, and “Use the default location” adds it back at any time). Old files are not moved, deleted or overwritten |
| `projects.directories.repair` | Finds a folder again after it moved. Allowed only when the folder has stopped working; the folder keeps its identity |
| `projects.directories.map_source` / `unmap_source` | Maps a folder of another device to a local folder, or removes the mapping |
| `projects.directories.set_instructions` | Whether a turn reads the repository instruction files (AGENTS.md and the like) in the default working folder. Turning it on confirms that this default working folder is the person's own |

After a switch changes, the catalog records a `project.workspace_access_set` event, and the switch itself is written to UPS. A plugin on a page that needs to link a folder, or to make a folder read-write, uses `host.workspaces.add()` (the person picks a folder to link) or `host.workspaces.setReadWrite(id)` (makes a folder the project already has read-write). The Host shows the request and asks for a real confirmation; see [UI platform](UI-PLATFORM.md).

## The project's Agent Runtime

`projects.settings.runtime.read` in `projectSettingsCapabilities` takes `[]` and returns the Runtime ID or `null` for the Home default. Only the user, Agent, workflow and MCP audiences may call it.

This setting decides which Runtime the project's new sessions, Skills and MCP services run in. The person picks it in “Project settings › General” (setting `projects.runtime`, written through `projects.settings.write`, only by the local person, with `projects:settings`). If nobody picked one, it is the Home default from the platform's Runtime catalog (`defaultAgentRuntime`: the first Runtime in catalog order that can open a session). Reading and resolving are written in one place only: `resolveProjectRuntime(runtimes, pickedId)` (`@molis-ai/molis-work-contracts/services/agent-host`). When the picked Runtime is not in the catalog or cannot open a session, new sessions and the project's Skill and MCP settings are refused. The error names the Runtime and points to project settings; nothing quietly switches to another Runtime. The Characters action catalog is empty as well. Sessions that already exist keep running on the Runtime they were created with. The picker on the settings page appears only when there is more than one Runtime, or when the picked Runtime is unavailable; in the second case the person can pick again or restore the default. The permission service checks each read. Only the person can change this choice.

## Data and refresh

The only source of folder facts is the catalog (`projects/catalog.db`): `workspaces`, `workspace_project_memberships` (the `is_default` column marks the default working folder; exactly one row per project is 1) and `workspace_source_links`. Folders are not copied into settings storage. The read-only/read-write switch lives only in UPS (`dir:write:<workspace_id>`); the catalog does not store it. The project database has no browsing choice: the old `project_browsing_settings` is removed from the clean v1 baseline and replaced by each caller's "recently used" list, `material_recent_uses`. The default location is a real row in `workspaces`, written when the project is created. Its `canonical_path` is recorded as `project-output:<project_id>` and stores no path; the path is derived from the Home and the project id. The folder is created the first time something is written or run in it. Until then, Git reads return empty, stage and commit answer “This folder has not been created yet, so it is not a Git repository”, and the platform's materials service lists an empty folder.

Protected project web pages use `/projects/<id>/api/project-settings/directories`. GET reads the folders (that is, `projects.directories.get`). POST `{ change, input }` makes one change: `change` is one of the change actions in the table above without its prefix (`add`, `remove`, `set_access`, `set_default`, `repair`, `map_source`, `unmap_source`, `set_instructions`), and `input` is checked by that action's own schema. The desktop app uses the system folder picker (`POST /api/workspaces/pick`); in a browser the person pastes a path. These are trusted Host UI routes, not an SDK for plugins to get around the Manifest. Plugins call named actions through `services.actions`. The read interface offers no way to write settings.

Workspace is no longer in the product catalog or the startup graph, and it has no navigator view. Old install data and historical Artifacts are kept but no longer updated, and they are not migrated. The old `projects.workspaces.*`, `projects.workspace.read`, `projects.settings.workspaces.read` and `projects.settings.browsing-workspace.*` are all removed, with no compatibility layer; new consumers read `projects.directories.get`.

Each time the platform's materials service and Git read, they first check the folder the page named (or the default working folder, if none) against `projects.directories.get`, and they check again after the asynchronous read. If the folder no longer belongs to the project, the read is refused, and the materials service also withdraws the snapshots it handed out from that folder (historical fixed versions are kept). A work surface reads again when it opens or when the person clicks refresh.

## Who owns which setting

| Content | Owner and entry point | How it is handled |
| --- | --- | --- |
| Project name, project maintenance, local data location | “Project settings › General” | Kept; the name belongs to the project record |
| Linked folders, default working folder | “Project settings › Folders” | Each folder is read-only or read-write, and one of them is the default working folder; which folder a page shows is not recorded in the project |
| Background, shared requirements, constraints, way of working, quality bar | “Project settings › Project guidance” (the project guidance service, `projects.guidance.*`) | The platform's project guidance contract, owned by the project guidance service. It does not depend on Goals and is not part of the generic key-value settings protocol |
| Project approval rules | The `/settings/rules` page (the unified permission service; the planning method is a Skill in the Skill catalog and is not in project settings) | The platform's approval rules and trusted-decision entry point (shared by every plugin in the project). Calling it a "setting" does not turn it into generic key-value storage |
| Appearance, models, Runtime, MCP, Connector, diagnostics | Global settings | Belong to this machine and this person and stay shared; not copied into every project |
| A plugin's own long-lived preferences | The plugin's `settings` contribution / `storage:private` | The settings slot is a place to present them; private storage is not a cross-plugin configuration interface |
| Coding's execution location, model, materials, run configuration | The session | A turn runs in one read-write folder of the project (the default working folder when none is named), or in a separate worktree the Host created for this session (frozen when the turn starts). Folder candidates come from the project's `projects.directories.get` |
| Material reading position, Git's current diff, pinned content | The materials service's private values / the plugin's private state / Artifact | Not project settings; each owner manages its own |
| Plugin enablement, installation, permissions, connection credentials | Project catalog / Plugin Runtime / Connector owner | The management contracts stay; they are not exposed to every plugin |

Before adding a setting, settle its scope (project, person or session), its single owner, its readers and its write entry point. When there is a real cross-plugin need, add a named, typed capability with its own grant. Do not turn every page field into a readable project setting automatically.

## In this repository

See [Home storage](../system/HOME-DATA.md) for Runtime selection and [Contract changes](../system/CONTRACT-CHANGES.md) for retired project settings.

The read-only/read-write switch is read and written by `apps/local-host/src/directory-access.ts`. The trusted Host UI routes for project folders are in `apps/local-host/src/project-workspace-actions.ts`.

Tests: `tests/current-project-settings.test.ts` (permissions, isolation, no browsing choice), `tests/project-directories.test.ts` (folder actions, read-only and read-write, the default working folder), `tests/project-directories-read-only.test.ts` and `tests/security-invariants-directory-read-only.test.ts` (writes refused in a read-only folder), `tests/default-output-first-use.test.ts` (the default location is created on first use), `tests/system-materials-actions.test.ts` and `tests/git-product-http.test.ts` (real consumers and recovery).
