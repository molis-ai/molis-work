import type { InteractionNextStep } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  cx, escapeHtml, fileKindExtension, icon, renderAttrs, renderBadge, renderButton, renderCheckLine,
  renderCommandChip, renderCommandPrompt, renderComposer, renderField, renderFileKind, renderInput,
  renderInteractionNextSteps, renderMenu, renderMenuItem, renderPopover, renderPreviewCard,
  renderSheet, renderSpinner, renderStateRing, renderStatusMark, t, uiTextOrFallback,
  type AttrValue, type MwComposerOptions, type MwStatusTone, type PluginIconName, type StateRingState,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { COMPOSER_CHIP_STYLES } from "../styles/controls.js";
import { renderMenuGroup } from "./capability-pack.js";

export { fileKindExtension, renderCheckLine, renderCommandChip, renderCommandPrompt, renderFileKind, renderMenu, renderMenuGroup, renderMenuItem, renderPopover, renderPreviewCard, renderSheet };
export type { MwCheckError, MwCheckFact, MwCommandChipOptions } from "@molis-ai/molis-work-plugin-sdk/ui";
/** Interaction parts are shared by the workbench and plugin frames. */
export {
  renderInteractionAction, renderInteractionBadge, renderInteractionOptions, renderInteractionReferenceChip,
  renderInteractionField, renderInteractionQuestion, renderInteractionOperation, renderInteractionNextSteps,
  renderInteractionComposerTarget,
  type InteractionTone, type InteractionBadge, type InteractionAction, type InteractionOption,
  type InteractionReference, type InteractionReferenceLabels, type InteractionCalendar, type InteractionControl,
  type InteractionField, type InteractionEvidence, type InteractionQuestionView, type InteractionOperationView,
  type InteractionNextStepsOptions,
} from "@molis-ai/molis-work-plugin-sdk/ui";
export { COMPOSER_PATTERN_STYLES, ITEM_ROW_STYLES, MARK_STYLES } from "../styles/controls.js";
export { SKILL_PACK_STYLES } from "../styles/workflows.js";
export {
  renderTabs, renderToolbar, renderToggleGroup, renderCollapsible,
  renderCombobox, renderAccordion, renderPagination, renderBreadcrumb,
} from "./navigation.js";
export {
  CAPABILITY_PACK_STYLES, renderNowBlock, renderPickRow, renderItemGroup, renderCells,
  renderDetailTrail, renderIconCounts, renderStateRows, renderUsage, renderTextCount,
  renderLeaveBar, renderSaveBar, renderReplayGrid, renderAskRow, renderPlaceholderList,
  type NowMenu, type ReplayCell, type ReplayVerdict, type PickRow,
} from "./capability-pack.js";
export {
  WHO_STYLES, SESSION_SOURCE_STYLES, renderPermitNote, renderPermitRow, renderTranscript,
  type MwPermitNote, type MwPermitRowOptions, type MwTranscriptEntry, type MwTranscriptOptions, type MwTranscriptWho,
} from "./session-sources.js";
export {
  WORK_RECORD_STYLES, renderCategoryBar, renderKindMark,
  type MwCategoryBarHue, type MwCategoryBarOptions, type MwCategorySegment, type MwKindMarkHue, type MwKindMarkOptions,
} from "./work-records.js";
export {
  HOME_PAGE_ADOPTION_STYLES, renderCheckSummary, renderCompareAdoptBar, renderEditConflict,
  type CheckSummaryItem,
} from "./home-page-adoption.js";



function defaultCloseLabel(): string {
  return uiTextOrFallback("Close", () => t.text("common.control.close"));
}

export function renderDialog(options: {
  labelledBy: string;
  title: string;
  description?: string;
  body: string;
  footer: string;
  alert?: boolean;
  className?: string;
  attrs?: Record<string, AttrValue>;
  closeLabel?: string;
}): string {
  const close = renderButton({
    variant: "ghost",
    size: "icon",
    icon: "x",
    iconOnly: true,
    label: options.closeLabel ?? defaultCloseLabel(),
    className: "mw-dialog__close",
    attrs: { "data-dialog-close": true },
  });
  return `<dialog class="${cx("mw-dialog", options.alert && "mw-dialog--alert", options.className)}" data-slot="${
    options.alert ? "alert-dialog" : "dialog"
  }" aria-labelledby="${escapeHtml(options.labelledBy)}"${renderAttrs(options.attrs)}>
    <form method="dialog" class="mw-form mw-dialog__shell">
      <header class="mw-form__header"><div><h2 id="${escapeHtml(options.labelledBy)}">${escapeHtml(options.title)}</h2>${
        options.description ? `<p>${escapeHtml(options.description)}</p>` : ""
      }</div>${close}</header>
      <div class="mw-form__body">${options.body}</div>
      <footer class="mw-form__footer">${options.footer}</footer>
    </form>
  </dialog>`;
}

export function renderAlertDialog(options: Parameters<typeof renderDialog>[0]): string {
  return renderDialog({ ...options, alert: true });
}

export function renderTooltip(options: { text: string; className?: string }): string {
  return `<span class="${cx("mw-tooltip", options.className)}" data-slot="tooltip" role="tooltip">${escapeHtml(options.text)}</span>`;
}

function hintIdent(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+/, "") || "hint";
}

export function renderHint(options: {
  id: string;
  label: string;
  text?: string;
  html?: string;
  iconName?: Parameters<typeof icon>[0];
}): string {
  const ident = hintIdent(options.id);
  const anchor = `--${ident}`;
  const body = options.html ?? escapeHtml(options.text ?? "");
  return `<span class="mw-hint"><button type="button" class="mw-hint__trigger" popovertarget="${escapeHtml(ident)}" aria-label="${escapeHtml(options.label)}" style="anchor-name: ${anchor}">${icon(options.iconName ?? "circle-alert")}</button><div id="${escapeHtml(ident)}" class="mw-tooltip mw-hint__tooltip" data-slot="tooltip" role="tooltip" popover="auto" style="position-anchor: ${anchor}">${body}</div></span>`;
}


export function renderDrawer(options: {
  labelledBy: string;
  title: string;
  description?: string;
  body: string;
  footer?: string;
  side?: "left" | "right" | "bottom";
  className?: string;
  attrs?: Record<string, AttrValue>;
  closeLabel?: string;
}): string {
  const close = renderButton({
    variant: "ghost",
    size: "icon",
    icon: "x",
    iconOnly: true,
    label: options.closeLabel ?? defaultCloseLabel(),
    className: "mw-dialog__close",
    attrs: { "data-dialog-close": true },
  });
  return `<dialog class="${cx("mw-drawer", `mw-drawer--${options.side ?? "left"}`, options.className)}" data-slot="drawer" aria-labelledby="${escapeHtml(options.labelledBy)}"${renderAttrs(options.attrs)}>
    <form method="dialog" class="mw-form mw-drawer__shell">
      <header class="mw-form__header"><div><h2 id="${escapeHtml(options.labelledBy)}">${escapeHtml(options.title)}</h2>${
        options.description ? `<p>${escapeHtml(options.description)}</p>` : ""
      }</div>${close}</header>
      <div class="mw-form__body mw-scroll">${options.body}</div>
      ${options.footer ? `<footer class="mw-form__footer">${options.footer}</footer>` : ""}
    </form>
  </dialog>`;
}

export function renderContextMenu(options: { items: string; className?: string }): string {
  return `<div class="${cx("mw-menu", "mw-menu--context", options.className)}" data-slot="context-menu" role="menu">${options.items}</div>`;
}

export function renderCommand(options: {
  labelledBy: string;
  label?: string;
  placeholder: string;
  groups: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  return `<dialog class="${cx("mw-dialog", "mw-command", options.className)}" data-slot="command" aria-labelledby="${escapeHtml(options.labelledBy)}"${renderAttrs(options.attrs)}>
    <form method="dialog" class="mw-command__shell">
      <header><h2 id="${escapeHtml(options.labelledBy)}" class="mw-sr-only">${escapeHtml(options.label ?? options.placeholder)}</h2>
      <input class="mw-input" data-slot="command-input" type="search" placeholder="${escapeHtml(options.placeholder)}"></header>
      <div class="mw-command__list" role="listbox">${options.groups}</div>
    </form>
  </dialog>`;
}

// The parts for batch 35's Coding A phase: decided in docs/design/coding-daily-basics/README.md (all four blocks A, user
// 2026-11-04). Markup builders live in `@molis-ai/molis-work-plugin-sdk/ui` so Coding and the board draw one source; the rules are
// here, on tokens only. The composer's pictures are the attachment strip's picture layout (`COMPOSER_PICTURES_STYLES`), which the
// composer's own sheet carries (`COMPOSER_STYLES`). The component board's samples are in `src/board/catalog-coding-basics.ts`.

// (1) Command chip: the command above the words on --accent-soft, its source quiet beside it; the prompt it sends is the platform
// disclosure, placed by the page. (2) Check line: under the review card's title, one line of status marks each with its source,
// one row per error under it; filled unless everything is done, so 没查 never looks like 没有错误. On a narrow card only a done
// fact's source gives way, never the file that explains a failure.
export const CODING_BASICS_STYLES = /* @__PURE__ */ (() => `${COMPOSER_CHIP_STYLES}
  .mw-cmdprompt { max-width: 100%; min-width: 0; font-size: 12px; color: var(--ink-soft); }
  .mw-cmdprompt > pre { margin: 4px 0 0; max-height: 160px; overflow: auto; padding: 8px 10px; border-radius: var(--r-row); background: var(--surface-soft); font: 12px/1.55 var(--font-mono); white-space: pre-wrap; overflow-wrap: anywhere; }
  .mw-checks { display: grid; min-width: 0; background: var(--surface-soft); box-shadow: inset 0 1px 0 var(--line); }
  .mw-checks.is-quiet { background: transparent; }
  .mw-checks__line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; padding: 8px 16px; min-width: 0; font-size: 12px; }
  .mw-checks__fact { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
  .mw-checks__fact { flex-wrap: wrap; }
  .mw-checks__fact > small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: var(--faint); }
  .mw-checks__fact:not(.is-done) > small { white-space: normal; overflow-wrap: anywhere; }
  .mw-checks .mw-status { white-space: normal; line-height: 1.35; padding-block: 2px; }
  .mw-checks .mw-status > span { overflow: visible; text-overflow: clip; }
  .mw-checks__errors { display: grid; gap: 4px; margin: 0; padding: 0 16px 8px; list-style: none; font-size: 12px; }
  .mw-checks__errors > li { display: flex; align-items: baseline; gap: 6px; min-width: 0; color: var(--red); }
  .mw-checks__errors > li > svg { width: 12px; height: 12px; flex: none; align-self: center; }
  .mw-checks__errors b { flex: none; font: var(--weight-control) 12px var(--font-mono); }
  .mw-checks__errors span { min-width: 0; color: var(--ink-soft); overflow-wrap: anywhere; }
  @media (max-width: 760px) { .mw-checks__fact.is-done > small { display: none; } }
  .assistant-code pre { tab-size: var(--code-tab, 4); }
`)();

/**
 * The one input (styles/capsule-composer.ts): the platform's composer with the circle of how things stand at its start, and next steps
 * as its first row, which give way as soon as the person types. The workbench puts its own parts around the same composer
 * (apps/workbench/src/assistant-dock.ts); this draws it still, for the component board and a page's first screen.
 */
export function renderCapsule(options: { composer: MwComposerOptions; status: { state: "wait" | "run" | "idle"; label: string; attrs?: Record<string, AttrValue> }; next?: InteractionNextStep[] }): string {
  const { composer, status, next } = options;
  return `<div class="mw-capsule" data-slot="capsule">${next?.length ? `<div class="assistant-next-row">${renderInteractionNextSteps(next, undefined, { max: next.length })}</div>` : ""}<div class="assistant-composer">${renderComposer(composer)}</div>`
    + `<button type="button" class="mw-capsule__state" data-state="${status.state}" aria-label="${escapeHtml(status.label)}" title="${escapeHtml(status.label)}"${renderAttrs(status.attrs)}>${icon(status.state === "wait" ? "clipboard" : "clock")}</button></div>`;
}

// The parts for choosing a look (docs/design/appearance-selection/README.md; 113 ⑩ replaced plan C's try-then-apply with click to use, undo in the
// toast): the look card and the specimen card. Settings › Interface and language is the product page that draws them; the component board shows them
// beside its own samples (`src/board/catalog-appearance.ts`). Every control inside is an existing one: these parts only place them.

/** The words a part is drawn in: the page's own reader (a key and its values in, the text out). */
export type LookSay = (key: string, values?: Readonly<Record<string, string | number>>) => string;
export type LookTheme = "light" | "dark";

/** The recommended font's name as a look card says it: the baseline font is the system sans. */
export const BASELINE_FONT_NAME = "workbench.font.system-sans";

export interface AppearanceLook {
  readonly id: string;
  readonly name: string;
  readonly editable?: boolean;
  readonly previewSkin?: string;
  readonly by: string;
}

export interface LookCardState {
  readonly inUse?: boolean;
  readonly fails?: boolean;
  readonly pressed?: boolean;
  readonly menuOpen?: boolean;
  readonly more?: boolean;
  readonly name?: string;
  readonly fontName?: string;
}

/**
 * One look as a card: the picture the look draws of itself, its name and where it came from, the type it suggests, and what state it is in, said in
 * words. The whole card is one button; the more-actions button beside it is the card's other control, not inside the first.
 */
export function renderLookCard(say: LookSay, look: AppearanceLook, state: LookCardState = {}): string {
  const t = (text: string, values?: Record<string, string | number>) => escapeHtml(say(text, values));
  const name = state.name ?? look.name;
  const badges = [
    `<span class="mw-look-card__current"${state.inUse ? "" : " hidden"}>${renderBadge({ label: say("workbench.appearance-picker.use"), tone: "success" })}</span>`,
    state.fails ? renderBadge({ label: say("workbench.settings-connector-account.check-failed"), tone: "warning" }) : "",
  ].join("");
  const picture = `<span class="mw-look-card__view" data-look="${escapeHtml(look.id)}"${look.previewSkin ? ` data-ui-skin="${escapeHtml(look.previewSkin)}"` : ""} aria-hidden="true"><span class="mw-look-card__sheet"><span class="mw-look-card__sample">Aa 你好 12</span><i class="mw-look-card__line"></i><i class="mw-look-card__line"></i><span class="mw-look-card__marks"><i class="mw-look-card__button"></i><i class="mw-look-card__dot"></i><i class="mw-look-card__dot"></i><i class="mw-look-card__dot"></i></span></span></span>`;
  const mine = look.editable === true;
  const items = renderMenuItem({ label: say("workbench.appearance-picker.duplicate-as-mine"), iconName: "copy" })
    + (mine ? renderMenuItem({ label: say("workbench.appearance-picker.export"), iconName: "download" }) + renderMenuItem({ label: say("workbench.context-onboarding.remove"), iconName: "trash", danger: true, disabled: state.inUse, ...(state.inUse ? { description: say("workbench.appearance-picker.a-look-in-use-can-t-be") } : {}) }) : "");
  const more = renderButton({ label: say("workbench.appearance-picker.more-actions-name", { name }), variant: "ghost", size: "sm", icon: "more", iconOnly: true, attrs: { "aria-haspopup": "menu", "aria-expanded": String(Boolean(state.menuOpen)), "data-compose-menu-toggle": "" } });
  return `<div class="mw-look-card" data-look-card="${escapeHtml(look.id)}">
    <button type="button" class="mw-look-card__pick" aria-pressed="${Boolean(state.pressed)}"${state.inUse ? " data-look-in-use" : ""}>
      ${picture}
      <span class="mw-look-card__text"><span class="mw-look-card__name">${escapeHtml(name)}</span><span class="mw-look-card__meta">${t("workbench.appearance-picker.by-suggests-font", { by: look.by, font: state.fontName ?? say(BASELINE_FONT_NAME) })}</span></span>
      <span class="mw-look-card__badges">${badges}</span>
    </button>
    ${state.more ? `<div class="mw-look-card__more">${more}<div class="mw-compose__menu" data-compose-menu${state.menuOpen ? " data-menu-held" : " hidden"}>${renderMenu({ items })}</div></div>` : ""}
  </div>`;
}

export const renderLookGroup = (say: LookSay, cards: string, className = ""): string =>
  `<div class="mw-look-grid${className}" role="group" aria-label="${escapeHtml(say("workbench.env.skin"))}" data-look-cards>${cards}</div>`;

export interface LookProofOptions {
  readonly look: AppearanceLook;
  /** Keeps the canvas in one theme whatever the page does; left out it wears the page's. */
  readonly theme?: LookTheme;
  readonly name?: string;
  readonly scopes?: { readonly skin: string; readonly font: string; readonly mono: string };
}

/** The picture of a look: the lists, forms, buttons, long text, numbers and code a look has to carry. A picture, not a form: inert, and named once as a whole. */
export function renderLookCanvas(say: LookSay, look: AppearanceLook, name: string, theme?: LookTheme, scopes?: LookProofOptions["scopes"]): string {
  const t = (text: string) => escapeHtml(say(text));
  const row = (state: StateRingState, title: string, end: string) => `<li>${renderStateRing({ state })}<span>${t(title)}</span><span>${escapeHtml(end)}</span></li>`;
  return `<div class="mw-look-proof__picture" role="img" aria-label="${escapeHtml(say("workbench.appearance-picker.specimen-name-picture-not-operable", { name }))}">
    <div class="mw-look-proof__canvas" data-look="${escapeHtml(look.id)}"${theme ? ` data-look-theme="${theme}"` : ""}${scopes ? ` data-ui-skin="${escapeHtml(scopes.skin)}" data-ui-font="${escapeHtml(scopes.font)}" data-ui-mono="${escapeHtml(scopes.mono)}"` : ""} inert>
      <div class="mw-look-proof__sheet">
        <h4><span>${t("workbench.appearance-picker.this-week")}</span>${renderBadge({ label: say("workbench.appearance-picker.value-3-items"), tone: "info" })}</h4>
        <ul class="mw-look-proof__rows">${row("done", "workbench.appearance-picker.tidy-the-interview-notes", "09:41")}${row("running", "workbench.appearance-picker.draft-the-q4-plan", say("workbench.assistant-delivery.progress"))}${row("waiting", "workbench.appearance-picker.wait-for-design-review", "11/06")}</ul>
        ${renderField({ label: say("workbench.context-onboarding.project-name"), control: renderInput({ value: say("workbench.appearance-picker.molis-launch"), invalid: true }), error: say("workbench.appearance-picker.a-project-with-this-name-already-exists") })}
        <div class="mw-look-proof__buttons">${renderButton({ label: say("common.control.save"), variant: "primary" })}${renderButton({ label: say("common.control.cancel"), variant: "secondary" })}${renderButton({ label: say("workbench.context-toolbar.more"), variant: "ghost", icon: "more" })}</div>
        <p class="mw-look-proof__read">${t("workbench.appearance-picker.on-4-november-2026-1-284-notes")}</p>
        <pre class="mw-look-proof__code">const look = "<span data-look-code-name>${escapeHtml(look.id)}</span>";  // ${t("workbench.appearance-picker.monospace")}</pre>
      </div>
    </div>
  </div>`;
}

/**
 * The specimen card: the look in use, drawn on a canvas of everything a look has to carry. It offers nothing: a click on a card or a font puts it to
 * use at once (113 ⑩), and the toast that says so is where it is undone.
 */
export function renderLookProof(say: LookSay, options: LookProofOptions): string {
  const { look, theme } = options;
  const name = options.name ?? look.name;
  return `<article class="mw-card mw-look-proof" data-slot="card">
    <header class="mw-card__header"><div><h3 class="mw-card__title">${escapeHtml(say("workbench.settings-appearance.specimen"))}</h3><p class="mw-card__description">${escapeHtml(say("workbench.appearance-picker.use-name", { name }))}</p></div>${renderBadge({ label: say("workbench.appearance-picker.use"), tone: "success" })}</header>
    <div class="mw-card__panel">${renderLookCanvas(say, look, name, theme, options.scopes)}</div>
    <footer class="mw-card__footer"><p class="mw-look-proof__status">${escapeHtml(say("workbench.appearance-picker.click-to-use-every-window-follows"))}</p></footer>
  </article>`;
}

// The parts for Batch 33 (Coding environment & recovery, and materials verification & scope/model recovery):
// decided in docs/design/coding-env-recovery/README.md (A/A/A/A) and docs/design/materials-recovery/README.md (B/A/A).
// Markup builders live in `@molis-ai/molis-work-plugin-sdk/ui` so Coding, Workbench onboarding, and the component board draw one source of truth.
export {
  renderCodingRoundMaterials,
  renderEnvChecklist,
  renderEnvCheckRow,
  renderMaterialIssueRow,
  renderMaterialsFunnel,
  renderMaterialsTrack,
  renderRoundReportCard,
  renderScopeDeltaCard,
  renderTaskAttemptBudget,
  type MwBadgeTone,
  type MwCodingRoundMaterialItem,
  type MwCodingRoundMaterialsOptions,
  type MwEnvChecklistOptions,
  type MwEnvCheckRowOptions,
  type MwInlineRecoveryBlock,
  type MwMaterialIssueRowOptions,
  type MwMaterialsTrackOptions,
  type MwRoundReportCardOptions,
  type MwRoundReportCheck,
  type MwScopeDeltaCardOptions,
  type MwScopeDeltaItem,
  type MwTaskAttemptBudgetOptions,
} from "@molis-ai/molis-work-plugin-sdk/ui";

// 1 · Environment checklist & round materials list; 2 · Task card attempt & budget strip; 3 · Round report card & code revision badge.
export const RECOVERY_STAGE_PARTS_STYLES = `
.mw-rec-list,.mw-attempt,.mw-report-card{border-radius:var(--r-card,12px);background:var(--paper);box-shadow:0 0 0 1px color-mix(in srgb,var(--ink) 6%,transparent),var(--shadow-soft);min-width:0}
.mw-rec-list{overflow:hidden}
.mw-rec-list__head,.mw-rec-row,.mw-rec-list__foot,.mw-attempt__line,.mw-attempt summary,.mw-attempt__acts,.mw-report-card__head{display:flex;align-items:center;min-width:0}
.mw-attempt__past,.mw-report-card__chk{display:flex;align-items:flex-start;min-width:0}
.mw-attempt__past>.mw-state-ring,.mw-report-card__chk>.mw-state-ring{flex:none;margin-top:calc((1lh - 1em - 2px)/2)}
.mw-rec-list__head,.mw-rec-list__foot,.mw-attempt,.mw-report-card__head,.mw-report-card h3,.mw-rec-row__kv>span,.mw-rec-row__mrow>span{font-size:12px;color:var(--muted)}
.mw-rec-list__head,.mw-rec-row__kv>b,.mw-rec-row__mrow>b,.mw-rec-list__foot>b,.mw-report-card h3{font-weight:var(--weight-control,500)}
.mw-rec-list__head>.mw-rec-grow,.mw-rec-row__kv,.mw-rec-row__kv>span,.mw-rec-row__mrow,.mw-rec-row__mrow>span,.mw-rec-list__foot>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-rec-list__head>.mw-rec-grow,.mw-rec-row__kv,.mw-rec-row__mrow,.mw-attempt__line>.mw-rec-grow,.mw-report-card__head>.mw-rec-grow{flex:1;min-width:0}
.mw-rec-row,.mw-rec-recovery,.mw-rec-list__foot,.mw-report-card>section{box-shadow:inset 0 1px 0 var(--line);min-width:0}
.mw-attempt__why,.mw-attempt__past,.mw-report-card__chk>.mw-rec-grow{overflow-wrap:anywhere}
.mw-rec-list__head{gap:8px;min-height:40px;padding:0 12px 0 16px}
.mw-rec-list__head>.mw-rec-grow,.mw-rec-row__mrow{display:flex;align-items:center;gap:8px}
.mw-rec-row{gap:12px;min-height:40px;padding:4px 12px 4px 16px}
.mw-rec-row>.mw-state-ring{flex:none}
.mw-rec-row__kv{display:flex;align-items:baseline;gap:12px}
.mw-rec-row__kv>b{flex:none;width:96px;color:var(--ink-soft);overflow:hidden;text-overflow:ellipsis}
.mw-rec-row__mrow>b{flex:0 1 auto;max-width:55%;overflow:hidden;text-overflow:ellipsis;color:var(--ink)}
.mw-rec-recovery{padding:8px 12px 12px 16px;background:var(--surface-soft)}
.mw-rec-list__foot{flex-wrap:wrap;gap:8px;min-height:40px;padding:6px 16px}
.mw-rec-list__foot>b{color:var(--ink-soft)}
.mw-rec-list__foot>span{flex:1 1 14em}
.mw-attempt{display:grid;gap:8px;padding:8px 12px 12px}
.mw-attempt__line{flex-wrap:wrap;gap:6px;color:var(--ink-soft);font-variant-numeric:tabular-nums}
.mw-attempt__meter{height:4px;border-radius:999px;background:var(--rail);overflow:hidden;display:flex}
.mw-attempt__meter>i{display:block;width:100%;height:100%;background:var(--green);transform-origin:0 50%;transition:transform var(--dur-arrive,420ms) var(--ease-quint)}
.mw-attempt__meter>i.is-hot{background:var(--amber)}
.mw-attempt__why{line-height:1.5}
.mw-attempt summary{min-height:32px;cursor:pointer}
.mw-attempt__past{gap:6px;padding-top:4px}
.mw-attempt__acts,.mw-report-card__acts{display:flex;flex-wrap:wrap;gap:8px}
.mw-report-card{display:grid;gap:4px;padding:8px 16px 16px}
.mw-report-card.is-accepted{box-shadow:0 0 0 1px color-mix(in srgb,var(--green) 40%,transparent),var(--shadow-soft)}
.mw-report-card__head{flex-wrap:wrap;gap:8px;min-height:40px}
.mw-report-card>section{display:grid;gap:2px;padding:8px 0 4px}
.mw-report-card h3{margin:0 0 4px}
.mw-report-card__chk{flex-wrap:wrap;gap:8px;padding:6px 0;line-height:20px;font-size:13px;color:var(--ink-soft)}
.mw-report-card__chk>.mw-rec-grow{flex:1 1 12em;min-width:0}
.mw-report-card__chk>.mw-btn{margin-block:-4px}
.mw-report-card__chk.is-quiet{color:var(--muted)}
.mw-report-card__ver{display:inline-flex;align-items:center;gap:4px;flex:none;font:500 11px/20px var(--font-mono);color:var(--muted);font-variant-numeric:tabular-nums}
.mw-report-card__ver>svg{width:12px;height:12px}
.mw-report-card__acts{padding-top:8px}
@media (max-width:760px){.mw-rec-row__kv>b{width:72px}}
@media (prefers-reduced-motion:reduce){.mw-attempt__meter>i{transition:none}}
`;

// 4 · Materials 5-number funnel, 5-cell progress track & issue reason row (materials-recovery B); 5 · Scope & model delta card (materials-recovery A).
export const MATERIALS_RECOVERY_PARTS_STYLES = `
.mw-file-kind--env{background:color-mix(in srgb,var(--amber) 12%,transparent);color:var(--amber)}
.mw-file-kind--txt{color:var(--mark-slate,var(--ink-soft))}
.mw-mr-funnel>li>b,.mw-mr-funnel>li>span,.mw-mr-delta__copy>small{overflow-wrap:anywhere}
.mw-mr-cells,.mw-mr-why,.mw-mr-delta__head,.mw-mr-delta__row{font-size:12px}
.mw-mr-why,.mw-mr-delta__head,.mw-mr-delta__row{display:flex;align-items:center;gap:8px;min-width:0}
.mw-mr-funnel{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:4px;padding:8px 10px;border-radius:var(--r-row,10px);background:var(--surface-soft);margin:0;list-style:none}
.mw-mr-funnel>li{display:grid;gap:2px;min-width:0;padding:4px 6px;border-radius:var(--r-tag,6px);font-size:11px;color:var(--muted)}
.mw-mr-funnel>li>b{font-size:15px;font-weight:var(--weight-title,600);color:var(--ink);font-variant-numeric:tabular-nums;line-height:1.2}
.mw-mr-cells,.mw-mr-track{display:inline-flex;align-items:center}
.mw-mr-cells{gap:8px;color:var(--muted);white-space:nowrap}
.mw-mr-track{gap:3px}
.mw-mr-track>i{width:8px;height:4px;border-radius:2px;background:var(--line-strong);transition:background-color var(--dur-move,250ms) var(--ease-quint)}
.mw-mr-track>i.is-on{background:var(--green)}
.mw-mr-track>i.is-stop{background:var(--amber)}
.mw-mr-track.is-err>i.is-stop{background:var(--red)}
.mw-mr-why{list-style:none;flex-wrap:wrap;gap:6px 10px;margin:-1px 0 4px;padding:2px 8px 8px 40px;border-radius:0 0 var(--r-row,10px) var(--r-row,10px);background:color-mix(in srgb,var(--amber) 8%,transparent);color:var(--ink-soft);line-height:1.5}
.mw-mr-why.is-err{color:var(--red)}
.mw-mr-why>span{flex:1 1 12em;min-width:0;overflow-wrap:anywhere}
.mw-mr-why__acts{display:inline-flex;flex-wrap:wrap;gap:8px}
.mw-mr-why__acts > .mw-btn{white-space:normal;overflow-wrap:anywhere;text-align:start}
.mw-mr-delta{display:grid;gap:6px;padding:10px 12px;border-radius:var(--r-card,12px);background:var(--surface-soft);box-shadow:inset 0 0 0 1px var(--line);min-width:0}
.mw-mr-delta__head{justify-content:space-between;font-weight:var(--weight-title,600);color:var(--ink)}
.mw-mr-delta__head>small,.mw-mr-delta__copy>small{font-size:11px;color:var(--muted)}
.mw-mr-delta__head>small{font-weight:var(--weight-body,400)}
.mw-mr-delta__row{min-height:26px;color:var(--ink-soft)}
.mw-mr-delta__tile{width:20px;height:20px;border-radius:var(--r-tag,6px);display:grid;place-items:center;flex:none;background:var(--rail);color:var(--ink-soft)}
.mw-mr-delta__tile>svg{width:12px;height:12px}
.mw-mr-delta__row.is-add .mw-mr-delta__tile,.mw-mr-delta__row.is-redo .mw-mr-delta__tile{background:var(--accent-soft);color:var(--accent-strong)}
.mw-mr-delta__row.is-rem .mw-mr-delta__tile{background:var(--amber-soft);color:var(--amber)}
.mw-mr-delta__row.is-keep .mw-mr-delta__tile{background:var(--green-soft);color:var(--green)}
.mw-mr-delta__copy{flex:1;min-width:0;display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}
.mw-mr-delta__copy>b{font-weight:var(--weight-control,500);color:var(--ink);overflow-wrap:anywhere}
.mw-mr-delta__copy>small{max-width:100%}
@media (max-width:760px){.mw-mr-funnel{grid-template-columns:repeat(3,minmax(0,1fr))}.mw-mr-why{padding-left:8px}}
@media (max-width:560px){.mw-mr-cells{gap:4px}.mw-mr-cells .mw-mr-track>i{width:5px}.mw-mr-cells .mw-status{min-width:0;padding-inline:4px}}
@media (max-width:380px){.mw-mr-cells .mw-mr-track{display:none}}
@media (prefers-reduced-motion:reduce){.mw-mr-track>i{transition:none}}
`;

export const RECOVERY_PARTS_STYLES = /* @__PURE__ */ (() => `${RECOVERY_STAGE_PARTS_STYLES}${MATERIALS_RECOVERY_PARTS_STYLES}`)();

/*
 * The arrival components: what the opening, the Welcome questions, the project chooser and the new-project journey
 * share — the wordmark and its caption, the short-line progress, the bottom bar's context and status blocks, the goal
 * track, the file list and the project brief. Specimens are in the catalog (`/__ui/catalog#arrival`); the motion is
 * `ARRIVAL_MOTION_CLIENT_SCRIPT`. Page layout (the desk, the sheet, the bar) stays with Workbench.
 */

/** The words after the fixed “A” and “I” of the caption: A·mplify I·deas, A·waken I·magination … */
export const ARRIVAL_CAPTION_PHRASES: ReadonlyArray<readonly [string, string]> = [
  ["mplify", "deas"], ["waken", "magination"], ["dvance", "ntuition"], ["ugment", "ntelligence"],
  ["ccelerate", "nnovation"], ["rtistic", "nspiration"], ["rtful", "nteractions"], ["daptive", "nterfaces"],
];

/** The product name, one span per letter so it can type itself. Decorative letters; the name is on the wrapper. */
export function renderWordmark(options: { text?: string; label?: string; className?: string; attrs?: Record<string, AttrValue> } = {}): string {
  const text = options.text ?? "Molis Work";
  const letters = Array.from(text).map((char, index) =>
    `<span class="mw-wordmark__l" aria-hidden="true" data-i="${index}">${char === " " ? "&nbsp;" : escapeHtml(char)}</span>`).join("");
  return `<span class="${cx("mw-wordmark", options.className)}" data-slot="wordmark" data-wordmark role="img" aria-label="${escapeHtml(options.label ?? text)}"${renderAttrs(options.attrs)}>${letters}<i class="mw-wordmark__caret" aria-hidden="true"></i></span>`;
}

/**
 * “A… I…”: the two letters stay, the words after them type, hold and erase in turn. A button, so the person can stop it;
 * it also rests on hover and focus, off screen, in a hidden page and under reduced motion.
 */
export function renderCaption(options: { label: string; playLabel: string; title: string; phrases?: ReadonlyArray<readonly [string, string]>; className?: string }): string {
  const row = (initial: string) => `<span class="mw-caption__row" lang="en"><span class="mw-caption__ini">${initial}</span><span class="mw-caption__tail"></span></span>`;
  return `<button type="button" class="${cx("mw-caption", options.className)}" data-slot="caption" data-caption aria-pressed="false" aria-label="${escapeHtml(options.label)}" data-label-pause="${escapeHtml(options.label)}" data-label-play="${escapeHtml(options.playLabel)}" title="${escapeHtml(options.title)}" data-phrases="${escapeHtml(JSON.stringify(options.phrases ?? ARRIVAL_CAPTION_PHRASES))}">${row("A")}${row("I")}</button>`;
}

/** Short-line progress: done in a copper tint, the current step in copper. */
export function renderSteps(options: { total: number; current: number; label: string; className?: string }): string {
  const items = Array.from({ length: options.total }, (_, index) =>
    `<li${index === options.current ? ' aria-current="step"' : ""}${index < options.current ? ' class="is-done"' : ""}><span></span></li>`).join("");
  return `<ol class="${cx("mw-steps", options.className)}" data-slot="steps" aria-label="${escapeHtml(options.label)}">${items}</ol>`;
}

export type MwProgressTrackState = "done" | "doing" | "todo";

/** One segment per item: done in ink-soft, the one in progress in copper, the rest in the line colour. */
export function renderProgressTrack(options: { items: ReadonlyArray<{ title: string; state: MwProgressTrackState }>; label: string; className?: string }): string {
  const segments = options.items.map((item, index) =>
    `<li data-s="${item.state}" style="--i:${index}" title="${escapeHtml(item.title)}"><span class="mw-progress-track__bar"></span><span class="mw-progress-track__name">${escapeHtml(item.title)}</span></li>`).join("");
  return `<ol class="${cx("mw-progress-track", options.items.length > 7 && "is-dense", options.className)}" data-slot="progress-track" role="img" aria-label="${escapeHtml(options.label)}">${segments}</ol>`;
}

/** The bar's left block while something is only being looked at: a mark, its name and what Enter does. */
export function renderBarContext(options: { mark: string; title: string; caption: string; className?: string }): string {
  return `<div class="${cx("mw-bar-context", options.className)}" data-slot="bar-context"><span class="mw-bar-context__mark">${options.mark}</span><span class="mw-bar-context__text"><strong>${escapeHtml(options.title)}</strong><small>${escapeHtml(options.caption)}</small></span></div>`;
}

/** The bar's middle block while a step is under way or waiting: what is happening, in one line and a quieter one. */
export function renderBarStatus(options: { glyph?: PluginIconName; spin?: boolean; title: string; caption?: string; className?: string }): string {
  return `<div class="${cx("mw-bar-status", options.className)}" data-slot="bar-status" role="status" aria-live="polite"><span class="mw-bar-status__tile" aria-hidden="true">${options.spin ? renderSpinner() : icon(options.glyph ?? "info")}</span><span class="mw-bar-status__text"><strong>${escapeHtml(options.title)}</strong>${options.caption ? `<small>${escapeHtml(options.caption)}</small>` : ""}</span></div>`;
}

/** A file's kind as a small chip: its extension, in the colour of its kind (the five `--mark-*` tones). */

export interface MwFileRowOptions {
  name: string;
  size?: string;
  /** Right-hand state, already rendered (a status mark or plain words). */
  state?: string;
  /** A leading checkbox, so the row is a choice. */
  check?: { checked: boolean; attrs?: Record<string, AttrValue> };
  /** A trailing icon-only remove button, shown on hover and focus. */
  remove?: { label: string; attrs?: Record<string, AttrValue> };
  className?: string;
}

export function renderFileRow(options: MwFileRowOptions): string {
  const label = `${options.check ? `<input class="mw-check" type="checkbox"${options.check.checked ? " checked" : ""}${renderAttrs(options.check.attrs)}>` : ""}${renderFileKind(options.name)}<span class="mw-file-row__name">${escapeHtml(options.name)}</span>`;
  const remove = options.remove
    ? `<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm mw-file-row__x" data-slot="button" aria-label="${escapeHtml(options.remove.label)}" title="${escapeHtml(options.remove.label)}"${renderAttrs(options.remove.attrs)}>${icon("x")}</button>`
    : "";
  return `<li class="${cx("mw-file-row", options.className)}" data-slot="file-row">${options.check ? `<label class="mw-file-row__label">${label}</label>` : `<span class="mw-file-row__label">${label}</span>`}${options.size ? `<span class="mw-file-row__size" title="${escapeHtml(options.size)}">${escapeHtml(options.size)}</span>` : ""}${options.state ?? ""}${remove}</li>`;
}

export interface MwFileGroupOptions {
  glyph: PluginIconName;
  title: string;
  caption?: string;
  count?: string;
  /** A status mark, already rendered. */
  status?: string;
  /** The group's own checkbox (it shows a mixed state when only some of its files are chosen). */
  check?: { checked: boolean; mixed?: boolean; attrs?: Record<string, AttrValue> };
  remove?: { label: string; attrs?: Record<string, AttrValue> };
  rows: readonly string[];
  note?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}

export function renderFileGroup(options: MwFileGroupOptions): string {
  const head = `${options.check ? `<input class="mw-check" type="checkbox"${options.check.checked ? " checked" : ""}${options.check.mixed ? " data-mixed" : ""}${renderAttrs(options.check.attrs)}>` : ""}<span class="mw-file-group__ic">${icon(options.glyph)}</span><span class="mw-file-group__text"><strong>${escapeHtml(options.title)}</strong>${options.caption ? `<small>${escapeHtml(options.caption)}</small>` : ""}</span>${options.count ? `<span class="mw-file-group__count">${escapeHtml(options.count)}</span>` : ""}${options.status ?? ""}${options.remove ? `<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm mw-file-group__x" data-slot="button" aria-label="${escapeHtml(options.remove.label)}" title="${escapeHtml(options.remove.label)}"${renderAttrs(options.remove.attrs)}>${icon("x")}</button>` : ""}`;
  return `<section class="${cx("mw-file-group", options.className)}" data-slot="file-group"${renderAttrs(options.attrs)}>${options.check ? `<label class="mw-file-group__head">${head}</label>` : `<div class="mw-file-group__head">${head}</div>`}<ul class="mw-file-list">${options.rows.join("")}</ul>${options.note ? `<p class="mw-file-group__note">${escapeHtml(options.note)}</p>` : ""}</section>`;
}

/* ───────── The brief: what a directory item is, in one reading ───────── */

export interface MwBriefOptions {
  /** The state line above the title (a status mark, a few quiet facts), already rendered. */
  kicker: string;
  title: string;
  titleId?: string;
  /** The one-sentence description, or — when there is none — the sentence that says how to add one. */
  description?: string;
  descriptionMissing?: string;
  /** The focus card, already rendered. */
  focus?: string;
  /** Sections laid out side by side (two columns on a wide sheet), already rendered with `renderBriefSection`. */
  sections?: readonly string[];
  /** A quiet closing line of facts, already rendered. */
  facts?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}

/** A project's (or the personal space's) summary: the page the chooser's right-hand sheet and the new-project preview share. */
export function renderBrief(options: MwBriefOptions): string {
  const id = options.titleId ?? "brief-title";
  const description = options.description
    ? `<p class="mw-brief__desc">${escapeHtml(options.description)}</p>`
    : options.descriptionMissing ? `<p class="mw-brief__desc is-missing">${icon("info")}<span>${escapeHtml(options.descriptionMissing)}</span></p>` : "";
  return `<article class="${cx("mw-brief", options.className)}" data-slot="brief" aria-labelledby="${id}"${renderAttrs(options.attrs)}><p class="mw-brief__kicker">${options.kicker}</p><h1 class="mw-brief__title" id="${id}">${escapeHtml(options.title)}</h1>${description}${options.focus ?? ""}${options.sections?.length ? `<div class="mw-brief__cols">${options.sections.join("")}</div>` : ""}${options.facts ?? ""}</article>`;
}

export function renderBriefSection(options: { title: string; body: string; className?: string }): string {
  return `<section class="${cx("mw-brief__sec", options.className)}"><h2>${escapeHtml(options.title)}</h2>${options.body}</section>`;
}

/** The focus card: the one thing in play (a goal, with its count and track), or the plain absence of it. */
export function renderBriefFocus(options: { label: string; count?: string; title: string; body?: string; track?: string; empty?: { action?: string }; className?: string }): string {
  if (options.empty) {
    return `<section class="${cx("mw-brief__focus is-empty", options.className)}"><div><h2>${escapeHtml(options.title)}</h2>${options.body ? `<p>${escapeHtml(options.body)}</p>` : ""}</div>${options.empty.action ?? ""}</section>`;
  }
  return `<section class="${cx("mw-brief__focus", options.className)}"><header><span class="mw-brief__focus-label">${escapeHtml(options.label)}</span>${options.count ? `<span class="mw-brief__focus-count">${options.count}</span>` : ""}</header><h2>${escapeHtml(options.title)}</h2>${options.body ? `<p>${escapeHtml(options.body)}</p>` : ""}${options.track ?? ""}</section>`;
}

/** The recent-activity list: a date beside what happened. */
export function renderBriefRecent(rows: ReadonlyArray<{ when: string; text: string }>): string {
  return `<ul class="mw-brief__recent">${rows.map((row) => `<li><time>${escapeHtml(row.when)}</time><span>${escapeHtml(row.text)}</span></li>`).join("")}</ul>`;
}

export function renderBriefStatus(options: { label: string; tone: MwStatusTone; glyph: PluginIconName }): string {
  return renderStatusMark({ label: options.label, tone: options.tone, icon: options.glyph, plain: true });
}
