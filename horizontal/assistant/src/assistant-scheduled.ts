import { ActionError, bindActionHandler, pluginsBehind, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { SKILLS_PROVIDER_ID, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { assistantScheduledActions, type AssistantScheduledFor, type AssistantScheduledRunInput, type AssistantScheduledWork } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import { hostedOutcome, hostedReads, openHostedWork, stillHosted, type HoldFolder, type HostedPorts } from "./assistant-hosted.js";
import type { BindRoundReport } from "./assistant-inputs.js";
import { givenWith, workPartition } from "./assistant-service-shared.js";
import { homeBinding } from "@molis-ai/molis-work-host-base";
import type { StoredWork } from "./assistant-store.js";
import { declaredChannel } from "@molis-ai/molis-work-service-notifications";
import { AGENT_RUN_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";

export interface ScheduledPorts extends HostedPorts {
  /** The Skills the catalog offers the Assistant in that project now, off ones left out. */
  skills(project: LocalHostProjectReference): Promise<readonly SkillCatalogEntry[]>;
  /**
   * The one command of the installation whose time came that takes its round's result. The Host holds it to that installation's own data (S-task-grant-subjects).
   * `given`: the other plugins it is done for, and what is left alone; `without` answers that with what those may not read of the person's own.
   * `takenBack`: whether something the round reads by was taken back from any of them since it was asked for, also when it was given again.
   */
  reportTo(asking: HostPluginCaller, project: LocalHostProjectReference, report: NonNullable<AssistantScheduledRunInput["report"]>, given: { readonly plugins: readonly string[]; readonly without: readonly string[] }):
    Promise<{ readonly bind: BindRoundReport; readonly reads_by: Omit<RoundReadsBy, "over">; readonly without: readonly string[]; takenBack(): boolean }>;
  /** Whether all a round read by stands now, for one asked for before this Host started. */
  stillReads(plugin: string, others: readonly string[], projectId: string, by: Omit<RoundReadsBy, "over">): boolean;
  /** A plugin's name now, in the reader's language; nothing for one that is not there any more. */
  pluginTitle(plugin: string): string | undefined;
  /** Ends what the conversation is at, as the person's Stop there does. */
  stop(work: StoredWork): Promise<void>;
}

/** What a round that hands in reads by, as its conversation keeps it. */
export type RoundReadsBy = NonNullable<StoredWork["hands_in"]>;

/** Where the plugins of a Home are told of from: bound by its Assistant while it is served. */
export const scheduledWorksOf = homeBinding<Pick<ScheduledWorks, "turnedOff">>("assistant-scheduled");

export interface ScheduledWorks {
  run(input: AssistantScheduledRunInput, project: LocalHostProjectReference, caller: ActionExecutionContext, holdFolder: HoldFolder): Promise<{ work_id: string }>;
  read(ids: readonly string[], projectId: string, withReply: boolean, plugin: string | undefined, withReads?: boolean): Promise<{ works: AssistantScheduledWork[] }>;
  stop(id: string, projectId: string, caller: ActionExecutionContext): Promise<{ stopped: boolean }>;
  /** What comes of it is not the plugin's to keep: it was turned off meanwhile, or something the round read by was taken back (C-09). */
  lost(work: StoredWork): boolean;
  /** A plugin was turned off in a project, or left it: what is written for it there is not taken any more, also once it is on again. */
  turnedOff(plugin: string, projectId: string): void;
  named(plugins: readonly string[]): AssistantScheduledFor[];
}

/**
 * The Skills a time's round is to work by, as the materials the person would bring with “/”. The plugin's word names nothing (S-skill-delegation):
 * only one the round might open by itself counts, so one the person turned off or keeps for when they name it stays shut.
 */
async function openSkills(ports: Pick<ScheduledPorts, "skills">, project: LocalHostProjectReference, asked: AssistantScheduledRunInput["skills"]): Promise<AssistantMaterial[]> {
  if (!asked?.length) return [];
  const offered = await ports.skills(project);
  return asked.flatMap(({ source, skill_id }, index) => {
    const found = offered.find(({ ref, state, availability }) => ref.skill_id === skill_id && ref.source.plugin_id === source.plugin_id && state === "auto" && availability.available);
    return found ? [{ material_id: `skill-${index}`, kind: "method" as const, title: found.name, explicit: false, method: { kind: "skill" as const, ref: found.ref, name: found.name } }] : [];
  });
}

/**
 * A time a plugin keeps for the person came, and the Assistant is to do something then (batch 125, decision 78): one ordinary conversation is
 * opened in that project for this one time, and its first round carries out the standing words. Nobody is watching that round, so it only
 * reads (`reportOnlyAuthority`, D-23's least read): its answer is its reply, or what it hands in with the one command the plugin named for that
 * (`report`). What the person says there afterwards starts rounds as in any other conversation, without either. The plugin keeps the
 * conversation's id and what was handed in to it, and may ask only about conversations its own times opened, or stop those.
 */
export function createScheduledWorks(ports: ScheduledPorts): ScheduledWorks {
  /** One this plugin's time opened in this project. Another project's, or another's, is no more there than one that was deleted. */
  const theirs = (id: string, projectId: string, plugin: string | undefined): StoredWork | undefined => {
    const work = whenThere(() => ports.store.get(ports.actorId, id));
    return work && plugin !== undefined && work.scheduled_by === plugin && workPartition(work) === projectId ? work : undefined;
  };
  /** The rounds this process opened that hand in, with every take-back since. One from before is judged by what stands now against what it read by. */
  const handsIn = new Map<string, () => boolean>();
  const keep = (id: string, takenBack: () => boolean) => { handsIn.set(id, takenBack); if (handsIn.size > 200) handsIn.delete(handsIn.keys().next().value!); };
  const lost = (work: StoredWork): boolean => {
    const { hands_in, scheduled_by, opened_with } = work;
    return hands_in !== undefined && (hands_in.over === true || (handsIn.get(work.work_id)?.() ?? !ports.stillReads(scheduled_by!, opened_with?.plugins ?? [], workPartition(work), hands_in)));
  };
  return {
    lost,
    turnedOff(plugin, projectId) {
      for (const id of handsIn.keys()) {
        const work = whenThere(() => ports.store.get(ports.actorId, id));
        if (work?.hands_in && !work.hands_in.over && workPartition(work) === projectId && (work.scheduled_by === plugin || work.opened_with?.plugins?.includes(plugin)))
          ports.store.update(ports.actorId, id, null, { hands_in: { ...work.hands_in, over: true } }, false);
      }
    },
    named: plugins => plugins.map(plugin_id => ({ plugin_id, name: ports.pluginTitle(plugin_id) ?? null })),

    async run(input: AssistantScheduledRunInput, project: LocalHostProjectReference, caller: ActionExecutionContext, holdFolder: HoldFolder): Promise<{ work_id: string }> {
      const surface = caller.host_plugin?.plugin_id;
      if (!surface) throw new ActionError("actions.forbidden", "Only a plugin keeps a schedule", { text_key: "common.error.forbidden" });
      // The scope's default lets an ordinary write through; running the Assistant takes the plugin's own declaration, as `services.agents` does.
      if (!caller.permissions.includes(AGENT_RUN_PERMISSION)) throw new ActionError("actions.forbidden", "Plugin did not declare agent:run", { text_key: "common.error.forbidden" });
      const title = input.title.trim(), asking = caller.host_plugin!;
      const channel = (id: string) => { const { channel_id, recommended } = declaredChannel(asking.declaration.manifest, id); return { channel_id, recommended }; };
      const tell = input.tell && { plugin_id: surface, install_id: asking.install_id, done: channel(input.tell.done), stuck: channel(input.tell.failed), ...(input.tell.open ? { open: { ...input.tell.open } } : {}) };
      // Its reply is not theirs either way (`askedByAnother`); what is handed in is the plugin's own, so it holds only what they may read.
      const plugins = input.report ? [...new Set([...(input.for_plugins ?? []), ...othersBehind(caller)])].filter(plugin => plugin !== surface) : [];
      const report = input.report && await ports.reportTo(asking, project, input.report, { plugins, without: input.without ?? [] }), without = report?.without ?? input.without ?? [];
      const opened_with = plugins.length || without.length ? { ...(plugins.length ? { plugins } : {}), ...(without.length ? { without } : {}) } : undefined;
      const held = holdFolder(project.project_id, givenWith({ opened_by: surface, ...(opened_with ? { opened_with } : {}) }));
      const { work_id, opened } = await openHostedWork(ports, { kind: "scheduled", materials: await openSkills(ports, project, input.skills), surface, request_id: input.request_id, title, text: input.text, project, mark: { scheduled_by: surface, ...(tell ? { told_as: tell } : {}), ...(report ? { hands_in: report.reads_by } : {}), ...(opened_with ? { opened_with } : {}) },
        // What it is about goes as the object the conversation is on: only a pointer, read again from its owner for the round.
        context: input.about ? { source: { surface, title, plugin_id: surface }, object: { kind: input.about.kind, id: input.about.id, title: input.about.title ?? title }, captured_at: new Date().toISOString() } : null,
        intent: { byHost: true, report_only: true, schedule_label: title, ...(report ? { report: report.bind } : {}),
          ...(held ? { folder: { ...held, folder: { ...held.folder, access: "read" as const }, directory: { ...held.directory, read_only: true as const }, authority: { folder_for_round_only: true as const, readFolder: { canonical_path: held.directory.canonical_path, workspace_id: held.folder.workspace_id },
              ...(held.authority.prepareFolder ? { prepareFolder: held.authority.prepareFolder } : {}) } } } : { no_folder: { default: true } }) } }, caller);
      if (report && opened) keep(work_id, report.takenBack);
      return { work_id };
    },

    async read(ids: readonly string[], projectId: string, withReply: boolean, plugin: string | undefined, withReads = false): Promise<{ works: AssistantScheduledWork[] }> {
      const works = await Promise.all(ids.map(async (work_id): Promise<AssistantScheduledWork> => {
        const work = theirs(work_id, projectId, plugin);
        if (!work) return { work_id, state: "gone", reply: null };
        const came = await hostedOutcome(ports, work, withReply), without = work.opened_with?.without;
        // What it could not hand in it does not get as a reply either (C-09). It need not wait for the end of what is not taken any more.
        const outcome = lost(work) ? { state: "failed" as const, reply: null, taken_back: true as const, problem: { owner: "workbench", key: "workbench.assistant.scheduled.taken-back" } } : came;
        return { work_id, ...outcome, ...(without?.length ? { without } : {}), ...(withReads ? { reads: await hostedReads(ports, work, ({ provider_id, plugin_id }) => provider_id === SKILLS_PROVIDER_ID || plugin_id === plugin) } : {}) };
      }));
      return { works };
    },

    async stop(id: string, projectId: string, caller: ActionExecutionContext): Promise<{ stopped: boolean }> {
      const at = () => { const work = theirs(id, projectId, caller.host_plugin?.plugin_id); return work && stillHosted(ports.store, id) ? work : undefined; };
      const work = at();
      if (!work || (await hostedOutcome(ports, work, false)).state !== "running") return { stopped: false };
      await caller.beforeEffect();
      // The person may have gone on there while that was asked.
      const now = at();
      if (!now) return { stopped: false };
      await ports.stop(now);
      return { stopped: true };
    },
  };
}

/** The other plugins a call answers: those it came through, and those a round of the Assistant's does it for. */
const othersBehind = (caller: ActionExecutionContext): string[] => [...new Set([...pluginsBehind(caller), ...(caller.answers_plugins ?? [])])].filter(plugin => plugin !== caller.host_plugin?.plugin_id);

/**
 * Another plugin's call stands behind the keeper's. The round read what the keeper may, so its reply goes to the keeper and the person and not
 * through the keeper to a plugin that had it scheduled (S-observation-records ⑭).
 */
const askedByAnother = (caller: ActionExecutionContext): boolean => !!caller.answers_plugins?.length || pluginsBehind(caller).some(plugin => plugin !== caller.host_plugin?.plugin_id);

export function assistantScheduledRegistration(service: () => ScheduledWorks, project: (projectId: string) => Promise<LocalHostProjectReference>, holdFolder: HoldFolder): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  const here = (caller: ActionExecutionContext) => {
    if (caller.project_id === null) throw assistantErrors.scope("Scheduled conversation requires a project", { key: "common.error.project-required" });
    return caller.project_id;
  };
  return { definitions: Object.values(assistantScheduledActions), handlers: [
    bindActionHandler(assistantScheduledActions.run, async (input, caller) => service().run(input, await project(here(caller)), caller, holdFolder)),
    bindActionHandler(assistantScheduledActions.read, (input, caller) => service().read(input.work_ids, here(caller), input.with_reply === true && !askedByAnother(caller), caller.host_plugin?.plugin_id, input.with_reads === true)),
    bindActionHandler(assistantScheduledActions.behind, (input, caller) => ({ plugins: service().named(input.plugins ?? othersBehind(caller)) })),
    bindActionHandler(assistantScheduledActions.stop, (input, caller) => service().stop(input.work_id, here(caller), caller)),
  ] };
}
