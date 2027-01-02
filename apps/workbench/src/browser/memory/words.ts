import { MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { MemoryBoard, MemoryBoardRow, MemoryCandidate, MemoryCard, MemoryCategory } from "@molis-ai/molis-work-contracts/services/memory";
import { escapeHtml, icon, renderButton, renderToggle, type MwButtonOptions } from "@molis-ai/molis-work-plugin-sdk/ui";
import { say, store } from "./store.js";

export const UNFILED = "unfiled";
// R8: subtle usage notice threshold for "always reference" memories (step-116-4 §5.3); no hard cap is enforced.
export const ALWAYS_USAGE_NOTICE_AT = 5;
export const NAMING_CARD_ID = "system.assistant/conversation/naming";
export const e = (value: unknown) => escapeHtml(value);
/** A button of these pages: what it does is in `data-memory-act`, on what in `data-memory-arg`. */
export const act = (label: string, name: string, arg = "", options: Partial<MwButtonOptions> = {}) =>
  renderButton({ label, size: "sm", variant: "secondary", ...options, attrs: { "data-memory-act": name, "data-memory-arg": arg, ...options.attrs } });
/** Keep the last reading and confirmed changes visible while offering a read-only retry. */
export const refreshNotice = () => store.board && store.failure
  ? `<p class="memory-hint" role="alert">${e(say("workbench.memory-page.refresh-failed"))} ${act(say("workbench.memory-page.read-again"), "reload", "", { disabled: store.reading })}</p>` : "";
export const glyphAct = (label: string, glyph: NonNullable<MwButtonOptions["icon"]>, name: string, arg = "", options: Partial<MwButtonOptions> = {}) =>
  act(label, name, arg, { variant: "ghost", icon: glyph, iconOnly: true, ...options });
/** One choice out of a few, side by side. */
export const segments = (label: string, name: string, options: ReadonlyArray<readonly [value: string, label: string]>, value: string, disabled = false) =>
  `<div class="mw-toggle-group memory-segments" role="group" aria-label="${e(label)}">${options.map(([one, words]) => renderToggle({ label: words, pressed: one === value, attrs: { "data-memory-act": name, "data-memory-arg": one, disabled } })).join("")}</div>`;
export { icon };

/** A day of this year needs no year, as in the directory. */
export const shortDay = (iso: string) => { const at = new Date(iso); return globalThis.format.date(at.toISOString(), at.getFullYear() === new Date().getFullYear() ? "month-day" : "date"); };
export const untilText = (iso: string) => say("workbench.memory-page.until", { date: shortDay(iso) });
export const guessed = (row: Pick<MemoryBoardRow, "source" | "basis">) => row.source === "auto" && row.basis === "inferred";
/** The one thing a row says beside its words, when there is something to say. */
export function tagOf(row: MemoryBoardRow): string {
  if (row.always) return say("workbench.memory-page.every-time");
  if (row.pattern) return say("workbench.memory-page.pattern-tag");
  if (row.expires_at) return untilText(row.expires_at);
  if (row.check_first) return say("workbench.memory-page.check-first");
  if (row.character) return say("workbench.memory-page.only-for", { name: row.character.title });
  if (guessed(row)) return say("workbench.memory-page.guessed");
  return row.source === "auto" ? say("workbench.memory-page.noted") : "";
}

export type PlaceMode = "everywhere" | "personal" | "projects";
export const placeMode = (spaces: readonly string[]): PlaceMode => spaces.includes(MEMORY_EVERYWHERE) ? "everywhere" : spaces.includes(PERSONAL_SPACE_PROJECT_ID) ? "personal" : "projects";
export const spacesOf = (mode: Exclude<PlaceMode, "projects">) => [mode === "everywhere" ? MEMORY_EVERYWHERE : PERSONAL_SPACE_PROJECT_ID];

export const samePlaces = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every(space => b.includes(space));

export const cardsById = (board: MemoryBoard): Map<string, { card: MemoryCard; category: MemoryCategory }> =>
  new Map(board.categories.flatMap(category => category.cards.map(card => [card.card_id, { card, category }] as const)));
/** Where a card is, for a list that is not already in its category. */
export const cardPath = ({ card, category }: { card: MemoryCard; category: MemoryCategory }) => say("workbench.memory-page.card-path", { category: category.name, card: card.name });
/** The cards a memory is on that are still there. */
export const onCards = (row: Pick<MemoryBoardRow, "cards">, cards: ReturnType<typeof cardsById>) => row.cards.flatMap(id => cards.get(id) ?? []);

const STATE_REASONS: Record<string, string> = { person: "workbench.memory-page.away-person", assistant: "workbench.memory-page.away-assistant", expired: "workbench.memory-page.away-expired",
  "basis-gone": "workbench.memory-page.away-basis", overturned: "workbench.memory-page.away-overturned" };
/** Why one was put away. */
export const awayWords = (row: Pick<MemoryBoardRow, "state_reason">) => say(STATE_REASONS[row.state_reason ?? ""] ?? "workbench.memory-page.away-person");
/** Past its day. It is given another day before anything else is done with it. */
export const isOver = (row: Pick<MemoryBoardRow, "expires_at">) => !!row.expires_at && Date.parse(row.expires_at) <= Date.now();
/** Whether a card it is on is always given, itself marked or not. */
export const byItsCard = (board: MemoryBoard | undefined): ((row: Pick<MemoryBoardRow, "cards">) => boolean) => {
  const given = new Set(board?.categories.flatMap(category => category.cards.flatMap(card => card.always ? [card.card_id] : [])));
  return row => row.cards.some(id => given.has(id));
};
/** Active, non-expired, non-leaving memories used every time across the board: marked, or on a card that is. */
export const activeAlwaysCount = (rows: readonly MemoryBoardRow[], leaving: (id: string) => unknown, board: MemoryBoard | undefined, given = byItsCard(board)): number =>
  rows.filter(row => row.state === "active" && (row.always || given(row)) && !leaving(row.memory_id) && !isOver(row)).length;

type Original = Pick<MemoryBoardRow, "text" | "version" | "state" | "expires_at">;

/** Only a comparison the person can see offers an update. A formed suggestion cannot move to another version. */
export function correctionWords(read: typeof globalThis.t.text, suggestion: Pick<MemoryCandidate, "text" | "fixed_target_version">, old: Original) {
  const expired = suggestion.fixed_target_version !== undefined && suggestion.fixed_target_version !== old.version;
  const past = isOver(old);
  const canUpdate = !expired && !past;
  return {
    title: read(canUpdate ? "workbench.memory-page.ask-replace" : "workbench.memory-page.compare-original", { old: old.text, text: suggestion.text }),
    note: expired ? read("workbench.memory.error.correction-expired") : past ? read("workbench.memory-page.away-expired")
      : old.state === "disabled" ? read("workbench.memory-page.correction-away") : "",
    canUpdate,
  };
}
