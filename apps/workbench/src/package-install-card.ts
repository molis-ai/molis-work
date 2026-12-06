import { escapeHtml as escape, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The install sheet's markup (specs/plugin-builder-upgrade/spec.md §7.0, design in docs/design/studio-package-install): the one card
 * the shell draws outside a plugin page's frame (browser/plugin-frame/package-install.ts) when the page offers a package. What
 * it shows is what the Host verified in that package (`POST /api/host/plugin-page-install`), never anything the page said. Keys are typed
 * only in the connection card (S-57), never on this sheet. Agreeing grants every permission the sheet lists (install means grant, user decision 2026-11-28). One screen: the height follows what the package asks (`packageInstallHeight`),
 * every line is one line, and only a package asking for more than a screen holds makes the middle scroll.
 */

export type PackageInstallStage = "loading" | "review" | "discard" | "working" | "done" | "failed" | "line";
type Say = (text: string, values?: Record<string, string | number>) => string;

/** One permission the package asks for, as the Host's sheet route answers it. */
export interface PackageInstallPermission { permission: string; reason: string; meaning: string | null; fresh: boolean }
/** The Host's answer for one package (`PageInstallView`, apps/local-host/src/plugin-page-install-http.ts). */
export interface PackageInstallSheet {
  preview_id: string; kept_data_incompatible: boolean; plugin_id: string; name: string; version: string; from_version: string | null; replacing_author?: string;
  /** An earlier uninstall of this UUID left kept data or agreements in force that this other content takes over. */
  takes_over_uninstalled?: { data_kept: boolean; agreements_kept: boolean };
  /** The same bytes are installed in another space: confirming adds it here and asks for nothing again. */
  installed_elsewhere?: true;
  runtime_scope: "home" | "project";
  publisher: { label: string };
  already_installed: boolean;
  permissions: PackageInstallPermission[]; jobs: Array<{ reason: string }>;
}
/** What the markup reads. */
export interface PackageInstallView {
  stage: PackageInstallStage; sheet: PackageInstallSheet | null;
  /** Installing: the step under way. Failed: the step it stopped at (0 the package, 1 installing, 2 starting). */
  step: number;
  note: string; busy: boolean; answered: boolean; line?: string;
  /** Why it was not installed, in the Host's own words. */
  failure?: string;
  cleanupIncomplete?: boolean;
  /** The installed plugin has a place to open. */
  openable?: boolean;
}

const PART = "install-sheet__";
const icon = (name: string) => `<svg aria-hidden="true"><use href="#icon-${name}"></use></svg>`;

/** How a permission reads: the platform's own name for its kind, and under it what this package says or what it is held to. */
function words(t: Say, sheet: PackageInstallSheet, row: PackageInstallPermission): { icon: string; tint: string; name: string; note: string; tag?: string } {
  const kind = row.permission.slice(0, row.permission.indexOf(":") >= 0 ? row.permission.indexOf(":") : row.permission.length), said = row.reason || row.meaning || "";
  if (kind === "storage") return { icon: "database", tint: "blue", name: t("workbench.package-install-card.keep-its-own-data"),
    note: sheet.runtime_scope === "home" ? t("workbench.package-install-card.one-copy-for-all-projects") : t("workbench.package-install-card.stays-in-this-project") };
  if (kind === "network") return { icon: "globe", tint: "amber", tag: t("workbench.package-install-card.online"), name: t("workbench.package-install-card.reach-websites"), note: said };
  // Agreeing lets it read any public web page, with no list of sites (user decision 2026-12-03): the sheet says so plainly.
  if (row.permission === "materials:fetch") return { icon: "globe", tint: "amber", tag: t("workbench.package-install-card.online"),
    name: t("workbench.package-install-card.read-public-pages"), note: said };
  // The key itself is typed only in the connection card (S-57); the plugin uses it there, never reads it.
  if (kind === "secret") return { icon: "key", tint: "amber", name: t("workbench.package-install-card.use-keys-you-save"),
    note: t("workbench.package-install-card.uses-key-saved-in-connection-card") };
  if (kind === "capabilities") return { icon: "target", tint: "green", name: t("workbench.package-install-card.use-other-plugins"), note: said };
  if (kind === "background") return { icon: "clock", tint: "plain", name: t("workbench.package-install-card.work-in-background"), note: said };
  if (kind === "connections") return { icon: "link", tint: "blue", name: t("workbench.package-install-card.use-connected-accounts"), note: said };
  if (kind === "model") return { icon: "sparkles", tint: "accent", name: t("workbench.package-install-card.use-your-model"), note: said };
  return { icon: "shield", tint: "plain", name: row.permission, note: said };
}

const TILE = { wide: 52, narrow: 48 }, STRIP = { wide: 28, narrow: 22 };
/** The folded line, and the tallest the sheet grows before its middle scrolls. */
export const PACKAGE_INSTALL_HEIGHTS = { line: 48, loading: 168, max: { wide: 580, narrow: 640 } } as const;

/**
 * The sheet's height at a width: fixed for a result, and for the sheet itself what its rows add up to (styles/package-install-area.ts
 * holds every part at the height counted here), so nothing scrolls until a package asks for more than the cap holds.
 */
export function packageInstallHeight(view: PackageInstallView, width: number): number {
  const wide = width >= 480, size = wide ? "wide" : "narrow", sheet = view.sheet;
  if (view.stage === "line") return PACKAGE_INSTALL_HEIGHTS.line;
  if (view.stage === "loading" || !sheet) return view.stage === "failed" ? (wide ? 344 : 388) : PACKAGE_INSTALL_HEIGHTS.loading;
  if (view.stage === "done") return wide ? 322 : 364;
  if (view.stage === "discard") return wide ? 322 : 372;
  if (view.stage === "failed") return wide ? 344 : 388;
  const gap = wide ? 8 : 6, title = 18 + gap, head = wide ? 76 : 70, foot = wide ? 60 : 96, pad = wide ? 20 : 12;
  const rows = (count: number, strips = 0) => count ? title + count * TILE[size] + (count - 1) * gap + strips * (gap + STRIP[size]) : 0;
  if (sheet.installed_elsewhere) return Math.min(PACKAGE_INSTALL_HEIGHTS.max[size], 32 + head + (wide ? 44 : 58) + pad + foot);
  const body = rows(sheet.permissions.length, sheet.jobs.length ? 1 : 0);
  const news = sheet.from_version !== null && sheet.permissions.some(row => row.fresh) ? (wide ? 44 : 40) : 0;
  // The handover and uninstall lines wrap independently: at the narrow step the longest language (English, Japanese) takes three and four.
  // Leave a separate line for a changed author.
  const author = sheet.replacing_author === undefined ? 0 : wide ? 1 : 2, left = sheet.takes_over_uninstalled;
  const replacement = sheet.from_version !== null ? ((wide ? 4 : 7) + author) * 18 + gap
    : left ? ((left.data_kept ? (wide ? 2 : 3) : 0) + (left.agreements_kept ? (wide ? 2 : 3) : 0) + author) * 18 + gap : 0;
  return Math.min(PACKAGE_INSTALL_HEIGHTS.max[size], 32 + head + news + replacement + body + pad + foot);
}

/** 同意后可以用 3 项权限: the foot's one line, and 不需要额外权限 for a package that asks for none. */
export function packageInstallSummary(say: Say, view: PackageInstallView): string {
  const count = view.sheet!.permissions.length;
  return count ? say("workbench.package-install-card.permission-count", { count }) : say("workbench.package-install-card.asks-for-nothing-extra");
}

const STEP_STATES = ["idle", "doing", "done", "failed"] as const;
/** The three steps (检查安装包 → 装进项目 → 启动), each with its ring: the 三步进度 part. */
export function packageInstallSteps(say: Say, sheet: PackageInstallSheet | null, at: number, state: "doing" | "done" | "failed"): string {
  const middle = !sheet ? say("workbench.package-install-card.install") : sheet.from_version !== null ? (sheet.version ? say("workbench.package-install-card.switch-to-version", { version: sheet.version }) : say("workbench.settings-plugins.replace-content"))
    : sheet.runtime_scope === "home" ? say("workbench.package-install-card.install-in-personal-space") : say("workbench.package-install-card.install-in-project");
  const names = [say("workbench.package-install-card.check-package"), middle, say("workbench.package-install-card.start")];
  return `<ol class="install-steps" aria-label="${escape(say("workbench.package-install-card.progress"))}">${names.map((name, index) => {
    const now = STEP_STATES[state === "done" || index < at ? 2 : index > at ? 0 : state === "failed" ? 3 : 1];
    return `<li data-state="${now}">${renderStateRing({ state: now, size: 16 })}<span>${escape(name)}</span></li>`;
  }).join("")}</ol>`;
}

/** A short fact with its icon: the 小标记 part. */
const chip = (name: string, text: string) => `<span class="install-chip">${icon(name)}<span>${escape(text)}</span></span>`;

/** The sheet's markup, one stage at a time. `owner` is the page's plugin as the shell lists it. */
export function packageInstallHtml(say: Say, owner: string, view: PackageInstallView): string {
  const t = say, sheet = view.sheet, upgrade = !!sheet && sheet.from_version !== null;
  const button = (name: string, label: string, variant = "secondary") => `<button type="button" class="mw-btn mw-btn--md mw-btn--${variant}" data-slot="button" data-framed-control="${name}">${escape(label)}</button>`;
  if (view.stage === "line") return `<div class="${PART}line" data-framed-area-head data-framed-area-foot><p role="status" tabindex="-1">${escape(view.line ?? "")}</p></div>`;
  const band = `<header class="${PART}band" data-framed-area-head><span class="${PART}by">${icon("shield")}<strong>${escape(t("workbench.package-install-card.molis-work-install-confirmation"))}</strong></span>`
    + `<span class="${PART}guard" title="${escape(owner)}">${escape(t("workbench.package-install-card.owner-cant-change-this-part", { owner }))}</span></header>`;
  const note = `<p class="${PART}note" role="status">${escape(view.note)}</p>`;
  // A result takes the sheet's own place: a ring, one heading, one or two lines, and at most two buttons.
  const result = (tone: "ok" | "bad" | "warn", title: string, text: string, more: string, acts: string) =>
    `${band}<div class="${PART}result" data-tone="${tone}"${tone === "bad" ? ' role="alert"' : ""} tabindex="-1" data-install-focus><span class="${PART}ring">${tone === "warn" ? icon("lock") : renderStateRing({ state: tone === "ok" ? "done" : "failed", size: 44 })}</span>`
    + `<h3>${escape(title)}</h3><p>${escape(text)}</p>${more}${note}<div class="${PART}acts" data-framed-area-foot>${acts}</div></div>`;
  if (view.stage === "loading" || !sheet) {
    if (view.stage !== "failed") return `${band}<div class="${PART}result" data-tone="wait" data-framed-area-foot><span class="${PART}ring">${renderStateRing({ state: "doing", size: 44 })}</span><p role="status">${escape(t("workbench.package-install-card.checking-the-package"))}</p></div>`;
    return result("bad", t("workbench.package-install-card.not-installed"), view.failure || t("workbench.package-install-card.nothing-installed-no-data-changed"), packageInstallSteps(t, null, 0, "failed"), button("dismiss", t("workbench.package-install-card.got-it")));
  }
  const name = { name: sheet.name };
  if (view.stage === "discard") return result("warn", t("workbench.package-install-card.cannot-read-kept-data"), t("workbench.package-install-card.discard-consequence", { name: sheet.name, version: sheet.version }), "",
    button("later", t("workbench.package-install-card.not-installing-now")) + button("discard", t("workbench.package-install-card.discard-and-install"), "danger"));
  if (view.stage === "failed") return result("bad", upgrade ? t("workbench.package-install-card.not-upgraded") : t("workbench.package-install-card.not-installed"),
    view.failure || t("workbench.package-install-card.nothing-installed-no-data-changed"), packageInstallSteps(t, sheet, view.step, "failed"),
    button("dismiss", t("workbench.package-install-card.got-it")) + button("retry", t("workbench.package-install-card.try-again"), "primary"));
  if (view.stage === "done") {
    const chips = chip("shield", packageInstallSummary(t, view));
    return result("ok", upgrade && sheet.version ? t("workbench.package-install-card.upgraded-to-version", { version: sheet.version }) : t("workbench.package-install-card.installed"),
      view.cleanupIncomplete ? t("workbench.package-install-card.cleanup-incomplete") : upgrade ? t("workbench.package-install-card.your-data-is-kept-carry-on") : sheet.runtime_scope === "home" ? t("workbench.package-install-card.open-it-from-any-project") : t("workbench.package-install-card.open-it-in-this-project"),
      `<div class="${PART}chips" data-center>${chips}</div>`,
      button("manage", t("workbench.package-install-card.see-in-settings")) + (view.openable ? button("open", t("workbench.package-install-card.open-name", name), "primary") : ""));
  }
  const versions = !sheet.version ? "" : upgrade && sheet.from_version && sheet.from_version !== sheet.version ? `<span class="${PART}ver">${escape(sheet.from_version!)}</span><span class="${PART}arrow" aria-hidden="true">${icon("arrow")}</span><span class="${PART}ver" data-new>${escape(sheet.version)}</span>`
    : `<span class="${PART}ver" data-new>${escape(sheet.version)}</span>`;
  const head = `<div class="${PART}head"><span class="${PART}app" aria-hidden="true">${icon("package")}</span><div class="${PART}id"><div class="${PART}name"><strong title="${escape(sheet.name)}">${escape(sheet.name)}</strong>${versions}</div>`
    + `<div class="${PART}chips">${chip("user", t("workbench.package-install-card.from-publisher", { publisher: sheet.publisher.label }))}`
    + (sheet.runtime_scope === "home" ? chip("home", t("workbench.package-install-card.into-personal-space-all-projects")) : chip("folder", t("workbench.package-install-card.into-this-project")))
    + "</div></div></div>";
  const author = sheet.replacing_author === undefined ? "" : `<p>${escape(t("workbench.settings-plugins.author-change", { previous: sheet.replacing_author, current: sheet.publisher.label }))}</p>`;
  const left = sheet.takes_over_uninstalled;
  const replacement = upgrade ? `<div class="${PART}replacement">${author}`
    + `<p>${escape(t("workbench.settings-plugins.replacement-access"))}</p><p>${escape(t("workbench.settings-plugins.uninstall-first"))}</p></div>`
    : left ? `<div class="${PART}replacement">${author}`
      + (left.data_kept ? `<p>${escape(t("workbench.settings-plugins.takes-over-kept-data"))}</p>` : "")
      + (left.agreements_kept ? `<p>${escape(t("workbench.settings-plugins.takes-over-agreements"))}</p>` : "") + "</div>" : "";
  const fresh = sheet.permissions.filter(row => row.fresh).length;
  const news = upgrade && fresh ? `<p class="${PART}news">${icon("plus")}<span>${escape(t("workbench.package-install-card.version-asks-count-more", { version: sheet.version || sheet.name, count: fresh }))}</span></p>` : "";
  const mark = (name: string, tint: string) => `<span class="install-tile__mark" data-tint="${tint}" aria-hidden="true">${icon(name)}</span>`;
  const tile = (row: PackageInstallPermission) => {
    const w = words(t, sheet, row), tags = (w.tag ? `<em class="install-tile__tag" data-tint="amber">${escape(w.tag)}</em>` : "")
      + (row.fresh ? `<em class="install-tile__tag" data-tint="accent">${escape(t("workbench.package-install-card.new"))}</em>` : "");
    const copy = `${mark(w.icon, w.tint)}<span class="install-tile__copy"><strong><span title="${escape(w.name)}">${escape(w.name)}</span>${tags}</strong><span title="${escape(w.note)}">${escape(w.note)}</span></span>`;
    // A tile takes keyboard focus, so a cut name or note is shown whole by the shared tooltip there too (VUX-05).
    return `<li class="install-tile" tabindex="0">${copy}</li>`;
  };
  const strip = (name: string, text: string) => `<p class="${PART}strip">${icon(name)}<span title="${escape(text)}">${escape(text)}</span></p>`;
  const body = `<div class="${PART}grid" data-single>`
      + (sheet.permissions.length ? `<section><h4>${escape(t("workbench.package-install-card.what-it-may-do"))}<span>${escape(t("workbench.package-install-card.switch-off-or-uninstall-anytime"))}</span></h4><ul class="${PART}tiles">${sheet.permissions.map(row => tile(row)).join("")}</ul>`
        + (sheet.jobs.length ? strip("clock", sheet.jobs.length > 1 ? t("workbench.package-install-card.background-count-things-first", { count: sheet.jobs.length, first: sheet.jobs[0]!.reason }) : t("workbench.package-install-card.background-reason", { reason: sheet.jobs[0]!.reason })) : "") + "</section>" : "") + "</div>";
  if (sheet.installed_elsewhere && view.stage !== "working") {
    // The same bytes are installed in another space: the person agreed to them once, so nothing is asked again; one press adds it here.
    const joined = `<p class="${PART}news">${icon("check")}<span>${escape(t("workbench.package-install-card.already-installed-join"))}</span></p>`;
    const acts = `<span class="${PART}acts">${button("later", t("workbench.package-install-card.not-installing-now"), "ghost")}${button("confirm", t("workbench.package-install-card.add-to-project"), "primary")}</span>`;
    return `${band}<div class="${PART}main" data-framed-scroll>${head}${joined}</div><footer class="${PART}foot" data-framed-area-foot>${view.note ? `<span class="${PART}sum is-note" role="status">${escape(view.note)}</span>` : ""}${acts}</footer>`;
  }
  const said = view.note ? `<span class="${PART}sum is-note" role="status">${escape(view.note)}</span>` : "";
  const foot = view.stage === "working" ? packageInstallSteps(t, sheet, view.step, "doing")
    : `${said || `<span class="${PART}sum" aria-live="polite" data-install-sum>${escape(packageInstallSummary(t, view))}</span>`}<span class="${PART}acts">${button("later", upgrade ? t("workbench.package-install-card.not-upgrading-now") : t("workbench.package-install-card.not-installing-now"), "ghost")}`
      + `${button("confirm", upgrade ? t("workbench.package-install-card.agree-and-upgrade") : t("workbench.package-install-card.agree-and-install"), "primary")}</span>`;
  return `${band}<div class="${PART}main" data-framed-scroll${view.stage === "working" ? ' aria-busy="true" inert' : ""}>${head}${replacement}${news}${body}</div><footer class="${PART}foot" data-framed-area-foot>${foot}</footer>`;
}
