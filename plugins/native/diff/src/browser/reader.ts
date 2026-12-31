import { renderDiff, type DiffMode } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { escapeHtml as esc, icon, renderButton, renderMenu, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DIFF_LABELS, SOURCE_KEY, type DiffSource, type DiffView, type FileReview } from "../comparison.js";

const t = globalThis.t;
const HELD = { snapshots: "diff.sides.held-snapshots", "change-set": "diff.sides.held-change-set", "git-change-set": "diff.sides.held-git" } as const;

/** The receipt is for this occurrence, not the current state of a path on disk. */
function receipt(review: FileReview, compact = false): string {
  const key = review.execution === "not-applied"
    ? { pending: "diff.review.pending", approved: "diff.review.not-applied", rejected: "diff.review.rejected", cancelled: "diff.review.cancelled" }[review.decision]
    : { applied: "diff.review.applied", failed: "diff.review.failed", unknown: "diff.review.unknown" }[review.execution];
  const state = review.execution === "not-applied" ? review.decision : review.execution;
  const glyph = compact ? "" : state === "applied" ? renderStateRing({ state: "done", size: 14 }) : state === "pending" ? icon("clock") : "";
  return `<span class="diff-receipt" data-result="${state}">${glyph}${t(key)}</span>`;
}

function counts(added: number, removed: number): string {
  const plus = added ? `<span data-sign="insert">+${esc(added)}</span>` : "";
  const minus = removed ? `<span data-sign="delete">−${esc(removed)}</span>` : "";
  return plus || minus ? `<span class="mw-diff-counts">${plus} ${minus}</span>` : "";
}

function pathParts(path: string) {
  const at = path.lastIndexOf("/");
  return { name: path.slice(at + 1), directory: at < 0 ? "" : path.slice(0, at) };
}

function filePicker(view: DiffView, index: number): string {
  const files = view.files;
  if (files.length < 2) return "";
  const items = files.map((file, i) => {
    const result = view.display?.fileReviews?.[i];
    const { name, directory } = pathParts(file.path);
    return `<button type="button" class="mw-menu__item diff-file" role="menuitem" data-action="code.show-file" data-change-index="${i}" data-path="${esc(file.path)}"${i === index ? ' aria-current="true"' : ""}>
      <span class="diff-ordinal mw-num">${i + 1}</span><bdi translate="no">${esc(name)}</bdi>${counts(file.added_lines, file.removed_lines)}
      ${directory ? `<small translate="no" dir="auto">${esc(directory)}</small>` : ""}${result ? receipt(result, true) : ""}
    </button>`;
  }).join("");
  const step = (next: boolean) => renderButton({
    label: next ? t.text("diff.files.next") : t.text("diff.files.previous"), icon: next ? "chevron-down" : "chevron-up",
    variant: "ghost", iconOnly: true, disabled: next ? index >= files.length - 1 : index === 0,
    attrs: { "data-diff-step": next ? 1 : -1, title: next ? t.text("diff.files.next") : t.text("diff.files.previous") },
  });
  return `<div class="diff-picker" role="group" aria-label="${t("diff.files.label")}">
    <button id="diff-choose" type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-anchored-menu popovertarget="diff-files" aria-haspopup="menu" aria-controls="diff-files" aria-expanded="false">${icon("list")}${t("diff.files.label")}${icon("chevron-down")}</button>
    ${renderMenu({ items, labelledBy: "diff-choose", className: "mw-anchored-menu diff-files", attrs: { id: "diff-files", popover: "auto" } })}
    ${step(false)}<span class="mw-num" role="status">${index + 1} / ${files.length}</span>${step(true)}</div>`;
}

function versions(before: number, after: number, mode: DiffMode): string {
  // Independently captured files can both be version 1. In split view the columns already identify the two sides.
  const from = before === after ? t("diff.column.before") : t("diff.version.before", { version: before });
  const to = before === after ? t("diff.column.after") : t("diff.version.after", { version: after });
  const label = before === after && mode === "split" ? `<span>${t("diff.version.fixed")}</span>`
    : `<span>${from}</span><span aria-hidden="true">→</span><span>${to}</span>`;
  return `<div class="diff-versions">${icon("history")}${label}
    ${renderButton({ variant: "link", label: t.text("diff.version.materials"), icon: "folder", attrs: { "data-diff-materials": true, title: t.text("diff.stage.open-materials") } })}</div>`;
}

function heading(view: DiffView, index: number, mode: DiffMode, singleSource: boolean): string {
  const { before, after, group } = view;
  let subject = "", context = filePicker(view, index);
  if (before && after && group) {
    const { name, directory } = pathParts(after.path);
    const pairedPath = before.path !== after.path;
    const title = pairedPath ? `${before.path} → ${after.path}` : name;
    const hint = [t.text("diff.sides.before", { path: before.path, version: before.content_version }),
      t.text("diff.sides.after", { path: after.path, version: after.content_version })].join("\n");
    let added = 0, removed = 0;
    for (const row of view.rows) {
      if (row.kind === "insert") added++;
      if (row.kind === "delete") removed++;
    }
    const folder = !pairedPath && directory ? `<span>/</span><bdi translate="no">${esc(directory)}</bdi>` : "";
    const workspace = before.workspace_id !== after.workspace_id ? `${before.workspace_name} → ${after.workspace_name}` : after.workspace_name;
    const source = singleSource ? `<span class="diff-origin">· ${t(SOURCE_KEY[group])}</span>` : "";
    const path = `<span class="diff-location" title="${t(HELD[group], { workspace })}">${icon("folder")}<bdi translate="no">${esc(workspace)}</bdi>${folder}${source}</span>`;
    const status = view.review ? receipt(view.review) : "";
    const trail = `<div class="diff-meta">${path}${status}</div>`;
    subject = `<header class="mw-diff-sides"><div class="diff-subject">
      <h2 class="mw-diff-path" dir="auto" translate="no" title="${esc(hint)}">${esc(title)}</h2>${counts(added, removed)}</div>
      ${group === "git-change-set" ? "" : trail}</header>`;
    if (group === "snapshots") context = versions(before.content_version, after.content_version, mode);
    if (group === "git-change-set") context = path;
  }
  const layouts = view.rows.length && !view.identical
    ? `<div class="mw-toggle-group" data-slot="toggle-group" data-view-switch role="group" aria-label="${t("diff.layout.label")}" data-diff-layouts>
      <button class="mw-toggle" type="button" data-diff-layout="unified" aria-pressed="${mode === "unified"}">${t("diff.layout.unified")}</button>
      <button class="mw-toggle" type="button" data-diff-layout="split" aria-pressed="${mode === "split"}">${t("diff.layout.split")}</button></div>` : "";
  return subject + (context || layouts ? `<div class="diff-tools">${context}${layouts}</div>` : "");
}

/** Keep the SDK's escaped rows, aligned sides, folds and exceptional states common to all comparison readers. */
export function drawComparison(view: DiffView, index: number, mode: DiffMode, sources: readonly DiffSource[] = []): string {
  const { display } = view;
  const waiting = view.phase === "waiting" && (!view.group || view.group === "snapshots");
  const pins = sources.find(source => source.group === "snapshots")?.pinned ?? [];
  const said = waiting ? { ...view, message: t.text("diff.empty.title"), recovery: pins.length === 1
    ? t.text(pins[0] === "before" ? "diff.empty.need-after" : "diff.empty.need-before") : t.text("diff.empty.body") } : {
    ...view,
    ...(display?.message ? { message: globalThis.say.text(display.message) } : {}),
    ...(display?.recovery ? { recovery: globalThis.say.text(display.recovery) } : {}),
    ...(display?.metadata ? { metadata_changes: display.metadata.map(ref => globalThis.say.text(ref)) } : {}),
  };
  const proposed = view.review && view.review.execution !== "applied";
  const head = heading(view, index, mode, sources.filter(source => source.ready).length < 2);
  const columns = mode === "split" && view.rows.length && !view.identical
    ? `<div class="diff-columns"><span>${t("diff.column.before")}</span><span>${t("diff.column.after")}</span></div>` : "";
  return head + columns + renderDiff({ sides: false, labels: { ...DIFF_LABELS,
    ...(proposed ? { created: "diff.notice.proposed-create", removed: "diff.notice.proposed-delete" } : {}) },
    fold_context: 3, view: { ...said, mode, identical: said.identical && !said.created && !said.removed },
    primitives: { escape: esc, text: t.text, icon: name => icon(name as Parameters<typeof icon>[0]) },
  });
}
