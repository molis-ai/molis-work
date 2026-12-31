import { escapeHtml, listArg, renderButton, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  MATTERS_STYLES, renderAwayFoot, renderAwayGroups, renderAwayScene, renderMatterCard, renderMatterCheck, renderMatterDay, renderMatterKin, renderMatterList, renderMatterScene, renderMatterStart, renderMattersEmpty, renderMattersFailed, renderMattersHead, renderMattersLoading, renderMatterThings, renderPath, renderPathRail, renderPathStrip, renderSceneChoice,
  type MatterLinkView, type PathNowView, type PathView,
} from "@molis-ai/molis-work-app-workbench/board-parts";
import type { CatalogSay } from "@molis-ai/molis-work-design-board";

/**
 * The component board's 事项 section (batch 122): the line that is worked one thing at a time, the same line beside a page and over a narrow
 * one, the face that arranges everything, and the page with nothing in it. Drawn with the page's own markup from fixed samples; nothing is kept.
 */
export const MATTERS_SECTION_STYLES = `${MATTERS_STYLES}
.mw-catalog__specimen:has(.mw-matters-board){grid-column:1/-1}
.mw-matters-board{position:relative;box-sizing:border-box;max-width:760px}
.mw-matters-board[data-narrow]{max-width:264px}
.mw-matters-board>.mt-scene{position:static;padding:8px 0}.mw-matters-board .mt-scene-says>div{visibility:visible;opacity:1}`;

export function renderMattersSection(say: CatalogSay): string {
  const figure = (caption: string, body: string, narrow = false) => `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption><div class="mt-page mw-matters-board"${narrow ? " data-narrow" : ""}>${body}</div></figure>`;
  const source = { icon: "file" as const, plugin: say("workbench.catalog.matters.documents"), title: say("workbench.catalog.matters.guide") };
  const now: PathNowView = { key: "gate", state: "now", lead: t.text("workbench.matters.lead-decide"), why: t.text("workbench.matters.why-asked", { who: say("workbench.catalog.matters.editor") }), title: say("workbench.catalog.matters.ask-gate"), source, canPutOff: true,
    actions: renderButton({ variant: "primary", size: "sm", label: say("workbench.catalog.matters.adopt") }) + renderButton({ variant: "secondary", size: "sm", label: say("workbench.catalog.matters.keep") }), after: { lead: t.text("workbench.matters.after"), rows: [say("workbench.catalog.matters.goes-on")] } };
  const line: PathView = { earlier: [{ key: "e1", when: "09:12", title: say("workbench.catalog.matters.letter") }], earlierMore: false, settled: [{ key: "s1", title: say("workbench.catalog.matters.posted"), undo: true }], now,
    next: [{ key: "n1", title: say("workbench.catalog.matters.packages"), note: say("workbench.catalog.matters.developer") }, { key: "n2", title: say("workbench.catalog.matters.reminder") }], clear: "",
    ahead: [{ key: "a1", when: "12:00", title: say("workbench.catalog.matters.chase") }, { key: "a2", when: t.text("workbench.matters.when-done"), title: say("workbench.catalog.matters.form"), running: true }], resting: [{ key: "r1", title: say("workbench.catalog.matters.ask-gate"), left: true }], idle: [{ key: "i1", title: say("workbench.catalog.matters.dinner") }] };
  const row = (id: string, title: string, more: object = {}) => ({ id, title, gone: false, pinned: false, state: "" as const, note: "", meta: "", kind: "", open: false, ...more });
  const things = renderMatterThings("guide", [{ key: "t1", title: say("workbench.catalog.matters.guide"), plugin: say("workbench.catalog.matters.documents"), gone: false, removable: true }, { key: "t2", title: say("workbench.catalog.matters.letter"), plugin: say("workbench.catalog.matters.sources"), gone: false, removable: true }]);
  const small = (label: string) => renderButton({ variant: "ghost", size: "sm", label }), guide = say("workbench.catalog.matters.guide"), form = say("workbench.catalog.matters.form"), letter = say("workbench.catalog.matters.letter");
  const SLOT = "\u0000", [before = "", after = ""] = t.text("workbench.matters.link-both", { thing: SLOT }).split(SLOT), link: MatterLinkView = { id: "r1", words: [before, letter, after] };
  const linked: PathView = { ...line, earlier: [], settled: [], now: { ...now, pair: "first", matter_id: "guide", link }, next: [{ ...line.next[0]!, note: "", of: form, pair: "later", matter_id: "form", link }], ahead: [], idle: [] };
  const scene = renderMatterScene({ label: "", names: [{ id: "guide", name: guide, mark: t.text("workbench.matters.link-changed", { when: "10:02" }), on: true }, { id: "form", name: form, mark: t.text("workbench.matters.link-changed", { when: "10:20" }), on: false }],
    caption: t.text("workbench.matters.link-title-both"), thing: letter, says: [{ id: "", lines: [t.text("workbench.matters.link-by-talk", { talk: say("workbench.catalog.matters.ask-gate") }), t.text("workbench.matters.link-choose", { name: guide, other: form })] }],
    actions: renderButton({ variant: "primary", size: "sm", label: t.text("workbench.matters.link-first", { name: guide }) }) + renderSceneChoice("pass", t.text("workbench.matters.link-no-order")) });
  const words = say("workbench.catalog.matters.differ"), found: PathView = { ...linked, now: { ...linked.now!, link: { id: "r3", suggested: true, words: ["", "", words] } }, next: linked.next.map(one => ({ ...one, link: { id: "r3", suggested: true, words: ["", "", words] } })) };
  const reads = renderMatterScene({ label: "", names: [{ id: "guide", name: guide, mark: t.text("workbench.matters.read-in", { thing: letter }), on: true }, { id: "form", name: form, mark: t.text("workbench.matters.read-in", { thing: form }), on: false }], caption: t.text("workbench.matters.read-why", { words }),
    reads: [{ id: "guide", quote: say("workbench.catalog.matters.quote-opens"), mark: "18:30" }, { id: "form", quote: say("workbench.catalog.matters.quote-enters"), mark: "18:00" }], says: [{ id: "", lines: [t.text("workbench.matters.read-goes")] }],
    actions: renderButton({ variant: "primary", size: "sm", label: t.text("workbench.matters.link-open", { thing: letter }) }) + renderSceneChoice("pass", t.text("workbench.matters.link-mark-checked")) });
  const at = (name: string, mark: string, source: string) => ({ name, mark, source }), quoted = (thing: string) => t.text("workbench.matters.read-in", { thing });
  const cards = renderMatterCard({ order: false, pair: [at(guide, "18:30", quoted(letter)), at(form, "18:00", quoted(form))], actions: renderSceneChoice("page", t.text("workbench.matters.card-page")) + renderSceneChoice("pass", t.text("workbench.matters.link-mark-checked")) })
    + renderMatterCard({ order: true, pair: [at(guide, t.text("workbench.matters.link-changed", { when: "10:02" }), t.text("workbench.matters.card-talk", { talk: say("workbench.catalog.matters.ask-gate") })), at(form, t.text("workbench.matters.link-wants-mark"), t.text("workbench.matters.card-this-talk"))],
      settled: { words: t.text("workbench.matters.card-ordered-talk", { first: guide, then: form }), undo: { label: t.text("workbench.mainline.undo"), do: "undo" } } });
  const again = { do: "check", label: t.text("workbench.matters.check-again") } as const, checks = renderMatterCheck({ state: "idle", words: t.text("workbench.matters.check-about", { n: 4 }), action: { do: "check", label: t.text("workbench.matters.check-run") } })
    + renderMatterCheck({ state: "going", words: t.text("workbench.matters.check-reading", { at: 2, n: 4 }), name: form, action: { do: "stop", label: t.text("workbench.matters.check-stop") } }) + renderMatterCheck({ state: "done", words: t.text("workbench.matters.check-found", { when: "10:24", n: 4, found: 1 }), action: again });
  const inside = renderMatterThings("form", [{ key: "t1", title: form, plugin: say("workbench.catalog.matters.sources"), gone: false, removable: true }], [], { kin: renderMatterKin({ rows: [{ id: "guide", words: t.text("workbench.matters.waits-for", { name: guide }), kind: t.text("workbench.matters.rel-order-yours"), link: "r2", unlink: "r2" }],
    note: { words: t.text("workbench.matters.rel-off"), action: small(t.text("workbench.matters.rel-turn-on")) } }) });
  const site = say("workbench.catalog.matters.project"), other = say("workbench.catalog.matters.project-other"), kept = { project: other, when: "12-23" };
  const away: PathView = { ...line, earlier: [], settled: [], next: [{ key: "n1", title: say("workbench.catalog.matters.packages"), of: other }, line.next[1]!], ahead: [line.ahead[0]!], idle: [],
    now: { ...now, project: site, canPutOff: false, after: undefined, actions: renderButton({ variant: "primary", size: "sm", label: t.text("workbench.matters.away-go", { project: site }) }) + renderButton({ variant: "secondary", size: "sm", label: t.text("workbench.matters.next-one") }) } };
  const overlap = say("workbench.catalog.matters.overlap"), between: MatterLinkView = { id: "r4", suggested: true, words: ["", "", overlap] }, idle = t.text("workbench.matters.not-moving");
  const across: PathView = { ...line, earlier: [], settled: [], now: undefined, next: [], idle: [], ahead: [{ key: "x1", when: idle, title: guide, of: site, pair: "first", matter_id: "guide", link: between }, { key: "x2", when: idle, title: form, of: other, pair: "later", matter_id: "form", link: between }] };
  const inProject = (project: string, thing: string) => t.text("workbench.matters.across-in", { project, thing }), acrossOpen = renderMatterScene({ label: "", names: [{ id: "guide", name: guide, mark: inProject(site, letter), on: true }, { id: "form", name: form, mark: inProject(other, form), on: false }], caption: t.text("workbench.matters.across-why", { words: overlap }),
    reads: [{ id: "guide", quote: say("workbench.catalog.matters.quote-opens"), mark: "18:30" }, { id: "form", quote: say("workbench.catalog.matters.quote-enters"), mark: "18:00" }], says: [{ id: "", lines: [t.text("workbench.matters.across-goes")] }],
    actions: renderButton({ variant: "primary", size: "sm", label: t.text("workbench.matters.away-go", { project: site }) }) + renderSceneChoice("pass", t.text("workbench.matters.across-dismiss")) });
  const acrossCheck = renderMatterCheck({ state: "done", words: t.text("workbench.matters.check-found", { when: "10:24", n: 6, found: 1 }), more: t.text("workbench.matters.across-asleep-then", { projects: t.text("workbench.matters.away-title", { title: other }) }), action: again });
  const map = say("workbench.catalog.matters.floor-plan"), kit = say("workbench.catalog.matters.equipment"), slot = t.text("workbench.matters.link-together", { thing: SLOT }).split(SLOT), usedWith = (thing: string): MatterLinkView => ({ id: "r5", words: [slot[0] ?? "", thing, slot[1] ?? ""] });
  const habit: PathView = { ...line, earlier: [], settled: [], now: undefined, next: [], idle: [], ahead: [{ key: "h1", when: idle, title: guide, pair: "first", matter_id: "guide", link: usedWith(kit) }, { key: "h2", when: idle, title: form, pair: "later", matter_id: "form", link: usedWith(map) }] };
  const habitOpen = renderMatterScene({ label: "", names: [{ id: "guide", name: guide, mark: "", on: true }, { id: "form", name: form, mark: "", on: false }], caption: t.text("workbench.matters.habit-days", { days: 3 }),
    reads: [{ id: "guide", quote: "", mark: map, times: ["12-22 14:06", "12-24 09:31", "12-27 16:20"] }, { id: "form", quote: "", mark: kit, times: ["12-22 14:12", "12-24 09:40", "12-27 16:02"] }], says: [{ id: "", lines: [t.text("workbench.matters.habit-put", { thing: kit, name: form })] }],
    actions: renderButton({ variant: "primary", size: "sm", label: t.text("workbench.matters.habit-join", { name: guide }) }) + renderSceneChoice("pass", t.text("workbench.matters.across-dismiss")) });
  const days = ["11-24", "12-01", "12-08", "12-15", "12-22"], skipped = t.text("workbench.matters.habit-not", { day: days[2]! });
  const along = renderMatterScene({ label: "", names: [{ id: "guide", name: guide, mark: "", on: true }, { id: "form", name: form, mark: "", on: false }], caption: t.text("workbench.matters.habit-counted", { of: 5, n: 4, first: map, then: kit }),
    reads: [{ id: "guide", quote: "", mark: map, times: days, now: t.text("workbench.matters.link-changed", { when: "10:02" }) }, { id: "form", quote: "", mark: kit, times: days.map((day, at) => at === 2 ? skipped : day), not: new Set([2]), now: t.text("workbench.matters.habit-not-yet") }], says: [{ id: "", lines: [t.text("workbench.matters.habit-check", { thing: kit })] }],
    actions: renderButton({ variant: "primary", size: "sm", label: t.text("workbench.matters.link-open", { thing: kit }) }) + renderSceneChoice("pass", t.text("workbench.matters.habit-skip")) });
  const alongKin = renderMatterThings("guide", [{ key: "t1", title: map, plugin: say("workbench.catalog.matters.documents"), gone: false, removable: true }], [], { kin: renderMatterKin({ rows: [{ id: "form", words: t.text("workbench.matters.rel-goes-other", { mine: map, theirs: kit, name: form }), kind: t.text("workbench.matters.rel-affected"), link: "r6" }] }) });
  const groups = renderAwayGroups([{ id: "site", name: site, rows: [{ key: "g1", title: guide, note: say("workbench.catalog.matters.ask-gate"), state: "you", meta: t.text("workbench.matters.lead-decide") }, { key: "g2", title: form, note: "", state: "running", meta: say("workbench.catalog.matters.developer") }], notes: [t.text("workbench.matters.away-more", { n: 2, project: site })] },
    { id: "other", name: other, rows: [], notes: [t.text("workbench.matters.away-unread")] }]);
  const chooser = renderAwayScene({ names: [{ id: "site", name: site, mark: t.text("workbench.matters.away-is-joined"), on: false, joined: true }, { id: "other", name: other, mark: t.text("workbench.matters.away-yours", { n: 1 }), on: true, joined: false }],
    says: [{ id: "other", caption: t.text("workbench.matters.lead-decide"), first: say("workbench.catalog.matters.packages"), lines: [t.text("workbench.matters.away-kept", { when: kept.when }), t.text("workbench.matters.away-adds", { project: other })] }],
    actions: renderButton({ variant: "primary", size: "sm", label: t.text("workbench.matters.away-join", { project: other }) }) + renderSceneChoice("settings", t.text("workbench.matters.away-settings")) });
  return `<section class="mw-catalog__section" id="matters" data-primitive="matters"><h2>${escapeHtml(say("workbench.catalog.matters.title"))}</h2><div class="mw-catalog__specimens">
    ${figure(say("workbench.catalog.matters.line"), renderMattersHead("line", "12-24", null) + renderPath({ ...line, now: { ...now, matter: { id: "guide", title: say("workbench.catalog.matters.guide"), detail: things } } }))}
    ${figure(say("workbench.catalog.matters.clear"), renderPath({ ...line, now: undefined, next: [], clear: t.text("workbench.matters.clear-next", { when: "12:00", title: say("workbench.catalog.matters.chase") }), idle: [] }))}
    ${figure(say("workbench.catalog.matters.rail"), renderPathRail(line, false, "line"), true)}
    ${figure(say("workbench.catalog.matters.strip"), renderPathStrip(now, false))}
    ${figure(say("workbench.catalog.matters.all"), renderMattersHead("all", "12-24", t.text("workbench.matters.arrange")) + renderMatterList([
      { id: "now", name: t.text("workbench.mainline.group-now"), own: true, rows: [row("guide", say("workbench.catalog.matters.guide"), { state: "you", open: true, note: say("workbench.catalog.matters.ask-gate"), under: things }), row("form", say("workbench.catalog.matters.form"), { state: "running", note: say("workbench.catalog.matters.developer") })] },
      { id: "waiting", name: t.text("workbench.mainline.group-waiting"), own: true, rows: [row("chase", say("workbench.catalog.matters.chase"), { meta: "12:00" })] }], { count: 2, open: false, rows: [] }, { movable: true, adding: false }))}
    ${figure(say("workbench.catalog.matters.relation"), renderPath(linked))}
    ${figure(say("workbench.catalog.matters.relation-open"), `<div class="mt-scene">${scene}</div>`)}
    ${figure(say("workbench.catalog.matters.relation-kept"), renderPath({ ...line, earlier: [], settled: [], now: undefined, next: [], ahead: [{ key: "a3", when: t.text("workbench.matters.when-after"), title: form, note: t.text("workbench.matters.waits-for", { name: guide }), open: true, inside }], idle: [] }))}
    ${figure(say("workbench.catalog.matters.relation-read"), renderPath(found) + checks)}
    ${figure(say("workbench.catalog.matters.relation-reads"), `<div class="mt-scene" data-shape="reads">${reads}</div>`)}
    ${figure(say("workbench.catalog.matters.habit"), renderPath(habit))}
    ${figure(say("workbench.catalog.matters.habit-open"), `<div class="mt-scene" data-shape="reads">${habitOpen}</div>`)}
    ${figure(say("workbench.catalog.matters.along"), renderPath({ ...line, earlier: [], settled: [], now: undefined, next: [], ahead: [{ key: "a4", when: idle, title: guide, open: true, inside: alongKin }], idle: [] }))}
    ${figure(say("workbench.catalog.matters.along-open"), `<div class="mt-scene" data-shape="reads">${along}</div>`)}
    ${figure(say("workbench.catalog.matters.relation-card"), `<div class="mt-card-slot">${cards}</div>`)}
    ${figure(say("workbench.catalog.matters.away"), renderPath(away) + renderAwayFoot(t.text("workbench.matters.away-joined", { projects: listArg([site, other]) }), [t.text("workbench.matters.away-kept-named", kept)]))}
    ${figure(say("workbench.catalog.matters.away-all"), groups)}
    ${figure(say("workbench.catalog.matters.across"), renderPath(across) + acrossCheck)}
    ${figure(say("workbench.catalog.matters.across-open"), `<div class="mt-scene" data-shape="reads">${acrossOpen}</div>`)}
    ${figure(say("workbench.catalog.matters.away-choose"), `<div class="mt-scene" data-away>${chooser}</div>`)}
    ${figure(say("workbench.catalog.matters.start"), renderMatterStart("dinner") + renderMatterDay("dinner", "event", [{ date: "2026-12-24", label: t.text("workbench.matters.today") }, { date: "2026-12-25", label: t.text("workbench.matters.tomorrow") }], false))}
    ${figure(say("workbench.catalog.matters.empty"), renderMattersEmpty())}
    ${figure(say("workbench.catalog.matters.failed"), renderMattersFailed())}
    ${figure(say("workbench.catalog.matters.loading"), renderMattersLoading())}
  </div></section>`;
}
