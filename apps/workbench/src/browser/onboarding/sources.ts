import {
  btn,
  choice,
  dirRow,
  esc,
  errorLine,
  fileGroup,
  fileRow,
  glyph,
  kindChip,
  meter,
  miniRow,
  note,
  primaryText,
  question,
  secondary,
  size,
  stageHead,
  status,
  toggles,
  type Steps,
} from "./parts.js";
import { directories, directory, included, rangeLabel, RANGES, sourceIcons, type Sessions, type Sources } from "./selection.js";
import { names, native, type Page, type Progress, type Render, type Selection, type Source, type SourceKind } from "./state.js";
import type { Directories } from "./uploads.js";

interface Row {
  id: string;
  kinds: SourceKind[];
  icon: string;
  name: string;
  caption: string;
}

interface SourceCtx {
  selection: Selection;
  page: Page;
  progress: Progress;
  sources: Sources;
  sessions: Sessions;
  pausedNativeDir: Directories["pausedNativeDir"];
}

// A row that only chooses files opens the system chooser itself: the inputs stay in the page, out of sight.
export const picker = (kind: string) =>
  '<input id="cx-upload-' +
  kind +
  '" class="mw-sr-only" type="file" multiple tabindex="-1" aria-hidden="true"' +
  (kind === "directory" ? " webkitdirectory directory" : "") +
  ' data-upload="' +
  kind +
  '">';
export const pickerOf = (id: string) => (id === "files" || id === "chat" ? id : id === "folder" && !native ? "directory" : "");

function buildSourceRows(selection: Selection, sources: Sources): Row[] {
  return [
    {
      id: "folder",
      kinds: native ? directories : ["directory"],
      icon: "folder",
      name: globalThis.t.text("workbench.context-onboarding.folder-materials"),
      caption: native
        ? globalThis.t.text("workbench.context-onboarding.folder-materials-native")
        : globalThis.t.text("workbench.context-onboarding.folder-materials-web"),
    },
    {
      id: "files",
      kinds: ["files"],
      icon: "file",
      name: globalThis.t.text("workbench.context-onboarding.pick-files"),
      caption: globalThis.t.text("workbench.context-onboarding.file-types"),
    },
    {
      id: "browser",
      kinds: ["browser"],
      icon: "globe",
      name: globalThis.t.text("workbench.context-onboarding.browser-content"),
      caption: globalThis.t.text("workbench.context-onboarding.browser-source-hint"),
    },
    {
      id: "chat",
      kinds: ["chat"],
      icon: "message",
      name: globalThis.t.text("workbench.context-onboarding.chat-history"),
      caption: globalThis.t.text("workbench.context-onboarding.chat-source-hint"),
    },
    { id: "mail", kinds: ["mail"], icon: "mail", name: sources.mailTitle(selection.source("mail")), caption: "" },
    {
      id: "sessions",
      kinds: ["sessions"],
      icon: "history",
      name: globalThis.t.text("workbench.context-onboarding.sessions"),
      caption: globalThis.t.text(
        selection.existing() ? "workbench.context-onboarding.sessions-hint" : "workbench.context-onboarding.sessions-hint-new",
      ),
    },
  ];
}

function countOfSource(selection: Selection, sources: Sources, s: Source) {
  return (
    (s.references?.length || 0) + (s.held_secrets?.length || 0) ||
    (s.kind === "sessions"
      ? selection.existing()
        ? selection.sessions?.readable || 0
        : 0
      : s.kind === "browser"
        ? s.text?.trim()
          ? 1
          : 0
        : s.kind === "mail"
          ? sources.ready(s)
            ? 1
            : 0
          : included(s).length || s.files?.length || 0)
  );
}

function rowCountOf(selection: Selection, sources: Sources, row: Row) {
  return row.kinds
    .map((kind) => selection.source(kind))
    .filter((s): s is Source => s !== undefined && s.selected && sources.ready(s))
    .reduce((sum, s) => sum + countOfSource(selection, sources, s), 0);
}

function formatMailCaption(selection: Selection, sources: Sources, s = selection.source("mail")!) {
  const conns = sources.mailConnections(s),
    provider = sources.mailAccountTitle(s);
  if (!sources.ready(s) && conns.length) return globalThis.t.text("workbench.context-onboarding.choose-existing-account");
  if (!sources.ready(s) && !sources.mailConfigured(s))
    return globalThis.t.text("workbench.context-onboarding.mail-provider-not-set-up", { provider });
  const c = conns.find((c) => c.connection_id === s.connection_id);
  return (
    (c ? c.account_label || c.display_name : sources.mailTitle(s)) +
    " · " +
    globalThis.t.text("workbench.context-onboarding.last-n-n-up-20-emails-no-attachments", { n: s.days || 30 })
  );
}

function renderFolderConfig(selection: Selection) {
  const { source, grants } = selection;
  const chosen = directories.map((kind) => source(kind)).filter((s): s is Source => Boolean(s?.selected));
  const rows = chosen.length ? chosen : directories.map((kind) => source(kind)).filter((s) => s !== undefined);
  const first = rows[0] ? (rows[0].days ?? 30) : 30;
  const days = rows.every((s) => (s.days ?? 30) === first) ? first : null;
  const place = (kind: SourceKind) => {
    const s = source(kind),
      grant = grants[kind],
      on = Boolean(s?.selected);
    const path = grant?.state === "ready" ? grant.path || "" : "";
    const hint =
      path ||
      (grant?.state === "unavailable"
        ? globalThis.t.text("workbench.context-onboarding.reauthorization-required")
        : globalThis.t.text("workbench.context-onboarding.not-chosen-yet"));
    const again =
      grant?.state === "ready"
        ? '<span class="ob-place__actions">' +
          btn({
            variant: "ghost",
            size: "sm",
            label: globalThis.t.text("workbench.context-onboarding.change"),
            attrs: { "data-authorize": kind },
          }) +
          btn({
            variant: "ghost",
            size: "sm",
            label: globalThis.t.text("workbench.context-onboarding.disconnect"),
            attrs: { "data-forget": kind },
          }) +
          "</span>"
        : "";
    return (
      '<div class="ob-place">' +
      choice({ label: globalThis.t.text(names[kind]), note: hint, selected: on, attrs: { "data-pick": kind, title: path || hint } }) +
      again +
      "</div>"
    );
  };
  return (
    '<div class="ob-cfg-block"><p class="ob-label">' +
    globalThis.t.text("workbench.context-onboarding.location") +
    '</p><div class="ob-picks" role="group" aria-label="' +
    globalThis.t.text("workbench.context-onboarding.location") +
    '">' +
    directories.map(place).join("") +
    "</div></div>" +
    '<div class="ob-cfg-block"><p class="ob-label">' +
    globalThis.t.text("workbench.context-onboarding.time-range") +
    "</p>" +
    toggles(
      globalThis.t.text("workbench.context-onboarding.time-range"),
      RANGES.map((d) => ({ label: rangeLabel(d), current: days === d, attrs: { "data-range-pick": String(d) } })),
    ) +
    "</div>"
  );
}

function renderMailConfig(selection: Selection, sources: Sources) {
  const s = selection.source("mail")!,
    list = sources.mailboxes(),
    conns = sources.mailConnections(s),
    provider = sources.mailAccountTitle(s);
  const activeService = sources.mailProvider(s)?.service_id || "";
  const serviceSelect =
    list.length > 1 || (list.length && !activeService)
      ? '<div class="ob-cfg-block"><label class="ob-label" for="cx-mail-service">' +
        globalThis.t.text("workbench.context-onboarding.work-email") +
        '</label><select class="mw-select" data-slot="select" id="cx-mail-service" data-field="service_id" data-kind="mail">' +
        (activeService ? "" : '<option value="" disabled selected>' + esc(sources.mailTitle(s)) + "</option>") +
        list
          .map(
            (m) =>
              '<option value="' +
              esc(m.service_id) +
              '" ' +
              (m.service_id === activeService ? "selected" : "") +
              ">" +
              esc(m.title) +
              "</option>",
          )
          .join("") +
        "</select></div>"
      : "";
  if (!activeService && list.length) return serviceSelect;
  const account =
    '<div class="ob-cfg-block"><label class="ob-label" for="cx-account">' +
    globalThis.t.text("workbench.context-onboarding.use-account") +
    '</label><select class="mw-select" data-slot="select" id="cx-account" data-field="connection_id" data-kind="mail"><option value="">' +
    (conns.length
      ? globalThis.t.text("workbench.context-onboarding.choose-existing-account")
      : esc(globalThis.t.text("workbench.context-onboarding.connect-mail-provider", { provider }))) +
    "</option>" +
    conns
      .map(
        (c) =>
          '<option value="' +
          esc(c.connection_id) +
          '" ' +
          (c.connection_id === s.connection_id ? "selected" : "") +
          ">" +
          esc(c.account_label || c.display_name) +
          "</option>",
      )
      .join("") +
    "</select></div>";
  const days =
    '<div class="ob-cfg-block"><label class="ob-label" for="cx-days">' +
    globalThis.t.text("workbench.context-onboarding.time-range-2") +
    '</label><select class="mw-select" data-slot="select" id="cx-days" data-field="days" data-kind="mail"><option value="7" ' +
    (s.days === 7 ? "selected" : "") +
    ">" +
    globalThis.t.text("workbench.context-onboarding.last-7-days") +
    '</option><option value="30" ' +
    (s.days !== 7 ? "selected" : "") +
    ">" +
    globalThis.t.text("workbench.context-onboarding.last-30-days") +
    "</option></select></div>";
  return (
    serviceSelect +
    account +
    days +
    note(globalThis.t.text("workbench.context-onboarding.reads-up-20-email-bodies-never-reads-attachments"), "shield") +
    (!sources.mailConfigured(s)
      ? note(globalThis.t.text("workbench.context-onboarding.mail-provider-not-set-up", { provider }), "circle-alert", "warning")
      : '<div class="ob-cfg-actions">' +
        btn({
          variant: "secondary",
          icon: "mail",
          label: globalThis.t.text(
            conns.length
              ? "workbench.context-onboarding.connect-another-mail-provider"
              : "workbench.context-onboarding.connect-mail-provider",
            { provider },
          ),
          attrs: { "data-action": "connect" },
        }) +
        "</div>")
  );
}

function renderRowConfig({ selection, sources, sessions }: SourceCtx, row: Row) {
  if (row.id === "sessions") return sessions.sessionsConfig();
  if (row.id === "folder") return renderFolderConfig(selection);
  if (row.id === "browser") {
    const s = selection.source("browser")!;
    return (
      '<div class="ob-cfg-block"><label class="ob-label" for="cx-browser-text">' +
      globalThis.t.text("workbench.context-onboarding.page-text") +
      '</label><textarea class="mw-textarea" id="cx-browser-text" rows="4" data-kind="browser" data-field="text" placeholder="' +
      esc(globalThis.t.text("workbench.context-onboarding.copy-content-need-page-paste-here")) +
      '">' +
      esc(s.text || "") +
      '</textarea></div><div class="ob-cfg-block"><label class="ob-label" for="cx-url">' +
      globalThis.t.text("workbench.context-onboarding.page-address-optional") +
      '</label><input type="url" class="mw-input" id="cx-url" data-kind="browser" data-field="url" placeholder="https://" value="' +
      esc(s.url || "") +
      '"></div>' +
      note(globalThis.t.text("workbench.context-onboarding.only-pasted-text-used-other-tabs-history-never"), "shield")
    );
  }
  if (row.id === "mail") return renderMailConfig(selection, sources);
  return "";
}

// What pressing the row does, drawn as the button it acts as (the row is the one control): 添加, or the count once added.
function renderRowAct(ctx: SourceCtx, row: Row) {
  const { selection, sources, sessions } = ctx;
  const count = rowCountOf(selection, sources, row);
  const word =
    row.id === "sessions" && sessions.sessionsLater()
      ? globalThis.t.text("workbench.context-onboarding.sessions-later")
      : count
        ? globalThis.t.text("workbench.context-onboarding.added-n", { n: count })
        : row.id === "mail" && sources.mailUnavailable()
          ? globalThis.t.text("workbench.context-onboarding.unavailable-now")
          : row.id === "folder" && native && directories.some((kind) => selection.source(kind)?.selected && selection.grants[kind]?.state === "unavailable")
            ? globalThis.t.text("workbench.context-onboarding.reauthorization-required")
            : globalThis.t.text("workbench.context-onboarding.add");
  const n = count || (row.id === "sessions" && sessions.sessionsLater() ? 1 : 0),
    quiet = row.id === "mail" && sources.mailUnavailable();
  return (
    '<span class="ob-source__act' +
    (n ? " mw-badge mw-badge--neutral mw-badge--chip" : quiet ? " is-quiet" : " mw-btn mw-btn--secondary mw-btn--sm") +
    '">' +
    (quiet ? "" : glyph(n ? "check" : "plus")) +
    "<span>" +
    esc(word) +
    "</span></span>"
  );
}

function renderSourceList(ctx: SourceCtx) {
  const { selection, page, sources } = ctx;
  return (
    '<div class="ob-sources" role="list" aria-label="' +
    globalThis.t.text("workbench.context-onboarding.choose-material-sources") +
    '">' +
    buildSourceRows(selection, sources)
      .map((row) => {
        const unavailable = row.id === "mail" && sources.mailUnavailable();
        const open = page.expanded === row.id && !pickerOf(row.id),
          has = rowCountOf(selection, sources, row) > 0,
          own = !pickerOf(row.id) && !unavailable;
        const caption = row.id === "mail" ? formatMailCaption(selection, sources) : row.caption;
        return (
          '<div class="ob-source' +
          (open ? " is-open" : "") +
          (has ? " has-items" : "") +
          '" role="listitem" data-src="' +
          row.id +
          '">' +
          dirRow({
            title: row.name,
            caption,
            icon: row.icon,
            end: renderRowAct(ctx, row),
            selected: open,
            cls: unavailable ? "is-unavailable" : "",
            attrs: {
              "data-open": row.id,
              disabled: unavailable,
              "aria-expanded": own ? String(open) : null,
              "aria-controls": own ? "cfgp-" + row.id : null,
            },
          }) +
          (open ? '<div class="ob-source__cfg" id="cfgp-' + row.id + '">' + renderRowConfig(ctx, row) + "</div>" : "") +
          "</div>"
        );
      })
      .join("") +
    '</div><p class="ob-quiet">' +
    esc(globalThis.t.text("workbench.context-onboarding.drop-files-here")) +
    "</p>" +
    (native ? "" : picker("directory")) +
    picker("files") +
    picker("chat")
  );
}

function renderSourceGroup({ selection, page, sources, sessions }: SourceCtx, s: Source) {
  const kind = s.kind,
    label = kind === "mail" ? sources.mailTitle(s) : globalThis.t.text(names[kind]),
    add = {
      attrs: { "data-group": kind },
      remove: { label: globalThis.t.text("workbench.context-onboarding.remove-source", { name: label }), attrs: { "data-remove": kind } },
    };
  if (!s.metadata && s.references?.length)
    return fileGroup(page.folded, {
      ...add,
      icon: sourceIcons[kind],
      title: label,
      caption: globalThis.t.text("workbench.context-onboarding.n-n-stored-snapshot-will-be-reused", { n: s.references.length }),
      rows: [],
    });
  if (kind === "sessions")
    return fileGroup(page.folded, { ...add, icon: "history", title: globalThis.t.text(names.sessions), caption: sessions.sessionsWhy(), rows: [] });
  if (kind === "mail")
    return fileGroup(page.folded, {
      ...add,
      icon: "mail",
      title: sources.mailTitle(s),
      caption: formatMailCaption(selection, sources, s),
      rows: [
        fileRow({
          name: globalThis.t.text("workbench.context-onboarding.emails-last-n-n", { n: s.days || 30 }) + ".eml",
          size: "≤ 20",
          chip: kindChip("x.eml"),
        }),
      ],
    });
  if (kind === "browser") {
    const bytes = new TextEncoder().encode(s.text || "").length;
    return fileGroup(page.folded, {
      ...add,
      icon: "globe",
      title: globalThis.t.text("workbench.context-onboarding.page-text"),
      caption: s.url || globalThis.t.text("workbench.context-onboarding.pasted-text"),
      rows: [
        fileRow({
          name: globalThis.t.text("workbench.context-onboarding.page-text-n-n", { n: globalThis.format.number((s.text || "").length) }) + ".txt",
          size: size(bytes),
        }),
      ],
    });
  }
  const files = s.metadata?.files || (s.files || []).map((f) => ({ path: f.path, size: 0 })),
    listed = included(s).length ? included(s) : files;
  const shown = listed.slice(0, 8),
    more = listed.length - shown.length;
  const caption = directory(s)
    ? [
        selection.grants[kind]?.path || s.path || "",
        s.days === 0
          ? globalThis.t.text("workbench.context-onboarding.any-time")
          : globalThis.t.text("workbench.context-onboarding.last-n-n", { n: s.days ?? 30 }),
      ]
        .filter(Boolean)
        .join(" · ")
    : kind === "directory"
      ? String(files[0]?.path || "").split("/")[0]
      : kind === "chat"
        ? globalThis.t.text("workbench.context-onboarding.exported-text-records")
        : "";
  return fileGroup(page.folded, {
    ...add,
    icon: sourceIcons[kind],
    title: directory(s)
      ? globalThis.t.text("workbench.context-onboarding.folder") + " · " + globalThis.t.text(names[kind])
      : globalThis.t.text(names[kind]),
    caption,
    status: directory(s) ? status(globalThis.t.text("workbench.context-onboarding.authorized"), "done", "status-done") : "",
    rows: shown.map((f) =>
      fileRow({
        name: f.path,
        size: f.size ? size(f.size) : "",
        ...(s.metadata?.files?.some((x) => x.path === f.path)
          ? {
              detail: {
                label: globalThis.t.text("workbench.context-onboarding.details"),
                attrs: {
                  "data-detail-kind": "file",
                  "data-detail-source": s.kind,
                  "data-detail-index": String(s.metadata.files.findIndex((x) => x.path === f.path)),
                },
              },
            }
          : {}),
      }),
    ),
    note: [
      more > 0 ? globalThis.t.text("workbench.context-onboarding.n-more-files-included", { n: more }) : "",
      s.metadata?.skipped ? globalThis.t.text("workbench.context-onboarding.n-n-left-out-time-type-access", { n: s.metadata.skipped }) : "",
    ]
      .filter(Boolean)
      .join(" "),
  });
}

function renderMaterialsPane(ctx: SourceCtx) {
  const { selection, sources, sessions } = ctx;
  const groups = selection.picked().filter(sources.ready),
    later = sessions.sessionsLater() ? note(globalThis.t.text("workbench.context-onboarding.sessions-new-note"), "history") : "";
  if (!groups.length)
    return (
      later ||
      '<div class="ob-mini" aria-hidden="true"><div class="ob-mini-surface"><b class="ob-mini-title"></b>' +
        miniRow("folder", 58, 40) +
        miniRow("file", 66, 34) +
        miniRow("globe", 44, 52) +
        '</div></div><p class="ob-scene-note">' +
        globalThis.t.text("workbench.context-onboarding.pick-source-its-materials-line-up-here") +
        "</p>"
    );
  const total = sources.selectionTotal();
  return (
    stageHead(
      globalThis.t.text("workbench.context-onboarding.bringing"),
      globalThis.t.text("workbench.context-onboarding.files-count-groups-groups-size-text-not-read", {
        count: total.count,
        groups: groups.length,
        size: size(total.bytes),
      }),
    ) +
    groups.map((s) => renderSourceGroup(ctx, s)).join("") +
    later
  );
}

function renderCountingNotice(selection: Selection, progress: Progress, pausedDir: Source | null) {
  if (progress.counting && !progress.counting.saving)
    return (
      note(globalThis.t.text("workbench.context-onboarding.counting-chosen-files-they-appear-right-when-count"), "clock") +
      (progress.counting.nativeDir
        ? note(
            globalThis.t.text("workbench.context-onboarding.counting-folder-progress", {
              done: progress.counting.done,
              kept: progress.counting.kept,
              size: size(progress.counting.bytes),
            }),
            "folder",
          )
        : meter(
            progress.counting.done,
            progress.counting.total,
            globalThis.t.text("workbench.context-onboarding.count"),
            globalThis.t.text("workbench.context-onboarding.seen-done-total-keeping-kept-size", {
              done: progress.counting.done,
              total: progress.counting.total,
              kept: progress.counting.kept,
              size: size(progress.counting.bytes),
            }),
          )) +
      '<div class="ob-cfg-actions">' +
      btn({
        variant: "secondary",
        size: "sm",
        label: globalThis.t.text("workbench.context-onboarding.stop-counting"),
        attrs: { "data-action": "stop-scan" },
      }) +
      "</div>"
    );
  if (progress.counting?.saving) return note(globalThis.t.text("workbench.context-onboarding.list-large-being-saved"), "clock");
  if (progress.pausedScan || pausedDir)
    return (
      (pausedDir ? note(globalThis.t.text("workbench.context-onboarding.partial-scan-saved-note"), "info") : "") +
      '<div class="ob-cfg-actions">' +
      btn({
        variant: "secondary",
        size: "sm",
        label: globalThis.t.text("workbench.context-onboarding.continue-counting"),
        attrs: { "data-action": "continue-scan", ...(pausedDir && !progress.pausedScan ? { "data-continue-dir": pausedDir.kind } : {}) },
      }) +
      "</div>"
    );
  return progress.partialRestoredKinds.size > 0 || selection.picked().some((s) => s.metadata?.truncated && !s.references?.length)
    ? note(globalThis.t.text("workbench.context-onboarding.partial-scan-saved-note"), "info")
    : "";
}

export function createSourceView(
  selection: Selection,
  page: Page,
  progress: Progress,
  sources: Sources,
  sessions: Sessions,
  { exitButton, stepsBar }: Steps,
  { pausedNativeDir }: Directories,
) {
  const ctx: SourceCtx = { selection, page, progress, sources, sessions, pausedNativeDir };
  const mailCaption = (s?: Source) => formatMailCaption(selection, sources, s);
  function sourcesView() {
    const journey = selection.journey!;
    const sceneHref = (selection.existing() ? "/projects/" + encodeURIComponent(journey.project_id) : "") + "/onboarding?scene";
    const any = selection.picked().filter(sources.ready);
    const resume =
      selection.config.resume && selection.config.resume.id !== journey.id
        ? '<p class="ob-resume cx-resume">' +
          glyph("history") +
          "<span>" +
          globalThis.t.text("workbench.context-onboarding.have-unfinished-import-last-time") +
          (selection.config.resume.title ? " · " + esc(selection.config.resume.title) : "") +
          "</span>" +
          btn({
            variant: "link",
            size: "sm",
            label: globalThis.t.text("workbench.context-onboarding.continue-where-left-off"),
            attrs: { "data-action": "resume" },
          }) +
          "</p>"
        : "";
    const left =
      (selection.existing()
        ? question(
            globalThis.t.text("workbench.context-onboarding.continue-from-tools"),
            globalThis.t.text("workbench.context-onboarding.continue-from-tools-sub", { project: journey.project_title || "" }),
          )
        : question(
            globalThis.t.text("workbench.context-onboarding.bring-existing-materials"),
            globalThis.t.text("workbench.context-onboarding.files-pages-chats-become-new-project-s-background"),
          )) +
      resume +
      (journey.summary
        ? note(globalThis.t.text("workbench.context-onboarding.materials-already-read-kept-starting-again-replaces-current"), "info")
        : "") +
      (journey.oauth_status === "pending"
        ? '<div class="ob-notice" role="status"><span data-mw-state="reauth" aria-hidden="true"></span><span>' +
          esc(globalThis.t.text("workbench.context-onboarding.finish-mail-authorization-browser", { provider: sources.mailAccountTitle(selection.source("mail")) })) +
          "</span>" +
          btn({
            variant: "secondary",
            size: "sm",
            label: globalThis.t.text("workbench.context-onboarding.skip-mail-continue", { provider: sources.mailTitle(selection.source("mail")) }),
            attrs: { "data-action": "skip-auth" },
          }) +
          "</div>"
        : "") +
      errorLine(page.error) +
      renderSourceList(ctx) +
      '<div class="ob-notes">' +
      renderCountingNotice(selection, progress, pausedNativeDir()) +
      note(globalThis.t.text("workbench.context-onboarding.adding-records-only-names-sizes-text-read-when"), "shield") +
      note(globalThis.t.text("workbench.context-onboarding.no-limit-how-many-how-large-large-folder"), "info") +
      "</div>";
    return {
      kind: "onboard",
      view: "sources",
      step: "sources",
      left,
      right: renderMaterialsPane(ctx),
      rightCls: any.length ? "" : "is-empty",
      bar: {
        start: exitButton() + stepsBar("sources"),
        center: '<a class="mw-btn mw-btn--ghost" href="' + sceneHref + '">' + esc(globalThis.t.text("workbench.scene.title")) + "</a>",
        end:
          (selection.existing() ? "" : secondary("workbench.context-onboarding.skip", "blank")) +
          primaryText(globalThis.t.text("workbench.context-onboarding.confirm-scope"), "prepare", {
            disabled: !selection.picked().length || page.busy,
          }),
      },
    };
  }
  /** What typing or choosing changed: the right pane, the bar and each row's count, without redrawing the left (the focus is there). */
  function refreshSelection(app: HTMLElement, render: Render) {
    render(undefined, "right");
    app.querySelectorAll<HTMLElement>(".ob-source").forEach((node) => {
      const row = buildSourceRows(selection, sources).find((r) => r.id === node.dataset.src),
        act = node.querySelector(".ob-source__act");
      if (!row || !act) return;
      act.outerHTML = renderRowAct(ctx, row);
      node.classList.toggle("has-items", rowCountOf(selection, sources, row) > 0);
    });
  }

  return { sourcesView, mailCaption, refreshSelection };
}
export type SourceView = ReturnType<typeof createSourceView>;
