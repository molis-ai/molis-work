import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { randomUUID } from "node:crypto";
import { requireSynchronous, setOffByItself, type ActionCallContext, type WorkExecutorTelling } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { AGENT_WORK_KIND, type PluginAgentRole, type PluginAgentWork } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { CharacterRoleCatalog, CharacterTaskSelection } from "@molis-ai/molis-work-contracts/modules/characters";
import { queuedByPerson, type AgentContinuationStartAnswer, type AgentContinuationStartRequest } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentRoundOver, planTextMaterial, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { repeatingFailure } from "@molis-ai/molis-work-host-base";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { permitWork, roleWorksInFolder, withDefaults, workDeclined, type AgentHost, type DispatchTakers } from "@molis-ai/molis-work-service-agent-host";
import type { AgentHostComposition, PluginRoundKind, PluginRoundReport, PluginWorkControl } from "./agent-host-composition.js";
import {
  AGENT_WORK_ASSISTANT,
  AGENT_WORK_RUNTIME,
  agentWorkAdapter,
  agentWorkAssistant,
  agentWorkRefusal,
  agentWorkRows,
  agentWorkStands,
  assertAgentWorkNotTheirs,
  begunAgentWork,
  firstAgentWorkRound,
  keepAgentWork,
  leftByPlace,
  listAgentWorkRoles,
  lookAtAgentWork,
  mayAgentWork,
  overAs,
  ownAgentWork,
  settleAgentWork,
  unattendedStillAllowed,
  unusedAgentWork,
  workOfSession,
  type AgentWorkId as Named,
  type AgentWorkOwner as Whose,
  type AgentWorkRow as Row,
  type BegunAgentWork as Begun,
} from "./agent-works-store.js";
import { partitionObjectsChanged } from "./partition-platform-services.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { onPluginChanged } from "./partition-plugin-scope.js";
import { onHomePermissionRevoked } from "./permission-host.js";
import { unattendedSubject } from "./plugin-unattended.js";

type Pieces = ActionCallContext["pieces_of_work"];
type Asking = Whose & Pick<Row, "id" | "request_id" | "work" | "begun_at">;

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
  permissions(): LocalPermissionService;
  /** Since when the person lets that plugin's work of this full name run with nobody there; null when they do not now. */
  unattended(whose: { readonly plugin_id: string; readonly project_id: string }, work: string): string | null;
  /** How the Host itself is. */
  hosted(): string;
  readonly taking: AgentHostComposition["taking"];
}

/** While nobody can tell, whatever goes on from it asks again. */
const stands = (ask: () => boolean): boolean => { try { return ask(); } catch { return true; } };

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
      const of = (row: Row) => event.subjectKey === `plugin:${row.plugin_id}` ? mayAgentWork(this.ports, row) === false : row.work !== null && event.subjectKey === subjectKeyOf(unattendedSubject(row.work)) && !unattendedStillAllowed(this.ports, row);
      if (/^(?:plugin|workflow):/u.test(event.subjectKey)) void this.#endAll(agentWorkRows(this.ports.homeDirectory, "over IS NULL AND run_id IS NOT NULL").filter(of));
    });
    const offReviews = ports.agentHost.reviews.observe(({ project_id }) => this.changedIn(project_id));
    const offChanged = onPluginChanged(which => { if (which === undefined || which === home) setImmediate(() => { void this.lookAtTurnedOff(); }); });
    // Whoever begins a round in a conversation that is at such work: the plugin hears of that one's end too.
    const offBegan = ports.agentHost.hearBegun(run => { const row = agentWorkRows(this.ports.homeDirectory, "session_id = ?", run.session_id).find(begunAgentWork); if (row) this.#hear(row, run); });
    // What no event tells of (a wait the person let go, a question answered that outlived a restart, a look that failed) is found by looking, here and for everyone.
    const every = setInterval(() => { try { this.#lookAll(); } catch (error) { this.#failures.failed("every", error); } }, LOOK_MS);
    every.unref();
    this.#off = () => { offRevoked(); offChanged(); offReviews(); offBegan(); clearInterval(every); };
  }
  dispose(): void { this.#off(); }

  async start(caller: HostPluginCaller, given: AgentWorkAsked, control: AgentWorkControl): Promise<{ id: string }> {
    const asked = given.work === undefined ? given : { ...given, pieces_of_work: setOffByItself(given.pieces_of_work) };
    const whose = { plugin_id: caller.plugin_id, project_id: caller.project_id! }, key = JSON.stringify([whose.plugin_id, whose.project_id, asked.request_id]);
    if (this.#starting.has(key)) throw agentWorkRefusal.starting();
    this.#starting.add(key);
    try {
      await control.beforeEffect();
      await this.ports.ready();
      control.assertCurrent();
      const before = agentWorkRows(this.ports.homeDirectory, "plugin_id = ? AND project_id = ? AND request_id = ?", whose.plugin_id, whose.project_id, asked.request_id)[0];
      if (before?.run_id) return { id: before.id };
      // Wherever it would be done, and before anything is opened there.
      if (mayAgentWork(this.ports, whose) === false) throw agentWorkRefusal.denied();
      // The person's no stands for the request, however often it is made again: what they press anew is another one.
      if (before?.over === "refused") throw workDeclined();
      // Accepted then, and the answer was lost.
      const accepted = before && await firstAgentWorkRound(this.ports, before);
      if (before && accepted) { this.#follow(keepAgentWork(this.ports.homeDirectory, { ...before, run_id: accepted.run_id }), accepted); return { id: before.id }; }
      const asking = { ...whose, id: before?.id ?? randomUUID(), request_id: asked.request_id, work: asked.work ?? null, begun_at: new Date().toISOString() }, { by } = asked, over = new AbortController();
      const left = before && await unusedAgentWork(this.ports, before) ? before : undefined;
      const row = "own" in by ? await startInOwnConversation(this.ports, caller, asking, left, asked, by, control, over.signal)
        : by.role?.kind === "plugin" ? await startWithPlugin(this.ports, caller, asking, left, asked, by.role, control) : await startWithAssistant(this.ports, asking, asked, by.role, control);
      this.#follow(row, { session_id: row.session_id, run_id: row.run_id }, () => over.abort());
      // Taken back in the moment it was accepted.
      if (!stands(() => agentWorkStands(this.ports, row))) await this.#endAll([row]);
      return { id: row.id };
    } finally { this.#starting.delete(key); }
  }

  async read(whose: Whose, id: Named): Promise<PluginAgentWork> {
    const row = ownAgentWork(this.ports.homeDirectory, whose, id), at = row && await lookAtAgentWork(this.ports, row);
    if (!row || !at) return { state: "gone", reply: null, open: null };
    if (at.settled) settleAgentWork(this.ports.homeDirectory, row, overAs(at));
    const { state, reply, submitted_result, problem, open } = at;
    return { state: row.over === "ended" ? "failed" : state, reply, ...(problem ? { problem } : {}), ...(submitted_result ? { submitted_result } : {}), open, ...await at.there?.() };
  }

  /** The same, once it stands otherwise than `after`. What no event tells of is looked at more often while a call waits for it. */
  async readAfter(whose: Whose, id: Named, after: PluginAgentWork["state"], signal?: AbortSignal): Promise<PluginAgentWork> {
    for (;;) {
      signal?.throwIfAborted();
      const row = ownAgentWork(this.ports.homeDirectory, whose, id), waiting = row && (this.#waiting.get(row.id) ?? new Set());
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
    if (this.ports.hosted() === "running" && this.ports.agentHost.runs(AGENT_WORK_RUNTIME)) for (const row of agentWorkRows(this.ports.homeDirectory, "over IS NULL AND run_id IS NOT NULL")) this.#changed(row as Begun);
    this.#failures.worked("every");
  }
  /** Something of what is open in this project changed: a wait, or what the person is asked. */
  changedIn(project_id: string): void { for (const row of agentWorkRows(this.ports.homeDirectory, "project_id = ? AND over IS NULL AND run_id IS NOT NULL", project_id)) this.#changed(row as Begun); }
  /** Whoever had it done hears of it when it stands otherwise than before: in the call that waits, or woken for it (`services.due.watch`). */
  #changed(row: Pick<Begun, "id">): void {
    if (this.#checking.has(row.id)) { this.#checking.set(row.id, true); return; }
    this.#checking.set(row.id, false);
    void outsidePluginAction(async () => {
      try {
        do {
          this.#checking.set(row.id, false);
          const [now] = agentWorkRows(this.ports.homeDirectory, "id = ?", row.id).filter(begunAgentWork), at = now && await lookAtAgentWork(this.ports, now);
          if (!now) return;
          const state = now.over === "ended" ? "failed" : at?.state ?? "gone", key = `${state}${await at?.goesOnThere?.() ? " theirs" : ""}`;
          if (this.#stood.get(now.id) === key) continue;
          this.#stood.delete(now.id); this.#stood.set(now.id, key);
          if (this.#stood.size > 1000) this.#stood.delete(this.#stood.keys().next().value!);
          for (const go of this.#waiting.get(now.id) ?? []) go();
          if (now.plugin_id) partitionObjectsChanged(this.ports.homeDirectory, now.project_id, now.plugin_id, [now.id, now.request_id].map(id => ({ kind: AGENT_WORK_KIND, id })), undefined, { gone: state === "gone", state });
        } while (this.#checking.get(row.id));
        this.#failures.worked(row.id);
      } catch (error) { this.#failures.failed(row.id, error); } finally { this.#checking.delete(row.id); }
    });
  }

  /** Whom a piece of work can be given to there, of the roles whoever asks may read (`read`): the list an AI's round reads (`catalogueRoles`), and the person's own roles that are not in the project. */
  roles(whose: Whose, read: () => Promise<CharacterRoleCatalog>): Promise<PluginAgentRole[]> {
    return listAgentWorkRoles(this.ports.takers, whose, read);
  }

  async stop(whose: Whose, id: Named, control: PluginWorkControl, also?: { readonly theirs: true }): Promise<void> {
    const row = ownAgentWork(this.ports.homeDirectory, whose, id), at = row && await lookAtAgentWork(this.ports, row);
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
        const rows = this.ports.hosted() === "running" ? agentWorkRows(this.ports.homeDirectory, "over IS NOT 'done' AND run_id IS NOT NULL").filter(row => row.over === null || this.#cut.has(row.id)) : [];
        const off = rows.filter(row => mayAgentWork(this.ports, row) === false || leftByPlace(this.ports, row) || !unattendedStillAllowed(this.ports, row));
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
      const [view] = await agentWorkAdapter(this.ports).collaboration?.read(project_id, session_id, wait_id) ?? [], wait = view?.wait;
      // Which rounds it goes on from, not which was last there: the person may have said something since. One they queued there is theirs.
      const rows = wait && queuedByPerson(wait) ? [] : await Promise.all((wait?.for_rounds.length ? wait.for_rounds : [undefined]).map(run => workOfSession(this.ports, session_id, run)));
      row = rows.find(one => one !== undefined);
      may = !row || await this.#mayGoOn(row);
      // Over as that is, what a round of the person's own waited for there still goes on, for them.
      if (!may && rows.includes(undefined)) row = undefined;
    } catch { return { later: { code: "agent.continuation_no_starter", again: true } }; }
    if (!row) return start();
    if (!may) return { refused: { code: "agent.continuation_stopped" } };
    const answer = await start();
    if ("run" in answer) this.#follow(row, answer.run); else this.#changed(row);
    if (agentWorkRows(this.ports.homeDirectory, "id = ?", row.id)[0]?.over === "ended") await this.#endAll([row]);
    return answer;
  }

  /** The same for a round of a role or a helper that a conversation gave a part to: `round` is the one it works for (`PluginDispatchPorts.onward`). */
  async onward<T>({ session_id, run_id }: AgentRunRef, start: () => Promise<T>): Promise<T | undefined> {
    const row = await workOfSession(this.ports, session_id, run_id);
    if (!row) return start();
    if (!await this.#mayGoOn(row)) return undefined;
    const begun = await start();
    if (agentWorkRows(this.ports.homeDirectory, "id = ?", row.id)[0]?.over === "ended") await this.#endAll([row]);
    return begun;
  }

  /** Whether a conversation was opened in another plugin for work of this kind. The Assistant's own are its as any other. */
  sentTo(session_id: string): boolean { return agentWorkRows(this.ports.homeDirectory, "session_id = ? AND place NOT IN (plugin_id, ?)", session_id, AGENT_WORK_ASSISTANT).length > 0; }

  /** Not once it was ended, nor when the plugin may not have it done now: then it is over for good, a permission given anew later included. */
  async #mayGoOn(row: Begun): Promise<boolean> {
    if (row.over === "ended") return false;
    if (agentWorkStands(this.ports, row)) return true;
    await this.#endAll([row]);
    return false;
  }

  /** One ending of a piece of work after the other: the next finds what the one before left, and what began meanwhile. */
  async #end(row: Begun): Promise<void> {
    // Before anything is stopped: nothing goes on from it from here on.
    settleAgentWork(this.ports.homeDirectory, row, "ended");
    const before = this.#ending.get(row.id), ending = (async () => {
      await before?.catch(() => undefined);
      const at = await lookAtAgentWork(this.ports, row);
      if (at && at.state !== "succeeded") await at.end();
      this.#changed(row);
    })();
    this.#ending.set(row.id, ending);
    try { await ending; } finally { if (this.#ending.get(row.id) === ending) this.#ending.delete(row.id); }
  }
  /** For the Host, on nobody's call: one that cannot be ended keeps no other going. A round that was cut short is over already, and what it left is not. */
  async #endAll(rows: readonly Row[]): Promise<void> {
    await outsidePluginAction(() => Promise.all(rows.filter(begunAgentWork).map(async row => {
      try {
        const at = await lookAtAgentWork(this.ports, row);
        if (at) {
          if (at.state === "succeeded") settleAgentWork(this.ports.homeDirectory, row, "done");
          else {
            await this.#end(row);
            // Whoever did it for another is off: it did not get done, and nobody there says so any more.
            if (leftByPlace(this.ports, row)) at.tellUndone?.();
          }
        }
        this.#failures.worked(row.id);
      } catch (error) { this.#failures.failed(row.id, error); }
    })));
  }

  /** Looks at it again each time a round there stands otherwise. */
  #hear(row: Begun, run: AgentRunRef): void {
    let stood = "";
    const off = agentWorkAdapter(this.ports).observe(run, view => {
      const key = `${view.phase} ${view.awaiting_input.length}`;
      if (key !== stood) { stood = key; this.#changed(row); }
      if (agentRoundOver(view)) queueMicrotask(() => off());
    });
  }

  /** Hears a round of it end. The plugin that does the round is kept up by whoever starts any round (`dispatch/kept.ts`). */
  #follow(row: Begun, run: AgentRunRef, over?: () => void): void {
    let ended = false;
    this.#hear(row, run);
    const off = agentWorkAdapter(this.ports).observe(run, view => {
      if (ended || !agentRoundOver(view)) return;
      ended = true;
      queueMicrotask(() => off());
      over?.();
      // Whether it is turned off for good is on record only a moment later.
      if ([row.plugin_id, row.place].some(id => existingPartitionPluginHost(this.ports.homeDirectory)?.platform(id, row.project_id)?.supervisor.state(id)?.code === "plugin.revoked")) { this.#cut.add(row.id); void this.lookAtTurnedOff(); }
      void outsidePluginAction(() => lookAtAgentWork(this.ports, row)).then(at => { if (at?.settled) settleAgentWork(this.ports.homeDirectory, row, overAs(at)); this.#changed(row); this.#failures.worked(row.id); }).catch(error => this.#failures.failed(row.id, error));
    });
  }
}

/** A conversation of the plugin's own, opened and started as its other ones are (`PluginDispatches`). */
function startInOwnConversation(ports: AgentWorkPorts, caller: HostPluginCaller, asking: Asking, before: Row | undefined, { title, task, goal, materials, workspace_id, caller_tells, pieces_of_work, asked_in }: AgentWorkAsked, { own: role, round, report }: OwnRole, control: AgentWorkControl, over: AbortSignal): Promise<Begun> {
  // A role that only reads, or reports, does it in the one round: that is given less than a conversation's rounds are, and nothing goes on from it.
  const one_call = report !== undefined || round.reads !== undefined;
  return ports.taking(caller, control, async ({ conversations, authority, folders, folder }) => {
    const works = roleWorksInFolder(role), place = !works ? undefined : workspace_id === undefined ? folder : folders.find(one => one.workspace_id === workspace_id);
    if (!works && workspace_id !== undefined) throw agentWorkRefusal.folder();
    if (works && !place) throw authority.noFolderFor?.() ?? agentWorkRefusal.noFolder();
    const directory = place ? { canonical_path: place.canonical_path, realpath_verified: true as const } : undefined, asked = askedAs(role.role_id, place?.canonical_path, title, task, goal, materials, asked_in), again = sameAs(before, asking.plugin_id, asked);
    const of = again ? await conversations.own(again.session_id) : await conversations.open({ title, role_id: role.role_id, ...(directory ? { directory } : {}), asked_in }, authority);
    const row = keepAgentWork(ports.homeDirectory, { ...asking, place: asking.plugin_id, conversation_id: of.id, session_id: of.id, run_id: null, asked, over: null });
    const session = { runtime_id: AGENT_WORK_RUNTIME, session_id: of.id }, adapter = agentWorkAdapter(ports);
    if (goal !== undefined) await adapter.conversation!.setGoal(session, { description: goal }, withDefaults(authority.manifest).conversation.done);
    const { run_id } = await acceptedFirstRound(ports, row, () => conversations.startOwn(of, { task, original_input: hostWords(task), action_gateway: report || round.reads !== false ? true : undefined,
      ...(materials.length ? { text_materials: materials.map((item, index) => planTextMaterial({ material_id: `given-${index + 1}`, ...item, told_once: true })) } : {}) },
    { ...authority, caller_tells, ...(one_call ? { one_call } : {}), assertBeforeDispatch: purpose => { requireSynchronous(authority.assertBeforeDispatch?.(purpose)); assertAgentWorkNotTheirs(ports, row); } }), goal === undefined ? undefined : () => adapter.conversation!.closeGoal(session));
    return keepAgentWork(ports.homeDirectory, { ...row, run_id });
  }, { ...round, pieces_of_work, ...(report ? { report: { reference: report.reference, accept: () => {},
    beforeEffect: async () => { over.throwIfAborted(); await report.beforeEffect(); }, assertCurrent: () => { over.throwIfAborted(); report.assertCurrent(); } } } : {}) });
}

/**
 * The role's own plugin, where that takes work: as when the person hands it over themselves, with its own settings and approvals. The first time the
 * person is asked, as when an AI hands a part there (S-agent-handover). Else the role works in the Assistant.
 */
async function startWithPlugin(ports: AgentWorkPorts, caller: HostPluginCaller, asking: Asking, before: Row | undefined, asked: AgentWorkAsked, role: Extract<CharacterTaskSelection, { kind: "plugin" }>, control: AgentWorkControl): Promise<Begun> {
  const { takers } = ports, { project_id } = asking, { title, task, goal, materials, workspace_id, caller_tells, pieces_of_work } = asked;
  const taker = (await takers?.list(project_id))?.find(one => one.plugin_id === role.plugin_id);
  control.assertCurrent();
  // The card named that plugin and no other: one that takes no work any more is not made up for by the Assistant.
  if ((!takers || !taker) && asked.work !== undefined) throw agentWorkRefusal.role();
  if (!takers || !taker) return startWithAssistant(ports, asking, asked, role, control);
  const way = taker.roles.find(one => one.role_id === role.role_id);
  if (!way) throw agentWorkRefusal.role();
  const signals = [caller.signal, control.signal].filter(signal => signal !== undefined);
  // What the person let run with nobody there named this plugin on its card: that was the yes, and it is asked again at every step.
  const yes = asked.work !== undefined ? { workspace_id: placeFor(taker, workspace_id), assertCurrent: () => {} } : await permitWork(ports.agentHost.reviews, { plugin_id: caller.plugin_id, install_id: caller.install_id, project_id }, taker,
    { request_id: asking.request_id, title, brief: task, way: way.title, materials: [...materials], ...(goal === undefined ? {} : { done: goal }), folder: workspace_id }, { signal: AbortSignal.any(signals), assertCurrent: control.assertCurrent,
      declined: () => { keepAgentWork(ports.homeDirectory, { ...asking, place: taker.plugin_id, conversation_id: "", session_id: "", run_id: null, asked: null, over: "refused" }); } });
  await control.beforeEffect();
  // What they said yes to is what is sent: a conversation opened for this request before is gone on with only if it was opened for the very same.
  const { plugin_id } = taker, opened_for = askedAs(role.role_id, yes.workspace_id, title, task, goal, materials), again = sameAs(before, plugin_id, opened_for), check = () => { control.assertCurrent(); yes.assertCurrent(); };
  const { session_id: conversation_id, runtime_session_id: session_id } = again ? { session_id: again.conversation_id, runtime_session_id: again.session_id }
    : await takers.open(project_id, { plugin_id, title: taker.title, role_id: role.role_id, workspace_id: yes.workspace_id }, { title, ...(goal === undefined ? {} : { done_when: goal }) }, check);
  const row = keepAgentWork(ports.homeDirectory, { ...asking, place: plugin_id, conversation_id, session_id, run_id: null, asked: opened_for, over: null });
  await control.beforeEffect();
  const { run_id } = await acceptedFirstRound(ports, row, () => takers.start(project_id, { plugin_id, session_id: conversation_id }, { task, original_input: hostWords(task), caller_tells: [...caller_tells], ...(materials.length ? { materials: [...materials] } : {}), pieces_of_work: pieces_of_work ?? [] }, () => { check(); assertAgentWorkNotTheirs(ports, row); }));
  return keepAgentWork(ports.homeDirectory, { ...row, run_id });
}

async function startWithAssistant(ports: AgentWorkPorts, asking: Asking, { title, task, goal, materials, workspace_id, caller_tells, pieces_of_work }: AgentWorkAsked, role: CharacterTaskSelection | undefined, control: AgentWorkControl): Promise<Begun> {
  const { plugin_id, project_id, request_id } = asking, project = await ports.project?.(project_id);
  if (!project) throw agentWorkRefusal.unserved();
  if (workspace_id !== undefined) throw agentWorkRefusal.folder();
  const { work_id, session_id, run_id } = await agentWorkAssistant(ports.homeDirectory).start({ plugin_id, request_id, title, task, role, caller_tells, pieces_of_work,
    materials: [...(goal === undefined ? [] : [{ title: "What counts as done", text: goal }]), ...materials] }, project, { beforeEffect: control.beforeEffect, assert_authority_current: control.assertCurrent, ...(control.signal ? { signal: control.signal } : {}) });
  // Whose piece of work it is stays with that conversation, which knows what the person asked there later.
  return keepAgentWork(ports.homeDirectory, { ...asking, place: AGENT_WORK_ASSISTANT, conversation_id: work_id, session_id, run_id, asked: null, over: null });
}

/**
 * Starts the first round of a conversation opened for it. One that was accepted and whose answer was lost is there all the same. Else nothing of the
 * work is left there (`undo`), and where the person began the conversation meanwhile, that is why.
 */
async function acceptedFirstRound(ports: AgentWorkPorts, row: Row, start: () => Promise<{ readonly run_id: string }>, undo?: () => Promise<void>): Promise<{ readonly run_id: string }> {
  try { return await start(); } catch (error) {
    const begun = await firstAgentWorkRound(ports, row).catch(() => undefined);
    if (begun) return begun;
    // Should that fail as well, why the work did not start is still what is said.
    await undo?.().catch(() => undefined);
    assertAgentWorkNotTheirs(ports, row);
    throw error;
  }
}

/** The words it starts with are the plugin's, never the person's: nobody is told that they said them. */
const hostWords = (text: string) => ({ input_id: randomUUID(), text, written_by: "host" as const, occurred_at: new Date().toISOString() });
/** What a conversation is opened for. The same words for another role or folder are something else. */
const askedAs = (...what: readonly unknown[]): string => sha256Json(what.map(one => one ?? null));
/** The one opened for this request before and not started, where it was opened there and for the very same. */
const sameAs = (before: Row | undefined, place: string, asked: string): Row | undefined => before?.place === place && before.asked === asked ? before : undefined;
/** The folder it is done in where nobody can be asked: the one that was named, else the one that plugin works in. */
function placeFor({ folders, folder }: { readonly folders: readonly { readonly workspace_id: string }[]; readonly folder: string | null }, named: string | undefined): string | null {
  if (named !== undefined && !folders.some(one => one.workspace_id === named) || named === undefined && !folder && folders.length > 1) throw agentWorkRefusal.folder();
  return named ?? folder ?? folders[0]?.workspace_id ?? null;
}
/** How often open work is looked at though nothing said that it changed. */
const LOOK_MS = 60_000;
