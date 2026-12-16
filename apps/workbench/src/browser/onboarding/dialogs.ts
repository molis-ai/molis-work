import { api, keepFailure, type Requests } from "./api.js";
import { btn, esc, size } from "./parts.js";
import { sourceName } from "./selection.js";
import type { Selection, Page } from "./state.js";
import type { SourceKind, Source, Reference, Render } from "./types.js";

type Detail = {
  kind?: string;
  source?: Source;
  index: number;
  issuePath?: string;
  referenceLabel?: string;
  references?: Reference[];
  sourceLabel: string;
  size: typeof size;
  text: typeof globalThis.t.text;
};
// ONB-35 file details: metadata the page already holds; no material body is read or returned here.
function buildFileDetail(input: Detail) {
  const lines = [];
  let title = "",
    status = "";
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
          input.size(file.size ?? 0),
          file.modified_ms ? globalThis.format.date(new Date(file.modified_ms).toISOString(), "date") : "",
          src.path || input.sourceLabel,
        ]
          .filter(Boolean)
          .join(" · "),
      );
      status = input.text(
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
      status = input.text("workbench.context-onboarding.not-read");
    }
  } else {
    const reference = (input.references || []).find((item) => item.label === input.referenceLabel);
    if (!reference) return null;
    title = reference.title;
    lines.push(input.text("workbench.context-onboarding.path-version-version", { path: reference.path, version: reference.version }));
    lines.push(
      [
        input.size(reference.original?.size_bytes || reference.text?.bytes || 0),
        reference.original?.sha256 ? reference.original.sha256.slice(0, 16) : reference.text?.sha256?.slice(0, 16),
        reference.original?.filename || reference.title,
      ]
        .filter(Boolean)
        .join(" · "),
    );
    if (reference.duplicate_of) lines.push(input.text("workbench.context-onboarding.mr-duplicate-of", { path: reference.duplicate_of }));
    status = reference.duplicate_of
      ? input.text("workbench.context-onboarding.mr-duplicate")
      : reference.secret_mode === "strip"
        ? input.text("workbench.context-onboarding.mr-secret-stripped")
        : reference.recognized_by_content
          ? input.text("workbench.context-onboarding.mr-by-content")
          : reference.adopted
            ? input.text("workbench.context-onboarding.mr-step-adopted")
            : reference.used_in_summary
              ? input.text("workbench.context-onboarding.mr-used")
              : input.text("workbench.context-onboarding.read");
  }
  if (status) lines.push(status);
  return { title, lines };
}

export function createDialogs(dialog: HTMLDialogElement, selection: Selection, page: Page, { endpoint }: Requests, render: Render) {
  let opener: HTMLElement | null = null;
  const { source } = selection;
  function showFileDetail(button: HTMLElement) {
    const content = buildFileDetail({
      kind: button.dataset.detailKind,
      source: source(button.dataset.detailSource || ""),
      index: Number(button.dataset.detailIndex),
      issuePath: button.dataset.detailIssue,
      referenceLabel: button.dataset.detailRef,
      references: selection.journey!.summary?.references,
      sourceLabel: sourceName((button.dataset.detailSource || "") as SourceKind),
      size,
      text: (key, values) => globalThis.t.text(key, values),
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
    return;
  }
  dialog.addEventListener("click", (e) => {
    if ((e.target as Element).closest("[data-close]")) dialog.close();
  });
  dialog.addEventListener("close", () => opener?.focus());

  return { showFileDetail, cite };
}
export type Dialogs = ReturnType<typeof createDialogs>;
