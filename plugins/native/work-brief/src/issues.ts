import { ActionError, bindActionHandler, RUN_MISSED_GRACE_MS, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type SelfRunning } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_REFRESH_ENTRY_KEY, type PluginDueDelivery, type PluginHostServices } from "@molis-ai/molis-work-contracts/platform/plugin";
import { KNOWLEDGE_REF_PATTERN } from "@molis-ai/molis-work-contracts/services/knowledge";
import { elsewhereActions } from "@molis-ai/molis-work-contracts/services/project-line";
import { ASSISTANT_SCHEDULED_KIND, assistantScheduledActions, type AssistantScheduledRunInput, type AssistantScheduledWork } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { actionErrorKind, canonicalJsonText, collectPagesSync, nextRecurrenceTimes } from "@molis-ai/molis-work-plugin-sdk";
import { PLATFORM_TEXT_OWNER, dateArg, listArg, say, t, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { checkedDraft, readBriefSources, withTurns, type BriefPorts } from "./briefs.js";
import { issueActions, issueTellAction, issueWakeAction, type IssueDraft, type IssueHandedIn, type IssueLine, type IssuesView, type RhythmView, type RunLine } from "./issue-actions.js";
import { BRIEF_KIND, PRIVATE_READS, WORK_BRIEF_PLUGIN_ID, emptyBriefBody, type BriefBody, type BriefRecord, type IssueFacts, type IssueGap, type IssueKind, type IssueProblem, type IssueRun, type PrivateRead, type Rhythm, type RhythmUndo, type RhythmWas } from "./model.js";
import { kindOf, timeBefore, timingProblem } from "./rhythm.js";
import { workBriefErrors, type BriefStore } from "./store.js";

/** The way of writing a report that comes with the system. Named every time: left to find it, a round opened it about every other time. */
const REPORT_SKILL = { source: { kind: "plugin", plugin_id: "d2e673f9-2677-4066-8adb-057019be3090" }, skill_id: "work-report" } as const;

/** One minute, so that what is waited for has been dealt with by the time it is looked at. */
const MARGIN_MS = 60_000;
const KNOWLEDGE_REF = new RegExp(KNOWLEDGE_REF_PATTERN, "u");
export const KIND_NAME = { daily: "work-brief.kind.daily", weekly: "work-brief.kind.weekly", monthly: "work-brief.kind.monthly", quarterly: "work-brief.kind.quarterly", yearly: "work-brief.kind.yearly" } as const satisfies Record<IssueKind, string>;
const LENGTH_ASKED = { three: "work-brief.request.three", page: "work-brief.request.page" } as const;

/** What a call or a wake lets Work Brief do: asked right before every write and every call out (C-09). */
export interface IssueAuthority { readonly signal: AbortSignal; beforeEffect(): Promise<void>; assertCurrent(): void }
export const authorityOf = (caller: Pick<ActionExecutionContext, "signal" | "execution_signal" | "beforeEffect" | "assert_authority_current">): IssueAuthority => ({
  signal: caller.execution_signal ?? caller.signal ?? new AbortController().signal, beforeEffect: () => caller.beforeEffect(), assertCurrent: () => caller.assert_authority_current?.() });

export interface IssuePorts extends BriefPorts {
  readonly due: NonNullable<PluginHostServices["due"]>;
  readonly notifications: Pick<NonNullable<PluginHostServices["notifications"]>, "send" | "settle">;
  invokeOwn<I, O>(action: ActionDefinition<I, O>, input: I, authority: IssueAuthority): Promise<O>;
  /** The personal space, where the projects the person joined to it are read of as well. */
  readonly personal: boolean;
  /** Whether Work Brief holds this kind of the person's content now. */
  holds(permission: PrivateRead): boolean;
  changed(topics: readonly ("self" | "home" | "overview" | "search")[], brief?: BriefRecord): void;
}

const rhythmKey = (id: string) => `rhythm:${id}`, endKey = (id: string) => `ended:${id}`;
const wasOf = (rhythm: Rhythm | null): RhythmWas | null => rhythm && { timing: rhythm.timing, length: rhythm.length, focus: rhythm.focus, enabled: rhythm.enabled };
const sameRhythm = (a: RhythmWas | null, b: RhythmWas | null) => canonicalJsonText(a) === canonicalJsonText(b);
const nameOf = (kind: IssueKind) => t.text(KIND_NAME[kind]);
const noModel = (error: unknown) => error instanceof ActionError && (error.code === "agent.model_not_configured" || error.code === "actions.model_required");

/** Why it could not begin, where that can be told: no model is chosen, or a reason the platform has words for. */
function problemOf(error: unknown): IssueProblem {
  if (noModel(error)) return { text: { owner: WORK_BRIEF_PLUGIN_ID, key: "work-brief.problem.no-model" }, model: true };
  return { text: error instanceof ActionError && error.text_key?.startsWith("common.") ? { owner: PLATFORM_TEXT_OWNER, key: error.text_key, ...(error.text_args ? { args: textArgs(error.text_args) } : {}) } : { owner: WORK_BRIEF_PLUGIN_ID, key: "work-brief.problem.not-begun" } };
}

/** Sources whose last read is older than this issue: what they held since is still to be told. */
function behindOf(last: ReturnType<BriefStore["lastIssue"]>): IssueFacts["behind"] {
  return last?.brief.issue!.gaps.flatMap(gap => "source" in gap ? [gap] : []) ?? [];
}

/**
 * Briefs written at the times the person set. Work Brief keeps the times, one brief for each (`scope` "issue") and what became of those that were not
 * written; the platform keeps the clock (`services.due`) and the Assistant writes, in a conversation of its own whose round only reads and hands
 * the issue in with one command (`assistant.scheduled.run`, S-task-grant-subjects). A time nobody was running for is missed, never made up: the
 * next issue tells of everything since the last one that was written.
 */
export class IssueWriter {
  /** Runs whose conversation is being opened in this process. */
  readonly #opening = new Set<string>();
  /** When the platform is to wake Work Brief should nothing else happen first; undefined until it was looked at. */
  #refreshAt: string | null | undefined;

  constructor(private readonly ports: IssuePorts, private readonly clock: () => number = Date.now) {}

  stamp(): string { return new Date(this.clock()).toISOString(); }

  // ---- Times -----------------------------------------------------------------------------------------------------------------

  next(rhythm: Rhythm): string | null { return rhythm.enabled ? nextRecurrenceTimes(rhythm.timing, this.clock())[0]?.at ?? null : null; }
  view(rhythm: Rhythm): RhythmView { return { ...rhythm, kind: kindOf(rhythm.timing), next_at: this.next(rhythm) }; }

  /** Puts the entries of the registry as the rhythms stand now. The same rule again changes nothing there. */
  #keepTimes(ids: readonly string[]): void {
    for (const id of ids) {
      const rhythm = this.ports.read(store => store.issues.rhythm(id));
      if (rhythm?.enabled) this.ports.due.repeat(rhythmKey(id), rhythm.timing); else this.ports.due.cancel(rhythmKey(id));
    }
    // The reserved refresh comes just after the first time nobody may have been running for, also after a long shutdown, to say what was missed.
    const comes = this.ports.read(store => store.issues.rhythms()).flatMap(rhythm => this.next(rhythm) ?? []).sort()[0];
    const at = comes ? new Date(Date.parse(comes) + RUN_MISSED_GRACE_MS + MARGIN_MS).toISOString() : null;
    if (at === this.#refreshAt) return;
    if (at === null) this.ports.due.cancel(OVERVIEW_REFRESH_ENTRY_KEY); else this.ports.due.register({ entry_key: OVERVIEW_REFRESH_ENTRY_KEY, due_at: at });
    this.#refreshAt = at;
  }
  missed(rhythm: Pick<Rhythm, "rhythm_id">, after = ""): string[] {
    return collectPagesSync(cursor => this.ports.due.missed({ cursor, entry_key: rhythmKey(rhythm.rhythm_id) })).map(entry => entry.due_at).filter(at => at > after);
  }

  /** The platform woke Work Brief: a time came, a conversation ended, or it is to see what was missed. Everything is read again as it is now. */
  async wake({ entry_key, due_at }: Pick<PluginDueDelivery, "entry_key" | "due_at">, authority: IssueAuthority): Promise<void> {
    if (entry_key === OVERVIEW_REFRESH_ENTRY_KEY) { this.#refreshAt = undefined; await this.reconcile(authority); return; }
    const at = entry_key.indexOf(":"), id = entry_key.slice(at + 1);
    if (entry_key.startsWith("ended:")) { const run = this.ports.read(store => store.issues.run(id)); if (run) await this.settle(run, authority); else this.ports.due.cancel(entry_key); return; }
    const rhythm = this.ports.read(store => store.issues.rhythm(id));
    const run = rhythm?.enabled ? await this.begin(rhythm, due_at, "due", authority) : null;
    this.#keepTimes([id]);
    if (run) await this.#lookOnce(run, authority);
  }

  // ---- Rhythms ---------------------------------------------------------------------------------------------------------------

  async save(input: Partial<Pick<Rhythm, "rhythm_id" | "length" | "focus" | "enabled">> & { repeat?: Rhythm["timing"] }, authority: IssueAuthority): Promise<{ rhythm: RhythmView; undo?: RhythmUndo }> {
    if (input.repeat) {
      const problem = timingProblem(input.repeat, this.clock());
      if (problem) throw workBriefErrors.invalid("Rhythm timing cannot be used", { key: problem === "over" ? "work-brief.error.rhythm-over" : "work-brief.error.rhythm-invalid" });
    }
    const { rhythm, dropped, before } = await this.ports.write(store => {
      const at = this.stamp(), before = input.rhythm_id ? store.issues.rhythm(input.rhythm_id) : null;
      if (!before && !(input.repeat && input.length)) throw input.rhythm_id ? workBriefErrors.not_found("Rhythm not found", { key: "work-brief.error.rhythm-missing" }) : workBriefErrors.invalid("A new rhythm needs repeat and length", { key: "work-brief.error.rhythm-incomplete" });
      const next: Rhythm = { rhythm_id: before?.rhythm_id ?? input.rhythm_id ?? this.ports.newId("rhythm"), timing: input.repeat ?? before!.timing, length: input.length ?? before!.length,
        focus: (input.focus ?? before?.focus ?? "").trim(), enabled: input.enabled ?? before?.enabled ?? true, created_at: before?.created_at ?? at, updated_at: at };
      store.issues.keepRhythm(next);
      // Turned off, not one that is off already: writing one now leaves its rhythm as it is.
      return { rhythm: next, before: wasOf(before), dropped: before?.enabled && !next.enabled ? store.issues.dropWriting(next.rhythm_id) : [] };
    }, { before: () => authority.beforeEffect() });
    this.#keepTimes([rhythm.rhythm_id]);
    await this.#ended(dropped, authority);
    const after = wasOf(rhythm);
    return { rhythm: this.view(rhythm), ...(sameRhythm(before, after) ? {} : { undo: { rhythm_id: rhythm.rhythm_id, before, after } }) };
  }
  async remove(id: string, authority: IssueAuthority): Promise<RhythmUndo> {
    const { before, dropped } = await this.ports.write(store => {
      const before = wasOf(store.issues.rhythm(id));
      if (!before) throw workBriefErrors.not_found("Rhythm not found", { key: "work-brief.error.rhythm-missing" });
      store.issues.dropRhythm(id);
      return { before, dropped: store.issues.dropWriting(id) };
    }, { before: () => authority.beforeEffect() });
    this.#keepTimes([id]);
    await this.#ended(dropped, authority);
    return { rhythm_id: id, before, after: null };
  }
  /** One change taken back, while the rhythm is as it left it. */
  async restore({ rhythm_id, before, after }: RhythmUndo, authority: IssueAuthority): Promise<void> {
    if (before && timingProblem(before.timing, this.clock()) === "invalid") throw workBriefErrors.invalid("Rhythm timing cannot be used", { key: "work-brief.error.rhythm-invalid" });
    const dropped = await this.ports.write(store => {
      const now = store.issues.rhythm(rhythm_id), at = this.stamp();
      if (!sameRhythm(wasOf(now), after)) throw workBriefErrors.conflict("Rhythm changed since", { key: "work-brief.error.changed-since" });
      if (before) store.issues.keepRhythm({ ...before, rhythm_id, created_at: now?.created_at ?? at, updated_at: at }); else store.issues.dropRhythm(rhythm_id);
      return now?.enabled && !before?.enabled ? store.issues.dropWriting(rhythm_id) : [];
    }, { before: () => authority.beforeEffect() });
    this.#keepTimes([rhythm_id]);
    await this.#ended(dropped, authority);
  }

  // ---- Writing one -----------------------------------------------------------------------------------------------------------

  /** Frozen as it begins: what the issue tells of, from the end of the last one that was written. */
  #facts(rhythm: Rhythm, last: ReturnType<BriefStore["lastIssue"]>, now: number): IssueFacts {
    const from = last ? last.brief.issue!.to : timeBefore(rhythm.timing, now), missed = last ? this.missed(rhythm, from).length : 0;
    return { rhythm_id: rhythm.rhythm_id, kind: kindOf(rhythm.timing), length: rhythm.length, from, to: new Date(now).toISOString(), ...(last ? {} : { first: true as const }), ...(missed ? { missed } : {}), gaps: [], behind: behindOf(last) };
  }

  /** What the Assistant is asked, as the person would put it: they read it in the conversation. Their own words go in as they are. */
  #request(rhythm: Rhythm, facts: IssueFacts, joined: readonly { title: string }[]): string {
    const at = (iso: string) => dateArg(iso, "datetime");
    return [t.text("work-brief.request.period", { name: nameOf(facts.kind), from: at(facts.from), to: at(facts.to) }), t.text(LENGTH_ASKED[facts.length]), t.text(facts.first ? "work-brief.request.first" : "work-brief.request.later"),
      ...(joined.length ? [t.text("work-brief.request.joined", { names: listArg(joined.map(({ title }) => title)) })] : []),
      ...facts.behind.map(gap => t.text("work-brief.request.behind", { source: say.text(gap.name), since: at(gap.since) })),
      ...(rhythm.focus ? [t.text("work-brief.request.focus", { focus: rhythm.focus })] : [])].join("\n");
  }

  /**
   * Has one issue written. One at a time for a rhythm: a time that comes while one is being written is told of by that one. A time cut off part way
   * (the Host stopped, the plugin started again) is asked for again under the same request, which answers the conversation already opened.
   */
  async begin(rhythm: Rhythm, dueAt: string, asked: IssueRun["asked"], authority: IssueAuthority): Promise<IssueRun | null> {
    const run = await this.ports.write(store => {
      // As it is now: it may have been turned off or deleted since its time came.
      const now = store.issues.rhythm(rhythm.rhythm_id);
      if (!now) { if (asked === "now") throw workBriefErrors.not_found("Rhythm not found", { key: "work-brief.error.rhythm-missing" }); return null; }
      if (asked === "due" && !now.enabled) return null;
      rhythm = now;
      const kept = store.issues.runAt(rhythm.rhythm_id, dueAt);
      if (kept) return kept.state === "writing" && !kept.work_id ? kept : null;
      if (store.issues.writing(rhythm.rhythm_id).length) { if (asked === "now") throw workBriefErrors.conflict("An issue of this rhythm is being written", { key: "work-brief.error.already-writing" }); return null; }
      const at = this.clock(), started_at = new Date(at).toISOString(), facts = this.#facts(rhythm, store.lastIssue(rhythm.rhythm_id), at);
      const title = t.text("work-brief.issue.title", { name: nameOf(facts.kind), date: dateArg(facts.to, "date") });
      store.issues.begin({ run_id: this.ports.newId("issue"), rhythm_id: rhythm.rhythm_id, due_at: dueAt, asked, title, facts, started_at });
      return store.issues.runAt(rhythm.rhythm_id, dueAt)!;
    }, { before: () => authority.beforeEffect() });
    if (!run || this.#opening.has(run.run_id)) return null;
    this.#opening.add(run.run_id);
    this.ports.changed(["self", "overview"]);
    try {
      const last = this.ports.read(store => store.lastIssue(rhythm.rhythm_id));
      const input: AssistantScheduledRunInput = { request_id: run.run_id, title: run.title, text: this.#request(rhythm, run.facts, this.ports.personal ? await this.joined(authority) ?? [] : []), skills: [REPORT_SKILL], report: { action: issueActions.take.capability_id, input: { run_id: run.run_id } },
        tell: { done: "ready", failed: "failed", open: { id: run.run_id, title: run.title } },
        ...(last ? { about: { kind: BRIEF_KIND, id: last.brief.brief_id, title: t.text("work-brief.request.last", { title: last.brief.title }) } } : {}) };
      try {
        const { work_id } = await this.ports.invokeOwn(assistantScheduledActions.run, input, authority);
        // Watched before it is written down, so that an end that comes meanwhile is heard of too.
        this.ports.due.watch(endKey(run.run_id), { subject: { plugin_uuid: WORK_BRIEF_PLUGIN_ID, kind: ASSISTANT_SCHEDULED_KIND, id: work_id }, quiet_ms: 500 });
        if (!await this.ports.write(store => store.issues.opened(run.run_id, work_id), { before: () => authority.beforeEffect() })) {
          this.ports.due.cancel(endKey(run.run_id));
          await this.#letGo(work_id, authority);
          return run;
        }
      } catch (error) {
        authority.signal.throwIfAborted();
        authority.assertCurrent();
        await this.#fail(run, problemOf(error), authority);
        if (asked === "now") throw error;
      }
      return this.ports.read(store => store.issues.run(run.run_id)) ?? run;
    } finally { this.#opening.delete(run.run_id); }
  }

  /** One whose conversation was over before that was waited for will not say so again. Where it cannot be told now, its end is still waited for. */
  async #lookOnce(run: IssueRun, authority: IssueAuthority): Promise<IssueRun> {
    if (run.work_id) await this.settle(run, authority).catch(() => undefined);
    return this.ports.read(store => store.issues.run(run.run_id)) ?? run;
  }

  /** Writes one for whoever presses now. Its moment is its own, also right after one that ended at the same instant. */
  async writeNow(rhythm: Rhythm, authority: IssueAuthority): Promise<IssueRun> {
    let at = this.clock();
    while (this.ports.read(store => store.issues.runAt(rhythm.rhythm_id, new Date(at).toISOString()))) at++;
    const run = await this.begin(rhythm, new Date(at).toISOString(), "now", authority);
    if (!run) throw workBriefErrors.conflict("An issue of this rhythm is being written", { key: "work-brief.error.already-writing" });
    return this.#lookOnce(run, authority);
  }

  /** Not written, and why. The Assistant tells how a conversation ended; one that never opened is for Work Brief to tell, except to who pressed for it. */
  async #fail(run: IssueRun, problem: IssueProblem, authority: IssueAuthority): Promise<void> {
    const ended = await this.ports.write(store => store.issues.end(run.run_id, "failed", this.stamp(), problem), { before: () => authority.beforeEffect() });
    this.ports.due.cancel(endKey(run.run_id));
    if (!ended) return;
    this.ports.changed(["self", "overview"]);
    if (!run.work_id && run.asked === "due") await this.#tell({ run_id: run.run_id }, authority);
  }
  /** Told or not, the rest goes on. */
  #tell(of: { run_id?: string; rhythm_id?: string }, authority: IssueAuthority): Promise<unknown> { return this.ports.invokeOwn(issueTellAction, of, authority).catch(() => undefined); }
  /** What the person is told: why one could not begin, or which times were missed since the last that was dealt with. */
  async tell({ run_id, rhythm_id }: { run_id?: string; rhythm_id?: string }): Promise<boolean> {
    const run = run_id && this.ports.read(store => store.issues.run(run_id)), rhythm = rhythm_id && this.ports.read(store => store.issues.rhythm(rhythm_id));
    if (run && run.problem) await this.ports.notifications.send({ channel_id: "failed", key: `not-begun:${run.run_id}`, title: { key: "work-brief.notification.not-written", args: textArgs({ title: run.title }) }, body: say.text(run.problem.text), open: { surface: WORK_BRIEF_PLUGIN_ID, id: run.run_id, title: run.title } });
    const since = rhythm ? this.#untold(rhythm) : [];
    if (rhythm && since.length) await this.ports.notifications.send({ channel_id: "failed", key: `missed:${rhythm.rhythm_id}:${since[0]}`, title: { key: "work-brief.notification.missed", args: textArgs({ name: nameOf(kindOf(rhythm.timing)) }) },
      body: { key: "work-brief.notification.missed-body", args: textArgs({ count: since.length, at: dateArg(since.at(-1)!, "month-day-time") }) }, open: { surface: WORK_BRIEF_PLUGIN_ID, id: rhythm.rhythm_id, title: nameOf(kindOf(rhythm.timing)) } });
    return Boolean(run) || since.length > 0;
  }
  #untold(rhythm: Rhythm): string[] { return this.missed(rhythm, this.ports.read(store => store.issues.lastDue(rhythm.rhythm_id)) ?? rhythm.updated_at); }

  /**
   * The round hands its issue in. It is taken once, only for a run that is still being written, and only from the round itself: one the person
   * stopped, whose rhythm they turned off, or that ended before is not kept (C-09). The round may write Work Brief's own library and nothing else,
   * so what the issue stands on is looked up once it is over (`settle`), as Work Brief.
   */
  async take({ run_id, ...draft }: IssueDraft, caller: ActionExecutionContext): Promise<{ kept: true }> {
    // Knowledge has a short name of its own for a piece, which nothing outside it can open: said to the round while it can still give the piece's.
    const short = [...draft.claims.flatMap(claim => claim.cites ?? []), ...(draft.next ?? []).flatMap(option => option.subject ?? [])].find(subject => KNOWLEDGE_REF.test(subject.id));
    if (short) throw workBriefErrors.give_the_subject_not_its_knowledge_ref(`${short.id} is a knowledge ref; give the kind and id of its subject, as knowledge.read has them`, { key: "work-brief.error.issue-source" });
    await this.ports.write(store => { if (!store.issues.handIn(run_id, draft)) throw workBriefErrors.conflict("The issue is not being written any more", { key: "work-brief.error.issue-over" }); }, { before: () => caller.beforeEffect() });
    return { kept: true };
  }

  /** The issue as it was handed in, with what each sentence stands on and which sources read, looked up here and never taken from its word. */
  async #checked(run: IssueRun, handed: IssueHandedIn, work: AssistantScheduledWork, signal: AbortSignal): Promise<{ facts: IssueFacts; body: BriefBody }> {
    // That nothing changed is one line of the page's own, whatever was written out besides.
    const { claims, next = [] } = handed.changed ? handed : { claims: [] };
    const directory = this.ports.directory(), views = await directory.discover(undefined, { provider_titles: "all-locales" }), last = this.ports.read(store => store.lastIssue(run.rhythm_id))?.version.sources ?? [];
    const draft = { claims: claims.map(({ text, cites }) => ({ text, ...(cites ? { cites } : {}) })), next: next.map(option => ({ ...option, act: { kind: "assistant" as const } })) };
    const checked = await checkedDraft(draft, null, views, this.ports, this.stamp()), sources = await readBriefSources(directory, views, last, run.facts.to, signal), behind = new Set(run.facts.behind.map(gap => gap.source));
    // Not read is what its owner refuses now, and what every look-up of the round itself failed at, whatever the owner answers a moment later.
    // One that offers Work Brief nothing to read is none of its sources, however the round came to try it.
    const offered = new Set(views.filter(view => view.operation === "query" && view.availability.available).map(view => view.provider.provider_id));
    const unread = sources.filter(row => row.read !== "ok" && row.read !== "none").map(row => ({ source: row.plugin_id, name: row.name, since: row.read_at ?? run.facts.from }));
    const failed = (work.reads ?? []).filter(read => read.state === "failed" && offered.has(read.provider_id) && !unread.some(gap => gap.source === read.plugin_id)).map(read => ({ source: read.plugin_id ?? read.provider_id, name: read.name, since: run.facts.from }));
    return { facts: { ...run.facts, gaps: [...unread, ...failed, ...this.#withheld(run)], ...(claims.length ? {} : { quiet: true as const }) },
      body: { sources: withTurns(sources, checked.attention, last), attention: checked.attention, next: checked.next, claims: checked.claims.map((claim, index) => ({ ...claim, ...(claims[index]!.section && run.facts.length === "page" ? { section: claims[index]!.section } : {}),
        // Only what stands on a source that was behind makes up for one.
        ...(claims[index]!.catch_up && claim.cites.some(cite => behind.has(cite.owner_plugin_id)) ? { catch_up: true as const } : {}) })) } };
  }
  /** The kinds of the person's content Work Brief may not read now. */
  #withheld(run: IssueRun): IssueGap[] { return PRIVATE_READS.filter(permission => !this.ports.holds(permission)).map(permission => ({ permission, since: run.facts.from })); }

  async #publish(run: IssueRun, facts: IssueFacts, body: BriefBody, authority: IssueAuthority): Promise<void> {
    const brief = await this.ports.write(store => {
      const at = this.stamp();
      // Stopped, or its rhythm turned off, while that was looked up.
      if (!store.issues.end(run.run_id, "written", at)) return null;
      const made = store.create({ brief_id: run.run_id, scope: "issue", title: run.title, issue: facts }, at);
      return store.append(made, made.revision, body, { kind: "assistant" }, at);
    }, { before: () => authority.beforeEffect() });
    if (brief) this.ports.changed(["self", "home", "overview", "search"], brief);
  }

  /** A conversation stands otherwise than before. Once it is over its issue is written down, or its whole answer where it handed nothing in, or why there is nothing. */
  async settle(run: IssueRun, authority: IssueAuthority): Promise<void> {
    if (run.state === "writing" && run.work_id) {
      let work: AssistantScheduledWork | undefined;
      try { [work] = await this.works([run.work_id], authority, true); }
      catch (error) {
        authority.signal.throwIfAborted();
        // It may not run Agents, or ask of them, any more: nothing will come of this one, and the next is not to wait for it.
        if (!(error instanceof ActionError) || actionErrorKind(error) !== "forbidden") throw error;
        await this.#fail(run, problemOf(error), authority);
        return;
      }
      if (!work || work.state === "running" || work.state === "waiting") return;
      const now = this.ports.read(store => ({ run: store.issues.run(run.run_id), handed: store.issues.handedIn(run.run_id) }));
      if (now.run?.state === "writing") {
        // Something it read by was taken back: what it handed in before that is not kept either (C-09).
        if (work.taken_back) await this.#fail(now.run, { text: work.problem! }, authority);
        else if (now.handed) { const { facts, body } = await this.#checked(now.run, now.handed, work, authority.signal); await this.#publish(now.run, facts, body, authority); }
        else if (work.state === "succeeded" && work.reply?.trim()) await this.#publish(now.run, { ...now.run.facts, raw: true, gaps: this.#withheld(now.run) }, { ...emptyBriefBody(), claims: [{ claim_id: this.ports.newId("c"), text: work.reply.trim(), cites: [], no_basis: true }] }, authority);
        else await this.#fail(now.run, { text: work.problem ?? { owner: WORK_BRIEF_PLUGIN_ID, key: work.state === "gone" ? "work-brief.problem.gone" : "work-brief.problem.unfinished" } }, authority);
      }
    }
    this.ports.due.cancel(endKey(run.run_id));
  }
  works(ids: readonly string[], authority: IssueAuthority, withReply = false): Promise<readonly AssistantScheduledWork[]> {
    return this.ports.invokeOwn(assistantScheduledActions.read, { work_ids: [...ids], with_reads: true, ...(withReply ? { with_reply: true } : {}) }, authority).then(read => read.works);
  }

  /** Stopped: nothing of it is kept, and what comes in later is refused. Its conversation stops as well, where it is still at it. */
  async stop(id: string, authority: IssueAuthority): Promise<boolean> {
    const run = await this.ports.write(store => { const now = store.issues.run(id); return now && store.issues.drop(id) ? now : null; }, { before: () => authority.beforeEffect() });
    if (!run) return false;
    await this.#ended([run], authority);
    return true;
  }
  /** Runs that were let go here: nothing waits for them, and a conversation that cannot be stopped now hands nothing in. */
  async #ended(runs: readonly IssueRun[], authority: IssueAuthority): Promise<void> {
    if (!runs.length) return;
    for (const run of runs) this.ports.due.cancel(endKey(run.run_id));
    this.ports.changed(["self", "overview"]);
    for (const run of runs) if (run.work_id) await this.#letGo(run.work_id, authority);
  }
  #letGo(work_id: string, authority: IssueAuthority): Promise<unknown> { return this.ports.invokeOwn(assistantScheduledActions.stop, { work_id }, authority).catch(() => undefined); }

  /** The projects the person joined to the personal space; null when that could not be told. */
  joined(authority: IssueAuthority): Promise<{ project_id: string; title: string }[] | null> { return this.ports.invokeOwn(elsewhereActions.joined, {}, authority).then(({ projects }) => projects, () => null); }

  // ---- Starting again --------------------------------------------------------------------------------------------------------

  /** What a stop left behind, or nobody was there for: issues cut off, conversations that ended meanwhile, and times that were missed. */
  async reconcile(authority: IssueAuthority): Promise<void> {
    const { writing, rhythms, failed } = this.ports.read(store => ({ writing: store.issues.writing(), rhythms: store.issues.rhythms(), failed: store.issues.failed(20) }));
    for (const run of writing) {
      if (this.#opening.has(run.run_id)) continue;
      try { await this.#putRight(run, rhythms.find(one => one.rhythm_id === run.rhythm_id), authority); }
      catch {
        authority.signal.throwIfAborted();
        authority.assertCurrent();
        // One that cannot be dealt with now holds up none of the others; it is looked at again by itself.
        this.ports.due.register({ entry_key: endKey(run.run_id), due_at: new Date(this.clock() + MARGIN_MS).toISOString() });
      }
    }
    // The same key again says nothing twice, so a stop right after one failed costs nothing.
    for (const run of failed) if (!run.work_id && run.asked === "due" && run.problem) await this.#tell({ run_id: run.run_id }, authority);
    for (const rhythm of rhythms) if (rhythm.enabled && this.#untold(rhythm).length) await this.#tell({ rhythm_id: rhythm.rhythm_id }, authority);
    this.#keepTimes(rhythms.map(one => one.rhythm_id));
  }
  async #putRight(run: IssueRun, rhythm: Rhythm | undefined, authority: IssueAuthority): Promise<void> {
    if (run.work_id) { await this.settle(run, authority); return; }
    // Cut off before its conversation was known: asked for again within the grace; the person who pressed is no longer there to be answered.
    if (!rhythm || this.clock() - Date.parse(run.started_at) > RUN_MISSED_GRACE_MS) { await this.#fail(run, { text: { owner: WORK_BRIEF_PLUGIN_ID, key: "work-brief.problem.interrupted" } }, authority); return; }
    const begun = await this.begin(rhythm, run.due_at, run.asked, authority).catch(() => null);
    // That answers the conversation already opened, which may have ended meanwhile and will not say so again.
    if (begun?.work_id) await this.settle(begun, authority);
  }
}

const openingOf = (store: BriefStore, brief: BriefRecord) => store.version(brief)?.claims[0]?.text ?? null;
export const issueLine = (store: BriefStore, brief: BriefRecord): IssueLine => ({ brief_id: brief.brief_id, revision: brief.revision, title: brief.title, written_at: brief.created_at, issue: brief.issue!, opening: openingOf(store, brief) });

export function createIssueHandlers(writer: IssueWriter, ports: IssuePorts): ActionHandlerBinding[] {
  const mustRhythm = (id: string) => { const found = ports.read(store => store.issues.rhythm(id)); if (!found) throw workBriefErrors.not_found("Rhythm not found", { key: "work-brief.error.rhythm-missing" }); return found; };
  const lineOf = ({ run_id, rhythm_id, facts, title, due_at, asked, state, work_id, problem }: IssueRun, work?: AssistantScheduledWork): RunLine => ({ run_id, rhythm_id, kind: facts.kind, title, due_at, asked, state: state === "failed" ? "failed" : "writing", work_id, problem,
    ...(work?.reads ? { looked: work.reads.map(({ name, state: how }) => ({ name, state: how })) } : {}) });
  /** Work Brief itself, as the platform calls it for a round or a time of its own, and nobody else. */
  const itself = (caller: Pick<ActionExecutionContext, "principal">) => caller.principal?.kind === "plugin" && caller.principal.plugin_uuid === WORK_BRIEF_PLUGIN_ID;
  const notItself = { code: "actions.forbidden", reason: "Only the round that writes an issue hands it in", text_key: "common.error.forbidden" } as const;
  return [
    bindActionHandler(issueActions.read, async (input, caller): Promise<IssuesView> => {
      const stored = ports.read(store => ({ rhythms: store.issues.rhythms(), writing: store.issues.writing(), failed: store.issues.failed(), latest: store.latestIssues().map(brief => issueLine(store, brief)),
        issues: (page => ({ ...page, items: page.items.map(brief => issueLine(store, brief)) }))(store.issueList(input)) }));
      const ids = stored.writing.flatMap(run => run.work_id ?? []), works = ids.length ? await writer.works(ids, authorityOf(caller)).catch(() => []) : [];
      const mine = <T extends { rhythm_id: string }>(rows: readonly T[]) => input.rhythm_id ? rows.filter(row => row.rhythm_id === input.rhythm_id) : [...rows];
      return { rhythms: stored.rhythms.map(rhythm => writer.view(rhythm)), reads: PRIVATE_READS.map(permission => ({ permission, held: ports.holds(permission) })),
        runs: mine([...stored.writing.map(run => lineOf(run, works.find(work => work.work_id === run.work_id))), ...stored.failed.map(run => lineOf(run))]),
        missed: mine(stored.rhythms.flatMap(rhythm => writer.missed(rhythm).map(due_at => ({ rhythm_id: rhythm.rhythm_id, kind: kindOf(rhythm.timing), due_at })))), latest: stored.latest, issues: stored.issues,
        // Only their own page names the other projects.
        ...(ports.personal && caller.audience === "user" ? { joined: await writer.joined(authorityOf(caller)) } : {}) };
    }),
    bindActionHandler(issueActions.save, (input, caller) => writer.save(input, authorityOf(caller))),
    bindActionHandler(issueActions.setEnabled, async ({ rhythm_id, enabled }, caller) => { mustRhythm(rhythm_id); return writer.save({ rhythm_id, enabled }, authorityOf(caller)); }),
    bindActionHandler(issueActions.remove, async ({ rhythm_id }, caller) => ({ deleted: true as const, undo: await writer.remove(rhythm_id, authorityOf(caller)) })),
    bindActionHandler(issueActions.restore, async ({ undo }, caller) => { await writer.restore(undo, authorityOf(caller)); return { restored: true as const }; }),
    bindActionHandler(issueActions.running, () => ports.read(store => ({ items: store.issues.rhythms().filter(rhythm => rhythm.enabled).map((rhythm): SelfRunning => {
      const kind = kindOf(rhythm.timing), title = t.text("work-brief.rhythm.running", { name: nameOf(kind) }), last = store.lastIssue(rhythm.rhythm_id)?.brief.created_at, failed = store.issues.failed().find(run => run.rhythm_id === rhythm.rhythm_id), [now] = store.issues.writing(rhythm.rhythm_id);
      return { id: rhythm.rhythm_id, title, when: { rule: rhythm.timing }, next_at: writer.next(rhythm), state: "on",
        ...(now ? { last: { at: now.started_at, state: "running" as const } } : failed && failed.started_at > (last ?? "") ? { last: { at: failed.started_at, state: "failed" as const } } : last ? { last: { at: last, state: "done" as const } } : {}),
        open: { kind: "item", surface: WORK_BRIEF_PLUGIN_ID, id: rhythm.rhythm_id, title, label: t.text("work-brief.directory.name") }, stop: { action: { capability_id: issueActions.setEnabled.capability_id }, input: { rhythm_id: rhythm.rhythm_id, enabled: false } } };
    }) }))),
    bindActionHandler(issueActions.write, async ({ rhythm_id }, caller) => ({ run: lineOf(await writer.writeNow(mustRhythm(rhythm_id), authorityOf(caller))) })),
    bindActionHandler(issueActions.stop, async ({ run_id }, caller) => ({ stopped: await writer.stop(run_id, authorityOf(caller)) })),
    bindActionHandler(issueActions.take, (input, caller) => {
      if (!itself(caller)) throw new ActionError(notItself.code, notItself.reason, { text_key: notItself.text_key });
      return writer.take(input, caller);
    }, { availability: caller => itself(caller) ? { available: true } : { available: false, ...notItself } }),
    bindActionHandler(issueTellAction, async (input, caller) => {
      if (caller.audience !== "plugin" || !itself(caller)) throw new ActionError("actions.forbidden", "Only Work Brief tells of its own times", { text_key: "common.error.forbidden" });
      await caller.beforeEffect();
      return { told: await writer.tell(input) };
    }),
    bindActionHandler(issueWakeAction, async (input, caller) => {
      if (caller.audience !== "plugin" || !itself(caller)) throw new ActionError("actions.forbidden", "Only Work Brief takes its own times", { text_key: "common.error.forbidden" });
      await writer.wake(input, authorityOf(caller));
      return { taken: true as const };
    }),
  ];
}
