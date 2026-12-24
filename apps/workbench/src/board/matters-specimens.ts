import { escapeHtml, renderButton, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  MATTERS_STYLES, renderMatterDay, renderMatterList, renderMatterStart, renderMattersEmpty, renderMattersFailed, renderMattersHead, renderMattersLoading, renderMatterThings, renderPath, renderPathRail, renderPathStrip,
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
  const words = (key: string) => say(`workbench.catalog.matters.${key}`);
  const figure = (caption: string, body: string, narrow = false) => `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(words(caption))}</figcaption><div class="mt-page mw-matters-board"${narrow ? " data-narrow" : ""}>${body}</div></figure>`;
  const source = { icon: "file" as const, plugin: words("documents"), title: words("guide") };
  const now: PathNowView = { key: "gate", state: "now", lead: t.text("workbench.matters.lead-decide"), why: t.text("workbench.matters.why-asked", { who: words("editor") }), title: words("ask-gate"), source, canPutOff: true,
    actions: renderButton({ variant: "primary", size: "sm", label: words("adopt") }) + renderButton({ variant: "secondary", size: "sm", label: words("keep") }), after: { lead: t.text("workbench.matters.after"), rows: [words("goes-on")] } };
  const line: PathView = { earlier: [{ key: "e1", when: "09:12", title: words("letter") }], earlierMore: false, settled: [{ key: "s1", title: words("posted"), undo: true }], now,
    next: [{ key: "n1", title: words("packages"), note: words("developer") }, { key: "n2", title: words("reminder") }], clear: "",
    ahead: [{ key: "a1", when: "12:00", title: words("chase") }, { key: "a2", when: t.text("workbench.matters.when-done"), title: words("form"), running: true }], resting: [], idle: [{ key: "i1", title: words("dinner") }] };
  const row = (id: string, more: object = {}) => ({ id, title: words(id), gone: false, pinned: false, state: "" as const, note: "", meta: "", kind: "", open: false, ...more });
  const things = renderMatterThings("guide", [{ key: "t1", title: words("guide"), plugin: words("documents"), gone: false, removable: true }, { key: "t2", title: words("letter"), plugin: words("sources"), gone: false, removable: true }]);
  return `<section class="mw-catalog__section" id="matters" data-primitive="matters"><h2>${escapeHtml(words("title"))}</h2><div class="mw-catalog__specimens">
    ${figure("line", renderMattersHead("line", "12-24", null) + renderPath(line))}
    ${figure("clear", renderPath({ ...line, now: undefined, next: [], clear: t.text("workbench.matters.clear-next", { when: "12:00", title: words("chase") }), idle: [] }))}
    ${figure("rail", renderPathRail(line, false, "line"), true)}
    ${figure("strip", renderPathStrip(now, false))}
    ${figure("all", renderMattersHead("all", "12-24", t.text("workbench.matters.arrange")) + renderMatterList([
      { id: "now", name: t.text("workbench.mainline.group-now"), own: true, rows: [row("guide", { state: "you", open: true, note: words("ask-gate"), under: things }), row("form", { state: "running", note: words("developer") })] },
      { id: "waiting", name: t.text("workbench.mainline.group-waiting"), own: true, rows: [row("chase", { meta: "12:00" })] }], { count: 2, open: false, rows: [] }, { movable: true, adding: false }))}
    ${figure("start", renderMatterStart("dinner", [{ key: "todo", label: words("as-todo"), icon: "check" }, { key: "event", label: words("as-event"), icon: "calendar" }]) + renderMatterDay("dinner", "event", [{ date: "2026-12-24", label: t.text("workbench.matters.today") }, { date: "2026-12-25", label: t.text("workbench.matters.tomorrow") }], false))}
    ${figure("empty", renderMattersEmpty())}
    ${figure("failed", renderMattersFailed())}
    ${figure("loading", renderMattersLoading())}
  </div></section>`;
}
