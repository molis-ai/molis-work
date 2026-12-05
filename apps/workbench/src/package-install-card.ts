import { escapeHtml as escape, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The install sheet's markup (specs/plugin-builder-upgrade/spec.md §7.0, design in docs/design/studio-package-install): the one card
 * the shell draws outside a plugin page's frame (browser/plugin-frame/package-install.ts) when the page offers a signed package. What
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
  preview_id: string; kept_data_incompatible: boolean; plugin_id: string; name: string; version: string; from_version: string | null;
  runtime_scope: "home" | "project";
  publisher: { label: string; local: boolean };
  permissions: PackageInstallPermission[]; jobs: Array<{ reason: string }>;
  /** The package's own code reads and writes this computer's files or goes online by itself, and why (Manifest `local_access`, spec §3.4). */
  local_access?: { files: boolean; network: boolean; reason: string };
  /** An integration package's services the platform's request table does not have, each with the exact addresses its requests may reach
   * with the person's connected account, and in an upgrade the ones the installed version lacked (C7). */
  origins?: Array<{ title: string; origins: string[]; added?: string[] }>;
}

/**
 * Every row the sheet asks the person to agree to: the Manifest's permissions, then the package's own use of this computer's files and
 * network, one row each, under the plugin's own reason. Agreeing records those two as lasting, each one the person can turn off later.
 */
export function packageInstallRows(sheet: PackageInstallSheet): PackageInstallPermission[] {
  const local = sheet.local_access, row = (permission: string) => ({ permission, reason: local!.reason, meaning: null, fresh: false });
  return [...sheet.permissions, ...(local?.files ? [row("local:files")] : []), ...(local?.network ? [row("local:network")] : [])];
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

/** One exact address a tile lists, with the reason the package gives for it and whether this version is the first to reach it. */
export interface PackageInstallAddress { text: string; reason: string; fresh: boolean }
/**
 * One tile on the sheet. Every site the package reaches is one tile, "reach websites", listing each exact address (`network:<host>`), and
 * each service an integration reaches with the person's connected account is one tile listing its addresses (C7), so what is reached is
 * on the sheet, not only how many. `account` is that service's name.
 */
export interface PackageInstallTile { row: PackageInstallPermission; addresses?: PackageInstallAddress[]; account?: string }

/** The sheet's tiles, in the order of its rows: the sites gathered where the first one is asked, then each service's addresses. */
export function packageInstallTiles(sheet: PackageInstallSheet): PackageInstallTile[] {
  const tiles: PackageInstallTile[] = [];
  let sites: PackageInstallTile | undefined;
  for (const row of packageInstallRows(sheet)) {
    if (!row.permission.startsWith("network:")) { tiles.push({ row }); continue; }
    const address = { text: row.permission.slice("network:".length), reason: row.reason || row.meaning || "", fresh: row.fresh };
    if (sites) { sites.addresses!.push(address); sites.row = { ...sites.row, fresh: sites.row.fresh && row.fresh, reason: sites.row.reason || address.reason }; continue; }
    sites = { row: { ...row, reason: address.reason }, addresses: [address] };
    tiles.push(sites);
  }
  for (const service of sheet.origins ?? []) tiles.push({ row: { permission: "connections:origins", reason: "", meaning: null, fresh: false }, account: service.title,
    addresses: service.origins.map(origin => ({ text: origin, reason: "", fresh: Boolean(service.added?.includes(origin)) })) });
  return tiles;
}

/** A tile lists this many addresses; past it, the last line says how many more and opens them all in a popover: folded, never dropped. */
export const PACKAGE_INSTALL_ADDRESS_LINES = 3;
const addressLines = (tile: PackageInstallTile) => Math.min(tile.addresses?.length ?? 0, PACKAGE_INSTALL_ADDRESS_LINES);

const PART = "install-sheet__";
// Each folded address list opens its own popover; the counter keeps the ids apart when a page draws many sheets (the component board).
let addressPopovers = 0;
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
  if (row.permission === "connections:origins") return { icon: "link", tint: "blue", name: t("workbench.package-install-card.addresses-reached-with-your-account"), note: said };
  if (kind === "connections") return { icon: "link", tint: "blue", name: t("workbench.package-install-card.use-connected-accounts"), note: said };
  // Its own line, whoever built the package (总规范 §5.9 item 69): the program runs on this computer, started by the Host (C-06).
  if (row.permission === "terminal:run") return { icon: "terminal", tint: "amber", name: t("workbench.package-install-card.run-programs-on-your-computer"), note: said };
  // The package's own code, not a platform service, touches this computer (spec §3.4): each its own line, under the plugin's reason.
  if (row.permission === "local:files") return { icon: "folder", tint: "amber", name: t("workbench.package-install-card.use-files-on-your-computer"), note: said };
  if (row.permission === "local:network") return { icon: "globe", tint: "amber", tag: t("workbench.package-install-card.online"), name: t("workbench.package-install-card.go-online-on-its-own"), note: said };
  if (row.permission === "local-tools:read") return { icon: "search", tint: "plain", name: t("workbench.package-install-card.see-installed-tools"), note: said };
  if (kind === "model") return { icon: "sparkles", tint: "accent", name: t("workbench.package-install-card.use-your-model"), note: said };
  return { icon: "shield", tint: "plain", name: row.permission, note: said };
}

const TILE = { wide: 52, narrow: 48 }, STRIP = { wide: 28, narrow: 22 };
/** A tile with addresses: its name and note in a 36px row, then one 16px line per address (styles/package-install-area.ts `[data-addresses]`). */
const LISTED = { wide: 56, narrow: 52 }, ADDRESS = 16;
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
  const gap = wide ? 8 : 6, title = 18 + gap, head = wide ? 76 : sheet.from_version ? 98 : 70, foot = wide ? 60 : 96, pad = wide ? 20 : 12;
  const tiles = packageInstallTiles(sheet), strips = sheet.jobs.length ? 1 : 0;
  const tall = (tile: PackageInstallTile) => addressLines(tile) ? LISTED[size] + addressLines(tile) * ADDRESS : TILE[size];
  const body = tiles.length ? title + tiles.reduce((sum, tile) => sum + tall(tile), 0) + (tiles.length - 1) * gap + strips * (gap + STRIP[size]) : 0;
  const news = sheet.from_version && sheet.permissions.some(row => row.fresh) ? (wide ? 44 : 40) : 0;
  return Math.min(PACKAGE_INSTALL_HEIGHTS.max[size], 32 + head + news + 4 + body + pad - 4 + foot);
}

/** 同意后可以用 3 项权限 (one for each tile: the sites it reaches are one): the foot's one line, and 不需要额外权限 for a package that asks for none. */
export function packageInstallSummary(say: Say, view: PackageInstallView): string {
  const count = packageInstallTiles(view.sheet!).length;
  return count ? say("workbench.package-install-card.permission-count", { count }) : say("workbench.package-install-card.asks-for-nothing-extra");
}

const STEP_STATES = ["idle", "doing", "done", "failed"] as const;
/** The three steps (检查安装包 → 装进项目 → 启动), each with its ring: the 三步进度 part. */
export function packageInstallSteps(say: Say, sheet: PackageInstallSheet | null, at: number, state: "doing" | "done" | "failed"): string {
  const middle = !sheet ? say("workbench.package-install-card.install") : sheet.from_version ? say("workbench.package-install-card.switch-to-version", { version: sheet.version })
    : sheet.runtime_scope === "home" ? say("workbench.package-install-card.install-in-personal-space") : say("workbench.package-install-card.install-in-project");
  const names = [say("workbench.package-install-card.check-package"), middle, say("workbench.package-install-card.start")];
  return `<ol class="install-steps" aria-label="${escape(say("workbench.package-install-card.progress"))}">${names.map((name, index) => {
    const now = STEP_STATES[state === "done" || index < at ? 2 : index > at ? 0 : state === "failed" ? 3 : 1];
    return `<li data-state="${now}">${renderStateRing({ state: now, size: 16 })}<span>${escape(name)}</span></li>`;
  }).join("")}</ol>`;
}

/** A short fact with its icon: the 小标记 part. */
const chip = (name: string, text: string, tone = "") => `<span class="install-chip"${tone ? ` data-tone="${tone}"` : ""}>${icon(name)}<span>${escape(text)}</span></span>`;

/** The sheet's markup, one stage at a time. `owner` is the page's plugin as the shell lists it. */
export function packageInstallHtml(say: Say, owner: string, view: PackageInstallView): string {
  const t = say, sheet = view.sheet, upgrade = Boolean(sheet?.from_version);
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
    return result("ok", upgrade ? t("workbench.package-install-card.upgraded-to-version", { version: sheet.version }) : t("workbench.package-install-card.installed"),
      view.cleanupIncomplete ? t("workbench.package-install-card.cleanup-incomplete") : upgrade ? t("workbench.package-install-card.your-data-is-kept-carry-on") : sheet.runtime_scope === "home" ? t("workbench.package-install-card.open-it-from-any-project") : t("workbench.package-install-card.open-it-in-this-project"),
      `<div class="${PART}chips" data-center>${chips}</div>`,
      button("manage", t("workbench.package-install-card.see-in-settings")) + (view.openable ? button("open", t("workbench.package-install-card.open-name", name), "primary") : ""));
  }
  const versions = upgrade ? `<span class="${PART}ver">${escape(sheet.from_version!)}</span><span class="${PART}arrow" aria-hidden="true">${icon("arrow")}</span><span class="${PART}ver" data-new>${escape(sheet.version)}</span>`
    : `<span class="${PART}ver" data-new>${escape(sheet.version)}</span>`;
  const head = `<div class="${PART}head" data-chips="${upgrade ? 3 : 2}"><span class="${PART}app" aria-hidden="true">${icon("package")}</span><div class="${PART}id"><div class="${PART}name"><strong title="${escape(sheet.name)}">${escape(sheet.name)}</strong>${versions}</div>`
    + `<div class="${PART}chips">${chip("user", sheet.publisher.local ? t("workbench.package-install-card.made-by-you-this-computer") : t("workbench.package-install-card.from-publisher", { publisher: sheet.publisher.label }))}`
    + (sheet.runtime_scope === "home" ? chip("home", t("workbench.package-install-card.into-personal-space-all-projects")) : chip("folder", t("workbench.package-install-card.into-this-project")))
    + `${upgrade ? chip("check", t("workbench.package-install-card.data-kept"), "green") : ""}</div></div></div>`;
  const fresh = sheet.permissions.filter(row => row.fresh).length;
  const news = upgrade && fresh ? `<p class="${PART}news">${icon("plus")}<span>${escape(t("workbench.package-install-card.version-asks-count-more", { version: sheet.version, count: fresh }))}</span></p>` : "";
  const mark = (name: string, tint: string) => `<span class="install-tile__mark" data-tint="${tint}" aria-hidden="true">${icon(name)}</span>`;
  const isNew = escape(t("workbench.package-install-card.new"));
  // Each address on its own line in a monospaced face, the ones this version adds marked new; past the fold the last line counts the rest
  // and opens every address of the tile in a popover under that line (each with its own reason where it differs from the tile's), so the sheet
  // keeps its one-screen height and no address is dropped.
  const address = (one: PackageInstallAddress, mark: boolean) => `<li data-address${one.fresh && mark ? " data-address-new" : ""}><code title="${escape(one.reason ? `${one.text}\n${one.reason}` : one.text)}">${escape(one.text)}</code>`
    + `${one.fresh && mark ? `<em>${isNew}</em>` : ""}</li>`;
  const addresses = (tile: PackageInstallTile, name: string, note: string) => {
    const all = tile.addresses!, mark = tile.account !== undefined || !tile.row.fresh, folded = all.length > PACKAGE_INSTALL_ADDRESS_LINES;
    const shown = folded ? all.slice(0, PACKAGE_INSTALL_ADDRESS_LINES - 1) : all, rest = all.slice(shown.length), id = `install-addresses-${(addressPopovers += 1)}`;
    const listed = (one: PackageInstallAddress) => `<li data-address${one.fresh && mark ? " data-address-new" : ""}><code>${escape(one.text)}</code>${one.fresh && mark ? `<em>${isNew}</em>` : ""}`
      + `${one.reason && one.reason !== note ? `<small>${escape(one.reason)}</small>` : ""}</li>`;
    const more = folded ? `<li data-address-more><button type="button" popovertarget="${id}" aria-haspopup="dialog" style="anchor-name: --${id}">${escape(t("workbench.package-install-card.count-more-addresses", { count: rest.length }))}</button>`
      + `${mark && rest.some(one => one.fresh) ? `<em>${isNew}</em>` : ""}`
      + `<div class="mw-popover install-addresses" id="${id}" popover="auto" role="dialog" aria-label="${escape(name)}" style="position-anchor: --${id}"><strong>${escape(name)}</strong><ul>${all.map(listed).join("")}</ul></div></li>` : "";
    return `<ul class="install-tile__addresses" aria-label="${escape(all.map(one => one.text).join(", "))}">${shown.map(one => address(one, mark)).join("")}${more}</ul>`;
  };
  const tile = (entry: PackageInstallTile) => {
    const row = entry.row, w = words(t, sheet, row), note = entry.account ?? w.note, tags = (w.tag ? `<em class="install-tile__tag" data-tint="amber">${escape(w.tag)}</em>` : "")
      + (row.fresh ? `<em class="install-tile__tag" data-tint="accent">${isNew}</em>` : "");
    const copy = `${mark(w.icon, w.tint)}<span class="install-tile__copy"><strong><span title="${escape(w.name)}">${escape(w.name)}</span>${tags}</strong><span title="${escape(note)}">${escape(note)}</span></span>`;
    // A tile takes keyboard focus, so a cut name or note is shown whole by the shared tooltip there too (VUX-05).
    return `<li class="install-tile" tabindex="0"${entry.addresses ? ` data-addresses="${addressLines(entry)}"` : ""}>${copy}${entry.addresses ? addresses(entry, entry.account ?? w.name, note) : ""}</li>`;
  };
  const asked = packageInstallTiles(sheet);
  const strip = (name: string, text: string) => `<p class="${PART}strip">${icon(name)}<span title="${escape(text)}">${escape(text)}</span></p>`;
  const body = `<div class="${PART}grid" data-single>`
      + (asked.length ? `<section><h4>${escape(t("workbench.package-install-card.what-it-may-do"))}<span>${escape(t("workbench.package-install-card.switch-off-or-uninstall-anytime"))}</span></h4><ul class="${PART}tiles">${asked.map(entry => tile(entry)).join("")}</ul>`
        + (sheet.jobs.length ? strip("clock", sheet.jobs.length > 1 ? t("workbench.package-install-card.background-count-things-first", { count: sheet.jobs.length, first: sheet.jobs[0]!.reason }) : t("workbench.package-install-card.background-reason", { reason: sheet.jobs[0]!.reason })) : "") + "</section>" : "") + "</div>";
  const said = view.note ? `<span class="${PART}sum is-note" role="status">${escape(view.note)}</span>` : "";
  const foot = view.stage === "working" ? packageInstallSteps(t, sheet, view.step, "doing")
    : `${said || `<span class="${PART}sum" aria-live="polite" data-install-sum>${escape(packageInstallSummary(t, view))}</span>`}<span class="${PART}acts">${button("later", upgrade ? t("workbench.package-install-card.not-upgrading-now") : t("workbench.package-install-card.not-installing-now"), "ghost")}`
      + `${button("confirm", upgrade ? t("workbench.package-install-card.agree-and-upgrade") : t("workbench.package-install-card.agree-and-install"), "primary")}</span>`;
  return `${band}<div class="${PART}main" data-framed-scroll${view.stage === "working" ? ' aria-busy="true" inert' : ""}>${head}${news}${body}</div><footer class="${PART}foot" data-framed-area-foot>${foot}</footer>`;
}
