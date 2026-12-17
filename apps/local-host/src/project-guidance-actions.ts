import type { MolisWorkLocalHost } from "./project-host.js";
import type { AgentPromptText } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { promptHash } from "@molis-ai/molis-work-service-prompts";
import { createHash } from "node:crypto";
import { ActionError, bindActionHandler, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionClient, type ActionHandlerBinding, type ActionProviderRegistration, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { PROJECT_GUIDANCE_PROVIDER_ID, PROJECT_GUIDANCE_READ_PERMISSION, projectGuidanceActions as a, type ProjectGuidanceView } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { createProjectGuidance, PROJECT_GUIDANCE } from "@molis-ai/molis-work-module-projects";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { LocalSqliteJournal, readDatabaseSpace, type SqliteDatabase } from "@molis-ai/molis-work-storage";

/** What this project platform provider registers, reserved from the Host's start (`platformActions()`). */
export const PROJECT_GUIDANCE_DEFINITIONS: readonly ActionDefinition[] = Object.values(a);

/**
 * A project's guidance (specs/plugin-equal-standing/contract-design.md §9): the platform's own provider over the project library, whichever
 * plugins the project enables. Who acts is the caller's audit identity, as Goals took it before the move, so a receipt written then by the same
 * caller still replays.
 */
export function projectGuidanceActionProvider(projectId: string, db: SqliteDatabase, now: () => Date = () => new Date()): ActionProviderRegistration {
  const store = createProjectGuidance({ db, journal: new LocalSqliteJournal(db), now, trackTeamDrafts:readDatabaseSpace(db)?.kind==='team',
    requestHash: value => createHash("sha256").update(canonicalJsonText(value)!).digest("hex") });
  const actor = (caller: ActionCallContext) => {
    if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Call belongs to another project", { text_key: "common.error.forbidden" });
    return caller.audit_actor_id ?? caller.actor_id;
  };
  const handlers: ActionHandlerBinding[] = [
    bindActionHandler(a.read, (_input, caller) => { actor(caller); return store.read(projectId); }),
    bindActionHandler(a.add, async (input, caller) => { const who = actor(caller); await caller.beforeEffect(); return store.add(projectId, who, input); }),
    bindActionHandler(a.update, async (input, caller) => { const who = actor(caller); await caller.beforeEffect(); return store.update(projectId, who, input); }),
    // The Assistant, an Agent or a workflow only proposes; the person's decide writes (user 2026-12-06, C-05).
    bindActionHandler(a.propose, async (input, caller) => { const who = actor(caller); await caller.beforeEffect(); return store.propose(projectId, who, input); }),
    bindActionHandler(a.withdraw, async (input, caller) => { const who = actor(caller); await caller.beforeEffect(); return store.withdraw(projectId, who, input); }),
    bindActionHandler(a.decide, async (input, caller) => { const who = actor(caller); await caller.beforeEffect(); return store.decide(projectId, who, input); }),
  ];
  return { provider: { provider_id: PROJECT_GUIDANCE_PROVIDER_ID, title: "项目长期说明", title_text: { owner: "workbench", key: "workbench.provider.project-guidance" }, kind: "system", project_id: projectId },
    definitions: PROJECT_GUIDANCE_DEFINITIONS, handlers };
}

/**
 * The project's confirmed guidance, read by the Host for the project layer of a Run or an Assistant turn: the platform's own read as the
 * person on this machine, pinned to the platform's provider so no installation that registered the same id answers it. A refusal
 * leaves the caller to start without the layer.
 */
/** The platform's guidance read, pinned to its own provider: every Host reader uses this, never the bare definition (S-project-guidance). */
export const pinnedProjectGuidanceRead = { ...a.read, provider_id: PROJECT_GUIDANCE_PROVIDER_ID };

export async function readProjectGuidance(client: ActionClient, reference: LocalHostProjectReference): Promise<ProjectGuidanceView> {
  const provider_id = PROJECT_GUIDANCE_PROVIDER_ID;
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: reference.project_id,
    permissions: [PROJECT_GUIDANCE_READ_PERMISSION], allowed_actions: [{ capability_id: a.read.capability_id, provider_id }] };
  return await client.invoke(caller, { ...a.read, provider_id }, {}) as ProjectGuidanceView;
}

/** Shared by plugin rounds and the Assistant. With no active guidance (or no permission), omit the entire layer.
 * Only the frame is registered. The frozen content hash identifies the project document, not a prompt edit. */
export async function projectPrompts(localHost: Pick<MolisWorkLocalHost, "actionClient">, reference: LocalHostProjectReference): Promise<AgentPromptText[]> {
  let view: ProjectGuidanceView;
  try { view = await readProjectGuidance(localHost.actionClient(reference), reference); }
  catch { return []; }
  if (!view.entries.length) return [];
  const { owner_id, prompt_id } = PROJECT_GUIDANCE;
  return [{ owner_id, prompt_id, hash: promptHash(view.runtime_prompt_prefix), layer: "project", body: view.runtime_prompt_prefix }];
}
