import { createHash, randomUUID } from "node:crypto";
import { ActionError, LOCAL_PERSON_ACTOR_ID, requireSynchronous, type ActionCallContext, type WorkExecutorTelling } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { subjectKeyOf, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { AGENT_WORK_KIND, type PluginAgentRole, type PluginAgentWork } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { CharacterRoleCatalog, CharacterTaskSelection } from "@molis-ai/molis-work-contracts/modules/characters";
import { queuedByPerson, type AgentContinuationStartAnswer, type AgentContinuationStartRequest } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentRoundOver, planTextMaterial, type AgentRunRef, type AgentRunView, type AgentTurnChanges } from "@molis-ai/molis-work-contracts/services/agent-host";
import { repeatingFailure } from "@molis-ai/molis-work-host-base";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { PROLOGUE_RUNTIME_ID, callerTells, cameAlone, catalogueRoles, givenIn, permitWork, roleWorksInFolder, takenFor, withDefaults, workDeclined, type AgentHost, type DispatchTakers } from "@molis-ai/molis-work-service-agent-host";
import { agentWorkRows, keepAgentWork, settleAgentWork, type AgentWorkRow as Row } from "./agent-works-store.js";
import type { AgentHostComposition, PluginRoundKind, PluginRoundReport, PluginWorkControl } from "./agent-host-composition.js";
import { HOSTED_STATE, hostedPlaceOf, type HostedPlace } from "./assistant/assistant-hosted.js";
import { stateOf, stopWords } from "./assistant/assistant-present.js";
import { cameThere, endRounds, wroteInParts, type RoundsKeeper } from "./assistant/handed-conversation.js";
import { tellPart } from "./notifications/parts.js";
import { partitionObjectsChanged } from "./partition-platform-services.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { onPluginChanged } from "./partition-plugin-scope.js";
import { mayWork } from "./may-run-agents.js";
import { onHomePermissionRevoked } from "./permission-host.js";
import { unattendedSubject } from "./plugin-unattended.js";

/** Where the Assistant does it; any other place is a plugin, by its id. */
const ASSISTANT = "assistant";
const RUNTIME = PROLOGUE_RUNTIME_ID;

type Pieces = ActionCallContext["pieces_of_work"];
type Begun = Row & { readonly run_id: string };
/** Whose work: a plugin's in a project. */
type Whose = Pick<Row, "plugin_id" | "project_id">;
type Asking = Whose & Pick<Row, "id" | "request_id" | "work" | "begun_at">;

/** A piece of work by its id, or by the request it was asked for with. */
type Named = string | { readonly request_id: string };

/** How it stands, and the way to end what is still going of it. */
interface Look extends PluginAgentWork {
  /** Nothing of it is going any more: what the person went on with there is theirs. */
  readonly settled: boolean;
  /** The last of the rounds that came of it. */
  readonly last: AgentRunRef;
  end(): Promise<void>;
  /** Tells the person that it did not get done, in the name of the plugin whose work it is; not where that said it tells them. */
  tellUndone?(): void;
  /** Whether the person goes on in that conversation in words of their own now. */
  goesOnThere?(): Promise<boolean>;
  /** What is done in that conversation now, the person's own rounds after it included. None of one that only answers a call. */
  there?(): Promise<Pick<PluginAgentWork, "doing" | "files" | "theirs">>;
  /** Ends what the person went on with there. */
  endTheirs?(): Promise<void>;
}

/** A role of the plugin's own, with how much of the project its round is given and what it reports with. */
export interface OwnRole { readonly own: ReturnType<typeof withDefaults>["roles"][number]; readonly round: Pick<PluginRoundKind, "reads">; readonly report?: Omit<PluginRoundReport, "accept"> }
/** A piece of work as it was asked for and checked (`plugin-agent-service.ts`). `by` with no `own`: a role of the role list, or none. */
export interface AgentWorkAsked {
  readonly request_id: string; readonly title: string; readonly task: string; readonly goal?: string | undefined;
  readonly materials: readonly { readonly title: string; readonly text: string }[];
  readonly workspace_id?: string | undefined; readonly caller_tells: readonly WorkExecutorTelling[];
  readonly pieces_of_work?: Pieces;
  /** The session of the AI that asked for it, where one did. */
  readonly asked_in?: string | undefined;
  /** What the person let run with nobody there and asks for it now (`unattendedWorkId`). */
  readonly work?: string | undefined;
  readonly by: OwnRole | { readonly role?: CharacterTaskSelection | undefined };
}
/** The call that asks, whose word counts until the work is under way. */
export interface AgentWorkControl extends PluginWorkControl { readonly signal?: AbortSignal | undefined }

export interface AgentWorkPorts {
  readonly homeDirectory: string;
  readonly agentHost: AgentHost;
  ready(): Promise<void>;
  /** The plugins that take work, called as the person; none for a Host that finds no project. */
  readonly takers?: DispatchTakers | undefined;
  readonly project?: ((projectId: string) => Promise<LocalHostProjectReference>) | undefined;
  permissions(): UnifiedPermissionService;
  /** Since when the person lets that plugin's work of this full name run with nobody there; null when they do not now. */
  unattended(whose: { readonly plugin_id: string; readonly project_id: string }, work: string): string | null;
  /** How the Host itself is. */
  hosted(): string;
  readonly taking: AgentHostComposition["taking"];
}

const refusal = {
  starting: () => new ActionError("actions.conflict", "This piece of work is being started", { text_key: "common.error.conflict" }),
  theirs: () => new ActionError("actions.conflict", "The person began to use this conversation: ask again, and the work is done in another one", { text_key: "common.error.conflict" }),
  unserved: () => new ActionError("actions.unavailable", "Nobody does this work here now", { text_key: "common.error.unavailable" }),
  denied: () => new ActionError("actions.plugin_permission", "Plugin lacks an action grant", { text_key: "workbench.kernel.error.plugin-permission" }),
  folder: () => new ActionError("actions.input_invalid", "Agent role does not accept a workspace", { text_key: "common.error.invalid" }),
  noFolder: () => new ActionError("actions.forbidden", "Project has no verified workspace for the agent", { text_key: "workbench.plugin-agent.error.workspace-required" }),
  role: () => new ActionError("actions.input_invalid", "The plugin takes no work as that role now", { text_key: "workbench.agent-host.error.role-unavailable" }),
};
/** While nobody can tell, whatever goes on from it asks again. */
const stands = (ask: () => boolean): boolean => { try { return ask(); } catch { return true; } };
const missing = (error: unknown): undefined => { if (error instanceof ActionError && error.kind === "not_found") return undefined; throw error; };

/**
 * A plugin's work for an AI (S-agent-works): in a conversation of the plugin's own, of another plugin that takes work, or of the Assistant. Which it is
 * the role says. Under way, it no longer needs the call that asked: it goes on until it is done, until it is ended here or by the person, or until the
 * plugin is turned off, removed or not let run Agents any more; begun with nobody there, until that is taken back. Nothing here runs a round: each
 * place does, by its own rules.
 */
export class AgentWorks {
  /** Being started at this moment, by the request. */
  readonly #starting = new Set<string>();
  /** Being ended at this moment, by the piece of work. */
  readonly #ending = new Map<string, Promise<void>>();
  readonly #failures = repeatingFailure("agent-host", "plugin_work_not_followed");
  readonly #off: () => void;
  /** Whose last round was cut short as a plugin it needs stopped. Should that one be off then, and not only new, what the round left ends too. */
  readonly #cut = new Set<string>();
  /** How each piece of work stood when it was last looked at, and who waits in a call for it to stand otherwise. */
  readonly #stood = new Map<string, string>();
  readonly #waiting = new Map<string, Set<() => void>>();
  /** Looked at now, by the piece of work: whether to look once more after that. */
  readonly #checking = new Map<string, boolean>();
  /** While it looks at what was turned off: whether to look once more after that. */
  #looking: boolean | undefined;

  constructor(private readonly ports: AgentWorkPorts) {
    const home = resolveHomeDirectory(ports.homeDirectory), offRevoked = onHomePermissionRevoked(ports.homeDirectory, event => {
      const of = (row: Row) => event.subjectKey === `plugin:${row.plugin_id}` ? this.#may(row) === false : row.work !== null && event.subjectKey === subjectKeyOf(unattendedSubject(row.work)) && !this.#let(row);
      if (/^(?:plugin|workflow):/u.test(event.subjectKey)) void this.#endAll(this.#rows("over IS NULL AND run_id IS NOT NULL").filter(of));
    });
    const offReviews = ports.agentHost.reviews.observe(({ project_id }) => this.changedIn(project_id));
    const offChanged = onPluginChanged(which => { if (which === undefined || which === home) setImmediate(() => { void this.lookAtTurnedOff(); }); });
    // Whoever begins a round in a conversation that is at such work: the plugin hears of that one's end too.
    const offBegan = ports.agentHost.hearBegun(run => { const row = this.#rows("session_id = ?", run.session_id).find(begun); if (row) this.#hear(row, run); });
    // What no event tells of (a wait the person let go, a question answered that outlived a restart, a look that failed) is found by looking, here and for everyone.
    const every = setInterval(() => { try { this.#lookAll(); } catch (error) { this.#failures.failed("every", error); } }, LOOK_MS);
    every.unref();
    this.#off = () => { offRevoked(); offChanged(); offReviews(); offBegan(); clearInterval(every); };
  }
  dispose(): void { this.#off(); }

  async start(caller: HostPluginCaller, asked: AgentWorkAsked, control: AgentWorkControl): Promise<{ id: string }> {
    const whose = { plugin_id: caller.plugin_id, project_id: caller.project_id! }, key = JSON.stringify([whose.plugin_id, whose.project_id, asked.request_id]);
    if (this.#starting.has(key)) throw refusal.starting();
    this.#starting.add(key);
    try {
      await control.beforeEffect();
      await this.ports.ready();
      control.assertCurrent();
      const before = this.#rows("plugin_id = ? AND project_id = ? AND request_id = ?", whose.plugin_id, whose.project_id, asked.request_id)[0];
      if (before?.run_id) return { id: before.id };
      // Wherever it would be done, and before anything is opened there.
      if (this.#may(whose) === false) throw refusal.denied();
      // The person's no stands for the request, however often it is made again: what they press anew is another one.
      if (before?.over === "refused") throw workDeclined();
      // Accepted then, and the answer was lost.
      const accepted = before && await this.#firstRound(before);
      if (before && accepted) { this.#follow(this.#keep({ ...before, run_id: accepted.run_id }), accepted); return { id: before.id }; }
      const asking = { ...whose, id: before?.id ?? randomUUID(), request_id: asked.request_id, work: asked.work ?? null, begun_at: new Date().toISOString() }, { by } = asked, over = new AbortController();
      const left = before && await this.#unused(before) ? before : undefined;
      const row = "own" in by ? await this.#inOwn(caller, asking, left, asked, by, control, over.signal)
        : by.role?.kind === "plugin" ? await this.#withPlugin(caller, asking, left, asked, by.role, control) : await this.#withAssistant(asking, asked, by.role, control);
      this.#follow(row, { session_id: row.session_id, run_id: row.run_id }, () => over.abort());
      // Taken back in the moment it was accepted.
      if (!stands(() => this.#stands(row))) await this.#endAll([row]);
      return { id: row.id };
    } finally { this.#starting.delete(key); }
  }

  /** A conversation of the plugin's own, opened and started as its other ones are (`PluginDispatches`). */
  #inOwn(caller: HostPluginCaller, asking: Asking, before: Row | undefined, { title, task, goal, materials, workspace_id, caller_tells, pieces_of_work, asked_in }: AgentWorkAsked, { own: role, round, report }: OwnRole, control: AgentWorkControl, over: AbortSignal): Promise<Begun> {
    // A role that only reads, or reports, does it in the one round: that is given less than a conversation's rounds are, and nothing goes on from it.
    const one_call = report !== undefined || round.reads !== undefined;
    return this.ports.taking(caller, control, async ({ conversations, authority, folders, folder }) => {
      const works = roleWorksInFolder(role), place = !works ? undefined : workspace_id === undefined ? folder : folders.find(one => one.workspace_id === workspace_id);
      if (!works && workspace_id !== undefined) throw refusal.folder();
      if (works && !place) throw refusal.noFolder();
      const directory = place ? { canonical_path: place.canonical_path, realpath_verified: true as const } : undefined, asked = askedAs(role.role_id, place?.canonical_path, title, task, goal, materials, asked_in), again = sameAs(before, asking.plugin_id, asked);
      const of = again ? await conversations.own(again.session_id) : await conversations.open({ title, role_id: role.role_id, ...(directory ? { directory } : {}), asked_in }, authority);
      const row = this.#keep({ ...asking, place: asking.plugin_id, conversation_id: of.id, session_id: of.id, run_id: null, asked, over: null });
      const session = { runtime_id: RUNTIME, session_id: of.id };
      if (goal !== undefined) await this.#adapter().conversation!.setGoal(session, { description: goal }, withDefaults(authority.manifest).conversation.done);
      const { run_id } = await this.#accepted(row, () => conversations.startOwn(of, { task, original_input: hostWords(task), action_gateway: report || round.reads !== false ? true : undefined,
        ...(materials.length ? { text_materials: materials.map((item, index) => planTextMaterial({ material_id: `given-${index + 1}`, ...item, told_once: true })) } : {}) },
      { ...authority, caller_tells, ...(one_call ? { one_call } : {}), assertBeforeDispatch: purpose => { requireSynchronous(authority.assertBeforeDispatch?.(purpose)); this.#assertNotTheirs(row); } }), goal === undefined ? undefined : () => this.#adapter().conversation!.closeGoal(session));
      return this.#keep({ ...row, run_id });
    }, { ...round, pieces_of_work, ...(report ? { report: { reference: report.reference, accept: () => {},
      beforeEffect: async () => { over.throwIfAborted(); await report.beforeEffect(); }, assertCurrent: () => { over.throwIfAborted(); report.assertCurrent(); } } } : {}) });
  }

  /**
   * The role's own plugin, where that takes work: as when the person hands it over themselves, with its own settings and approvals. The first time the
   * person is asked, as when an AI hands a part there (S-agent-handover). Else the role works in the Assistant.
   */
  async #withPlugin(caller: HostPluginCaller, asking: Asking, before: Row | undefined, asked: AgentWorkAsked, role: Extract<CharacterTaskSelection, { kind: "plugin" }>, control: AgentWorkControl): Promise<Begun> {
    const { takers } = this.ports, { project_id } = asking, { title, task, goal, materials, workspace_id, caller_tells, pieces_of_work } = asked;
    const taker = (await takers?.list(project_id))?.find(one => one.plugin_id === role.plugin_id);
    control.assertCurrent();
    // The card named that plugin and no other: one that takes no work any more is not made up for by the Assistant.
    if ((!takers || !taker) && asked.work !== undefined) throw refusal.role();
    if (!takers || !taker) return this.#withAssistant(asking, asked, role, control);
    const way = taker.roles.find(one => one.role_id === role.role_id);
    if (!way) throw refusal.role();
    const signals = [caller.signal, control.signal].filter(signal => signal !== undefined);
    // What the person let run with nobody there named this plugin on its card: that was the yes, and it is asked again at every step.
    const yes = asked.work !== undefined ? { workspace_id: placeFor(taker, workspace_id), assertCurrent: () => {} } : await permitWork(this.ports.agentHost.reviews, { plugin_id: caller.plugin_id, install_id: caller.install_id, project_id }, taker,
      { request_id: asking.request_id, title, brief: task, way: way.title, materials: [...materials], ...(goal === undefined ? {} : { done: goal }), folder: workspace_id }, { signal: AbortSignal.any(signals), assertCurrent: control.assertCurrent,
        declined: () => { this.#keep({ ...asking, place: taker.plugin_id, conversation_id: "", session_id: "", run_id: null, asked: null, over: "refused" }); } });
    await control.beforeEffect();
    // What they said yes to is what is sent: a conversation opened for this request before is gone on with only if it was opened for the very same.
    const { plugin_id } = taker, opened_for = askedAs(role.role_id, yes.workspace_id, title, task, goal, materials), again = sameAs(before, plugin_id, opened_for), check = () => { control.assertCurrent(); yes.assertCurrent(); };
    const { session_id: conversation_id, runtime_session_id: session_id } = again ? { session_id: again.conversation_id, runtime_session_id: again.session_id }
      : await takers.open(project_id, { plugin_id, title: taker.title, role_id: role.role_id, workspace_id: yes.workspace_id }, { title, ...(goal === undefined ? {} : { done_when: goal }) }, check);
    const row = this.#keep({ ...asking, place: plugin_id, conversation_id, session_id, run_id: null, asked: opened_for, over: null });
    await control.beforeEffect();
    const { run_id } = await this.#accepted(row, () => takers.start(project_id, { plugin_id, session_id: conversation_id }, { task, original_input: hostWords(task), caller_tells: [...caller_tells], ...(materials.length ? { materials: [...materials] } : {}), pieces_of_work: pieces_of_work ?? [] }, () => { check(); this.#assertNotTheirs(row); }));
    return this.#keep({ ...row, run_id });
  }

  async #withAssistant(asking: Asking, { title, task, goal, materials, workspace_id, caller_tells, pieces_of_work }: AgentWorkAsked, role: CharacterTaskSelection | undefined, control: AgentWorkControl): Promise<Begun> {
    const { plugin_id, project_id, request_id } = asking, project = await this.ports.project?.(project_id);
    if (!project) throw refusal.unserved();
    if (workspace_id !== undefined) throw refusal.folder();
    const { work_id, session_id, run_id } = await this.#assistant().start({ plugin_id, request_id, title, task, role, caller_tells, pieces_of_work,
      materials: [...(goal === undefined ? [] : [{ title: "What counts as done", text: goal }]), ...materials] }, project, { beforeEffect: control.beforeEffect, assert_authority_current: control.assertCurrent, ...(control.signal ? { signal: control.signal } : {}) });
    // Whose piece of work it is stays with that conversation, which knows what the person asked there later.
    return this.#keep({ ...asking, place: ASSISTANT, conversation_id: work_id, session_id, run_id, asked: null, over: null });
  }

  /**
   * Starts the first round of a conversation opened for it. One that was accepted and whose answer was lost is there all the same. Else nothing of the
   * work is left there (`undo`), and where the person began the conversation meanwhile, that is why.
   */
  async #accepted(row: Row, start: () => Promise<{ readonly run_id: string }>, undo?: () => Promise<void>): Promise<{ readonly run_id: string }> {
    try { return await start(); } catch (error) {
      const begun = await this.#firstRound(row).catch(() => undefined);
      if (begun) return begun;
      // Should that fail as well, why the work did not start is still what is said.
      await undo?.().catch(() => undefined);
      this.#assertNotTheirs(row);
      throw error;
    }
  }
  /** The round it was opened for, which begins with the Host's words (`hostWords`). One the person began there is theirs, and no work of a plugin's. */
  async #firstRound({ session_id }: Row): Promise<AgentRunRef | undefined> {
    const [first] = await this.#rounds(session_id);
    return first?.given?.person === false ? { session_id, run_id: first.run_id } : undefined;
  }
  /** Whether one that was opened for it is there as it was left: the person neither began to use it nor put it away. */
  async #unused({ session_id }: Row): Promise<boolean> {
    if ((await this.#record(session_id))?.rounds.length !== 0) return false;
    return (await this.#adapter().sessionLifecycle!.read({ runtime_id: RUNTIME, session_id })).view.state !== "archived";
  }
  /** Asked in the tick the work is sent there: the person may have begun the conversation meanwhile. */
  #assertNotTheirs({ session_id }: Row): void {
    const first = this.#adapter().collaboration?.boards?.handouts.session(session_id)?.rounds[0];
    if (first && first.given?.person !== false) throw refusal.theirs();
  }

  async read(whose: Whose, id: Named): Promise<PluginAgentWork> {
    const row = this.#own(whose, id), at = row && await this.#look(row);
    if (!row || !at) return { state: "gone", reply: null, open: null };
    if (at.settled) this.#settle(row, overAs(at));
    const { state, reply, submitted_result, problem, open } = at;
    return { state: row.over === "ended" ? "failed" : state, reply, ...(problem ? { problem } : {}), ...(submitted_result ? { submitted_result } : {}), open, ...await at.there?.() };
  }

  /** The same, once it stands otherwise than `after`. What no event tells of is looked at more often while a call waits for it. */
  async readAfter(whose: Whose, id: Named, after: PluginAgentWork["state"], signal?: AbortSignal): Promise<PluginAgentWork> {
    for (;;) {
      signal?.throwIfAborted();
      const row = this.#own(whose, id), waiting = row && (this.#waiting.get(row.id) ?? new Set());
      // Heard from before it is read: what changes while it is being read is not missed.
      let go = () => {};
      const changed = new Promise<void>(resolve => { go = resolve; }), timer = setTimeout(go, 15_000);
      if (row) this.#waiting.set(row.id, waiting!.add(go));
      signal?.addEventListener("abort", go, { once: true });
      try {
        const at = await this.read(whose, id);
        if (at.state !== after || !row) return at;
        await changed;
      } finally { clearTimeout(timer); signal?.removeEventListener("abort", go); waiting?.delete(go); if (row && !waiting!.size) this.#waiting.delete(row.id); }
    }
  }

  /** Not before the runtime is up: nothing of it goes on until then. */
  #lookAll(): void {
    if (this.ports.hosted() === "running" && this.ports.agentHost.runs(RUNTIME)) for (const row of this.#rows("over IS NULL AND run_id IS NOT NULL")) this.#changed(row as Begun);
    this.#failures.worked("every");
  }
  /** Something of what is open in this project changed: a wait, or what the person is asked. */
  changedIn(project_id: string): void { for (const row of this.#rows("project_id = ? AND over IS NULL AND run_id IS NOT NULL", project_id)) this.#changed(row as Begun); }
  /** Whoever had it done hears of it when it stands otherwise than before: in the call that waits, or woken for it (`services.due.watch`). */
  #changed(row: Pick<Begun, "id">): void {
    if (this.#checking.has(row.id)) { this.#checking.set(row.id, true); return; }
    this.#checking.set(row.id, false);
    void outsidePluginAction(async () => {
      try {
        do {
          this.#checking.set(row.id, false);
          const [now] = this.#rows("id = ?", row.id).filter(begun), at = now && await this.#look(now);
          if (!now) return;
          const state = now.over === "ended" ? "failed" : at?.state ?? "gone", stands = `${state}${await at?.goesOnThere?.() ? " theirs" : ""}`;
          if (this.#stood.get(now.id) === stands) continue;
          this.#stood.delete(now.id); this.#stood.set(now.id, stands);
          if (this.#stood.size > 1000) this.#stood.delete(this.#stood.keys().next().value!);
          for (const go of this.#waiting.get(now.id) ?? []) go();
          if (now.plugin_id) partitionObjectsChanged(this.ports.homeDirectory, now.project_id, now.plugin_id, [now.id, now.request_id].map(id => ({ kind: AGENT_WORK_KIND, id })), undefined, { gone: state === "gone" });
        } while (this.#checking.get(row.id));
        this.#failures.worked(row.id);
      } catch (error) { this.#failures.failed(row.id, error); } finally { this.#checking.delete(row.id); }
    });
  }

  /** Whom a piece of work can be given to there, of the roles whoever asks may read (`read`): the list an AI's round reads (`catalogueRoles`), and the person's own roles that are not in the project. */
  async roles({ plugin_id, project_id }: Whose, read: () => Promise<CharacterRoleCatalog>): Promise<PluginAgentRole[]> {
    const { takers } = this.ports;
    if (!takers) throw refusal.unserved();
    // Who takes work first: asking wakes a plugin, and its roles are there from then on.
    const places = { plugin_id, takers: await takers.list(project_id, true) }, catalog = await read(), here = new Set(catalog.members.map(({ role }) => role.current.original.character_id));
    const own = catalog.in_project ? catalog.originals.filter(({ ref }) => !here.has(ref.character_id)) : [];
    return [...catalogueRoles(catalog, places).map(({ role: { ref, title, works }, purpose, available }) => {
      const way = ref.kind === "plugin" ? works?.roles.find(one => one.role_id === ref.role_id) : undefined, folders = works?.folders.map(one => one.workspace_id).sort((one, other) => Number(other === works.folder) - Number(one === works.folder));
      const plugin = works?.title ?? (ref.kind === "plugin" ? catalog.plugin_roles.find(one => one.ref.plugin_id === ref.plugin_id)?.plugin_title : undefined);
      return { role: ref, title, available, ...(purpose ? { purpose } : {}), ...(plugin ? { plugin } : {}), ...(folders?.length ? { folders } : {}), ...(way?.changes_files ? { changes_files: true as const } : {}) };
    }), ...places.takers.flatMap(({ plugin_id: taker, title: plugin, idle }) => taker === plugin_id || !idle ? [] : idle.roles.map(({ role_id, title, purpose, changes_files }) =>
      ({ role: { kind: "plugin" as const, plugin_id: taker, role_id }, title, plugin, available: false, problem: idle.problem, ...(purpose ? { purpose } : {}), ...(changes_files ? { changes_files } : {}) }))),
    ...own.map(({ ref, title, availability: { available } }) => ({ role: ref, title, available }))];
  }

  async stop(whose: Whose, id: Named, control: PluginWorkControl, also?: { readonly theirs: true }): Promise<void> {
    const row = this.#own(whose, id), at = row && await this.#look(row);
    if (!row || !at || at.state === "succeeded" && !also) return;
    await control.beforeEffect(); control.assertCurrent();
    if (at.state !== "succeeded") await this.#end(row);
    if (also) await at.endTheirs?.();
  }

  /**
   * What is turned off, whatever turned it off and whether or not it ran then, or may run no Agents any more, has none of its work going on (C-09), nor has
   * what the person let run with nobody there and took back, and
   * what is turned off goes on with none it does for others. Looked at as the Host starts and each time a plugin of this Home changed; one look at a time.
   */
  async lookAtTurnedOff(): Promise<void> {
    const looking = this.#looking !== undefined;
    this.#looking = looking;
    if (looking) return;
    try {
      do {
        this.#looking = false;
        const rows = this.ports.hosted() === "running" ? this.#rows("over IS NOT 'done' AND run_id IS NOT NULL").filter(row => row.over === null || this.#cut.has(row.id)) : [];
        const off = rows.filter(row => this.#may(row) === false || this.#leftBy(row) || !this.#let(row));
        for (const { id } of off) this.#cut.delete(id);
        await this.#endAll(off);
      } while (this.#looking);
      this.#failures.worked("turned-off");
    } catch (error) { this.#failures.failed("turned-off", error); }
    finally { this.#looking = undefined; }
  }

  /** What was going of it when its plugin was uninstalled (`forgetAgentWorks`) ends, also where it was asleep. */
  uninstalled(open: readonly Row[]): void { void this.#endAll(open); }

  /**
   * The Host is about to have a conversation go on by itself (S-continuation-start), the Assistant's included. One at such a piece of work goes on
   * only while the plugin whose work it is may have it done, and what it does from there on is still for that.
   */
  async goOn({ project_id, session_id, wait_id }: AgentContinuationStartRequest, start: () => Promise<AgentContinuationStartAnswer>): Promise<AgentContinuationStartAnswer> {
    let row: Begun | undefined, may = true;
    try {
      const [view] = await this.#adapter().collaboration?.read(project_id, session_id, wait_id) ?? [], wait = view?.wait;
      // Which rounds it goes on from, not which was last there: the person may have said something since. One they queued there is theirs.
      const rows = wait && queuedByPerson(wait) ? [] : await Promise.all((wait?.for_rounds.length ? wait.for_rounds : [undefined]).map(run => this.#workOf(session_id, run)));
      row = rows.find(one => one !== undefined);
      may = !row || await this.#mayGoOn(row);
      // Over as that is, what a round of the person's own waited for there still goes on, for them.
      if (!may && rows.includes(undefined)) row = undefined;
    } catch { return { later: { code: "agent.continuation_no_starter", again: true } }; }
    if (!row) return start();
    if (!may) return { refused: { code: "agent.continuation_stopped" } };
    const answer = await start();
    if ("run" in answer) this.#follow(row, answer.run); else this.#changed(row);
    await this.#endedMeanwhile(row);
    return answer;
  }

  /** The same for a round of a role or a helper that a conversation gave a part to: `round` is the one it works for (`PluginDispatchPorts.onward`). */
  async onward<T>({ session_id, run_id }: AgentRunRef, start: () => Promise<T>): Promise<T | undefined> {
    const row = await this.#workOf(session_id, run_id);
    if (!row) return start();
    if (!await this.#mayGoOn(row)) return undefined;
    const begun = await start();
    await this.#endedMeanwhile(row);
    return begun;
  }

  /** The conversations of a plugin's own at a piece of its work that is not over. */
  atWork({ plugin_id, project_id }: Whose): readonly string[] {
    return this.#rows("plugin_id = ? AND project_id = ? AND place = ? AND over IS NULL AND run_id IS NOT NULL", plugin_id, project_id, plugin_id).map(row => row.session_id);
  }

  /** Whether a conversation was opened in another plugin for work of this kind. The Assistant's own are its as any other. */
  sentTo(session_id: string): boolean { return this.#rows("session_id = ? AND place NOT IN (plugin_id, ?)", session_id, ASSISTANT).length > 0; }

  /** Not once it was ended, nor when the plugin may not have it done now: then it is over for good, a permission given anew later included. */
  async #mayGoOn(row: Begun): Promise<boolean> {
    if (row.over === "ended") return false;
    if (this.#stands(row)) return true;
    await this.#endAll([row]);
    return false;
  }
  /** Taken back while a round of it was being started: that one ends too. */
  async #endedMeanwhile(row: Begun): Promise<void> { if (this.#rows("id = ?", row.id)[0]?.over === "ended") await this.#endAll([row]); }

  /** The piece of work a conversation is at, now or as of its round `run_id`: none in a round somebody began in words of their own, or that came of such a one. A part another plugin took is at the work it was handed out for. */
  async #workOf(session_id: string, run_id?: string): Promise<Begun | undefined> {
    const { collaboration } = this.#adapter(), row = this.#rows("session_id = ?", session_id).find(begun);
    if (row?.place === ASSISTANT) return this.#assistant().stillAt(row.conversation_id, run_id) ? row : undefined;
    if (row) return cameAlone(await this.#rounds(session_id), row.run_id, run_id) ? row : undefined;
    const boards = collaboration?.boards, taken = boards && await takenFor(boards, session_id, run_id), giver = boards && !taken?.round ? await givenIn(boards, session_id) : undefined;
    // Which of its parts a session does, the Assistant knows.
    const from = giver ? this.#rows("session_id = ? AND place = ?", giver, ASSISTANT).find(begun) : undefined;
    const round = taken?.round ?? (from && await this.#assistant().worksFor(from.conversation_id, session_id, run_id));
    return round && this.#workOf(round.session_id, round.run_id);
  }

  async #look(row: Begun): Promise<Look | undefined> {
    const at = await this.#lookAt(row);
    if (at?.state === "running" && await this.#asksThem(row, at.last)) return { ...at, state: "waiting" };
    // What its last round waited for was given up: it did not get done, however well that round ended.
    return at?.state === "succeeded" && row.over === null && await this.#gaveUp(at.last) ? { ...at, state: "failed" } : at;
  }
  /** Something it goes on from waits for the person, and so does the work: for their approval, however many steps down, or for what a part of it asks them. */
  async #asksThem({ place, project_id, conversation_id }: Begun, { session_id }: AgentRunRef): Promise<boolean> {
    const adapter = this.#adapter(), [view] = await adapter.collaboration?.read(project_id, session_id) ?? [];
    if (view?.asks_approval) return true;
    if (place === ASSISTANT) return this.#assistant().partsAsk(conversation_id);
    const scene = view && this.ports.agentHost.dispatches((await adapter.readSession({ runtime_id: RUNTIME, session_id })).owner);
    return (await scene?.seen(view!))?.asks !== undefined;
  }
  async #gaveUp({ session_id, run_id }: AgentRunRef): Promise<boolean> {
    return (await this.#rounds(session_id)).find(one => one.run_id === run_id)?.given_up !== undefined;
  }
  async #rounds(session_id: string) { return (await this.#record(session_id))?.rounds ?? []; }
  async #record(session_id: string) {
    const handouts = this.#adapter().collaboration?.boards?.handouts;
    await handouts?.load(session_id);
    return handouts?.session(session_id);
  }

  async #lookAt(row: Begun): Promise<Look | undefined> {
    const over = (state: PluginAgentWork["state"]) => state === "succeeded" || state === "failed";
    if (row.place === ASSISTANT) {
      const assistant = this.#assistant(), at = await assistant.look(row.conversation_id);
      return at && { state: at.state, reply: at.reply, ...(at.problem ? { problem: at.problem } : {}), open: { surface: ASSISTANT, id: row.conversation_id }, settled: over(at.state), last: at.last, end: () => this.#endRounds(row, at.rounds, assistant.keeper(row.conversation_id)) };
    }
    const adapter = this.#adapter(), session = await adapter.readSession({ runtime_id: RUNTIME, session_id: row.session_id }).catch(missing);
    if (session?.owner.plugin_id !== row.place) return undefined;
    const keeper = this.ports.agentHost.dispatches(session.owner), { came, latest, next } = await cameThere(adapter, row, row.run_id, keeper);
    const ref = (run_id: string) => ({ session_id: row.session_id, run_id }), last = await adapter.read(ref(came.at(-1)?.run_id ?? row.run_id));
    const since = session.runs.slice(Math.max(0, session.runs.findIndex(run => run.run_id === row.run_id))), after = since.filter(run => !came.some(one => one.run_id === run.run_id));
    const goesOnThere = async () => { const now = since.at(-1); return after.some(run => run.run_id === now?.run_id) && !agentRoundOver(await adapter.read(now!)); };
    const recovery = latest && Boolean(session.recovery) && last.phase !== "awaiting-input";
    const home = this.ports.homeDirectory, of = { id: row.session_id, session_id: row.session_id, title: session.title }, undone = { what: "unfinished", key: `round-done:${last.ref.run_id}` } as const;
    const state = recovery || !agentRoundOver(last) ? HOSTED_STATE[stateOf(last.phase, recovery)] : next ?? HOSTED_STATE[stateOf(last.phase, false)];
    return { state, reply: state === "running" ? null : saidLast(last), ...(state === "failed" && last.stop_category ? { problem: stopWords(last) } : {}), ...(last.submitted_result ? { submitted_result: last.submitted_result } : {}),
      // One that only read answered a call of the plugin's: there is no conversation in it to open.
      open: last.frozen.one_call ? null : { surface: row.place, id: row.conversation_id }, settled: over(state), last: last.ref,
      // What somebody began there in words of their own is theirs, also while the work goes on with it.
      end: () => this.#endRounds(row, came.filter(one => !one.said).map(one => ref(one.run_id)), keeper),
      tellUndone: () => { if (!callerTells(undone, last.frozen.caller_tells ?? [])) tellPart(home, row, of, of, undone); },
      ...(last.frozen.one_call ? {} : { goesOnThere, endTheirs: () => this.#endRounds(row, after, keeper), there: async () => {
        const rounds = await Promise.all(since.map(run => adapter.read(run))), doing = doingOf(last);
        const files = last.frozen.directory && filesOf([...rounds.flatMap(round => round.turn_changes ?? []), ...await wroteInParts(adapter, row, since, keeper)]);
        return { ...(doing ? { doing } : {}), ...(files?.length ? { files } : {}), ...(await goesOnThere() ? { theirs: true as const } : {}) };
      } }) };
  }

  /** The one way it ends, in each place. */
  #endRounds(row: Begun, rounds: readonly AgentRunRef[], keeper: RoundsKeeper | undefined): Promise<void> { return endRounds(this.#adapter(), { ...row, actor_id: LOCAL_PERSON_ACTOR_ID }, rounds, keeper); }

  /** One ending of a piece of work after the other: the next finds what the one before left, and what began meanwhile. */
  async #end(row: Begun): Promise<void> {
    // Before anything is stopped: nothing goes on from it from here on.
    this.#settle(row, "ended");
    const before = this.#ending.get(row.id), ending = (async () => {
      await before?.catch(() => undefined);
      const at = await this.#look(row);
      if (at && at.state !== "succeeded") await at.end();
      this.#changed(row);
    })();
    this.#ending.set(row.id, ending);
    try { await ending; } finally { if (this.#ending.get(row.id) === ending) this.#ending.delete(row.id); }
  }
  /** For the Host, on nobody's call: one that cannot be ended keeps no other going. A round that was cut short is over already, and what it left is not. */
  async #endAll(rows: readonly Row[]): Promise<void> {
    await this.#forEach(rows, async (row, at) => {
      if (at.state === "succeeded") return this.#settle(row, "done");
      await this.#end(row);
      // Whoever did it for another is off: it did not get done, and nobody there says so any more.
      if (this.#leftBy(row)) at.tellUndone?.();
    });
  }
  async #forEach(rows: readonly Row[], act: (row: Begun, at: Look) => Promise<void>): Promise<void> {
    await outsidePluginAction(() => Promise.all(rows.filter(begun).map(async row => {
      try {
        const at = await this.#look(row);
        if (at) await act(row, at);
        this.#failures.worked(row.id);
      } catch (error) { this.#failures.failed(row.id, error); }
    })));
  }

  /** Looks at it again each time a round there stands otherwise. */
  #hear(row: Begun, run: AgentRunRef): void {
    let stood = "";
    const off = this.#adapter().observe(run, view => {
      const stands = `${view.phase} ${view.awaiting_input.length}`;
      if (stands !== stood) { stood = stands; this.#changed(row); }
      if (agentRoundOver(view)) queueMicrotask(() => off());
    });
  }

  /** Hears a round of it end. The plugin that does the round is kept up by whoever starts any round (`dispatch/kept.ts`). */
  #follow(row: Begun, run: AgentRunRef, over?: () => void): void {
    let ended = false;
    this.#hear(row, run);
    const off = this.#adapter().observe(run, view => {
      if (ended || !agentRoundOver(view)) return;
      ended = true;
      queueMicrotask(() => off());
      over?.();
      // Whether it is turned off for good is on record only a moment later.
      if ([row.plugin_id, row.place].some(id => existingPartitionPluginHost(this.ports.homeDirectory)?.platform(id, row.project_id)?.supervisor.state(id)?.code === "plugin.revoked")) { this.#cut.add(row.id); void this.lookAtTurnedOff(); }
      void outsidePluginAction(() => this.#look(row)).then(at => { if (at?.settled) this.#settle(row, overAs(at)); this.#changed(row); this.#failures.worked(row.id); }).catch(error => this.#failures.failed(row.id, error));
    });
  }

  /** Taken back and given again is given for what comes after. */
  #let({ work, begun_at, ...row }: Row): boolean {
    const since = work === null ? begun_at : this.ports.unattended(row, work);
    return since !== null && Date.parse(since) <= Date.parse(begun_at);
  }
  /** The person has its plugin on in this project, up or asleep, and lets it run Agents, and so the one that does it. Throws while nobody can tell. */
  #stands(row: Row): boolean {
    const may = this.#may(row);
    if (may === undefined) throw refusal.unserved();
    return may && !this.#leftBy(row) && this.#let(row);
  }
  /** Undefined while nobody can tell. */
  #may(whose: Whose): boolean | undefined { return this.ports.hosted() === "running" ? mayWork(this.ports.homeDirectory, () => this.ports.permissions(), whose, true) : undefined; }
  /** Undefined while nobody can tell. */
  #isOn(plugin_id: string, { project_id }: Whose): boolean | undefined {
    return this.ports.hosted() === "running" ? existingPartitionPluginHost(this.ports.homeDirectory)?.isOn(plugin_id, project_id) : undefined;
  }
  /** The plugin that does it for another one was turned off. */
  #leftBy(row: Row): boolean { return row.place !== ASSISTANT && row.place !== row.plugin_id && this.#isOn(row.place, row) === false; }

  #adapter() { return this.ports.agentHost.adapter(RUNTIME); }
  #assistant(): HostedPlace {
    const place = hostedPlaceOf.get(this.ports.homeDirectory);
    if (!place) throw refusal.unserved();
    return place;
  }

  #own({ plugin_id, project_id }: Whose, id: Named): Begun | undefined {
    return this.#rows(`${typeof id === "string" ? "id" : "request_id"} = ? AND plugin_id = ? AND project_id = ?`, typeof id === "string" ? id : id.request_id, plugin_id, project_id).find(begun);
  }
  #rows(where: string, ...values: readonly string[]): Row[] { return agentWorkRows(this.ports.homeDirectory, where, ...values); }
  #keep<R extends Row>(row: R): R { return keepAgentWork(this.ports.homeDirectory, row); }
  #settle(row: Row, over: "done" | "ended"): void { settleAgentWork(this.ports.homeDirectory, row, over); }
}

/** The words it starts with are the plugin's, never the person's: nobody is told that they said them. */
const hostWords = (text: string) => ({ input_id: randomUUID(), text, written_by: "host" as const, occurred_at: new Date().toISOString() });
/** What a conversation is opened for. The same words for another role or folder are something else. */
const askedAs = (...what: readonly unknown[]): string => createHash("sha256").update(JSON.stringify(what.map(one => one ?? null))).digest("hex");
/** The one opened for this request before and not started, where it was opened there and for the very same. */
const sameAs = (before: Row | undefined, place: string, asked: string): Row | undefined => before?.place === place && before.asked === asked ? before : undefined;
/** The folder it is done in where nobody can be asked: the one that was named, else the one that plugin works in. */
function placeFor({ folders, folder }: { readonly folders: readonly { readonly workspace_id: string }[]; readonly folder: string | null }, named: string | undefined): string | null {
  if (named !== undefined && !folders.some(one => one.workspace_id === named) || named === undefined && !folder && folders.length > 1) throw refusal.folder();
  return named ?? folder ?? folders[0]?.workspace_id ?? null;
}
/** How often open work is looked at though nothing said that it changed. */
const LOOK_MS = 60_000;
const DOING = { "file-read": "read", "file-change": "change", command: "command" } as const;
function doingOf({ phase, activity }: Pick<AgentRunView, "phase" | "activity">): PluginAgentWork["doing"] {
  const step = phase === "running" ? activity.filter(one => one.state === "started").at(-1) : undefined;
  if (!step) return undefined;
  const kind = step.activity_kind && step.activity_kind in DOING ? DOING[step.activity_kind as keyof typeof DOING] : "other";
  return { kind, file: kind === "read" || kind === "change" ? step.target || null : null };
}
/** Each file once, as it was last written, by whichever of its rounds. */
function filesOf(turns: readonly AgentTurnChanges[]): NonNullable<PluginAgentWork["files"]> {
  const files = new Map([...turns].sort((a, b) => (Date.parse(a.at ?? "") || 0) - (Date.parse(b.at ?? "") || 0)).flatMap(turn => turn.files).map(({ path, digest }) => [path, digest]));
  return [...files].map(([path, digest]) => ({ path, digest }));
}
/** How it stays, whatever becomes of the conversation: one that did not get done is not done later. */
const overAs = ({ state }: Pick<Look, "state">) => state === "failed" ? "ended" : "done";
const begun = (row: Row): row is Begun => row.run_id !== null;
const saidLast = ({ turns }: Pick<AgentRunView, "turns">): string | null => turns.filter(turn => turn.kind === "assistant" && turn.text?.trim()).at(-1)?.text ?? null;
