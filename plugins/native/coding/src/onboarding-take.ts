import { createHash } from "node:crypto";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { codingOnboardingTake } from "./route-actions.js";
import { projectDirectories } from "./route-entry.js";
import { materialSelection } from "./materials.js";
import type { CodingActivation } from "./route-activation.js";
import { codingActions } from "./route-entry.js";
import { requireProjectRuntime, runtimeDirectory } from "./runtime-choice.js";

const onboardingErrors = defineErrorCodes("coding", { onboarding_root_mismatch: "conflict" });

/** The session a take makes, named by the take itself: a retry, even after a crash between the two writes, finds the same one. */
function sessionFor(projectId: string, requestId: string): string {
  const hex = createHash("sha256").update(`coding.onboarding.take\0${projectId}\0${requestId}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${(8 | (parseInt(hex[16]!, 16) & 3)).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function codingOnboarding(a: CodingActivation): void {
  a.route.action(codingOnboardingTake, async (input, { api, execution, beforeWrite }) => {
    const projectId = a.context.project_id!, sessionId = sessionFor(projectId, input.request_id);
    const storage = a.context.services!.storage!, materials = materialSelection(input.materials);
    // The next round's draft holds what onboarding brought, as a delegated session's does; each piece is read when that round starts.
    const keepMaterials = async () => { if (materials.length && storage.get(`materials:${sessionId}`) == null) { await beforeWrite(); storage.set(`materials:${sessionId}`, JSON.stringify(materials)); } };
    // The first thing to do waits in the session's box. Only a box nobody has written in yet: a retry never puts it back over what they did there.
    const keepFirstTask = async () => {
      const { inputs } = execution.sessions;
      if (input.first_task && inputs.read(sessionId).revision === 0) await inputs.write(beforeWrite, sessionId, 0, { draft: input.first_task });
    };
    // Coding works where the project works by default: the folder must be its default directory now, as the platform set it just before.
    // Checked on every call, including a retry, so a take that names another folder cannot find a session made for one that was the default then.
    const chosen = (await projectDirectories(api)).directories.find(folder => folder.default);
    if (chosen?.workspace_id !== input.code_root.workspace_id) throw onboardingErrors.onboarding_root_mismatch("Folder is no longer the default project directory", { key: "coding.error.folder-changed" });
    const existing = execution.sessions.list(projectId).find(record => record.session_id === sessionId);
    if (existing) { await keepMaterials(); await keepFirstTask(); return { open: { item_id: existing.session_id, title: existing.title } }; }
    const runtime = requireProjectRuntime(await runtimeDirectory(codingActions(a.context, beforeWrite), api));
    const record = await execution.sessions.create(beforeWrite, { project_id: projectId, session_id: sessionId, title: t.text("coding.onboarding.session-title"),
      runtime_id: runtime.runtime_id, at: new Date().toISOString() });
    await keepMaterials();
    await keepFirstTask();
    return { open: { item_id: record.session_id, title: record.title } };
  });
}
