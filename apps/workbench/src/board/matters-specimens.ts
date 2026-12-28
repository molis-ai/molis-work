import { escapeHtml, renderButton, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  MATTERS_STYLES, renderMatterDay, renderMatterKin, renderMatterList, renderMatterRelation, renderMatterStart, renderMattersEmpty, renderMattersFailed, renderMattersHead, renderMattersLoading, renderMatterThings, renderPath, renderPathRail, renderPathStrip,
  type PathNowView, type PathView,
} from "@molis-ai/molis-work-app-workbench/board-parts";
import type { CatalogSay } from "@molis-ai/molis-work-design-board";

/**
 * The component board's 事项 section (batch 122): the line that is worked one thing at a time, the same line beside a page and over a narrow
 * one, the face that arranges everything, and the page with nothing in it. Drawn with the page's own markup from fixed samples; nothing is kept.
 */
export const MATTERS_SECTION_STYLES = `${MATTERS_STYLES}
.mw-catalog__specimen:has(.mw-matters-board){grid-column:1/-1}
.mw-matters-board{box-sizing:border-box;max-width:760px}
.mw-matters-board[data-narrow]{max-width:264px}`;

export function renderMattersSection(say: CatalogSay): string {
  const figure = (caption: string, body: string, narrow = false) => `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption><div class="mt-page mw-matters-board"${narrow ? " data-narrow" : ""}>${body}</div></figure>`;
  const source = { icon: "file" as const, plugin: say("workbench.catalog.matters.documents"), title: say("workbench.catalog.matters.guide") };
  const now: PathNowView = { key: "gate", state: "now", lead: t.text("workbench.matters.lead-decide"), why: t.text("workbench.matters.why-asked", { who: say("workbench.catalog.matters.editor") }), title: say("workbench.catalog.matters.ask-gate"), source, canPutOff: true,
    actions: renderButton({ variant: "primary", size: "sm", label: say("workbench.catalog.matters.adopt") }) + renderButton({ variant: "secondary", size: "sm", label: say("workbench.catalog.matters.keep") }), after: { lead: t.text("workbench.matters.after"), rows: [say("workbench.catalog.matters.goes-on")] } };
  const line: PathView = { earlier: [{ key: "e1", when: "09:12", title: say("workbench.catalog.matters.letter") }], earlierMore: false, settled: [{ key: "s1", title: say("workbench.catalog.matters.posted"), undo: true }], now,
    next: [{ key: "n1", title: say("workbench.catalog.matters.packages"), note: say("workbench.catalog.matters.developer") }, { key: "n2", title: say("workbench.catalog.matters.reminder") }], clear: "",
    ahead: [{ key: "a1", when: "12:00", title: say("workbench.catalog.matters.chase") }, { key: "a2", when: t.text("workbench.matters.when-done"), title: say("workbench.catalog.matters.form"), running: true }], resting: [], idle: [{ key: "i1", title: say("workbench.catalog.matters.dinner") }] };
  const row = (id: string, title: string, more: object = {}) => ({ id, title, gone: false, pinned: false, state: "" as const, note: "", meta: "", kind: "", open: false, ...more });
  const things = renderMatterThings("guide", [{ key: "t1", title: say("workbench.catalog.matters.guide"), plugin: say("workbench.catalog.matters.documents"), gone: false, removable: true }, { key: "t2", title: say("workbench.catalog.matters.letter"), plugin: say("workbench.catalog.matters.sources"), gone: false, removable: true }]);
  const small = (label: string, variant: "secondary" | "ghost" = "secondary") => renderButton({ variant, size: "sm", label }), guide = say("workbench.catalog.matters.guide"), form = say("workbench.catalog.matters.form"), letter = say("workbench.catalog.matters.letter");
  const asked = renderMatterRelation({ id: "r1", words: t.text("workbench.matters.rel-both-of", { name: form, other: guide, thing: letter }), open: true, why: [{ when: "10:02", text: t.text("workbench.matters.rel-ev-changed", { name: guide }) }, { when: "10:20", text: t.text("workbench.matters.rel-ev-changed", { name: form }) }],
    answers: small(t.text("workbench.matters.rel-other-first")) + small(t.text("workbench.matters.rel-this-first")) + small(t.text("workbench.matters.rel-no"), "ghost") });
  const kept = renderMatterRelation({ id: "r2", said: true, words: t.text("workbench.matters.rel-goes-after-of", { first: guide, then: form }), answers: small(t.text("workbench.matters.rel-unlink"), "ghost") });
  const inside = renderMatterThings("form", [{ key: "t1", title: form, plugin: say("workbench.catalog.matters.sources"), gone: false, removable: true }], renderMatterKin({ rows: [{ id: "guide", words: t.text("workbench.matters.waits-for", { name: guide }), kind: t.text("workbench.matters.rel-order-yours"), unlink: "r2" }],
    note: { words: t.text("workbench.matters.rel-off"), action: small(t.text("workbench.matters.rel-turn-on"), "ghost") } }));
  return `<section class="mw-catalog__section" id="matters" data-primitive="matters"><h2>${escapeHtml(say("workbench.catalog.matters.title"))}</h2><div class="mw-catalog__specimens">
    ${figure(say("workbench.catalog.matters.line"), renderMattersHead("line", "12-24", null) + renderPath(line))}
    ${figure(say("workbench.catalog.matters.clear"), renderPath({ ...line, now: undefined, next: [], clear: t.text("workbench.matters.clear-next", { when: "12:00", title: say("workbench.catalog.matters.chase") }), idle: [] }))}
    ${figure(say("workbench.catalog.matters.rail"), renderPathRail(line, false, "line"), true)}
    ${figure(say("workbench.catalog.matters.strip"), renderPathStrip(now, false))}
    ${figure(say("workbench.catalog.matters.all"), renderMattersHead("all", "12-24", t.text("workbench.matters.arrange")) + renderMatterList([
      { id: "now", name: t.text("workbench.mainline.group-now"), own: true, rows: [row("guide", say("workbench.catalog.matters.guide"), { state: "you", open: true, note: say("workbench.catalog.matters.ask-gate"), under: things }), row("form", say("workbench.catalog.matters.form"), { state: "running", note: say("workbench.catalog.matters.developer") })] },
      { id: "waiting", name: t.text("workbench.mainline.group-waiting"), own: true, rows: [row("chase", say("workbench.catalog.matters.chase"), { meta: "12:00" })] }], { count: 2, open: false, rows: [] }, { movable: true, adding: false }))}
    ${figure(say("workbench.catalog.matters.relation"), renderPath({ ...line, earlier: [], settled: [], next: [{ ...line.next[0]!, relation: asked }], ahead: [], idle: [] }))}
    ${figure(say("workbench.catalog.matters.relation-kept"), renderPath({ ...line, earlier: [], settled: [], now: undefined, next: [], kept: { key: "k", at: 0, relation: kept }, ahead: [{ key: "a3", when: t.text("workbench.matters.when-after"), title: form, note: t.text("workbench.matters.waits-for", { name: guide }), open: true, inside }], idle: [] }))}
    ${figure(say("workbench.catalog.matters.start"), renderMatterStart("dinner", [{ key: "todo", label: say("workbench.catalog.matters.as-todo"), icon: "check" }, { key: "event", label: say("workbench.catalog.matters.as-event"), icon: "calendar" }]) + renderMatterDay("dinner", "event", [{ date: "2026-12-24", label: t.text("workbench.matters.today") }, { date: "2026-12-25", label: t.text("workbench.matters.tomorrow") }], false))}
    ${figure(say("workbench.catalog.matters.empty"), renderMattersEmpty())}
    ${figure(say("workbench.catalog.matters.failed"), renderMattersFailed())}
    ${figure(say("workbench.catalog.matters.loading"), renderMattersLoading())}
  </div></section>`;
}
