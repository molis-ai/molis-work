import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiClientScope, UiFailureSteps, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml as esc, icon, listArg, renderAlert, renderBadge, renderButton, renderDirectoryButton, renderCard, renderEmpty, renderFrame, renderPopover, renderPreviewCard,
  renderStatusMark, renderTextarea, renderToggle, type MwButtonOptions } from "@molis-ai/molis-work-plugin-sdk/ui";
import { READ_WORD } from "../model.js";
import type { BriefChange, BriefProposal, BriefVersion, BriefVersionHead, Cite, Claim, NextMark, NextOption, SourceRow } from "../model.js";
import type { BriefView } from "../store.js";

export type { BriefChange, BriefVersionHead, BriefView, NextMark };

/** The common request lifetime plus the mounted page's event and timer ownership. */
export interface Scope extends UiClientScope {
  listen(target: EventTarget, name: string, callback: (event: Event) => void, capture?: boolean): () => void;
}

/** What the workbench hands the brief page's client. */
export type WorkBriefHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>,
  "bindDirectoryPage" | "root" | "mount" | "invokeAction" | "view" | "readRefusal" | "projectTitle" | "projectId" | "onRefresh" | "showToast" | "openBeside" | "surfaceFor" | "returns">
  & Partial<Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "onOpenRecord" | "confirm">> & {
  mountPluginClient(root: HTMLElement): Scope | null;
};

export interface BriefPageState {
  /** What the page shows: the issues written at set times, which it opens with, or one of the other briefs. */
  mode: "issues" | "brief";
  loading: boolean;
  /** Which brief is open (`null`: the partition's home brief; string: a topic brief or saved 111-2 copy). */
  briefId: string | null;
  /** The brief could not be read: says so, never shows an empty brief. */
  error: unknown;
  /** The current version with everything around it; `changes` compares it with the version before. */
  head: BriefView | null;
  headRead: number;
  history: Page<BriefVersionHead> | null;
  historyRead: number;
  historyLoading: boolean;
  /** An older version the person opened; null while the current one is on show. */
  old: BriefView | null;
  thenNow: "then" | "now";
  /** The open popover: "ver", or "cite:<claim>:<index>". */
  pop: string;
  /** Write results belong to one selection, even when the person returns to the same brief. */
  selection: number;
  /** An empty id adds a sentence. Existing sentences have nonempty ids. */
  editing: { id: string } | null;
  /** Each editor keeps its unanswered submissions while the person reads another sentence or version. */
  attempts: Map<string, Map<string | null, string>>;
  /** The edit on screen and the person's choice for it, by claim id. */
  picks: Map<string, { editId: string; changed: boolean; take?: "mine" | "theirs" }>;
  /** What the last refresh reported, until the page is left or refreshed again. */
  delta: { changed: boolean; version: number; changes: BriefChange[] } | null;
  busy: "" | "refresh" | "write" | "claim";
}

export interface BriefPage {
  host: WorkBriefHost;
  scope: Scope;
  root: HTMLElement;
  body: HTMLElement;
  state: BriefPageState;
  render(): void;
  /** A refresh may resume after the person finishes editing or a write has read back its result. */
  whenIdle(signal: AbortSignal): Promise<void>;
  /** One of Work Brief's own actions, refused or failed in the person's words. */
  call<O>(capability: string, input: unknown): Promise<O>;
  /** A short notice on the workbench's own toast; `failed` keeps it as an alert. */
  toast(message: string, failed?: boolean): void;
  /** A failure as the platform shows one: its words, its diagnostic ID and the next step it names that `steps` can take. */
  failure(error: unknown, steps?: UiFailureSteps): void;
  /** Reads the brief again: how a write whose outcome is not known is checked. */
  recheck?: () => Promise<unknown>;
  /** Runs work; a failure becomes a toast. */
  run(work: () => Promise<unknown>): void;
}

const uiText = globalThis.t;
/** A stored text reference (a source's name, a card's outcome) in the language shown: the page's own reader, so the page bundles none of its own. */
const said = globalThis.say;
const when = (iso: string | null | undefined) => (iso ? globalThis.format.date(iso, "datetime") : "");

const TURN_WORD = { blocked: "work-brief.turn.blocked", idle: "work-brief.turn.idle", moving: "work-brief.turn.moving", waiting: "work-brief.turn.waiting" } as const;
const NEXT_WORD = {
  done: "work-brief.next.state.done",
  failed: "work-brief.next.state.failed",
  handed: "work-brief.next.state.handed",
  later: "work-brief.next.state.later",
  running: "work-brief.next.state.running",
  stale: "work-brief.next.state.stale",
  unknown: "work-brief.next.state.unknown",
} as const;
const SECTION_WORD = {
  attention: "work-brief.sec.attention",
  changes: "work-brief.sec.changes",
  next: "work-brief.sec.next",
  now: "work-brief.sec.now",
  sources: "work-brief.sec.sources",
} as const;
const PRODUCER_WORD = { assistant: "work-brief.version.by.assistant", person: "work-brief.version.by.person", task: "work-brief.version.by.task" } as const;
const CLAIM_CHANGE_WORD = { added: "work-brief.change.claim.added", removed: "work-brief.change.claim.removed", reworded: "work-brief.change.claim.reworded" } as const;
const CITE_CHANGE_WORD = {
  added: "work-brief.change.cite.added",
  changed: "work-brief.change.cite.changed",
  gone: "work-brief.change.cite.gone",
  removed: "work-brief.change.cite.removed",
  unreadable: "work-brief.change.cite.unreadable",
} as const;
const ATTENTION_CHANGE_WORD = { added: "work-brief.change.attention.added", removed: "work-brief.change.attention.removed" } as const;

/** The platform's waiting line: it shows only past a short wait, so a quick read never flashes it. */
export const loadingLine = () => `<p class="mw-loading" role="status">${esc(uiText.text("work-brief.page.loading"))}</p>`;

/** A button that names what it does in `data-wb-act` (and `data-wb-value`). */
function actOptions(label: string, action: string, options: Omit<MwButtonOptions, "label"> & { value?: string } = {}): MwButtonOptions {
  const { value, attrs, ...rest } = options;
  return { variant: "secondary", size: "sm", ...rest, label, attrs: { ...attrs, "data-wb-act": action, ...(value === undefined ? {} : { "data-wb-value": value }) } };
}
const act = (label: string, action: string, options?: Omit<MwButtonOptions, "label"> & { value?: string }) => renderButton(actOptions(label, action, options));
const badge = (label: string, tone: "neutral" | "info" = "neutral") => renderBadge({ label, tone });
const popover = (body: string, end = false) => renderPopover({ preview: true, className: end ? "wb-pop wb-pop--end" : "wb-pop", body });

/** A row of choices, one pressed. */
const choices = (label: string, action: string, items: readonly { value: string; label: string }[], current: string) =>
  `<div class="mw-toggle-group" data-view-switch role="group" aria-label="${esc(label)}">${items.map(item => renderToggle({ label: item.label, pressed: item.value === current,
    attrs: { "data-wb-act": action, "data-wb-value": item.value } })).join("")}</div>`;

const section = (key: keyof typeof SECTION_WORD, body: string) =>
  `<section class="wb-sec" aria-labelledby="wb-${key}"><h3 class="wb-h" id="wb-${key}">${esc(uiText.text(SECTION_WORD[key]))}</h3>${body}</section>`;

const plainMark = (name: Parameters<typeof icon>[0]) => `<span class="mw-mark">${icon(name)}</span>`;

/**
 * Where an object of another plugin goes: the shell draws it there as its owner presents it (name, state, open), outside the page.
 * The page holds only the kind and the id.
 */
const slot = (place: "cite" | "attention" | "changed" | "next", subject: { kind: string; id: string }) =>
  `<div class="wb-slot" data-wb-slot="${place}" data-kind="${esc(subject.kind)}" data-id="${esc(subject.id)}"></div>`;

// One meaning per colour: grey at rest, mist blue moving, amber the person's turn, red cannot go on. Nothing else on the page is warm.
const TURN = { idle: { tone: "idle", state: "ready" }, moving: { tone: "progress", state: "unread" }, waiting: { tone: "attention", state: "answer" }, blocked: { tone: "blocked", state: "blocked" } } as const;

/** How a source read, or whose turn it is at when it read well. Unreadable and unauthorized never show as "fine" or as zero. */
function sourceMark(row: Pick<SourceRow, "read" | "turn">): string {
  if (row.read === "unreadable") return renderStatusMark({ label: uiText.text("work-brief.read.unreadable"), tone: "blocked", state: "unavailable" });
  if (row.read === "unauthorized") return renderStatusMark({ label: uiText.text("work-brief.read.unauthorized"), tone: "attention", state: "reauth" });
  if (row.read === "stale") return renderStatusMark({ label: uiText.text("work-brief.read.stale"), tone: "quiet", state: "stale" });
  if (row.read === "none" && row.turn === "idle") return renderStatusMark({ label: uiText.text("work-brief.read.none"), tone: "quiet", state: "idle" });
  return renderStatusMark({ label: uiText.text(TURN_WORD[row.turn]), ...TURN[row.turn] });
}

const NEXT = { later: { tone: "quiet", state: "paused" }, handed: { tone: "progress", state: "generating" }, running: { tone: "progress", state: "running" },
  done: { tone: "done", state: "done" }, failed: { tone: "blocked", state: "failed" }, stale: { tone: "quiet", state: "stale" },
  unknown: { tone: "attention", state: "unavailable" } } as const;
const nextMark = (state: NextMark["state"]) => renderStatusMark({ label: uiText.text(NEXT_WORD[state]), ...NEXT[state] });
/** A step whose drafted action was not available when the brief was saved: kept and shown, never run (WBR-03). */
const unavailableMark = () => renderStatusMark({ label: uiText.text("work-brief.next.unavailable"), tone: "quiet", state: "unavailable" });

/**
 * The brief as one page, read top to bottom (docs/design/work-brief-core, option A for all four parts): how each source reads, the
 * sentences with their bases after them, what waits for the person, what changed since the version before, the next steps.
 * Every object of another plugin is a place the shell fills (`slot`); the page shows only what the brief itself stored.
 */
const ownerNames = (version: BriefVersion | null) => new Map(version?.sources.map(row => [row.plugin_id, said.text(row.name)]));
const shownOf = (page: BriefPage): BriefView | null => page.state.old ?? page.state.head;

function versionHistory(page: BriefPage, shown: BriefVersion): string {
  const { history, historyLoading, busy } = page.state;
  if (!history) return historyLoading ? loadingLine() : act(uiText.text("work-brief.page.retry"), "versions-retry");
  const rows = history.items.length < 2 && !history.next_cursor ? `<p class="wb-pop-note">${esc(uiText.text("work-brief.version.none"))}</p>` : `<ul class="mw-items">${history.items.map(row =>
    `<li class="mw-item">${plainMark("history")}<span><strong>${esc(uiText.text("work-brief.version.label", { version: row.version }))}</strong><small>${esc(`${when(row.as_of)} · ${uiText.text(PRODUCER_WORD[row.produced_by.kind])}`)}</small></span><span class="mw-item__end">${
      row.fixed ? badge(uiText.text("work-brief.version.fixed")) : ""}${row.version === shown.version ? badge(uiText.text("work-brief.version.shown"), "info")
      : act(uiText.text("work-brief.version.open"), "version", { variant: "ghost", value: String(row.version), attrs: { "aria-label": uiText.text("work-brief.version.open-number", { version: row.version }) } })}</span></li>`).join("")}</ul>`;
  const more = history.next_cursor ? act(uiText.text("work-brief.version.earlier"), "versions-more", { disabled: historyLoading, attrs: { "data-wb-focus": "versions-more" } }) : "";
  const fix = shown.fixed ? "" : `<div class="wb-pop-foot"><p class="wb-pop-note">${esc(uiText.text("work-brief.version.fix-note"))}</p>${act(uiText.text("work-brief.version.fix"), "fix", { icon: "pin", value: String(shown.version), disabled: Boolean(busy) })}</div>`;
  return rows + more + fix;
}

function versionControl(page: BriefPage, view: BriefView): string {
  const shown = view.version!, open = page.state.pop === "ver", current = page.state.head!.brief!.current_version;
  const tag = shown.fixed ? uiText.text("work-brief.version.fixed") : shown.version === current ? uiText.text("work-brief.version.current") : "";
  const pop = open ? popover(versionHistory(page, shown), true) : "";
  return `<span class="wb-anchor">${act(`${uiText.text("work-brief.version.label", { version: shown.version })}${tag ? " · " + tag : ""}`, "pop", { icon: "history", value: "ver",
    attrs: { "aria-expanded": String(open), "aria-haspopup": "dialog", "data-wb-focus": "pop:ver" } })}${pop}</span>`;
}

function headerActions(page: BriefPage, view: BriefView | null): string {
  const refreshing = page.state.busy === "refresh";
  const refresh = view?.version || page.state.error
    ? act(refreshing ? uiText.text("work-brief.page.refreshing") : uiText.text("work-brief.page.refresh"), "refresh", { icon: "refresh", loading: refreshing, disabled: !view || Boolean(page.state.busy) })
    : "";
  return `<div class="wb-head-actions">${renderDirectoryButton()}${act(uiText.text("work-brief.issues.back"), "issues", { icon: "clock", variant: "ghost" })}${view?.version ? versionControl(page, view) : ""}${refresh}<span class="wb-help" data-help-slot></span></div>`;
}

function banner(page: BriefPage, view: BriefView): string {
  const { state } = page, shown = view.version!;
  if (state.old) {
    const toggle = choices(uiText.text("work-brief.old.then-now"), "then-now", [{ value: "then", label: uiText.text("work-brief.old.then") }, { value: "now", label: uiText.text("work-brief.old.now") }], state.thenNow);
    return `${renderAlert({ tone: "info", title: uiText.text("work-brief.old.title", { version: shown.version, time: when(shown.as_of) }), body: uiText.text(shown.fixed ? "work-brief.old.body-fixed" : "work-brief.old.body"),
      actions: [actOptions(uiText.text("work-brief.old.back"), "back")] })}<div class="wb-thennow">${toggle}</div>`;
  }
  if (view.proposal) {
    const count = view.proposal.conflicts.filter(conflict => !state.picks.get(conflict.claim_id)?.take).length;
    return renderAlert({ tone: count ? "warning" : "info", title: count ? uiText.text("work-brief.proposal.title", { count }) : uiText.text("work-brief.proposal.ready"),
      body: uiText.text("work-brief.proposal.body") });
  }
  if (state.delta) return renderAlert({ tone: "info", rise: true, title: uiText.text("work-brief.delta.title"),
    body: !state.delta.changed ? uiText.text("work-brief.delta.none")
      : state.delta.changes.length ? uiText.text("work-brief.delta.some", { count: state.delta.changes.length, version: state.delta.version })
      : uiText.text("work-brief.delta.saved", { version: state.delta.version }) });
  return "";
}

function sources(version: BriefVersion): string {
  if (!version.sources.length) return `<p class="wb-muted">${esc(uiText.text("work-brief.sources.none"))}</p>`;
  return `<ul class="wb-pulse">${version.sources.map(row => `<li><span class="wb-plug">${esc(said.text(row.name))}</span>${sourceMark(row)}${
    row.read === "stale" && row.read_at ? `<small class="wb-muted">${esc(uiText.text("work-brief.sources.read-at", { time: when(row.read_at) }))}</small>` : ""}</li>`).join("")}</ul>`;
}

/** The numbered marks after a sentence; an open one shows what the sentence stood on when the version was saved. */
function footnotes(page: BriefPage, claim: Claim, index: number, names: Map<string, string>): string {
  return claim.cites.map((cite, at) => {
    const key = `cite:${claim.claim_id}:${at}`, open = page.state.pop === key;
    return `<span class="wb-anchor"><button type="button" class="wb-fn" data-wb-act="pop" data-wb-value="${esc(key)}" data-wb-focus="pop:${esc(key)}" aria-expanded="${open}" aria-haspopup="dialog" aria-label="${
      esc(uiText.text("work-brief.cite.label", { index: `${index}.${at + 1}` }))}"${cite.gap ? " data-stale" : ""}>${index}.${at + 1}</button>${open ? citeCard(cite, names) : ""}</span>`;
  }).join("");
}

function citeCard(cite: Cite, names: Map<string, string>): string {
  // A basis this person cannot read now carries no title: only the gap is said, and "gone" is not "no permission".
  if (!cite.title) return popover(`<p class="wb-pop-note">${esc(uiText.text(cite.gap === "gone" ? "work-brief.cite.gone" : "work-brief.cite.unreadable"))}</p>`);
  const owner = names.get(cite.owner_plugin_id), time = when(cite.read_at);
  const body = owner ? uiText.text("work-brief.cite.from", { owner, time }) : uiText.text("work-brief.sources.read-at", { time });
  const gap = cite.gap === "gone" || cite.gap === "unreadable" ? `<p class="wb-pop-note">${esc(uiText.text(cite.gap === "gone" ? "work-brief.cite.gone" : "work-brief.cite.unreadable"))}</p>` : slot("cite", cite.subject);
  return popover(`${renderPreviewCard({ title: cite.title, body })}<div class="wb-pop-foot">${gap}</div>`);
}

function claimEditor(claim: Claim | null, pending: BriefPageState["busy"]): string {
  const busy = Boolean(pending), submitting = pending === "claim";
  const id = claim?.claim_id ?? "";
  return `<form class="wb-edit" data-wb-form="claim" data-wb-value="${esc(id)}">${renderTextarea({ name: "text", value: claim?.text ?? "", rows: 3,
    attrs: { "aria-label": uiText.text(claim ? "work-brief.claim.edit" : "work-brief.claim.add-placeholder"), required: true, readonly: submitting, "data-wb-focus": "editor" } })}<div class="wb-actions">${
    // Taking the sentence out stands apart; Cancel then the save, left to right (DESIGN.md「Irreversible or external action」).
    claim ? act(uiText.text("work-brief.claim.remove"), "remove-claim", { variant: "ghost", value: id, disabled: busy, className: "wb-actions__aside" }) : ""}${
    act(uiText.text("work-brief.claim.cancel"), "cancel-edit", { variant: "ghost", disabled: submitting })}${act(uiText.text("work-brief.claim.save"), "save-claim", { variant: "primary", type: "submit", disabled: busy })}</div></form>`;
}

function claimHtml(page: BriefPage, claim: Claim, index: number, names: Map<string, string>): string {
  const { state } = page, old = Boolean(state.old);
  if (!old && state.editing?.id === claim.claim_id) return `<li class="wb-claim" data-wb-key="${esc(claim.claim_id)}">${claimEditor(claim, state.busy)}</li>`;
  const conflict = !old && state.head?.proposal?.conflicts.find(entry => entry.claim_id === claim.claim_id);
  if (conflict) return `<li class="wb-claim" data-wb-key="${esc(claim.claim_id)}">${conflictBlock(page, conflict.claim_id, conflict.mine, conflict.theirs)}</li>`;
  const change = !old && state.delta?.changes.find(entry => (entry.kind === "claim" || entry.kind === "cite") && entry.claim_id === claim.claim_id);
  const gap = claim.cites.find(cite => cite.gap === "gone" || cite.gap === "unreadable")?.gap;
  const tags = [claim.supplied_by === "owner" ? badge(uiText.text("work-brief.claim.owner")) : "", claim.edited && claim.supplied_by !== "owner" ? badge(uiText.text("work-brief.claim.edited")) : "",
    // Amber is only the person's turn: a sentence without a basis, or with one that cannot be read now, is a quiet note on it.
    claim.no_basis ? badge(uiText.text("work-brief.claim.no-basis")) : "", gap ? badge(uiText.text("work-brief.claim.unreadable")) : "",
    change ? badge(uiText.text(change.kind === "claim" && change.change === "added" ? "work-brief.claim.added" : "work-brief.claim.changed"), "info") : ""].join("");
  let after = gap ? renderAlert({ tone: "info", role: null, title: uiText.text("work-brief.claim.gap.title"), body: uiText.text(gap === "gone" ? "work-brief.claim.gap.gone" : "work-brief.claim.gap.unreadable") }) : "";
  if (old && state.thenNow === "now") {
    const now = state.head?.version?.claims.find(entry => entry.claim_id === claim.claim_id);
    if (!now) after += `<p class="wb-now" data-craft-turn>${esc(uiText.text("work-brief.old.now-gone"))}</p>`;
    else if (now.text !== claim.text) after += `<p class="wb-now" data-craft-turn><strong>${esc(uiText.text("work-brief.old.now-is"))}</strong>${esc(now.text)}</p>`;
  }
  const edit = old || state.head?.proposal ? "" : act(uiText.text("work-brief.claim.edit-number", { index }), "edit-claim", { variant: "ghost", icon: "edit", disabled: Boolean(state.busy), iconOnly: true, value: claim.claim_id, className: "wb-claim__edit",
    attrs: { "data-wb-focus": `edit:${claim.claim_id}` } });
  return `<li class="wb-claim" data-wb-key="${esc(claim.claim_id)}"${change ? " data-craft-new" : ""}><div class="wb-claim__text">${tags}<span class="wb-words">${esc(claim.text)}</span>${footnotes(page, claim, index, names)}${edit}</div>${after}</li>`;
}

function conflictBlock(page: BriefPage, claimId: string, mine: string | null, theirs: string | null): string {
  const choice = page.state.picks.get(claimId), pick = choice?.take, removed = uiText.text("work-brief.proposal.removed");
  // A press that began on the old wording must not end on its replacement.
  const key = JSON.stringify([page.state.head?.proposal?.proposal_id, claimId, choice?.editId]);
  return `<div class="wb-conflict" data-wb-key="${esc(key)}"><p class="wb-conflict__title">${icon("circle-alert")}<span>${esc(uiText.text(choice?.changed ? "work-brief.proposal.changed" : "work-brief.proposal.conflict"))}</span></p>
    <div class="wb-conflict__pair">${renderPreviewCard({ title: uiText.text("work-brief.proposal.mine"), body: mine ?? removed })}${renderPreviewCard({ title: uiText.text("work-brief.proposal.theirs"), body: theirs ?? removed })}</div>
    <div class="wb-actions">${act(uiText.text("work-brief.proposal.keep"), "pick", { variant: pick === "mine" ? "primary" : "secondary", value: `mine:${claimId}`, disabled: Boolean(page.state.busy), attrs: { "aria-pressed": String(pick === "mine") } })}${
      act(uiText.text("work-brief.proposal.take"), "pick", { variant: pick === "theirs" ? "primary" : "secondary", value: `theirs:${claimId}`, disabled: Boolean(page.state.busy), attrs: { "aria-pressed": String(pick === "theirs") } })}</div></div>`;
}

/** Conflicts on sentences the current version no longer shows in place (a sentence the person added or took out), then the two ways to settle. */
function proposalFoot(page: BriefPage, proposal: BriefProposal, version: BriefVersion): string {
  const placed = new Set(version.claims.map(claim => claim.claim_id));
  const loose = proposal.conflicts.filter(conflict => !placed.has(conflict.claim_id)).map(conflict => conflictBlock(page, conflict.claim_id, conflict.mine, conflict.theirs)).join("");
  const ready = proposal.conflicts.every(conflict => page.state.picks.get(conflict.claim_id)?.take);
  return `${loose}<div class="wb-actions" data-wb-key="${esc(proposal.proposal_id)}">${act(uiText.text("work-brief.proposal.discard"), "discard", { variant: "ghost", disabled: Boolean(page.state.busy) })}${
    act(uiText.text("work-brief.proposal.apply"), "resolve", { variant: "primary", disabled: !ready || Boolean(page.state.busy) })}</div>`;
}

function claims(page: BriefPage, view: BriefView): string {
  const version = view.version!, names = ownerNames(version), { state } = page, old = Boolean(state.old);
  const list = version.claims.length ? `<ol class="wb-claims">${version.claims.map((claim, index) => claimHtml(page, claim, index + 1, names)).join("")}</ol>`
    : `<p class="wb-muted">${esc(uiText.text("work-brief.claim.none"))}</p>`;
  const read = version.sources.filter(row => row.read === "ok" || row.read === "none").length;
  const missing = version.sources.filter(row => row.read !== "ok" && row.read !== "none").map(row => said.text(row.name) + uiText.text("common.punctuation.in-parens", { value: uiText.text(READ_WORD[row.read]) }));
  const basis = `<p class="wb-basis">${icon("info")}<span>${esc(uiText.text("work-brief.basis.line", { count: read, time: when(version.as_of) }) + (missing.length ? " · " + uiText.text("work-brief.basis.missing", { names: listArg(missing) }) : ""))}</span></p>`;
  if (old) return list + basis;
  const proposal = view.proposal ? proposalFoot(page, view.proposal, version) : "";
  const own = view.proposal ? "" : state.editing?.id === "" ? claimEditor(null, state.busy)
    : `<div class="wb-actions">${act(uiText.text("work-brief.claim.add"), "edit-claim", { variant: "ghost", icon: "plus", disabled: Boolean(state.busy), attrs: { "data-wb-focus": "edit:" } })}${act(uiText.text("work-brief.claim.ask"), "ask", { variant: version.claims.length ? "ghost" : "secondary", icon: "sparkles" })}</div>`;
  return list + proposal + own + basis;
}

function attention(version: BriefVersion): string {
  if (!version.attention.length) return `<p class="wb-muted">${esc(uiText.text("work-brief.attention.none"))}</p>`;
  return `<ul class="wb-att">${version.attention.map(item => `<li><div class="wb-att__why">${sourceMark({ read: "ok", turn: item.blocked ? "blocked" : "waiting" })}<strong>${esc(item.why)}</strong></div>${
    slot("attention", item.subject)}</li>`).join("")}</ul>`;
}

function changeRow(change: BriefChange, version: BriefVersion): string {
  const sentence = (id: string) => version.claims.find(claim => claim.claim_id === id)?.text ?? "";
  if (change.kind === "source") {
    const parts = [change.subjects_added ? uiText.text("work-brief.change.added", { count: change.subjects_added }) : "", change.subjects_removed ? uiText.text("work-brief.change.removed", { count: change.subjects_removed }) : "",
      change.from !== change.to && change.to ? uiText.text(READ_WORD[change.to]) : "", !change.to ? uiText.text("work-brief.change.source-gone") : ""].filter(Boolean);
    return `<li class="mw-item">${plainMark("refresh")}<span><strong>${esc(said.text(change.name))}</strong><small>${esc(parts.join(" · ") || uiText.text("work-brief.change.summary"))}</small></span></li>`;
  }
  if (change.kind === "claim") return `<li class="mw-item">${plainMark(change.change === "added" ? "plus" : change.change === "removed" ? "x" : "edit")}<span><strong>${esc(uiText.text(CLAIM_CHANGE_WORD[change.change]))}</strong><small>${
    esc(sentence(change.claim_id))}</small></span></li>`;
  if (change.kind === "cite") return `<li class="mw-item wb-change">${plainMark("link")}<span><strong>${esc(uiText.text(CITE_CHANGE_WORD[change.change]))}</strong><small>${esc(sentence(change.claim_id))}</small></span>${
    change.change === "gone" || change.change === "unreadable" || change.change === "removed" ? "" : slot("changed", change.subject)}</li>`;
  return `<li class="mw-item wb-change">${plainMark(change.change === "added" ? "plus" : "x")}<span><strong>${esc(uiText.text(ATTENTION_CHANGE_WORD[change.change]))}</strong></span>${slot("changed", change.subject)}</li>`;
}

function changes(view: BriefView): string {
  const version = view.version!;
  if (version.base_version === null) return `<p class="wb-muted">${esc(uiText.text("work-brief.change.first"))}</p>`;
  if (!view.changes) return loadingLine();
  if (!view.changes.length) return `<p class="wb-muted">${esc(uiText.text("work-brief.change.none"))}</p>`;
  return `<ul class="mw-items">${view.changes.map(change => changeRow(change, version)).join("")}</ul>`;
}

function nextCard(page: BriefPage, option: NextOption, mark: NextMark | undefined, primary: boolean): string {
  if (option.source_unreadable) {
    return renderCard({ className: "wb-step", title: option.text, action: unavailableMark(),
      body: `<p class="wb-step__why">${esc(option.why)}</p><p class="wb-muted">${esc(uiText.text("work-brief.next.source-unreadable"))}</p>`,
      footer: act(uiText.text("work-brief.next.do"), "run-next", { value: option.option_id, disabled: true }) });
  }
  const busy = Boolean(page.state.busy), card = mark?.card ?? (option.act.kind === "card" ? option.act.card : null);
  const state = mark?.state, unavailable = option.act.kind === "unavailable";
  const kicker = option.act.kind === "card" ? uiText.text("work-brief.next.kicker", { provider: option.act.card.provider }) : unavailable ? uiText.text("work-brief.sec.next") : uiText.text("work-brief.next.kicker-assistant");
  const target = card?.target ? `<p class="wb-step__target">${esc(`${uiText.text("work-brief.next.on")} ${card.target.title}`)}</p>` : "";
  const outcome = state === "stale" ? uiText.text("work-brief.next.stale-note") : state === "unknown" ? uiText.text("work-brief.next.unknown-note") : (state === "done" || state === "failed") && card?.outcome ? said.text(card.outcome) : "";
  const body = `<p class="wb-step__why">${esc(option.why)}</p>${target}${option.subject && !card?.target ? slot("next", option.subject) : ""}${outcome ? `<p class="wb-muted">${esc(outcome)}</p>` : ""}${
    unavailable && !state ? `<p class="wb-muted">${esc(uiText.text("work-brief.next.unavailable-note"))}</p>` : ""}`;
  const run = option.act.kind === "card" ? act(uiText.text(state === "failed" ? "work-brief.next.retry" : "work-brief.next.do"), "run-next", { variant: primary ? "primary" : "secondary", value: option.option_id, disabled: busy, icon: state === "failed" ? "refresh" : undefined })
    : act(uiText.text("work-brief.next.hand"), "hand-next", { variant: primary ? "primary" : "secondary", icon: "sparkles", value: option.option_id, disabled: busy });
  const footer = !state ? act(uiText.text("work-brief.next.skip"), "skip-next", { variant: "ghost", value: option.option_id, disabled: busy }) + run
    : state === "failed" ? run : state === "later" || state === "handed" ? act(uiText.text("work-brief.next.undo"), "undo-next", { variant: "ghost", icon: "undo", value: option.option_id, disabled: busy })
    : state === "unknown" ? act(uiText.text("work-brief.next.clear"), "undo-next", { variant: "ghost", icon: "check", value: option.option_id, disabled: busy }) : "";
  return renderCard({ className: "wb-step", title: option.text, description: kicker, action: state ? nextMark(state) : unavailable ? unavailableMark() : "", body, footer: footer ? `<div class="wb-actions wb-actions--end">${footer}</div>` : undefined });
}

function next(page: BriefPage, view: BriefView): string {
  const version = view.version!;
  const currentIds = new Set(version.next.map(option => option.option_id));
  const interrupted = view.marks.filter(mark => mark.state === "unknown" && !currentIds.has(mark.option_id));
  if (!version.next.length && !interrupted.length) return `<p class="wb-muted">${esc(uiText.text("work-brief.next.none"))}</p>`;
  const marks = new Map(view.marks.map(mark => [mark.option_id, mark]));
  // One ink-blue button on a screen: the first step still open, and none while a proposal waits.
  const first = view.proposal ? undefined : version.next.find(option => !option.source_unreadable && !marks.has(option.option_id))?.option_id;
  const cards = version.next.map(option => nextCard(page, option, marks.get(option.option_id), option.option_id === first));
  for (const mark of interrupted) {
    const target = mark.card?.target;
    cards.push(renderCard({ className: "wb-step", title: mark.card?.title || uiText.text("work-brief.next.old"), description: uiText.text("work-brief.next.old-note"),
      action: nextMark("unknown"), body: target ? slot("next", target) : "", footer: act(uiText.text("work-brief.next.clear"), "undo-next",
        { variant: "ghost", icon: "check", value: mark.option_id, disabled: Boolean(page.state.busy) }) }));
  }
  return `<div class="wb-next">${cards.join("")}</div>`;
}

export function renderBrief(page: BriefPage): string {
  const { state, host } = page, view = shownOf(page);
  const title = uiText.text("work-brief.page.title"), project = host.projectTitle();
  if (state.error !== null) return renderFrame({ className: "wb-frame", title, description: project, action: headerActions(page, null),
    panel: renderAlert({ tone: "danger", role: "alert", title: uiText.text("work-brief.page.failed"), attrs: { "data-wb-failure": "" } }) });
  if (!view) return renderFrame({ className: "wb-frame", title, description: project, action: headerActions(page, null), panel: loadingLine() });
  if (!view.version) return renderFrame({ className: "wb-frame", title, description: project, action: headerActions(page, view),
    panel: renderEmpty({ icon: "note", title: uiText.text("work-brief.empty.title"), body: uiText.text("work-brief.empty.body"),
      action: `<div class="mw-empty__actions">${act(uiText.text(state.busy === "refresh" ? "work-brief.page.refreshing" : "work-brief.empty.refresh"), "refresh", { variant: "primary", size: "md", icon: "refresh", loading: state.busy === "refresh", disabled: Boolean(state.busy) })}${act(uiText.text("work-brief.empty.ask"), "ask", { size: "md", icon: "sparkles" })}</div>` }) });
  const version = view.version, old = Boolean(state.old);
  const body = `${banner(page, view)}${section("sources", sources(version))}${section("now", claims(page, view))}${
    old ? "" : section("attention", attention(version)) + section("changes", changes(view)) + section("next", next(page, view))}`;
  return renderFrame({ className: "wb-frame", title: view.brief?.title || title, description: `${project} · ${uiText.text("work-brief.page.as-of", { time: when(version.as_of) })}`, action: headerActions(page, view), panel: body });
}
