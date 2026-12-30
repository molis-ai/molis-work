import { ActionError, assertCallerCurrent, bindActionHandler, pluginsBehind, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { assistantScheduledActions, type AssistantScheduledArrangeInput, type AssistantScheduledHand, type AssistantScheduledLetInput, type AssistantScheduledRead, type AssistantScheduledRunInput, type AssistantScheduledTaker, type AssistantScheduledWork } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { characterRefKey } from "@molis-ai/molis-work-contracts/modules/characters";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { letChosen, mayHandWork, type AgentHost, type DispatchTaker, type DispatchTakers } from "@molis-ai/molis-work-service-agent-host";
import type { AssistantDelegations } from "./assistant-delegation.js";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import { hostedOutcome, onlyRead, openHostedWork, type HoldFolder, type HostedPorts } from "./assistant-hosted.js";
import { scheduledHands } from "./assistant-scheduled-hands.js";
import { workPartition } from "./assistant-service-shared.js";
import type { AssistantStore } from "./assistant-store.js";
import { declaredChannel } from "@molis-ai/molis-work-service-notifications";
import { AGENT_RUN_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";

export interface ScheduledWorks {
  run(input: AssistantScheduledRunInput, project: LocalHostProjectReference, caller: ActionExecutionContext, holdFolder: HoldFolder): Promise<{ work_id: string }>;
  read(ids: readonly string[], projectId: string, withReply: boolean, plugin: string | undefined, lines?: readonly string[]): Promise<AssistantScheduledRead>;
  takers(projectId: string): Promise<{ takers: AssistantScheduledTaker[] }>;
  arrange(input: AssistantScheduledArrangeInput, projectId: string, caller: ActionExecutionContext, by: SetBy | undefined): Promise<{ lets: boolean }>;
  let(input: AssistantScheduledLetInput, projectId: string, caller: ActionExecutionContext, by: SetBy | undefined): Promise<{ lets: boolean }>;
}

/** Who set off the keeper's running call: the person on its page, or their Assistant in the conversation named. */
export type SetBy = "person" | { readonly work_id: string };
/** None for anybody else: another plugin, its Agent, an external tool, a workflow, a time that came. As the Host knows it, never as the keeper says. */
export type WhoSetIt = () => SetBy | undefined;

/** Who takes work, whether the person lets it go there, and asking them. */
export interface ScheduledPorts extends HostedPorts {
  readonly store: HostedPorts["store"] & Pick<AssistantStore, "preferences">;
  readonly takers?: Pick<DispatchTakers, "list"> | undefined;
  reviews(): Promise<AgentHost["reviews"]>;
  readonly letAhead: AssistantDelegations["letAhead"];
  readonly partsAsk: AssistantDelegations["partsAsk"];
}

/**
 * A time a plugin keeps for the person came, and the Assistant is to do something then (batch 125, decision 78): one ordinary conversation is
 * opened in that project for this one time, and its first round carries out the standing words. Nobody is watching that round, so it only
 * reads (`reportOnlyAuthority`, D-23's least read): its answer is its reply. What the person says there afterwards starts rounds as in any
 * other conversation. The plugin keeps the conversation's id and nothing of what was said, and may ask only about conversations its own times opened.
 *
 * What has to be changed at such a time goes to the plugin the person chose for that schedule (decision 129 ⑨), by the yes that lets the Assistant's work go
 * there for good in this project (S-agent-handover). That yes is the Assistant's, so the choice is kept here and made only in a call the person or their Assistant
 * set off: a keeper cannot have work handed on by itself. Without the choice or the yes the time is carried out all the same, and only looks.
 */
export function createScheduledWorks(ports: ScheduledPorts): ScheduledWorks {
  const hands = scheduledHands(ports.store, ports.actorId), owner = (project_id: string) => ({ project_id, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID });
  const listed = async (project: string, why?: true) => (await ports.takers?.list(project, why) ?? []).filter(({ plugin_id }) => plugin_id !== ASSISTANT_PLUGIN_ID);
  const lets = async (project: string, to: Pick<DispatchTaker, "plugin_id" | "title">) => mayHandWork((await ports.reviews()).permissions, owner(project), to);
  /** The plugin that was chosen, while it takes work in the folder that was chosen. Where it has several, one has to be. */
  const found = async (project: string, { plugin_id, folder }: AssistantScheduledHand) => {
    const to = (await listed(project)).find(one => one.plugin_id === plugin_id);
    return to?.roles.length && (folder === undefined ? to.folders.length < 2 : to.folders.some(one => one.workspace_id === folder)) ? to : undefined;
  };
  const unavailable = () => assistantErrors.unsupported("The chosen plugin takes no work there now", { key: "workbench.assistant.error.scheduled-taker" });
  const theirs = () => new ActionError("actions.forbidden", "Only the person or their Assistant chooses who makes a schedule's changes", { text_key: "workbench.assistant.error.scheduled-hand-person" });
  return {
    async takers(projectId) {
      const { permissions } = await ports.reviews();
      return { takers: (await listed(projectId, true)).map(({ plugin_id, title, folders, idle }) => ({ plugin_id, title, folders: folders.map(({ workspace_id, name }) => ({ workspace_id, name })),
        lets: mayHandWork(permissions, owner(projectId), { plugin_id, title }), ...(idle ? { problem: idle.problem } : {}) })) };
    },

    async arrange({ line, text, hand_to }, projectId, caller, by) {
      const keeper = keeperOf(caller);
      if (hand_to === null) { await caller.beforeEffect(); hands.remove(projectId, keeper, line); return { lets: false }; }
      if (!by) throw theirs();
      const to = await found(projectId, hand_to);
      if (!to) throw unavailable();
      await caller.beforeEffect(); assertCallerCurrent(caller);
      hands.set(projectId, keeper, line, { hand_to: { plugin_id: hand_to.plugin_id, ...(hand_to.folder === undefined ? {} : { folder: hand_to.folder }) }, text });
      return { lets: await lets(projectId, to) };
    },

    async let({ line, title }, projectId, caller, by) {
      const keeper = keeperOf(caller), hand = hands.get(projectId, keeper, line);
      if (!by) throw theirs();
      const to = hand && await found(projectId, hand.hand_to);
      if (!to) throw unavailable();
      // Asked where the person is: in the conversation their Assistant sets this in, else on the keeper's page.
      const work = by === "person" ? undefined : whenThere(() => ports.store.get(ports.actorId, by.work_id));
      if (by !== "person" && (!work || workPartition(work) !== projectId)) throw theirs();
      if (work) await (await ports.letAhead(work.work_id, { title, brief: hand.text }, [characterRefKey({ kind: "plugin", plugin_id: to.plugin_id, role_id: to.roles[0]!.role_id })], caller.signal))();
      else await letChosen(await ports.reviews(), owner(projectId), to, { request_id: line, asked_on: keeper, title, brief: hand.text, folder: hand.hand_to.folder ?? to.folders[0]?.workspace_id },
        { signal: caller.signal ?? new AbortController().signal, assertCurrent: () => { assertCallerCurrent(caller); } });
      return { lets: await lets(projectId, to) };
    },

    async run(input: AssistantScheduledRunInput, project: LocalHostProjectReference, caller: ActionExecutionContext, holdFolder: HoldFolder): Promise<{ work_id: string }> {
      const surface = keeperOf(caller), { line } = input, hand = line === undefined ? undefined : hands.get(project.project_id, surface, line);
      // Looked up as the time comes: a yes that was taken back since, or a plugin that is gone, lets nothing out (C-09). Words nobody chose one for are only looked into.
      const hand_to = hand?.text === input.text ? hand.hand_to : undefined, to = hand_to && await found(project.project_id, hand_to), not_handed = !hand_to ? undefined : !to ? "unavailable" as const : await lets(project.project_id, to) ? undefined : "not-let" as const;
      const held = holdFolder(project.project_id, surface), title = input.title.trim(), asking = caller.host_plugin!;
      const channel = (id: string) => { const { channel_id, recommended } = declaredChannel(asking.declaration.manifest, id); return { channel_id, recommended }; };
      const tell = input.tell && { plugin_id: surface, install_id: asking.install_id, done: channel(input.tell.done), stuck: channel(input.tell.failed) };
      return openHostedWork(ports, { kind: "scheduled", surface, request_id: input.request_id, title, text: input.text, project, mark: { scheduled_by: surface, ...(hand_to && !not_handed ? { scheduled_to: { plugin_id: hand_to.plugin_id, ...(hand_to.folder === undefined ? {} : { workspace_id: hand_to.folder }), line: `${surface}/${project.project_id}/${line}` } } : {}), ...(tell ? { told_as: tell } : {}) },
        // What it is about goes as the object the conversation is on: only a pointer, read again from its owner for the round.
        context: input.about ? { source: { surface, title, plugin_id: surface }, object: { ...input.about, title }, captured_at: new Date().toISOString() } : null,
        intent: { byHost: true, report_only: true, schedule_label: title, ...(not_handed ? { not_handed } : {}), ...(held ? { folder: onlyRead(held) } : { no_folder: { default: true } }) } }, caller);
    },

    async read(ids: readonly string[], projectId: string, withReply: boolean, plugin: string | undefined, lines: readonly string[] = []): Promise<AssistantScheduledRead> {
      const works = await Promise.all(ids.map(async (work_id): Promise<AssistantScheduledWork> => {
        const work = whenThere(() => ports.store.get(ports.actorId, work_id));
        // Another project's conversation, or one this plugin's time did not open, is no more there than one that was deleted.
        if (!work || plugin === undefined || work.scheduled_by !== plugin || workPartition(work) !== projectId) return { work_id, state: "gone", reply: null };
        const came = await hostedOutcome(ports, work, withReply);
        // What it handed on stands still for the person there: so does this time, and those after it.
        return { work_id, state: came.state === "running" && work.scheduled_to && await ports.partsAsk(work) ? "waiting" : came.state, reply: came.reply };
      }));
      return { works, arranged: plugin === undefined ? [] : lines.flatMap(line => { const hand = hands.get(projectId, plugin, line); return hand ? [{ line, hand_to: hand.hand_to }] : []; }) };
    },
  };
}

/** The plugin that keeps the times. The scope's default lets an ordinary write through; running the Assistant takes the plugin's own declaration, as `services.agents` does. */
function keeperOf(caller: ActionExecutionContext): string {
  const surface = caller.host_plugin?.plugin_id;
  if (!surface) throw new ActionError("actions.forbidden", "Only a plugin keeps a schedule", { text_key: "common.error.forbidden" });
  if (!caller.permissions.includes(AGENT_RUN_PERMISSION)) throw new ActionError("actions.forbidden", "Plugin did not declare agent:run", { text_key: "common.error.forbidden" });
  return surface;
}

/**
 * Another plugin's call stands behind the keeper's. The round read what the keeper may, so its reply goes to the keeper and the person and not
 * through the keeper to a plugin that had it scheduled (S-observation-records ⑭).
 */
const askedByAnother = (caller: ActionExecutionContext): boolean => !!caller.answers_plugins?.length || pluginsBehind(caller).some(plugin => plugin !== caller.host_plugin?.plugin_id);

export function assistantScheduledRegistration(service: () => ScheduledWorks, project: (projectId: string) => Promise<LocalHostProjectReference>, holdFolder: HoldFolder, setBy: WhoSetIt): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  const here = (caller: ActionExecutionContext) => {
    if (caller.project_id === null) throw assistantErrors.scope("Scheduled conversation requires a project", { key: "common.error.project-required" });
    return caller.project_id;
  };
  return { definitions: Object.values(assistantScheduledActions), handlers: [
    bindActionHandler(assistantScheduledActions.run, async (input, caller) => service().run(input, await project(here(caller)), caller, holdFolder)),
    bindActionHandler(assistantScheduledActions.takers, (_input, caller) => { keeperOf(caller); return service().takers(here(caller)); }),
    bindActionHandler(assistantScheduledActions.arrange, (input, caller) => service().arrange(input, here(caller), caller, setBy())),
    bindActionHandler(assistantScheduledActions.let, (input, caller) => service().let(input, here(caller), caller, setBy())),
    bindActionHandler(assistantScheduledActions.read, (input, caller) => service().read(input.work_ids, here(caller), input.with_reply === true && !askedByAnother(caller), caller.host_plugin?.plugin_id, input.lines)),
  ] };
}
