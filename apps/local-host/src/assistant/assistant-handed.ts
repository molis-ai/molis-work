import { actionErrorFromAvailability, bindActionHandler, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { CharacterTaskSelection } from "@molis-ai/molis-work-contracts/modules/characters";
import { assistantHandedActions, type AssistantHandedRunInput, type AssistantHandedWork } from "@molis-ai/molis-work-contracts/services/assistant-handed";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import { goesOnWithIt, hostedOutcome, openHostedWork, type HoldFolder, type HostedPorts } from "./assistant-hosted.js";
import { workPartition } from "./assistant-service-shared.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";

export interface HandedPorts extends HostedPorts {
  /** The conversation as the role it was handed to, checked against the roles the person may choose there now; none named, the default for new work. */
  asRole(work: StoredWork, role: CharacterTaskSelection | undefined, assertCurrent: () => void): Promise<StoredWork>;
  stop(work: StoredWork): Promise<void>;
}

/**
 * A piece of the person's work a plugin hands to the Assistant or to one of their roles (batch 124, a workflow's step): an ordinary conversation is opened
 * in that project, and its first round does the work with that role's own tools. The words are the person's; the round is still one the Host
 * started, so what it wants to change or send is asked in the conversation, and nothing here answers for the person. The plugin keeps the
 * conversation's id, and may ask about and stop only the ones it handed over.
 */
export class AssistantHandedWorks {
  constructor(private readonly ports: HandedPorts) {}

  async run(input: AssistantHandedRunInput, project: LocalHostProjectReference, caller: ActionExecutionContext, holdFolder: HoldFolder): Promise<{ work_id: string }> {
    const surface = handingPlugin(caller), held = holdFolder(project.project_id), title = input.title.trim();
    return openHostedWork(this.ports, { kind: "handed", surface, request_id: input.request_id, title, text: input.text, project, mark: { handed_by: surface, handed_for: caller.pieces_of_work }, context: null,
      materials: (input.materials ?? []).map((item, index) => ({ material_id: `handed-${index}`, kind: "text" as const, title: item.title, text: item.text, explicit: false })),
      intent: { byHost: true, ...(held ? { folder: held } : { no_folder: { default: true } }) },
      prepare: work => this.ports.asRole(work, input.character, () => { caller.signal?.throwIfAborted(); caller.assert_authority_current?.(); }) }, caller);
  }

  async read(workId: string, projectId: string, caller: ActionExecutionContext): Promise<AssistantHandedWork> {
    const work = this.own(workId, projectId, handingPlugin(caller));
    return work ? hostedOutcome(this.ports, work, true) : { state: "gone", reply: null };
  }

  async stop(workId: string, projectId: string, caller: ActionExecutionContext): Promise<{ stopped: true }> {
    const surface = stoppingPlugin(caller), work = surface ? this.own(workId, projectId, surface) : undefined;
    if (work) { await caller.beforeEffect(); await this.ports.stop(work); }
    return { stopped: true };
  }

  /** Another project's conversation, or one this plugin did not hand over, is no more there than one that was deleted. */
  private own(workId: string, projectId: string, surface: string): StoredWork | undefined {
    const work = whenThere(() => this.ports.store.get(this.ports.actorId, workId));
    return work && work.handed_by === surface && workPartition(work) === projectId ? work : undefined;
  }
}

/** The work as a round of it acts: for whoever handed it over in the round that does that, and as nobody's but the person's once they go on there. */
export function asHanded(store: Pick<AssistantStore, "rounds">, work: StoredWork, hostStarted: boolean): StoredWork {
  if (!work.handed_for) return work;
  const [first, ...later] = store.rounds(work.work_id);
  // The Host goes on with it by itself, after an answer or a part handed back, and so does the Assistant in a part it handed out, for as long as the person wrote nothing there.
  if (!first || hostStarted && later.every(goesOnWithIt)) return work;
  const { handed_for: _theirs, ...own } = work;
  return own;
}

/**
 * The plugin that hands the work over, on behalf of the person. The Assistant's call, an external tool's, or one the Host makes for a time or a
 * scene, would reach through it everything the person's Assistant may do (C-11), so it is refused.
 */
export function handingPlugin(caller: ActionExecutionContext, { availability }: { availability(caller: ActionCallContext): ActionAvailability } = handing): string {
  const answer = availability(caller);
  if (!answer.available) throw actionErrorFromAvailability(answer);
  return caller.delegated_by!;
}
export const handing = { availability: (caller: ActionCallContext): ActionAvailability => caller.delegated_by && caller.principal.kind === "human" && !caller.judgment_use ? { available: true }
  : { available: false, code: "actions.forbidden", reason: "Only what the person started hands work over, through a plugin", text_key: "common.error.forbidden" } };

/** Whose handed work a stop is about: the plugin that calls for someone, or the plugin itself. */
const stoppingPlugin = (caller: ActionCallContext): string | undefined => caller.delegated_by ?? (caller.principal.kind === "plugin" ? caller.principal.plugin_uuid : undefined);
const stopping = { availability: (caller: ActionCallContext): ActionAvailability => stoppingPlugin(caller) ? { available: true }
  : { available: false, code: "actions.forbidden", reason: "Only the plugin that handed work over stops it", text_key: "common.error.forbidden" } };

export function assistantHandedRegistration(service: () => AssistantHandedWorks, project: (projectId: string) => Promise<LocalHostProjectReference>, holdFolder: HoldFolder): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  const here = (caller: ActionExecutionContext) => {
    if (caller.project_id === null) throw assistantErrors.scope("Handed work requires a project", { key: "common.error.project-required" });
    return caller.project_id;
  };
  return { definitions: Object.values(assistantHandedActions), handlers: [
    bindActionHandler(assistantHandedActions.run, async (input, caller) => service().run(input, await project(here(caller)), caller, holdFolder), handing),
    bindActionHandler(assistantHandedActions.read, (input, caller) => service().read(input.work_id, here(caller), caller), handing),
    bindActionHandler(assistantHandedActions.stop, (input, caller) => service().stop(input.work_id, here(caller), caller), stopping),
  ] };
}
