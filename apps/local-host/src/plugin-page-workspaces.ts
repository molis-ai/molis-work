import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { hostSurfaceByManifestId } from "./host-surfaces.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import type { WebRequestContext } from "./web-route-table.js";

/**
 * A plugin page adds a folder the person picked to its project, or makes one of its folders read-write (the 「改成可读写」 beside a
 * read-only refusal), or turns on reading the default directory's instruction files (the rules menu's 「确认」, batch12-design §3.4), through the
 * trusted Host workspace service only, after the person confirmed it in the shell's own dialog;
 * identity and permissions come from the bound page. Which folder the page shows is the page's own state (specs/shared-sources-and-surfaces
 * §4): there is no setting to select it here any more.
 */
export async function changePageWorkspace(context: WebRequestContext, project: LocalHostProjectReference | undefined,
  body: Record<string, unknown>, shown?: () => Promise<readonly string[]>): Promise<unknown> {
  const page = pluginPageRequest(context.request);
  if (!page || !project || page.project_id !== project.project_id || !context.request.headers["x-molis-context-page"])
    throw new ActionError("actions.forbidden", "Workspace changes require the current project page", { text_key: "common.error.forbidden" });
  if (!body || Object.keys(body).some(key => !["operation", "value", "expected_revision"].includes(key)) || !["add", "set_read_write", "read_instructions"].includes(String(body.operation))
    || typeof body.value !== "string" || !body.value.trim() || body.value.length > 4096) throw new ActionError("actions.input_invalid", "Invalid workspace change request", { text_key: "common.error.invalid" });
  // Making a folder read-write and turning on instruction reading are confirmed against the folders the shell read for its dialog: that
  // revision comes with the request and the change commits from it, so a change made elsewhere since is refused (`actions.conflict`, SYS-15-U9).
  // Adding a folder asks only about the path, so it commits from the revision read here.
  const confirmed = body.operation !== "add";
  if (confirmed ? typeof body.expected_revision !== "string" || !body.expected_revision : Object.hasOwn(body, "expected_revision"))
    throw new ActionError("actions.input_invalid", "Invalid workspace change request", { text_key: "common.error.invalid" });
  const expectedRevision = confirmed ? body.expected_revision as string : undefined;
  const beforeEffect = async () => {
    page.assertCurrent();
    if (shown && !hostSurfaceByManifestId(page.plugin_id) && !(await shown()).includes(page.plugin_id)) throw new ActionError("actions.plugin_disabled", "Plugin is disabled in this project", { text_key: "common.error.plugin-disabled" });
    page.assertCurrent();
  };
  const control = { signal: page.signal, beforeEffect, assert_authority_current: page.assertCurrent };
  const actions = bindLocalWebActions(context.localHost, project, ["projects:settings"]);
  // 「读取这个文件夹的说明文件」 on a page (Coding's rules menu): the person's own press turns reading on and confirms the current default directory
  // (batch12-design §3.2). Only on: turning it off is the project settings' switch.
  if (body.operation === "read_instructions") {
    if (body.value !== "on") throw new ActionError("actions.input_invalid", "Invalid workspace change request", { text_key: "common.error.invalid" });
    const after = await actions.invoke(projectDirectoryActions.setInstructions, { off: false, ...(expectedRevision ? { expected_revision: expectedRevision } : {}) }, control);
    return { instructions: after.instructions };
  }
  if (body.operation === "set_read_write") {
    // A folder that is not the project's is refused by `set_access` itself, under its own code.
    const workspaceId = body.value;
    await actions.invoke(projectDirectoryActions.setAccess, { workspace_id: workspaceId, access: "read_write", ...(expectedRevision ? { expected_revision: expectedRevision } : {}) }, control);
    return { workspace: { workspace_id: workspaceId } };
  }
  // The person adds it from what they see now: the revision is read in the same request, so a change in between is a conflict, not lost.
  const current = await actions.invoke(projectDirectoryActions.get, {}, control);
  const path = body.value.trim();
  const after = await actions.invoke(projectDirectoryActions.add, { workspace_path: path, expected_revision: current.revision }, control);
  const added = after.directories.find(item => !current.directories.some(before => before.workspace_id === item.workspace_id))
    ?? after.directories.find(item => item.canonical_path === path);
  return { workspace: { workspace_id: added?.workspace_id ?? null } };
}
