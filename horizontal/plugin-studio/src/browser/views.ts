import { listArg, renderCollapsible, renderSkeleton, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { StudioDraft } from "../drafts.js";
import type { StudioDraftFile } from "../files.js";
import type { StudioPlan } from "../plan.js";
import type { StudioRequirementState } from "../qa.js";
import type { StudioOffer, StudioUse, StudioUses } from "../uses.js";
import { connected, missing, notDone, ruleParts, type StudioFacts, type StudioStage, toLookAt } from "./facts.js";
import { esc, glyph, key, press, t } from "./page.js";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

/** What the person is choosing before they start: kept on the page until they do, so nothing of it is decided by a press they take back. */
export interface Picking { option?: string; readonly later: Set<string>; readonly rules: Record<string, string>; word?: string }

/** A line with a mark before it. */
const line = (name: string, mark: string, body: string, end = ""): string => `<li ${key(name)}><span class="as-mark">${mark}</span><span class="as-line">${body}</span>${end ? `<span class="as-end">${end}</span>` : ""}</li>`;
const linkTo = (href: string, label: string): string => `<a class="mw-btn mw-btn--ghost mw-btn--sm" href="${esc(href)}">${esc(label)}</a>`;
const heading = (text: string, note = "", link = ""): string => `<div class="as-group"><span>${esc(text)}</span>${note ? `<span class="mw-num">${esc(note)}</span>` : link}</div>`;
const lead = (text: string, note?: string): string => `<h2 class="as-lead">${esc(text)}</h2>${note ? `<p class="as-note">${esc(note)}</p>` : ""}`;

const EXAMPLES = [
  { was: "plugin-builder.page.example.expenses.was", will: "plugin-builder.page.example.expenses.will", said: "plugin-builder.page.example.expenses.said" },
  { was: "plugin-builder.page.example.clients.was", will: "plugin-builder.page.example.clients.will", said: "plugin-builder.page.example.clients.said" },
  { was: "plugin-builder.page.example.contracts.was", will: "plugin-builder.page.example.contracts.will", said: "plugin-builder.page.example.contracts.said" },
] as const;
export const EXAMPLE_INDEXES = EXAMPLES.map((_example, index) => index);
export const exampleWords = (index: number): string => t(EXAMPLES[index]!.said);

/** The start: the work somebody keeps doing by hand, not a plugin's name. */
export function startView(drafts: readonly StudioDraft[], failed: boolean): string {
  return `<div class="as-start"><h1>${esc(t("plugin-builder.page.start.title"))}</h1><p class="as-note">${esc(t("plugin-builder.page.start.note"))}</p>`
    + `<div class="as-pairs">${EXAMPLE_INDEXES.map(index => `<button type="button" class="as-pair" data-act="example" data-value="${index}"><span class="as-was">${esc(t(EXAMPLES[index]!.was))}</span>${glyph("arrow")}<span class="as-will">${esc(t(EXAMPLES[index]!.will))}</span></button>`).join("")}</div>`
    + `<p class="as-note">${esc(t("plugin-builder.page.start.any-size"))}</p>`
    + (failed ? `<div class="as-drafts" data-load-failed role="alert"></div>` : drafts.length ? `<section class="as-drafts"><h2>${esc(t("plugin-builder.page.start.unfinished"))}</h2><ul>${drafts.map(draft => `<li ${key(draft.build_uuid)}><button type="button" data-act="open" data-value="${esc(draft.build_uuid)}">${esc(draft.title)}${drafts.some(other => other !== draft && other.title === draft.title) ? `<span class="as-whose">${esc(format.date(draft.created_at, "datetime-with-seconds"))}</span>` : ""}</button></li>`).join("")}</ul></section>` : "") + "</div>";
}

/** What the person does by hand now, and whose each step is afterwards. */
const stepsTable = (plan: StudioPlan): string => `<div class="as-steps" role="table" ${key("steps")}><div class="as-pair as-pair--head" role="row"><span role="columnheader">${esc(t("plugin-builder.page.steps.now"))}</span><span></span><span role="columnheader">${esc(t("plugin-builder.page.steps.then"))}</span></div>`
  + plan.steps.map((step, index) => `<div class="as-pair as-arrive" role="row" style="animation-delay:${index * 60}ms"><span class="as-was" role="cell">${esc(step.now)}</span>${glyph("arrow")}<span class="as-will" role="cell">${esc(step.then)}${step.who === "person" ? `<span class="as-you">${esc(t("plugin-builder.page.steps.you"))}</span>` : ""}</span></div>`).join("") + "</div>";

/** Said whole while it is all there is to see; beside the ways to choose from, one line that opens. */
const stepsView = (plan: StudioPlan, fold = false): string => !plan.steps.length ? "" : !fold ? stepsTable(plan)
  : renderCollapsible({ summary: t("plugin-builder.page.steps.left", { all: plan.steps.length, yours: plan.steps.filter(({ who }) => who === "person").length }), body: stepsTable(plan), className: "as-fold", attrs: { "data-reading-key": "steps-fold" } });

const optionsView = (plan: StudioPlan, picked: string | undefined): string => !plan.options.length ? "" : `<div class="as-options" ${key("options")}${plan.options.some(option => option.sketch) ? " data-sketches" : ""}>${plan.options.map(option =>
  `<button type="button" class="as-option as-arrive" ${key(`option:${option.id}`)} data-act="pick" data-value="${esc(option.id)}" aria-pressed="${option.id === picked}">${option.sketch ? `<span class="as-sketch" data-sketch="${esc(option.id)}"></span>` : `<span class="as-sketch as-sketch--none">${glyph("inbox")}</span>`}<span class="as-option__words"><b>${esc(option.title)}</b><span>${esc(option.why)}</span></span></button>`).join("")}</div>`;

/** The pages it will have. One that is pressed off is left for later, and says so in its place. */
const pagesView = (plan: StudioPlan, later: ReadonlySet<string>): string => plan.pages.length < 2 ? "" : `<div ${key("pages")}>${heading(t("plugin-builder.page.pages"))}<div class="as-pages">${plan.pages.map(page => {
  const off = later.has(page.id);
  return `<button type="button" class="as-page" ${key(`page:${page.id}`)} data-act="later" data-value="${esc(page.id)}" aria-pressed="${!off}">${glyph(off ? "circle" : "check")}<span><b>${esc(page.title)}</b><span>${esc(off ? t("plugin-builder.page.pages.off") : page.why)}</span></span></button>`;
}).join("")}</div></div>`;

const rulesView = (plan: StudioPlan, picking: Picking): string => !plan.rules.length ? "" : `<div ${key("rules")}>${heading(t("plugin-builder.page.rules"))}${plan.rules.map(rule => {
  const parts = ruleParts(rule, picking.rules), open = picking.word === rule.id;
  return `<p class="as-rule">${parts.map(({ text, word }) => word && word.choices.length > 1 ? `<button type="button" class="as-word" data-act="word" data-value="${esc(rule.id)}" aria-expanded="${open}">${esc(text)}</button>` : esc(text)).join("")}</p>`
    + (open ? `<div class="as-choices">${rule.choices.map((choice, index) => press("word-pick", choice, { variant: "secondary", value: `${rule.id} ${index}`, attrs: { "aria-pressed": String(choice === (picking.rules[rule.id] ?? rule.choices[0])) } })).join("")}</div>` : "");
}).join("")}</div>`;

/** One of the things it uses: what for, in the person's words, and whose it is. */
function useLine(use: StudioUse, from: StudioUses["from"], asking: boolean): string {
  const lacks = missing(use), on = from !== "plan" && use.state !== "planned" && use.state !== "off" && !lacks;
  const whose = use.reason === undefined ? use.provider : use.provider ?? use.title;
  const mark = lacks ? glyph("circle-alert") : on ? `<span class="as-pop">${glyph("check")}</span>` : glyph(USE_ICONS[use.id] ?? (use.kind === "action" ? "workflow" : "shield"));
  return line(`use:${use.kind}:${use.id}`, mark, `${esc(use.reason ?? use.title ?? use.id)}${whose ? `<span class="as-whose">${esc(whose)}</span>` : ""}${lacks || use.state === "off" ? `<span class="as-why">${esc(use.without ?? t(lacks ? "plugin-builder.page.uses.missing" : "plugin-builder.page.uses.off"))}</span>` : ""}`,
    lacks && use.settings ? linkTo(use.settings, t("plugin-builder.page.uses.connect")) : asking && use.asked && from !== "installed" ? `<span data-asks>${esc(t("plugin-builder.page.uses.asks"))}</span>` : "");
}
/** What each service of the platform's looks like in the list; another plugin's action has one of its own. */
const USE_ICONS: Readonly<Record<string, PluginIconName>> = { "storage:private": "database", "model:invoke": "sparkles", "agent:run": "sparkles", "notifications:write": "bell", "connections:use": "link", "local:network": "globe",
  "local:files": "folder", "workspace:read": "folder", "materials:read": "file", "materials:original": "file", "terminal:run": "terminal" };

const OFFERS: Readonly<Record<StudioOffer["at"], readonly [icon: PluginIconName, words: string]>> = {
  assistant: ["sparkles", "plugin-builder.page.offers.assistant"], file: ["paperclip", "plugin-builder.page.offers.file"], words: ["edit", "plugin-builder.page.offers.words"],
  workflow: ["workflow", "plugin-builder.page.offers.workflow"], reminder: ["bell", "plugin-builder.page.offers.reminder"], search: ["search", "plugin-builder.page.offers.search"],
};
/** Where else in the workbench the person meets it from now on: what its own package offers there. */
const offersView = (list: StudioUses | null): string => !list?.offers?.length ? "" : `<div ${key("offers")}>${heading(t("plugin-builder.page.offers"))}<ul class="as-lines">${list.offers.map(({ at, names }) =>
  line(`offer:${at}`, glyph(OFFERS[at][0]), esc(t(OFFERS[at][1], { names: listArg(names.slice(0, 3)) })))).join("")}</ul></div>`;

/** The one list of what it uses of the workbench, from choosing a way to the plugin in use. */
export function usesView(list: StudioUses | null, { counting = false, asking = false, link = "" }: { readonly counting?: boolean; readonly asking?: boolean; readonly link?: string } = {}): string {
  if (!list) return "";
  const { uses, from } = list;
  if (!uses.length) return `<p class="as-note" ${key("uses")}>${esc(t("plugin-builder.page.uses.none"))}</p>`;
  return `<div class="as-uses" ${key("uses")}>${heading(t(from === "plan" ? "plugin-builder.page.uses.will" : "plugin-builder.page.uses.does", { count: uses.length }), counting ? t("plugin-builder.page.uses.connected", { done: connected(list), all: uses.length }) : "", link)}`
    + `<ul class="as-lines">${uses.map(use => useLine(use, from, asking)).join("")}</ul></div>`;
}

/** One line, and only while something is being done: what it is, not which step of how many. */
export const nowView = (words: string, note = ""): string => `<p class="as-now" role="status" ${key("now")}>${renderStateRing({ state: "running", label: "" })}<span class="as-rise" ${key(`now:${words}`)}>${esc(words)}</span></p>${note ? `<p class="as-note" ${key("now-note")}>${esc(note)}</p>` : ""}`;

const RESULT = { passed: "plugin-builder.page.checks.passed", failed: "plugin-builder.page.checks.failed", unverifiable: "plugin-builder.page.checks.unverifiable" } as const;
const requirementMark = ({ result }: StudioRequirementState): string => glyph(result === "passed" ? "check" : result === "failed" ? "x" : result === "unverifiable" ? "eye" : "circle");
function requirementLine(one: StudioRequirementState, version: string | null): string {
  const said = one.person?.version === version ? one.person : undefined;
  return line(`need:${one.requirement_id}`, requirementMark(one), `${esc(one.statement)}<span class="as-why">${esc(said ? t(said.result === "right" ? "plugin-builder.page.checks.you-right" : "plugin-builder.page.checks.you-wrong") : one.evidence ?? one.expected)}</span>`,
    esc(one.result === null || said ? "" : t(RESULT[one.result])));
}

/** What only the person can see: said once, with the two answers beside it. */
function lookAtView(facts: StudioFacts): string {
  const all = toLookAt(facts.qa);
  return !all.length ? "" : `<div ${key("look")}>${heading(t("plugin-builder.page.look"))}${all.map(one => `<div class="as-look" ${key(`look:${one.requirement_id}`)}>${renderStateRing({ state: "answer", label: "" })}<span>${esc(one.expected)}</span><span class="as-buttons">${press("seen", t("plugin-builder.page.look.right"), { variant: "secondary", value: `${one.requirement_id} right` })}${press("seen", t("plugin-builder.page.look.wrong"), { variant: "secondary", value: `${one.requirement_id} wrong` })}</span></div>`).join("")}</div>`;
}

/** A better version is made and the one in use is not it: why, and the press that puts it in. */
function waitingView({ installed }: StudioFacts, { working, busy }: PanelState): string {
  if (!installed || installed.current || working || busy === "sheet") return "";
  const { renewal } = installed;
  if (renewal?.state === "renewing") return nowView(t("plugin-builder.page.update.renewing"));
  const said = renewal?.state === "asks_more" ? t("plugin-builder.page.update.asks-more") : renewal?.state === "kept" ? t("plugin-builder.page.update.kept", { reason: renewal.reason }) : t("plugin-builder.page.update.waits");
  return `<div class="as-look" ${key("update")}>${renderStateRing({ state: "answer", label: "" })}<span>${esc(said)}</span><span class="as-buttons">${press("swap", t(renewal?.state === "kept" ? "plugin-builder.page.update.try-anyway" : "plugin-builder.page.update.swap"), { variant: "secondary", loading: busy === "swap" })}</span></div>`;
}

/** For whoever wants to see how: the way it was chosen, what it uses, what was tried, what it was before. Nothing where there is nothing yet. */
function detailsView(facts: StudioFacts, stage: StudioStage): string {
  const { plan, qa, builds, uses } = facts, option = plan.plan?.options.find(one => one.id === plan.chosen.option), earlier = builds.slice(1);
  const body = (option ? `${heading(t("plugin-builder.page.details.way"))}<p class="as-line">${esc(option.title)}<span class="as-why">${esc(option.why)}</span></p>` : "")
    + (stage === "make" || stage === "pick" || uses?.from === "plan" ? "" : usesView(uses, facts.installed ? { link: `<a href="${esc(`/settings/plugins?plugin=${facts.draft.plugin_uuid}`)}">${esc(t("plugin-builder.page.uses.manage"))}</a>` } : {}))
    + (qa.requirements.length ? `${heading(t("plugin-builder.page.details.checks"))}<ul class="as-lines">${qa.requirements.map(one => requirementLine(one, qa.version)).join("")}</ul>` : "")
    + (earlier.length ? `${heading(t("plugin-builder.page.details.earlier"))}<ul class="as-lines">${earlier.map(build => line(`build:${build.kept_id}`, glyph("history"), `${esc(build.words ?? t("plugin-builder.page.details.no-words"))}<span class="as-whose">${esc(format.date(build.created_at, "month-day-time"))}</span>`, press("back-to", t("plugin-builder.page.details.back-to"), { icon: "undo", iconOnly: true, value: build.version, attrs: { title: t("plugin-builder.page.details.back-to") } }))).join("")}</ul>` : "");
  return !body ? "" : renderCollapsible({ summary: t("plugin-builder.page.details"), body, className: "as-details", attrs: { "data-reading-key": "details" } });
}

/** Which turn of the conversation is shown, and the way to the one before and after it. */
export const turnsView = (at: number, all: number): string => {
  const step = (to: number, name: PluginIconName, label: string) => press("turn", label, { icon: name, iconOnly: true, value: String(to), disabled: to < 0 || to >= all, attrs: { title: label } });
  return `${step(at - 1, "chevron-left", t("plugin-builder.page.turns.before"))}<span>${esc(t("plugin-builder.page.turns.of", { at: at + 1, all }))}</span>${step(at + 1, "chevron-right", t("plugin-builder.page.turns.after"))}`;
};

export interface PanelState { readonly stage: StudioStage; readonly working: boolean; readonly now: string; readonly picking: Picking; readonly drawing: boolean; readonly busy: string | null; readonly stopped: string | null }

const pickView = (plan: StudioPlan, uses: StudioUses | null, { picking, drawing, busy }: PanelState): string => {
  const several = plan.pages.length > 1 || plan.rules.length > 0;
  return (drawing ? "" : optionsView(plan, picking.option)) + stepsView(plan, true) + `<div data-pad ${key("pad")}></div>`
    + (drawing ? "" : `<div class="as-own" ${key("own")}><span><b>${esc(t("plugin-builder.page.own.title"))}</b> ${esc(t("plugin-builder.page.own.note"))}</span><span class="as-buttons">${press("picture", t("plugin-builder.page.own.picture"), { variant: "secondary", icon: "image" })}${press("draw", t("plugin-builder.page.own.draw"), { variant: "secondary", icon: "edit" })}</span></div>`)
    + pagesView(plan, picking.later) + rulesView(plan, picking) + usesView(uses, { asking: true })
    + (several ? `<div class="as-buttons">${press("begin", t("plugin-builder.page.pick.begin"), { variant: "primary", size: "md", disabled: picking.option === undefined, loading: busy === "begin" })}${picking.option === undefined ? `<span class="as-note">${esc(t("plugin-builder.page.pick.first"))}</span>` : ""}</div>` : "");
};

/** A draft just opened, before anything of it is read. */
export const openingView = (): string => nowView(t("plugin-builder.page.now.reading"));

/** The block after the conversation: what is known of the draft now, and what the person can do about it. */
export function panelView(facts: StudioFacts, state: PanelState): string {
  const { stage, busy } = state, { plan } = facts.plan, nowOf = (note?: string) => state.working ? nowView(state.now, note) : "", now = nowOf(), bad = notDone(facts.qa);
  const halted = state.stopped === null ? "" : `<p class="as-note" ${key("stopped")}>${esc(state.stopped)}</p>`;
  const wrong = bad.length ? `<ul class="as-lines" ${key("bad")}>${bad.map(one => requirementLine(one, facts.qa.version)).join("")}</ul>` : "";
  switch (stage) {
    case "talk": return (plan ? stepsView(plan) : "") + now + halted + (state.stopped !== null ? `<div class="as-buttons">${press("go-on", t("plugin-builder.page.go-on"), { variant: "secondary", loading: busy === "go-on" })}</div>` : "") + detailsView(facts, stage);
    case "pick": return plan ? pickView(plan, facts.uses, state) + now + detailsView(facts, stage) : now;
    case "make": return nowOf(t("plugin-builder.page.now.meanwhile")) + usesView(facts.uses, { counting: true }) + detailsView(facts, stage);
    case "halted": return lead(t("plugin-builder.page.halted.title"), t("plugin-builder.page.halted.note")) + halted + `<div class="as-buttons">${press("go-on", t("plugin-builder.page.go-on"), { variant: "primary", size: "md", loading: busy === "go-on" })}</div>` + detailsView(facts, stage);
    case "ready": return lead(t("plugin-builder.page.ready.title"), t("plugin-builder.page.ready.note")) + wrong + halted + `<div data-sheet ${key("sheet")}></div>`
      + (busy === "sheet" ? "" : `<div class="as-buttons">${press("try", t("plugin-builder.page.ready.try"), { variant: "primary", size: "md", loading: busy === "try" })}</div>`) + detailsView(facts, stage);
    case "trial": return now + waitingView(facts, state) + lead(t("plugin-builder.page.trial.title"), t("plugin-builder.page.trial.note")) + wrong + lookAtView(facts) + `<div data-sheet ${key("sheet")}></div>`
      + (busy === "sheet" ? "" : `<div class="as-buttons">${press("keep", t("plugin-builder.page.trial.keep"), { variant: "secondary", size: "md", loading: busy === "keep" })}</div>`) + detailsView(facts, stage);
    case "kept": return now + waitingView(facts, state) + lead(t("plugin-builder.page.kept.title"), t("plugin-builder.page.kept.note")) + `<div data-sheet ${key("sheet")}></div>` + offersView(facts.uses) + detailsView(facts, stage);
  }
}

/** The tool while nothing of it works yet: the shape of a page, not a picture of one. */
export const growingView = (): string => `<div class="as-growing" aria-hidden="true">${["22%", "38%", "92%", "78%", "86%", "64%"].map(width => `<span style="width:${width}">${renderSkeleton()}</span>`).join("")}</div>`;

export function codeView(files: readonly StudioDraftFile[], open: string | null, text: string | null): string {
  return `<div class="as-code"><nav aria-label="${esc(t("plugin-builder.page.code.files"))}">${files.map(file => `<button type="button" data-act="file" data-value="${esc(file.path)}" aria-current="${file.path === open}">${esc(file.path)}</button>`).join("")}</nav><pre tabindex="0" translate="no"><code>${esc(text ?? "")}</code></pre></div>`;
}
