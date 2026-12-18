import { listArg, escapeHtml as esc, icon, renderAlert, renderBadge, renderCard, renderEmpty, renderFrame, renderPopover, renderPreviewCard, renderTextarea } from "@molis-ai/molis-work-plugin-sdk/ui";
import { act, actOptions, choices, loadingLine, nextMark, plainMark, section, said, slot, sourceMark, unavailableMark, when } from "./parts.js";
import type { BriefChange, BriefPage, BriefProposal, BriefVersion, BriefView, Cite, Claim, NextMark, NextOption } from "./types.js";

const PRODUCER_WORD = { assistant: "work-brief.version.by.assistant", person: "work-brief.version.by.person", task: "work-brief.version.by.task" } as const;
const READ_WORD = {
  none: "work-brief.read.none",
  ok: "work-brief.read.ok",
  stale: "work-brief.read.stale",
  unauthorized: "work-brief.read.unauthorized",
  unreadable: "work-brief.read.unreadable",
} as const;
const CLAIM_CHANGE_WORD = { added: "work-brief.change.claim.added", removed: "work-brief.change.claim.removed", reworded: "work-brief.change.claim.reworded" } as const;
const CITE_CHANGE_WORD = {
  added: "work-brief.change.cite.added",
  changed: "work-brief.change.cite.changed",
  gone: "work-brief.change.cite.gone",
  removed: "work-brief.change.cite.removed",
  unreadable: "work-brief.change.cite.unreadable",
} as const;
const ATTENTION_CHANGE_WORD = { added: "work-brief.change.attention.added", removed: "work-brief.change.attention.removed" } as const;

/**
 * The brief as one page, read top to bottom (docs/design/work-brief-core, option A for all four parts): how each source reads, the
 * sentences with their bases after them, what waits for the person, what changed since the version before, the next steps.
 * Every object of another plugin is a place the shell fills (`slot`); the page shows only what the brief itself stored.
 */

/** A source's name was kept as a reference, so it reads in the language shown now. */
const ownerNames = (version: BriefVersion | null) => new Map(version?.sources.map(row => [row.plugin_id, said.text(row.name)]));

/** The version shown: an older one the person opened, else the current one. */
const shownOf = (page: BriefPage): BriefView | null => page.state.old ?? page.state.head;

function versionHistory(page: BriefPage, shown: BriefVersion): string {
  const { history, historyLoading, busy } = page.state;
  if (!history) return historyLoading ? loadingLine() : act(globalThis.t.text("work-brief.page.retry"), "versions-retry");
  const rows = history.items.length < 2 && !history.next_cursor ? `<p class="wb-pop-note">${esc(globalThis.t.text("work-brief.version.none"))}</p>` : `<ul class="mw-items">${history.items.map(row =>
    `<li class="mw-item">${plainMark("history")}<span><strong>${esc(globalThis.t.text("work-brief.version.label", { version: row.version }))}</strong><small>${esc(`${when(row.as_of)} · ${globalThis.t.text(PRODUCER_WORD[row.produced_by.kind])}`)}</small></span><span class="mw-item__end">${
      row.fixed ? renderBadge({ label: globalThis.t.text("work-brief.version.fixed"), tone: "neutral" }) : ""}${row.version === shown.version ? renderBadge({ label: globalThis.t.text("work-brief.version.shown"), tone: "info" })
      : act(globalThis.t.text("work-brief.version.open"), "version", { variant: "ghost", value: String(row.version) })}</span></li>`).join("")}</ul>`;
  const more = history.next_cursor ? act(globalThis.t.text("work-brief.version.earlier"), "versions-more", { disabled: historyLoading, attrs: { "data-wb-focus": "versions-more" } }) : "";
  const fix = shown.fixed ? "" : `<div class="wb-pop-foot"><p class="wb-pop-note">${esc(globalThis.t.text("work-brief.version.fix-note"))}</p>${act(globalThis.t.text("work-brief.version.fix"), "fix", { icon: "pin", value: String(shown.version), disabled: Boolean(busy) })}</div>`;
  return rows + more + fix;
}

function versionControl(page: BriefPage, view: BriefView): string {
  const shown = view.version!, open = page.state.pop === "ver", current = page.state.head!.brief!.current_version;
  const tag = shown.fixed ? globalThis.t.text("work-brief.version.fixed") : shown.version === current ? globalThis.t.text("work-brief.version.current") : "";
  const pop = open ? renderPopover({ preview: true, className: "wb-pop wb-pop--end", body: versionHistory(page, shown) }) : "";
  return `<span class="wb-anchor">${act(`${globalThis.t.text("work-brief.version.label", { version: shown.version })}${tag ? " · " + tag : ""}`, "pop", { icon: "history", value: "ver",
    attrs: { "aria-expanded": String(open), "aria-haspopup": "dialog", "data-wb-focus": "pop:ver" } })}${pop}</span>`;
}

function headerActions(page: BriefPage, view: BriefView | null): string {
  const refreshing = page.state.busy === "refresh";
  return `<div class="wb-head-actions" data-help-slot>${view?.version ? versionControl(page, view) : ""}${
    act(refreshing ? globalThis.t.text("work-brief.page.refreshing") : globalThis.t.text("work-brief.page.refresh"), "refresh", { icon: "refresh", loading: refreshing, disabled: Boolean(page.state.busy) })}</div>`;
}

function banner(page: BriefPage, view: BriefView): string {
  const { state } = page, shown = view.version!;
  if (state.old) {
    const toggle = choices(globalThis.t.text("work-brief.old.then-now"), "then-now", [{ value: "then", label: globalThis.t.text("work-brief.old.then") }, { value: "now", label: globalThis.t.text("work-brief.old.now") }], state.thenNow);
    return `${renderAlert({ tone: "info", title: globalThis.t.text("work-brief.old.title", { version: shown.version, time: when(shown.as_of) }), body: globalThis.t.text(shown.fixed ? "work-brief.old.body-fixed" : "work-brief.old.body"),
      actions: [actOptions(globalThis.t.text("work-brief.old.back"), "back")] })}<div class="wb-thennow">${toggle}</div>`;
  }
  if (view.proposal) return renderAlert({ tone: "warning", title: globalThis.t.text("work-brief.proposal.title", { count: view.proposal.conflicts.length }), body: globalThis.t.text("work-brief.proposal.body") });
  if (state.delta) return renderAlert({ tone: "info", rise: true, title: globalThis.t.text("work-brief.delta.title"),
    body: state.delta.changed ? globalThis.t.text("work-brief.delta.some", { count: state.delta.changes.length, version: state.delta.version }) : globalThis.t.text("work-brief.delta.none") });
  return "";
}

function sources(version: BriefVersion): string {
  if (!version.sources.length) return `<p class="wb-muted">${esc(globalThis.t.text("work-brief.sources.none"))}</p>`;
  return `<ul class="wb-pulse">${version.sources.map(row => `<li><span class="wb-plug">${esc(said.text(row.name))}</span>${sourceMark(row)}${
    row.read === "stale" && row.read_at ? `<small class="wb-muted">${esc(globalThis.t.text("work-brief.sources.read-at", { time: when(row.read_at) }))}</small>` : ""}</li>`).join("")}</ul>`;
}

/** The numbered marks after a sentence; an open one shows what the sentence stood on when the version was saved. */
function footnotes(page: BriefPage, claim: Claim, index: number, names: Map<string, string>): string {
  return claim.cites.map((cite, at) => {
    const key = `cite:${claim.claim_id}:${at}`, open = page.state.pop === key;
    return `<span class="wb-anchor"><button type="button" class="wb-fn" data-wb-act="pop" data-wb-value="${esc(key)}" data-wb-focus="pop:${esc(key)}" aria-expanded="${open}" aria-haspopup="dialog" aria-label="${
      esc(globalThis.t.text("work-brief.cite.label", { index: `${index}.${at + 1}` }))}"${cite.gap ? " data-stale" : ""}>${index}.${at + 1}</button>${open ? citeCard(cite, names) : ""}</span>`;
  }).join("");
}

function citeCard(cite: Cite, names: Map<string, string>): string {
  // A basis this person cannot read now carries no title: only the gap is said, and "gone" is not "no permission".
  if (!cite.title) return renderPopover({ preview: true, className: "wb-pop", body: `<p class="wb-pop-note">${esc(globalThis.t.text(cite.gap === "gone" ? "work-brief.cite.gone" : "work-brief.cite.unreadable"))}</p>` });
  const owner = names.get(cite.owner_plugin_id) ?? cite.owner_plugin_id;
  const gap = cite.gap === "gone" || cite.gap === "unreadable" ? `<p class="wb-pop-note">${esc(globalThis.t.text(cite.gap === "gone" ? "work-brief.cite.gone" : "work-brief.cite.unreadable"))}</p>` : slot("cite", cite.subject);
  return renderPopover({ preview: true, className: "wb-pop", body: `${renderPreviewCard({ title: cite.title, body: globalThis.t.text("work-brief.cite.from", { owner, time: when(cite.read_at) }) })}<div class="wb-pop-foot">${gap}</div>` });
}

function claimEditor(claim: Claim | null, busy: boolean): string {
  const id = claim?.claim_id ?? "+";
  return `<form class="wb-edit" data-wb-form="claim" data-wb-value="${esc(id)}">${renderTextarea({ name: "text", value: claim?.text ?? "", rows: 3,
    attrs: { "aria-label": globalThis.t.text(claim ? "work-brief.claim.edit" : "work-brief.claim.add-placeholder"), required: true, "data-wb-focus": "editor" } })}<div class="wb-actions">${
    // Taking the sentence out stands apart; Cancel then the save, left to right (DESIGN.md「Irreversible or external action」).
    claim ? act(globalThis.t.text("work-brief.claim.remove"), "remove-claim", { variant: "ghost", value: id, disabled: busy, className: "wb-actions__aside" }) : ""}${
    act(globalThis.t.text("work-brief.claim.cancel"), "cancel-edit", { variant: "ghost" })}${act(globalThis.t.text("work-brief.claim.save"), "save-claim", { variant: "primary", type: "submit", disabled: busy })}</div></form>`;
}

function claimHtml(page: BriefPage, claim: Claim, index: number, names: Map<string, string>): string {
  const { state } = page, old = Boolean(state.old);
  if (!old && state.editing === claim.claim_id) return `<li class="wb-claim">${claimEditor(claim, Boolean(state.busy))}</li>`;
  const conflict = !old && state.head?.proposal?.conflicts.find(entry => entry.claim_id === claim.claim_id);
  if (conflict) return `<li class="wb-claim">${conflictBlock(page, conflict.claim_id, conflict.mine, conflict.theirs)}</li>`;
  const change = !old && state.delta?.changes.find(entry => (entry.kind === "claim" || entry.kind === "cite") && entry.claim_id === claim.claim_id);
  const gap = claim.cites.find(cite => cite.gap === "gone" || cite.gap === "unreadable")?.gap;
  const tags = [claim.supplied_by === "owner" ? renderBadge({ label: globalThis.t.text("work-brief.claim.owner"), tone: "neutral" }) : "", claim.edited && claim.supplied_by !== "owner" ? renderBadge({ label: globalThis.t.text("work-brief.claim.edited"), tone: "neutral" }) : "",
    // Amber is only the person's turn: a sentence without a basis, or with one that cannot be read now, is a quiet note on it.
    claim.no_basis ? renderBadge({ label: globalThis.t.text("work-brief.claim.no-basis"), tone: "neutral" }) : "", gap ? renderBadge({ label: globalThis.t.text("work-brief.claim.unreadable"), tone: "neutral" }) : "",
    change ? renderBadge({ label: globalThis.t.text(change.kind === "claim" && change.change === "added" ? "work-brief.claim.added" : "work-brief.claim.changed"), tone: "info" }) : ""].join("");
  let after = gap ? renderAlert({ tone: "info", role: null, title: globalThis.t.text("work-brief.claim.gap.title"), body: globalThis.t.text(gap === "gone" ? "work-brief.claim.gap.gone" : "work-brief.claim.gap.unreadable") }) : "";
  if (old && state.thenNow === "now") {
    const now = state.head?.version?.claims.find(entry => entry.claim_id === claim.claim_id);
    if (!now) after += `<p class="wb-now" data-craft-turn>${esc(globalThis.t.text("work-brief.old.now-gone"))}</p>`;
    else if (now.text !== claim.text) after += `<p class="wb-now" data-craft-turn><strong>${esc(globalThis.t.text("work-brief.old.now-is"))}</strong>${esc(now.text)}</p>`;
  }
  const edit = old || state.head?.proposal ? "" : act(globalThis.t.text("work-brief.claim.edit"), "edit-claim", { variant: "ghost", icon: "edit", iconOnly: true, value: claim.claim_id, className: "wb-claim__edit",
    attrs: { "data-wb-focus": `edit:${claim.claim_id}` } });
  return `<li class="wb-claim"${change ? " data-craft-new" : ""}><div class="wb-claim__text">${tags}${esc(claim.text)}${footnotes(page, claim, index, names)}${edit}</div>${after}</li>`;
}

function conflictBlock(page: BriefPage, claimId: string, mine: string | null, theirs: string | null): string {
  const pick = page.state.picks[claimId], removed = globalThis.t.text("work-brief.proposal.removed");
  return `<div class="wb-conflict"><p class="wb-conflict__title">${icon("circle-alert")}<span>${esc(globalThis.t.text("work-brief.proposal.conflict"))}</span></p>
    <div class="wb-conflict__pair">${renderPreviewCard({ title: globalThis.t.text("work-brief.proposal.mine"), body: mine ?? removed })}${renderPreviewCard({ title: globalThis.t.text("work-brief.proposal.theirs"), body: theirs ?? removed })}</div>
    <div class="wb-actions">${act(globalThis.t.text("work-brief.proposal.keep"), "pick", { variant: pick === "mine" ? "primary" : "secondary", value: `mine:${claimId}`, attrs: { "aria-pressed": String(pick === "mine") } })}${
      act(globalThis.t.text("work-brief.proposal.take"), "pick", { variant: pick === "theirs" ? "primary" : "secondary", value: `theirs:${claimId}`, attrs: { "aria-pressed": String(pick === "theirs") } })}</div></div>`;
}

/** Conflicts on sentences the current version no longer shows in place (a sentence the person added or took out), then the two ways to settle. */
function proposalFoot(page: BriefPage, proposal: BriefProposal, version: BriefVersion): string {
  const placed = new Set(version.claims.map(claim => claim.claim_id));
  const loose = proposal.conflicts.filter(conflict => !placed.has(conflict.claim_id)).map(conflict => conflictBlock(page, conflict.claim_id, conflict.mine, conflict.theirs)).join("");
  const ready = proposal.conflicts.every(conflict => page.state.picks[conflict.claim_id]);
  return `${loose}<div class="wb-actions">${act(globalThis.t.text("work-brief.proposal.discard"), "discard", { variant: "ghost", disabled: Boolean(page.state.busy) })}${
    act(globalThis.t.text("work-brief.proposal.apply"), "resolve", { variant: "primary", disabled: !ready || Boolean(page.state.busy) })}</div>`;
}

function claims(page: BriefPage, view: BriefView): string {
  const version = view.version!, names = ownerNames(version), { state } = page, old = Boolean(state.old);
  const list = version.claims.length ? `<ol class="wb-claims">${version.claims.map((claim, index) => claimHtml(page, claim, index + 1, names)).join("")}</ol>`
    : `<p class="wb-muted">${esc(globalThis.t.text("work-brief.claim.none"))}</p>`;
  const read = version.sources.filter(row => row.read === "ok" || row.read === "none").length;
  const missing = version.sources.filter(row => row.read !== "ok" && row.read !== "none").map(row => said.text(row.name) + globalThis.t.text("common.punctuation.in-parens", { value: globalThis.t.text(READ_WORD[row.read]) }));
  const basis = `<p class="wb-basis">${icon("info")}<span>${esc(globalThis.t.text("work-brief.basis.line", { count: read, time: when(version.as_of) }) + (missing.length ? " · " + globalThis.t.text("work-brief.basis.missing", { names: listArg(missing) }) : ""))}</span></p>`;
  if (old) return list + basis;
  const proposal = view.proposal ? proposalFoot(page, view.proposal, version) : "";
  const own = view.proposal ? "" : state.editing === "+" ? claimEditor(null, Boolean(state.busy))
    : `<div class="wb-actions">${act(globalThis.t.text("work-brief.claim.add"), "edit-claim", { variant: "ghost", icon: "plus", value: "+", attrs: { "data-wb-focus": "edit:+" } })}${act(globalThis.t.text("work-brief.claim.ask"), "ask", { variant: version.claims.length ? "ghost" : "secondary", icon: "sparkles" })}</div>`;
  return list + proposal + own + basis;
}

function attention(version: BriefVersion): string {
  if (!version.attention.length) return `<p class="wb-muted">${esc(globalThis.t.text("work-brief.attention.none"))}</p>`;
  return `<ul class="wb-att">${version.attention.map(item => `<li><div class="wb-att__why">${item.blocked ? sourceMark({ read: "ok", turn: "blocked" }) : sourceMark({ read: "ok", turn: "waiting" })}<strong>${esc(item.why)}</strong></div>${
    slot("attention", item.subject)}</li>`).join("")}</ul>`;
}

function changeRow(change: BriefChange, version: BriefVersion): string {
  const sentence = (id: string) => version.claims.find(claim => claim.claim_id === id)?.text ?? "";
  if (change.kind === "source") {
    const parts = [change.subjects_added ? globalThis.t.text("work-brief.change.added", { count: change.subjects_added }) : "", change.subjects_removed ? globalThis.t.text("work-brief.change.removed", { count: change.subjects_removed }) : "",
      change.from !== change.to && change.to ? globalThis.t.text(READ_WORD[change.to]) : "", !change.to ? globalThis.t.text("work-brief.change.source-gone") : ""].filter(Boolean);
    return `<li class="mw-item">${plainMark("refresh")}<span><strong>${esc(said.text(change.name))}</strong><small>${esc(parts.join(" · ") || globalThis.t.text("work-brief.change.summary"))}</small></span></li>`;
  }
  if (change.kind === "claim") return `<li class="mw-item">${plainMark(change.change === "added" ? "plus" : change.change === "removed" ? "x" : "edit")}<span><strong>${esc(globalThis.t.text(CLAIM_CHANGE_WORD[change.change]))}</strong><small>${
    esc(sentence(change.claim_id))}</small></span></li>`;
  if (change.kind === "cite") return `<li class="mw-item wb-change">${plainMark("link")}<span><strong>${esc(globalThis.t.text(CITE_CHANGE_WORD[change.change]))}</strong><small>${esc(sentence(change.claim_id))}</small></span>${
    change.change === "gone" || change.change === "unreadable" || change.change === "removed" ? "" : slot("changed", change.subject)}</li>`;
  return `<li class="mw-item wb-change">${plainMark(change.change === "added" ? "plus" : "check")}<span><strong>${esc(globalThis.t.text(ATTENTION_CHANGE_WORD[change.change]))}</strong></span>${slot("changed", change.subject)}</li>`;
}

function changes(view: BriefView): string {
  const version = view.version!;
  if (version.base_version === null) return `<p class="wb-muted">${esc(globalThis.t.text("work-brief.change.first"))}</p>`;
  if (!view.changes) return loadingLine();
  if (!view.changes.length) return `<p class="wb-muted">${esc(globalThis.t.text("work-brief.change.none"))}</p>`;
  return `<ul class="mw-items">${view.changes.map(change => changeRow(change, version)).join("")}</ul>`;
}

function nextCard(page: BriefPage, option: NextOption, mark: NextMark | undefined, primary: boolean): string {
  const busy = Boolean(page.state.busy), card = mark?.card ?? (option.act.kind === "card" ? option.act.card : null);
  const state = mark?.state;
  const unavailable = option.act.kind === "unavailable";
  const kicker = option.act.kind === "card" ? globalThis.t.text("work-brief.next.kicker", { provider: option.act.card.provider }) : unavailable ? globalThis.t.text("work-brief.sec.next") : globalThis.t.text("work-brief.next.kicker-assistant");
  const target = card?.target ? `<p class="wb-step__target">${esc(`${globalThis.t.text("work-brief.next.on")} ${card.target.title}`)}</p>` : "";
  const outcome = state === "stale" ? globalThis.t.text("work-brief.next.stale-note") : state === "unknown" ? globalThis.t.text("work-brief.next.unknown-note") : (state === "done" || state === "failed") && card?.outcome ? said.text(card.outcome) : "";
  const body = `<p class="wb-step__why">${esc(option.why)}</p>${target}${option.subject && !card?.target ? slot("next", option.subject) : ""}${outcome ? `<p class="wb-muted">${esc(outcome)}</p>` : ""}${
    unavailable && !state ? `<p class="wb-muted">${esc(globalThis.t.text("work-brief.next.unavailable-note"))}</p>` : ""}`;
  const run = option.act.kind === "card" ? act(globalThis.t.text(state === "failed" ? "work-brief.next.retry" : "work-brief.next.do"), "run-next", { variant: primary ? "primary" : "secondary", value: option.option_id, disabled: busy, icon: state === "failed" ? "refresh" : undefined })
    : act(globalThis.t.text("work-brief.next.hand"), "hand-next", { variant: primary ? "primary" : "secondary", icon: "sparkles", value: option.option_id, disabled: busy });
  const footer = !state ? act(globalThis.t.text("work-brief.next.skip"), "skip-next", { variant: "ghost", value: option.option_id, disabled: busy }) + run
    : state === "failed" ? run : state === "later" || state === "handed" ? act(globalThis.t.text("work-brief.next.undo"), "undo-next", { variant: "ghost", icon: "undo", value: option.option_id, disabled: busy })
    : state === "unknown" ? act(globalThis.t.text("work-brief.next.clear"), "undo-next", { variant: "ghost", icon: "check", value: option.option_id, disabled: busy }) : "";
  return renderCard({ className: "wb-step", title: option.text, description: kicker, action: state ? nextMark(state) : unavailable ? unavailableMark() : "", body, footer: footer ? `<div class="wb-actions wb-actions--end">${footer}</div>` : undefined });
}

function next(page: BriefPage, view: BriefView): string {
  const version = view.version!;
  const currentIds = new Set(version.next.map(option => option.option_id));
  const interrupted = view.marks.filter(mark => mark.state === "unknown" && !currentIds.has(mark.option_id));
  if (!version.next.length && !interrupted.length) return `<p class="wb-muted">${esc(globalThis.t.text("work-brief.next.none"))}</p>`;
  const marks = new Map(view.marks.map(mark => [mark.option_id, mark]));
  // One ink-blue button on a screen: the first step still open, and none while a proposal waits.
  const first = view.proposal ? undefined : version.next.find(option => !marks.has(option.option_id))?.option_id;
  const cards = version.next.map(option => nextCard(page, option, marks.get(option.option_id), option.option_id === first));
  for (const mark of interrupted) {
    const target = mark.card?.target;
    cards.push(renderCard({ className: "wb-step", title: mark.card?.title || globalThis.t.text("work-brief.next.old"), description: globalThis.t.text("work-brief.next.old-note"),
      action: nextMark("unknown"), body: target ? slot("next", target) : "", footer: act(globalThis.t.text("work-brief.next.clear"), "undo-next",
        { variant: "ghost", icon: "check", value: mark.option_id, disabled: Boolean(page.state.busy) }) }));
  }
  return `<div class="wb-next">${cards.join("")}</div>`;
}

export function renderBrief(page: BriefPage): string {
  const { state, host } = page, view = shownOf(page);
  const title = globalThis.t.text("work-brief.page.title"), project = host.projectTitle();
  if (state.error !== null) return renderFrame({ className: "wb-frame", title, description: project, action: headerActions(page, null),
    panel: renderAlert({ tone: "danger", role: "alert", title: globalThis.t.text("work-brief.page.failed"), attrs: { "data-wb-failure": "" } }) });
  if (!view) return renderFrame({ className: "wb-frame", title, description: project, action: headerActions(page, null), panel: loadingLine() });
  if (!view.version) return renderFrame({ className: "wb-frame", title, description: project, action: headerActions(page, view),
    panel: renderEmpty({ icon: "note", title: globalThis.t.text("work-brief.empty.title"), body: globalThis.t.text("work-brief.empty.body"),
      action: `<div class="mw-empty__actions">${act(globalThis.t.text("work-brief.empty.refresh"), "refresh", { variant: "primary", size: "md", icon: "refresh", disabled: Boolean(state.busy) })}${act(globalThis.t.text("work-brief.empty.ask"), "ask", { size: "md", icon: "sparkles" })}</div>` }) });
  const version = view.version, old = Boolean(state.old);
  const body = `${banner(page, view)}${section("sources", sources(version))}${section("now", claims(page, view))}${
    old ? "" : section("attention", attention(version)) + section("changes", changes(view)) + section("next", next(page, view))}`;
  return renderFrame({ className: "wb-frame", title: view.brief?.title || title, description: `${project} · ${globalThis.t.text("work-brief.page.as-of", { time: when(version.as_of) })}`, action: headerActions(page, view), panel: body });
}
