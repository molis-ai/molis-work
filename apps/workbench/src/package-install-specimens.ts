import { t as uiText, escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { packageInstallHeight, packageInstallHtml, type PackageInstallPermission, type PackageInstallSheet, type PackageInstallView } from "./package-install-card.js";
import { PACKAGE_INSTALL_AREA_STYLES } from "./styles/package-install-area.js";

/**
 * The component board's 原处的安装单 · 平台区域版 (specs/plugin-builder-upgrade/spec.md §7.0; design in docs/design/studio-package-install):
 * the sheet the shell draws outside a plugin page's frame when the page offers a package, in every stage, at 720px, 560px and
 * the narrow step (375px). Drawn with the sheet's own markup (`packageInstallHtml`) at the height
 * the shell gives it (`packageInstallHeight`), so the specimens are what a page shows. Four board parts are new with it: the sheet, the
 * permission tile, the chip and the three steps. The plugin, its publisher and its reasons are sample data; nothing is installed.
 */
type Say = (text: string, values?: Record<string, string | number>) => string;

const row = (permission: string, reason: string, more: Partial<PackageInstallPermission> = {}): PackageInstallPermission =>
  ({ permission, reason, fresh: false, ...more });

function sample(more: Partial<PackageInstallSheet> = {}): PackageInstallSheet {
  const s = uiText.text;
  return { preview_id: "specimen", already_installed: false, kept_data_incompatible: false, plugin_id: "ac5bc63a-9ccd-4c70-a340-730fbb917e5a", name: s("workbench.package-install-specimens.meeting-check-in"), version: "1.0.0", from_version: null,
    runtime_scope: "project", publisher: { label: "molis-samples" },
    permissions: [row("storage:private", ""), row("network:calendar.example.com", "")],
    jobs: [{ reason: s("workbench.package-install-specimens.monday-reminder-to-import-the-list") }], ...more };
}

const view = (stage: PackageInstallView["stage"], sheet: PackageInstallSheet | null, more: Partial<PackageInstallView> = {}): PackageInstallView =>
  ({ stage, sheet, step: 1, note: "", busy: false, answered: false, ...more });

/** One sheet as the shell holds it: a fixed width, the height that width and its rows get, the sheet's markup inside. */
function card(readText: Say, entry: PackageInstallView, width: number): string {
  return `<div class="mw-platform-area install-sheet" data-install-sheet-specimen="${entry.stage}"${entry.sheet?.origins ? " data-specimen-addresses" : ""} data-stage="${entry.stage}" style="width:${width}px;height:${packageInstallHeight(entry, width)}px">${packageInstallHtml(readText, uiText.text("workbench.package-install-specimens.plugin-studio"), entry)}</div>`;
}

const figure = (caption: string, body: string) => `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption><div class="mw-is-board__stage">${body}</div></figure>`;

/** The section the board places after 原处的连接卡. */
export function renderPackageInstallSection(readText: Say): string {
  const s = uiText.text, first = sample();
  const upgrade = sample({ version: "1.1.0", from_version: "1.0.0", replacing_author: "Calendar Studio", permissions: [row("storage:private", ""), row("network:calendar.example.com", ""),
    row("model:invoke", s("workbench.package-install-specimens.group-absence-reasons"), { fresh: true })] });
  // The most a package asks for that a sheet shows today: its own data, a site with its reason, any public page, a saved key, the model.
  const most = sample({ permissions: [row("storage:private", ""), row("network:calendar.example.com", s("workbench.package-install-specimens.read-meetings-in-your-calendar")),
    row("materials:fetch", s("workbench.package-install-specimens.open-agenda-pages")), row("secret:calendar-token", ""),
    row("model:invoke", s("workbench.package-install-specimens.group-absence-reasons"))] });
  // An upgrade that reaches thirteen sites, folded on the tile's last line and opened whole from it, and one service with the person's
  // account, one address of it new.
  const sites = sample({ version: "1.1.0", from_version: "1.0.0", jobs: [], permissions: [row("storage:private", ""),
    ...["calendar.example.com", "api.calendar.example.com", "uploads.calendar.example.com", "status.calendar.example.com", "example-cdn.net",
      "auth.calendar.example.com", "rooms.calendar.example.com", "people.example.com", "files.example.com", "maps.example.com",
      "translate.example.com", "events.example.org", "hooks.example.org"]
      .map(host => row(`network:${host}`, s("workbench.package-install-specimens.read-meetings-in-your-calendar")))],
    origins: [{ title: s("workbench.package-install-specimens.meeting-check-in"), origins: ["https://mail.example.com", "https://files.example.com"], added: ["https://files.example.com"] }] });
  const nothing = sample({ permissions: [], jobs: [] });
  // A package from someone else (its author is the package's own words, after the chips) with a permission of its own (「它说：」).
  const home = sample({ runtime_scope: "home", publisher: { label: s("workbench.package-install-specimens.molis-samples") },
    permissions: [row("storage:private", ""), row("meetings:write", s("workbench.package-install-specimens.save-check-ins-to-meeting-notes"))] });
  // Nothing of this UUID installed, but an earlier uninstall kept its data and agreements: other content takes them over.
  const leftBehind = sample({ replacing_author: "Calendar Studio", takes_over_uninstalled: { data_kept: true, agreements_kept: true }, permissions: [row("storage:private", "")] });
  const elsewhere = sample({ installed_elsewhere: true, permissions: [row("storage:private", "")] });
  const stages: Array<[string, PackageInstallView, number[]]> = [
    [s("workbench.package-install-specimens.first-install-into-the-project"), view("review", first), [720, 560, 375]],
    [s("workbench.package-install-specimens.upgrade-one-more-permission-asked"), view("review", upgrade), [720, 375]],
    [s("workbench.package-install-specimens.into-the-personal-space"), view("review", home), [720, 375]],
    [s("workbench.package-install-specimens.takes-over-uninstalled"), view("review", leftBehind), [720, 375]],
    [s("workbench.package-install-specimens.already-installed-elsewhere"), view("review", elsewhere), [720, 375]],
    [s("workbench.package-install-specimens.asks-for-the-most"), view("review", most), [720, 375]],
    [s("workbench.package-install-specimens.reaches-sites-and-an-account"), view("review", sites), [720, 375]],
    [s("workbench.package-install-specimens.asks-for-nothing"), view("review", nothing), [720, 375]],
    [s("workbench.package-install-specimens.installing-three-steps"), view("working", first, { busy: true }), [720, 375]],
    [s("workbench.package-install-card.cannot-read-kept-data"), view("discard", sample({ kept_data_incompatible: true })), [720, 375]],
    [s("workbench.package-install-specimens.installed"), view("done", first, { answered: true, openable: true }), [720, 375]],
    [s("workbench.package-install-specimens.not-installed-where-it-stopped"), view("failed", first, { step: 2, failure: s("workbench.package-install-specimens.the-plugin-would-not-start") }), [720, 375]],
  ];
  const small = card(readText, view("loading", null), 560) + card(readText, view("line", first, { answered: true, line: s("workbench.package-install-specimens.kept-for-later-line") }), 560);
  return `<section class="mw-catalog__section" id="install-sheet" data-primitive="install-sheet"><h2>${escapeHtml(s("workbench.package-install-specimens.install-sheet-in-place-platform-area"))}</h2>
    <div class="mw-catalog__specimens">
      ${stages.map(([caption, entry, widths]) => figure(caption, widths.map(width => card(readText, entry, width)).join(""))).join("\n      ")}
      ${figure(s("workbench.package-install-specimens.checking-the-package-folded-into-one-line"), small)}
    </div>
  </section>`;
}

/** The board's layout for the section; the sheet's own styles are the shell's. */
export const PACKAGE_INSTALL_SECTION_STYLES = PACKAGE_INSTALL_AREA_STYLES
  + `.mw-is-board__stage{display:flex;flex-wrap:wrap;align-items:flex-start;gap:16px;max-width:100%;overflow-x:auto;padding:16px;border-radius:var(--r-card);background:var(--desk);box-shadow:inset 0 0 0 1px var(--line)}`
  + `.mw-is-board__stage>.mw-platform-area{flex:none}`;
