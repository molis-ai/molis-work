import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { type AgentRunView, agentRoundOver, stoppedByPerson } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ModelProviderCheckReason } from "@molis-ai/molis-work-contracts/services/models";
import { dateArg, format, listArg, renderBadge, renderCollapsible, renderObjectRow, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { StudioSpace, StudioSpacePreview } from "../actions.js";
import type { StudioDraft } from "../drafts.js";
import type { StudioDraftFile } from "../files.js";
import type { StudioPlan } from "../plan.js";
import type { StudioRequirementState } from "../qa.js";
import type { StudioOffer, StudioUse, StudioUses } from "../uses.js";
import { against, asked, connected, doesSomething, done, foundWrong, latestRound, leavesBehind, missing, notDone, renewalLost, ruleParts, type StudioFacts, type StudioStage, toLookAt, unseen, working } from "./facts.js";
import { afterView, type ChangeFacts, type ChangeState, cutView, updateView } from "./change.js";
import { esc, glyph, key, press, t } from "./page.js";
import { lettersOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

/** What the person is choosing before they start: kept on the page until they do, so nothing of it is decided by a press they take back. */
export interface Picking { option?: string; readonly later: Set<string>; readonly rules: Record<string, string>; word?: string }

/** A line with a mark before it. */
const line = (name: string, mark: string, body: string, end = "", on = true): string => `<li ${key(name)}${on ? " data-on" : ""}><span class="as-mark">${mark}</span><span class="as-line">${body}</span>${end ? `<span class="as-end">${end}</span>` : ""}</li>`;
/** A name as the one in view is set: its letters open up as it comes into focus. Whatever holds it says it whole. */
function named(name: string): string {
  const words = lettersOf(name);
  let at = -1;
  return !words ? esc(name) : words.map(word => { at += 1; return `<span class="as-name__word">${word.map((letter, index) => `<i style="--i:${index ? ++at : at}">${esc(letter)}</i>`).join("")}</span>`; }).join(" ");
}
/** What it is, small, and what there is to say of it: side by side where there is room, one under the other where there is not. */
const row = (name: string, label: string, body: string, note = ""): string => `<section class="as-row" ${key(name)}><h2><span>${esc(label)}</span>${note ? `<span class="mw-num">${esc(note)}</span>` : ""}</h2><div>${body}</div></section>`;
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

/** One draft as the start list shows it: `kept` when installed as a permanent plugin. */
export type ListedStudioDraft = StudioDraft & { readonly kept?: boolean };

/** The start: the work somebody keeps doing by hand, not a plugin's name. Set as the project list is: what is done by hand small at the left, what it becomes at the right. */
export function startView(drafts: readonly ListedStudioDraft[], failed: boolean): string {
  const credit = (act: string, value: string, small: string, name: string, at: number) => `<button type="button" class="as-credit" data-act="${act}" data-value="${esc(value)}" aria-label="${esc(`${small} · ${name}`)}" style="--d:${at}"><span class="as-credit__small">${esc(small)}</span><span class="as-name">${named(name)}</span></button>`;
  const twice = (draft: ListedStudioDraft) => drafts.some(other => other !== draft && other.title === draft.title);
  const meta = (draft: ListedStudioDraft) => {
    const style = twice(draft) ? "datetime-with-seconds" : "month-day-time";
    return draft.kept ? t("plugin-builder.page.start.kept", { at: dateArg(draft.created_at, style) }) : format.date(draft.created_at, style);
  };
  return `<div class="as-start"><h1>${esc(t("plugin-builder.page.start.title"))}</h1><p class="as-note">${esc(t("plugin-builder.page.start.note"))}</p>`
    + `<div class="as-credits">${EXAMPLE_INDEXES.map(index => credit("example", String(index), t(EXAMPLES[index]!.was), t(EXAMPLES[index]!.will), index)).join("")}</div>`
    + (failed ? `<div class="as-drafts" data-load-failed role="alert"></div>` : drafts.length ? `<section class="as-drafts"><h2>${esc(t("plugin-builder.page.start.list"))}</h2><ul>${drafts.map((draft, index) =>
      `<li ${key(draft.build_uuid)}>${credit("open", draft.build_uuid, meta(draft), draft.title, Math.min(index, 2))}</li>`).join("")}</ul></section>` : "") + "</div>";
}

/** What the person does by hand now, and whose each step is afterwards. */
const stepsTable = (plan: StudioPlan): string => `<div class="as-steps" role="table" ${key("steps")}><div class="as-pair as-pair--head" role="row"><span role="columnheader">${esc(t("plugin-builder.page.steps.now"))}</span><span></span><span role="columnheader">${esc(t("plugin-builder.page.steps.then"))}</span></div>`
  + plan.steps.map((step, index) => `<div class="as-pair as-arrive" role="row" style="animation-delay:${index * 60}ms"><span class="as-was" role="cell">${esc(step.now)}</span>${glyph("arrow")}<span class="as-will" role="cell">${esc(step.then)}${step.who === "person" ? `<span class="as-you">${esc(t("plugin-builder.page.steps.you"))}</span>` : ""}</span></div>`).join("") + "</div>";

/** Said whole while it is all there is to see; beside the ways to choose from, one line that opens. */
const stepsView = (plan: StudioPlan, fold = false): string => !plan.steps.length ? "" : !fold ? stepsTable(plan) : row("steps-row", t("plugin-builder.page.steps.then"),
  renderCollapsible({ summary: t("plugin-builder.page.steps.left", { all: plan.steps.length, yours: plan.steps.filter(({ who }) => who === "person").length }), body: stepsTable(plan), className: "as-fold", attrs: { "data-reading-key": "steps-fold" } }));

/** The way that is in view, which is the one that is built: the person's own, or the assistant's until they look at another. */
export const wayInView = (plan: StudioPlan, { option }: Picking) => plan.options.find(({ id }) => id === option) ?? plan.options[0]!;

/**
 * The ways to have it done, and what the one in view looks like. With the page to itself its names are what the screen is about; in a column,
 * beside a tool or on a phone, the same presses are a list to choose from, each with its mark and why (`workbench.ts`).
 */
function waysView(plan: StudioPlan, { picking, busy }: PanelState, built: boolean): string {
  const shown = wayInView(plan, picking).id;
  return `<div class="as-ways" ${key("ways")}><h2 class="as-ways__title">${esc(t("plugin-builder.page.pick.title"))}</h2><div class="as-names" role="group" aria-label="${esc(t("plugin-builder.page.pick.title"))}">${plan.options.map(({ id, title, why }, index) =>
    `<button type="button" class="as-credit" ${key(`option:${id}`)} data-act="pick" data-value="${esc(id)}" aria-pressed="${id === shown}" aria-label="${esc(`${title} · ${why}`)}" style="--d:${index}"><span class="as-credit__mark">${glyph(id === shown ? "check" : "circle")}</span><span class="as-credit__small">${index ? "" : esc(t("plugin-builder.page.pick.first"))}</span><span class="as-name">${named(title)}</span><span class="as-credit__why">${esc(why)}</span></button>`).join("")}</div>`
    + `<div class="as-buttons">${press("begin", t("plugin-builder.page.pick.begin"), { variant: "primary", size: "md", loading: busy === "begin" })}${built ? press("try", t("plugin-builder.page.halted.try"), { variant: "secondary", size: "md", loading: busy === "try" }) : ""}</div>`
    + `<div class="as-shows">${plan.options.map(({ id, why, sketch }) => `<figure class="as-shown" ${key(`shown:${id}`)} data-on="${id === shown}" aria-hidden="${id !== shown}">${sketch ? `<span class="as-ways__title">${esc(t("plugin-builder.page.pick.sketch"))}</span><span class="as-sketch" data-sketch="${esc(id)}"></span>` : ""}<figcaption>${esc(why)}</figcaption></figure>`).join("")}</div></div>`;
}

/** The pages it will have. One that is pressed off is left for later, and says so in its place; without any of its own it has the workbench's plain one. */
const pagesView = (plan: StudioPlan, later: ReadonlySet<string>): string => !plan.pages.length && plan.options.some(({ sketch }) => sketch) ? "" : row("pages", t("plugin-builder.page.pages"), !plan.pages.length
  ? `<p class="as-line">${esc(t("plugin-builder.page.pages.plain"))}</p>`
  : `<div class="as-pages">${plan.pages.map(page => {
    const off = later.has(page.id);
    return `<button type="button" class="as-page" ${key(`page:${page.id}`)} data-act="later" data-value="${esc(page.id)}" aria-pressed="${!off}">${glyph(off ? "circle" : "check")}<span><b>${esc(page.title)}</b><span>${esc(off ? t("plugin-builder.page.pages.off") : page.why)}</span></span></button>`;
  }).join("")}</div>`);

const rulesView = (plan: StudioPlan, picking: Picking): string => !plan.rules.length ? "" : row("rules", t("plugin-builder.page.rules"), plan.rules.map(rule => {
  const parts = ruleParts(rule, picking.rules), open = picking.word === rule.id;
  return `<p class="as-rule">${parts.map(({ text, word }) => word && word.choices.length > 1 ? `<button type="button" class="as-word" data-act="word" data-value="${esc(rule.id)}" title="${esc(t("plugin-builder.page.rules.change"))}" aria-expanded="${open}">${esc(text)}</button>` : esc(text)).join("")}</p>`
    + (open ? `<div class="as-choices">${rule.choices.map((choice, index) => press("word-pick", choice, { variant: "secondary", value: `${rule.id} ${index}`, attrs: { "aria-pressed": String(choice === (picking.rules[rule.id] ?? rule.choices[0])) } })).join("")}</div>` : "");
}).join(""));

/** One of the things it uses: what for, in the person's words, and whose it is. */
function useLine(use: StudioUse, from: StudioUses["from"], asking: boolean): string {
  const lacks = missing(use), on = from !== "plan" && use.state !== "planned" && use.state !== "off" && !lacks;
  const whose = use.reason === undefined ? use.provider : use.provider ?? use.title;
  const mark = lacks ? glyph("circle-alert") : on ? `<span class="as-pop">${glyph("check")}</span>` : glyph(USE_ICONS[use.id] ?? (use.kind === "action" ? "workflow" : "shield"));
  return line(`use:${use.kind}:${use.id}`, mark, `${esc(nameOf(use))}${whose ? `<span class="as-whose">${esc(whose)}</span>` : ""}${lacks || use.state === "off" ? `<span class="as-why">${esc(lacks && use.needed ? t("plugin-builder.page.uses.missing-needed") : use.without ?? t(lacks ? "plugin-builder.page.uses.missing" : "plugin-builder.page.uses.off"))}</span>` : use.joins ? `<span class="as-why">${esc(t("plugin-builder.page.uses.joins"))}</span>` : ""}`,
    lacks && use.settings ? linkTo(use.settings, t("plugin-builder.page.uses.connect")) : asking && use.asked && from !== "installed" ? `<span data-asks>${esc(t("plugin-builder.page.uses.asks"))}</span>` : "", on);
}
/** In words of the plan's, of the package's or of the action's own; what this computer gives has the page's, and nobody is shown an id. */
const nameOf = (use: StudioUse): string => use.reason ?? use.title ?? t(use.id === "local:files" ? "plugin-builder.page.uses.files" : use.id === "local:network" ? "plugin-builder.page.uses.network" : "plugin-builder.page.uses.other");
/** What each service of the platform's looks like in the list; another plugin's action has one of its own. */
const USE_ICONS: Readonly<Record<string, PluginIconName>> = { "storage:private": "database", "model:invoke": "sparkles", "agent:run": "sparkles", "notifications:write": "bell", "connections:use": "link", "local:network": "globe",
  "local:files": "folder", "workspace:read": "folder", "materials:read": "file", "materials:original": "file", "terminal:run": "terminal" };

const OFFERS: Readonly<Record<StudioOffer["at"], readonly [icon: PluginIconName, words: string]>> = {
  assistant: ["sparkles", "plugin-builder.page.offers.assistant"], file: ["paperclip", "plugin-builder.page.offers.file"], words: ["edit", "plugin-builder.page.offers.words"],
  workflow: ["workflow", "plugin-builder.page.offers.workflow"], reminder: ["bell", "plugin-builder.page.offers.reminder"], search: ["search", "plugin-builder.page.offers.search"],
  plugin: ["grid", "plugin-builder.page.offers.plugin"],
};
/** Where else in the workbench the person meets it from now on: what its own package offers there. */
const offersView = (list: StudioUses | null): string => !list?.offers?.length ? "" : row("offers", t("plugin-builder.page.offers"), `<ul class="as-lines">${list.offers.map(({ at, names }) =>
  line(`offer:${at}`, glyph(OFFERS[at][0]), esc(t(OFFERS[at][1], { names: listArg(names.slice(0, 3)) })))).join("")}</ul>`);

/** The one list of what it uses of the workbench, from choosing a way to the plugin in use. */
export function usesView(list: StudioUses | null, { counting = false, asking = false, link = "" }: { readonly counting?: boolean; readonly asking?: boolean; readonly link?: string } = {}): string {
  if (!list) return "";
  const { uses, from } = list;
  if (!uses.length) return `<p class="as-note" ${key("uses")}>${esc(t("plugin-builder.page.uses.none"))}</p>`;
  const label = t(uses.every(({ state }) => state === "planned") ? "plugin-builder.page.uses.will" : "plugin-builder.page.uses.does", { count: uses.length }), lines = `<ul class="as-lines">${uses.map(use => useLine(use, from, asking)).join("")}</ul>`;
  return link ? `<div class="as-uses" ${key("uses")}>${heading(label, "", link)}${lines}</div>`
    : row("uses", label, `<div class="as-uses"${counting ? " data-counting" : ""}>${lines}</div>`, counting ? t("plugin-builder.page.uses.connected", { done: connected(list), all: uses.length }) : "");
}

/** One line, and only while something is being done: what it is, not which step of how many. */
export const nowView = (words: string, note = ""): string => `<p class="as-now" role="status" ${key("now")}>${renderStateRing({ state: "running", label: "" })}<span class="as-rise" ${key(`now:${words}`)}>${esc(words)}</span></p>${note ? `<p class="as-note" ${key("now-note")}>${esc(note)}</p>` : ""}`;

const RESULT = { passed: "plugin-builder.page.checks.passed", failed: "plugin-builder.page.checks.failed", unverifiable: "plugin-builder.page.checks.unverifiable" } as const;
const requirementMark = ({ result }: StudioRequirementState): string => glyph(result === "passed" ? "check" : result === "failed" ? "x" : result === "unverifiable" ? "eye" : "circle");
const issueNames: Readonly<Record<string, string>> = {
  clipped: "plugin-builder.page.proof.clipped", missing: "plugin-builder.page.proof.missing", blocked: "plugin-builder.page.proof.blocked",
  covered: "plugin-builder.page.proof.covered", contrast: "plugin-builder.page.proof.contrast", focus: "plugin-builder.page.proof.focus", overflow: "plugin-builder.page.proof.overflow",
};
/** What an action goes by to the person; nobody is shown its id. */
const actionName = ({ action }: { readonly action?: string }): string => action === undefined ? t("plugin-builder.page.proof.an-action") : t("common.punctuation.quoted", { value: action });
function checks(one: StudioRequirementState, builds: StudioFacts["builds"]): string {
  const note = (text: string) => `<span class="as-why">${esc(text)}</span>`;
  if (one.carried_from) {
    const from = builds.find(({ version }) => version === one.carried_from);
    return from ? note(t("plugin-builder.page.proof.earlier", { at: dateArg(from.created_at, "month-day-time") })) : "";
  }
  if (!one.verification) return "";
  const steps = one.verification.steps.map(step => {
    const status = t(step.ok ? "plugin-builder.page.checks.passed" : "plugin-builder.page.checks.failed");
    switch (step.kind) {
      case "invoke": return step.refused !== undefined ? note(t("plugin-builder.page.proof.refused", { action: actionName(step), status })) : note(step.completed && step.checks ? t("plugin-builder.page.proof.compared", { action: actionName(step), matched: step.matched!, total: step.checks })
        : t("plugin-builder.page.proof.action", { action: actionName(step), status }))
        + (step.counts ?? []).map(({ expected, actual }) => note(t("plugin-builder.page.proof.count", { expected, actual }))).join("");
      case "tables": return note(t("plugin-builder.page.proof.tables", { count: step.rows!, status }));
      case "reopen": return note(t("plugin-builder.page.proof.reopen", { status }));
      case "click": case "press": case "drag": case "scroll": {
        const visible = t((step.visible ?? step.ok) ? "plugin-builder.page.checks.passed" : "plugin-builder.page.checks.failed");
        const control = note(t("plugin-builder.page.proof.control", { status: visible }));
        return !step.capability_id ? control : control + note(t("plugin-builder.page.proof.action", { action: actionName(step),
          status: t(step.completed ? "plugin-builder.page.checks.passed" : "plugin-builder.page.checks.failed") }));
      }
      case "layout": {
        const samples = step.layout ?? [], failed = samples.filter(sample => sample.issues.length);
        if (!failed.length) return note(t("plugin-builder.page.proof.layout", { count: samples.length, status }));
        return failed.map(sample => note(t("plugin-builder.page.proof.problem", { width: sample.width,
          theme: t(sample.theme === "light" ? "plugin-builder.page.proof.light" : "plugin-builder.page.proof.dark"),
          issues: listArg(sample.issues.map(issue => t(issueNames[issue]!))) }))).join("");
      }
    }
  });
  if (one.result === null && !one.stuck) steps.push(note(t("plugin-builder.page.proof.incomplete")));
  return steps.join("");
}

function requirementLine(given: StudioRequirementState, { qa: { version }, builds }: Pick<StudioFacts, "qa" | "builds">): string {
  const said = given.person?.version === version ? given.person : undefined, stuck = given.result === null || given.result === "failed" ? given.stuck : undefined, one = stuck ? { ...given, result: "failed" as const } : given;
  return line(`need:${one.requirement_id}`, requirementMark(one), `${esc(one.statement)}<span class="as-why">${esc(said ? t(said.result === "right" ? "plugin-builder.page.checks.you-right" : "plugin-builder.page.checks.you-wrong") : one.evidence ?? one.expected)}</span>${checks(one, builds)}`,
    esc(one.result === null || said ? "" : stuck ? t("plugin-builder.page.checks.stuck", { count: stuck }) : t(RESULT[one.result])));
}

/** What is being made, as it was agreed: said while it is made, each with its mark once it was seen to hold. */
const willView = ({ qa }: StudioFacts): string => !qa.requirements.length ? "" : row("will", t("plugin-builder.page.will"), `<ul class="as-lines">${qa.requirements.map(one =>
  line(`will:${one.requirement_id}`, one.result === "passed" ? `<span class="as-pop">${glyph("check")}</span>` : glyph("circle"), esc(one.statement), one.via === "person" ? esc(t("plugin-builder.page.checks.unverifiable")) : "", one.result === "passed")).join("")}</ul>`);

const NAMED = 6;
/**
 * What was built, read from its own package and never from what the assistant says of it: the pages it has, what it does, and where that is
 * not what was agreed: more than the plan named, or less.
 */
function madeView(facts: StudioFacts): string {
  if (!facts.uses?.made) return "";
  const { pages, does } = facts.uses.made, { added, left, later } = against(facts), said = (list: readonly StudioUse[]) => list.map(nameOf);
  const names = (name: string, icon: PluginIconName, words: string, all: readonly string[]) => all.length ? line(`made:${name}`, glyph(icon), esc(t(words, { names: listArg(all) })), "", false) : "";
  return row("made", t("plugin-builder.page.made"), `<ul class="as-lines">${pages.length ? names("pages", "panel", "plugin-builder.page.made.pages", pages) : line("made:pages", glyph("sparkles"), esc(t("plugin-builder.page.made.no-page")), "", false)}`
    + does.slice(0, NAMED).map(name => line(`made:does:${name}`, glyph("check"), esc(name))).join("") + (does.length > NAMED ? line("made:more", glyph("more"), esc(t("plugin-builder.page.made.more", { count: does.length - NAMED })), "", false) : "")
    + names("added", "circle-alert", "plugin-builder.page.made.added", said(added)) + names("left", "circle", "plugin-builder.page.made.left", said(left))
    + (facts.qa.look === null && facts.qa.drawn.length ? line("made:drawn", glyph("circle-alert"), esc(t("plugin-builder.page.look.left", { count: facts.qa.drawn.length })), "", false) : "") + names("later", "circle", "plugin-builder.page.made.later", later) + "</ul>");
}
/** What was agreed, against what QA saw of this build: how many hold in one line, and which when it is opened. */
const agreedView = ({ qa, builds }: StudioFacts): string => !qa.requirements.length ? "" : renderCollapsible({ className: "as-fold", attrs: { "data-reading-key": "agreed" },
  summary: t("plugin-builder.page.made.agreed", { all: qa.requirements.length, seen: qa.requirements.filter(({ result }) => result === "passed").length }), body: `<ul class="as-lines">${qa.requirements.map(one => requirementLine(one, { qa, builds })).join("")}</ul>` });

/** What only the person can see: said once, with the two answers beside it. */
function lookAtView({ installed, qa }: StudioFacts, { onTrial, answering }: PanelState): string {
  if (!installed?.current || !qa.version || installed.version !== qa.version || installed.content !== onTrial) return "";
  const all = toLookAt(qa);
  const answer = (id: string, result: "right" | "wrong") => {
    const saving = answering?.get(id);
    return press("seen", t(result === "right" ? "plugin-builder.page.look.right" : "plugin-builder.page.look.wrong"),
      { variant: "secondary", value: `${id} ${result} ${qa.version} ${onTrial}`, loading: saving === result, disabled: saving !== undefined && saving !== result });
  };
  return !all.length ? "" : `<div ${key("look")}>${heading(t("plugin-builder.page.look"))}${all.map(one => `<div class="as-look" ${key(`look:${one.requirement_id}`)}>${renderStateRing({ state: "answer", label: "" })}<span>${esc(one.expected)}</span><span class="as-buttons">${answer(one.requirement_id, "right")}${answer(one.requirement_id, "wrong")}</span></div>`).join("")}</div>`;
}

/** What they found wrong in what they are trying, until another version is there: its answer is to have it changed. */
function fixView({ qa, builds }: StudioFacts, { working, busy }: PanelState): string {
  const wrong = foundWrong(qa);
  return !wrong.length || working || busy === "sheet" ? "" : `<div ${key("fix")}><ul class="as-lines">${wrong.map(one => requirementLine(one, { qa, builds })).join("")}</ul>${buttons(press("fix", t("plugin-builder.page.update.mend"), { variant: "primary", size: "md", loading: busy === "fix" }))}</div>`;
}

/** The last one that worked is not in use: what was found as it was tried in its place, or else how far it is, each thing said once on the screen. */
function newerWords(facts: StudioFacts, { stopped }: PanelState): string {
  const found = facts.installed?.found;
  return found ? t("plugin-builder.page.update.found", { reason: found }) : t(done(facts) ? "plugin-builder.page.update.waits" : leavesBehind(facts.qa) ? "plugin-builder.page.update.misfits" : facts.qa.previous ? "plugin-builder.page.update.previous"
    : stopped === null ? "plugin-builder.page.update.unfinished" : "plugin-builder.page.update.newer");
}
/** What the press for having that mended says for the person: a version that was only tried on a copy may have nothing wrong with it. */
export const mendWords = ({ renewal, found }: NonNullable<StudioFacts["installed"]>): string => renewal?.state === "kept" ? t("plugin-builder.page.update.mend.said", { reason: renewal.reason }) : t("plugin-builder.page.update.found.said", { reason: found ?? "" });
const goOn = (busy: string | null): string => press("go-on", t("plugin-builder.page.go-on"), { variant: "secondary", loading: busy === "go-on" });
/** Another version is there than the one in use: how it is with it, and the press that puts it in. */
function waitingView(facts: StudioFacts, state: PanelState): string {
  const { installed } = facts, { busy } = state;
  // The round is over and what came of it is not read yet: how far it is, is not known for that moment.
  if (!installed || installed.current || state.working || busy === "sheet" || state.live && agentRoundOver(state.live)) return "";
  const { renewal } = installed;
  if (renewal?.state === "renewing") return nowView(t("plugin-builder.page.update.renewing"));
  // What stopped it has its own line with the way to go on; where nothing says so, that way is here.
  const unfinished = !renewal && !done(facts), wrong = renewal?.state === "kept" || !!installed.found, resumes = unfinished && state.stopped === null && !working(facts);
  const said = renewal?.state === "asks_more" ? t("plugin-builder.page.update.asks-more") : renewal?.state === "kept" ? t(renewal.lost ? "plugin-builder.page.update.lost" : "plugin-builder.page.update.kept", { reason: renewal.reason }) : newerWords(facts, state);
  return `<div class="as-look" ${key("update")}>${renderStateRing({ state: "answer", label: "" })}<span>${esc(said)}</span><span class="as-buttons">${wrong ? press("mend", t("plugin-builder.page.update.mend"), { variant: "secondary", loading: busy === "mend" }) : resumes ? goOn(busy) : ""}${press("swap", t(wrong ? "plugin-builder.page.update.try-anyway" : unfinished ? "plugin-builder.page.update.try-first" : "plugin-builder.page.update.swap"), { variant: "secondary", loading: busy === "swap" })}</span></div>`;
}

/**
 * Tables the person handed over that are not in what they use: it was cut off, or the team put them to use after it was installed. Theirs to put
 * in; and where an earlier file by the same name is in, what goes with it is said before they swap the two.
 */
function tablesView({ installed }: StudioFacts, { working, busy }: PanelState): string {
  if (!installed || working || busy === "sheet") return "";
  const { tables_waiting: count, tables_replacing: again, tables_untaken: untaken } = installed;
  const ask = (name: string, words: string, act: string, label: string) => `<div class="as-look" ${key(name)}>${renderStateRing({ state: "answer", label: "" })}<span>${esc(words)}</span><span class="as-buttons">${press(act, label, { variant: "secondary", loading: busy === act })}</span></div>`;
  return (count ? ask("tables", t("plugin-builder.page.tables.waiting", { count }), "put-in", t("plugin-builder.page.tables.put-in")) : "")
    + (again.length ? ask("tables-again", t("plugin-builder.page.tables.again", { names: listArg(again) }), "swap-tables", t("plugin-builder.page.tables.swap")) : "")
    + (untaken.length ? `<p class="as-line" ${key("tables-untaken")}>${esc(t("plugin-builder.page.tables.untaken", { names: listArg(untaken) }))}</p>` : "");
}

/** For whoever wants to see how: the way it was chosen, what it uses, what was tried, what it was before. Nothing where there is nothing yet. */
function detailsView(facts: StudioFacts, stage: StudioStage): string {
  const { plan, qa, builds, uses } = facts, option = plan.plan?.options.find(one => one.id === plan.chosen.option),
    // The latest that worked is no earlier one, except where the source has gone on from it and does not work: then it is what there is to go back to.
    earlier = builds.slice(qa.previous ? 0 : 1);
  const body = (option ? `${heading(t("plugin-builder.page.details.way"))}<p class="as-line">${esc(option.title)}<span class="as-why">${esc(option.why)}</span></p>` : "")
    + (stage === "make" || stage === "pick" || uses?.from === "plan" ? "" : usesView(uses, facts.installed ? { link: `<a href="${esc(`/settings/plugins?plugin=${facts.draft.plugin_uuid}`)}">${esc(t("plugin-builder.page.uses.manage"))}</a>` } : {}))
    + (!builds.length || stage === "make" ? "" : `${heading(t("plugin-builder.page.own.title"))}<p class="as-line">${esc(qa.look !== null ? t("plugin-builder.page.look.own", { asked: qa.look }) : qa.drawn.length ? t("plugin-builder.page.look.left", { count: qa.drawn.length }) : t("plugin-builder.page.look.board"))}</p>`)
    + (earlier.length ? `${heading(t("plugin-builder.page.details.earlier"))}<ul class="as-lines">${earlier.map(build => line(`build:${build.kept_id}`, glyph("history"), `${esc(build.words ?? t("plugin-builder.page.details.no-words"))}<span class="as-whose">${esc(format.date(build.created_at, "month-day-time"))}</span>`, press("back-to", t("plugin-builder.page.details.back-to"), { icon: "undo", iconOnly: true, value: build.version, attrs: { title: t("plugin-builder.page.details.back-to") } }))).join("")}</ul>` : "");
  return !body ? "" : renderCollapsible({ summary: t("plugin-builder.page.details"), body, className: "as-details", attrs: { "data-reading-key": "details" } });
}

/** Which turn of the conversation is shown, and the way to the one before and after it. */
export const turnsView = (at: number, all: number): string => {
  const step = (to: number, name: PluginIconName, label: string) => press("turn", label, { icon: name, iconOnly: true, value: String(to), disabled: to < 0 || to >= all, attrs: { title: label } });
  return `${step(at - 1, "chevron-left", t("plugin-builder.page.turns.before"))}<span>${esc(t("plugin-builder.page.turns.of", { at: at + 1, all }))}</span>${step(at + 1, "chevron-right", t("plugin-builder.page.turns.after"))}`;
};

export interface PanelState { /** A plugin in use that is being changed. */ readonly change: ChangeFacts & Pick<ChangeState, "stays" | "trying" | "shown">; readonly stage: StudioStage; readonly onTrial: string | null; readonly working: boolean; readonly now: string; readonly picking: Picking; readonly drawing: boolean; readonly busy: string | null; /** Requirements whose person confirmation is currently being saved. */ readonly answering?: ReadonlyMap<string, "right" | "wrong">; readonly stopped: string | null; /** The round as it is followed, ahead of what was read. */ readonly live?: AgentRunView | null; /** The project the person tried it on a copy of last, which does not have it yet, or has by now. */ readonly join?: { readonly name: string; readonly joined: boolean } | null }

/** A draft just opened, before anything of it is read. */
export const openingView = (): string => nowView(t("plugin-builder.page.now.reading"));

/** What the person can do about each way a model's answer can fail: look at its settings, wait, or ask for something else. */
const MODEL_STOPS: Readonly<Record<ModelProviderCheckReason, string>> = {
  key_rejected: "plugin-builder.page.stopped.model", permission_denied: "plugin-builder.page.stopped.model", request_refused: "plugin-builder.page.stopped.model", keyless_remote: "plugin-builder.page.stopped.model", check_failed: "plugin-builder.page.stopped.model",
  quota_exhausted: "plugin-builder.page.stopped.model-limit", rate_limited: "plugin-builder.page.stopped.model-limit",
  provider_failed: "plugin-builder.page.stopped.model-away", unreachable: "plugin-builder.page.stopped.model-away", timed_out: "plugin-builder.page.stopped.model-away", response_invalid: "plugin-builder.page.stopped.model-away",
  context_overflow: "plugin-builder.page.stopped.model-room", content_refused: "plugin-builder.page.stopped.model-refused", output_truncated: "plugin-builder.page.stopped.model-cut",
};
/** Why the last round is not going on, where that is not simply its end. It is told by its kind: `stop_reason` is written for developers. */
export function stoppedWhy(facts: StudioFacts, live?: AgentRunView | null): string | null {
  const latest = latestRound(facts, live);
  if (asked(facts, live).length) return null;
  if (facts.session?.recovery || facts.resting) return t("plugin-builder.page.stopped.cut-off");
  if (facts.stopped && !working(facts, live)) return t("plugin-builder.page.stopped.by-you");
  if (!latest || !agentRoundOver(latest) || latest.phase === "completed") return null;
  if (stoppedByPerson(latest)) return t("plugin-builder.page.stopped.by-you");
  return t(latest.model_failure ? MODEL_STOPS[latest.model_failure] : "plugin-builder.page.stopped.failed");
}

const buttons = (...all: string[]): string => `<div class="as-buttons">${all.join("")}</div>`;
/**
 * What a screen is about, and the one thing to do there: it stands first and alone in full ink, and all else falls back behind it. While the
 * assistant is finding out what is wanted that is what the person said, so there is nothing to put before it.
 */
export function headView(facts: StudioFacts, state: PanelState): string {
  const { stage } = state;
  if (state.busy === "sheet") return standing(facts, state);
  // What it is going to be, and then what it is, stands with how it is with it, before anything that was said of it.
  const previous = facts.qa.previous && !state.working ? `<p class="as-note" ${key("previous")}>${esc(t("plugin-builder.page.ready.previous"))}</p>` : "";
  return previous + standing(facts, state) + (stage === "make" || stage === "halted" && !facts.builds.length ? willView(facts) : stage === "halted" || stage === "ready" || stage === "trial" || stage === "kept" ? wrongView(facts) + (stage === "trial" ? lookAtView(facts, state) : "") + (stage === "trial" || stage === "kept" ? fixView(facts, state) : "") + madeView(facts) + agreedView(facts) : "");
}
const wrongView = ({ qa, builds }: StudioFacts): string => { const bad = notDone(qa); return !bad.length ? "" : `<ul class="as-lines" ${key("bad")}>${bad.map(one => requirementLine(one, { qa, builds })).join("")}</ul>`; };
function standing(facts: StudioFacts, state: PanelState): string {
  const { stage, busy } = state, { plan } = facts.plan, now = state.working ? nowView(state.now) : "", place = `<div data-sheet ${key("sheet")}></div>`;
  const halted = state.stopped === null ? "" : `<p class="as-note" ${key("stopped")}>${esc(state.stopped)}</p>`;
  // What they use runs on whatever became of a change to it: that is said above it, with the way to go on.
  const change = halted && `<div class="as-look" ${key("stopped")}>${renderStateRing({ state: "answer", label: "" })}<span>${esc(state.stopped!)}</span><span class="as-buttons">${goOn(busy)}</span></div>`;
  switch (stage) {
    case "talk": return "";
    case "pick": return busy === "sheet" ? place : change + (plan && !state.drawing ? (doesSomething(facts) ? lead(t("plugin-builder.page.pick.built"), t("plugin-builder.page.pick.built.note")) : "") + waysView(plan, state, doesSomething(facts)) : "") + place + `<div data-pad ${key("pad")}></div>` + now;
    case "make": return state.working ? nowView(state.now, t("plugin-builder.page.now.meanwhile")) : "";
    case "halted": return lead(t("plugin-builder.page.halted.title"), t("plugin-builder.page.halted.note")) + halted + place + (busy === "sheet" ? "" : buttons(press("go-on", t("plugin-builder.page.go-on"), { variant: "primary", size: "md", loading: busy === "go-on" }),
      facts.builds.length ? press("try", t("plugin-builder.page.halted.try"), { variant: "secondary", size: "md", loading: busy === "try" }) : ""));
    case "ready": {
      const { qa } = facts, pending = toLookAt(qa), unchecked = unseen(qa).length;
      const complete = !qa.previous && qa.version && !qa.drawn.length && qa.requirements.length && qa.requirements.every(one => one.result === "passed");
      const title = notDone(qa).length ? t("plugin-builder.page.ready.partly")
        : complete ? t("plugin-builder.page.ready.title") : t("plugin-builder.page.ready.try-now");
      const check = pending.length ? `<div ${key("pending")}>${heading(t("plugin-builder.page.ready.check", { count: pending.length }))}<ul class="as-lines">${pending.map(one => `<li>${esc(one.expected)}</li>`).join("")}</ul></div>` : "";
      return lead(title, t("plugin-builder.page.ready.note")) + check
        + (unchecked ? `<p class="as-note" ${key("unseen")}>${esc(t("plugin-builder.page.ready.unseen", { count: unchecked }))}</p>` : "")
        + change + place + (busy === "sheet" ? "" : buttons(press("try", t("plugin-builder.page.ready.try"), { variant: "primary", size: "md", loading: busy === "try" })));
    }
    case "trial": {
      const lost = renewalLost(facts);
      return now + change + (busy === "sheet" ? "" : cutOf(state)) + waitingView(facts, state) + tablesView(facts, state)
        + (lost ? "" : lead(t(foundWrong(facts.qa).length && !state.working ? "plugin-builder.page.trial.wrong" : "plugin-builder.page.trial.title"), t("plugin-builder.page.trial.note")))
        + place + (busy === "sheet" || lost ? "" : buttons(press("keep", t("plugin-builder.page.trial.keep"), { variant: "secondary", size: "md", loading: busy === "keep" })));
    }
    case "kept": {
      const { removals, update, after } = state.change, newer = !!facts.installed && !facts.installed.current && !state.working && facts.builds.length > 0;
      if (busy === "sheet") return now + place;
      const cut = removals ? cutOf(state) : "", back = after?.earlier?.went_back === true, unfinished = !done(facts);
      // While they are asked what may go, that is what the screen is about. Then how the new version did with what they keep, and else what they use.
      const main = cut ? "" : !newer ? lead(...inUse(facts, after?.earlier?.previous !== undefined && !back)) + (after && !state.working ? afterView(after, state) : "")
        : state.change.trying ? nowView(t("plugin-builder.page.update.trying"), t("plugin-builder.page.update.trying-note"))
          : updateView(update, { busy, ...state.change, unfinished: unfinished ? newerWords(facts, state) : null, resumes: unfinished && state.stopped === null && !working(facts), gone: facts.qa.removed?.filter(({ gone }) => gone) ?? [] }, back);
      return now + change + cut + joinView(state, busy) + main + tablesView(facts, state) + place;
    }
  }
}

const cutOf = (state: PanelState): string => state.change.removals ? cutView(state.change.removals, state) : "";
/** What they use, by how it got there: kept after a trial, a version put in the place of another, or one whose source is written anew. */
const inUse = ({ builds }: StudioFacts, switched: boolean): [string, string] => !builds.length ? [t("plugin-builder.page.rewrite.title"), t("plugin-builder.page.rewrite.note")]
  : switched ? [t("plugin-builder.page.after.title"), t("plugin-builder.page.after.note")] : [t("plugin-builder.page.kept.title"), t("plugin-builder.page.kept.note")];

/** Below the conversation: what else is known of the draft now. */
export function panelView(facts: StudioFacts, state: PanelState): string {
  const { stage, busy } = state, { plan } = facts.plan, details = detailsView(facts, stage);
  switch (stage) {
    case "talk": return (plan ? stepsView(plan) : "") + (state.working ? nowView(state.now) : "")
      + (state.stopped === null ? "" : `<p class="as-note" ${key("stopped")}>${esc(state.stopped)}</p>${buttons(goOn(busy))}`) + details;
    case "pick": return !plan ? "" : stepsView(plan, true) + pagesView(plan, state.picking.later) + rulesView(plan, state.picking) + usesView(facts.uses, { asking: true })
      + (state.drawing ? "" : row("own", t("plugin-builder.page.own.title"), `<p class="as-own">${esc(t("plugin-builder.page.own.note"))}</p>${buttons(press("picture", t("plugin-builder.page.own.picture"), { variant: "secondary", icon: "image" }), press("draw", t("plugin-builder.page.own.draw"), { variant: "secondary", icon: "edit" }))}`)) + details;
    // Before there is a build, only a plan says what it will use: without one nothing is known yet, and nothing is said.
    case "make": return (plan || facts.builds.length ? usesView(facts.uses, { counting: true }) : "") + details;
    case "halted": return details;
    case "ready": return offersView(facts.uses) + details;
    case "trial": return details;
    case "kept": return offersView(facts.uses) + details;
  }
}

/** What the draft is tried with: what is really theirs (`own`), once it is installed; the start data; or a copy of one of the person's spaces. */
export type OnData = { readonly kind: "own" } | { readonly kind: "start" } | { readonly kind: "space"; readonly space: string; readonly name: string };
/** The names of plugins and spaces as they stand in a sentence. */
export const quoted = (names: readonly string[]) => listArg(names.map(name => t("common.punctuation.quoted", { value: name })));
/** Whether the plugins the draft works with are used in a space, and so would have something in them. */
function usesWords({ uses }: StudioSpace): string {
  const [there, not] = [uses.filter(({ used }) => used), uses.filter(({ used }) => !used)].map(all => quoted(all.map(({ name }) => name))) as [ReturnType<typeof quoted>, ReturnType<typeof quoted>];
  return !uses.length ? "" : uses.every(({ used }) => used) ? t("plugin-builder.page.data.uses", { names: there }) : uses.some(({ used }) => used) ? t("plugin-builder.page.data.uses-some", { names: there, lacks: not }) : t("plugin-builder.page.data.uses-none", { lacks: not });
}
/** What the person can try it with, in the tool's place: the start data, their own space, then their projects, the one they were in last first. */
export function dataView({ spaces, on, installed }: { readonly spaces: readonly StudioSpace[] | null; readonly on: OnData; readonly installed: boolean }): string {
  const at = on.kind === "space" ? on.space : on.kind;
  const row = (value: string, name: string, hint: string, act = t("plugin-builder.page.data.use")) => renderObjectRow({ name, ...(hint ? { hint } : {}), attrs: { "data-reading-key": `data:${value}` },
    action: value === at ? renderBadge({ label: t("plugin-builder.page.data.using") }) : press("use", act, { variant: "secondary", value, attrs: { "data-name": name } }) });
  return `<div class="as-data"><h2 class="as-lead">${esc(t("plugin-builder.page.data.title"))}</h2><p class="as-note">${esc(t(installed ? "plugin-builder.page.data.note-installed" : "plugin-builder.page.data.note"))}</p><div>${row("start", t("plugin-builder.page.data.start"), t("plugin-builder.page.data.start-hint"))}${spaces === null ? "" : spaces.map(one =>
    installed && one.space === PERSONAL_SPACE_PROJECT_ID ? row("own", one.name, t("plugin-builder.page.data.real-hint"), t("plugin-builder.page.data.to-real")) : row(one.space, one.name, usesWords(one))).join("")}</div>${spaces === null ? nowView(t("plugin-builder.page.data.reading")) : ""}</div>`;
}
/** What is missing beside the draft on a copy: a plugin that did not start before one that the space does not use, and one thing at a time. */
export function besideWords({ beside }: StudioSpacePreview, name: string): string {
  const of = (state: string) => beside.filter(one => one.state === state).map(one => one.name), [stopped, empty] = [of("stopped"), of("empty")];
  return stopped.length ? t("plugin-builder.page.data.stopped", { names: quoted(stopped) }) : empty.length ? t("plugin-builder.page.data.empty", { name, names: quoted(empty) }) : "";
}
/** Why there is no copy, or why the next build did not go in on the one that `stays`, and what there is to do. What the plugin itself said of it is for the person alone; the team is told the step. */
export function spaceTrouble({ problems: [problem], short }: StudioSpacePreview, name: string, stays: boolean): readonly [words: string, ways: string] {
  // The disk, or the copying: neither lies with the draft, and the platform has the words for it.
  if (!problem || short !== undefined || problem.code === "copy-failed") return [problem?.text ?? t("plugin-builder.page.tool.cannot-show"), ""];
  const own = problem.text_key !== undefined && !/^(?:workbench|common)\./u.test(problem.text_key) ? problem.text : "", step = problem.code === "start-failed" ? "start" : "prepare";
  const said = stays ? t(step === "start" ? "plugin-builder.page.data.stays-start" : "plugin-builder.page.data.stays-prepare") : t(step === "start" ? "plugin-builder.page.data.failed-start" : "plugin-builder.page.data.failed-prepare", { name });
  // However much it says, it takes a few lines and is read on by scrolling.
  const reason = own && `<p class="as-reason"${own.length > 90 ? ' tabindex="0"' : ""}>${esc(own)}</p>`;
  return [said, reason + press("data-mend", t("plugin-builder.page.update.mend"), { variant: "secondary", value: `${step} ${problem.code}` })];
}
/** Kept for good, it can go into the project whose copy they tried it on: there it works with what is really there. */
function joinView({ join }: PanelState, busy: string | null): string {
  return !join || busy === "sheet" ? "" : `<div class="as-look" ${key("join")}>${join.joined ? "" : renderStateRing({ state: "answer", label: "" })}<span>${esc(t(join.joined ? "plugin-builder.page.join.done" : "plugin-builder.page.join.note", { name: join.name }))}</span>${join.joined ? ""
    : `<span class="as-buttons">${press("join", t("plugin-builder.page.join", { name: join.name }), { variant: "primary", size: "md", loading: busy === "join" })}</span>`}</div>`;
}

/** Where the tool will stand, or cannot stand now: its name, alone on the page's own ground, and one line of how it is with it. */
export const cardView = (name: string, note: string, more = ""): string => `<div class="as-card"><h2 class="as-name" aria-label="${esc(name)}">${named(name)}</h2><p class="as-note">${esc(note)}</p>${more}</div>`;

export function codeView(files: readonly StudioDraftFile[], open: string | null, text: string | null): string {
  return `<div class="as-code"><nav aria-label="${esc(t("plugin-builder.page.code.files"))}">${files.map(file => `<button type="button" data-act="file" data-value="${esc(file.path)}" aria-current="${file.path === open}">${esc(file.path)}</button>`).join("")}</nav><pre tabindex="0" translate="no"><code>${esc(text ?? "")}</code></pre></div>`;
}
