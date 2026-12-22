import { codeRootFile } from "@molis-ai/molis-work-contracts/services/materials";
import {
  amount,
  barStatus,
  btn,
  collapsible,
  empty,
  errorLine,
  esc,
  fileGroup,
  fileRow,
  glyph,
  meter,
  note,
  primary,
  primaryText,
  question,
  secondary,
  size,
  stageHead,
  toggles,
  type Steps,
} from "./parts.js";
import type { Recovery } from "./recovery.js";
import { directory, included, rangeLabel, RANGES, sourceIcons, type Sessions, type Sources } from "./selection.js";
import type { SourceView } from "./sources.js";
import { names, native, type Choices, type Page, type Progress, type Selection, type Source, type Taker } from "./state.js";

/* Which plugin drafts and which keeps the documents, only when several declare it (contract-design §2.5): drafting starts while reading, so it is chosen with the sources; documents with the name. */
function renderPickOne(list: Taker[], picked: string, attr: string, label: string) {
  if (list.length < 2) return "";
  return (
    '<div class="ob-name" role="radiogroup" aria-label="' +
    esc(label) +
    '"><span class="ob-label">' +
    esc(label) +
    "</span>" +
    list
      .map(
        (t) =>
          '<label class="mw-file-row__label"><input type="radio" class="mw-check" name="cx-' +
          attr +
          '" data-' +
          attr +
          '="' +
          esc(t.plugin_id) +
          '" ' +
          (picked === t.plugin_id ? "checked" : "") +
          '><span class="mw-file-row__name">' +
          esc(t.name) +
          "</span></label>",
      )
      .join("") +
    "</div>"
  );
}

export function createHandoff(selection: Selection, choices: Choices, { exitButton }: Steps) {
  const { source } = selection;
  /* The person's own folder, when a code root, can go on to one plugin that declares it takes one (ONB-44, batch12-design §7): it becomes the output; only when ticked, one at most. */
  let lastTakers: Taker[] = [];
  function takers() {
    if (Array.isArray(selection.journey?.takers)) lastTakers = selection.journey.takers;
    return lastTakers;
  }
  function codeFolder() {
    const c = source("custom");
    return c && c.selected && c.path && (c.metadata?.files || []).some((f) => codeRootFile(f.path)) ? c.path : "";
  }
  function takeChoice() {
    const folder = codeFolder(),
      name = folder.split("/").filter(Boolean).pop() || folder,
      list = takers();
    if (!folder || !list.length) return "";
    if (!list.some((t) => t.plugin_id === choices.takePicked)) choices.takePicked = "";
    return (
      '<div class="ob-name" role="group">' +
      list
        .map(
          (t) =>
            '<label class="mw-file-row__label"><input type="checkbox" class="mw-check" id="cx-take-' +
            esc(t.plugin_id) +
            '" data-take="' +
            esc(t.plugin_id) +
            '" ' +
            (choices.takePicked === t.plugin_id ? "checked" : "") +
            '><span class="cx-draft-copy"><span class="mw-file-row__name">' +
            globalThis.t.text("workbench.context-onboarding.hand-folder-to", { folder: esc(name), plugin: esc(t.name) }) +
            '</span><small class="cx-draft-meta">' +
            globalThis.t.text("workbench.context-onboarding.hand-folder-to-hint", { plugin: esc(t.name) }) +
            "</small></span></label>",
        )
        .join("") +
      "</div>"
    );
  }
  function draftsChoice() {
    const list = selection.config.draft_takers || [];
    if (!list.some((t) => t.plugin_id === choices.draftsPicked))
      choices.draftsPicked = list.some((t) => t.plugin_id === selection.journey?.drafts_taker) ? selection.journey!.drafts_taker! : "";
    return renderPickOne(list, choices.draftsPicked, "drafts-taker", globalThis.t.text("workbench.context-onboarding.drafts-taker"));
  }
  function documentsChoice() {
    const list = selection.config.document_takers || [];
    if (!list.some((t) => t.plugin_id === choices.documentsPicked)) choices.documentsPicked = "";
    return renderPickOne(list, choices.documentsPicked, "documents-taker", globalThis.t.text("workbench.context-onboarding.documents-taker"));
  }
  /* A handed folder that was not taken, or taken only in part: say so before going on. */
  function takeHeld() {
    const r = selection.journey!.take_result;
    if (r?.not_taken) {
      choices.takeNotice = r.not_taken;
      return true;
    }
    if (r && r.materials < r.of) {
      choices.takeNotice = "partial";
      return true;
    }
    return false;
  }
  function takeNotTaken() {
    const REASON = {
      unavailable: "workbench.context-onboarding.take-not-taken.unavailable",
      moved: "workbench.context-onboarding.take-not-taken.moved",
      refused: "workbench.context-onboarding.take-not-taken.refused",
    };
    const partial = choices.takeNotice === "partial",
      reason = choices.takeNotice && choices.takeNotice !== "partial" ? choices.takeNotice : "unavailable",
      r = selection.journey!.take_result || { materials: 0, of: 0 };
    return {
      kind: "onboard",
      view: "take-not-taken",
      step: "",
      html:
        '<div class="stage-single"><div class="stage-sheet" data-ob-view="take-not-taken"><div class="ob-error-page">' +
        empty({
          icon: partial ? "info" : "circle-alert",
          title: partial
            ? globalThis.t.text("workbench.context-onboarding.take-partial.title", { n: r.materials, total: r.of })
            : globalThis.t.text("workbench.context-onboarding.take-not-taken.title"),
          body: partial ? globalThis.t.text("workbench.context-onboarding.take-partial.body") : globalThis.t.text(REASON[reason]),
          action: btn({
            variant: "primary",
            size: "md",
            label: globalThis.t.text("workbench.context-onboarding.take-not-taken.continue"),
            attrs: { "data-action": "take-continue" },
          }),
        }) +
        "</div></div></div>",
      bar: { start: exitButton(), center: "", end: "" },
    };
  }

  return { codeFolder, takeChoice, draftsChoice, documentsChoice, takeHeld, takeNotTaken };
}
export type Handoff = ReturnType<typeof createHandoff>;

function renderMissingSource(selection: Selection, sources: Sources, { sessionsWhy, permitButton }: Sessions, s: Source) {
  const conns = s.kind === "mail" ? sources.mailConnections(s) : [];
  const label = s.kind === "mail" ? sources.mailTitle(s) : globalThis.t.text(names[s.kind]);
  const fix = directory(s)
    ? btn({
        variant: "secondary",
        size: "sm",
        label: globalThis.t.text("workbench.context-onboarding.choose-authorize"),
        attrs: { "data-authorize": s.kind },
      })
    : s.kind === "sessions"
      ? selection.sessions && !selection.sessions.error && !selection.sessions.allowed
        ? permitButton()
        : ""
      : s.kind === "mail"
        ? btn({
            variant: "secondary",
            size: "sm",
            label: conns.length
              ? globalThis.t.text("workbench.context-onboarding.choose-existing-account")
              : globalThis.t.text("workbench.context-onboarding.connect-mail-provider", { provider: sources.mailAccountTitle(s) }),
            attrs: { "data-action": conns.length ? "choose-account" : "connect" },
          })
        : btn({
            variant: "secondary",
            size: "sm",
            label: globalThis.t.text("workbench.context-onboarding.add-content"),
            attrs: { "data-add": s.kind },
          });
  return (
    '<section class="mw-file-group"><div class="mw-file-group__head"><span class="mw-file-group__ic">' +
    glyph(sourceIcons[s.kind]) +
    '</span><span class="mw-file-group__text"><strong>' +
    esc(label) +
    "</strong><small>" +
    esc(
      s.error ||
        (s.kind === "sessions" ? sessionsWhy() : "") ||
        globalThis.t.text(
          directory(s)
            ? "workbench.context-onboarding.authorization-isn-t-finished-can-choose-directory-again"
            : s.kind === "mail"
              ? "workbench.context-onboarding.once-account-connected-mail-chosen-period-read-when"
              : "workbench.context-onboarding.add-some-content-first-after-refresh-files-chosen",
        ),
    ) +
    "</small></span>" +
    fix +
    btn({ variant: "ghost", size: "sm", label: globalThis.t.text("workbench.context-onboarding.skip-time"), attrs: { "data-skip": s.kind } }) +
    "</div></section>"
  );
}

function renderScopeGroupTools(progress: Progress, s: Source) {
  if (directory(s))
    return (
      toggles(
        globalThis.t.text("workbench.context-onboarding.source-time-range", { source: globalThis.t.text(names[s.kind]) }),
        RANGES.map((days) => ({
          label: rangeLabel(days),
          current: (s.days ?? 30) === days,
          attrs: { "data-range": s.kind, "data-days": String(days) },
        })),
      ) +
      (native && s.metadata?.cancelled
        ? btn({
            variant: "secondary",
            size: "sm",
            label: globalThis.t.text("workbench.context-onboarding.continue-counting"),
            attrs: { "data-action": "continue-scan", "data-continue-dir": s.kind },
          })
        : "") +
      btn({
        variant: "ghost",
        size: "sm",
        icon: "refresh",
        label: globalThis.t.text("workbench.context-onboarding.refresh-preview"),
        attrs: { "data-refresh": s.kind },
      })
    );
  if (progress.pausedScan?.kind === s.kind)
    return btn({
      variant: "secondary",
      size: "sm",
      label: globalThis.t.text("workbench.context-onboarding.continue-counting"),
      attrs: { "data-action": "continue-scan" },
    });
  return progress.pausedUploads.has(s.kind)
    ? btn({
        variant: "secondary",
        size: "sm",
        label: globalThis.t.text("workbench.context-onboarding.continue-counting"),
        attrs: { "data-action": "continue-upload", "data-continue-upload": s.kind },
      })
    : "";
}

function renderScopeGroup(
  selection: Selection,
  page: Page,
  progress: Progress,
  sources: Sources,
  sessions: Sessions,
  mailCaption: SourceView["mailCaption"],
  s: Source,
) {
  if (!sources.previewReady(s)) return renderMissingSource(selection, sources, sessions, s);
  const add = { attrs: { "data-group": s.kind } },
    label = s.kind === "mail" ? sources.mailTitle(s) : globalThis.t.text(names[s.kind]);
  if (!s.metadata && (s.references?.length || s.held_secrets?.length))
    return fileGroup(page.folded, {
      ...add,
      icon: sourceIcons[s.kind],
      title: label,
      caption: globalThis.t.text("workbench.context-onboarding.stored-text-reused-changing-range-reads-again"),
      rows: [],
    });
  if (!s.metadata)
    return fileGroup(page.folded, {
      ...add,
      icon: sourceIcons[s.kind],
      title: label,
      caption:
        s.kind === "mail"
          ? mailCaption(s)
          : s.kind === "sessions"
            ? sessions.sessionsWhy()
            : globalThis.t.text("workbench.context-onboarding.added-content-processed-once-start"),
      rows: [],
    });
  const items = s.metadata.files,
    selected = included(s),
    folders = [...new Set(items.filter((f) => f.path.includes("/")).map((f) => f.path.slice(0, f.path.indexOf("/"))))];
  const limit = page.scopeVisible[s.kind] || 200,
    shownItems = items.slice(0, limit);
  const rows = folders
    .map((folder) =>
      fileRow({
        name: folder + "/",
        chip: '<span class="mw-file-kind" data-slot="file-kind">' + glyph("folder") + "</span>",
        size: globalThis.t.text("workbench.context-onboarding.include-subfolders"),
        check: {
          checked: !(s.excluded || []).includes(folder),
          attrs: { id: "cx-d-" + s.kind + "-" + folders.indexOf(folder), "data-folder": s.kind, "data-path": folder },
        },
      }),
    )
    .concat(
      shownItems.map((file, i) =>
        fileRow({
          name: file.path,
          size: size(file.size),
          state: '<span class="mw-file-row__state">' + globalThis.t.text("workbench.context-onboarding.not-read") + "</span>",
          check: { checked: selected.includes(file), attrs: { id: "cx-f-" + s.kind + "-" + i, "data-file": s.kind, "data-index": i } },
          detail: {
            label: globalThis.t.text("workbench.context-onboarding.details"),
            attrs: { "data-detail-kind": "file", "data-detail-source": s.kind, "data-detail-index": String(i) },
          },
        }),
      ),
    )
    .concat(
      items.length > limit
        ? [
            '<li class="ob-more-row">' +
              btn({
                variant: "ghost",
                size: "sm",
                label: globalThis.t.text("workbench.context-onboarding.show-more-files", { n: items.length - limit }),
                attrs: { "data-more-files": s.kind },
              }) +
              "</li>",
          ]
        : [],
    );
  const seen = s.metadata.skipped || 0,
    sr = s.metadata.skipped_reasons;
  const onlyFiltered =
    seen > 0 &&
    (!directory(s) || (s.days ?? 30) === 0 || Boolean(sr && !sr.time && (sr.ignored || 0) + (sr.secret || 0) + (sr.unreadable || 0) > 0));
  const emptyNote = () =>
    globalThis.t.text(
      s.metadata!.total_entries === 0 || (!seen && (!directory(s) || (s.days ?? 30) === 0))
        ? "workbench.context-onboarding.folder-is-empty"
        : onlyFiltered
          ? "workbench.context-onboarding.no-supported-files-filtered"
          : "workbench.context-onboarding.no-supported-files-time-range-widen-skip",
    );
  return fileGroup(page.folded, {
    ...add,
    icon: sourceIcons[s.kind],
    title: directory(s) ? globalThis.t.text("workbench.context-onboarding.folder") + " · " + globalThis.t.text(names[s.kind]) : label,
    caption: s.kind === "mail" ? mailCaption(s) : selection.grants[s.kind]?.path || s.path || "",
    count: items.length ? selected.length + "/" + items.length : seen ? String(seen) : "0/0",
    check: {
      checked: items.length ? selected.length === items.length : s.selected,
      mixed: items.length > 0 && selected.length > 0 && selected.length < items.length,
      attrs: { id: "cx-all-" + s.kind, "data-files-all": s.kind },
    },
    tools: renderScopeGroupTools(progress, s),
    rows,
    note: [
      s.metadata.cancelled
        ? globalThis.t.text("workbench.context-onboarding.partial-scan-saved-note")
        : s.metadata.truncated
          ? globalThis.t.text("workbench.context-onboarding.folder-has-too-many-entries-scan-them-all")
          : !items.length
            ? emptyNote()
            : "",
      seen ? seen + " " + globalThis.t.text("workbench.context-onboarding.items-left-out-time-type-access") : "",
    ]
      .filter(Boolean)
      .join(" "),
  });
}

export function scopeView(
  selection: Selection,
  page: Page,
  progress: Progress,
  sources: Sources,
  sessions: Sessions,
  { exitButton, stepsBar }: Steps,
  { mailCaption }: SourceView,
  { draftsChoice }: Handoff,
  { scopeDeltaCard, staleSummaryCard, lateNotice }: Recovery,
) {
  const { journey, picked, config } = selection;
  const { uploading, readingLocal } = progress;
  // No count or size limit (user 2026-10-22); past this much, the page says the files are read in a queue it may leave.
  const QUEUED = { count: 50, bytes: 50000000 };
  const total = sources.selectionTotal(),
    missing = picked().some((s) => !sources.previewReady(s)),
    queued = total.count > QUEUED.count || total.bytes > QUEUED.bytes;
  const left =
    question(
      globalThis.t.text("workbench.context-onboarding.confirm-what-gets-read"),
      globalThis.t.text(
        picked().some((s) => s.references?.length || s.reused_references?.length)
          ? "workbench.context-onboarding.stored-text-reused-newly-chosen-files-show-only"
          : "workbench.context-onboarding.deselect-files-don-t-need-their-text-read",
      ),
    ) +
    errorLine(page.error) +
    scopeDeltaCard() +
    lateNotice() +
    (uploading
      ? note(globalThis.t.text("workbench.context-onboarding.uploading-files-stay-page-until-upload-finishes-after"), "clock") +
        meter(
          uploading.done,
          uploading.total,
          globalThis.t.text("workbench.context-onboarding.upload-progress"),
          globalThis.t.text("workbench.context-onboarding.done-total-uploaded", {
            done: amount(uploading.done),
            total: amount(uploading.total),
          }),
        )
      : queued
        ? note(globalThis.t.text("workbench.context-onboarding.that-s-lot-material-once-start-files-read"), "clock")
        : "") +
    note(
      globalThis.t.text(
        config.ai_available
          ? "workbench.context-onboarding.after-start-selected-text-read-sent-chosen-model"
          : "workbench.context-onboarding.after-start-selected-text-read-stored-computer-original",
      ),
      "shield",
    ) +
    (picked().some((s) => s.kind === "mail")
      ? note(globalThis.t.text("workbench.context-onboarding.value-20-most-recent-emails-chosen-time-read"), "mail")
      : "") +
    draftsChoice() +
    collapsible(
      globalThis.t.text("workbench.context-onboarding.how-reading-works"),
      "<p>" + globalThis.t.text("workbench.context-onboarding.no-limit-how-many-files-how-big-each") + "</p>",
    );
  const listed = journey!.sources.filter((s) => s.selected || (directory(s) && s.metadata));
  const right =
    stageHead(
      globalThis.t.text("workbench.context-onboarding.confirm-one-one"),
      globalThis.t.text("workbench.context-onboarding.n-selected-size", { n: total.count, size: size(total.bytes) }),
    ) +
    listed.map((s) => renderScopeGroup(selection, page, progress, sources, sessions, mailCaption, s)).join("") +
    staleSummaryCard();
  return {
    kind: "onboard",
    view: "preview",
    step: "scope",
    left,
    right,
    bar: {
      start: exitButton() + stepsBar("scope"),
      center: barStatus({
        glyph: "shield",
        title: globalThis.t.text("workbench.context-onboarding.n-selected-size", { n: total.count, size: size(total.bytes) }),
        caption: missing
          ? globalThis.t.text("workbench.context-onboarding.finish-sources-above-skip-what-don-t-need")
          : config.ai_available
            ? globalThis.t.text("workbench.context-onboarding.after-start-text-read-sent-chosen-model")
            : globalThis.t.text("workbench.context-onboarding.after-start-text-read-kept-device"),
      }),
      end:
        secondary("workbench.context-onboarding.previous", "sources", { icon: "back" }) +
        (uploading || readingLocal
          ? primaryText(
              uploading
                ? globalThis.t.text("workbench.context-onboarding.uploading-k-n", uploading)
                : globalThis.t.text("workbench.context-onboarding.reading-name", { name: readingLocal }),
              "start",
              { disabled: true },
            )
          : primary("workbench.context-onboarding.next", "model")),
    },
  };
}
