import type { RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { afterPress, createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { mountRecurrenceEditor, type RecurrenceDraft } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import { localDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { IssuesView, RhythmView, RunLine } from "../issue-actions.js";
import { BRIEF_KIND, WORK_BRIEF_PLUGIN_ID, type PrivateRead, type RhythmUndo } from "../model.js";
import type { BriefView } from "../store.js";
import type { BriefPage } from "./brief.js";
import { PATTERNS, entriesOf, issuesState, newestOf, readName, renderIssues, type Entry, type IssuesState, type RhythmDraft } from "./issues-view.js";

const uiText = globalThis.t;
/** While one is being written the page looks again this often, to say what it reads. Nothing else is asked for by the clock. */
const LOOK_MS = 2500;

const firstDraft = (): RhythmDraft => ({ repeat: { rule: PATTERNS[0]!, start: localDate(new Date()), time: "08:30", time_zone: null }, length: "three", focus: "" });
/** What a second one most likely is: the first name that is not taken yet. */
function nextDraft(rhythms: readonly RhythmView[]): RhythmDraft {
  const taken = new Set(rhythms.map(one => one.kind)), start = localDate(new Date());
  return taken.has("daily") && !taken.has("weekly") ? { repeat: { rule: PATTERNS[2]!, start, time: "17:00", time_zone: null }, length: "page", focus: "" }
    : taken.has("daily") && !taken.has("monthly") ? { repeat: { rule: PATTERNS[4]!, start, time: "09:00", time_zone: null }, length: "page", focus: "" } : firstDraft();
}

/** The scheduled issues in the brief page: the newest one is the page, its rhythm stands above it and the earlier ones below. */
export interface IssuesPart {
  readonly state: IssuesState;
  render(loading: string): string;
  /** Reads what is kept; `show` turns to one of them. False when that one is not there. */
  load(options?: { signal?: AbortSignal; show?: string }): Promise<boolean>;
  /** The page was drawn: what lives in it by itself is put in its place. */
  drawn(): void;
  act(action: string, value: string): Promise<void>;
  /** A sentence is under the person's hands: nothing is drawn over it until they are done. */
  editing(): boolean;
}

export function issuesPart(page: BriefPage, openMain: () => Promise<unknown>): IssuesPart {
  const { host, scope, body } = page, state = issuesState();
  /** What was pressed gets its click before the controls are held still. */
  const settled = afterPress(target => body.contains(target), scope.signal), still = () => page.render();
  /** Those that were not written, as of the last look. */
  let told: ReadonlySet<string> | undefined;
  /** What else came while one still waits to be looked at. */
  const later: string[] = [];
  /** A switch that was pressed and is not kept yet, over whatever is read meanwhile. */
  let pressedView: ((view: IssuesView) => IssuesView) | undefined;
  let reads = 0, timer: ReturnType<typeof setTimeout> | undefined, known: string | null | undefined, pressed: string | null = null, claim: { was: string } | null = null;
  let editor: { id: string; box: HTMLElement; life: AbortController; value: RecurrenceDraft } | null = null;
  const entries = () => state.view ? entriesOf(state.view, state.more, state.cursor) : [];
  const toast = (message: string, undo?: () => Promise<unknown>) => host.showToast(message, { tone: "success", ...(undo ? { undo: () => page.run(async () => { await undo(); await load(); }) } : {}) });
  const focus = (key: string) => body.querySelector<HTMLElement>(`[data-wb-focus="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  const held = () => document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement : null;
  /** Where the person has gone since they pressed or changed something: a control that is held still meanwhile loses them. */
  let went: HTMLElement | null = null;
  scope.listen(body, "focusin", event => { went = event.target as HTMLElement; });
  /**
   * Once an answer came: to where the press leads (`key`), unless the person has gone on to something else since; then back to that, should it have
   * lost them. `from`: where they were as they pressed. While they are outside this page nothing is taken from there.
   */
  const lead = (key: string | undefined, from: HTMLElement | null) => {
    const at = held();
    if (at && at !== from || !document.hasFocus()) return;
    // Not into a sentence: that one is open to be changed as long as it is held, and nothing is drawn over it.
    if (!at && went && went !== from && went.isConnected && !went.matches("[data-wi-claim]")) went.focus({ preventScroll: true });
    else if (key) focus(key);
  };
  /** Something is being typed: neither the focus nor the page moves away under it. */
  const typing = () => held()?.matches("textarea,[contenteditable],input:not([type=checkbox])") === true;
  /** Changes are taken back as they were made, whoever they were made for, and not where something else came after. */
  const takeBack = (undo: RhythmUndo | undefined) => undo && (() => page.call("work-brief.rhythms.restore", { undo }));
  const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  /** The issue that was turned to comes up line by line, and the reader begins at its top. */
  const arrive = () => {
    if (document.hasFocus()) focus("heading");
    body.scrollTo?.({ top: 0, behavior: calm() ? "auto" : "smooth" });
    if (!calm()) [...body.querySelectorAll<HTMLElement>(".wi-issue > *")].forEach((line, index) => line.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 380, delay: index * 45, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" }));
  };

  /** Says that one came. An issue takes the place of an earlier one; one that was not written keeps its own. */
  function offer(id: string, all: readonly Entry[]): void {
    const issue = (one: string) => all.find(entry => entry.id === one)?.is === "issue";
    if (!state.ready || issue(id) && issue(state.ready)) state.ready = id;
    else if (id !== state.ready && !later.includes(id)) later.push(id);
  }
  /** Those that need not be looked at any more; the next one that waits says so instead. */
  function passed(over: (id: string) => boolean): void {
    const left = [...state.ready ? [state.ready] : [], ...later].filter(id => !over(id));
    state.ready = left.shift() ?? null; later.splice(0, later.length, ...left);
  }

  async function load({ signal = scope.signal, show }: { signal?: AbortSignal; show?: string } = {}): Promise<boolean> {
    const turn = ++reads, current = () => turn === reads && !signal.aborted && !scope.signal.aborted;
    clearTimeout(timer);
    try {
      const view = await page.call<IssuesView>("work-brief.issues.list", {});
      if (!current()) return false;
      Object.assign(state, { view: pressedView?.(view) ?? view, error: null });
      if (!state.more.length) state.cursor = view.issues.next_cursor;
      if (!view.rhythms.length && !state.draft) state.draft = firstDraft();
      const rhythm = view.rhythms.some(one => one.rhythm_id === show);
      if (rhythm) state.fold = show!;
      // One the person turned to, from a link.
      let opened = rhythm ? undefined : show, brief: BriefView | null = null, gone = false;
      const wanted = opened ?? state.shown;
      if (wanted && !entries().some(one => one.id === wanted)) {
        // An older one: it is read by itself.
        brief = await page.call<BriefView>("work-brief.briefs.get", { brief_id: wanted }).catch(error => { if (isAbort(error)) throw error; return null; });
        if (!current()) return false;
        const facts = brief?.brief?.issue;
        if (brief?.brief && facts) state.more = [...state.more, { brief_id: brief.brief.brief_id, revision: brief.brief.revision, title: brief.brief.title, written_at: brief.brief.created_at, issue: facts, opening: brief.version?.claims[0]?.text ?? null }];
        else { gone = opened !== undefined; if (gone) opened = undefined; else state.shown = null; brief = null; }
      }
      const all = entries(), newest = newestOf(all)?.id ?? null, came = known !== undefined && newest !== known && newest !== null, busy = typing();
      // One the person pressed for is turned to as it comes. One that came by itself, or while they type, waits: also one that was not written says so there.
      const turns = came && !opened && (known === null || !busy && (!!state.asked || pressed === newest)), shown = opened ?? (turns ? null : came ? state.shown ?? known ?? null : state.shown);
      const front = all.find(one => one.id !== null && one.id === shown) ?? newestOf(all), held = brief ?? state.brief;
      // Of two that were written at once, one can come to nothing behind the other. All there are count, not only those as far back as the page goes.
      const lost = view.runs.flatMap(run => run.state === "failed" ? [run.run_id] : []);
      if (came && !turns && newest !== opened) offer(newest, all);
      if (told) for (const id of lost) if (!told.has(id) && id !== newest && id !== opened && all.some(one => one.id === id)) offer(id, all);
      told = new Set(lost);
      // What one that was not written was to tell is told by the next of its rhythm. It is found among the earlier ones.
      const overtaken = (one: Entry) => one.is === "failed" && all.some(next => next.is === "issue" && next.line.issue.rhythm_id === one.run.rhythm_id && next.line.issue.to > one.run.due_at);
      passed(id => !all.some(one => one.id === id && !overtaken(one)));
      // The text is read before the page moves: should that fail, it stays where it is, and the one to turn to is still to come.
      if (came) state.shown ??= known ?? null;
      if (!turns && newest !== opened) known = newest;
      if (front?.is === "issue" && (held?.brief?.brief_id !== front.id || held.brief.revision !== front.line.revision)) {
        brief = await page.call<BriefView>("work-brief.briefs.get", { brief_id: front.id });
        if (!current()) return false;
      }
      state.shown = shown;
      if (brief) state.brief = brief;
      if (turns) pressed = null;
      if (opened) passed(id => id === opened);
      known = newest;
      page.render();
      if (turns && !busy && !typing()) arrive();
      return !gone;
    } catch (error) {
      if (!current() || isAbort(error)) return false;
      // What is on the page stays; only a first read that fails has nothing else to show.
      if (!state.view) state.error = error;
      page.render();
      if (state.view) page.failure(error);
      return false;
    } finally {
      // Also after a read that was given up or failed: the last one is who looks again.
      if (turn === reads && !scope.signal.aborted && state.view?.runs.some(run => run.state === "writing")) {
        clearTimeout(timer);
        timer = setTimeout(() => { if (document.visibilityState === "visible" && !editing()) void load(); else if (!scope.signal.aborted) void look(); }, LOOK_MS);
      }
    }
  }
  /** Out of sight, or under the person's hands: it looks again once that is over. */
  const look = async () => { await new Promise(resolve => { timer = setTimeout(resolve, LOOK_MS); }); if (!scope.signal.aborted) await (document.visibilityState === "visible" && !editing() ? load() : look()); };
  scope.own(() => { clearTimeout(timer); editor?.life.abort(); });

  /** A change that is on its way holds the controls still; what it answers is read again whole. */
  async function change<O>(capability: string, input: unknown): Promise<O> {
    state.busy = true; state.menu = "";
    // A field tells of its change before the focus has gone on: what it goes to is held still only once it is there.
    setTimeout(() => { if (state.busy) settled(still); });
    try { return await page.call<O>(capability, input); } finally { state.busy = false; }
  }
  /** A switch stands as it was put while that is on its way, and as it is kept when it did not come through. */
  async function put<O>(set: (view: IssuesView, on: boolean) => IssuesView, on: boolean, capability: string, input: unknown): Promise<O> {
    pressedView = view => set(view, on);
    state.view = pressedView(state.view!);
    try { return await change<O>(capability, input); }
    catch (error) { state.view = set(state.view!, !on); throw error; }
    finally { pressedView = undefined; }
  }
  const rhythmOf = (id: string) => state.view?.rhythms.find(one => one.rhythm_id === id);
  /** What is changed in an open rhythm is kept at once, from the next issue on, and can be taken back. `back`: the control that gave way to its answer. */
  async function keep(id: string, more: Partial<RhythmDraft>, back?: string, from = held()): Promise<void> {
    if (id === "+") { Object.assign(state.draft!, more); state.menu = ""; page.render(); if (back) focus(back); return; }
    if (!rhythmOf(id)) return;
    const { undo } = await change<{ undo?: RhythmUndo }>("work-brief.rhythms.save", { rhythm_id: id, ...more });
    await load();
    lead(back, from);
    if (undo) toast(uiText.text("work-brief.issues.toast-changed"), takeBack(undo));
  }
  async function turn(id: string, enabled: boolean): Promise<void> {
    const from = held(), mid = state.view?.runs.some(run => run.rhythm_id === id && run.state === "writing");
    const { undo } = await put<{ undo?: RhythmUndo }>((view, on) => ({ ...view, rhythms: view.rhythms.map(one => one.rhythm_id === id ? { ...one, enabled: on } : one) }), enabled, "work-brief.rhythms.enabled", { rhythm_id: id, enabled });
    await load();
    lead(state.fold === id ? `switch:${id}` : `fold:${id}`, from);
    toast(uiText.text(enabled ? "work-brief.issues.toast-on" : mid ? "work-brief.issues.toast-off-writing" : "work-brief.issues.toast-off"), takeBack(undo));
  }
  /** One kind of the person's own content, for every issue from now on. What is being written has read it already, so that one goes. */
  async function readFrom(permission: PrivateRead, on: boolean): Promise<void> {
    const from = held(), mid = !on && state.view?.runs.some(run => run.state === "writing"), name = readName(permission);
    const { reads } = await put<{ reads: IssuesView["reads"] }>((view, now) => ({ ...view, reads: view.reads.map(one => one.permission === permission ? { ...one, on: now } : one) }), on, "work-brief.reads.save", { permission, on });
    await load();
    lead(`read:${permission}`, from);
    const effective = state.view?.reads.find(one => one.permission === permission)?.on ?? reads.find(one => one.permission === permission)?.on;
    if (on && !effective) {
      host.showToast(uiText.text("work-brief.error.read-not-held"), { tone: "warning" });
      return;
    }
    toast(uiText.text(on ? "work-brief.issues.toast-read-on" : mid ? "work-brief.issues.toast-read-off-writing" : "work-brief.issues.toast-read-off", { name }), () => page.call("work-brief.reads.save", { permission, on: !on }));
  }
  async function write(id: string): Promise<void> {
    const from = held(), failures = () => state.view?.runs.filter(run => run.state === "failed" && run.rhythm_id === id).length ?? 0, before = failures(), all = entries();
    // It takes the place of an earlier issue, and of one of the same rhythm that was not written.
    passed(waiting => { const one = all.find(entry => entry.id === waiting); return one?.is !== "failed" || one.run.rhythm_id === id; });
    state.asked = id;
    // Opening the conversation takes a while: the run is there before that is done, and can be stopped.
    clearTimeout(timer);
    timer = setTimeout(() => void load(), 400);
    try {
      const { run } = await change<{ run: RunLine }>("work-brief.issues.write", { rhythm_id: id });
      pressed = run.run_id; if (!typing()) state.shown = null;
    } catch (error) {
      await load();
      state.asked = "";
      // One that could not begin stands on the page with its reason and what to do about it.
      if (failures() === before) throw error;
      if (!typing()) state.shown = null;
      page.render(); lead("heading", from);
      return;
    } finally { state.asked = ""; }
    await load();
    lead(`stop:${pressed}`, from);
  }
  async function begin(enabled: boolean): Promise<void> {
    const from = held(), { rhythm, undo } = await change<{ rhythm: RhythmView; undo?: RhythmUndo }>("work-brief.rhythms.save", { ...state.draft!, focus: state.draft!.focus, enabled });
    state.fold = ""; state.pattern = ""; if (!enabled) state.asked = rhythm.rhythm_id;
    await load();
    state.draft = null;
    if (!enabled) { await write(rhythm.rhythm_id); return; }
    lead(`fold:${rhythm.rhythm_id}`, from);
    const back = takeBack(undo);
    toast(uiText.text("work-brief.issues.toast-on"), back && (async () => { await back(); state.draft = { repeat: rhythm.timing, length: rhythm.length, focus: rhythm.focus }; }));
  }
  /** To another entry: its line is marked at once, and what is on the page gives way when the other one is read. */
  async function turnTo(id: string | null): Promise<void> {
    const to = id === null ? newestOf(entries()) : entries().find(one => one.id === id);
    if (!to) return;
    const turn = state.turning = to.id!;
    page.render();
    try {
      const brief = to.is === "issue" ? await page.call<BriefView>("work-brief.briefs.get", { brief_id: turn }) : null;
      if (state.turning !== turn || scope.signal.aborted) return;
      if (brief) state.brief = brief;
      state.shown = id;
      passed(waiting => waiting === turn);
      if (turn === newestOf(entries())?.id) known = turn;
      if (turn === pressed) pressed = null;
    } finally { if (state.turning === turn) state.turning = ""; }
    page.render();
    arrive();
  }
  const openBeside = (kind: string, id: string, title: string) => { const surface = host.surfaceFor(kind); if (surface) host.openBeside(surface, id, title); };

  /** The choices that stood open as a press began: the press itself may have closed them by the time it is a click. */
  let under = "";
  /** The time typed into its own field, once the person is through with it: each part of it is a change of the field, and half a time is none. */
  async function timed(): Promise<void> {
    const field = body.querySelector<HTMLInputElement>("[data-wi-time]"), id = field?.dataset.wiTime, now = id === "+" ? state.draft?.repeat : id && rhythmOf(id)?.timing;
    if (field && id && now && /^\d{2}:\d{2}$/u.test(field.value) && field.value !== now.time) { went = null; await keep(id, { repeat: { ...now, time: field.value } }); }
  }

  async function act(action: string, value: string): Promise<void> {
    const from = held();
    went = null;
    switch (action) {
      case "menu": state.menu = (under || state.menu) === value ? "" : value; under = ""; page.render(); if (state.menu) (body.querySelector<HTMLElement>('.wi-menu [aria-checked="true"]') ?? body.querySelector<HTMLElement>('.wi-menu [role^="menuitem"]'))?.focus({ preventScroll: true }); return;
      case "choose": {
        const [id = "", part, picked = ""] = value.split("|"), from = id === "+" ? state.draft! : { repeat: rhythmOf(id)!.timing };
        await keep(id, part === "rule" ? { repeat: { ...from.repeat, rule: PATTERNS[Number(picked)]! } } : part === "time" ? { repeat: { ...from.repeat, time: picked } } : { length: picked as RhythmDraft["length"] }, `menu:${id}:${part}`);
        return;
      }
      case "pattern": state.menu = ""; state.pattern = value; page.render(); return;
      case "pattern-off": state.pattern = ""; page.render(); focus(`menu:${value}:rule`); return;
      case "pattern-use": { const timing = editor?.value; state.pattern = ""; if (timing?.time) await keep(value, { repeat: timing as RecurrenceTiming }, `menu:${value}:rule`); return; }
      case "fold": state.fold = state.fold === value ? "" : value; state.menu = state.pattern = ""; page.render(); return;
      // Closed without a word about it, what was set up there stays for when it is opened again.
      case "add":
        if (state.fold === "+") { state.fold = ""; page.render(); focus("add:"); return; }
        state.draft ??= nextDraft(state.view!.rhythms); state.menu = state.pattern = ""; state.fold = ""; page.render();
        // Drawn closed first, so that it opens like the others.
        requestAnimationFrame(() => { state.fold = "+"; page.render(); focus("menu:+:rule"); });
        return;
      case "add-off": state.fold = state.pattern = ""; state.draft = null; page.render(); focus("add:"); return;
      case "reads": state.reads = !state.reads; page.render(); focus("reads:"); return;
      case "choose-reads": {
        const { rhythms } = state.view!, issue = state.brief?.brief?.issue, at = rhythms.find(one => one.rhythm_id === issue?.rhythm_id) ?? rhythms[0];
        state.reads = true; state.menu = state.pattern = "";
        if (at) state.fold = at.rhythm_id; else { state.draft ??= firstDraft(); state.fold = "+"; }
        page.render();
        focus(`read:${issue?.gaps.flatMap(gap => "permission" in gap ? [gap.permission] : [])[0] ?? "feed:read"}`);
        body.scrollTo?.({ top: 0, behavior: calm() ? "auto" : "smooth" });
        return;
      }
      case "add-on": {
        const { rhythm, undo } = await change<{ rhythm: RhythmView; undo?: RhythmUndo }>("work-brief.rhythms.save", { ...state.draft!, enabled: true });
        state.draft = null; state.fold = "";
        await load();
        lead(`fold:${rhythm.rhythm_id}`, from);
        toast(uiText.text("work-brief.issues.toast-on"), takeBack(undo));
        return;
      }
      case "turn-on": await begin(true); return;
      case "try": await begin(false); return;
      case "switch-on": await turn(value, true); return;
      case "delete": {
        if (!rhythmOf(value)) return;
        const { undo } = await change<{ undo: RhythmUndo }>("work-brief.rhythms.delete", { rhythm_id: value });
        state.fold = "";
        await load();
        lead("add:", from);
        toast(uiText.text("work-brief.issues.toast-deleted"), takeBack(undo));
        return;
      }
      case "write": await write(value); return;
      case "stop":
        // It is gone at the press; its conversation may take a while to end.
        clearTimeout(timer); reads++; pressed = null; state.asked = "";
        state.view = { ...state.view!, runs: state.view!.runs.filter(run => run.run_id !== value) };
        try { await change("work-brief.issues.stop", { run_id: value }); } finally { await load(); }
        lead("heading", from); toast(uiText.text("work-brief.issues.toast-stopped")); return;
      case "show": case "read": case "latest": await turnTo(action === "latest" || value === newestOf(entries())?.id ? null : value); return;
      case "more": {
        const answer = await page.call<IssuesView>("work-brief.issues.list", { cursor: state.cursor });
        state.more = [...state.more, ...answer.issues.items.filter(line => !state.more.some(one => one.brief_id === line.brief_id))]; state.cursor = answer.issues.next_cursor;
        page.render();
        return;
      }
      case "conversation": document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: value } })); return;
      case "source": { const subject = JSON.parse(value) as { kind: string; id: string }, title = state.brief?.version?.claims.flatMap(one => one.cites).find(cite => cite.subject.id === subject.id)?.title; openBeside(subject.kind, subject.id, title ?? ""); return; }
      case "step": {
        const option = state.brief?.version?.next.find(one => one.option_id === value), brief = state.brief?.brief;
        if (!option || !brief) return;
        if (option.subject && host.surfaceFor(option.subject.kind)) { openBeside(option.subject.kind, option.subject.id, option.text); return; }
        document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { new: true, source: { surface: WORK_BRIEF_PLUGIN_ID, title: uiText.text("work-brief.page.title") }, object: { kind: BRIEF_KIND, id: brief.brief_id, title: brief.title }, materials: [{ title: option.text, text: `${option.text}\n${option.why}` }] } }));
        return;
      }
      case "model": { const outcome = await host.returns.go({ kind: "model" }, {}, { signal: scope.signal }).catch(error => { if (isAbort(error)) return null; throw error; }); if (outcome?.status === "ready" && rhythmOf(value)) await write(value); return; }
      case "projects": document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { cancelable: true, detail: { href: `/projects/${PERSONAL_SPACE_PROJECT_ID}/settings` } })); return;
      case "main": await openMain(); return;
      default:
    }
  }

  // ---- What the person changes in place ----------------------------------------------------------------------------------------
  const editing = () => claim !== null;
  const word = (event: Event) => (event.target as HTMLElement).closest?.<HTMLElement>("[data-wi-claim]") ?? null;
  /** As it is kept, not as it stands: what could not be saved may stand there. */
  const stored = (id = "") => state.brief?.version?.claims.find(one => one.claim_id === id)?.text;
  scope.listen(body, "focusin", event => { const at = word(event); if (at) claim = { was: stored(at.dataset.wiClaim) ?? at.textContent ?? "" }; });
  scope.listen(body, "focusout", event => {
    const at = word(event), held = claim;
    if (!at || !held) return;
    claim = null;
    const text = (at.textContent ?? "").trim(), id = at.dataset.wiClaim!;
    state.typed.delete(id);
    if (!text) at.textContent = held.was;
    if (!text || text === held.was.trim()) { page.render(); page.run(() => load()); return; }
    page.run(async () => {
      try { await page.call("work-brief.briefs.edit", { brief_id: at.dataset.wiBrief, claim_id: id, text }); }
      catch (error) { state.typed.set(id, text); page.render(); throw error; }
      // As it is kept now, until it is read again.
      const version = state.brief?.version;
      if (version) state.brief = { ...state.brief!, version: { ...version, claims: version.claims.map(one => one.claim_id === id ? { ...one, text, edited: true } : one) } };
      await load();
    });
  });
  const ime = createImeGuard();
  ime.bind(body, scope.signal);
  scope.listen(body, "keydown", raw => {
    const event = raw as KeyboardEvent, at = word(event);
    under = "";
    // The key that ends a composition is the input method's: WebKit reports it after the composition is over.
    if (ime.isActive(event)) return;
    if (at && (event.key === "Enter" || event.key === "Escape")) {
      event.preventDefault(); event.stopPropagation();
      if (event.key === "Escape" && claim) at.textContent = claim.was;
      at.blur();
      return;
    }
    const time = (event.target as HTMLElement).dataset?.wiTime;
    if (time && event.key === "Enter") { event.preventDefault(); shut(`menu:${time}:time`); return; }
    const menu = (event.target as HTMLElement).closest?.(".wi-menu");
    if (menu && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && !time) {
      const items = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')], now = items.indexOf(document.activeElement as HTMLElement);
      event.preventDefault();
      items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (now + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (event.key === "Escape" && (state.menu || state.pattern || state.fold)) {
      event.preventDefault(); event.stopPropagation();
      const back = state.menu ? state.menu === "write" ? "menu:write" : `menu:${state.menu}` : state.pattern ? `menu:${state.pattern}:rule` : state.fold === "+" ? "add:" : `fold:${state.fold}`;
      if (state.menu) state.menu = ""; else if (state.pattern) state.pattern = ""; else state.fold = "";
      page.render();
      focus(back);
    }
  });
  /** The open choices give way, and a time that was typed there is kept. What is being pressed gets its click first. */
  const shut = (back?: string) => { const kept = timed(); state.menu = ""; settled(still); if (back) focus(back); page.run(() => kept); };
  let pressing = false;
  scope.listen(document, "pointerdown", event => {
    const target = event.target as Element;
    pressing = true; under = state.menu;
    if (!state.menu || target.closest?.(".wi-menu")) return;
    // A word of the sentence opens or closes its choices with the click that follows.
    if (target.closest?.(".wi-at")) page.run(timed); else shut();
  });
  for (const over of ["pointerup", "pointercancel"]) scope.listen(document, over, () => { pressing = false; });
  // What stood open is of that press alone: a click without one, as a screen reader makes it, opens what is closed.
  scope.listen(document, "click", () => { under = ""; });
  scope.listen(body, "focusout", event => {
    const { target, relatedTarget } = event as FocusEvent;
    // By a key: among its own choices nothing is settled yet, and a field that was taken off the page has been dealt with.
    if (!pressing && (target as HTMLElement).dataset?.wiTime && (target as HTMLElement).isConnected && relatedTarget && !(relatedTarget as Element).closest?.(".wi-menu")) shut();
  });
  // To another part of the window.
  scope.listen(window, "blur", () => { if (body.querySelector("[data-wi-time]")) shut(); });
  scope.listen(body, "change", event => {
    const target = event.target as HTMLInputElement | HTMLTextAreaElement, { wiSwitch, wiRead, wiFocus } = target.dataset;
    went = null;
    if (wiRead) page.run(() => readFrom(wiRead as PrivateRead, (target as HTMLInputElement).checked));
    else if (wiSwitch) page.run(() => turn(wiSwitch, (target as HTMLInputElement).checked));
    else if (wiFocus && wiFocus !== "+") page.run(() => keep(wiFocus, { focus: target.value }, undefined, target));
  });
  scope.listen(body, "input", event => { const { wiFocus } = (event.target as HTMLElement).dataset; if (wiFocus === "+" && state.draft) state.draft.focus = (event.target as HTMLTextAreaElement).value; });

  return {
    state, load, act, editing,
    render: loading => renderIssues(state, loading),
    drawn() {
      // Keep any open menu (inline or header end-aligned) inside the visible pane on narrow screens.
      const menu = body.querySelector<HTMLElement>(".wi-menu");
      if (menu) {
        menu.style.translate = "";
        const box = menu.getBoundingClientRect(), pane = body.getBoundingClientRect();
        const overRight = box.right - (pane.right - 4), overLeft = pane.left + 4 - box.left;
        const dx = overRight > 0 ? -Math.ceil(overRight) : overLeft > 0 ? Math.ceil(overLeft) : 0;
        if (dx) menu.style.translate = `${dx}px`;
      }
      const box = body.querySelector<HTMLElement>("[data-wi-pattern]");
      if (editor && editor.box !== box) { editor.life.abort(); editor = null; }
      if (!box || editor) return;
      const id = box.dataset.wiPattern!, value = id === "+" ? state.draft!.repeat : rhythmOf(id)!.timing, life = new AbortController();
      const at = editor = { id, box, life, value: value as RecurrenceDraft };
      mountRecurrenceEditor(box, { value, signal: AbortSignal.any([scope.signal, life.signal]), onChange: next => { at.value = next; } });
    },
  };
}
