import type { OnboardingDraftBatch } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import type { SurfaceHomeText } from "@molis-ai/molis-work-design-system";
import { PLATFORM_TEXT_OWNER, SHARED_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  barStatus,
  btn,
  collapsible,
  errorLine,
  esc,
  glyph,
  note,
  primary,
  primaryText,
  question,
  secondary,
  size,
  status,
  steps,
  type Steps,
} from "./parts.js";
import { issues, type Recovery } from "./recovery.js";
import type { Handoff } from "./scope.js";
import { sourceName } from "./selection.js";
import {
  api,
  failureText,
  keepFailure,
  names,
  type Choices,
  type Page,
  type Reference,
  type Render,
  type Requests,
  type Selection,
  type Source,
  type SourceKind,
} from "./state.js";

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

function renderBlankForm(page: Page, { stepLabels, exitButton }: Steps) {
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

export function createBlankName(
  page: Page,
  app: HTMLElement,
  bar: HTMLElement,
  stepsApi: Steps,
  render: Render,
  adopt: (blank: boolean) => Promise<void>,
) {
  function updateBlankName(field: HTMLInputElement) {
    page.blankName = field.value;
    const title = page.blankName.trim();
    if (title && field.hasAttribute("aria-invalid")) {
      field.removeAttribute("aria-invalid");
      document.getElementById("cx-blank-name-error")!.textContent = "";
    }
    const preview = app.querySelector(".ob-project-name");
    if (preview) preview.textContent = title || globalThis.t.text("workbench.context-onboarding.new-project");
    const barSmall = bar.querySelector(".mw-bar-status__text small");
    if (barSmall)
      barSmall.textContent = title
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
  return { blankForm: () => renderBlankForm(page, stepsApi), updateBlankName, showMissingBlankName, submitBlankName };
}

type Detail = {
  kind?: string;
  source?: Source;
  index: number;
  issuePath?: string;
  referenceLabel?: string;
  references?: Reference[];
  sourceLabel: string;
};

// ONB-35 file details: metadata the page already holds; no material body is read or returned here.
function buildFileDetail(input: Detail) {
  const lines: string[] = [];
  let title = "",
    stateText = "";
  if (input.kind === "file" || input.kind === "issue") {
    const src = input.source;
    if (!src) return null;
    if (input.kind === "file") {
      const file = src.metadata?.files?.[input.index ?? -1];
      if (!file) return null;
      title = file.path;
      lines.push(file.path);
      lines.push(
        [
          size(file.size ?? 0),
          file.modified_ms ? globalThis.format.date(new Date(file.modified_ms).toISOString(), "date") : "",
          src.path || input.sourceLabel,
        ]
          .filter(Boolean)
          .join(" · "),
      );
      stateText = globalThis.t.text(
        (src.excluded || []).some((path) => file.path === path || file.path.startsWith(path + "/"))
          ? "workbench.context-onboarding.not-read"
          : "workbench.context-onboarding.read",
      );
    } else {
      const issue = (src.issues || []).find((item) => item.path === input.issuePath);
      if (!issue) return null;
      title = issue.path;
      lines.push(issue.path);
      lines.push([src.path || input.sourceLabel, issue.reason].filter(Boolean).join(" · "));
      stateText = globalThis.t.text("workbench.context-onboarding.not-read");
    }
  } else {
    const reference = (input.references || []).find((item) => item.label === input.referenceLabel);
    if (!reference) return null;
    title = reference.title;
    lines.push(globalThis.t.text("workbench.context-onboarding.path-version-version", { path: reference.path, version: reference.version }));
    lines.push(
      [
        size(reference.original?.size_bytes || reference.text?.bytes || 0),
        reference.original?.sha256 ? reference.original.sha256.slice(0, 16) : reference.text?.sha256?.slice(0, 16),
        reference.original?.filename || reference.title,
      ]
        .filter(Boolean)
        .join(" · "),
    );
    if (reference.duplicate_of)
      lines.push(globalThis.t.text("workbench.context-onboarding.mr-duplicate-of", { path: reference.duplicate_of }));
    stateText = reference.duplicate_of
      ? globalThis.t.text("workbench.context-onboarding.mr-duplicate")
      : reference.secret_mode === "strip"
        ? globalThis.t.text("workbench.context-onboarding.mr-secret-stripped")
        : reference.recognized_by_content
          ? globalThis.t.text("workbench.context-onboarding.mr-by-content")
          : reference.adopted
            ? globalThis.t.text("workbench.context-onboarding.mr-step-adopted")
            : reference.used_in_summary
              ? globalThis.t.text("workbench.context-onboarding.mr-used")
              : globalThis.t.text("workbench.context-onboarding.read");
  }
  if (stateText) lines.push(stateText);
  return { title, lines };
}

export function createDialogs(dialog: HTMLDialogElement, selection: Selection, page: Page, { endpoint }: Requests, render: Render) {
  let opener: HTMLElement | null = null;
  function showFileDetail(button: HTMLElement) {
    const content = buildFileDetail({
      kind: button.dataset.detailKind,
      source: selection.source(button.dataset.detailSource || ""),
      index: Number(button.dataset.detailIndex),
      issuePath: button.dataset.detailIssue,
      referenceLabel: button.dataset.detailRef,
      references: selection.journey!.summary?.references,
      sourceLabel: sourceName((button.dataset.detailSource || "") as SourceKind),
    });
    if (!content) return;
    opener = button;
    dialog.innerHTML =
      '<h2 id="cx-dialog-title">' +
      esc(globalThis.t.text("workbench.context-onboarding.details")) +
      '</h2><p class="cx-source-meta">' +
      esc(content.title) +
      '</p><div class="cx-source-body">' +
      content.lines.map(esc).join("<br>") +
      '</div><div class="cx-actions">' +
      btn({ variant: "secondary", size: "md", label: globalThis.t.text("common.control.close"), attrs: { "data-close": true } }) +
      "</div>";
    dialog.showModal();
  }
  async function cite(b: HTMLButtonElement) {
    const ref = selection.journey!.summary!.references.find((r) => r.label === b.dataset.cite);
    if (!ref) return;
    opener = b;
    // The text is staged on the Host, not in the journey; a long one shows its beginning here and is whole in Pages after adoption.
    let read;
    try {
      read = await api<{ text: string; chars: number; shown: number }>(endpoint("text/" + ref.text.sha256));
    } catch (err) {
      page.error = keepFailure(err);
      render();
      return;
    }
    const shown =
      esc(read.text) +
      (read.chars > read.shown
        ? '<p class="cx-source-meta">' +
          esc(globalThis.t.text("workbench.context-onboarding.showing-first-shown-of-chars", { shown: read.shown, chars: read.chars })) +
          "</p>"
        : "");
    dialog.innerHTML =
      '<h2 id="cx-dialog-title">' +
      esc(ref.title) +
      '</h2><div class="cx-source-meta">' +
      esc(globalThis.t.text("workbench.context-onboarding.path-version-version", { path: ref.path, version: ref.version })) +
      '</div><div class="cx-source-body">' +
      shown +
      '</div><div class="cx-actions">' +
      btn({ variant: "secondary", size: "md", label: globalThis.t.text("common.control.close"), attrs: { "data-close": true } }) +
      "</div>";
    dialog.showModal();
  }
  dialog.addEventListener("click", (e) => {
    if ((e.target as Element).closest("[data-close]")) dialog.close();
  });
  dialog.addEventListener("close", () => opener?.focus());
  return { showFileDetail, cite };
}
export type Dialogs = ReturnType<typeof createDialogs>;

/* ───────── Naming: what the project is, and what it starts with ───────── */
function markdown(text: string) {
  const out: string[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) {
      out.push("<p>" + paragraph.join("\n") + "</p>");
      paragraph = [];
    }
  };
  for (const line of esc(text).split("\n")) {
    const heading = /^#{1,3} (.+)$/.exec(line);
    if (heading) {
      flush();
      out.push("<h3>" + heading[1] + "</h3>");
    } else if (!line.trim()) flush();
    else paragraph.push(line);
  }
  flush();
  return out
    .join("")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(
      /\[S(\d+)\]/g,
      '<button class="cx-citation" data-cite="S$1" aria-label="' +
        globalThis.t.text("workbench.context-onboarding.view-source") +
        ' S$1">[S$1]</button>',
    );
}

// Drafts from the same materials, by the plugin that drafts them (contract-design §2.5): the person keeps what they want; only the selected items are submitted.
// Each draft state uses the platform's status tone.
const DRAFT_TONE: Record<string, [string, string]> = {
  answer: ["attention", "status-needs-you"],
  running: ["progress", "status-progress"],
  waiting: ["hold", "status-waiting"],
  idle: ["quiet", "status-todo"],
};

function renderDraftsList(selection: Selection, choices: Choices) {
  const d = selection.journey!.drafts;
  if (!d) return "";
  if (d.status === "none") return '<p class="mw-brief__quiet">' + globalThis.t.text("workbench.context-onboarding.no-plugin-drafts") + "</p>";
  // One list to confirm, however many batches the drafts were organized in; a batch not read back yet shows nothing of its own.
  const batches = (d.batches || []).map((b) => b.snapshot).filter((batch): batch is OnboardingDraftBatch => batch !== null),
    candidates = batches.flatMap((b) => b.candidates),
    referenceOnly = batches.reduce((n, b) => n + b.reference_only, 0);
  const say = (ref: OnboardingDraftBatch["notes"][number]) =>
    globalThis.say("literal" in ref
      ? { literal: ref.literal }
      : { ...ref, owner: ref.key.startsWith(SHARED_OWNER + ".") ? PLATFORM_TEXT_OWNER : d.plugin_id! });
  if (d.status === "pending")
    return (
      '<p class="mw-brief__quiet" role="status">' +
      (d.total > 1
        ? globalThis.t.text("workbench.context-onboarding.drafting-batch", { n: d.total, k: Math.min(d.batches.length + 1, d.total) })
        : globalThis.t.text("workbench.context-onboarding.finding-what-needs-materials")) +
      "</p>"
    );
  if (d.status === "failed" || !batches.length)
    return (
      '<p class="mw-brief__quiet">' +
      (d.error
        ? globalThis.t.text("workbench.context-onboarding.drafts-unavailable-reason", { reason: esc(d.error) })
        : globalThis.t.text("workbench.context-onboarding.drafts-unavailable")) +
      "</p>"
    );
  const open = candidates.filter((c) => !c.decision);
  if (!choices.draftPicked) choices.draftPicked = new Set(open.filter((c) => c.selected).map((c) => c.candidate_id));
  const truncated = batches.some((b) => b.truncated)
    ? '<p class="mw-brief__hint" data-cx-truncated>' + globalThis.t.text("common.model.answer-truncated") + "</p>"
    : "";
  const notes =
    truncated +
    batches
      .flatMap((b) => b.notes)
      .map((n) => '<p class="mw-brief__hint">' + say(n) + "</p>")
      .join("");
  if (!open.length)
    return '<p class="mw-brief__quiet">' + globalThis.t.text("workbench.context-onboarding.nothing-materials-needs-move") + "</p>" + notes;
  return (
    '<p class="mw-brief__hint">' +
    globalThis.t.text("workbench.context-onboarding.selected-drafts") +
    " <b>" +
    globalThis.t.text("workbench.context-onboarding.n-total-selected", { n: choices.draftPicked.size, total: open.length }) +
    '</b></p><ul class="mw-file-list cx-drafts">' +
    open
      .map((c) => {
        const k = DRAFT_TONE[c.label.state] || DRAFT_TONE.idle,
          meta = c.meta.map(say).filter(Boolean).join(" · ");
        return (
          '<li class="mw-file-row is-todo cx-draft"><label class="mw-file-row__label"><input type="checkbox" class="mw-check" id="cx-t-' +
          esc(c.candidate_id) +
          '" data-draft="' +
          esc(c.candidate_id) +
          '" ' +
          (choices.draftPicked!.has(c.candidate_id) ? "checked" : "") +
          '><span class="cx-draft-copy"><span class="mw-file-row__name">' +
          esc(c.title) +
          "</span>" +
          (meta ? '<small class="cx-draft-meta">' + meta + "</small>" : "") +
          (c.evidence ? '<small class="cx-draft-evidence">“' + esc(c.evidence) + "”</small>" : "") +
          "</span></label>" +
          status(globalThis.say.text({ owner: d.plugin_id!, ...c.label.text }), k[0], k[1]) +
          "</li>"
        );
      })
      .join("") +
    "</ul>" +
    notes +
    (referenceOnly
      ? '<p class="mw-brief__hint">' + globalThis.t.text("workbench.context-onboarding.reference-only-count", { n: referenceOnly }) + "</p>"
      : "")
  );
}

function renderReviewStep(
  selection: Selection,
  page: Page,
  choices: Choices,
  { exitButton, stepsBar }: Steps,
  { lateNotice, verificationPanel }: Recovery,
  { takeChoice, documentsChoice }: Handoff,
) {
  const { existing, picked } = selection;
  const journey = selection.journey!;
  const s = journey.summary!,
    draftsHtml = renderDraftsList(selection, choices),
    picks = choices.draftPicked ? choices.draftPicked.size : 0;
  const left =
    (existing()
      ? question(
          globalThis.t.text("workbench.context-onboarding.name-summary-existing"),
          globalThis.t.text("workbench.context-onboarding.summary-goes-into-project", { project: journey.project_title || "" }),
        )
      : question(
          globalThis.t.text("workbench.context-onboarding.name-new-project"),
          globalThis.t.text("workbench.context-onboarding.project-suggestion-was-drawn-materials-name-summary-can"),
        )) +
    errorLine(page.error || journey.error) +
    lateNotice() +
    '<div class="ob-name"><label class="ob-label" for="cx-project-title">' +
    globalThis.t.text(existing() ? "workbench.context-onboarding.summary-title" : "workbench.context-onboarding.project-name") +
    '</label><input id="cx-project-title" class="mw-input ob-name__input" data-plain-field value="' +
    esc(s.title) +
    '"></div>' +
    '<div class="ob-name"><div class="cx-actions"><span class="ob-label">' +
    globalThis.t.text("workbench.context-onboarding.work-summary") +
    "</span>" +
    btn({
      variant: "ghost",
      size: "sm",
      label: globalThis.t.text(page.editing ? "workbench.context-onboarding.done-editing" : "workbench.context-onboarding.edit-summary"),
      attrs: { "data-action": "edit" },
    }) +
    "</div>" +
    (s.truncated ? note(globalThis.t.text("workbench.context-onboarding.summary-truncated"), "circle-alert", "warning") : "") +
    (page.editing
      ? '<textarea id="cx-summary-editor" class="mw-textarea cx-summary-editor" rows="10" aria-label="' +
        globalThis.t.text("workbench.context-onboarding.edit-summary") +
        '">' +
        esc(s.body) +
        "</textarea>"
      : '<div class="cx-summary">' + markdown(s.body) + "</div>") +
    "</div>" +
    note(
      globalThis.t.text("workbench.context-onboarding.sources-sources-materials-n", { sources: picked().length, n: s.references.length }),
      "note",
    ) +
    (s.references.length
      ? collapsible(
          globalThis.t.text("workbench.context-onboarding.based-these-materials-n", { n: s.references.length }),
          '<div class="cx-sources">' +
            s.references
              .map(
                (r) =>
                  '<button type="button" class="cx-reference" data-cite="' +
                  esc(r.label) +
                  '"><span>' +
                  esc(globalThis.t.text("workbench.context-onboarding.label-version-version", { label: r.label, version: r.version })) +
                  "</span>" +
                  esc(r.title) +
                  "</button>",
              )
              .join("") +
            picked()
              .filter((x) => x.error)
              .map(
                (x) =>
                  '<p class="cx-source-meta">' +
                  esc(globalThis.t.text("workbench.context-onboarding.source-error-item", { name: globalThis.t.text(names[x.kind]), error: x.error! })) +
                  "</p>",
              )
              .join("") +
            picked().map(issues).join("") +
            "</div>",
        )
      : "") +
    verificationPanel() +
    (existing() ? "" : takeChoice()) +
    documentsChoice() +
    "<div>" +
    btn({
      variant: "ghost",
      size: "md",
      icon: "undo",
      label: globalThis.t.text("workbench.context-onboarding.adjust-sources-redo"),
      attrs: { "data-action": "restart" },
    }) +
    "</div>";
  const right = briefPreview(
    s.title,
    s.body,
    draftsHtml ? { title: globalThis.t.text("workbench.context-onboarding.drafts-heading"), body: draftsHtml } : null,
    globalThis.t.text("workbench.context-onboarding.just-now-n-n", { n: s.references.length }),
  );
  return {
    kind: "onboard",
    view: "review",
    step: "start",
    left,
    right,
    bar: {
      start: exitButton() + stepsBar("start"),
      center: barStatus({
        glyph: "check",
        title: choices.draftPicked
          ? globalThis.t.text("workbench.context-onboarding.project-suggestion-ready-n-n", { n: picks })
          : globalThis.t.text("workbench.context-onboarding.project-suggestion-ready"),
        caption: globalThis.t.text(
          choices.draftPicked && choices.draftPicked.size
            ? "workbench.context-onboarding.summary-sources-and-selected-drafts"
            : "workbench.context-onboarding.summary-snapshot-its-sources-saved-project",
        ),
      }),
      end:
        secondary("workbench.context-onboarding.adjust-sources", "restart") +
        primaryText(
          picks
            ? globalThis.t.text("workbench.context-onboarding.use-count-count", { count: picks })
            : globalThis.t.text("workbench.context-onboarding.use-start"),
          "adopt",
          { disabled: page.busy },
        ),
    },
  };
}

function renderSavingProjectStep(selection: Selection, page: Page, { exitButton, stepsBar }: Steps) {
  const journey = selection.journey!;
  const saving = journey.phase === "adopting";
  return {
    kind: "onboard",
    view: "saving",
    step: "start",
    left:
      question(
        journey.adoption!.title,
        globalThis.t.text(
          saving
            ? "workbench.context-onboarding.saving-project-materials-please-wait"
            : "workbench.context-onboarding.project-s-contents-confirmed-saving-again-resumes-same",
        ),
      ) + errorLine(page.error || journey.error),
    right: briefPreview(
      journey.adoption!.title,
      journey.adoption!.body || "",
      {
        title: globalThis.t.text("workbench.project-brief.next"),
        body:
          '<p class="mw-brief__quiet">' +
          globalThis.t.text(saving ? "workbench.context-onboarding.saving" : "workbench.context-onboarding.waiting-finish-saving") +
          "</p>",
      },
      globalThis.t.text("workbench.context-onboarding.just-now"),
    ),
    bar: {
      start: exitButton() + stepsBar("start"),
      center: barStatus({
        spin: saving,
        glyph: "folder",
        title: globalThis.t.text(
          saving ? "workbench.context-onboarding.saving-project-materials" : "workbench.context-onboarding.project-contents-confirmed",
        ),
        caption: globalThis.t.text("workbench.context-onboarding.one-moment"),
      }),
      end: primary(saving ? "workbench.context-onboarding.saving" : "workbench.context-onboarding.finish-saving-project", "adopt", {
        disabled: page.busy || saving,
      }),
    },
  };
}

export function createReview(
  selection: Selection,
  page: Page,
  choices: Choices,
  stepsApi: Steps,
  { endpoint }: Requests,
  recovery: Recovery,
  handoff: Handoff,
  render: Render,
) {
  let draftWordsFor = "";
  /** The drafting plugin's words for these drafts, read once for each set of batches (a grant from the journey's answer, never on every poll). */
  async function installDraftWords() {
    const journey = selection.journey;
    const d = journey?.drafts,
      at = d
        ? journey.id + ":" + d.plugin_id + ":" + d.batches.map((b) => b.batch_id + "@" + (b.snapshot ? b.snapshot.revision : "")).join(",")
        : "";
    if (!d || !d.plugin_id || !d.batches.length || at === draftWordsFor || !globalThis.molisWorkSurfaceText) return;
    draftWordsFor = at;
    try {
      const words = await api<{ surface_text: SurfaceHomeText[] }>(endpoint("words"));
      await globalThis.molisWorkSurfaceText.install("/api/ui/locales", words.surface_text || [], AbortSignal.timeout(30000));
      render();
    } catch {
      draftWordsFor = "";
    }
  }
  return {
    installDraftWords,
    review: () => renderReviewStep(selection, page, choices, stepsApi, recovery, handoff),
    savingProject: () => renderSavingProjectStep(selection, page, stepsApi),
  };
}
