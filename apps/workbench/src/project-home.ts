import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { escapeHtml, icon, renderButton, renderCollapsible, renderHelpButton, renderHelpDeclarationScript, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImmersiveShellPrimitives } from "./immersive-shell.js";
import { renderHomeWaiting } from "./home-waiting.js";
import { workbenchSurfaceHelpDeclaration } from "./settings-help-topics.js";

/**
 * 「记一句」 (111-3a; docs/design/whole-product `me`, `jot`): one sentence, ↵ keeps it, and beside it where it goes. The server draws the
 * field; the places are the plugins whose Manifest declares an entry that keeps a sentence (browser/jot.ts reads them when the field is used).
 */
const jotField = (options: { rows: number; placeholder: string; label: string }) =>
  `<textarea class="jot__text" rows="${options.rows}" data-jot-text data-fit data-mw-plain-input enterkeyhint="done" placeholder="${options.placeholder}" aria-label="${options.label}"></textarea>`;
const jotTarget = () => `<select class="jot__to" data-jot-to aria-label="${uiText("workbench.jot.to")}"></select>`;
const jotNote = `<p class="jot__note" data-jot-note role="status"></p>`;

/** On the personal space's home: the line, where it goes, and files for the Shelf. */
export function renderJotLine(): string {
  const files = uiText.text("workbench.jot.files");
  return `<form class="jot jot--line" data-jot><div class="jot__row">${
    jotField({ rows: 1, placeholder: uiText("workbench.jot.placeholder"), label: uiText("workbench.jot.label") })}${jotTarget()}${
    renderButton({ label: files, variant: "ghost", size: "sm", icon: "folder", iconOnly: true, attrs: { title: files, "data-jot-files": true } })
  }<input type="file" multiple hidden data-jot-pick></div>${jotNote}</form>`;
}

/** In a project, over the 项目 circle: the same sentence into the personal space, without going there. */
export function renderJotPanel(): string {
  const title = uiText("workbench.jot.panel-title");
  return `<form class="jot jot--panel" data-jot><div class="jot__head"><strong>${title}</strong>${jotTarget()}</div>${
    jotField({ rows: 3, placeholder: uiText("workbench.jot.panel-placeholder"), label: title })}${jotNote}<small class="jot__hint">${uiText("workbench.jot.panel-hint")}</small></form>`;
}

/** The personal space's row in the 项目 panel, seen from a project: its other end opens the panel above. */
export const renderJotOpener = () => `<button class="project-panel-jot" type="button" data-bar-menu="jot">${icon("edit")}<span>${uiText("workbench.jot.label")}</span></button>`;

/** The personal space's first card while the first run has not ended; `resume` is the round the person left part-way. */
export interface FirstRunCard {
  readonly resume: { readonly id: string; readonly phase: string; readonly title: string | null } | null;
}

/**
 * One question and three ways on: the first run (or the round left part-way), a project of one's own, or later. Only 「以后再说」 puts it
 * away (browser/first-run.ts). It is not a block of the page's layout: it stands over the blocks and goes when the first run ends.
 */
function renderFirstRunCard({ resume }: FirstRunCard): string {
  const title = !resume ? uiText.text("workbench.first-run.title")
    : resume.title ? uiText.text("workbench.first-run.resume-named", { title: resume.title }) : uiText.text("workbench.first-run.resume-title");
  // Sorted out and waiting for a yes (`review`, `adopting`), or still on the way there.
  const why = !resume ? "workbench.first-run.why"
    : resume.phase === "review" || resume.phase === "adopting" ? "workbench.first-run.resume-ready-why" : "workbench.first-run.resume-why";
  return `<section class="home-first-run" data-first-run data-mw-help-tip="first-run" data-mw-help-tip-priority="100" data-mw-help-tip-managed="server" aria-labelledby="home-first-run-title">
          <h2 id="home-first-run-title">${escapeHtml(title)}</h2><p>${uiText(why)}</p>
          <div class="home-first-run__ways">${
    renderButton({ label: uiText.text(resume ? "workbench.first-run.resume" : "workbench.first-run.start"), href: resume ? `/onboarding?journey=${encodeURIComponent(resume.id)}` : "/onboarding", attrs: { "data-first-run-start": true } })}${
    renderButton({ label: uiText.text("workbench.chooser.new-project"), variant: "secondary", href: "/onboarding?mode=new-project" })}${
    renderButton({ label: uiText.text("workbench.first-run.later"), variant: "ghost", attrs: { "data-first-run-later": true } })}</div>
          <p class="home-first-run__error" data-first-run-error role="alert" hidden></p>
        </section>`;
}

/**
 * Project home: the composed groups (`data-home-groups`) that the home view fills from `surfaces.compose@1`, and one peek dialog
 * the view opens for a quick look. The server draws only the frame; every row comes from the owners' presentations.
 * The heading is the project's own name under a quiet line that says which page this is: the name answers "where am I",
 * and the rows below answer what to do, so the page carries no sentence about itself.
 * The frame is the first page's grid (`mw-first-page`): the column holds the page's kind, the project's name and the groups; the
 * line under it (`data-home-margin`) opens on where the page's facts were read from. The personal space also has 「记一句」 and,
 * until the first run ends, the first card.
 */
export function renderProjectHome(name: string, { escapeHtml: e }: ImmersiveShellPrimitives, projectId?: string, firstRun?: FirstRunCard, rows = false): string {
  const personal = projectId === PERSONAL_SPACE_PROJECT_ID;
  return `<section class="desktop-work-surface immersive-home" data-work-surface="home" data-work-surface-label="${uiText("workbench.project-home.project-home")}" aria-label="${e(name)} · ${uiText("workbench.project-home.project-home")}" hidden>
    <div class="home-scroll mw-first-page" data-home-scroll><div class="mw-first-page__grid">
      <div class="mw-first-page__column">
        <div class="mw-first-page__meta"><span>${uiText("workbench.project-home.project-home")}</span><span class="mw-first-page__grow"></span><span data-home-version></span>
          <div class="home-page-actions">${renderButton({ label: uiText.text("workbench.home.layout.adjust"), variant: "ghost", size: "sm", icon: "tune", attrs: { "data-home-control": "adjust" } })}${renderButton({ label: uiText.text("workbench.home.refresh"), variant: "ghost", size: "sm", icon: "refresh", iconOnly: true, attrs: { "data-home-control": "refresh" } })}${renderHelpButton({ topic: "workbench-home", label: uiText.text("common.help.title"), size: "sm" })}</div>
          <div class="home-bar" data-home-bar hidden></div>
        </div>
        <h1>${e(name)}</h1>
        ${personal ? `<div data-my-workbench></div>${firstRun ? renderFirstRunCard(firstRun) : ""}${renderJotLine()}${renderCollapsible({
          summary: uiText.text("workbench.personal-tasks.all"), attrs: { "data-personal-tasks": true },
          body: '<div data-personal-tasks-body aria-live="polite"></div>',
        })}` : ""}
        <div class="home-read-state" data-home-status aria-live="polite"></div>${rows ? renderHomeWaiting() : ""}
        <div class="home-groups" data-home-groups></div>
        ${personal ? `<section class="placement-related" data-home-published aria-label="${uiText("workbench.publishing.published")}" hidden></section>` : `<section class="placement-related" data-placement-related aria-label="${uiText("workbench.project-home.linked-materials")}" hidden></section>`}
      </div>
      <div class="home-margin" data-home-margin></div>
    </div></div>
    <dialog class="mw-dialog home-peek" data-home-peek aria-label="${uiText("workbench.home.peek-title")}">
      <div class="home-peek__bar"><button type="button" class="mw-btn mw-btn--ghost" data-home-close>${uiText("common.presentation.close")}</button></div>
      <div data-home-peek-content></div>
      <div data-home-offers></div>
    </dialog>
    ${renderHelpDeclarationScript(workbenchSurfaceHelpDeclaration("home"))}
  </section>`;
}
