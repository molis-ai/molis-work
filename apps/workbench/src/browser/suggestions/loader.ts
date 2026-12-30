import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProactiveChange, ProactiveStart, ProactiveSuggestion } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { escapeHtml, icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { settingsPath } from "../settings/assets.js";
import { renderStackItem } from "../../work-line-parts.js";
import type { StackItem, StackObject } from "../work-line-layout.js";
import type { SuggestionProgram } from "./entry.js";

/** What the rows are to the list of the circle, whose card stands in the open one. */
export const SUGGESTION = "proactive-suggestion";
/** The page is there before the Assistant looks; coming back asks again no sooner than this, and the gate decides (decision 141 ①). */
const AFTER_OPEN_MS = 1500, ASK_AGAIN_MS = 30 * 60_000;
/** The page hears of every change in the project; these are read again no more often than this. */
const READ_GAP_MS = 4000;

export interface SuggestionsHost {
  route(path: string): string;
  /** The page in front, for the quiet times that name one. */
  surface(): string | null;
  openObject(subject: ActionSubject): Promise<boolean>;
  openWork(work_id: string): void;
  toast(message: unknown, error?: boolean): void;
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
  /** How many stand there for the person. They are never counted as waiting. */
  count(): number;
  mount(slot: HTMLElement, id: string): StackObject;
  stand(stage: SuggestionStage): void;
  opened(): void;
  closed(): void;
  changed(run: () => void): void;
}
interface Settled { readonly words: string; readonly undo?: ProactiveChange }

/**
 * What the Assistant says by itself (decision 141), for the circle's list: the page tells it that the person is here, reads what stands and keeps it.
 * How one is drawn, and how it speaks up, is a program of its own that comes only once there is something to say.
 */
export function createSuggestions(host: SuggestionsHost): Suggestions {
  let list: readonly ProactiveSuggestion[] = [], failed = false, off = false, askedAt = 0, readAt = 0, late: ReturnType<typeof setTimeout> | undefined, reading: Promise<void> | undefined, stale = false;
  let stage: SuggestionStage | undefined, open = false, loading: Promise<SuggestionProgram> | undefined;
  /** What became of one, in its place until the list is closed. */
  const settled = new Map<string, Settled>();
  const listeners = new Set<() => void>(), told = () => { for (const run of listeners) run(); };
  const at = (path: string) => host.route(`/api/assistant/proactive${path}`), post = <T>(path: string, body: object) => molisWorkRequest<T>(at(path), { method: "POST", body });
  const change = <T = { ok: true }>(body: ProactiveChange) => post<T>("/change", body);

  const settle = (one: ProactiveSuggestion, now: Settled) => { settled.set(one.suggestion_id, now); told(); };
  const act = async (one: ProactiveSuggestion, body: ProactiveChange, now: Settled): Promise<void> => {
    try { await change(body); settle(one, now); } catch (error) { host.toast(error, true); }
  };
  const program = () => loading ??= (import(settingsPath("suggestions")) as Promise<typeof import("./entry.js")>).then(entry => entry.createSuggestionProgram({
    kinds: () => molisWorkRequest<{ glyphs: Record<string, string> }>(host.route("/api/assistant/surface-kinds")).then(({ glyphs }) => glyphs, () => ({})),
    openObject: host.openObject,
    async start(one) {
      try {
        const answer = await post<ProactiveStart>("/start", { suggestion_id: one.suggestion_id });
        if (answer.state === "started") { list = list.filter(({ suggestion_id }) => suggestion_id !== one.suggestion_id); stage?.close(); host.openWork(answer.work_id); }
        else settle(one, { words: t.text("workbench.suggestions.gone") });
      } catch (error) { host.toast(error, true); }
    },
    skip: one => act(one, { do: "decline", suggestion_id: one.suggestion_id }, { words: t.text("workbench.suggestions.skipped"), undo: { do: "reopen", suggestion_id: one.suggestion_id } }),
    mute: one => act(one, { do: "mute", suggestion_id: one.suggestion_id }, { words: t.text("workbench.suggestions.muted", { kind: one.kind.name }), undo: { do: "unmute", suggestion_id: one.suggestion_id } }),
    speak: ids => change<{ speaks: string[] }>({ do: "speak", suggestion_ids: ids, surface: host.surface() }).then(({ speaks }) => speaks, () => []),
  }), error => { loading = undefined; throw error; });

  const unspoken = () => list.filter(one => one.unspoken && !settled.has(one.suggestion_id));
  const speakUp = () => {
    if (!stage || !unspoken().length) return;
    // Seen in the open list, it needs no announcing.
    if (open) { void change({ do: "speak", suggestion_ids: unspoken().map(one => one.suggestion_id), surface: host.surface() }).catch(() => {}); return; }
    void program().then(now => now.say(unspoken(), stage!)).catch(() => { /* It stands in the list all the same. */ });
  };
  const read = (): Promise<void> => {
    clearTimeout(late); late = undefined;
    if (reading) { stale = true; return reading; }
    return reading = (async () => {
      do {
        stale = false; readAt = Date.now();
        try { ({ suggestions: list } = await molisWorkRequest<{ suggestions: ProactiveSuggestion[] }>(at(""))); failed = false; } catch { failed = true; }
      } while (stale);
    })().finally(() => { reading = undefined; told(); speakUp(); });
  };
  const readSoon = () => { if (!late) late = setTimeout(() => void read(), Math.max(300, READ_GAP_MS - (Date.now() - readAt))); };
  const arrive = async () => {
    if (document.hidden || Date.now() - askedAt < ASK_AGAIN_MS) return;
    askedAt = Date.now();
    try { off = (await post<{ hold?: string }>("/arrive", {})).hold === "off"; } catch { off = false; }
    if (!off) void read();
  };
  setTimeout(() => void arrive(), AFTER_OPEN_MS);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void arrive(); });
  document.addEventListener("molis-work:attention", () => { if (!off && askedAt) readSoon(); });
  // Changed in the settings of this window: what stands may be gone, and the next time the person comes back counts as opening the project.
  document.addEventListener("molis-work:proactive-changed", () => { askedAt = 0; off = false; readSoon(); });

  document.addEventListener("click", event => {
    const pressed = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-suggestion-undo], [data-suggestion-again]") : null;
    if (!pressed) return;
    if (pressed.hasAttribute("data-suggestion-again")) { void read(); return; }
    const id = pressed.dataset.suggestionUndo!, undo = settled.get(id)?.undo;
    if (!undo || pressed.disabled) return;
    pressed.disabled = true;
    void change(undo).then(() => read()).then(() => { settled.delete(id); told(); }, error => { pressed.disabled = false; host.toast(error, true); });
  });
  const note = (id: string, words: string, button = "", mark: "check" | "info" = "check"): StackItem => ({ id, title: words, note: true,
    draw: () => `<p class="work-stack-done" data-suggestion-done>${icon(mark)}<span title="${escapeHtml(words)}">${escapeHtml(words)}</span>${button}</p>` });
  return {
    items() {
      const standing = list.filter(one => !settled.has(one.suggestion_id)).map((one): StackItem => {
        const id = `suggestion:${one.suggestion_id}`;
        return { id, title: one.words, subject: { kind: SUGGESTION, id: one.suggestion_id }, about: { kind: SUGGESTION, id: one.suggestion_id },
          draw: open => renderStackItem({ id, title: one.words, owner: { name: "", glyph: "sparkles", hue: "" }, open, from: one.kind.name, stays: true }) };
      });
      const over = [...settled].map(([id, { words, undo }]) => note(`suggestion:${id}`, words, undo ? `<button type="button" class="work-stack-open" data-suggestion-undo="${escapeHtml(id)}">${t("workbench.mainline.undo")}</button>` : ""));
      const unread = failed && open ? [note("suggestions:failed", t.text("workbench.suggestions.failed"), `<button type="button" class="work-stack-open" data-suggestion-again>${t("workbench.suggestions.again")}</button>`, "info")] : [];
      return [...unread, ...over, ...standing];
    },
    count: () => list.filter(one => !settled.has(one.suggestion_id)).length,
    mount(slot, id) {
      const one = list.find(({ suggestion_id }) => suggestion_id === id);
      let card: StackObject | undefined, over = false;
      if (one) void program().then(now => { if (!over) card = now.mount(slot, one); }).catch(error => host.toast(error, true));
      return { update: () => card?.update(), destroy() { over = true; card?.destroy(); } };
    },
    stand(now) { stage = now; speakUp(); },
    opened() { open = true; if (!off) void read(); void loading?.then(now => now.quiet()); speakUp(); },
    closed() { open = false; if (settled.size) { settled.clear(); void read(); } },
    changed(run) { listeners.add(run); },
  };
}
