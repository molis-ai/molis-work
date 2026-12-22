import { escapeHtml, renderButton, renderCard, renderDirectoryHeading, renderDirectoryPanel, renderDirectoryRow, renderEmpty, renderFrame, renderGroup, renderScrollArea, renderSidebar, renderTable, icon, renderBadge, renderKbd, renderListDetailStage, renderSelectionBar, renderStageDetailBar, renderStateRing, renderToggle, type PluginIconName, renderAlert, renderMenu, renderMenuItem, renderPageHead, renderRails, renderWell, type RailGroup, type RailRow } from "@molis-ai/molis-work-plugin-sdk/ui";
import { mark, resolveCatalogSay, section, specimen, type CatalogSay } from "./catalog-parts.js";

// The catalog board's directory panel and shell-layout specimens.

export function directorySection(say: CatalogSay = resolveCatalogSay()): string {
  const catalogDirTools = renderButton({ label: say("workbench.catalog-board.ds.dir-tool-filter"), variant: "ghost", size: "icon", icon: "filter", iconOnly: true })
    + renderButton({ label: say("workbench.catalog-board.ds.dir-tool-search"), variant: "ghost", size: "icon", icon: "search", iconOnly: true });
  const localSessionTitle = say("workbench.catalog-board.ds.dir-local-session");
  const viewableStatus = say("workbench.catalog-board.ds.dir-status-viewable");
  const boundaryTitle = say("workbench.catalog-board.ds.dir-task-boundary");
  const pendingStatus = say("workbench.catalog-board.ds.dir-status-pending");
  const addTaskLabel = say("workbench.catalog-board.ds.dir-add-task");
  const yieldLabel = say("workbench.catalog-board.ds.dir-yield-label");
  const catalogDirRows = renderDirectoryRow({
    title: say("workbench.catalog-board.ds.dir-all-title"),
    caption: say("workbench.catalog-board.ds.dir-all-caption"),
    icon: "rss",
    count: 12,
    density: "meta",
  }) + renderDirectoryHeading(say("workbench.catalog-board.ds.dir-heading-tasks")) + renderDirectoryRow({
    title: say("workbench.catalog-board.ds.dir-task-design"),
    caption: say("workbench.catalog-board.ds.dir-time-10m"),
    status: say("workbench.settings-call-diagnostics.running"),
    statusTone: "progress",
    statusIcon: "check",
    icon: "refresh",
    count: 4,
    density: "meta",
    current: true,
    trailing: renderButton({ label: say("workbench.catalog-board.ds.dir-task-config"), variant: "ghost", size: "icon", icon: "more", iconOnly: true }),
  }) + renderDirectoryRow({
    title: localSessionTitle,
    caption: say("workbench.catalog-board.ds.dir-ai-tools"),
    status: viewableStatus,
    statusTone: "idle",
    statusIcon: "ready",
    icon: "refresh",
    count: 2,
    density: "meta",
  }) + renderDirectoryRow({
    title: boundaryTitle,
    caption: say("workbench.catalog-board.ds.dir-added-manually"),
    status: pendingStatus,
    statusTone: "attention",
    statusIcon: "bell",
    icon: "refresh",
    count: 1,
    density: "meta",
  });
  const catalogDirectory = renderDirectoryPanel({
    pluginId: "catalog",
    label: "Feed",
    listLabel: say("workbench.catalog-board.ds.dir-list-example"),
    listRole: "none",
    tools: catalogDirTools,
    body: catalogDirRows,
    add: { label: addTaskLabel },
  });
  const catalogCompact = renderDirectoryPanel({
    pluginId: "catalog-compact",
    label: "Sessions",
    listLabel: say("workbench.catalog-board.ds.dir-list-sessions"),
    listRole: "none",
    body: renderDirectoryRow({
      title: localSessionTitle,
      status: viewableStatus,
      statusTone: "idle",
      statusIcon: "ready",
      density: "compact",
      current: true,
    }) + renderDirectoryRow({
      title: boundaryTitle,
      status: pendingStatus,
      statusTone: "attention",
      statusIcon: "bell",
      density: "compact",
    }) + renderDirectoryRow({
      title: "quarterly-planning-notes-and-a-very-long-session-name",
      status: viewableStatus,
      statusTone: "idle",
      statusIcon: "ready",
      density: "compact",
    }),
    add: { label: say("workbench.catalog-board.ds.dir-new-session") },
  });
  const catalogDirectoryEmpty = renderDirectoryPanel({
    pluginId: "catalog-empty",
    label: "Feed",
    listLabel: say("workbench.catalog-board.ds.dir-list-empty"),
    listRole: "none",
    body: "",
    empty: renderEmpty({
      icon: "rss",
      title: say("workbench.catalog-board.ds.dir-empty-title"),
      body: say("workbench.catalog-board.ds.dir-empty-body"),
    }),
    add: { label: addTaskLabel },
  });
  const yieldOps = renderButton({ label: say("workbench.catalog-board.ds.dir-op-copy"), variant: "ghost", size: "icon", icon: "copy", iconOnly: true })
    + renderButton({ label: say("workbench.catalog-board.ds.dir-op-hide"), variant: "ghost", size: "icon", icon: "x", iconOnly: true })
    + renderButton({ label: say("workbench.catalog-board.ds.dir-op-delete-copy"), variant: "ghost", size: "icon", icon: "trash", iconOnly: true });
  const catalogYield = renderDirectoryPanel({
    pluginId: "catalog-yield",
    label: say("workbench.catalog-board.ds.dir-materials-label"),
    listLabel: yieldLabel,
    listRole: "none",
    body: renderDirectoryRow({
      title: say("workbench.catalog-board.ds.dir-sample-pdf"),
      icon: "file",
      density: "compact",
      fileName: true,
      yield: true,
      trailing: yieldOps,
    }) + renderDirectoryRow({
      title: "quarterly-planning-notes-and-a-very-long-working-copy-filename.pdf",
      icon: "file",
      density: "compact",
      current: true,
      fileName: true,
      yield: true,
      trailing: yieldOps,
    }),
  });
  return section("directory", say, `
      <div class="mw-catalog__specimens">${specimen(escapeHtml(say("workbench.catalog-board.ds.dir-spec-panel")), `<div class="mw-catalog-dir-stage"><div class="mw-catalog-dir">${catalogDirectory}</div></div>`)}${specimen(escapeHtml(say("workbench.catalog-board.ds.dir-spec-compact")), `<div class="mw-catalog-dir-stage"><div class="mw-catalog-dir">${catalogCompact}</div></div>`)}${specimen(escapeHtml(yieldLabel), `<div class="mw-catalog-dir-stage is-yield"><div class="mw-catalog-dir">${catalogYield}</div></div>`)}${specimen(escapeHtml(say("workbench.catalog-board.ds.dir-spec-empty")), `<div class="mw-catalog-dir-stage"><div class="mw-catalog-dir">${catalogDirectoryEmpty}</div></div>`)}</div>`);
}

export function layoutSection(say: CatalogSay = resolveCatalogSay()): string {
  const catalogDirTools = renderButton({ label: say("workbench.catalog-board.ds.dir-tool-filter"), variant: "ghost", size: "icon", icon: "filter", iconOnly: true })
    + renderButton({ label: say("workbench.catalog-board.ds.dir-tool-search"), variant: "ghost", size: "icon", icon: "search", iconOnly: true });
  const designTitle = say("workbench.catalog-board.ds.dir-task-design");
  const catalogShellDirectory = renderDirectoryPanel({
    pluginId: "catalog-shell",
    label: "Feed",
    listLabel: say("workbench.catalog-board.ds.dir-list-example"),
    listRole: "none",
    tools: catalogDirTools,
    body: renderDirectoryRow({
      title: say("workbench.catalog-board.ds.dir-all-title"),
      caption: say("workbench.catalog-board.ds.dir-all-caption"),
      icon: "rss",
      count: 12,
      density: "meta",
    }) + renderDirectoryHeading(say("workbench.catalog-board.ds.dir-heading-tasks")) + renderDirectoryRow({
      title: designTitle,
      caption: say("workbench.catalog-board.ds.dir-time-10m"),
      status: say("workbench.settings-call-diagnostics.running"),
      statusTone: "progress",
      statusIcon: "check",
      icon: "refresh",
      count: 4,
      density: "meta",
      current: true,
      trailing: renderButton({ label: say("workbench.catalog-board.ds.dir-task-config"), variant: "ghost", size: "icon", icon: "more", iconOnly: true }),
    }) + renderDirectoryRow({
      title: say("workbench.catalog-board.ds.dir-task-boundary"),
      caption: say("workbench.catalog-board.ds.dir-added-manually"),
      status: say("workbench.catalog-board.ds.dir-status-pending"),
      statusTone: "attention",
      statusIcon: "bell",
      icon: "refresh",
      count: 1,
      density: "meta",
    }),
    add: { label: say("workbench.catalog-board.ds.dir-add-task") },
  });
  const catalogShell = `<div class="mw-catalog-shell">${mark("sidebar", renderSidebar({
    variant: "rail",
    body: renderButton({ label: "Roadmap", variant: "ghost", size: "icon", icon: "target", iconOnly: true, attrs: { "data-plugin-id": "roadmap" } })
      + renderButton({
        label: "Feed",
        variant: "ghost",
        size: "icon",
        icon: "rss",
        iconOnly: true,
        attrs: { "aria-current": "page", "data-plugin-id": "digest" },
      }),
  }) + renderSidebar({
    variant: "directory",
    body: catalogShellDirectory,
  }))}${mark("frame", renderFrame({
    title: designTitle,
    description: say("workbench.catalog-board.ds.layout-frame-desc"),
    action: renderButton({ label: say("workbench.catalog-board.ds.layout-add-existing"), variant: "link", size: "sm" }),
    panel: `<p>${escapeHtml(say("workbench.catalog-board.ds.layout-frame-p1"))}</p><p>${escapeHtml(say("workbench.catalog-board.ds.layout-frame-p2"))}</p>`,
  }))}</div>`;
  return section("layout", say, `<div class="mw-catalog__specimens">${specimen(escapeHtml(say("workbench.catalog-board.ds.layout-spec-shell")), catalogShell)}${mark("group", specimen(escapeHtml(say("workbench.catalog-board.ds.layout-spec-group")), renderGroup({
      label: say("workbench.catalog-board.ds.layout-group-history"),
      body: renderButton({ label: say("workbench.catalog-board.ds.layout-group-prev"), variant: "ghost", size: "icon", icon: "back", iconOnly: true })
        + renderButton({ label: say("workbench.catalog-board.ds.layout-group-next"), variant: "ghost", size: "icon", icon: "arrow", iconOnly: true }),
    })))}${mark("card", specimen(escapeHtml(say("workbench.catalog-board.ds.layout-spec-card")), renderCard({
      title: say("workbench.catalog-board.ds.layout-card-title"),
      description: say("workbench.catalog-board.ds.layout-card-desc"),
      body: `<p>${escapeHtml(say("workbench.catalog-board.ds.layout-card-body"))}</p>`,
      footer: renderButton({ label: say("workbench.catalog-board.ds.layout-card-add"), variant: "secondary", size: "sm" }),
    })))}${mark("surface-slot", specimen(escapeHtml(say("workbench.catalog-board.ds.layout-spec-slot")), `<div role="group" aria-label="${escapeHtml(say("workbench.catalog-board.ds.layout-slot-aria"))}">${renderCard({
      title: say("workbench.catalog-board.ds.layout-slot-title"),
      description: say("workbench.catalog-board.ds.layout-slot-desc"),
      body: `<p>${escapeHtml(say("workbench.catalog-board.ds.layout-slot-body"))}</p>`,
    })}</div>`))}${mark("scroll-area", specimen(escapeHtml(say("workbench.catalog-board.ds.layout-spec-scroll")), renderScrollArea({
      className: "mw-catalog-scroll",
      body: `<p>${escapeHtml(say("workbench.catalog-board.ds.layout-scroll-p1"))}</p><p>${escapeHtml(say("workbench.catalog-board.ds.layout-scroll-p2"))}</p><p>${escapeHtml(say("workbench.catalog-board.ds.layout-scroll-p3"))}</p><p>${escapeHtml(say("workbench.catalog-board.ds.layout-scroll-p4"))}</p>`,
    })))}${mark("table", specimen(escapeHtml(say("workbench.catalog-board.ds.layout-spec-table")), renderTable({
      head: ["Goal", say("workbench.catalog-board.ds.layout-table-col-status"), say("workbench.catalog-board.ds.layout-table-col-next")],
      rows: [
        [say("workbench.catalog-board.ds.layout-table-r1-goal"), say("workbench.assistant-delivery.progress"), say("workbench.catalog-board.ds.layout-table-r1-next")],
        [say("workbench.catalog-board.ds.layout-table-r2-goal"), say("workbench.catalog-board.ds.layout-table-r2-status"), say("workbench.catalog-board.ds.layout-table-r2-next")],
      ],
    })))}</div>`);
}

// The board's specimens for a list and its open item: the stage the two share, the bar for several selected rows, the bar at
// the head of an open item, rows that are done with, the widths a page answers to, and a window that is not in front.
// The parts are drawn by the SDK's renderers; the styles below are the board's scaffolding around them.


const ROW_TITLES = {
  new: "workbench.catalog-board.st.row-new",
  review: "workbench.catalog-board.st.row-review",
  vendors: "workbench.catalog-board.st.row-vendors",
  guide: "workbench.catalog-board.st.row-guide",
  release: "workbench.catalog-board.st.row-release",
} as const;
type RowId = keyof typeof ROW_TITLES;
const ROW_CAPTIONS = {
  new: "workbench.catalog-board.st.row-new-meta",
  review: "workbench.catalog-board.st.row-review-meta",
  vendors: "workbench.catalog-board.st.row-vendors-meta",
  guide: "workbench.catalog-board.st.row-guide-meta",
  release: "workbench.catalog-board.st.row-release-meta",
} as const;
const DIM_CAPTIONS: Partial<Record<RowId, string>> = {
  guide: "workbench.catalog-board.st.dim-guide-meta",
  release: "workbench.catalog-board.st.dim-release-meta",
} as const;
const ROWS: ReadonlyArray<{ id: RowId; mark: PluginIconName }> = [
  { id: "review", mark: "file" }, { id: "vendors", mark: "database" }, { id: "guide", mark: "book" }, { id: "release", mark: "clipboard" },
];

function widths(say: CatalogSay, fits: ReadonlyArray<{ label: string; px: number }>, current: number): string {
  return `<div class="mw-catalog__row"><div class="mw-toggle-group" data-slot="toggle-group" data-seg-thumb role="group" aria-label="${escapeHtml(say("workbench.catalog-board.st.width-label"))}">${
    fits.map((fit, at) => renderToggle({ label: fit.label, pressed: at === current, attrs: { "data-stage-demo-width": String(fit.px) } })).join("")
  }</div><span class="mw-stage-demo__px mw-num" data-stage-demo-px></span></div>`;
}

function stage(say: CatalogSay, mode: "focus" | "split", view: "list" | "detail"): string {
  const rows = ROWS.map((row, at) => renderDirectoryRow({
    title: say(ROW_TITLES[row.id]), caption: say(ROW_CAPTIONS[row.id]), icon: row.mark, density: "meta",
    selected: view === "detail" && at === 0, attrs: { "data-stage-demo-open": say(ROW_TITLES[row.id]) },
  })).join("");
  const toggle = renderButton({ label: say("workbench.catalog-board.st.list-toggle"), icon: "sidebar", iconOnly: true, variant: "ghost", size: "sm", attrs: { "data-stage-list-toggle": "", title: `${say("workbench.catalog-board.st.list-toggle")} ⌘\\` } });
  const actions = toggle
    + renderButton({ label: say("workbench.catalog-board.st.detail-assign"), variant: "secondary", size: "sm" })
    + renderButton({ label: say("workbench.catalog-board.st.detail-done"), variant: "primary", size: "sm", icon: "check" })
    + renderButton({ label: say("workbench.catalog-board.st.detail-more"), icon: "more", iconOnly: true, variant: "ghost", size: "sm" });
  const detail = `${renderStageDetailBar({ title: say("workbench.catalog-board.st.row-review"), backLabel: say("workbench.catalog-board.st.back"), actions, attrs: { "data-stage-demo-bar": "" } })}
    <article class="mw-stage-demo__body"><p>${escapeHtml(say("workbench.catalog-board.st.detail-body-1"))}</p><p>${escapeHtml(say("workbench.catalog-board.st.detail-body-2"))}</p></article>`;
  return `<div class="mw-stage-demo" data-stage-demo>
      ${widths(say, [{ label: say("workbench.catalog-board.st.width-roomy"), px: 980 }, { label: say("workbench.catalog-board.st.width-compact"), px: 760 }, { label: say("workbench.catalog-board.st.width-single"), px: 420 }], 0)}
      <div class="mw-stage-demo__frame" data-stage-demo-frame>${renderListDetailStage({ label: say("workbench.catalog-board.st.list-label"), list: `<div class="mw-stage-demo__rows">${rows}</div>`, detail, mode, view })}</div>
    </div>`;
}

/** The container a list and its open item share, in its two modes, at the three widths it answers to. */
export function listStageSection(say: CatalogSay): string {
  const rules = `<ul class="mw-stage-rules">${[say("workbench.catalog-board.st.rule-one-page"), say("workbench.catalog-board.st.rule-split"), say("workbench.catalog-board.st.rule-narrow"), say("workbench.catalog-board.st.rule-back")].map(rule => `<li>${escapeHtml(rule)}</li>`).join("")}</ul>`;
  return section("list-stage", say, `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.st.stage-focus-caption")), stage(say, "focus", "list"))}
      ${specimen(escapeHtml(say("workbench.catalog-board.st.stage-split-caption")), stage(say, "split", "detail"))}
      ${specimen(escapeHtml(say("workbench.catalog-board.st.stage-rules-caption")), rules)}
    </div>`);
}

/** Several rows selected: the bar says how many and what can be done to them all. Click, Shift-click, ⌘A and Esc work here. */
export function selectionBarSection(say: CatalogSay): string {
  const option = (row: (typeof ROWS)[number], selected: boolean) => renderDirectoryRow({
    title: say(ROW_TITLES[row.id]), caption: say(ROW_CAPTIONS[row.id]), icon: row.mark, density: "meta", selected,
    attrs: { role: "option", "data-select-key": row.id, "aria-selected": selected ? "true" : "false" },
  });
  const tools = (wide: boolean) => ([["archive", say("workbench.catalog-board.st.select-archive")], ["tag", say("workbench.catalog-board.st.select-tag")], ["trash", say("workbench.catalog-board.st.select-delete")]] as const).map(([mark, label]) =>
    renderButton({ label, icon: mark, iconOnly: !wide, variant: "ghost", size: "sm", attrs: wide ? {} : { title: label } })).join("");
  const list = (wide: boolean) => `<div class="mw-stage-demo__select${wide ? " mw-stage-demo__select--wide" : ""}" data-select-demo>
      <div class="mw-stage-demo__rows" role="listbox" aria-multiselectable="true" aria-label="${escapeHtml(say("workbench.catalog-board.st.list-label"))}">${ROWS.map((row, at) => option(row, at < 2)).join("")}</div>
      ${renderSelectionBar({ count: say("workbench.catalog-board.st.select-count", { n: 2 }), actions: tools(wide), clearLabel: say("workbench.catalog-board.st.select-clear"), label: say("workbench.catalog-board.st.select-bar-label") })}
    </div>`;
  const keys = `<dl class="mw-stage-keys">${([["⇧", say("workbench.catalog-board.st.select-key-range")], ["⌘ A", say("workbench.catalog-board.st.select-key-all")], ["Esc", say("workbench.catalog-board.st.select-key-clear")]] as const).map(([key, text]) => `<div><dt>${renderKbd(key)}</dt><dd>${escapeHtml(text)}</dd></div>`).join("")}</dl>`;
  return section("selection-bar", say, `<div class="mw-catalog__specimens">
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(say("workbench.catalog-board.st.select-rail-caption")), list(false))}
        ${specimen(escapeHtml(say("workbench.catalog-board.st.select-page-caption")), list(true))}
      </div>
      ${specimen(escapeHtml(say("workbench.catalog-board.st.select-keys-caption")), keys)}
    </div>`);
}

/** The one-line bar at the head of an open item, alone: with nothing but the way back, with its full load, and with a long title. */
export function detailBarSection(say: CatalogSay): string {
  const more = renderButton({ label: say("workbench.catalog-board.st.detail-more"), icon: "more", iconOnly: true, variant: "ghost", size: "sm" });
  const full = renderButton({ label: say("workbench.catalog-board.st.detail-assign"), variant: "secondary", size: "sm" }) + renderButton({ label: say("workbench.catalog-board.st.detail-done"), variant: "primary", size: "sm", icon: "check" }) + more;
  const bar = (title: string, actions: string) => `<div class="mw-stage-demo__bar">${renderStageDetailBar({ title, backLabel: say("workbench.catalog-board.st.back"), actions })}</div>`;
  return section("detail-bar", say, `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.st.bar-plain-caption")), bar(say("workbench.catalog-board.st.row-guide"), more))}
      ${specimen(escapeHtml(say("workbench.catalog-board.st.bar-full-caption")), bar(say("workbench.catalog-board.st.row-review"), full))}
      ${specimen(escapeHtml(say("workbench.catalog-board.st.bar-long-caption")), `<div class="mw-stage-demo__bar mw-stage-demo__bar--narrow">${renderStageDetailBar({ title: say("workbench.catalog-board.st.bar-long-title"), backLabel: say("workbench.catalog-board.st.back"), actions: full })}</div>`)}
    </div>`);
}

/** Rows that are done with read quieter; what can still be pressed in them reads as usual. */
export function dimmedRowsSection(say: CatalogSay): string {
  const row = (id: RowId, mark: PluginIconName, state: "live" | "dimmed" | "faded") => `<li class="mw-item${state === "faded" ? " mw-stage-demo__faded" : ""}"${state === "dimmed" ? " data-dimmed" : ""}><span class="mw-mark">${icon(mark)}</span><span><strong>${escapeHtml(say(ROW_TITLES[id]))}</strong><small>${escapeHtml(say(state !== "live" && DIM_CAPTIONS[id] ? DIM_CAPTIONS[id] : ROW_CAPTIONS[id]))}</small></span><span class="mw-item__end">${
    state === "live" ? renderButton({ label: say("workbench.catalog-board.st.dim-archive"), variant: "ghost", size: "sm", icon: "archive" }) : renderButton({ label: say("workbench.catalog-board.st.dim-restore"), variant: "secondary", size: "sm", icon: "undo" })}</span></li>`;
  const list = `<ul class="mw-items mw-stage-demo__items">${row("review", "file", "live")}${row("vendors", "database", "live")}${row("guide", "book", "dimmed")}${row("release", "clipboard", "dimmed")}</ul>`;
  const wrong = `<ul class="mw-items mw-stage-demo__items">${row("guide", "book", "faded")}${row("release", "clipboard", "faded")}</ul>`;
  return section("dimmed-rows", say, `<div class="mw-catalog__specimens">
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(say("workbench.catalog-board.st.dim-right-caption")), list)}
        ${specimen(escapeHtml(say("workbench.catalog-board.st.dim-wrong-caption")), wrong)}
      </div>
    </div>`);
}

/** The three widths a pane answers to and the four measures a page is set on. */
export function widthsSection(say: CatalogSay): string {
  const tiers = `<ol class="mw-width-tiers">${([[say("workbench.catalog-board.st.width-roomy"), say("workbench.catalog-board.st.tier-roomy-body"), "≥ 960px"], [say("workbench.catalog-board.st.width-compact"), say("workbench.catalog-board.st.tier-compact-body"), "680–959px"], [say("workbench.catalog-board.st.width-single"), say("workbench.catalog-board.st.tier-single-body"), "< 680px"]] as const).map(([title, body, range]) =>
    `<li><strong>${escapeHtml(title)}</strong><span class="mw-num">${range}</span><span>${escapeHtml(body)}</span></li>`).join("")}</ol>`;
  const measures = `<div class="mw-measures">${([
    ["reading", 700, say("workbench.catalog-board.st.measure-reading")],
    ["form", 760, say("workbench.catalog-board.st.measure-form")],
    ["stage", 960, say("workbench.catalog-board.st.measure-stage")],
    ["wide", 1152, say("workbench.catalog-board.st.measure-wide")],
  ] as const).map(([id, px, label]) =>
    `<div class="mw-measures__row"><div class="mw-measures__bar" style="inline-size: calc(var(--measure-${id}) / 1152px * 100%)"><code>--measure-${id}</code><span class="mw-num">${px}px</span></div><span>${escapeHtml(label)}</span></div>`).join("")}</div>`;
  const rails = `<dl class="mw-stage-keys">${([["--master-w", "240px", say("workbench.catalog-board.st.rail-standard")], ["--master-w-wide", "280px", say("workbench.catalog-board.st.rail-wide")], ["--text-start", "44px", say("workbench.catalog-board.st.rail-text-start")]] as const).map(([token, px, label]) =>
    `<div><dt><code>${token}</code> <span class="mw-num">${px}</span></dt><dd>${escapeHtml(label)}</dd></div>`).join("")}</dl>`;
  return section("widths", say, `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.st.tiers-caption")), tiers)}
      ${specimen(escapeHtml(say("workbench.catalog-board.st.measures-caption")), measures)}
      ${specimen(escapeHtml(say("workbench.catalog-board.st.rails-caption")), rails)}
    </div>`);
}

/** A window in front and the same window behind another: the accent and the primary action step back, amber does not. */
export function windowBlurSection(say: CatalogSay): string {
  const pane = (active: boolean) => `<div class="mw-window-demo" data-window-active="${active ? "true" : "false"}"><div class="mw-window-demo__sheet">
      <div class="mw-window-demo__tabs"><span class="mw-window-demo__tab is-current">${escapeHtml(say("workbench.catalog-board.st.row-review"))}</span><span class="mw-window-demo__tab">${escapeHtml(say("workbench.catalog-board.st.row-vendors"))}</span></div>
      <div class="mw-window-demo__body">
        <a class="mw-window-demo__link" href="#window-blur">${escapeHtml(say("workbench.catalog-board.st.blur-link"))}</a>
        <span class="mw-window-demo__line">${renderStateRing({ state: "running" })}<span>${escapeHtml(say("workbench.catalog-board.st.blur-working"))}</span></span>
        <span class="mw-window-demo__line">${renderBadge({ label: say("workbench.catalog-board.st.blur-your-turn"), tone: "warning" })}<span>${escapeHtml(say("workbench.catalog-board.st.blur-approval"))}</span></span>
        <div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-board.st.detail-done"), variant: "primary", size: "sm", icon: "check" })}${renderButton({ label: say("workbench.catalog-board.st.detail-assign"), variant: "secondary", size: "sm" })}</div>
      </div>
    </div></div>`;
  return section("window-blur", say, `<div class="mw-catalog__specimens">
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(say("workbench.catalog-board.st.blur-front-caption")), pane(true))}
        ${specimen(escapeHtml(say("workbench.catalog-board.st.blur-behind-caption")), pane(false))}
      </div>
    </div>`);
}

/** Rows that leave, arrive and change places: the ones that stay move to where they now belong. */
export function reflowSection(say: CatalogSay): string {
  const row = (id: RowId, mark: PluginIconName) => `<li class="mw-item" data-reflow-row><span class="mw-mark">${icon(mark)}</span><span><strong>${escapeHtml(say(ROW_TITLES[id]))}</strong><small>${escapeHtml(say(ROW_CAPTIONS[id]))}</small></span><span class="mw-item__end">${
    renderButton({ label: say("workbench.catalog-board.st.reflow-top"), variant: "ghost", size: "sm", attrs: { "data-reflow-top": "" } })}${renderButton({ label: say("workbench.catalog-board.st.reflow-remove"), icon: "x", iconOnly: true, variant: "ghost", size: "sm", attrs: { "data-reflow-remove": "", title: say("workbench.catalog-board.st.reflow-remove") } })}</span></li>`;
  const list = `<div class="mw-reflow-demo" data-reflow-demo>
      <div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-board.st.reflow-add"), variant: "secondary", size: "sm", icon: "plus", attrs: { "data-reflow-add": "" } })}${renderButton({ label: say("workbench.catalog-board.st.reflow-reset"), variant: "ghost", size: "sm", icon: "undo", attrs: { "data-reflow-reset": "" } })}</div>
      <ul class="mw-items" data-reflow-list>${ROWS.map(item => row(item.id, item.mark)).join("")}</ul>
      <template data-reflow-new>${row("new", "note")}</template>
    </div>`;
  return section("reflow", say, `<div class="mw-catalog__specimens">${specimen(escapeHtml(say("workbench.catalog-board.st.reflow-caption")), list)}</div>`);
}

export const STAGE_BOARD_STYLES = `
  .plugin-stage-detail-bar > .plugin-stage-back { width: 28px; height: 28px; }
  @media (max-width: 760px), (pointer: coarse) {
    .plugin-stage-detail-bar > :is(.plugin-stage-back, .mw-btn) { min-height: 44px; }
    .plugin-stage-detail-bar > :is(.plugin-stage-back, .mw-btn--icon-only.mw-btn--sm) { width: 44px; min-width: 44px; }
  }
  .mw-stage-demo { display: grid; gap: 12px; inline-size: 100%; }
  .mw-stage-demo__px { color: var(--muted); font-size: 12px; }
  .mw-stage-demo__frame { inline-size: min(100%, 980px); block-size: 340px; border: 1px solid var(--line); border-radius: var(--r-card, 12px); overflow: hidden; resize: horizontal; background: var(--paper); }
  .mw-stage-demo__rows { display: grid; align-content: start; gap: 2px; padding: 8px; min-width: 0; }
  .mw-stage-demo__rows--card { inline-size: min(100%, 440px); border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); }
  .mw-stage-demo__body { inline-size: min(100%, var(--measure-reading)); margin-inline: auto; padding: 8px 24px 24px; color: var(--ink-soft); font-size: 13px; line-height: 1.7; }
  .mw-stage-demo__body p { margin: 0 0 12px; }
  .mw-stage-demo__select { position: relative; display: flex; flex-direction: column; inline-size: 240px; block-size: 300px; border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--surface-soft); overflow: hidden auto; }
  .mw-stage-demo__select--wide { inline-size: min(100%, 520px); background: var(--paper); container: selection / inline-size; }
  .mw-stage-demo__select:not(.mw-stage-demo__select--wide) .mw-selection-bar { gap: 0; padding-inline-start: 8px; }
  .mw-stage-demo__select:not(.mw-stage-demo__select--wide) .mw-selection-bar__actions { gap: 0; }
  @container selection (max-width: 440px) {
    .mw-selection-bar:not([hidden]) { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
    .mw-selection-bar__actions { grid-area: 2 / 1 / auto / -1; flex-wrap: wrap; justify-content: space-between; }
  }
  .mw-stage-demo__bar { inline-size: min(100%, 720px); border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); }
  .mw-stage-demo__bar--narrow { inline-size: min(100%, 420px); }
  .mw-stage-demo__bar [data-stage-back] { display: grid; }
  .mw-stage-demo__faded { opacity: .5; }
  .mw-stage-demo__items { inline-size: min(100%, 460px); }
  .mw-stage-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; align-items: start; }
  .mw-stage-rules { display: grid; gap: 6px; margin: 0; padding: 0 0 0 18px; max-width: 760px; color: var(--ink-soft); font-size: 13px; line-height: 1.6; }
  .mw-stage-keys { display: grid; gap: 0; margin: 0; max-width: 760px; border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); }
  .mw-stage-keys > div { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: 12px; align-items: baseline; padding: 10px 16px; font-size: 13px; line-height: 1.6; }
  .mw-stage-keys > div + div { border-top: 1px solid var(--line); }
  .mw-stage-keys dt { color: var(--ink); white-space: nowrap; }
  .mw-stage-keys dt code { font-size: 12px; }
  .mw-stage-keys dt .mw-num { color: var(--muted); font-size: 12px; }
  .mw-stage-keys dd { margin: 0; color: var(--ink-soft); }
  .mw-width-tiers { display: grid; margin: 0; padding: 0; max-width: 760px; list-style: none; border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); }
  .mw-width-tiers li { display: grid; grid-template-columns: 96px 96px minmax(0, 1fr); gap: 12px; align-items: baseline; padding: 10px 16px; font-size: 13px; line-height: 1.6; }
  .mw-width-tiers li + li { border-top: 1px solid var(--line); }
  .mw-width-tiers strong { color: var(--ink); font-weight: var(--weight-control, 500); }
  .mw-width-tiers .mw-num { color: var(--muted); font-size: 12px; white-space: nowrap; }
  .mw-width-tiers li > span:last-child { color: var(--ink-soft); }
  .mw-measures { display: grid; gap: 10px; inline-size: 100%; }
  .mw-measures__row { display: grid; gap: 4px; color: var(--ink-soft); font-size: 12px; line-height: 1.5; }
  .mw-measures__bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-inline-size: 0; block-size: 28px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: var(--r-control, 8px); background: var(--surface-soft); color: var(--ink); white-space: nowrap; overflow: hidden; }
  .mw-measures__bar code { font-size: 12px; }
  .mw-measures__bar .mw-num { color: var(--muted); font-size: 12px; }
  .mw-window-demo { padding: 12px; border-radius: var(--r-card, 12px); background: var(--desk, var(--page)); }
  .mw-window-demo__sheet { border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); overflow: hidden; }
  .mw-window-demo__tabs { display: flex; gap: 2px; padding: 6px 8px 0; background: var(--rail); }
  .mw-window-demo__tab { padding: 6px 12px; border-radius: 8px 8px 0 0; color: var(--muted); font-size: 12px; line-height: 18px; white-space: nowrap; }
  .mw-window-demo__tab.is-current { background: var(--paper); color: var(--ink); box-shadow: inset 0 2px 0 var(--accent); }
  .mw-window-demo__body { display: grid; gap: 10px; padding: 16px; font-size: 13px; line-height: 20px; color: var(--ink); }
  .mw-window-demo__link { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; justify-self: start; }
  .mw-window-demo__line { display: flex; align-items: center; gap: 8px; min-width: 0; white-space: nowrap; }
  .mw-window-demo__line > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .mw-reflow-demo { display: grid; gap: 12px; inline-size: min(100%, 520px); }
  @media (max-width: 560px) {
    .mw-stage-keys > div, .mw-width-tiers li { grid-template-columns: minmax(0, 1fr); gap: 2px; }
  }
`;

// Compare two arrangements of the same tasks. The measurements describe the sample at its current width.


/** Reference values for design review (2026-12-04). Counts do not gate delivery. */
export const COMPOSITION_BUDGET = { boxes: 4, shadows: 10, buttons: 12, chars: 420, colors: 5, sizes: 4 } as const;
const BUDGET_LABELS = {
  boxes: "workbench.catalog-board.cp.b-boxes",
  shadows: "workbench.catalog-board.cp.b-shadows",
  buttons: "workbench.catalog-board.cp.b-buttons",
  chars: "workbench.catalog-board.cp.b-chars",
  colors: "workbench.catalog-board.cp.b-colors",
  sizes: "workbench.catalog-board.cp.b-sizes",
} as const;
const BUDGET_REASONS = {
  boxes: "workbench.catalog-board.cp.b-boxes-why",
  shadows: "workbench.catalog-board.cp.b-shadows-why",
  buttons: "workbench.catalog-board.cp.b-buttons-why",
  chars: "workbench.catalog-board.cp.b-chars-why",
  colors: "workbench.catalog-board.cp.b-colors-why",
  sizes: "workbench.catalog-board.cp.b-sizes-why",
} as const;
const BUDGET_KEYS = Object.keys(COMPOSITION_BUDGET) as Array<keyof typeof COMPOSITION_BUDGET>;

/** A stage the board measures, with its reading above it: the counts are filled in by the board's client. */
function measured(say: CatalogSay, body: string, className = ""): string {
  const labels = Object.fromEntries(BUDGET_KEYS.map(key => [key, say(BUDGET_LABELS[key])]));
  return `<div class="mw-comp-measured">
      <p class="mw-comp-reading" data-budget-readout data-budget-limits="${escapeHtml(JSON.stringify(COMPOSITION_BUDGET))}" data-budget-labels="${escapeHtml(JSON.stringify(labels))}" aria-label="${escapeHtml(say("workbench.catalog-board.cp.budget-readout-label"))}"></p>
      <div class="mw-comp-stage ${className}" data-budget-stage>${body}</div>
    </div>`;
}

type SampleRow = RailRow & { description?: string };
type SampleGroup = Omit<RailGroup, "rows"> & { rows: SampleRow[] };

function groups(say: CatalogSay): SampleGroup[] {
  return [
    { label: say("workbench.catalog-board.cp.g-you"), count: 1, tone: "waiting", rows: [{ state: "answer", name: say("workbench.catalog-board.cp.r-confirm"), description: say("workbench.catalog-board.cp.dont-desc-1"), lead: { note: say("workbench.catalog-board.cp.r-confirm-note"), action: renderButton({ label: say("workbench.catalog-board.cp.r-confirm-go"), variant: "primary", size: "sm" }) } }] },
    { label: say("workbench.catalog-board.cp.g-doing"), count: 3, rows: [
      { state: "running", name: say("workbench.catalog-board.cp.r-notes"), description: say("workbench.catalog-board.cp.dont-desc-2"), agent: "working", fact: say("workbench.catalog-board.cp.r-notes-fact"), progress: 0.52, end: say("workbench.catalog-board.cp.d-fri") },
      { state: "running", name: say("workbench.catalog-board.cp.r-copy"), description: say("workbench.catalog-board.cp.dont-desc-3"), end: say("workbench.catalog-board.cp.d-9") },
      { state: "waiting", name: say("workbench.catalog-board.cp.r-quote"), agent: "holding", fact: say("workbench.catalog-board.cp.r-quote-fact"), end: say("workbench.catalog-board.cp.d-10") },
    ] },
    { label: say("workbench.catalog-board.cp.g-next"), count: 2, rows: [{ state: "idle", name: say("workbench.catalog-board.cp.r-review"), end: say("workbench.catalog-board.cp.d-11") }, { state: "idle", name: say("workbench.catalog-board.cp.r-faq"), end: say("workbench.catalog-board.cp.d-12") }] },
  ];
}

/**
 * One page, twice. The first is the language: the page's name is the largest thing, the row that waits on the person is
 * the lead, every other row sits on the same four rails, and nothing has a frame. The second holds the same six things
 * the way pages were assembled before: a card a row, states and owners as words in pills, three buttons on every row, a
 * sentence under the heading and a banner that repeats what the rows say.
 */
export function compositionSection(say: CatalogSay): string {
  const tools = `${renderButton({ label: say("workbench.catalog-board.cp.tool-filter"), icon: "filter", iconOnly: true, variant: "ghost", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.tool-view"), icon: "columns", iconOnly: true, variant: "ghost", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.new"), icon: "plus", variant: "secondary", size: "sm" })}`;
  const pageGroups = groups(say);
  const good = measured(say, `${renderPageHead({ title: say("workbench.catalog-board.cp.page-title"), count: say("workbench.catalog-board.cp.page-count", { n: 6 }), actions: tools })}${renderRails({ label: say("workbench.catalog-board.cp.page-title"), groups: pageGroups })}`);
  const card = (name: string, description: string, state: [string, "warning" | "info"], owner: string, due: string) => `<article class="mw-card mw-comp-was__card"><div><strong>${escapeHtml(name)}</strong>${description ? `<p>${escapeHtml(description)}</p>` : ""}
      <div class="mw-catalog__row">${renderBadge({ label: state[0], tone: state[1] })}${renderBadge({ label: owner, tone: "neutral" })}${renderBadge({ label: due, tone: "neutral" })}</div></div>
      <div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-board.cp.dont-open"), variant: "secondary", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.dont-hand"), variant: "secondary", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.dont-more"), icon: "more", variant: "ghost", size: "sm" })}</div></article>`;
  const cards = pageGroups.flatMap(group => group.rows.map(row => {
    const status = row.lead ? say("workbench.catalog-board.cp.dont-state-wait")
      : row.state === "running" ? say("workbench.catalog-board.cp.dont-state-doing") : row.fact ?? group.label;
    const owner = row.agent || row.lead ? say("workbench.catalog-board.cp.dont-owner-agent") : say("workbench.catalog-board.cp.dont-owner-me");
    const due = say("workbench.catalog-board.cp.dont-due", { d: row.end ?? say("workbench.catalog-board.cp.d-today") });
    return card(row.name, row.description ?? row.fact ?? "", [status, row.lead ? "warning" : "info"], owner, due);
  })).join("");
  const bad = measured(say, `<header class="mw-comp-was__head"><div><h3>${escapeHtml(say("workbench.catalog-board.cp.page-title"))}</h3><p>${escapeHtml(say("workbench.catalog-board.cp.dont-lede"))}</p></div>
        <div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-board.cp.dont-help"), icon: "question", variant: "ghost", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.tool-filter"), icon: "filter", variant: "secondary", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.dont-sort"), icon: "rows", variant: "secondary", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.dont-new"), icon: "plus", variant: "primary", size: "sm" })}</div></header>
      ${renderAlert({ tone: "info", title: say("workbench.catalog-board.cp.dont-banner"), actions: [{ label: say("workbench.catalog-board.cp.dont-open"), variant: "secondary", size: "sm" }] })}
      ${cards}`, "mw-comp-was");
  const rules = `<ol class="mw-comp-rules">${([
    [say("workbench.catalog-board.cp.rule-sheet"), say("workbench.catalog-board.cp.rule-sheet-body")],
    [say("workbench.catalog-board.cp.rule-lead"), say("workbench.catalog-board.cp.rule-lead-body")],
    [say("workbench.catalog-board.cp.rule-rails"), say("workbench.catalog-board.cp.rule-rails-body")],
    [say("workbench.catalog-board.cp.rule-words"), say("workbench.catalog-board.cp.rule-words-body")],
    [say("workbench.catalog-board.cp.rule-colour"), say("workbench.catalog-board.cp.rule-colour-body")],
    [say("workbench.catalog-board.cp.rule-actions"), say("workbench.catalog-board.cp.rule-actions-body")],
    [say("workbench.catalog-board.cp.rule-flow"), say("workbench.catalog-board.cp.rule-flow-body")],
    [say("workbench.catalog-board.cp.rule-flat"), say("workbench.catalog-board.cp.rule-flat-body")],
  ] as const).map(([title, body]) => `<li><strong>${escapeHtml(title)}</strong><span>${escapeHtml(body)}</span></li>`).join("")}</ol>`;
  return section("composition", say, `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.cp.do-spec")), good)}
      ${specimen(escapeHtml(say("workbench.catalog-board.cp.dont-spec")), bad)}
      ${specimen(escapeHtml(say("workbench.catalog-board.cp.rules-spec")), rules)}
    </div>`);
}

/** This sample distinguishes related rows, the current item and floating controls. */
export function compositionLevelsSection(say: CatalogSay): string {
  const row = renderRails({ label: say("workbench.catalog-board.cp.lv-paper"), groups: [{ label: say("workbench.catalog-board.cp.g-next"), rows: [{ state: "idle", name: say("workbench.catalog-board.cp.r-review"), end: say("workbench.catalog-board.cp.d-11") }, { state: "idle", name: say("workbench.catalog-board.cp.r-faq"), end: say("workbench.catalog-board.cp.d-12") }] }] });
  const current = renderRails({ label: say("workbench.catalog-board.cp.lv-current"), groups: [{ label: say("workbench.catalog-board.cp.g-doing"), rows: [{ state: "running", name: say("workbench.catalog-board.cp.r-copy"), end: say("workbench.catalog-board.cp.d-9"), current: true }, { state: "waiting", name: say("workbench.catalog-board.cp.r-quote"), end: say("workbench.catalog-board.cp.d-10") }] }] });
  const level = (title: string, description: string, body: string) => `<div class="mw-comp-level"><p><strong>${escapeHtml(title)}</strong><span>${escapeHtml(description)}</span></p><div class="mw-comp-level__body">${body}</div></div>`;
  return section("composition-levels", say, `<div class="mw-catalog__specimens">${specimen(escapeHtml(say("workbench.catalog-board.cp.levels-spec")), `<div class="mw-comp-levels">
      ${level(say("workbench.catalog-board.cp.lv-well"), say("workbench.catalog-board.cp.lv-well-body"), renderWell({ label: say("workbench.catalog-board.cp.set-text"), rows: [{ name: say("workbench.catalog-board.cp.set-font"), value: say("workbench.catalog-board.cp.v-skin") }, { name: say("workbench.catalog-board.cp.set-density"), value: say("workbench.catalog-board.cp.v-standard") }] }))}
      ${level(say("workbench.catalog-board.cp.lv-paper"), say("workbench.catalog-board.cp.lv-paper-body"), row)}
      ${level(say("workbench.catalog-board.cp.lv-current"), say("workbench.catalog-board.cp.lv-current-body"), current)}
      ${level(say("workbench.catalog-board.cp.lv-float"), say("workbench.catalog-board.cp.lv-float-body"), `<div class="mw-comp-float">${renderMenu({ items: renderMenuItem({ label: say("workbench.catalog-board.cp.dont-open"), iconName: "arrow" }) + renderMenuItem({ label: say("workbench.catalog-board.cp.dont-hand"), iconName: "sparkles" }) })}</div>`)}
    </div>`)}</div>`);
}

/** One option for settings with short values. */
export function compositionSettingsSection(say: CatalogSay): string {
  const well = (label: string, rows: Array<[string, string]>) => `<p class="mw-rails__label">${escapeHtml(label)}</p>${renderWell({ label, rows: rows.map(([name, value]) => ({ name, value })) })}`;
  const page = measured(say, `${renderPageHead({ title: say("workbench.catalog-board.cp.set-title") })}<div class="mw-comp-settings">
      ${well(say("workbench.catalog-board.cp.set-text"), [[say("workbench.catalog-board.cp.set-font"), say("workbench.catalog-board.cp.v-skin")], [say("workbench.catalog-board.cp.set-mono"), "JetBrains Mono"], [say("workbench.catalog-board.cp.set-density"), say("workbench.catalog-board.cp.v-standard")]])}
      ${well(say("workbench.catalog-board.cp.set-display"), [[say("workbench.catalog-board.cp.set-theme"), say("workbench.catalog-board.cp.v-system")], [say("workbench.catalog-board.cp.set-lang"), say("workbench.catalog-board.cp.v-lang")]])}</div>`, "mw-comp-stage--narrow");
  return section("composition-settings", say, `<div class="mw-catalog__specimens">${specimen(escapeHtml(say("workbench.catalog-board.cp.wells-spec")), page)}</div>`);
}

/** How to interpret the sample measurements. */
export function compositionBudgetSection(say: CatalogSay): string {
  const rows = BUDGET_KEYS.map(key => `<tr><th scope="row">${escapeHtml(say(BUDGET_LABELS[key]))}</th><td>≤ ${COMPOSITION_BUDGET[key]}</td><td>${escapeHtml(say(BUDGET_REASONS[key]))}</td></tr>`).join("");
  return section("composition-budget", say, `<div class="mw-catalog__specimens">${specimen(escapeHtml(say("workbench.catalog-board.cp.budget-spec")), `<table class="mw-comp-budget"><tbody>${rows}</tbody></table><p class="mw-comp-note">${escapeHtml(say("workbench.catalog-board.cp.budget-note"))}</p>`)}</div>`);
}

export const COMPOSITION_BOARD_STYLES = `
  .mw-comp-measured { display: grid; gap: 8px; box-sizing: border-box; inline-size: 100%; }
  .mw-comp-reading { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 0; min-height: 18px; color: var(--muted); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
  .mw-comp-reading b { margin-inline-start: 4px; color: var(--ink); font-weight: var(--weight-title, 600); }
  .mw-comp-reading [data-over] b { text-decoration: underline dotted; text-underline-offset: 3px; }
  .mw-comp-stage { display: grid; gap: 28px; box-sizing: border-box; width: 100%; max-width: 760px; padding: 36px 40px 40px 68px; border-radius: var(--r-sheet, 14px); background: var(--paper); box-shadow: var(--sheet-shadow, var(--surface-shadow)); }
  .mw-comp-stage--narrow { max-width: 560px; }
  .mw-comp-settings { display: grid; gap: 4px; }
  .mw-comp-settings .mw-well { margin-block-end: 24px; }
  .mw-comp-was { gap: 12px; padding: 24px; }
  .mw-comp-was__head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px; }
  .mw-comp-was__head h3 { margin: 0; font-size: 20px; font-weight: var(--weight-title, 600); }
  .mw-comp-was__head p { margin: 2px 0 0; color: var(--muted); font-size: 13px; }
  .mw-catalog .mw-comp-was__card { width: auto; }
  .mw-comp-was__card { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 14px; box-shadow: var(--lift-1, var(--shadow-soft)); }
  .mw-comp-was__card strong { font-size: 15px; font-weight: var(--weight-title, 600); }
  .mw-comp-was__card p { margin: 2px 0 8px; color: var(--muted); font-size: 12px; }
  .mw-comp-rules { display: grid; margin: 0; padding: 0; max-width: 760px; list-style: none; counter-reset: rule; }
  .mw-comp-rules li { display: grid; grid-template-columns: 20px 116px minmax(0, 1fr); gap: 12px; align-items: baseline; min-height: 40px; padding: 9px 0; font-size: 13px; line-height: 22px; counter-increment: rule; }
  .mw-comp-rules li::before { content: counter(rule); color: var(--faint); font-size: 12px; font-variant-numeric: tabular-nums; }
  .mw-comp-rules li + li { box-shadow: inset 0 1px 0 var(--hairline, var(--line)); }
  .mw-comp-rules strong { color: var(--ink); font-weight: var(--weight-control, 500); }
  .mw-comp-rules span { color: var(--ink-soft); }
  .mw-comp-levels { box-sizing: border-box; width: 100%; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 32px 48px; max-width: 880px; padding: 32px 40px; border-radius: var(--r-sheet, 14px); background: var(--paper); box-shadow: var(--sheet-shadow, var(--surface-shadow)); }
  .mw-comp-level { display: grid; gap: 12px; align-content: start; min-width: 0; }
  .mw-comp-level > p { display: grid; gap: 2px; margin: 0; font-size: 13px; }
  .mw-comp-level > p strong { color: var(--ink); font-weight: var(--weight-title, 600); }
  .mw-comp-level > p span { color: var(--muted); font-size: 12px; }
  .mw-comp-level__body { padding-inline-start: 28px; }
  .mw-comp-level__body > .mw-well { margin-inline-start: -28px; }
  .mw-comp-float { margin-inline-start: -28px; }
  .mw-comp-float .mw-menu { position: static; display: grid; width: 200px; }
  .mw-comp-budget { max-width: 760px; border-collapse: collapse; font-size: 13px; line-height: 22px; }
  .mw-comp-budget th, .mw-comp-budget td { padding: 9px 24px 9px 0; text-align: start; vertical-align: baseline; }
  .mw-comp-budget tr + tr { box-shadow: inset 0 1px 0 var(--hairline, var(--line)); }
  .mw-comp-budget th { color: var(--ink); font-weight: var(--weight-control, 500); white-space: nowrap; }
  .mw-comp-budget td:nth-child(2) { color: var(--ink); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .mw-comp-budget td:last-child { color: var(--ink-soft); }
  .mw-comp-note { margin: 12px 0 0; color: var(--muted); font-size: 12px; }
  @media (max-width: 560px) { .mw-comp-stage { padding: 24px 16px 24px 44px; } .mw-comp-was { padding: 16px; } .mw-comp-rules li { grid-template-columns: 20px minmax(0, 1fr); } .mw-comp-rules span { grid-column: 2; } }
`;
