import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import { objectLink } from "@molis-ai/molis-work-contracts/platform/object-link";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type {
  MemoryBoard, MemoryBoardRow, MemoryCard, MemoryCardGuide, MemoryCardReader, MemoryCategory, MemoryConversation,
  MemoryHistoryResponse, MemoryItem, MemoryNamed, MemoryRevisionView, MemoryRound, MemorySessionClearResult, MemorySessionTarget, MemoryTidied,
} from "@molis-ai/molis-work-contracts/services/memory";
import { ERASED_MARK, erasedParts } from "@molis-ai/molis-work-contracts/services/memory-erase";
import { afterPress, composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { renderSwitch } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workHash } from "../../place-hash.js";
import { askHtml, didHtml, pairHtml } from "./asks.js";
import { spacesPicker } from "./places.js";
import { conversationPath, openSide, type SideTarget } from "./open.js";
import { applyCards, applyChange, change, changeCards, forget, ours, read, say, send, settle, store, takeBack, takeBackReceipt, undoChange } from "./store.js";
import { act, activeAlwaysCount, ALWAYS_USAGE_NOTICE_AT, awayWords, byItsCard, cardPath, cardsById, e, glyphAct, guessed, icon, isOver, onCards, placeMode, segments, shortDay, tagOf, untilText, refreshNotice } from "./words.js";

const heading = (words: string) => `<h3 class="memory-group">${e(words)}</h3>`;
const line = (name: string, control: string, hint = "") => `<div class="memory-line"><span>${e(name)}${hint ? `<small>${e(hint)}</small>` : ""}</span>${control}</div>`;
// Compare further edits to the text being saved, even when the editor was redrawn during the write.
const baseline = (original: string, draft?: Unsaved) => draft && draft.why === undefined ? draft.text : original;
/** Words the person changes where they stand: saved when they leave them, put back with Escape. */
const editable = (label: string, field: string, text: string, className = "", mine?: Unsaved) => `<p class="memory-edit ${className}" contenteditable="plaintext-only" role="textbox" aria-multiline="true" spellcheck="false" aria-label="${e(label)}" data-memory-edit="${field}" data-was="${e(text)}">${e(mine?.text ?? text)}</p>${
    mine?.why !== undefined ? `<p class="memory-hint" role="alert">${e(mine.why)}</p><div class="memory-actions">${act(say("workbench.memory-page.save-again"), "save-again", field)}${act(say("workbench.memory-page.save-not"), "save-not", field, { variant: "ghost" })}</div>` : ""}`;
const toggle = (name: string, act: string, arg: string, checked: boolean, hint = "") => line(name, renderSwitch({ checked, attrs: { "aria-label": name, "data-memory-switch": act, "data-memory-arg": arg } }), hint);

/** The last text submitted, until saved. A failure leaves the text in place, with the reason. */
interface Unsaved { text: string; why?: string; told?: boolean }
interface Shown {
  target: SideTarget;
  item?: MemoryItem;
  names?: MemoryNamed[];
  /** What it said before, the latest first, when it ever said something else. */
  earlier?: MemoryRevisionView[];
  readers?: MemoryCardReader[];
  /** Each with the words it had then, for one that is gone by now. */
  round?: { used: Map<string, string>; left: Map<string, string>; noted: readonly string[]; own: MemoryRound["own"]; reader?: MemoryRound["reader"]; conversation?: MemoryConversation; failure?: unknown };
  /** 「忘掉这次对话记下的」 was pressed: asked where it was, as nothing brings those back. */
  clearing?: boolean;
  /** The conversation this block is about, as its memories are asked for. */
  session?: MemorySessionTarget;
  tidied?: MemoryTidied;
  failure?: unknown;
  /** The words picked for erasing, by their place in the text. */
  erasing?: { text: string; picked: Set<number> };
  /** The list of cards is open under 「放在」. */
  placing?: boolean;
  dating?: boolean;
}

const segmenter = () => new Intl.Segmenter(document.documentElement.lang || undefined, { granularity: "word" });
const pieces = (text: string) => [...segmenter().segment(text)];
/** The words with what goes already gone: a mark stands once where a passage was, and a longer word it stood in keeps the rest. */
function erasedPieces(text: string, picked: ReadonlySet<number>): { shown: string; segment: string; word: boolean }[] {
  const parts = erasedParts(text, passages(text, picked));
  return pieces(text).map(({ segment, index, isWordLike }) => ({ segment, word: !!isWordLike, shown: parts.map(part => {
    const from = Math.max(index, part.from), to = Math.min(index + segment.length, part.from + part.text.length);
    return from >= to ? "" : part.passage === undefined ? part.text.slice(from - part.from, to - part.from) : part.from >= index ? ERASED_MARK : "";
  }).join("") }));
}
/** The words picked for the passage that takes this one out, when all of it goes; none while some of it stays. */
function pickedWith(text: string, picked: ReadonlySet<number>, at: number): number[] {
  const all = pieces(text), { index, segment } = all[at]!, parts = erasedParts(text, passages(text, picked));
  const taking = parts.find(part => part.passage !== undefined && part.from <= index && part.from + part.text.length >= index + segment.length)?.passage;
  return taking === undefined ? [] : [...picked].filter(one => parts.some(part => part.passage === taking && part.from <= all[one]!.index && part.from + part.text.length > all[one]!.index));
}
/** The picked words as passages: words next to each other are one, whatever stands between them. */
function passages(text: string, picked: ReadonlySet<number>): string[] {
  const all = pieces(text), out: string[] = [];
  for (let at = 0; at < all.length; at++) {
    if (!picked.has(at)) continue;
    let end = at;
    while (picked.has(end + 1) || !all[end + 1]?.isWordLike && !/\s/u.test(all[end + 1]?.segment ?? " ") && picked.has(end + 2)) end++;
    out.push(all.slice(at, end + 1).map(one => one.segment).join(""));
    at = end;
  }
  return out;
}

async function readSession(session: MemorySessionTarget): Promise<NonNullable<Shown["round"]>> {
  const { used, ...rest } = await molisWorkRequest<MemoryRound>(conversationPath(session, "round"));
  return { used: new Map(used.map(one => [one, ""])), left: new Map(), ...rest };
}
/** The Assistant's work says itself what each round was given and what had no room; the rest is asked as of any conversation. */
async function readWork(id: string): Promise<{ round: NonNullable<Shown["round"]>; session: MemorySessionTarget }> {
  const view = await molisWorkRequest<AssistantWorkView>("/api/assistant/works/" + encodeURIComponent(id)), used = new Map<string, string>(), left = new Map<string, string>();
  for (const one of view.rounds) { for (const item of one.memories_used?.used ?? []) used.set(item.memory_id, item.text); for (const item of one.memories_used?.omitted ?? []) left.set(item.memory_id, item.text); }
  for (const one of used.keys()) left.delete(one);
  // Before its first answer there is no conversation to ask about yet.
  const session: MemorySessionTarget = { kind: "assistant", id, project_id: view.work.scope.project_id }, nothing = { used, left, noted: [], own: [], ...(view.remembering ? { conversation: view.remembering } : {}) };
  const round = !view.rounds.length ? nothing : await molisWorkRequest<MemoryRound>(conversationPath(session, "round")).then(rest => ({ ...rest, used, left }), failure => ({ ...nothing, failure }));
  return { round, session };
}

/** Used in one project and nowhere else, it may be a rule of that project, or a way of working worth a Skill there: either is the person's to write, and starts from these words. */
const ownProject = ({ spaces }: MemoryBoardRow) => spaces.length === 1 && store.board!.projects.some(one => one.project_id === spaces[0]) ? "/projects/" + encodeURIComponent(spaces[0]) : undefined;
const readingHtml = () => `<p class="memory-hint" role="status">${e(say("workbench.memory-page.reading"))}</p>`;
const unreadHtml = (failure: unknown): string => `<p class="memory-hint" role="alert">${e(molisWorkRequest.text(failure))}</p><div class="memory-actions">${act(say("workbench.memory-page.read-again"), "read-one")}</div>`;

function whoHtml(board: MemoryBoard, character: { id: string; title: string } | null): string {
  const known = board.characters ?? [], all = [...known, ...(character && !known.some(one => one.id === character.id) ? [character] : [])];
  if (!all.length) return board.characters ? "" : `<p class="memory-hint" role="alert">${e(say("workbench.memory-page.who-unread"))}</p>`;
  return `<div class="memory-ticks" role="group" aria-label="${e(say("workbench.memory-page.who"))}">${[{ id: "", title: say("workbench.memory-page.anyone") }, ...all.map(one => ({ id: one.id, title: say("workbench.memory-page.only-for", { name: one.title }) }))]
    .map(one => { const on = one.id === (character?.id ?? ""); return `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" aria-pressed="${on}" data-memory-act="who" data-memory-arg="${e(one.id)}">${on ? icon("check") : ""}<span>${e(one.title)}</span></button>`; }).join("")}</div>`;
}

/** The words as they will be, before anything is done: this cannot be taken back. */
const eraseHtml = (text: string, picked: ReadonlySet<number>): string => `<h2 class="memory-title">${e(say("workbench.memory-page.erase-which"))}</h2><p class="memory-hint">${e(say("workbench.memory-page.erase-how"))}</p>
  <p class="memory-words memory-pieces">${erasedPieces(text, picked).map((one, at) => one.word && one.shown ? `<button type="button" data-memory-act="pick" data-memory-arg="${at}" aria-pressed="${one.shown !== one.segment}" aria-label="${e(one.segment)}">${e(one.shown)}</button>` : e(one.shown)).join("")}</p>
  <p class="memory-hint">${e(say("workbench.memory-page.erase-for-good"))}</p><div class="memory-actions">${act(say("workbench.memory-page.erase-do"), "erase-do", "", { variant: "danger", disabled: !picked.size })}${act(say("workbench.memory-page.erase-not"), "erase-not", "", { variant: "ghost" })}</div>`;

function historyRow(one: MemoryRevisionView, row: MemoryBoardRow): string {
  const saved = say("workbench.memory-page.kept-on", { date: globalThis.format.date(one.at, "date") });
  const expiry = one.expires_at === row.expires_at ? "" : !one.expires_at ? say("workbench.memory-page.restore-no-expiry")
    : say(isOver(one) ? "workbench.memory-page.revision-expired" : "workbench.memory-page.restore-expires", { date: globalThis.format.date(one.expires_at, "date") });
  return `<li class="memory-line"><span>${e(one.text)}<small>${e(saved)}</small>${expiry ? `<small>${e(expiry)}</small>` : ""}</span>
    ${act(say("workbench.memory-page.go-back"), "go-back", String(one.version), { variant: "ghost" })}</li>`;
}

function memorySetting(key: string, glyph: Parameters<typeof icon>[0], name: string, value: string, controls: string): string {
  return `<details class="memory-setting" name="memory-setting" data-setting="${key}"><summary>${icon(glyph)}${e(name)}<span>${e(value)}</span>${icon("chevron-right")}</summary>${controls}</details>`;
}

/** What a pattern sums up: each of them opens. */
function patternHtml({ rests_on }: NonNullable<MemoryBoardRow["pattern"]>): string {
  const rows = rests_on.flatMap(id => store.row(id) ?? []);
  return `${rows.length ? `${heading(say("workbench.memory-page.pattern-rests-on", { count: rows.length }))}<ul class="memory-dids" role="list" data-memory-basis>${rows.map(one => `<li class="memory-line"><span>${e(one.text)}</span>${act(say("workbench.memory-page.did-look"), "open", one.memory_id, { variant: "ghost" })}</li>`).join("")}</ul>` : ""}`;
}

function renderOneMemory(board: MemoryBoard, at: Shown & { target: { view: "one"; id: string } }, kept: (field: string) => Unsaved | undefined): string {
  const id = at.target.id, row = store.row(id), item = at.item;
  if (store.leaving(id)) return `<p class="memory-words is-leaving">${e(row!.text)}</p><p class="memory-hint">${e(store.along(id) > 0 ? say("workbench.memory-page.forgotten-along", { count: store.along(id) }) : say("workbench.memory-page.forgotten"))}</p><div class="memory-actions">${act(say("common.control.undo"), "take-back", id)}</div>`;
  // Just noted, it may be on no list read so far.
  if (!row) return store.reading ? readingHtml() : `<p class="memory-hint" role="alert">${e(say("workbench.memory-page.gone"))}</p>`;
  const unread = at.failure ? unreadHtml(at.failure) : "";
  if (at.erasing) return eraseHtml(at.erasing.text, at.erasing.picked) + unread;
  // Past its day it takes no change but a new day.
  const over = isOver(row), cards = cardsById(board), on = onCards(row, cards), said = item?.evidence.find(one => one.kind === "said"), ref = said?.ref && typeof said.ref === "object" ? said.ref : item?.evidence.find(one => typeof one.ref === "object" && one.ref?.kind === "work")?.ref;
  const from = row.pattern ? say("workbench.memory-page.from-pattern") : guessed(row) ? say("workbench.memory-page.from-guess") : row.source === "auto" ? say("workbench.memory-page.from-noted") : row.source === "imported" ? say("workbench.memory-page.from-imported") : say("workbench.memory-page.from-you");
  const mode = placeMode(row.spaces);
  const scope = mode === "everywhere" ? say("workbench.memory-page.where-everywhere") : mode === "personal" ? say("workbench.memory-page.where-personal")
    : globalThis.format.list.text(row.spaces.map(id => board.projects.find(p => p.project_id === id)?.display_name ?? say("common.text.unavailable")));
  const role = row.character ? say("workbench.memory-page.only-for", { name: row.character.title }) : say("workbench.memory-page.anyone");
  const who = whoHtml(board, row.character);
  const work = typeof ref === "object" && ref?.kind === "work" ? ref : undefined;
  const byCard = !row.always && byItsCard(board)(row), alwaysTotal = row.always || byCard ? activeAlwaysCount(store.rows(), rowId => store.leaving(rowId), board) : 0;
  return `<div data-memory-one="${e(id)}">${over ? `<p class="memory-words">${e(row.text)}</p>` : editable(say("workbench.memory-page.words"), "text", row.text, "memory-words", kept("text"))}<p class="memory-hint" data-memory-from>${e(from)}</p>${row.check_first ? `<p class="memory-said" data-memory-check>${e(say("workbench.memory-page.check-first-hint"))}</p>` : ""}
    ${row.pattern ? patternHtml(row.pattern) : said?.text ? `${guessed(row) ? heading(say("workbench.memory-page.guessed-from")) : ""}<blockquote class="memory-said">${e(said.text)}<footer><span>${e(said.at ? say("workbench.memory-page.said-on", { date: shortDay(said.at) }) : "")}</span>${work ? act(say("workbench.memory-page.see-conversation"), "see", work.id, { variant: "ghost", attrs: { "data-memory-project": work.project_id ?? "" } }) : ""}</footer></blockquote>`
      : item?.source === "imported" ? `<p class="memory-hint">${e(item.origin)}</p>`
      : item?.created_at ? `<p class="memory-hint">${e(say("workbench.memory-page.kept-on", { date: shortDay(item.created_at) }))}${work ? " " + act(say("workbench.memory-page.see-conversation"), "see", work.id, { variant: "ghost", attrs: { "data-memory-project": work.project_id ?? "" } }) : ""}</p>` : ""}${unread}
    ${item?.last_used ? `<p class="memory-hint">${e(say("workbench.memory-page.last-used", { what: item.last_used.title, date: shortDay(item.last_used.at) }))}</p>` : ""}
    ${row.state === "disabled" ? `<div class="memory-said"><span>${e(say("workbench.memory-page.put-away", { why: awayWords(row) }))}</span>${over ? "" : `<footer>${act(say("workbench.memory-page.put-back"), "put-back", id)}</footer>`}</div>` : ""}
    ${over || row.state === "disabled" ? "" : toggle(say("workbench.memory-page.every-time"), "always", id, !!row.always, byCard ? say("workbench.memory-page.every-time-by-card") : alwaysTotal >= ALWAYS_USAGE_NOTICE_AT ? say("workbench.memory-page.always-usage-notice", { count: alwaysTotal }) : "")}
    ${over ? "" : `${memorySetting("scope", "folder", say("workbench.memory-page.where"), scope, "<div data-memory-places></div>")}${who && memorySetting("role", "user", say("workbench.memory-page.who"), board.characters ? role : say("common.text.unavailable"), who)}`}
    ${memorySetting("cards", "tag", say("workbench.memory-page.on-cards"), globalThis.format.list.text(on.map(cardPath)) || say("workbench.memory-page.unfiled"), `<div class="memory-chips">${on.map(one => `<span class="memory-chip">${e(cardPath(one))}${glyphAct(say("workbench.memory-page.take-off", { card: one.card.name }), "x", "take-off", one.card.card_id)}</span>`).join("") || `<span class="memory-hint">${e(say("workbench.memory-page.unfiled"))}</span>`}${glyphAct(say("workbench.memory-page.one-more-card"), "plus", "place", "", { attrs: { "aria-expanded": String(!!at.placing) } })}</div>
    ${at.placing ? `<div class="memory-choose">${board.categories.map(category => ({ category, left: category.cards.filter(card => !row.cards.includes(card.card_id)) })).filter(({ left }) => left.length).map(({ category, left }) => `<p class="memory-hint">${e(category.name)}</p>${left.map(card => act(card.name, "put-on", card.card_id, { variant: "ghost" })).join("")}`).join("")}</div>` : ""}
    `)}
    ${memorySetting("expiry", "calendar", say("workbench.memory-page.how-long"), row.expires_at ? untilText(row.expires_at) : say("workbench.memory-page.always"), `${segments(say("workbench.memory-page.how-long"), "keep-for", [["always", say("workbench.memory-page.always")], ["until", row.expires_at ? untilText(row.expires_at) : say("workbench.memory-page.until-a-day")]], at.dating || row.expires_at ? "until" : "always", savingExpiry.has(id))}
    ${at.dating ? `<label class="memory-date">${e(say("workbench.memory-page.until-which"))}<input class="mw-input" type="date" data-memory-date min="${formatLocalDate()}" value="${row.expires_at ? formatLocalDate(new Date(row.expires_at)) : ""}"></label>` : ""}
    `)}
    ${at.earlier?.length && !over ? `${heading(say("workbench.memory-page.earlier"))}<ul class="memory-dids" role="list">${at.earlier.map(one => historyRow(one, row)).join("")}</ul>` : ""}
    ${memorySetting("manage", "more", say("workbench.memory-page.manage"), "", `<div class="memory-actions">${act(say("workbench.memory-page.forget-this"), "forget", id, { variant: "ghost" })}${over ? "" : act(say("workbench.memory-page.erase"), "erase", "", { variant: "ghost" })}</div>`)}
    ${at.names?.length ? `${heading(say("workbench.memory-page.names"))}<ul class="memory-dids" role="list" data-memory-names>${at.names.map(one => `<li class="memory-line"><span>${e(one.name)}<small>${e([shortDay(one.at), one.by].filter(Boolean).join(" · "))}</small></span></li>`).join("")}</ul>` : ""}
    </div>`;
}

/** What a card and a category have alike: what belongs there, when to look, where new ones go, and whether an AI may add. */
const guideHtml = (guide: MemoryCardGuide & { suggests_everywhere: boolean }, from: string | undefined, kept: (field: string) => Unsaved | undefined): string => `${heading(say("workbench.memory-page.keeps"))}${editable(say("workbench.memory-page.keeps"), "keeps", guide.keeps, "", kept("keeps"))}
  ${heading(say("workbench.memory-page.open-when"))}${editable(say("workbench.memory-page.open-when"), "open_when", guide.open_when, "", kept("open_when"))}
  ${heading(say("workbench.memory-page.new-where"))}${segments(say("workbench.memory-page.new-where"), "new-where", [["here", say("workbench.memory-page.new-here")], ["everywhere", say("workbench.memory-page.where-everywhere")]], guide.everywhere ? "everywhere" : "here")}
  <p class="memory-hint">${e(say(guide.everywhere ? "workbench.memory-page.new-everywhere-hint" : "workbench.memory-page.new-here-hint"))}</p>${guide.suggests_everywhere && !guide.everywhere && from ? `<p class="memory-hint">${e(say("workbench.memory-page.suggests-everywhere", { name: from }))}</p>` : ""}
  ${toggle(say("workbench.memory-page.ai-adds"), "ai_adds", "", guide.ai_adds)}`;

const renderCardMemory = (card: MemoryCard, category: MemoryCategory, { readers, failure }: Shown, kept: (field: string) => Unsaved | undefined): string =>
  `${editable(say("workbench.memory-page.card-name"), "name", card.name, "memory-words", kept("name"))}<p class="memory-hint">${e(category.name)}</p>${guideHtml(card, category.from?.name, kept)}
  ${toggle(say("workbench.memory-page.every-time"), "card_always", "", card.always, say("workbench.memory-page.card-every-time-hint"))}
  ${heading(say("workbench.memory-page.who-opens"))}${failure ? unreadHtml(failure) : ""}${readers ? readers.map(one => toggle(one.name, "reader", one.reader, one.opens, one.because === "asked" ? one.reason ?? say("workbench.memory-page.reader-asked") : one.because === "own" ? say("workbench.memory-page.reader-own") : "")).join("") : failure ? "" : readingHtml()}
  <div class="memory-actions memory-last">${act(say("workbench.memory-page.remove-card"), "remove", card.card_id, { variant: "ghost" })}</div>`;

const renderCategoryMemory = (category: MemoryCategory, kept: (field: string) => Unsaved | undefined): string =>
  `${editable(say("workbench.memory-page.category-name"), "name", category.name, "memory-words", kept("name"))}<p class="memory-hint">${e(category.from ? say(category.from.installed ? "workbench.memory-page.category-from" : "workbench.memory-page.category-left", { name: category.from.name }) : say("workbench.memory-page.category-own"))} ${e(say("workbench.memory-page.category-default"))}</p>
  ${guideHtml(category, category.from?.name, kept)}<div class="memory-actions memory-last">${act(say("workbench.memory-page.remove-category"), "remove", category.category_id, { variant: "ghost" })}</div>`;

/** What is kept of this conversation and given to it. The Assistant's has its switches in its own information; any other has them here. */
function renderRoundMemory(at: Shown): string {
  const { round, session } = at;
  const failure = at.failure ?? round?.failure;
  if (!round) return failure ? unreadHtml(failure) : readingHtml();
  const { incognito = false, no_earlier = false } = round.conversation ?? {};
  const hint = `<p class="memory-hint">${e(say(no_earlier ? "workbench.memory-page.incognito-all" : incognito ? "workbench.memory-page.incognito-new" : "workbench.memory-page.round-hint"))}</p>`;
  const conversation = !round.conversation || !session || session.kind === "assistant"
    ? hint : `${hint}${toggle(say("workbench.memory-page.incognito"), "incognito", "", incognito)}${incognito ? toggle(say("workbench.memory-page.no-earlier"), "no_earlier", "", no_earlier) : ""}`;
  const row = (id: string, text: string) => { const there = store.row(id); return `<li class="memory-row" data-memory-row="${e(id)}">${there ? `<button type="button" class="memory-row__open" data-memory-act="open" data-memory-arg="${e(id)}"><span class="memory-row__words">${e(there.text)}</span>${tagOf(there) ? `<span class="memory-row__tag">${e(tagOf(there))}</span>` : ""}</button>` : `<span class="memory-row__words">${e(text)}</span>`}</li>`; };
  // One that is gone is still named by what it said then; without any words there is nothing to say of it.
  const group = (title: string, all: ReadonlyArray<readonly [string, string]>) => { const ids = all.filter(([id, text]) => text || store.row(id)); return ids.length ? heading(title) + `<ul class="memory-list" role="list">${ids.map(([id, text]) => row(id, text)).join("")}</ul>` : ""; };
  const noted: (readonly [string, string])[] = [...round.noted.map(id => [id, ""] as const), ...round.own.map(one => [one.memory_id, one.text] as const)], cards = cardsById(store.board!), { reader } = round;
  const shut = (reader?.closed ?? []).flatMap(id => cards.get(id) ?? []);
  return `${conversation}${failure ? unreadHtml(failure) : ""}${group(say("workbench.memory-page.round-used"), [...round.used]) || (failure ? "" : `<p class="memory-none">${e(say("workbench.memory-page.round-none"))}</p>`)}${group(say("workbench.memory-page.round-left"), [...round.left])}${group(say("workbench.memory-page.round-learned"), noted)}
    ${!noted.length ? "" : at.clearing ? `<div class="memory-said"><span>${e(say("workbench.memory-page.round-forget-sure", { count: noted.length }))}</span><div class="memory-actions">${act(say("workbench.memory-page.round-forget-do"), "forget-round-do", "", { variant: "danger" })}${act(say("workbench.memory-page.erase-not"), "forget-round")}</div></div>` : act(say("workbench.memory-page.round-forget"), "forget-round", "", { variant: "ghost" })}
    ${reader && shut.length ? heading(say("workbench.memory-page.round-shut")) + shut.map(one => `<div class="memory-said"><span>${e(say("workbench.memory-page.shut-to", { card: cardPath(one), name: reader.name }))}</span><footer>${act(say("workbench.memory-page.open-to", { name: reader.name }), "open-to", one.card.card_id)}</footer></div>`).join("") : ""}`;
}

/** 整理过的: one question first, then what was done without the person, each with its way back. */
function renderTidiedMemory(board: MemoryBoard, at: Shown): string {
  const { tidied, failure } = at, ask = askHtml(board, board.waiting);
  if (!tidied) return ask + (failure ? unreadHtml(failure) : readingHtml());
  const pending = ask || pairHtml(tidied.pairs) || (failure ? "" : `<p class="memory-hint">${e(say("workbench.memory-page.tidied-nothing"))}</p>`);
  return `${pending}${failure ? unreadHtml(failure) : ""}${tidied.changes.length ? heading(say("workbench.memory-page.tidied-done")) + `<ul class="memory-dids" role="list">${tidied.changes.map(didHtml).join("")}</ul>` : ""}
    <p class="memory-hint memory-foot">${e([say("workbench.memory-page.tidied-foot"), say("workbench.memory-page.tidy-scope"), tidied.last_upkeep ? say("workbench.memory-page.tidied-last", { date: shortDay(tidied.last_upkeep.at) }) : "", tidied.asked?.calls ? say("workbench.memory-page.tidied-asked", { count: tidied.asked.calls }) : "",
      tidied.asked?.put_off ? say("workbench.memory-page.tidied-put-off") : "", tidied.asked?.failed ? say("workbench.memory-page.tidied-failed", { reason: tidied.asked.failed }) : ""].filter(Boolean).join(" "))}</p>
    <div class="memory-actions">${act(say("workbench.memory-page.tidy-now"), "tidy", "", { variant: "ghost" })}${act(say("workbench.memory-page.settings"), "settings", "", { variant: "ghost" })}</div>`;
}

function renderSideBody(at: Shown, kept: (field: string) => Unsaved | undefined): string {
  const { board, failure } = store;
  if (!board) return `<p class="memory-hint" role="${failure ? "alert" : "status"}">${e(say(failure ? "workbench.memory-page.unread" : "workbench.memory-page.reading"))}</p>${failure ? act(say("workbench.memory-page.read-again"), "reload") : ""}`;
  const { target: one } = at;
  switch (one.view) {
    case "one": return renderOneMemory(board, { ...at, target: one }, kept);
    case "card": { const found = cardsById(board).get(one.id); return found ? renderCardMemory(found.card, found.category, at, kept) : `<p class="memory-hint">${e(say("workbench.memory-page.card-gone"))}</p>`; }
    case "category": { const found = board.categories.find(category => category.category_id === one.id); return found ? renderCategoryMemory(found, kept) : `<p class="memory-hint">${e(say("workbench.memory-page.category-gone"))}</p>`; }
    case "round": return renderRoundMemory(at);
    case "tidied": return renderTidiedMemory(board, at);
  }
}

/** A single choice may need several writes. It remains in progress even when a different memory is opened. */
const savingExpiry = new Set<string>();
async function keepMemoryUntil(ctx: SideContext, row: MemoryBoardRow, expires_at: string | null): Promise<void> {
  const id = row.memory_id;
  if (savingExpiry.has(id)) return;
  const steps = !isOver(row) ? [{ action: "update", expires_at }] : [{ action: "renew", expires_at: expires_at ?? new Date(Date.now() + 86_400_000).toISOString() },
    ...(expires_at ? [] : [{ action: "update", expires_at }]), ...(row.state === "disabled" ? [{ action: "enable" }] : [])];
  savingExpiry.add(id);
  try {
    ctx.paint();
    for (const [at, step] of steps.entries()) {
      try {
        await applyChange({ memory_id: id, ...step }, at === steps.length - 1 ? say("workbench.memory-page.saved") : undefined);
      } catch (error) {
        const key = step.action === "enable" ? "workbench.memory-page.expiry-enable-unconfirmed"
          : at ? "workbench.memory-page.expiry-clear-unconfirmed" : "workbench.memory-page.expiry-unconfirmed";
        window.molisToast?.(say(key, { why: molisWorkRequest.text(error) }), { tone: "error" });
        void store.load();
        return;
      }
    }
  } finally {
    savingExpiry.delete(id);
    const one = ctx.target();
    if (one?.view === "one" && one.id === id) ctx.settled(ctx.paint);
  }
}

/** What the person sets on a card, or on a category for the next one. */
type CardSettings = Partial<MemoryCardGuide & Pick<MemoryCard, "always">>;
interface SideContext {
  readonly root: HTMLElement;
  readonly unsaved: Map<string, Unsaved>;
  getShown(): Shown | undefined;
  target(): SideTarget | undefined;
  writtenAt(one: SideTarget | undefined, field: string): string;
  kept(field: string): Unsaved | undefined;
  load(): Promise<void>;
  paint(): void;
  settled(fn: () => void): void;
  /** The person is leaving a field: what waited for that is drawn once the keyboard is where it goes next. */
  paintLate(anyway?: boolean): void;
  editCard(fields: CardSettings, was: CardSettings): void;
  guideInFront(): MemoryCardGuide | undefined;
  after(request: Promise<unknown>, done?: string): Promise<void>;
  save(name: string, text: string, was: string): Promise<void>;
}

function createMemoryActions(ctx: SideContext): Record<string, (arg: string, button: HTMLElement) => void> {
  const { root, unsaved, getShown, target, writtenAt, load, paint, editCard, guideInFront, after } = ctx;
  /** Starts something else from this memory, on its project's page for that. The words travel under a one-time reference, never in the address; they are the memory's as it is now, whatever was just changed here. */
  const handOn = (purpose: string, words: (item: MemoryItem) => string, page: string): void => {
    const one = target(), row = one?.view === "one" ? store.row(one.id) : undefined, project = row && ownProject(row);
    if (project) void read<{ item: MemoryItem }>("/items/" + encodeURIComponent(row.memory_id)).then(({ item }) => molisWorkRequest<{ reference: string }>(project + "/api/contextual/draft-reference/issue", { body: { purpose, text: words(item) } }))
      .then(({ reference }) => { location.assign(`${project}/settings/${page}?draft_ref=${encodeURIComponent(reference)}`); }, error => { window.molisToast?.(molisWorkRequest.text(error), { tone: "error" }); });
  };
  return {
    open: id => openSide({ view: "one", id }), "take-back": id => void takeBack(id), reload: () => void store.load(), "read-one": () => void load(),
    "go-back": version => { const one = target(); if (one?.view === "one") void change({ memory_id: one.id, action: "restore", version: Number(version) }, say("workbench.memory-page.went-back")).then(() => load()); },
    forget: id => void forget([id]),
    "forget-round": () => { const shown = getShown(); if (!shown) return; shown.clearing = !shown.clearing; paint(); root.querySelector<HTMLElement>('[data-memory-act="forget-round"]')?.focus(); },
    "forget-round-do": () => { const shown = getShown(), { session } = shown ?? {}; if (!session) return; shown!.clearing = false;
      void after(molisWorkRequest<MemorySessionClearResult>(conversationPath(session, "clear"), { body: { operation_id: crypto.randomUUID() } }).then(({ complete, items }) => {
        const left = Math.max(1, items.filter(one => one.cleanup !== "complete").length);
        if (complete) window.molisToast?.(say("workbench.memory-page.round-forgotten")); else window.molisToast?.(say("workbench.memory-page.round-not-all", { count: left }), { tone: "error" });
      })); },
    see: (id, button) => {
      const project = button.dataset.memoryProject, here = document.body.dataset.projectId ?? "";
      if (project && project !== PERSONAL_SPACE_PROJECT_ID && project !== here) { location.assign("/projects/" + encodeURIComponent(project) + "/" + workHash(id)); return; }
      document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: id } }));
    },
    who: id => { const one = target(), row = one?.view === "one" ? store.row(one.id) : undefined, character = id ? store.board?.characters?.find(item => item.id === id) ?? row?.character ?? null : null;
      if (!row || (row.character?.id ?? "") === id) return; void change({ memory_id: row.memory_id, action: "spaces", spaces: row.spaces, character }); },
    place: () => { const shown = getShown(); if (shown) { shown.placing = !shown.placing; paint(); } },
    "put-on": card => { const one = target(); if (one?.view !== "one") return; getShown()!.placing = false; void changeCards({ action: "file", id: card, memory_ids: [one.id] }); },
    "take-off": card => { const one = target(); if (one?.view === "one") void changeCards({ action: "unfile", id: card, memory_ids: [one.id] }, say("workbench.memory-page.took-off"), { action: "file", id: card, memory_ids: [one.id] }); },
    "keep-for": mode => { const one = target(), shown = getShown(), row = one?.view === "one" ? store.row(one.id) : undefined; if (!row || !shown || savingExpiry.has(row.memory_id)) return;
      if (mode === "until") { shown.dating = true; paint(); root.querySelector<HTMLElement>("[data-memory-date]")?.focus(); return; }
      shown.dating = false; if (row.expires_at) void keepMemoryUntil(ctx, row, null); else paint(); },
    "to-guidance": () => handOn("project-guidance", item => JSON.stringify([item.memory_id, item.version]), "guidance"),
    "to-skill": () => handOn("skill", item => item.text, "kit"),
    "put-back": id => void change({ memory_id: id, action: "enable" }, say("workbench.memory-page.put-back-done")),
    "save-not": name => { unsaved.delete(writtenAt(target(), name)); paint(); },
    erase: () => { const shown = getShown(), row = shown?.target.view === "one" && store.row(shown.target.id);
      if (shown && row) { shown.erasing = { text: row.text, picked: new Set() }; paint(); root.querySelector<HTMLElement>(".memory-pieces button")?.focus(); } },
    pick: at => { const choice = getShown()?.erasing; if (!choice) return;
      const { text, picked } = choice, back = pickedWith(text, picked, Number(at));
      if (back.length) for (const word of back) picked.delete(word); else picked.add(Number(at));
      paint(); },
    "erase-not": () => { const shown = getShown(); if (shown) { shown.erasing = undefined; paint(); root.querySelector<HTMLElement>('[data-setting="manage"] summary')?.focus(); } },
    "erase-do": () => { const at = getShown(), choice = at?.erasing, row = at?.target.view === "one" ? store.row(at.target.id) : undefined; if (!row || !choice?.picked.size) return;
      const passage = passages(choice.text, choice.picked); void change({ memory_id: row.memory_id, action: "erase", passage }).then(result => {
        if (!result) return;
        // What is left is a memory of its own: the one with the words in it is gone, with every version of it.
        const also = result.also_forgotten;
        window.molisToast?.(say(also ? "workbench.memory-page.erased-account-too" : "workbench.memory-page.erased"), also ? { undo: () => void takeBackReceipt(also.forget_id) } : {});
        // Returning to the same memory starts a new visit. Never reopen a closed block or take focus back.
        if (at !== getShown() || !root.checkVisibility()) return;
        if (result.memory) openSide({ view: "one", id: result.memory.memory_id }); else paint(); }); },
    "new-where": mode => { const guide = guideInFront(); if (guide && guide.everywhere !== (mode === "everywhere")) editCard({ everywhere: mode === "everywhere" }, { everywhere: guide.everywhere }); },
    keep: (id, button) => void settle(id, true, button.dataset), decline: (id, button) => void settle(id, false, button.dataset),
    pair: arg => { const [id, keep] = arg.split(" "); void after(send(`/pairs/${encodeURIComponent(id)}/resolve`, { keep })); },
    "undo-did": id => void undoChange(id).then(done => { if (done) void load(); }),
    tidy: () => void after(send("/upkeep", {}), say("workbench.memory-page.tidied-now")),
    // Where there is no workbench, as on the list of projects, the page is opened in the personal space.
    all: () => { if (!document.querySelector("[data-work-surface=memory]")) location.assign(objectLink(PERSONAL_SPACE_PROJECT_ID, { surface: "memory" })); },
    settings: () => { if (document.dispatchEvent(new CustomEvent("molis-work:open-settings-section", { detail: { section: "memory" }, cancelable: true }))) location.assign("/settings/memory"); },
    "open-to": card => { const reader = getShown()?.round?.reader; if (reader) void after(send("/card-readers", { card_id: card, reader: reader.reader, opens: true }), say("workbench.memory-page.opened-to", { name: reader.name })); },
    remove: id => void changeCards({ action: "remove", id }, say(target()?.view === "card" ? "workbench.memory-page.card-removed" : "workbench.memory-page.category-removed"), { action: "restore", id }),
  };
}

function bindMemorySideEvents(ctx: SideContext): void {
  const { root, unsaved, getShown, target, writtenAt, kept, paint, paintLate, editCard, after, save } = ctx;
  const actions = createMemoryActions(ctx);
  root.addEventListener("click", event => { const button = (event.target as Element).closest<HTMLElement>("[data-memory-act]"); if (button) actions[button.dataset.memoryAct!]?.(button.dataset.memoryArg ?? "", button); });
  /** The day chosen for how long it is kept, to the end of that day where the person is. */
  const keepToDay = (field: HTMLInputElement) => {
    const one = target(), shown = getShown(), row = one?.view === "one" ? store.row(one.id) : undefined;
    if (!row || !field.value || !field.checkValidity()) return;
    // Redrawn, the box loses the keyboard, which is not the person leaving it.
    delete field.dataset.typed;
    if (shown) shown.dating = false;
    void keepMemoryUntil(ctx, row, new Date(field.value + "T23:59:59").toISOString());
  };
  // Typed, a date is every date on the way to it: it counts once the person leaves the box or presses Enter.
  root.addEventListener("keydown", event => { const field = event.target as HTMLInputElement; if (!field.matches("[data-memory-date]")) return;
    if (event.key === "Enter") { event.preventDefault(); keepToDay(field); } else if (event.key !== "Tab") field.dataset.typed = ""; });
  root.addEventListener("focusout", event => { const field = event.target as HTMLInputElement; if (field.matches("[data-memory-date][data-typed]") && field.isConnected) { keepToDay(field); paintLate(); } });
  root.addEventListener("change", event => {
    const field = event.target as HTMLInputElement, one = target(), shown = getShown();
    if (field.matches("[data-memory-date]:not([data-typed])")) keepToDay(field);
    const { memorySwitch, memoryArg } = field.dataset;
    if (memorySwitch === "incognito" || memorySwitch === "no_earlier") {
      const { round, session } = shown ?? {};
      if (session) void after(molisWorkRequest(conversationPath(session, "conversation"), { body: { ...round?.conversation, [memorySwitch]: field.checked } }));
    }
    if (memorySwitch === "always") void change({ memory_id: memoryArg!, action: "always", always: field.checked });
    if (memorySwitch === "ai_adds") editCard({ ai_adds: field.checked }, { ai_adds: !field.checked });
    if (memorySwitch === "card_always") editCard({ always: field.checked }, { always: !field.checked });
    if (memorySwitch === "reader" && one?.view === "card") void send<{ readers: MemoryCardReader[] }>("/card-readers", { card_id: one.id, reader: memoryArg, opens: field.checked })
      .then(({ readers }) => { if (getShown()?.target === one) { getShown()!.readers = readers; paint(); } }, error => { field.checked = !field.checked; window.molisToast?.(molisWorkRequest.text(error), { tone: "error" }); });
  });
  actions["save-again"] = name => {
    const field = root.querySelector<HTMLElement>(`[data-memory-edit="${name}"]`);
    if (field && kept(name)?.why !== undefined) finish(field, true);
  };
  root.addEventListener("keydown", event => {
    const field = (event.target as Element).closest<HTMLElement>("[data-memory-edit]");
    if (!field || composing(event)) return;
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); finish(field, true); field.blur(); }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); field.textContent = baseline(field.dataset.was ?? "", kept(field.dataset.memoryEdit!)); field.blur(); }
  });
  root.addEventListener("focusout", event => {
    const field = (event.target as Element).closest<HTMLElement>("[data-memory-edit]");
    // Drawn anew under the person's hands, it is not them leaving it.
    if (field?.isConnected) finish(field, false);
  });
  function finish(field: HTMLElement, submit: boolean) {
    const name = field.dataset.memoryEdit!, last = kept(name);
    const next = (field.textContent ?? "").trim(), was = baseline(field.dataset.was ?? "", last);
    if (next === was.trim()) {
      const discard = last?.why !== undefined;
      if (discard) unsaved.delete(writtenAt(target(), name));
      paintLate(discard);
      return;
    }
    if (!next && name !== "keeps" && name !== "open_when") { field.textContent = was; paintLate(); return; }
    // Blur precedes a click on Discard or Retry. Keep a failed draft until the person chooses.
    if (last?.why !== undefined && !submit) { last.text = next; paintLate(); return; }
    void save(name, next, was);
  }
}

/** The block beside the page (and beside any conversation): one memory, one card, one category, or what a conversation was given. */
export function mountMemorySide(root: HTMLElement): (target: SideTarget, along?: boolean) => void {
  let shown: Shown | undefined, turn = 0;
  const target = () => shown?.target;
  /** By where it was written: it is there again whenever that is opened, until the person saves it or lets it go. */
  const unsaved = new Map<string, Unsaved>(), writtenAt = (one: SideTarget | undefined, field: string) => `${one?.view} ${one && "id" in one ? one.id : ""} ${field}`;
  const kept = (field: string) => unsaved.get(writtenAt(target(), field));
  /** Somewhere else by now, the person is told what was not saved: their words are still where they wrote them. */
  const tellUnsaved = (left: SideTarget) => {
    for (const [at, one] of unsaved) if (one.why !== undefined && !one.told && at.startsWith(writtenAt(left, ""))) { one.told = true; window.molisToast?.(say("workbench.memory-page.not-saved", { why: one.why }), { tone: "error" }); }
  };

  /** An answer that arrives while something here is pressed is drawn once the press is over: drawn at once it would take the press away. */
  const settled = afterPress(target => root.contains(target));
  /** What is drawn now, and whether something newer waits for the person to leave the field they are in. */
  let drawn: SideTarget | undefined, behind = false;
  const paintLate = (anyway = false) => { if (anyway || behind) setTimeout(() => settled(paint)); };
  async function load(): Promise<void> {
    const mine = ++turn, at = shown;
    if (!at) return;
    const one = at.target;
    try {
      if (one.view === "one") {
        const path = "/items/" + encodeURIComponent(one.id), { item } = await read<{ item: MemoryItem }>(path);
        if (mine !== turn) return;
        at.item = item;
        store.receive(item);
        // Shown once they are known; not read just now, those that were stay.
        void read<{ names: MemoryNamed[] }>(path + "/names").then(({ names }) => { if (shown !== at || mine !== turn) return; at.names = names; settled(paint); }, () => undefined);
        const { revisions } = item.version > 1 ? await read<MemoryHistoryResponse>(path + "/history") : { revisions: [] };
        if (mine === turn) at.earlier = revisions.filter((one, index) => one.text && one.snapshot_available && one.text !== item.text && one.text !== revisions[index + 1]?.text).reverse().slice(0, 5);
      }
      if (one.view === "card") { const { readers } = await read<{ readers: MemoryCardReader[] }>("/card-readers?card=" + encodeURIComponent(one.id)); if (mine === turn) at.readers = readers; }
      if (one.view === "tidied") { const tidied = await read<MemoryTidied>("/tidied"); if (mine === turn) at.tidied = tidied; }
      if (one.view === "round") { const read = "none" in one ? { round: { used: new Map(), left: new Map(), noted: [], own: [] }, session: undefined } : "work_id" in one ? await readWork(one.work_id) : { round: await readSession(one.session), session: one.session }; if (mine === turn) Object.assign(at, read); }
      if (mine === turn) at.failure = undefined;
    } catch (error) { if (mine === turn) at.failure = error; }
    if (mine === turn) settled(paint);
  }

  function paint(): void {
    if (!shown) return;
    const held = root.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    // Someone is in a field here, writing or about to: their words, what they selected and where the caret stands are not drawn over.
    if (drawn === shown.target && held?.matches("[data-memory-edit], [data-memory-date][data-typed]")) { behind = true; return; }
    drawn = shown.target; behind = false;
    const { memoryAct, memoryArg, memorySwitch, memoryEdit, memoryTick } = held?.dataset ?? {};
    const opened = root.querySelector<HTMLDetailsElement>(".memory-setting[open]")?.dataset.setting;
    const same = shown.target.view === "one" && root.querySelector<HTMLElement>("[data-memory-one]")?.dataset.memoryOne === shown.target.id;
    const one = shown.target, row = one.view === "one" ? store.row(one.id) : undefined;
    const guide = row && !shown.erasing && !store.leaving(row.memory_id) && !isOver(row) && ownProject(row)
      ? act(say("workbench.memory-page.to-guidance"), "to-guidance", "", { variant: "ghost", icon: "edit" }) + (row.kind === "experience" || row.pattern ? act(say("workbench.memory-page.to-skill"), "to-skill", "", { variant: "ghost", icon: "sparkles" }) : "") : "";
    root.innerHTML = `<div class="memory-side__body">${refreshNotice()}${renderSideBody(shown, kept)}<div class="memory-actions memory-all">${act(say("workbench.memory-page.all"), "all", "", { variant: "ghost", icon: "note", attrs: { "data-work-surface-open": "memory" } })}${guide}</div></div>`;
    const places = root.querySelector<HTMLElement>("[data-memory-places]");
    if (places && row) places.replaceWith(spacesPicker({ value: row.spaces, projects: store.board!.projects, choose: spaces => {
      void change({ memory_id: row.memory_id, action: "spaces", spaces });
    } }));
    if (opened && same) {
      const next = root.querySelector<HTMLDetailsElement>(`[data-setting="${CSS.escape(opened)}"]`);
      if (next) next.open = true;
    }
    if (!held || held.isConnected) return;
    if (held.matches("summary")) {
      root.querySelector<HTMLElement>(`[data-setting="${CSS.escape(held.parentElement?.dataset.setting ?? "")}"] summary`)?.focus({ preventScroll: true });
      return;
    }
    const again = memoryEdit ? root.querySelector<HTMLElement>(`[data-memory-edit="${memoryEdit}"]`) : memoryTick ? root.querySelector<HTMLElement>(`[data-memory-tick="${CSS.escape(memoryTick)}"]`) : [...root.querySelectorAll<HTMLElement>("[data-memory-act], [data-memory-switch]")].find(node => node.dataset.memoryAct === memoryAct && node.dataset.memorySwitch === memorySwitch && node.dataset.memoryArg === memoryArg);
    (again ?? root).focus({ preventScroll: true });
  }

  /** The part of a card or category in front that this block changes. */
  const editCard = (fields: CardSettings, was: CardSettings) => { const one = target(); if (one?.view === "card" || one?.view === "category") void changeCards({ action: "edit", id: one.id, ...fields }, say("workbench.memory-page.saved"), { action: "edit", id: one.id, ...was }); };
  const guideInFront = (): MemoryCardGuide | undefined => { const one = target(), board = store.board; return !board || !one ? undefined : one.view === "card" ? cardsById(board).get(one.id)?.card : one.view === "category" ? board.categories.find(category => category.category_id === one.id) : undefined; };
  /** Something was asked for that changes more than one memory: what is shown is read again. */
  const after = async (request: Promise<unknown>, done?: string) => {
    try { await request; if (done) window.molisToast?.(done); } catch (error) { window.molisToast?.(molisWorkRequest.text(error), { tone: "error" }); }
    await Promise.all([store.load(), load()]);
  };
  const save = async (name: string, text: string, was: string) => {
    const at = shown, one = target(), written = writtenAt(one, name), mine: Unsaved = { text };
    if (!at || one?.view !== "one" && one?.view !== "card" && one?.view !== "category") return;
    // On its way, it is what the field says: the list still has the words from before.
    unsaved.set(written, mine);
    try {
      // Reworded by the person, it is theirs: upkeep leaves it alone from now on.
      if (one.view === "one") await applyChange({ memory_id: one.id, action: "update", text }, say("workbench.memory-page.yours-now"));
      else await applyCards({ action: "edit", id: one.id, [name]: text }, say("workbench.memory-page.saved"), { action: "edit", id: one.id, [name]: was });
      if (unsaved.get(written) === mine) {
        unsaved.delete(written);
        // Keep the caret in place when a save completes during another edit.
        const field = writtenAt(target(), name) === written ? root.querySelector<HTMLElement>(`[data-memory-edit="${name}"]`) : null;
        if (field) field.dataset.was = text;
      }
    } catch (error) {
      if (unsaved.get(written) !== mine) return;
      mine.why = molisWorkRequest.text(error);
      if (shown?.target !== one) tellUnsaved(one);
      void store.load();
    }
    if (shown === at) await load();
  };

  bindMemorySideEvents({ root, unsaved, getShown: () => shown, target, writtenAt, kept, load, paint, settled, paintLate, editCard, guideInFront, after, save });

  const show = (next: SideTarget, along = false) => {
    // The conversation it stands beside has gone on: read again where the person is looking.
    if (along && shown && JSON.stringify(shown.target) === JSON.stringify(next)) { void load(); return; }
    // The answer may be here before the press that leads away has ended.
    if (shown && JSON.stringify(shown.target) !== JSON.stringify(next)) tellUnsaved(shown.target);
    shown = { target: next }; paint(); root.scrollTop = 0; if (!store.reading && (!store.board || next.view === "one" && !store.row(next.id))) void store.load(); if (next.view !== "category") void load();
  };
  store.watch(() => {
    if (!shown) return;
    if (shown.target.view === "one") {
      const row = store.row(shown.target.id);
      // The press may finish before the next paint. Positions only belong to the text that was previewed.
      if (shown.erasing && row?.text !== shown.erasing.text) {
        shown.erasing = undefined;
        if (row) window.molisToast?.(say("workbench.memory-page.erase-changed"), { tone: "warning" });
      }
      if (shown.item && row?.text !== shown.item.text) void load();
    }
    settled(paint);
  });
  // What a conversation was given and what is noted from it changes while it is beside it.
  document.addEventListener("molis-work:memory-changed", event => { if (!ours(event) && shown && shown.target.view !== "category") void load(); });
  return show;
}
