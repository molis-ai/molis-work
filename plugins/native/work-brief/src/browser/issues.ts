import type { RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { mountRecurrenceEditor, type RecurrenceDraft } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import { localDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { IssuesView, RhythmView, RunLine } from "../issue-actions.js";
import { BRIEF_KIND, WORK_BRIEF_PLUGIN_ID, type PrivateRead } from "../model.js";
import type { BriefView } from "../store.js";
import type { BriefPage } from "./brief.js";
import { PATTERNS, entriesOf, issuesState, newestOf, readName, renderIssues, type IssuesState, type RhythmDraft } from "./issues-view.js";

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
  let reads = 0, timer: ReturnType<typeof setTimeout> | undefined, known: string | null | undefined, pressed: string | null = null, claim: { was: string } | null = null;
  let editor: { id: string; box: HTMLElement; life: AbortController; value: RecurrenceDraft } | null = null;
  const entries = () => state.view ? entriesOf(state.view, state.more, state.cursor) : [];
  const toast = (message: string, undo?: () => Promise<unknown>) => host.showToast(message, { tone: "success", ...(undo ? { undo: () => page.run(async () => { await undo(); await load(); }) } : {}) });
  const focus = (key: string) => body.querySelector<HTMLElement>(`[data-wb-focus="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  /** The issue that was turned to comes up line by line, and the reader begins at its top. */
  const arrive = () => {
    focus("heading");
    body.scrollTo?.({ top: 0, behavior: calm() ? "auto" : "smooth" });
    if (!calm()) [...body.querySelectorAll<HTMLElement>(".wi-issue > *")].forEach((line, index) => line.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 380, delay: index * 45, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" }));
  };

  async function load({ signal = scope.signal, show }: { signal?: AbortSignal; show?: string } = {}): Promise<boolean> {
    const turn = ++reads, current = () => turn === reads && !signal.aborted && !scope.signal.aborted;
    clearTimeout(timer);
    try {
      const view = await page.call<IssuesView>("work-brief.issues.list", {});
      if (!current()) return false;
      Object.assign(state, { view, error: null });
      if (!state.more.length) state.cursor = view.issues.next_cursor;
      if (!view.rhythms.length && !state.draft) state.draft = firstDraft();
      const rhythm = show && view.rhythms.some(one => one.rhythm_id === show) ? show : undefined;
      if (rhythm) state.fold = rhythm; else if (show) { state.shown = show; state.ready = null; }
      const all = entries(), newest = newestOf(all)?.id ?? null;
      // One the person pressed for is turned to as it comes. One that came by itself waits: they may be reading.
      const came = known !== undefined && newest !== known && newest !== null;
      if (came && (state.asked || pressed === newest || known === null)) { state.shown = null; pressed = null; }
      else if (came && !show) { state.shown ??= known ?? null; state.ready = all.some(one => one.id === newest && one.is === "issue") ? newest : state.ready; }
      const turned = came && state.shown === null;
      known = newest;
      let front = all.find(one => one.id !== null && one.id === state.shown);
      if (state.shown && !front) {
        // An older one, from a link: it is read by itself.
        const brief = await page.call<BriefView>("work-brief.briefs.get", { brief_id: state.shown }).catch(error => { if (isAbort(error)) throw error; return null; });
        if (!current()) return false;
        const facts = brief?.brief?.issue;
        if (!brief?.brief || !facts) { state.shown = null; page.render(); return false; }
        state.more = [...state.more, { brief_id: brief.brief.brief_id, revision: brief.brief.revision, title: brief.brief.title, written_at: brief.brief.created_at, issue: facts, opening: brief.version?.claims[0]?.text ?? null }];
      }
      front = entries().find(one => one.id !== null && one.id === state.shown) ?? newestOf(entries());
      if (front?.is === "issue" && (state.brief?.brief?.brief_id !== front.id || state.brief.brief.revision !== front.line.revision)) {
        const brief = await page.call<BriefView>("work-brief.briefs.get", { brief_id: front.id });
        if (!current()) return false;
        state.brief = brief;
      }
      page.render();
      if (turned) arrive();
      return true;
    } catch (error) {
      if (!current() || isAbort(error)) return false;
      // What is on the page stays; only a first read that fails has nothing else to show.
      if (state.view) page.failure(error); else { state.error = error; page.render(); }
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
    page.render();
    try { return await page.call<O>(capability, input); } finally { state.busy = false; }
  }
  const rhythmOf = (id: string) => state.view?.rhythms.find(one => one.rhythm_id === id);
  const valuesOf = ({ rhythm_id, timing, length, focus: words, enabled }: RhythmView) => ({ rhythm_id, repeat: timing, length, focus: words, enabled });
  /** What is changed in an open rhythm is kept at once, from the next issue on, and can be taken back. */
  async function keep(id: string, more: Partial<RhythmDraft>, back: string): Promise<void> {
    if (id === "+") { Object.assign(state.draft!, more); state.menu = ""; page.render(); focus(back); return; }
    const before = rhythmOf(id);
    if (!before) return;
    await change("work-brief.rhythms.save", { rhythm_id: id, ...more });
    await load();
    focus(back);
    toast(uiText.text("work-brief.issues.toast-changed"), () => page.call("work-brief.rhythms.save", valuesOf(before)));
  }
  async function turn(id: string, enabled: boolean): Promise<void> {
    const mid = state.view?.runs.some(run => run.rhythm_id === id && run.state === "writing");
    await change("work-brief.rhythms.enabled", { rhythm_id: id, enabled });
    await load();
    focus(state.fold === id ? `switch:${id}` : `fold:${id}`);
    toast(uiText.text(enabled ? "work-brief.issues.toast-on" : mid ? "work-brief.issues.toast-off-writing" : "work-brief.issues.toast-off"), () => page.call("work-brief.rhythms.enabled", { rhythm_id: id, enabled: !enabled }));
  }
  /** One kind of the person's own content, for every issue from now on. What is being written has read it already, so that one goes. */
  async function readFrom(permission: PrivateRead, on: boolean): Promise<void> {
    const mid = !on && state.view?.runs.some(run => run.state === "writing"), name = readName(permission);
    await change("work-brief.reads.save", { permission, on });
    await load();
    focus(`read:${permission}`);
    toast(uiText.text(on ? "work-brief.issues.toast-read-on" : mid ? "work-brief.issues.toast-read-off-writing" : "work-brief.issues.toast-read-off", { name }), () => page.call("work-brief.reads.save", { permission, on: !on }));
  }
  async function write(id: string): Promise<void> {
    const failures = () => state.view?.runs.filter(run => run.state === "failed" && run.rhythm_id === id).length ?? 0, before = failures();
    state.asked = id; state.ready = null;
    // Opening the conversation takes a while: the run is there before that is done, and can be stopped.
    clearTimeout(timer);
    timer = setTimeout(() => void load(), 400);
    try {
      const { run } = await change<{ run: RunLine }>("work-brief.issues.write", { rhythm_id: id });
      pressed = run.run_id; state.shown = null;
    } catch (error) {
      await load();
      // One that could not begin stands on the page with its reason and what to do about it.
      if (failures() === before) throw error;
      state.shown = null; page.render(); focus("heading");
      return;
    } finally { state.asked = ""; }
    await load();
    focus(`stop:${pressed}`);
  }
  async function begin(enabled: boolean): Promise<void> {
    const { rhythm } = await change<{ rhythm: RhythmView }>("work-brief.rhythms.save", { ...state.draft!, focus: state.draft!.focus, enabled });
    state.fold = ""; state.pattern = ""; if (!enabled) state.asked = rhythm.rhythm_id;
    await load();
    state.draft = null;
    if (!enabled) { await write(rhythm.rhythm_id); return; }
    focus(`fold:${rhythm.rhythm_id}`);
    toast(uiText.text("work-brief.issues.toast-on"), async () => { state.draft = { repeat: rhythm.timing, length: rhythm.length, focus: rhythm.focus }; await page.call("work-brief.rhythms.delete", { rhythm_id: rhythm.rhythm_id }); });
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
      if (id === null) state.ready = null;
    } finally { if (state.turning === turn) state.turning = ""; }
    page.render();
    arrive();
  }
  const openBeside = (kind: string, id: string, title: string) => { const surface = host.surfaceFor(kind); if (surface) host.openBeside(surface, id, title); };

  async function act(action: string, value: string): Promise<void> {
    switch (action) {
      case "menu": state.menu = state.menu === value ? "" : value; page.render(); if (state.menu) (body.querySelector<HTMLElement>('.wi-menu [aria-checked="true"]') ?? body.querySelector<HTMLElement>('.wi-menu [role^="menuitem"]'))?.focus({ preventScroll: true }); return;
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
        const { rhythm } = await change<{ rhythm: RhythmView }>("work-brief.rhythms.save", { ...state.draft!, enabled: true });
        state.draft = null; state.fold = "";
        await load();
        focus(`fold:${rhythm.rhythm_id}`);
        toast(uiText.text("work-brief.issues.toast-on"), () => page.call("work-brief.rhythms.delete", { rhythm_id: rhythm.rhythm_id }));
        return;
      }
      case "turn-on": await begin(true); return;
      case "try": await begin(false); return;
      case "switch-on": await turn(value, true); return;
      case "delete": {
        const before = rhythmOf(value);
        if (!before) return;
        await change("work-brief.rhythms.delete", { rhythm_id: value });
        state.fold = "";
        await load();
        focus("add:");
        toast(uiText.text("work-brief.issues.toast-deleted"), () => page.call("work-brief.rhythms.save", valuesOf(before)));
        return;
      }
      case "write": await write(value); return;
      case "stop":
        // It is gone at the press; its conversation may take a while to end.
        clearTimeout(timer); reads++; pressed = null; state.asked = "";
        state.view = { ...state.view!, runs: state.view!.runs.filter(run => run.run_id !== value) };
        try { await change("work-brief.issues.stop", { run_id: value }); } finally { await load(); }
        focus("heading"); toast(uiText.text("work-brief.issues.toast-stopped")); return;
      case "show": case "read": case "latest": await turnTo(action === "show" ? value : null); return;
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
        document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { new: true, source: { surface: WORK_BRIEF_PLUGIN_ID, title: uiText.text("work-brief.page.title") }, object: { kind: BRIEF_KIND, id: brief.brief_id, title: brief.title }, text: `${option.text}\n${option.why}` } }));
        return;
      }
      case "model": { const outcome = await host.returns.go({ kind: "model" }, {}, { signal: scope.signal }).catch(error => { if (isAbort(error)) return null; throw error; }); if (outcome?.status === "ready") await write(value); return; }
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
      state.brief = null;
      await load();
    });
  });
  scope.listen(body, "keydown", raw => {
    const event = raw as KeyboardEvent, at = word(event);
    if (at && !event.isComposing && (event.key === "Enter" || event.key === "Escape")) {
      event.preventDefault(); event.stopPropagation();
      if (event.key === "Escape" && claim) at.textContent = claim.was;
      at.blur();
      return;
    }
    const time = (event.target as HTMLElement).dataset?.wiTime;
    if (time && event.key === "Enter") { event.preventDefault(); const { value } = event.target as HTMLInputElement; if (/^\d{2}:\d{2}$/u.test(value)) page.run(() => act("choose", `${time}|time|${value}`)); return; }
    const menu = (event.target as HTMLElement).closest?.(".wi-menu");
    if (menu && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && !time) {
      const items = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')], now = items.indexOf(document.activeElement as HTMLElement);
      event.preventDefault();
      items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (now + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (event.key === "Escape" && !event.isComposing && (state.menu || state.pattern || state.fold)) {
      event.preventDefault(); event.stopPropagation();
      const back = state.menu ? state.menu === "write" ? "menu:write" : `menu:${state.menu}` : state.pattern ? `menu:${state.pattern}:rule` : state.fold === "+" ? "add:" : `fold:${state.fold}`;
      if (state.menu) state.menu = ""; else if (state.pattern) state.pattern = ""; else state.fold = "";
      page.render();
      focus(back);
    }
  });
  scope.listen(document, "pointerdown", event => { if (state.menu && !(event.target as Element).closest?.(".wi-at")) { state.menu = ""; page.render(); } });
  scope.listen(body, "change", event => {
    const target = event.target as HTMLInputElement | HTMLTextAreaElement, { wiSwitch, wiRead, wiFocus, wiTime } = target.dataset;
    if (wiRead) page.run(() => readFrom(wiRead as PrivateRead, (target as HTMLInputElement).checked));
    else if (wiSwitch) page.run(() => turn(wiSwitch, (target as HTMLInputElement).checked));
    else if (wiTime && !target.matches(":focus") && /^\d{2}:\d{2}$/u.test(target.value)) page.run(() => act("choose", `${wiTime}|time|${target.value}`));
    else if (wiFocus && wiFocus !== "+") page.run(() => keep(wiFocus, { focus: target.value }, `focus:${wiFocus}`));
  });
  scope.listen(body, "input", event => { const { wiFocus } = (event.target as HTMLElement).dataset; if (wiFocus === "+" && state.draft) state.draft.focus = (event.target as HTMLTextAreaElement).value; });

  return {
    state, load, act, editing,
    render: loading => renderIssues(state, loading),
    drawn() {
      // A menu at the end of a line would run out of a narrow page.
      const menu = body.querySelector<HTMLElement>(".wi-menu:not(.wi-menu--end)"), out = menu ? menu.getBoundingClientRect().right - body.getBoundingClientRect().right + 4 : 0;
      if (menu && out > 0) menu.style.translate = `${-Math.ceil(out)}px`;
      const box = body.querySelector<HTMLElement>("[data-wi-pattern]");
      if (editor && editor.box !== box) { editor.life.abort(); editor = null; }
      if (!box || editor) return;
      const id = box.dataset.wiPattern!, value = id === "+" ? state.draft!.repeat : rhythmOf(id)!.timing, life = new AbortController();
      const at = editor = { id, box, life, value: value as RecurrenceDraft };
      mountRecurrenceEditor(box, { value, signal: AbortSignal.any([scope.signal, life.signal]), onChange: next => { at.value = next; } });
    },
  };
}
