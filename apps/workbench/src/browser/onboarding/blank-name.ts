import { failureText, keepFailure } from "./api.js";
import { barStatus, btn, esc, glyph, question, secondary, steps, type Steps } from "./parts.js";
import type { Page } from "./state.js";
import type { Render } from "./types.js";

/** The new project as it will look in the chooser: the same brief, drawn from what is being decided. */
export function briefPreview(name: string, summary: string, nextHtml: { title: string; body: string } | null, kicker: string) {
  // The same sentence the chooser will show once the project exists: the first paragraph that says something (a heading is a title), as plain words.
  const first =
    String(summary || "")
      .split(/\n\s*\n/)
      .map((p) =>
        p
          .split("\n")
          .filter((line) => !/^\s*#{1,6}\s/.test(line))
          .join(" ")
          .replace(/\*\*([^*]+)\*\*/g, "$1")
          .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
          .replace(/\s*\[S\d+\]/g, "")
          .replace(/\x60([^\x60]+)\x60/g, "$1")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .find(Boolean) || "";
  return (
    '<div class="ob-preview" aria-label="' +
    esc(globalThis.t.text("workbench.context-onboarding.how-new-project-will-look")) +
    '"><article class="mw-brief" data-slot="brief"><p class="mw-brief__kicker"><span>' +
    esc(kicker) +
    '</span></p><h1 class="mw-brief__title ob-project-name">' +
    esc(name) +
    "</h1>" +
    (first
      ? '<p class="mw-brief__desc">' + esc(first) + "</p>"
      : '<p class="mw-brief__desc is-missing">' +
        glyph("info") +
        "<span>" +
        globalThis.t.text("workbench.context-onboarding.no-description-yet-open-project-add-line-its") +
        "</span></p>") +
    (nextHtml
      ? '<div class="mw-brief__cols"><section class="mw-brief__sec"><h2>' + nextHtml.title + "</h2>" + nextHtml.body + "</section></div>"
      : "") +
    "</article></div>"
  );
}

export function createBlankName(
  page: Page,
  app: HTMLElement,
  bar: HTMLElement,
  { stepLabels, exitButton }: Steps,
  render: Render,
  adopt: (blank: boolean) => Promise<void>,
) {
  function blankForm() {
    const title = page.blankName.trim();
    const preview = briefPreview(
      title || globalThis.t.text("workbench.context-onboarding.new-project"),
      "",
      {
        title: globalThis.t.text("workbench.project-brief.next"),
        body:
          '<p class="mw-brief__quiet">' +
          globalThis.t.text("workbench.context-onboarding.when-plugin-has-something-move-confirm-will-show") +
          "</p>",
      },
      globalThis.t.text("workbench.context-onboarding.just-now") +
        " · " +
        globalThis.t.text(
          page.materialsOnly ? "workbench.context-onboarding.bring-materials-already-read" : "workbench.context-onboarding.blank-project",
        ),
    );
    const left =
      question(
        globalThis.t.text("workbench.context-onboarding.name-new-project-2"),
        globalThis.t.text(
          page.materialsOnly
            ? "workbench.context-onboarding.imported-materials-come-project-summary-can-be-written"
            : "workbench.context-onboarding.start-space-materials-next-steps-can-follow",
        ),
      ) +
      '<form id="cx-blank-form" class="ob-name"><label class="ob-label" for="cx-blank-name">' +
      globalThis.t.text("workbench.context-onboarding.project-name") +
      "</label>" +
      '<input class="mw-input ob-name__input" id="cx-blank-name" ' +
      (page.busy ? "readonly " : "") +
      'required aria-describedby="cx-blank-name-error" autocomplete="off" data-plain-field placeholder="' +
      esc(globalThis.t.text("workbench.context-onboarding.example-autumn-content-plan")) +
      '" value="' +
      esc(page.blankName) +
      '">' +
      '<p id="cx-blank-name-error" class="cx-error ob-error" role="alert">' +
      esc(failureText(page.error)) +
      "</p></form>" +
      (page.materialsOnly
        ? ""
        : '<p class="ob-quiet">' +
          globalThis.t.text("workbench.context-onboarding.not-sure-what-project-yet") +
          " " +
          btn({
            variant: "link",
            size: "sm",
            label: globalThis.t.text("workbench.context-onboarding.start-personal-space"),
            attrs: { "data-action": "personal", disabled: page.busy },
          }) +
          "</p>");
    return {
      kind: "onboard",
      view: "blank",
      step: "sources",
      left,
      right: preview,
      bar: {
        start: exitButton() + steps(stepLabels().length, -1),
        center: barStatus({
          glyph: "plus",
          title: globalThis.t.text(
            page.materialsOnly ? "workbench.context-onboarding.bring-materials-already-read" : "workbench.context-onboarding.blank-project",
          ),
          caption: title
            ? globalThis.t.text("workbench.context-onboarding.will-create-name", { name: title })
            : globalThis.t.text("workbench.context-onboarding.write-name-begin"),
        }),
        end:
          secondary(page.materialsOnly ? "common.control.back" : "workbench.context-onboarding.bring-materials", "back") +
          btn({
            variant: "primary",
            size: "lg",
            type: "submit",
            label: globalThis.t.text("workbench.context-onboarding.create-project"),
            key: "↵",
            cls: "ob-continue",
            attrs: { form: "cx-blank-form", "aria-keyshortcuts": "Enter" },
          }),
      },
    };
  }
  function updateBlankName(field: HTMLInputElement) {
    page.blankName = field.value;
    const title = page.blankName.trim();
    if (title && field.hasAttribute("aria-invalid")) {
      field.removeAttribute("aria-invalid");
      document.getElementById("cx-blank-name-error")!.textContent = "";
    }
    const preview = app.querySelector(".ob-project-name");
    if (preview) preview.textContent = title || globalThis.t.text("workbench.context-onboarding.new-project");
    const status = bar.querySelector(".mw-bar-status__text small");
    if (status)
      status.textContent = title
        ? globalThis.t.text("workbench.context-onboarding.will-create-name", { name: title })
        : globalThis.t.text("workbench.context-onboarding.write-name-begin");
  }
  function showMissingBlankName(event: Event) {
    const field = event.target as HTMLInputElement;
    if (field.id !== "cx-blank-name" || !field.validity.valueMissing) return;
    event.preventDefault();
    field.setAttribute("aria-invalid", "true");
    document.getElementById("cx-blank-name-error")!.textContent = globalThis.t.text("workbench.context-onboarding.project-name-required");
    field.focus();
  }
  async function submitBlankName(event: SubmitEvent) {
    if ((event.target as HTMLElement).id !== "cx-blank-form") return;
    event.preventDefault();
    if (page.busy) return;
    page.blankName = document.querySelector<HTMLInputElement>("#cx-blank-name")!.value;
    page.busy = true;
    render();
    try {
      await window.molisBusy!(bar.querySelector<HTMLButtonElement>("[form=cx-blank-form]")!, () => adopt(true));
    } catch (failure) {
      page.error = keepFailure(failure);
    } finally {
      page.busy = false;
      render(page.blank && page.error ? "cx-blank-name" : undefined);
    }
  }

  return { blankForm, updateBlankName, showMissingBlankName, submitBlankName };
}
