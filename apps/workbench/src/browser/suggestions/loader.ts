import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProactiveArrival, ProactiveChange, ProactiveHold, ProactiveProjectOffer, ProactiveStanding, ProactiveStart, ProactiveSuggestion } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { escapeHtml, icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { settingsPath } from "../settings/assets.js";
import { renderStackItem } from "../../work-line-parts.js";
import type { StackItem, StackObject } from "../work-line-layout.js";
import type { SuggestionProgram } from "./entry.js";
import { toastFailure } from "../browser-utils.js";

/** What the rows are to the list of the circle, whose card stands in the open one. */
export const SUGGESTION = "proactive-suggestion";
/** Give the initial page time to open. Only the Host knows the local day and when a second look is due. */
const AFTER_OPEN_MS = 1500;
/** The page hears of every change in the project; these are read again no more often than this. */
const READ_GAP_MS = 4000;
/** What changes in the project is asked about this much after the Host was last asked; it waits for the change to settle longer than that anyway. */
const CHANGED_GAP_MS = 5 * 60_000;
/** Where the Host holds it back whatever changes, a change is no reason to ask for this long. Coming back, or the settings, is. */
const RESTS: ReadonlySet<ProactiveHold> = new Set(["off", "no_skill", "paused", "held", "left_out", "said_enough", "used_enough", "use_unknown"]), REST_MS = 3_600_000;
/** In a quiet time nothing is said; whether it is over is asked this much later, when the page next has a reason to look. */
const QUIET_AGAIN_MS = 10 * 60_000;

export interface SuggestionsHost {
  route(path: string): string;
  /** The page in front, for the quiet times that name one. */
  surface(): string | null;
  openObject(subject: ActionSubject): Promise<boolean>;
  openWork(work_id: string): void;
  toast(message: string, error?: boolean): void;
  /** Something changed in another project, for a page that shows theirs too. */
  heardElsewhere?(run: () => void): void;
}
/** Where a new one speaks up: the circle it comes out of and goes back into, and what the person may be in the middle of. */
export interface SuggestionStage {
  readonly circle: HTMLElement;
  readonly input: HTMLElement;
  /** Nothing of the person's stands in the way: no words begun, no list, no conversation. */
  free(): boolean;
  show(id: string): void;
  close(): void;
}
export interface Suggestions {
  items(): readonly StackItem[];
  mount(slot: HTMLElement, id: string): StackObject;
  stand(stage: SuggestionStage): void;
  opened(): void;
  closed(): void;
  changed(run: () => void): void;
}
/** What is said of one above the input. */
export interface SpokenLine { readonly id: string; readonly words: string }
const projectWords = ({ things }: ProactiveProjectOffer) => t.text("workbench.suggestions.project-n", { n: things.length });
interface Settled { readonly words: string; readonly undo?: ProactiveChange; /** Dismissed, it may still be asked for tomorrow. */ readonly later?: ProactiveSuggestion }

/**
 * What the Assistant says by itself (decision 141), for the circle's list: the page tells it that the person is here, reads what stands and keeps it.
 * How one is drawn, and how it speaks up, is a program of its own that comes only once there is something to say.
 */
export function createSuggestions(host: SuggestionsHost): Suggestions {
  let list: readonly ProactiveSuggestion[] = [], project: ProactiveProjectOffer | undefined, failed = false, known = "", arrived = false, readAt = 0, late: ReturnType<typeof setTimeout> | undefined, reading: Promise<void> | undefined, stale = false;
  let stage: SuggestionStage | undefined, open = false, loading: Promise<SuggestionProgram> | undefined;
  /** What became of one, in its place until the list is closed. */
  const settled = new Map<string, Settled>();
  const asked = new Map<string, number>(), before = new Set<string>();
  const listeners = new Set<() => void>(), told = () => { for (const run of listeners) run(); };
  const at = (path: string) => host.route(`/api/assistant/proactive${path}`), post = <T>(path: string, body: object) => molisWorkRequest<T>(at(path), { method: "POST", body });
  const change = <T = { ok: true }>(body: ProactiveChange) => post<T>("/change", body);

  const settle = (one: ProactiveSuggestion, now: Settled) => { settled.set(one.suggestion_id, now); told(); };
  const act = async (one: ProactiveSuggestion, body: ProactiveChange, now: Settled): Promise<void> => {
    try { await change(body); settle(one, now); } catch (error) { toastFailure(error); void read(); }
  };
  const suggestion = (id: string) => list.find(one => one.suggestion_id === id);
  const program = () => loading ??= (import(settingsPath("suggestions")) as Promise<typeof import("./entry.js")>).then(entry => entry.createSuggestionProgram({
    kinds: () => molisWorkRequest<{ glyphs: Record<string, string> }>(host.route("/api/assistant/surface-kinds")).then(({ glyphs }) => glyphs, () => ({})),
    openObject: host.openObject, suggestion,
    async start(one) {
      try {
        const answer = await post<ProactiveStart>("/start", { suggestion_id: one.suggestion_id });
        if (answer.state === "gone") { settle(one, { words: t.text("workbench.suggestions.gone") }); return; }
        // The circle can reopen before the next read. It already knows where this one leads.
        known = "";
        list = answer.state === "started" ? list.filter(item => item.suggestion_id !== one.suggestion_id)
          : list.map(item => item.suggestion_id === one.suggestion_id ? { ...item, resume: "unconfirmed", unspoken: false, sources: [], occasions: [] } : item);
        stage?.close(); host.openWork(answer.work_id);
        if (answer.state === "unconfirmed") host.toast(t.text("workbench.assistant.error.pending-request"), true);
      } catch (error) { toastFailure(error); }
    },
    skip: one => act(one, { do: "decline", suggestion_id: one.suggestion_id }, { words: t.text("workbench.suggestions.skipped"), undo: { do: "reopen", suggestion_id: one.suggestion_id }, later: one }),
    mute: one => act(one, { do: "mute", suggestion_id: one.suggestion_id }, { words: t.text("workbench.suggestions.muted", { kind: one.kind.name }), undo: { do: "unmute", suggestion_id: one.suggestion_id } }),
    async skipProject({ work_id, card_id }) {
      try {
        await molisWorkRequest(host.route(`/api/assistant/works/${encodeURIComponent(work_id)}/cards/${encodeURIComponent(card_id)}/dismiss`), { method: "POST", body: {} });
        settled.set(card_id, { words: t.text("workbench.suggestions.project-skipped") }); told();
      } catch (error) { toastFailure(error); }
    },
    openProject({ work_id }) { stage?.close(); host.openWork(work_id); },
    speak: lines => speak(lines),
  }), error => { loading = undefined; throw error; });

  /** What has not spoken up yet, each by the id its row has; one this window asked for is said by now, or held back for a while. */
  const unspoken = (): SpokenLine[] => [...list.filter(one => one.unspoken).map(one => ({ id: one.suggestion_id, words: one.words })), ...(project?.unspoken ? [{ id: project.card_id, words: projectWords(project) }] : [])]
    .filter(({ id }) => !settled.has(id) && Date.now() - (asked.get(id) ?? 0) > QUIET_AGAIN_MS);
  const speak = (lines: readonly SpokenLine[]) => {
    for (const { id } of lines) asked.set(id, Date.now());
    const card_id = lines.find(({ id }) => id === project?.card_id)?.id;
    return change<{ speaks: string[] }>({ do: "speak", suggestion_ids: lines.map(({ id }) => id).filter(id => id !== card_id), ...(card_id ? { card_id } : {}), surface: host.surface() }).then(({ speaks }) => speaks, () => []);
  };
  const speakUp = () => {
    if (!stage || !unspoken().length) return;
    // Seen in the open list, it needs no announcing.
    if (open) { void speak(unspoken()); return; }
    void program().then(now => now.say(unspoken(), stage!)).catch(() => { /* It stands in the list all the same. */ });
  };
  /** `whole`: the sources too, as they read now; otherwise only whether something else stands there than what is known. */
  const read = (whole = true): Promise<void> => {
    clearTimeout(late); late = undefined;
    if (whole) known = "";
    if (reading) { stale = true; return reading; }
    return reading = (async () => {
      do {
        stale = false; readAt = Date.now();
        try {
          const held = list;
          const now = await molisWorkRequest<ProactiveStanding | { same: true }>(at(known && `?known=${known}`));
          if (held !== list) { stale = true; continue; } // Start overtook this read.
          if (!("same" in now)) ({ suggestions: list, project, known } = now);
          failed = false;
        } catch { failed = true; }
      } while (stale);
    })().finally(() => { reading = undefined; told(); speakUp(); see(); });
  };
  /** What stands in the open list is before the person: said once, so that one they never saw is not taken for one they left. */
  const see = () => {
    const ids = open ? list.filter(one => one.unseen && !one.resume && !before.has(one.suggestion_id)).map(one => one.suggestion_id) : [];
    if (!ids.length) return;
    for (const id of ids) before.add(id);
    void change({ do: "seen", suggestion_ids: ids }).catch(() => { for (const id of ids) before.delete(id); /* Said again the next time it is read. */ });
  };
  const readSoon = () => { if (!late) late = setTimeout(() => void read(false), Math.max(300, READ_GAP_MS - (Date.now() - readAt))); };
  let covered = false, arriving = false, returned = false, meanwhile = false, again: ReturnType<typeof setTimeout> | undefined, toldAt = 0, restsUntil = 0;
  const askAgain = (at: number) => { clearTimeout(again); again = setTimeout(() => { again = undefined; void arrive(false); }, Math.max(1000, at - Date.now())); };
  /** `opened`: the person is here now. Otherwise something changed while the project stood open: the Host says whether that has settled, or when to ask once more. */
  const arrive = async (opened = true) => {
    if (document.hidden || covered) return;
    clearTimeout(initial);
    if (arriving) { returned ||= opened; return; }
    arriving = arrived = true;
    try {
      do {
        opened ||= returned; returned = meanwhile = false;
        if (opened) void read();
        clearTimeout(again); again = undefined; toldAt = Date.now();
        const answer = await post<ProactiveArrival>("/arrive", opened ? {} : { opened: false }).catch(() => undefined /* It looks the next time the person comes back, or something changes. */);
        restsUntil = answer?.hold !== undefined && RESTS.has(answer.hold) ? Date.now() + REST_MS : 0;
        if (answer?.again_at) askAgain(Date.parse(answer.again_at));
      } while (returned && !document.hidden && !covered);
    } finally { arriving = false; }
    // The Host had read what changed by then, and this came after.
    if (meanwhile) changedHere();
  };
  /** Something changed here: asked about once for all that changes within a while, and not at all where no change lets it look. */
  const changedHere = () => { if (arriving) meanwhile = true; else if (!again && Date.now() >= restsUntil) askAgain(toldAt + CHANGED_GAP_MS); };
  const initial = setTimeout(() => void arrive(), AFTER_OPEN_MS);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void arrive(); });
  document.addEventListener("molis-work:attention", () => { if (arrived) { readSoon(); changedHere(); } });
  host.heardElsewhere?.(() => { if (arrived) changedHere(); });
  // Settings and the like cover the project in the same page: closing them is coming back to it, as from another window.
  document.addEventListener("molis-work:place-changed", event => {
    const was = covered;
    covered = Boolean((event as CustomEvent<{ cover?: string | null }>).detail?.cover);
    if (was && !covered) void arrive();
  });
  // Changed in the settings of this window: what stands may be gone, and coming back counts as opening the project, however lately that was.
  document.addEventListener("molis-work:proactive-changed", () => { known = ""; if (covered) readSoon(); else void arrive(); });

  document.addEventListener("click", event => {
    const pressed = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-suggestion-undo], [data-suggestion-again], [data-suggestion-later]") : null;
    if (!pressed || pressed.ariaDisabled === "true") return;
    if (pressed.hasAttribute("data-suggestion-again")) { void read(); return; }
    const put_off = pressed.dataset.suggestionLater, later = put_off === undefined ? undefined : settled.get(put_off)?.later;
    // Kept focusable while it is on its way: what comes in its place takes the focus over.
    if (later) {
      pressed.ariaDisabled = "true";
      void act(later, { do: "later", suggestion_id: later.suggestion_id }, { words: t.text("workbench.suggestions.put-off"), undo: { do: "reopen", suggestion_id: later.suggestion_id } })
        // Still there, it did not go through and may be pressed again.
        .then(() => { if (pressed.isConnected) pressed.ariaDisabled = null; });
      return;
    }
    const id = pressed.dataset.suggestionUndo!, undo = settled.get(id)?.undo;
    if (!undo) return;
    pressed.ariaDisabled = "true";
    // Read before its row takes the place of what was said, so that it is there as that goes.
    void change(undo).then(async () => { await read(); settled.delete(id); told(); }, error => { pressed.ariaDisabled = null; toastFailure(error); });
  });
  const note = (id: string, words: string, button = "", mark: "check" | "info" = "check"): StackItem => ({ id, title: words, note: true,
    draw: () => `<p class="work-stack-done" data-suggestion-done data-work-stack-note="${escapeHtml(id)}">${icon(mark)}<span id="${escapeHtml(`note-${id}`)}" title="${escapeHtml(words)}">${escapeHtml(words)}</span>${button}</p>` });
  /** `ahead`: said in the place of `from` while the row is closed. Open, what it says stands under it. */
  const row = (own: string, title: string, from: string, ahead = from): StackItem => {
    const id = `suggestion:${own}`;
    return { id, title, subject: { kind: SUGGESTION, id: own }, about: { kind: SUGGESTION, id: own }, draw: open => renderStackItem({ id, title, owner: { name: "", glyph: "assistant", hue: "" }, open, from: open ? from : ahead, stays: true }) };
  };
  return {
    items() {
      const standing = list.filter(one => !settled.has(one.suggestion_id)).map(one => row(one.suggestion_id, one.words, one.kind.name, one.draft && t.text("workbench.suggestions.has-draft")));
      const over = [...settled].map(([id, { words, undo, later }]) => note(`suggestion:${id}`, words, (later ? `<button type="button" class="work-stack-open" aria-describedby="${escapeHtml(`note-suggestion:${id}`)}" data-suggestion-later="${escapeHtml(id)}">${t("workbench.suggestions.later")}</button>` : "") + (undo ? `<button type="button" class="work-stack-open" aria-describedby="${escapeHtml(`note-suggestion:${id}`)}" data-suggestion-undo="${escapeHtml(id)}">${t("workbench.mainline.undo")}</button>` : "")));
      const unread = failed && open ? [note("suggestions:failed", t.text("workbench.suggestions.failed"), `<button type="button" class="work-stack-open" data-suggestion-again>${t("workbench.suggestions.again")}</button>`, "info")] : [];
      const offer = project && !settled.has(project.card_id) ? [row(project.card_id, projectWords(project), t.text("workbench.suggestions.project"))] : [];
      return [...unread, ...over, ...standing, ...offer];
    },
    mount(slot, id) {
      let card: StackObject | undefined, over = false;
      const update = () => card?.update();
      void program().then(now => {
        if (over) return;
        const one = suggestion(id) ?? (project?.card_id === id ? project : undefined);
        if (one) { card = now.mount(slot, one); listeners.add(update); }
      }).catch(error => toastFailure(error));
      return { update, destroy() { over = true; listeners.delete(update); card?.destroy(); } };
    },
    stand(now) { stage = now; speakUp(); },
    opened() { open = true; void read(); void loading?.then(now => now.quiet(), () => { /* It never came, so it says nothing. */ }); speakUp(); },
    closed() { open = false; if (settled.size) { settled.clear(); void read(); } },
    changed(run) { listeners.add(run); },
  };
}
