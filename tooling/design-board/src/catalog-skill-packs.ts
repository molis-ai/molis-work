import { escapeHtml, icon, renderButton, renderEmpty, renderRadioGroup, renderStatusMark, type MwStatusTone, type StateRingState, renderSkillLine, renderSkillWhy, renderAttrs, renderBadge, renderCheckbox, type AttrValue, type PluginIconName, type MwButtonOptions, renderAlert, renderField, renderKept, renderStepDot, renderTextarea } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderCollapsible, renderToggleGroup, renderMenuGroup, renderMenuItem, CAPABILITY_PACK_STYLES, renderSaveBar, renderAskRow, renderCells, renderDetailTrail, renderIconCounts, renderItemGroup, renderLeaveBar, renderNowBlock, renderPickRow, renderPlaceholderList, renderReplayGrid, renderStateRows, renderTextCount, renderUsage, type NowMenu, type ReplayCell } from "@molis-ai/molis-work-design-system";
import { section, specimen, type CatalogSay } from "./catalog-parts.js";

// The board's samples for skill packs (docs/design/skill-packs/README.md「组件板新增」): made-up skills drawn with the parts whose rules
// the product serves (`styles/skill-packs.ts`).


type Mode = "off" | "auto" | "manual";
interface Unavailable {
  /** The status mark's word (README「状态标记的色调」). */
  readonly word: string;
  /** What happened, in the person's words (README「用不了」). */
  readonly why: string;
  /** The one thing that can be done about it, if any. */
  readonly fix?: string;
  /** The files need repair before the setting can change. */
  readonly needsRepair?: boolean;
  /** The plugin is off: the setting cannot be changed until it is on again. */
  readonly locked?: boolean;
}
interface Skill {
  readonly id: string;
  readonly name: string;
  readonly what: string;
  readonly pack: string;
  readonly mode: Mode;
  readonly unavailable?: Unavailable;
  readonly when: string;
  readonly tools: readonly string[];
  readonly files: readonly { readonly path: string; readonly role: string; readonly size: string }[];
  readonly used: string;
}

const MODE_WORD: Record<Mode, string> = { off: "workbench.skill-picks.state-off", auto: "workbench.skill-picks.state-auto", manual: "workbench.skill-picks.state-manual" };
const MODE_SAYS: Record<Mode, string> = {
  off: "workbench.catalog-skill-packs.off-never-used",
  auto: "workbench.catalog-skill-packs.automatic-ai-picks-it-when-a-task-fits",
  manual: "workbench.catalog-skill-packs.manual-only-used-only-when-you-name-it",
};

/** The skills the specimens show (made up; nothing is read from a Home). Every text is still Chinese: `say` turns it. */
function skills(say: CatalogSay): { readonly weekly: Skill; readonly minutes: Skill; readonly invoice: Skill; readonly schedule: Skill; readonly contract: Skill } {
  return {
    weekly: { id: "weekly", name: say("workbench.catalog-skill-packs.write-the-weekly-review"), what: say("workbench.catalog-skill-packs.every-friday-puts-the-week-s-progress-risks"), pack: say("workbench.catalog-skill-packs.weekly-reports-and-reviews"), mode: "auto",
      when: say("workbench.catalog-skill-packs.when-the-week-s-work-needs-gathering-into"), tools: ["roadmap.list", "notebook.create"],
      files: [{ path: "templates/weekly.md", role: say("workbench.catalog-skill-packs.reference"), size: "2 KB" }], used: say("workbench.catalog-skill-packs.last-used-yesterday-17-40-assistant") },
    minutes: { id: "minutes", name: say("workbench.catalog-skill-packs.turn-a-meeting-recording-into-minutes-with-action"), what: say("workbench.catalog-skill-packs.after-a-meeting-turns-the-transcript-into-minutes"), pack: say("workbench.catalog-skill-packs.meeting-helper-transcripts-minutes-and-action-follow-up"), mode: "manual",
      when: say("workbench.catalog-skill-packs.when-a-meeting-is-over-and-there-is"), tools: ["files.read", "mail.send"],
      files: [{ path: "scripts/split-speakers.py", role: say("workbench.catalog-skill-packs.script-runs"), size: "6 KB" }], used: say("workbench.catalog-skill-packs.last-used-3-days-ago-coding") },
    invoice: { id: "invoice", name: say("workbench.catalog-skill-packs.sort-invoices"), what: say("workbench.catalog-skill-packs.reads-invoice-photos-into-a-table-filed-by"), pack: say("workbench.catalog-skill-packs.finance-tools"), mode: "off",
      when: say("workbench.catalog-skill-packs.when-invoice-photos-or-pdfs-come-in"), tools: ["files.read"], files: [], used: say("workbench.catalog-skill-packs.never-used") },
    schedule: { id: "meetings", name: say("workbench.catalog-skill-packs.schedule-a-meeting"), what: say("workbench.catalog-skill-packs.suggests-meeting-times-from-everyone-s-free-time"), pack: say("workbench.catalog-skill-packs.scheduling"), mode: "auto",
      unavailable: { word: say("workbench.settings-skills.unavailable-for-now"), why: say("workbench.catalog-skill-packs.no-calendar-connection-so-it-can-t-be"), fix: say("workbench.settings-skills.connect") },
      when: say("workbench.catalog-skill-packs.when-a-meeting-needs-a-time-everyone-is"), tools: ["calendar.free_busy"], files: [], used: say("workbench.catalog-skill-packs.last-used-last-week-assistant") },
    contract: { id: "contract", name: say("workbench.catalog-skill-packs.review-contract-clauses"), what: say("workbench.catalog-skill-packs.marks-the-risky-clauses-of-a-contract-one"), pack: say("workbench.catalog-skill-packs.legal-review"), mode: "auto",
      unavailable: { word: say("workbench.catalog-skill-packs.broken"), why: say("workbench.settings-skills.its-text-or-files-are-missing"), fix: say("workbench.settings-skills.reinstall"), needsRepair: true },
      when: say("workbench.catalog-skill-packs.when-a-contract-arrives-to-be-signed"), tools: ["files.read"], files: [{ path: "reference/clauses.md", role: say("workbench.catalog-skill-packs.reference"), size: "18 KB" }], used: say("workbench.catalog-skill-packs.never-used") },
  };
}

const mark = (name: Parameters<typeof icon>[0]) => `<span class="mw-mark" aria-hidden="true">${icon(name)}</span>`;
const ring = (mode: Mode): { tone: MwStatusTone; state: StateRingState } => mode === "off" ? { tone: "quiet", state: "paused" } : { tone: "idle", state: "ready" };

/** The setting's status mark, or the unavailable one, which is shown instead of it (the setting is kept). */
function statusOf(say: CatalogSay, skill: Skill): string {
  const u = skill.unavailable;
  // A narrow list can cut the mark's word; its whole word is on hover.
  if (u) return renderStatusMark({ label: u.word, tone: u.needsRepair ? "blocked" : "hold", state: u.needsRepair ? "blocked" : "unavailable", labelAttrs: { title: u.word } });
  return renderStatusMark({ label: say(MODE_WORD[skill.mode]), ...ring(skill.mode), labelAttrs: { title: say(MODE_WORD[skill.mode]) } });
}

/** 5 · The mark, why, and the one thing to do, as one paragraph. */
function statusLine(mark: string, why: string, fix?: string): string {
  return `<p class="mw-status-line">${mark}<span>${escapeHtml(why)}</span>${fix ? renderButton({ label: fix, variant: "link" }) : ""}</p>`;
}

/** 4 · An alert with its next steps under its words (renderAlert draws the title and the words). */
function alertWithActions(options: { tone: "danger" | "success" | "warning" | "info"; title: string; body: string; problems?: readonly string[]; actions: string }): string {
  const role = options.tone === "danger" ? "alert" : "status";
  const problems = options.problems?.length ? `<ul class="mw-alert__problems">${options.problems.map((line) => `<li>${line}</li>`).join("")}</ul>` : "";
  return `<div class="mw-alert mw-alert--${options.tone}" data-slot="alert" role="${role}"><strong>${escapeHtml(options.title)}</strong><p>${escapeHtml(options.body)}</p>${problems}<div class="mw-alert__actions">${options.actions}</div></div>`;
}

/** 1 · The three-way choice; disabled while the plugin is off or its files are missing. */
function choice(say: CatalogSay, skill: Skill, disabled = false): string {
  return renderToggleGroup({
    label: say("workbench.catalog-skill-packs.how-to-use-name", { name: skill.name }),
    items: (["off", "auto", "manual"] as const).map((mode) => ({ value: mode, label: say(MODE_WORD[mode]), current: skill.mode === mode, attrs: disabled ? { disabled: true } : {} })),
  });
}

function saveFailed(say: CatalogSay, skill: Skill): string {
  return alertWithActions({ tone: "danger", title: say("workbench.catalog-skill-packs.couldn-t-save"), body: say("workbench.catalog-skill-packs.name-is-still-mode-nothing-changed", { name: skill.name, mode: say(MODE_WORD[skill.mode]) }),
    actions: renderButton({ label: say("common.control.retry"), variant: "secondary", size: "sm" }) });
}

/** 1 · One row of the enable step: the words, then the choice under them (and what stops it, or a failed save). */
function choiceRow(say: CatalogSay, skill: Skill, options: { locked?: Unavailable; failed?: boolean } = {}): string {
  const locked = options.locked;
  const under = `${choice(say, skill, Boolean(locked))}${options.failed ? saveFailed(say, skill) : ""}`;
  const why = locked ? statusLine(renderStatusMark({ label: locked.word, tone: locked.needsRepair ? "blocked" : "hold", state: locked.needsRepair ? "blocked" : "unavailable" }), locked.why, locked.fix) : "";
  return `<li class="mw-item mw-item--stack"${locked ? " data-off" : ""}>${mark("book")}<span><strong>${escapeHtml(skill.name)}</strong><small>${escapeHtml(skill.what)}</small>${why}</span><div class="mw-item__under">${under}</div></li>`;
}

export function itemChoiceSection(say: CatalogSay): string {
  const { weekly, minutes, invoice } = skills(say);
  const plugin: Unavailable = { word: say("workbench.settings-skills.unavailable-for-now"), why: say("workbench.catalog-skill-packs.plugin-legal-review-is-turned-off-so-it"), fix: say("workbench.home-plugin-page.enable-plugin"), locked: true };
  const broken: Unavailable = { word: say("workbench.catalog-skill-packs.broken"), why: say("workbench.settings-skills.its-text-or-files-are-missing"), fix: say("workbench.settings-skills.reinstall"), needsRepair: true };
  return section("item-choice", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-skill-packs.enabling-right-after-install-three-settings-each-off"), `<ul class="mw-items">${choiceRow(say, { ...weekly, mode: "off" })}${choiceRow(say, minutes)}${choiceRow(say, invoice)}</ul>`)}
    ${specimen(say("workbench.catalog-skill-packs.unavailable-the-three-settings-grey-out-the-status"), `<ul class="mw-items">${
      choiceRow(say, { ...invoice, name: say("workbench.catalog-skill-packs.review-contract-clauses"), what: say("workbench.catalog-skill-packs.marks-the-risky-clauses-of-a-contract-one"), mode: "auto" }, { locked: plugin })}${
      choiceRow(say, { ...invoice, name: say("workbench.catalog-skill-packs.make-a-quote"), what: say("workbench.catalog-skill-packs.makes-a-quote-pdf-from-a-template") }, { locked: broken })}</ul>`)}
    ${specimen(say("workbench.catalog-skill-packs.not-saved-said-in-place-the-setting-unchanged"), `<ul class="mw-items">${choiceRow(say, weekly, { failed: true })}</ul>`)}
  </div>`);
}

/** 2 · What a skill holds, inside its row's fold or in the detail. */
function facts(say: CatalogSay, skill: Skill, withExcerpt: boolean): string {
  const files = skill.files.length
    ? `<ul>${skill.files.map((file) => `<li><code>${escapeHtml(file.path)}</code><span>${escapeHtml(file.role)} · ${escapeHtml(file.size)}</span></li>`).join("")}</ul>`
    : `<span>${escapeHtml(say("workbench.settings-skills.no-included-files"))}</span>`;
  const excerpt = withExcerpt ? `<dt>${escapeHtml(say("workbench.settings-skills.start-of-the-text"))}</dt><dd><blockquote>${escapeHtml(say("workbench.catalog-skill-packs.first-list-the-goals-finished-this-week-then"))}</blockquote></dd>` : "";
  return `<dl class="mw-facts"><dt>${escapeHtml(say("workbench.settings-skills.when-to-use"))}</dt><dd>${escapeHtml(skill.when)}</dd><dt>${escapeHtml(say("workbench.catalog-skill-packs.declared-tools-a-note-not-a-permission"))}</dt><dd>${
    skill.tools.map((tool) => `<code>${escapeHtml(tool)}</code>`).join(" ")}</dd><dt>${escapeHtml(say("workbench.catalog-skill-packs.included-files"))}</dt><dd>${files}</dd>${excerpt}</dl>`;
}

function moreRow(say: CatalogSay, skill: Skill, open = false): string {
  const fold = renderCollapsible({ summary: say("workbench.settings-skills.details"), body: facts(say, skill, true), open, className: "mw-item__more" })
    .replace("<summary>", `<summary aria-label="${escapeHtml(say("workbench.catalog-skill-packs.details-name", { name: skill.name }))}">`);
  return `<li class="mw-item mw-item--stack">${mark("book")}<span><strong>${escapeHtml(skill.name)}</strong><small>${escapeHtml(skill.what)}</small></span>${fold}</li>`;
}

export function itemDetailsSection(say: CatalogSay): string {
  const { weekly, minutes, invoice } = skills(say);
  return section("item-details", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-skill-packs.install-review-each-opens-in-place"), `<ul class="mw-items">${moreRow(say, weekly, true)}${moreRow(say, invoice)}</ul>`)}
    ${specimen(say("workbench.catalog-skill-packs.a-long-name-runs-a-script"), `<ul class="mw-items">${moreRow(say, minutes, true)}</ul>`)}
  </div>`);
}

/** 3 · One entry of the list: the list item stays, a real button fills it. */
function pick(say: CatalogSay, skill: Skill, key: string, current: boolean): string {
  return `<li class="mw-item mw-item--pick"><button type="button" class="mw-item__pick" data-list-pick="${key}"${current ? ' aria-current="true"' : ""}>${mark("book")}<span><strong>${
    escapeHtml(skill.name)}</strong><small title="${escapeHtml(skill.pack)}">${escapeHtml(skill.pack)}</small></span><span class="mw-item__end">${statusOf(say, skill)}</span></button></li>`;
}

/** 3 · Everything about one entry; the choice is the three radios, each with what it means. */
function detail(say: CatalogSay, skill: Skill, key: string, shown: boolean): string {
  const u = skill.unavailable;
  const disabled = Boolean(u?.needsRepair || u?.locked);
  const radios = renderRadioGroup({ legend: say("workbench.catalog-skill-packs.how-to-use"), name: `${key}-mode`, items: (["off", "auto", "manual"] as const).map((mode) => ({ value: mode, label: say(MODE_SAYS[mode]), checked: skill.mode === mode })) });
  const why = u ? statusLine(statusOf(say, skill), u.why, u.fix) : "";
  return `<section class="mw-list-detail__detail" data-list-panel="${key}" aria-labelledby="${key}-title"${shown ? "" : " hidden"}${disabled ? " data-off" : ""}>
    ${renderButton({ label: say("workbench.catalog-skill-packs.all-skills"), variant: "ghost", size: "sm", icon: "chevron-left", className: "mw-list-detail__back", attrs: { "data-list-back": "" } })}
    <header><h3 id="${key}-title" tabindex="-1">${escapeHtml(skill.name)}</h3><p>${escapeHtml(skill.what)}</p></header>
    ${why}${disabled ? radios.replace("<fieldset ", "<fieldset disabled ") : radios}${facts(say, skill, false)}<p class="mw-list-detail__used">${escapeHtml(skill.used)}</p>
  </section>`;
}

function listDetail(say: CatalogSay, id: string, narrow: boolean): string {
  const list = Object.values(skills(say));
  const picks = list.map((skill, index) => pick(say, skill, `${id}-${skill.id}`, index === 0)).join("");
  const details = list.map((skill, index) => detail(say, skill, `${id}-${skill.id}`, index === 0)).join("");
  return `<div class="mw-list-detail" data-list-detail${narrow ? " data-list-detail-narrow" : ""}><div class="mw-list-detail__body"><div class="mw-list-detail__list" role="region" aria-label="${escapeHtml(narrow ? say("workbench.catalog-skill-packs.skills-narrow-specimen") : say("workbench.catalog-skill-packs.skills"))}"><ul class="mw-items">${picks}</ul></div>${details}</div></div>`;
}

export function listDetailSection(say: CatalogSay): string {
  const empty = renderEmpty({ icon: "book", title: say("workbench.catalog-skill-packs.no-skills-yet"), body: say("workbench.catalog-skill-packs.a-skill-is-a-way-of-doing-something"),
    action: `<div class="mw-empty__actions">${renderButton({ label: say("workbench.characters.import-local"), variant: "secondary", icon: "download" })}${renderButton({ label: say("workbench.catalog-skill-packs.open-plugin-market"), variant: "primary" })}</div>` });
  return section("list-detail", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-skill-packs.list-on-the-left-detail-on-the-right"), listDetail(say, "list-wide", false))}
    ${specimen(say("workbench.catalog-skill-packs.narrow-one-side-at-a-time-choosing-moves"), listDetail(say, "list-narrow", true))}
    ${specimen(say("workbench.catalog-skill-packs.no-skills-yet"), empty)}
  </div>`);
}

function skillAlertSpecimens(say: CatalogSay): string {
  const bad = alertWithActions({ tone: "danger", title: say("workbench.catalog-skill-packs.this-package-can-t-be-installed"), body: say("workbench.catalog-skill-packs.these-are-wrong-so-nothing-was-installed-and"),
    problems: [`<code>skills/meeting-notes/SKILL.md</code>${escapeHtml(say("workbench.catalog-skill-packs.not-in-the-package"))}`, `<code>skills/weekly/scripts/run.sh</code>${escapeHtml(say("workbench.catalog-skill-packs.declared-but-the-file-is-not-there"))}`],
    actions: renderButton({ label: say("workbench.catalog-skill-packs.choose-another-file"), variant: "secondary", size: "sm" }) });
  const failed = alertWithActions({ tone: "danger", title: say("workbench.catalog-skill-packs.couldn-t-save"), body: say("workbench.catalog-skill-packs.name-is-still-mode-nothing-changed", { name: say("workbench.catalog-skill-packs.write-the-weekly-review"), mode: say("workbench.skill-picks.state-auto") }), actions: renderButton({ label: say("common.control.retry"), variant: "secondary", size: "sm" }) });
  const done = alertWithActions({ tone: "success", title: say("workbench.catalog-skill-packs.installed-name-version", { name: say("workbench.catalog-skill-packs.weekly-reports-and-reviews"), version: "1.4" }), body: say("workbench.catalog-skill-packs.count-count-skill-skills-off-choose-which-to", { count: 4 }), actions: renderButton({ label: say("workbench.catalog-skill-packs.go-to-skills"), variant: "primary", size: "sm" }) });
  const two = alertWithActions({ tone: "warning", title: say("workbench.catalog-skill-packs.one-local-agent-skill"), body: say("workbench.catalog-skill-packs.tidy-repository-commits-runs-commands-on-this-computer"),
    actions: renderButton({ label: say("workbench.catalog-skill-packs.import-anyway"), variant: "secondary", size: "sm" }) + renderButton({ label: say("workbench.catalog-skill-packs.skip-this-one"), variant: "ghost", size: "sm" }) });
  const stack = (body: string) => `<div class="mw-keep-stack">${body}</div>`;
  return `${specimen(say("workbench.catalog-skill-packs.can-t-install-every-reason-listed"), stack(bad))}${specimen(say("workbench.client-events.could-not-save"), stack(failed))}${specimen(say("workbench.catalog-skill-packs.the-next-step-once-done"), stack(done))}${specimen(say("workbench.catalog-skill-packs.two-buttons-a-long-sentence"), stack(two))}`;
}

export function statusLinkSection(say: CatalogSay): string {
  const mode = (m: Mode) => `<p class="mw-status-line">${renderStatusMark({ label: say(MODE_WORD[m]), ...ring(m) })}</p>`;
  const hold = (word: string, why: string, fix?: string) => statusLine(renderStatusMark({ label: word, tone: "hold", state: "unavailable" }), why, fix);
  const blocked = (word: string, why: string, fix: string) => statusLine(renderStatusMark({ label: word, tone: "blocked", state: "blocked" }), why, fix);
  return section("status-link", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-skill-packs.in-use-and-not"), `${mode("auto")}${mode("manual")}${mode("off")}`)}
    ${specimen(say("workbench.catalog-skill-packs.unavailable-fixable-in-place"), `${hold(say("workbench.settings-skills.unavailable-for-now"), say("workbench.catalog-skill-packs.no-calendar-connection-so-it-can-t-be"), say("workbench.settings-skills.connect"))}${hold(say("workbench.settings-skills.unavailable-for-now"), say("workbench.catalog-skill-packs.missing-name", { name: say("workbench.catalog-skill-packs.the-plugin-scheduling") }), say("workbench.catalog-skill-packs.add-it"))}${
      hold(say("workbench.settings-skills.unavailable-for-now"), say("workbench.catalog-skill-packs.plugin-legal-review-is-turned-off-so-it"), say("workbench.home-plugin-page.enable-plugin"))}${hold(say("workbench.settings-skills.local-agents-only"), say("workbench.catalog-skill-packs.only-local-agents-can-use-it-why", { why: say("workbench.catalog-skill-packs.it-runs-commands-on-this-computer") }))}`)}
    ${specimen(say("workbench.settings-skills.its-text-or-files-are-missing"), blocked(say("workbench.catalog-skill-packs.broken"), say("workbench.settings-skills.its-text-or-files-are-missing"), say("workbench.settings-skills.reinstall")))}
  </div>`);
}

// Skill selection (路线书第 41 批, specs/prologue-strategies/skill.md §10): the line of Skills a round used, and the shell's 「依据」
// panel. Both are the SDK's own markup (`renderSkillLine`, `renderSkillWhy`), so the board shows what the pages draw.

/** Board-only: the panel is a popover in the product; here it sits in the flow at its real width. */
export const SKILL_SELECTION_BOARD_STYLES = `
  .mw-catalog .mw-skill-why[data-preview] { position: static; display: block; box-shadow: var(--lift-2); }
`;

const words = (say: CatalogSay) => ({ used: say("workbench.skill-picks.used"), auto: say("workbench.skill-picks.auto"), named: say("workbench.skill-picks.named"),
  none: say("workbench.skill-picks.none"), choose: say("workbench.skill-picks.choose") });
const ref = (id: string) => ({ skill_id: id });

export function skillLineSection(say: CatalogSay): string {
  const review = say("workbench.catalog-skill-packs.write-the-weekly-review"), notes = say("workbench.catalog-skill-selection.meeting-notes");
  const line = (picks: Parameters<typeof renderSkillLine>[0]["picks"]) => renderSkillLine({ picks, round: "specimen", words: words(say) });
  return section("skill-line", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-skill-selection.one-picked-by-ai"), line([{ ref: ref("review"), name: review, picked: "auto" }]))}
    ${specimen(say("workbench.catalog-skill-selection.named-and-picked"), line([{ ref: ref("notes"), name: notes, picked: "named" }, { ref: ref("review"), name: review, picked: "auto" }]))}
    ${specimen(say("workbench.catalog-skill-selection.none-used"), line([]))}
  </div>`);
}

export function skillWhySection(say: CatalogSay): string {
  const panel = (body: string) => `<div class="mw-popover mw-skill-why" data-preview role="dialog"><div class="mw-skill-why__body">${body}</div></div>`;
  const review = say("workbench.catalog-skill-packs.write-the-weekly-review"), notes = say("workbench.catalog-skill-selection.meeting-notes");
  const why = renderSkillWhy({ title: review, reason: say("workbench.skill-picks.why-auto"), facts: [
    [say("workbench.skill-picks.what"), say("workbench.catalog-skill-selection.review-what")], [say("workbench.skill-picks.when"), say("workbench.catalog-skill-selection.review-when")],
    [say("workbench.skill-picks.from"), say("workbench.catalog-skill-packs.weekly-reports-and-reviews")], [say("workbench.skill-picks.setting"), say("workbench.skill-picks.state-auto")]],
    groups: [{ label: say("workbench.skill-picks.this-round"), actions: [{ id: "swap", label: say("workbench.skill-picks.swap"), detail: say("workbench.skill-picks.swap-detail") }, { id: "plain", label: say("workbench.skill-picks.plain"), detail: say("workbench.skill-picks.plain-detail") }] },
      { label: say("workbench.skill-picks.from-now") + " · " + say("workbench.settings-skills.current-project"), actions: [{ id: "manual", label: say("workbench.skill-picks.make-manual"), detail: say("workbench.skill-picks.make-manual-detail") }, { id: "off", label: say("workbench.skill-picks.turn-off"), detail: say("workbench.skill-picks.turn-off-detail") }] }] });
  const others = renderSkillWhy({ groups: [{ actions: [{ id: "back", label: "‹ " + say("common.control.back") }] },
    { label: say("workbench.skill-picks.others"), actions: [{ id: "notes", label: notes, detail: say("workbench.skill-picks.state-manual") + " · " + say("workbench.catalog-skill-selection.notes-when") }] }] });
  const empty = renderSkillWhy({ groups: [{ label: say("workbench.skill-picks.others"), actions: [], empty: say("workbench.skill-picks.no-others") }] });
  // The same panel drawn a second time on the board names its own items (UIC-04: no described item's id twice on a page).
  const failed = why.replaceAll('"skill-why-', '"skill-why-failed-') + `<div class="mw-alert" role="alert"><p>${say("workbench.skill-picks.failed")}</p><button type="button" class="mw-btn mw-btn--secondary mw-btn--sm">${say("common.control.retry")}</button></div>`;
  return section("skill-why", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-skill-selection.why-and-what-to-do"), panel(why))}
    ${specimen(say("workbench.catalog-skill-selection.use-another"), panel(others))}
    ${specimen(say("workbench.catalog-skill-selection.no-other"), panel(empty))}
    ${specimen(say("workbench.catalog-skill-selection.save-failed"), panel(failed))}
  </div>`);
}

// The board's specimens of the AI kit parts (capability-pack.ts holds the parts: their rules and renderers, shared with the
// 「能力包」 settings page). Only the board's own layout of the specimens is added here.

export const CAPABILITY_PACK_BOARD_STYLES = CAPABILITY_PACK_STYLES + `
  .mw-catalog :is([data-primitive="now-block"], [data-primitive="item-group"], [data-primitive="cell-grid"], [data-primitive="detail-trail"], [data-primitive="icon-counts"], [data-primitive="state-rows"], [data-primitive="usage-figure"], [data-primitive="text-count"], [data-primitive="leave-bar"], [data-primitive="save-bar"], [data-primitive="ask-row"], [data-primitive="placeholder-list"]) .mw-catalog__specimens { grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); align-items: start; }
  .mw-catalog :is([data-primitive="now-block"], [data-primitive="item-group"], [data-primitive="cell-grid"], [data-primitive="detail-trail"], [data-primitive="icon-counts"], [data-primitive="state-rows"], [data-primitive="usage-figure"], [data-primitive="text-count"], [data-primitive="leave-bar"], [data-primitive="save-bar"], [data-primitive="replay-grid"], [data-primitive="ask-row"], [data-primitive="placeholder-list"]) .mw-catalog__row { display: grid; gap: 10px; min-width: 0; }
  .mw-catalog [data-primitive="icon-counts"] .mw-items { width: 100%; }
  .mw-catalog :is([data-primitive="sticky-detail"], [data-primitive="state-rows"]) .mw-catalog__specimens { grid-template-columns: minmax(0, 1fr); }
  .mw-catalog [data-primitive="replay-grid"] .mw-catalog__specimens { grid-template-columns: repeat(auto-fill, minmax(min(100%, 560px), 1fr)); align-items: start; }
  .mw-catalog [data-primitive="sticky-detail"] .mw-catalog__row { display: block; }
  .mw-catalog [data-sticky-frame] { height: var(--settings-view-h); overflow: auto; padding: 12px; border-radius: var(--r-row, 10px); box-shadow: inset 0 0 0 1px var(--line); }
  .mw-catalog [data-sticky-frame] > p { margin: 0 0 12px; color: var(--muted); font-size: 12px; }
`;

/* ---------- the board's specimens (made up; nothing is read from a Home). Fixed text is read from the board and Workbench packs. ---------- */

const hold = (word: string) => renderStatusMark({ label: word, tone: "hold", state: "unavailable" });
const inUse = (word: string) => renderStatusMark({ label: word, tone: "idle", state: "ready" });
const go = (say: CatalogSay, label: string) => renderButton({ label: say(label), variant: "ghost", size: "sm", icon: "arrow" });

/** The board draws this menu three times; each copy names its items after its own id, so no described item's id repeats. */
function exportMenu(say: CatalogSay, id: string, withPrompts = true): NowMenu {
  const items = [
    renderMenuItem({ label: say("workbench.kit.whole-kit"), description: say("workbench.catalog-kit.the-content-package-as-signed-plus-your"), iconName: "package", id: `${id}-pack` }),
    ...(withPrompts ? [renderMenuItem({ label: say("workbench.kit.export-edits", { n: 1 }), description: say("workbench.kit.export-edits-description"), iconName: "text", id: `${id}-prompts` })] : []),
    renderMenuItem({ label: say("workbench.catalog-kit.role-tool-and-mcp-references"), description: say("workbench.kit.reference-data"), iconName: "link", id: `${id}-refs` }),
  ].join("");
  return { id, label: say("workbench.kit.export-kit"), icon: "download", items: renderMenuGroup({ label: say("workbench.kit.export-kit-title", { p: say("workbench.catalog-kit.writing-tools") }), items }) };
}

export function nowBlockSection(say: CatalogSay): string {
  const manage = renderButton({ label: say("workbench.kit.manage-plugin"), variant: "ghost", size: "sm", icon: "arrow" });
  return section("now-block", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.needs-a-look-each-item-named-the"), renderNowBlock({ status: statusLine(hold(say("workbench.catalog-kit.sample-1-needs-a-look")), say("workbench.catalog-kit.schedule-meetings-unavailable-for-now")), actions: manage, menu: exportMenu(say, "now-export-a") }))}
    ${specimen(say("workbench.catalog-kit.in-use-one-sentence"), renderNowBlock({ status: statusLine(inUse(say("workbench.appearance-picker.use")), say("workbench.catalog-kit.all-available")), actions: manage, menu: exportMenu(say, "now-export-b", false) }))}
    ${specimen(say("workbench.catalog-kit.plugin-off-the-way-on-is-turning"), renderNowBlock({ status: statusLine(renderStatusMark({ label: say("workbench.characters.disabled"), tone: "quiet", state: "paused" }), say("workbench.catalog-kit.disabled-description")),
      actions: renderButton({ label: say("workbench.home-plugin-page.enable-plugin"), variant: "primary", size: "sm" }) }))}
    ${specimen(say("workbench.catalog-kit.an-entrys-now-a-note-under-it"), renderNowBlock({ status: statusLine(renderStatusMark({ label: say("workbench.settings-prompts.default-updated"), tone: "attention", state: "stale" }), say("workbench.catalog-kit.using-your-version-based-on-version-3")),
      note: say("workbench.kit.prompts-edit-elsewhere"),
      actions: renderButton({ label: say("workbench.catalog-kit.compare-with-new-default"), variant: "secondary", size: "sm", icon: "arrow" }) + renderButton({ label: say("workbench.kit.edit-prompts"), variant: "secondary", size: "sm", icon: "arrow" }) }))}
  </div>`);
}

function promptRow(say: CatalogSay, name: string, sub: string, word: string, current = false): string {
  return renderPickRow({ glyph: "text", name: say(name), sub: say(sub), end: word === "workbench.settings-prompts.default-updated" ? renderStatusMark({ label: say(word), tone: "attention", state: "stale" }) : inUse(say(word)), current });
}

export function itemGroupSection(say: CatalogSay): string {
  const editor = renderItemGroup({ glyph: "user", name: say("workbench.catalog-kit.writing-editor"), description: say("workbench.catalog-kit.edits-drafts-trims-length-evens-the-tone"), where: say("workbench.catalog-kit.applies-in-assistant-pages"), end: inUse(say("workbench.appearance-picker.use")), label: say("workbench.kit.its-prompts"),
    children: [promptRow(say, "workbench.catalog-kit.writing-editors-brief", "workbench.catalog-kit.writing-tools-default-version-2", "workbench.settings-prompts.default", true), promptRow(say, "workbench.catalog-kit.tone-rules", "workbench.catalog-kit.your-version-is-based-on-version-3", "workbench.settings-prompts.default-updated")], empty: say("workbench.kit.no-own-prompts") });
  const reference = renderItemGroup({ glyph: "user", name: say("workbench.catalog-kit.personal-assistant"), description: say("workbench.catalog-kit.the-assistant-you-talk-to-every-day"), where: say("workbench.catalog-kit.assistant-reference"), end: inUse(say("workbench.appearance-picker.use")), label: say("workbench.kit.its-prompts"),
    children: [promptRow(say, "workbench.catalog-kit.outline-rules", "workbench.catalog-kit.writing-tools-no-role-of-its-own", "workbench.settings-prompts.default")], empty: say("workbench.kit.no-own-prompts") });
  const none = renderItemGroup({ glyph: "user", name: say("workbench.catalog-kit.reviewer"), description: say("workbench.catalog-kit.checks-changes-without-writing"), where: say("workbench.kit.unused-now"), end: renderStatusMark({ label: say("workbench.characters.disabled"), tone: "quiet", state: "paused" }), label: say("workbench.kit.its-prompts"),
    children: [], empty: say("workbench.kit.no-own-prompts") });
  return section("item-group", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.the-parent-row-can-be-chosen-its"), `<ul class="mw-item-groups">${editor}</ul>`)}
    ${specimen(say("workbench.catalog-kit.a-reference-row-and-one-with-no"), `<ul class="mw-item-groups">${reference}${none}</ul>`)}
  </div>`);
}

function tools(say: CatalogSay, current = ""): string {
  const writes = (word: string) => renderBadge({ label: say(word), tone: word === "workbench.kit.writes" ? "warning" : "neutral" });
  return renderCells([
    { name: say("workbench.catalog-kit.read-a-file"), code: "read_file", tag: writes("workbench.characters.execution-read-only") }, { name: say("workbench.catalog-kit.write-file"), code: "write_file", tag: writes("workbench.kit.writes") },
    { name: say("workbench.catalog-kit.run-command"), code: "run_command", tag: writes("workbench.kit.writes") }, { name: say("workbench.catalog-kit.search-the-web"), code: "web_search", tag: writes("workbench.characters.execution-read-only") },
    { name: say("workbench.catalog-kit.hand-the-change-to-a-sub-agent"), code: "delegate_to_subagent", tag: writes("workbench.characters.execution-read-only") },
  ].map((cell) => ({ ...cell, current: cell.code === current })));
}

export function cellGridSection(say: CatalogSay): string {
  return section("cell-grid", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.the-whole-cell-is-a-button-name"), tools(say, "run_command"))}
    ${specimen(say("workbench.catalog-kit.two-columns-where-narrow-a-long-name"), `<div style="width: min(340px, 100%)">${tools(say)}</div>`)}
  </div>`);
}

export function detailTrailSection(say: CatalogSay): string {
  const head = (title: string, body: string) => `<header><h3 tabindex="-1">${escapeHtml(say(title))}</h3><p>${escapeHtml(say(body))}</p></header>`;
  return section("detail-trail", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.kit-role-this-entry"), `<div class="mw-list-detail__detail">${renderDetailTrail({ up: say("workbench.catalog-kit.back-to-kit", { p: say("workbench.catalog-kit.writing-tools") }), path: [say("workbench.catalog-kit.writing-tools"), say("workbench.catalog-kit.writing-editor"), say("workbench.catalog-kit.writing-editors-brief")], label: say("workbench.kit.location") })}${head("workbench.catalog-kit.writing-editors-brief", "workbench.catalog-kit.what-the-writing-editor-reads-before-every")}</div>`)}
    ${specimen(say("workbench.catalog-kit.a-long-path-wraps-instead-of-being"), `<div class="mw-list-detail__detail">${renderDetailTrail({ up: say("workbench.catalog-kit.back-to-kit", { p: say("workbench.catalog-kit.imported-here-claude-code") }), path: [say("workbench.catalog-kit.imported-here-claude-code"), say("workbench.catalog-kit.turn-a-meeting-recording-into-minutes-with")], label: say("workbench.kit.location") })}${head("workbench.catalog-kit.turn-a-meeting-recording-into-minutes-with", "workbench.catalog-skill-packs.after-a-meeting-turns-the-transcript-into-minutes")}</div>`)}
  </div>`);
}

/** The counts of one pack, in the order the pack's sections come. */
function packCounts(say: CatalogSay, counts: Readonly<Record<"role" | "prompt" | "skill" | "mcp" | "tool", number | "—">>): string {
  const glyph: Record<string, PluginIconName> = { role: "user", prompt: "text", skill: "book", mcp: "network", tool: "wand" };
  const whole: Record<string, string> = { role: "workbench.catalog-kit.n-n-role-roles", prompt: "workbench.catalog-kit.n-n-prompt-prompts", skill: "workbench.catalog-kit.n-n-skill-skills", mcp: "workbench.catalog-kit.mcp-count", tool: "workbench.catalog-kit.n-n-tool-tools" };
  return renderIconCounts(Object.entries(counts).filter(([, n]) => n !== 0).map(([kind, n]) => ({ glyph: glyph[kind]!, value: String(n),
    name: n === "—" ? say("workbench.catalog-kit.mcp-couldnt-be-read") : say(whole[kind]!, { n }) })));
}

function packRow(say: CatalogSay, name: string, counts: Parameters<typeof packCounts>[1], end: string, current = false, attrs?: Record<string, AttrValue>): string {
  return `<li class="mw-item mw-item--pick"><button type="button" class="mw-item__pick"${current ? ' aria-current="true"' : ""}${renderAttrs(attrs)}><span class="mw-mark" aria-hidden="true">${icon("package")}</span><span><strong>${
    escapeHtml(name)}</strong>${packCounts(say, counts)}</span><span class="mw-item__end">${end}</span></button></li>`;
}

export function iconCountsSection(say: CatalogSay): string {
  return section("icon-counts", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.in-a-list-row-one-glyph-one"), `<ul class="mw-items">${packRow(say, say("workbench.catalog-kit.writing-tools"), { role: 2, prompt: 3, skill: 3, mcp: 0, tool: 3 }, hold(say("workbench.catalog-kit.sample-1-needs-a-look")))}${
      packRow(say, "Coding", { role: 2, prompt: 2, skill: 0, mcp: "—", tool: 6 }, hold(say("workbench.catalog-kit.incomplete")))}${packRow(say, "Feed", { role: 0, prompt: 2, skill: 0, mcp: 0, tool: 1 }, inUse(say("workbench.appearance-picker.use")))}</ul>`)}
    ${specimen(say("workbench.catalog-kit.on-its-own-what-couldnt-be-read"), packCounts(say, { role: 2, prompt: 2, skill: 0, mcp: "—", tool: 6 }))}
  </div>`);
}

function mcpRows(say: CatalogSay, broken = false): string {
  return renderStateRows([
    { name: say("workbench.kit.server"), meaning: say("workbench.kit.server-reachability"), mark: broken ? hold(say("workbench.kit.disconnected")) : inUse(say("workbench.catalog-kit.on")), fact: broken ? undefined : say("workbench.kit.runs-with-host"), go: broken ? go(say, "workbench.catalog-kit.reconnect") : undefined },
    { name: say("workbench.kit.external-clients"), meaning: say("workbench.kit.which-external-clients"), mark: inUse(say("workbench.kit.allowed-clients", { n: 2, list: "Claude Code、Codex" })), go: go(say, "workbench.capabilities.external-access") },
    { name: say("workbench.kit.tools-available"), meaning: say("workbench.kit.tools-registered-description"), mark: inUse(say("workbench.kit.tools-open", { total: 14, open: 12 })), go: go(say, "workbench.capabilities.capability-library") },
  ]);
}

export function stateRowsSection(say: CatalogSay): string {
  return section("state-rows", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.three-on-s-one-row-each"), mcpRows(say))}
    ${specimen(say("workbench.catalog-kit.narrow-the-way-there-moves-to-the"), `<div style="width: min(300px, 100%)">${mcpRows(say, true)}</div>`)}
  </div>`);
}

export function usageSection(say: CatalogSay): string {
  return section("usage-figure", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.recent-uses-the-number-the-last-use"), renderUsage({ figure: 12, head: say("workbench.catalog-kit.n-recent-n-use-uses", { n: 12 }), last: say("workbench.catalog-kit.last-used-yesterday-17-40-assistant"), scope: say("workbench.catalog-kit.each-prompt-keeps-its-last-200-uses") }))}
    ${specimen(say("workbench.catalog-kit.last-use-only-no-number"), renderUsage({ head: say("workbench.kit.last-use"), last: say("workbench.catalog-kit.last-used-3-days-ago-coding"), scope: say("workbench.catalog-kit.for-tools-only-the-time-of-the") }))}
    ${specimen(say("workbench.kit.unused-records"), renderUsage({ head: say("workbench.kit.unused-records") }))}
  </div>`);
}

/* 9, 10 · Writing a Skill of one's own (batch 41): the count under a long text field, and the bar that asks before unsaved work is left. */
export function textCountSection(say: CatalogSay): string {
  const skillBodyField = (over: boolean) => `<div class="mw-field"><textarea class="mw-textarea" data-slot="textarea" rows="3" aria-label="${escapeHtml(say("workbench.skill-authoring.body"))}"${over ? ' aria-invalid="true"' : ""}>${escapeHtml(say("workbench.catalog-kit.sample-skill-body"))}</textarea>${
    renderTextCount({ hint: say("workbench.skill-authoring.body-hint"), count: say("workbench.skill-authoring.count", over ? { l: 512, c: 20480, mc: 20000 } : { l: 14, c: 186, mc: 20000 }), over })}</div>`;
  return section("text-count", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.within-the-limit"), skillBodyField(false))}
    ${specimen(say("workbench.catalog-kit.over-the-limit"), skillBodyField(true))}
  </div>`);
}

export function leaveBarSection(say: CatalogSay): string {
  const actions = renderButton({ label: say("workbench.skill-authoring.leave-save"), variant: "primary", size: "sm" }) + renderButton({ label: say("workbench.skill-authoring.discard"), variant: "secondary", size: "sm" })
    + renderButton({ label: say("workbench.skill-authoring.leave-stay"), variant: "ghost", size: "sm" });
  return section("leave-bar", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.asked-once-above-the-form"), renderLeaveBar({ text: say("workbench.skill-authoring.leave-title", { n: say("workbench.catalog-skill-packs.write-the-weekly-review") }), actions }))}
  </div>`);
}

/* 11–14 · Making a Skill better (docs/design/skill-improvement scheme B): saving the form, the try's results, telling the Assistant
   what to change, and the placeholders of a copy of a general Skill. */
export function saveBarSection(say: CatalogSay): string {
  const cancel = renderButton({ label: say("common.control.cancel"), variant: "ghost", size: "sm" });
  const save = renderButton({ label: say("workbench.skill-improve.save"), variant: "primary", size: "sm", icon: "check" });
  return section("save-bar", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.ready-to-save"), renderSaveBar({ primary: save, actions: cancel, status: say("workbench.skill-improve.unsaved") }))}
    ${specimen(say("workbench.catalog-kit.saving-a-change"), renderSaveBar({ primary: save, actions: cancel, status: say("workbench.skill-improve.saving"), state: "saving" }))}
    ${specimen(say("workbench.catalog-kit.nothing-changed"), renderSaveBar({ primary: save, actions: cancel, status: say("workbench.skill-improve.unchanged") }))}
  </div>`);
}

function verdictCell(say: CatalogSay, column: string, verdict: ReplayCell["verdict"], differences: string[] = []): ReplayCell {
  const mark = verdict === "match" ? renderStatusMark({ label: say("workbench.skill-improve.verdict-match"), tone: "done", state: "done" })
    : verdict === "differs" ? renderStatusMark({ label: say("workbench.skill-improve.verdict-differs", { n: differences.length }), tone: "attention", state: "verify" })
    : verdict === "unknown" ? renderStatusMark({ label: say("workbench.skill-improve.verdict-unknown"), tone: "quiet", icon: "question" }) : renderStatusMark({ label: say("workbench.skill-improve.verdict-none"), tone: "quiet", state: "idle" });
  return { column, verdict, mark, differences, ...(verdict === "none" ? {} : { action: renderButton({ label: say("workbench.skill-improve.see-result"), variant: "link", size: "sm" }) }) };
}
export function replayGridSection(say: CatalogSay): string {
  const current = say("workbench.skill-improve.col-live"), editing = say("workbench.skill-improve.col-editing");
  const grouped = say("workbench.catalog-kit.sample-difference-grouping");
  const both = renderReplayGrid({ label: say("workbench.skill-improve.replay-results"), columns: [current, editing], rows: [
    { entry: say("workbench.common.assistant"), icon: "message", cells: [verdictCell(say, current, "differs", [grouped]), verdictCell(say, editing, "match")] },
    { entry: say("workbench.catalog-kit.sample-plugin-scene"), icon: "package", cells: [verdictCell(say, current, "unknown"), verdictCell(say, editing, "match")] } ] });
  const fresh = renderReplayGrid({ label: say("workbench.skill-improve.replay-results"), columns: [editing], rows: [{ entry: say("workbench.common.assistant"), icon: "message", cells: [verdictCell(say, editing, "differs", [grouped])] }] });
  return section("replay-grid", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.two-entries-two-versions"), both)}
    ${specimen(say("workbench.catalog-kit.a-new-skill-only-the-form"), fresh)}
  </div>`);
}

export function askRowSection(say: CatalogSay): string {
  const askRow = (id: string, state: "idle" | "busy" | "changed") => renderAskRow({ id, label: say("workbench.skill-improve.ask-label"), placeholder: say("workbench.skill-improve.ask-placeholder"),
    value: state === "idle" ? "" : say("workbench.catalog-kit.sample-ask"), go: renderButton({ label: say("workbench.skill-improve.ask-go"), size: "sm", type: "submit" }),
    ...(state === "busy" ? { busy: renderStatusMark({ label: say("workbench.skill-improve.ask-busy"), tone: "progress", state: "running" }) } : {}),
    ...(state === "changed" ? { after: renderBadge({ label: say("workbench.skill-improve.ask-changed", { n: 2 }), tone: "info" }) + renderButton({ label: say("workbench.skill-improve.see-change"), variant: "link", size: "sm" }) } : {}) });
  return section("ask-row", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.waiting-for-a-sentence"), askRow("board-ask-idle", "idle"))}
    ${specimen(say("workbench.catalog-kit.the-assistant-is-changing-it"), askRow("board-ask-busy", "busy"))}
    ${specimen(say("workbench.catalog-kit.changed"), askRow("board-ask-changed", "changed"))}
  </div>`);
}

export function placeholderListSection(say: CatalogSay): string {
  const tracker = say("workbench.catalog-kit.sample-placeholder-tracker"), chat = say("workbench.catalog-kit.sample-placeholder-chat");
  const list = (id: string, left: number) => renderPlaceholderList({ id, title: say("workbench.skill-improve.placeholders-title"), lead: say("workbench.skill-improve.placeholders-lead"),
    ...(left ? { badge: renderBadge({ label: say("workbench.skill-improve.placeholders-left", { n: left }), tone: "neutral" }) } : {}),
    rows: [{ placeholder: tracker, label: say("workbench.skill-improve.placeholder-name", { p: tracker }), value: left > 1 ? "" : "Linear", hint: say("workbench.skill-improve.placeholder-hint") },
      { placeholder: chat, label: say("workbench.skill-improve.placeholder-name", { p: chat }), value: left ? "" : "Slack", hint: say("workbench.skill-improve.placeholder-hint") }],
    ...(left ? {} : { after: renderCheckbox({ label: say("workbench.skill-improve.turn-off-source"), checked: true }) }) });
  return section("placeholder-list", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.some-left"), list("board-placeholders-left", 2))}
    ${specimen(say("workbench.catalog-kit.all-replaced-and-the-original"), list("board-placeholders-done", 0))}
  </div>`);
}

/* 8 · The composed specimen: the pack list beside one pack; an entry opens in place under the third-level trail. */
function detailOf(key: string, title: string, body: string, inner: string, shown: boolean, back: string): string {
  return `<section class="mw-list-detail__detail" data-list-panel="${key}" aria-labelledby="${key}-title"${shown ? "" : " hidden"}>${back}<header><h3 id="${key}-title" tabindex="-1">${
    escapeHtml(title)}</h3><p>${escapeHtml(body)}</p></header>${inner}</section>`;
}

const sec = (title: string, body: string) => `<section class="mw-list-detail__group"><h4>${escapeHtml(title)}</h4>${body}</section>`;

export function stickyDetailSection(say: CatalogSay): string {
  const id = "sticky";
  const back = renderButton({ label: say("workbench.kit.all-kits"), variant: "ghost", size: "sm", icon: "chevron-left", className: "mw-list-detail__back", attrs: { "data-list-back": "" } });
  const open = (item: string) => ({ "data-list-open": `${id}-${item}` });
  const roles = `<ul class="mw-item-groups">${renderItemGroup({ glyph: "user", name: say("workbench.catalog-kit.writing-editor"), description: say("workbench.catalog-kit.edits-drafts-trims-length-evens-the-tone"), where: say("workbench.catalog-kit.applies-in-assistant-pages"), end: inUse(say("workbench.appearance-picker.use")), label: say("workbench.kit.its-prompts"),
    attrs: open("editor"), children: [renderPickRow({ glyph: "text", name: say("workbench.catalog-kit.writing-editors-brief"), sub: say("workbench.catalog-kit.writing-tools-default-version-2"), end: inUse(say("workbench.settings-prompts.default")), attrs: open("brief") })], empty: say("workbench.kit.no-own-prompts") })}</ul>`;
  const skillNames = ["workbench.catalog-skill-packs.write-the-weekly-review", "workbench.catalog-kit.meeting-notes", "workbench.catalog-kit.schedule-meetings"];
  const toolNames = { read: "workbench.catalog-kit.read-a-file", write: "workbench.catalog-kit.write-file", search: "workbench.catalog-kit.search-the-web" };
  const skills = `<ul class="mw-items">${skillNames.map((_, index) => renderPickRow({ glyph: "book", name: say(skillNames[index]!), sub: say("workbench.catalog-kit.writing-tools-2-0"),
    end: index === 2 ? hold(say("workbench.settings-skills.unavailable-for-now")) : renderStatusMark({ label: say("workbench.skill-picks.state-auto"), tone: "idle", state: "ready" }), attrs: open(index === 2 ? "meetings" : `skill-${index}`) })).join("")}</ul>`;
  const toolCells = renderCells([{ name: say("workbench.catalog-kit.read-a-file"), code: "read_file", tag: renderBadge({ label: say("workbench.characters.execution-read-only"), tone: "neutral" }), attrs: open("read") },
    { name: say("workbench.catalog-kit.write-file"), code: "write_file", tag: renderBadge({ label: say("workbench.kit.writes"), tone: "warning" }), attrs: open("write") },
    { name: say("workbench.catalog-kit.search-the-web"), code: "web_search", tag: renderBadge({ label: say("workbench.characters.execution-read-only"), tone: "neutral" }), attrs: open("search") }]);
  const writing = renderNowBlock({ status: statusLine(hold(say("workbench.catalog-kit.sample-1-needs-a-look")), say("workbench.catalog-kit.schedule-meetings-unavailable-for-now")), actions: renderButton({ label: say("workbench.kit.manage-plugin"), variant: "ghost", size: "sm", icon: "arrow" }), menu: exportMenu(say, `${id}-export`) });
  const packBody = `${writing}${sec(say("workbench.catalog-kit.roles-and-prompts"), roles)}${sec(say("workbench.settings-skills.skills"), skills)}${sec(say("workbench.context-toolbar.tools"), toolCells)}`;
  const trail = (name: string, middle?: string) => renderDetailTrail({ up: say("workbench.catalog-kit.back-to-kit", { p: say("workbench.catalog-kit.writing-tools") }), path: [say("workbench.catalog-kit.writing-tools"), ...(middle ? [say(middle)] : []), say(name)], label: say("workbench.kit.location") });
  const item = (key: string, name: string, about: string, inner: string, middle?: string) =>
    detailOf(`${id}-${key}`, say(name), say(about), inner, false, trail(name, middle)).replace(`data-list-panel="${id}-${key}"`, `data-list-panel="${id}-${key}" data-list-item`);
  const usage = renderUsage({ figure: 12, head: say("workbench.catalog-kit.n-recent-n-use-uses-2", { n: 12 }), last: say("workbench.catalog-kit.last-used-yesterday-17-40-assistant"), scope: say("workbench.catalog-kit.each-prompt-keeps-its-last-200-uses") });
  const items = [
    item("brief", "workbench.catalog-kit.writing-editors-brief", "workbench.catalog-kit.what-the-writing-editor-reads-before-every", `${renderNowBlock({ status: statusLine(inUse(say("workbench.settings-prompts.default")), say("workbench.catalog-kit.using-the-default-version-2")), note: say("workbench.kit.prompts-edit-elsewhere"), actions: go(say, "workbench.kit.edit-prompts") })}${sec(say("workbench.assistant-side-context.usage"), usage)}`, "workbench.catalog-kit.writing-editor"),
    item("editor", "workbench.catalog-kit.writing-editor", "workbench.catalog-kit.edits-drafts-trims-length-evens-the-tone", `${renderNowBlock({ status: statusLine(inUse(say("workbench.appearance-picker.use")), say("workbench.kit.applies-here")), actions: go(say, "workbench.catalog-kit.go-to-roles") })}${sec(say("workbench.assistant-side-context.usage"), usage)}`),
    item("meetings", "workbench.catalog-kit.schedule-meetings", "workbench.catalog-skill-packs.suggests-meeting-times-from-everyone-s-free-time", `${renderNowBlock({ status: statusLine(hold(say("workbench.settings-skills.unavailable-for-now")), say("workbench.settings-skills.connect-the-required-service-first")), actions: go(say, "workbench.settings-skills.manage-connections") })}`),
    ...(["read", "write", "search"] as const).map((tool) => item(tool, toolNames[tool], "workbench.kit.origin-runtime",
      `${renderNowBlock({ status: statusLine(renderBadge({ label: say(tool === "write" ? "workbench.kit.writes" : "workbench.characters.execution-read-only"), tone: tool === "write" ? "warning" : "neutral" }), say("workbench.kit.tools-cannot-be-switched")) })}${sec(say("workbench.assistant-side-context.usage"), renderUsage({ head: say("workbench.kit.last-use"), last: say("workbench.catalog-kit.last-used-3-days-ago-coding"), scope: say("workbench.catalog-kit.for-tools-only-the-time-of-the") }))}`)),
    ...[0, 1].map((index) => item(`skill-${index}`, skillNames[index]!, "workbench.catalog-kit.a-skill-in-writing-tools", sec(say("workbench.assistant-side-context.usage"), usage))),
  ].join("");
  // The list is longer than the frame, so scrolling it shows the detail staying in view.
  const more: ReadonlyArray<readonly [string, string, string, Parameters<typeof packCounts>[1], "on" | "off"]> = [
    ["workshop", "Workshop", say("workbench.catalog-kit.the-roles-mcp-and-tools-used-while"), { role: 2, prompt: 2, skill: 0, mcp: 1, tool: 6 }, "on"],
    ["digest", "Digest", say("workbench.catalog-kit.message-summaries-and-sorting"), { role: 0, prompt: 2, skill: 0, mcp: 0, tool: 1 }, "on"],
    ["builtin", say("workbench.kit.builtin"), say("workbench.catalog-kit.the-personal-assistant-every-agent-tool-and"), { role: 1, prompt: 1, skill: 1, mcp: 1, tool: 12 }, "on"],
    ["roles", say("workbench.catalog-kit.your-roles"), say("workbench.catalog-kit.roles-you-wrote-yourself"), { role: 2, prompt: 0, skill: 0, mcp: 0, tool: 4 }, "on"],
    ["roadmap", "Roadmap", say("workbench.catalog-kit.planning-and-splitting-goals"), { role: 1, prompt: 3, skill: 0, mcp: 0, tool: 2 }, "on"],
    ["legal", say("workbench.catalog-skill-packs.legal-review"), say("workbench.catalog-kit.reviews-contracts-compares-versions"), { role: 1, prompt: 1, skill: 2, mcp: 0, tool: 1 }, "off"],
    ["local", say("workbench.catalog-kit.imported-here-claude-code"), say("workbench.catalog-kit.skills-brought-in-from-local-agents"), { role: 0, prompt: 0, skill: 4, mcp: 0, tool: 0 }, "on"],
  ];
  const offMark = () => renderStatusMark({ label: say("workbench.characters.disabled"), tone: "quiet", state: "paused" });
  const others = more.map(([key, name, about, , state]) => detailOf(`${id}-${key}`, name, about, renderNowBlock({ status: state === "off"
    ? statusLine(offMark(), say("workbench.catalog-kit.disabled-description")) : statusLine(inUse(say("workbench.appearance-picker.use")), say("workbench.catalog-kit.all-available")),
    actions: state === "off" ? renderButton({ label: say("workbench.home-plugin-page.enable-plugin"), variant: "primary", size: "sm" }) : "" }), false, back)).join("");
  const list = `<ul class="mw-items">${packRow(say, say("workbench.catalog-kit.writing-tools"), { role: 1, prompt: 1, skill: 3, mcp: 0, tool: 3 }, hold(say("workbench.catalog-kit.sample-1-needs-a-look")), true, { "data-list-pick": `${id}-writing` })}${
    more.map(([key, name, , counts, state]) => packRow(say, name, counts, state === "off" ? offMark() : inUse(say("workbench.appearance-picker.use")), false, { "data-list-pick": `${id}-${key}` })).join("")}</ul>`;
  const split = `<div class="mw-list-detail" data-list-detail data-sticky-detail><div class="mw-list-detail__body"><div class="mw-list-detail__list" role="region" aria-label="${escapeHtml(say("workbench.catalog-kit.ai-kit-list"))}">${list}</div>${
    detailOf(`${id}-writing`, say("workbench.catalog-kit.writing-tools"), say("workbench.catalog-kit.everything-for-drafting-editing-and-scheduling-together"), packBody, true, back)}${others}${items}</div></div>`;
  return section("sticky-detail", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-kit.only-where-a-page-asks-the-detail"), `<div data-sticky-frame style="--settings-view-h: 400px"><p>${escapeHtml(say("workbench.catalog-kit.this-frame-stands-in-for-the-settings"))}</p>${split}</div>`)}
  </div>`);
}

// The board's parts for keeping someone's edits when what they were editing changed elsewhere (docs/design/rule-stale-reload/
// README.md「组件板新增」, decided by the user 2026-11-06: plan A, caught in place): buttons inside an alert, the row that keeps what
// you wrote under its field, the dot on a step, and a field's arrival wash. Their rules are KEEP_EDITS_STYLES in the served sheets,
// since the rule editor and Feed's rule page draw them; the board's page loads the settings sheet. Every control is an existing one, and
// the samples edit a neutral team note rather than any one page's records.

/** The board's own arrangement of the specimens; the parts' rules are KEEP_EDITS_STYLES in the served sheets. The held wash shows its
 * brightest frame, to judge it in both themes. */
export const KEEP_EDITS_BOARD_STYLES = `
  .mw-keep-stack { display: grid; gap: 8px; width: min(100%, 560px); min-width: 0; }
  .mw-keep-stack .functions-steps { flex-wrap: wrap; min-width: 0; padding: 8px 0; border-bottom: 0; }
  [data-keep-wash-hold]::after { animation: none; opacity: 1; }
`;

const LONG_TITLE = "workbench.catalog-keep-edits.note-changed-in-the-fields-you-are-editing";
const LONG_BODY = "workbench.catalog-keep-edits.what-you-wrote-is-still-here-not";
const LONG_ACTION = "workbench.catalog-keep-edits.load-latest-then-decide-per-field";
const SHORT_KEPT = "workbench.catalog-keep-edits.weekly-report-short";
const LATEST_KEPT = "workbench.catalog-keep-edits.weekly-report-latest";
const LONG_KEPT = "workbench.catalog-keep-edits.weekly-report-long";

function alertActionsSection(say: CatalogSay): string {
  const load = (): MwButtonOptions => ({ label: say("workbench.catalog-keep-edits.load-latest"), variant: "primary" });
  const keepAsNew = (): MwButtonOptions => ({ label: say("workbench.catalog-keep-edits.save-as-new-note") });
  const stack = (body: string) => `<div class="mw-keep-stack">${body}</div>`;
  const replay = (attr: string, label: string) => renderButton({ label: say(label), variant: "secondary", attrs: { [attr]: "" } });
  return section("alert-actions", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-keep-edits.something-to-deal-with-one-primary-button"), stack(renderAlert({ tone: "warning", title: say("workbench.catalog-keep-edits.note-changed-elsewhere"), body: say("workbench.catalog-keep-edits.not-saved-yet"), actions: [load()] })))}
    ${specimen(say("workbench.catalog-keep-edits.two-ways-out-the-primary-comes-last"), stack(renderAlert({ tone: "warning", title: say("workbench.catalog-keep-edits.note-changed-again"), body: say("workbench.catalog-keep-edits.someone-may-still-be-editing"), actions: [keepAsNew(), load()] })))}
    ${specimen(say("workbench.catalog-keep-edits.a-spinner-only-when-it-is-slow"), stack(renderAlert({ tone: "warning", title: say("workbench.catalog-keep-edits.note-changed-elsewhere"), body: say("workbench.catalog-keep-edits.not-saved-yet"), actions: [{ ...load(), loading: true }] })))}
    ${specimen(say("workbench.catalog-keep-edits.bad-news-said-calmly-with-a-next"), stack(renderAlert({ tone: "warning", title: say("workbench.catalog-keep-edits.couldn-t-load-latest"), body: say("workbench.catalog-keep-edits.connection-seems-down"), actions: [{ label: say("common.appearance.try-again"), variant: "primary" }] })))}
    ${specimen(say("workbench.catalog-keep-edits.only-telling-you-no-primary-button"), stack(renderAlert({ title: say("workbench.catalog-keep-edits.note-just-changed-now-latest"), body: say("workbench.catalog-keep-edits.take-a-look-before-sharing"), actions: [{ label: say("workbench.catalog-keep-edits.see-what-changed") }] })))}
    ${specimen(say("workbench.catalog-keep-edits.done-rises-in-the-tick-settles"), stack(`<div data-keep-rise>${renderAlert({ tone: "success", state: "done", rise: true, title: say("workbench.catalog-keep-edits.latest-loaded"), body: say("workbench.catalog-keep-edits.body-changed-on-both-sides"), actions: [{ label: say("common.control.close") }] })}</div><div class="mw-catalog__row">${replay("data-keep-replay-rise", "workbench.catalog-keep-edits.play-again")}</div>`))}
    ${specimen(say("workbench.catalog-keep-edits.when-a-press-is-blocked-one-small"), stack(`<div data-keep-nudge>${renderAlert({ tone: "warning", title: say("workbench.catalog-keep-edits.note-changed-elsewhere"), body: say("workbench.catalog-keep-edits.not-saved-yet"), attrs: { tabindex: "-1" }, actions: [load()] })}</div><div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-keep-edits.share-note"), variant: "secondary", attrs: { "data-keep-press": "" } })}</div>`))}
    ${specimen(say("workbench.catalog-keep-edits.most-crowded-a-long-title-long-text"), stack(renderAlert({ tone: "warning", title: say(LONG_TITLE), body: say(LONG_BODY), actions: [{ label: say("workbench.catalog-keep-edits.start-fresh-with-what-i-wrote") }, { label: say("workbench.catalog-keep-edits.load-latest-then-put-back"), variant: "primary" }] })))}
    ${specimen(say("workbench.catalog-keep-edits.most-crowded-a-button-s-words-wrap"), stack(renderAlert({ tone: "warning", title: say("workbench.catalog-keep-edits.note-changed-elsewhere"), body: say("workbench.catalog-keep-edits.not-saved-yet"), actions: [{ label: say("workbench.catalog-keep-edits.save-as-new-note") }, { label: say(LONG_ACTION), variant: "primary", attrs: { "data-keep-long-label": "" } }] })))}
    ${skillAlertSpecimens(say)}
  </div>`);
}

function keptSection(say: CatalogSay): string {
  const put = say("workbench.catalog-keep-edits.put-back"), back = say("workbench.catalog-keep-edits.swap-back"), yours = say("workbench.catalog-keep-edits.you-wrote"), latest = say("workbench.catalog-keep-edits.latest-version");
  const putName = say("workbench.catalog-keep-edits.put-back-field", { field: say("workbench.catalog-keep-edits.field-body") }), backName = say("workbench.catalog-keep-edits.swap-back-field", { field: say("workbench.catalog-keep-edits.field-body") });
  const more = () => ({ label: say("workbench.catalog-keep-edits.show-all"), attrs: { "data-keep-more": "", "data-keep-open": say("workbench.catalog-keep-edits.show-all"), "data-keep-close": say("workbench.catalog-keep-edits.show-less") } });
  const field = (value: string) => renderField({ label: say("workbench.catalog-keep-edits.field-body"), control: renderTextarea({ rows: 3, value: say(value), attrs: { "data-keep-field": "" } }) });
  const row = (kept: string, options: { long?: boolean; swapped?: boolean; rise?: boolean; index?: number } = {}) => renderKept({
    who: options.swapped ? latest : yours,
    text: say(kept),
    swapped: options.swapped,
    rise: options.rise,
    index: options.index,
    action: { label: options.swapped ? back : put, attrs: { "data-keep-swap": "", "aria-label": options.swapped ? backName : putName } },
    ...(options.long ? { more: more() } : {}),
    attrs: { "data-keep-labels": JSON.stringify({ yours, latest, put, back, putName, backName }) },
  });
  const swapping = (value: string, kept: string, options: { long?: boolean; swapped?: boolean } = {}) => `<div class="mw-keep-stack" data-keep-pair><div data-keep-box>${field(value)}</div>${row(kept, options)}</div>`;
  const fields = ["workbench.catalog-keep-edits.field-body", "workbench.catalog-keep-edits.field-title", "workbench.catalog-keep-edits.field-tags"];
  return section("kept", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-keep-edits.changed-on-both-sides-yours-sits-under"), swapping(LATEST_KEPT, SHORT_KEPT))}
    ${specimen(say("workbench.catalog-keep-edits.once-put-back-the-same-slot-holds"), swapping(SHORT_KEPT, LATEST_KEPT, { swapped: true }))}
    ${specimen(say("workbench.catalog-keep-edits.you-had-cleared-this-field"), `<div class="mw-keep-stack">${field(LATEST_KEPT)}${renderKept({ who: yours, text: "", blankText: say("workbench.catalog-keep-edits.cleared-field"), action: { label: put, attrs: { "aria-label": putName } } })}</div>`)}
    ${specimen(say("workbench.catalog-keep-edits.most-crowded-long-text-folds-to-three"), swapping(LATEST_KEPT, LONG_KEPT, { long: true }))}
    ${specimen(say("workbench.catalog-keep-edits.a-group-one-after-another"), `<div class="mw-keep-stack"><div class="mw-keep-stack" data-keep-group>${[0, 1, 2].map((index) => renderKept({ who: yours, text: say(SHORT_KEPT), rise: true, index, action: { label: put, attrs: { "aria-label": say("workbench.catalog-keep-edits.put-back-field", { field: say(fields[index]!) }) } } })).join("")}</div><div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-keep-edits.play-again"), variant: "secondary", attrs: { "data-keep-replay-group": "" } })}</div></div>`)}
  </div>`);
}

function stepDotSection(say: CatalogSay): string {
  const dot = () => renderStepDot({ label: say("workbench.catalog-keep-edits.step-has-changes") });
  const steps = (names: readonly string[], current: number, dotted: readonly number[]) => `<nav class="functions-steps" aria-label="${say("workbench.catalog-keep-edits.note-steps")}" data-keep-steps>${names.map((name, index) => `<button type="button"${index === current ? ' aria-current="step"' : ""}><span>${index + 1}${dotted.includes(index) ? dot() : ""}</span>${name}</button>`).join("")}</nav>`;
  return section("step-dot", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-keep-edits.a-change-on-another-step-the-dot"), `<div class="mw-keep-stack">${steps([say("workbench.catalog-keep-edits.step-title"), say("workbench.catalog-keep-edits.step-body"), say("workbench.catalog-keep-edits.step-share")], 0, [2])}</div>`)}
    ${specimen(say("workbench.catalog-keep-edits.on-two-steps"), `<div class="mw-keep-stack">${steps([say("workbench.catalog-keep-edits.step-title"), say("workbench.catalog-keep-edits.step-body"), say("workbench.catalog-keep-edits.step-share")], 2, [0, 1])}</div>`)}
    ${specimen(say("workbench.catalog-keep-edits.most-crowded-long-step-names"), `<div class="mw-keep-stack">${steps([say("workbench.catalog-keep-edits.first-name-the-note-and-pick-a-folder"), say("workbench.catalog-keep-edits.then-write-the-body-and-add-tags"), say("workbench.catalog-keep-edits.finally-read-it-through-and-share")], 1, [0, 2])}</div>`)}
  </div>`);
}

export function fieldWashSection(say: CatalogSay): string {
  const field = (value: string) => renderField({ label: say("workbench.catalog-keep-edits.field-body"), control: renderTextarea({ rows: 5, value: say(value) }) });
  return section("field-wash", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-keep-edits.held-at-its-brightest-frame"), `<div class="mw-keep-stack"><div data-craft-new="field" data-keep-wash-hold>${field(LATEST_KEPT)}</div></div>`)}
    ${specimen(say("workbench.catalog-keep-edits.the-real-thing-one-faint-glow"), `<div class="mw-keep-stack"><div data-keep-wash>${field(LONG_KEPT)}</div><div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-keep-edits.glow-again"), variant: "secondary", attrs: { "data-keep-replay-wash": "" } })}</div></div>`)}
  </div>`);
}

export function keepEditsSections(say: CatalogSay): string {
  return alertActionsSection(say) + keptSection(say) + stepDotSection(say);
}
