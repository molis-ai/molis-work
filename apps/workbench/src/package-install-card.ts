import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ClosedPluginPermission, PluginArtifactReadView, PluginEarlierKept, PluginInstallDetails, PluginInUseBy } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { blocksInstall, installDetails } from "./install-details.js";
import { format, listArg, t as uiText, escapeHtml as escape, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PERMISSION_WORDS, permissionWords, seesWorkKey } from "./permission-words.js";
import { agreedEverywhere, earlierLines, inUseWords, leftIn, type ReplaceFacts, type ReplaceLine, replaceLines, replaceLinesHeight, replaceLinesHtml, replaceNote, stopLines, talkOf, textRows } from "./replace-details.js";

/**
 * The install sheet's markup (specs/plugin-builder-upgrade/spec.md §7.0, design in docs/design/studio-package-install): the one card
 * the shell draws outside a plugin page's frame (browser/plugin-frame/package-install.ts) when the page offers a package. What
 * it shows is what the Host verified in that package (`POST /api/host/plugin-page-install`), never anything the page said. Keys are typed
 * only in the connection card (S-57), never on this sheet. Agreeing grants every permission the sheet lists (install means grant, user decision 2026-11-28). One screen: the height follows what the package asks (`packageInstallHeight`),
 * every line is one line, and only a package asking for more than a screen holds makes the middle scroll.
 */

export type PackageInstallStage = "keep" | "earlier" | "waiting" | "loading" | "review" | "working" | "done" | "failed" | "line";
type Say = (text: string, values?: Record<string, string | number>) => string;

/** One permission the package asks for, as the Host's sheet route answers it. */
export interface PackageInstallPermission { permission: string; reason: string; fresh: boolean; closed?: ClosedPluginPermission }
/** The Host's answer for one package (`PageInstallView`, apps/local-host/src/plugin-page-install-http.ts). */
export interface PackageInstallSheet extends PluginInstallDetails, Pick<ReplaceFacts, "effects" | "goes_back" | "tried" | "copied"> {
  project_id?: string;
  preview_id: string; plugin_id: string; name: string;
  /** Other content of this UUID is installed: confirming replaces it. */
  replacing: boolean; replacing_author?: string;
  /** An earlier uninstall of this UUID left kept data or agreements in force that this other content takes over. */
  takes_over_uninstalled?: { data_kept: boolean; agreements_kept: boolean };
  /** The same bytes are installed in another space: confirming adds it here, and agrees to what nobody has agreed to here yet (`asks_here`). */
  installed_elsewhere?: true;
  asks_here?: readonly string[];
  runtime_scope: "home" | "project";
  publisher: { label: string };
  already_installed: boolean;
  /** It is in place here and does not start. */
  stopped?: true;
  artifact_reads?: readonly PluginArtifactReadView[];
  permissions: PackageInstallPermission[]; jobs: Array<{ reason: string; fresh?: true }>;
  /** The package's own code reads and writes this computer's files or goes online by itself, and why (Manifest `local_access`, spec §3.4). */
  local_access?: { files: boolean; network: boolean; reason: string };
  /** The categories of the person's memories its AI asks to read, each with its reason (Manifest `memory.reads`). What it brings is only a starting point, shown in the settings. */
  memory?: { reads: Array<{ from: string; category: string; reason: string }>; /** The cards its prompts go by (`memory_cards`), whether or not it has an AI. */ goes_by: Array<{ card: string; reason: string }> };
  /** An integration package's services the platform's request table does not have, each with the exact addresses its requests may reach
   * with the person's connected account, and in a replacement the ones the installed content lacked (C7). */
  origins?: Array<{ title: string; origins: string[]; added?: string[] }>;
  auth_pins?: Array<{ title: string; method: string; addresses: string[]; added?: string[] }>;
  /** The Agent prompts the package brings, by title with the opening of each body, and in an upgrade each one's change (the settings sheet's
   * 带来的角色说明). Publisher text. */
  agent_prompts?: Array<{ prompt_id: string; title: string; excerpt: string; body?: string; change?: "added" | "body_changed" | "removed" }>;
  /** The Skills it brings, which AI may use by itself once installed, and in an upgrade each one's change. Publisher text. */
  skills?: Array<{ skill_id: string; name: string; description: string; runs_scripts: boolean; change?: "added" | "body_changed" | "resources_changed" | "removed" }>;
  /** The capabilities it needs that the project does not offer now, with the plugin that would when it is on. */
  requires?: Array<{ capability_id: string; reason: string; provider?: string }>;
  /** The other plugins agreeing turns on in this project with it, by name. */
  turns_on?: readonly string[];
  /** Parallel plugin UUIDs for `turns_on`, so UI surfaces deduplicate companions by UUID rather than display name. */
  turns_on_ids?: readonly string[];
  /** Present when the package declares `supersedes` (S14): predecessor whose data this package may read once installed. */
  predecessor?: { plugin_id: string; name: string | null; can_inherit_grants: boolean };
  /** What the person had turned off for this plugin: agreeing turns it on again, so each one is marked. */
  closed_permissions?: readonly ClosedPluginPermission[];
  /** What agreeing does to a trial: starts one, carries it on (`renews`: later versions come by themselves), or ends the one that stands. */
  trial?: { state: "starts" | "goes_on"; renews: boolean } | { state: "ends" };
  /** The Host found it to be a draft of the person's own. Nothing else says that they made it, least of all the page that hands it over. */
  own_work?: true;
}

/** What the sheet says of a trial (`trialNoteOf`). */
const TRIAL_NOTES = { renews: "workbench.package-install-card.trial-renews", ends: "workbench.package-install-card.trial-ends" } as const;
/** The first sheet of a trial names what agreeing starts; a later one is a replacement like any other. */
const startsTrial = (sheet: PackageInstallSheet): boolean => sheet.trial?.state === "starts";
/** The next version from the same maker: nothing of the person's passes to anyone else, so the sheet does not warn of it. */
const isNextOfTrial = (sheet: PackageInstallSheet): boolean => sheet.trial?.state === "goes_on" && sheet.replacing_author === undefined;
const trialNoteOf = ({ trial }: PackageInstallSheet): keyof typeof TRIAL_NOTES | undefined =>
  !trial ? undefined : trial.state === "ends" ? "ends" : trial.renews ? "renews" : undefined;

/** Nothing of it is installed, and the draft was tried on the data that was kept: why it cannot go in over that. */
const putBackStops = (sheet: PackageInstallSheet): ReplaceLine[] => sheet.replacing ? [] : stopLines(sheet);
/**
 * A version of the person's own in the place of their plugin, or the one they go back to, by the same author: nothing of theirs passes to anyone, so the
 * sheet says what changes instead (S-package-install-sheet). What they agreed to already stands under one line that opens to all of it.
 */
const isUpdate = (sheet: PackageInstallSheet): boolean => sheet.replacing && sheet.replacing_author === undefined && (sheet.own_work === true || sheet.goes_back !== undefined);

/**
 * Every row the sheet asks the person to agree to: the Manifest's permissions, then the package's own use of this computer's files and
 * network, the memories its AI asks to read and the cards its prompts go by, one row each, under the plugin's own reason. Agreeing records those two as lasting, each one the person can turn off later.
 */
export function packageInstallRows(sheet: PackageInstallSheet): PackageInstallPermission[] {
  const local = sheet.local_access, more = sheet.effects?.more, row = (permission: string, fresh: true | undefined) => ({ permission, reason: local!.reason, fresh: fresh === true });
  const memories = (sheet.memory?.reads ?? []).map((read, at) => ({ permission: "memory:cards", reason: uiText("workbench.settings-plugins.memory-reads-why", { from: read.from, category: read.category, reason: read.reason }), fresh: more?.reads.includes(at) === true }));
  const cards = (sheet.memory?.goes_by ?? []).map((one, at) => ({ permission: "memory:goes-by", reason: uiText("workbench.settings-plugins.memory-goes-by-why", { card: one.card, reason: one.reason }), fresh: more?.goes_by.includes(at) === true }));
  return [...sheet.permissions, ...(local?.files ? [row("local:files", more?.files)] : []), ...(local?.network ? [row("local:network", more?.network)] : []), ...memories, ...cards].map(item => {
    const closed = sheet.closed_permissions?.find(one => one.permission === item.permission);
    return closed ? { ...item, closed } : item;
  });
}
/** What the markup reads. */
export interface PackageInstallView {
  stage: PackageInstallStage; sheet: PackageInstallSheet | null;
  /** Installing: the step under way. Failed: the step it stopped at (0 the package, 1 installing, 2 starting). */
  step: number;
  note: string; busy: boolean; answered: boolean; line?: string;
  /** Why it was not installed, in the Host's own words. */
  failure?: string;
  canChangeSpace?: boolean;
  /** The installed plugin has a place to open. */
  openable?: boolean;
  /** What the person is trying and may keep (`stage: "keep"`). */
  kept?: { readonly name: string; /** The projects that have it again then, and what is in them from before is nothing it starts on. */ readonly shut_out?: readonly string[] };
  /** The plugin on trial that is to be kept, by its UUID: nothing is installed then. */
  readonly keep?: string;
  /** The installed plugin whose version before is shown (`stage: "earlier"`), by its UUID. */
  readonly earlier?: string;
  /** What is kept of the version before: what the person goes back to or clears, and, once a version is in, what came along. */
  readonly before?: { readonly name: string; readonly kept: PluginEarlierKept };
  /** They are asked whether the old copy is to go for good. */
  readonly clearing?: boolean;
  /** The version is in place and does not start (`stage: "failed"`): nothing was refused. */
  readonly stopped?: boolean;
  /** Going back came to nothing (`stage: "failed"`): the version that is there stays. */
  readonly unmoved?: boolean;
  /** Who is in the middle of something with the version that is there (`stage: "waiting"`). */
  readonly in_use?: readonly PluginInUseBy[];
}

/** One exact address a tile lists, with the reason the package gives for it and whether this content is the first to reach it. */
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
    const address = { text: row.permission.slice("network:".length), reason: row.reason, fresh: row.fresh };
    if (sites) {
      sites.addresses!.push(address);
      const closed = sites.row.closed && row.closed
        ? { ...sites.row.closed, scopes: [...new Set([...sites.row.closed.scopes, ...row.closed.scopes])].sort() }
        : row.closed ?? sites.row.closed;
      sites.row = { ...sites.row, ...(closed ? { closed } : {}), fresh: sites.row.fresh && row.fresh, reason: sites.row.reason || address.reason };
      continue;
    }
    sites = { row: { ...row, reason: address.reason }, addresses: [address] };
    tiles.push(sites);
  }
  for (const service of sheet.origins ?? []) tiles.push({ row: { permission: "connections:origins", reason: "", fresh: false }, account: service.title,
    addresses: service.origins.map(origin => ({ text: origin, reason: "", fresh: Boolean(service.added?.includes(origin)) })) });
  for (const pin of sheet.auth_pins ?? []) tiles.push({ row: { permission: "connections:origins", reason: "", fresh: false },
    account: `${pin.title} · ${pin.method}`,
    addresses: pin.addresses.map(address => ({ text: address, reason: "", fresh: Boolean(pin.added?.includes(address)) })) });
  return tiles;
}

/** What of an installed plugin is still to be agreed to in the space it is added to. */
const asksHere = (sheet: PackageInstallSheet): PackageInstallTile[] => packageInstallTiles(sheet).filter(({ row }) => sheet.asks_here?.includes(row.permission)).map(one => ({ ...one, row: { ...one.row, fresh: false } }));

/** A tile lists this many addresses; past it, the last line says how many more and opens them all in a popover: folded, never dropped. */
export const PACKAGE_INSTALL_ADDRESS_LINES = 3;
const isNewTile = ({ row, addresses }: PackageInstallTile): boolean => row.fresh || !!addresses?.some(one => one.fresh);
const addressLines = (tile: PackageInstallTile) => Math.min(tile.addresses?.length ?? 0, PACKAGE_INSTALL_ADDRESS_LINES);

const PART = "install-sheet__";
// Each folded address list opens its own popover; the counter keeps the ids apart when a page draws many sheets (the component board).
let addressPopovers = 0;
const icon = (name: string) => `<svg aria-hidden="true"><use href="#icon-${name}"></use></svg>`;

/**
 * How a permission reads on the sheet: the platform's own name for it (permission-words.ts, the table the settings page reads too), and
 * under it what this package says it is for or, when it says nothing, what the platform says the permission is. A permission the platform
 * has no name for is the plugin's own, and what it says is shown as its words (「它说：」). A tile that lists its addresses already shows
 * what the platform's words would name (`{target}`), so there the note is only what the package says.
 */
function words(t: Say, sheet: PackageInstallSheet, row: PackageInstallPermission, listed = false): { icon: string; tint: string; name: string; note: string; tag?: string } {
  const found = permissionWords(PERMISSION_WORDS, row.permission), name = found.label(t), tag = found.online ? t("workbench.permission-words.online") : undefined;
  const said = found.own ? (row.reason ? t("workbench.permission-words.it-says", { said: row.reason }) : "")
    : row.reason || (listed ? "" : found.describe(t, row.permission));
  const note = row.permission.startsWith("storage:")
    ? sheet.runtime_scope === "home" ? t("workbench.package-install-card.one-copy-for-all-projects") : sheet.project_id === PERSONAL_SPACE_PROJECT_ID ? t("workbench.package-install-card.stays-in-your-space") : t("workbench.package-install-card.stays-in-this-project")
    : row.permission.startsWith("secret:") ? t("workbench.package-install-card.uses-key-saved-in-connection-card") : said;
  return { icon: found.icon, tint: found.tint, name, note, ...(tag ? { tag } : {}) };
}

const TILE = { wide: 52, narrow: 48 }, STRIP = { wide: 28, narrow: 22 };
/** A tile with addresses: its name and note in a 36px row, then one 16px line per address (styles/package-install-area.ts `[data-addresses]`). */
const LISTED = { wide: 56, narrow: 52 }, ADDRESS = 16;
/** The folded line, and the tallest the sheet grows before its middle scrolls. */
export const PACKAGE_INSTALL_HEIGHTS = { line: 48, loading: 168, max: { wide: 580, narrow: 620 } } as const;

/** The author the package names; empty when it names none. */
function packageAuthor(sheet: PackageInstallSheet): string {
  return sheet.publisher.label;
}

/** Companions not already listed as `included` in `dependencies` (deduplicated by plugin_uuid). */
function extraTurnsOn(sheet: PackageInstallSheet): readonly string[] | undefined {
  if (!sheet.turns_on?.length) return undefined;
  if (needsPersonalSpace(sheet) || !sheet.dependencies?.length) return sheet.turns_on;
  const includedIds = new Set(sheet.dependencies.filter(row => row.status === "included" && row.plugin_id).map(row => row.plugin_id!));
  if (!includedIds.size) return sheet.turns_on;
  const filtered = sheet.turns_on_ids?.length === sheet.turns_on.length
    ? sheet.turns_on.filter((_, index) => !includedIds.has(sheet.turns_on_ids![index]!))
    : sheet.turns_on.filter(name => !sheet.dependencies!.some(row => row.status === "included" && row.name === name));
  return filtered.length ? filtered : undefined;
}

/** The dependency rows already include each missing capability and direct `enable_with` companion. Count and draw each in one place. */
function reviewSheet(sheet: PackageInstallSheet | null) {
  if (!sheet) return null;
  const turns_on = extraTurnsOn(sheet);
  return { ...sheet, ...(sheet.dependencies?.length ? { requires: [] } : {}), turns_on };
}

const needsPersonalSpace = (sheet: PackageInstallSheet) =>
  sheet.runtime_scope === "home" && !!sheet.project_id && sheet.project_id !== PERSONAL_SPACE_PROJECT_ID;

/** A frame cannot grant membership in another space or change a dependency through Settings APIs. */
export function needsInstallHandoff(sheet: PackageInstallSheet) {
  return needsPersonalSpace(sheet) || !!sheet.dependencies?.some(blocksInstall);
}

/**
 * The sheet's height at a width: fixed for a result, and for the sheet itself what its rows add up to (styles/package-install-area.ts
 * holds every part at the height counted here), so nothing scrolls until a package asks for more than the cap holds.
 */
export function packageInstallHeight(view: PackageInstallView, width: number): number {
  const wide = width >= 480, sheet = view.sheet;
  const height = contentHeight(view, wide, width);
  if (!sheet || (view.stage !== "review" && view.stage !== "working")) return height;
  const facts = (needsPersonalSpace(sheet) ? 0 : sheet.dependencies?.length ?? 0) + (sheet.state_machines?.length ?? 0);
  return Math.min(PACKAGE_INSTALL_HEIGHTS.max[wide ? "wide" : "narrow"], height + (facts ? 4 + facts * (wide ? 36 : 46) : 0));
}

function contentHeight(view: PackageInstallView, wide: boolean, width: number): number {
  const size = wide ? "wide" : "narrow", sheet = reviewSheet(view.sheet);
  if (view.stage === "line") return PACKAGE_INSTALL_HEIGHTS.line;
  // Its ring, its heading, who it waits for and what each way out means, all of it in sight.
  if (view.stage === "waiting") { const room = Math.min(440, width - (wide ? 48 : 32)); return 32 + 200 + 20 * (textRows(inUseWords(view.in_use ?? []), room) + textRows(uiText.text("workbench.plugin-update.waiting-note"), room)) + (view.note ? 28 : 0) + (wide || talkOf(view.in_use ?? []) === undefined ? 0 : 44); }
  if (view.stage === "earlier") return Math.min(PACKAGE_INSTALL_HEIGHTS.max[size], 32 + 16 + 30 + replaceLinesHeight(earlierShown(view), width - (wide ? 40 : 24)) + (view.clearing ? (wide ? 92 : 132) : 0) + 14 + (wide ? 60 : 96));
  if (view.stage === "keep") return (wide ? 258 : 336) + (view.kept?.shut_out?.length ? (wide ? 42 : 56) : 0);
  if (view.stage === "loading" || !sheet) return view.stage === "failed" ? (wide ? 344 : 388) : PACKAGE_INSTALL_HEIGHTS.loading;
  if (view.stage === "done") return (wide ? 322 : 364) + (view.before ? replaceLinesHeight(cameAlong(view.before.kept), Math.min(440, width - 48)) : 0);
  if (view.stage === "failed") return wide ? 344 : 388;
  if (isUpdate(sheet)) {
    const inner = width - (wide ? 40 : 24), stops = stopLines(sheet), news = packageInstallTiles(sheet).filter(isNewTile), gap = wide ? 8 : 6, strips = changedStrips(sheet);
    return Math.min(PACKAGE_INSTALL_HEIGHTS.max[size], 32 + 16 + (wide ? 30 : 54) + replaceLinesHeight(stops.length ? stops : replaceLines(sheet), inner)
      + (stops.length ? 0 : (agreedEverywhere(sheet) ? gap + 18 * textRows(agreedEverywhere(sheet), inner) : 0) + (news.length ? 26 + news.reduce((sum, tile) => sum + gap + (addressLines(tile) ? LISTED[size] + addressLines(tile) * ADDRESS : TILE[size]), 0) : 0) + strips * (gap + STRIP[size]) + 36 + (wide ? 44 : 64) + (trialNoteOf(sheet) ? (wide ? 60 : 92) : 0) + (sheet.goes_back?.untried ? (wide ? 78 : 110) : 0)) + 14 + (wide ? 60 : 96));
  }
  const put_back = putBackStops(sheet);
  if (put_back.length) return Math.min(PACKAGE_INSTALL_HEIGHTS.max[size], 32 + 16 + (wide ? 30 : 54) + replaceLinesHeight(put_back, width - (wide ? 40 : 24)) + (wide ? 44 : 64) + (wide ? 60 : 96));
  // The name and space picker share the first row. Below it the source and destination have the full width.
  // On a phone the personal-space scope takes another line, and a named author has a line of its own.
  const head = wide ? 98 : (sheet.runtime_scope === "home" ? 112 : 92) + (packageAuthor(sheet) ? 28 : 0);
  // Three lines wide and five at 320px in the longest language, with its padding and the space under it.
  const trust = sheet.own_work ? 0 : wide ? 78 : 110;
  const gap = wide ? 8 : 6, title = 18 + gap, foot = wide ? 60 : 96, pad = wide ? 20 : 12;
  const asks = sheet.installed_elsewhere ? asksHere(sheet).length : 0;
  if (sheet.installed_elsewhere) return Math.min(PACKAGE_INSTALL_HEIGHTS.max[size], 32 + head + trust + (asks ? (wide ? 62 : 94) + asks * (TILE[size] + gap) : wide ? 44 : 58) + (sheet.turns_on?.length ? gap + STRIP[size] : 0) + pad + foot);
  const tiles = packageInstallTiles(sheet), strips = (sheet.jobs.length ? 1 : 0) + (sheet.artifact_reads?.length ? 1 : 0) + (sheet.agent_prompts?.length ?? 0)
    + (sheet.skills?.length ?? 0) + (sheet.requires?.length ?? 0) + (sheet.turns_on?.length ? 1 : 0);
  const tall = (tile: PackageInstallTile) => addressLines(tile) ? LISTED[size] + addressLines(tile) * ADDRESS : TILE[size];
  // The scope of access wraps in full, including on touch screens where there is no hover tooltip.
  const body = title + tiles.reduce((sum, tile) => sum + tall(tile), 0) + Math.max(tiles.length - 1, 0) * gap + strips * (gap + STRIP[size]) + (tiles.length ? gap : 0) + (wide ? 36 : 72)
    + (tiles.length ? gap + (wide ? 36 : 54) : 0);
  const news = sheet.replacing && sheet.permissions.some(row => row.fresh) ? (wide ? 44 : 40) : 0;
  const personalSpaceWarn = sheet.runtime_scope === "home" ? (wide ? 48 : 60) : 0;
  const trial = trialNoteOf(sheet) ? (wide ? 60 : 92) : 0;
  const predecessorNotice = sheet.predecessor ? (wide ? 84 : 120) + (sheet.predecessor.can_inherit_grants ? (wide ? 44 : 62) : 0) : 0;
  // The handover and uninstall lines wrap independently: at the narrow step the longest language (English, Japanese) takes three and four.
  // Leave a separate line for a changed author.
  const author = sheet.replacing_author === undefined ? 0 : wide ? 1 : 2, left = sheet.takes_over_uninstalled;
  const replacement = isNextOfTrial(sheet) ? 0 : sheet.replacing ? ((wide ? 4 : 7) + author) * 18 + gap
    : left ? ((left.data_kept ? (wide ? 2 : 3) : 0) + (left.agreements_kept ? (wide ? 2 : 3) : 0) + author) * 18 + gap : 0;
  return Math.min(PACKAGE_INSTALL_HEIGHTS.max[size], 32 + head + trust + personalSpaceWarn + trial + predecessorNotice + news + replacement + (sheet.replacing || sheet.tried ? replaceLinesHeight(replaceLines(sheet), width - (wide ? 40 : 24)) + gap : 0) + body + pad + foot);
}

/** 同意后可以用 3 项权限 (one for each tile: the sites it reaches are one): the foot's one line, and 不需要额外权限 for a package that asks for none. */
export function packageInstallSummary(say: Say, view: PackageInstallView): string {
  const count = packageInstallTiles(view.sheet!).length;
  return count ? say("workbench.package-install-card.permission-count", { count }) : say("workbench.package-install-card.asks-for-nothing-extra");
}

/** One that goes is among what the version has no more. */
const changedSkills = ({ skills = [] }: PackageInstallSheet) => skills.filter(({ change }) => change && change !== "removed");
/** What of the sheet's folded part is new with this version, so that it stands outside the fold. */
const changedStrips = (sheet: PackageInstallSheet): number => sheet.jobs.filter(job => job.fresh).length + (sheet.agent_prompts ?? []).filter(one => one.change).length + changedSkills(sheet).length
  + (sheet.effects?.more.artifact_reads.length ? 1 : 0) + (sheet.requires?.length ?? 0) + (sheet.turns_on?.length ? 1 : 0);

/** What of the person's data came along with the version that went in, by space, as the platform counted it. */
const cameAlong = (kept: PluginEarlierKept): ReplaceLine[] => earlierLines(kept).filter(({ part }) => part === "left" || part === "moved" || part === "waiting" || part === "unreadable");
/** The same with what else is kept; nothing at all is said too. */
const earlierShown = ({ before }: PackageInstallView): ReplaceLine[] => {
  const lines = before ? earlierLines(before.kept) : [];
  return lines.length ? lines : [{ part: "none", icon: "history", text: uiText.text("workbench.plugin-update.nothing-kept") }];
};

/** There is a version to go back to from the one that does not start. */
const mayGoBack = ({ before }: Pick<PackageInstallView, "before">): boolean => before?.kept.previous !== undefined && !before.kept.went_back;
/** What is so of a version that is in place and does not start. */
export const stoppedNote = (view: Pick<PackageInstallView, "before">) => mayGoBack(view) ? "workbench.plugin-update.stopped-note" as const : "workbench.plugin-update.stopped-alone" as const;

const STEP_STATES = ["idle", "doing", "done", "failed"] as const;
/** The three steps (检查安装包 → 装进项目 → 启动), each with its ring: the 三步进度 part. */
export function packageInstallSteps(say: Say, sheet: PackageInstallSheet | null, at: number, state: "doing" | "done" | "failed"): string {
  const middle = !sheet ? say("workbench.package-install-card.install") : sheet.replacing ? say("workbench.settings-plugins.replace-content")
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
  const t = say, sheet = reviewSheet(view.sheet), upgrade = !!sheet && sheet.replacing;
  const handoff = sheet && needsInstallHandoff(sheet);
  const button = (name: string, label: string, variant = "secondary") => {
    const transfer = name === "confirm" && handoff;
    return `<button type="button" class="mw-btn mw-btn--md mw-btn--${variant}" data-slot="button" data-framed-control="${transfer ? "change" : name}">${escape(transfer ? t("workbench.install-review.continue-settings") : label)}</button>`;
  };
  if (view.stage === "line") return `<div class="${PART}line" data-framed-area-head data-framed-area-foot><p role="status" tabindex="-1">${escape(view.line ?? "")}</p></div>`;
  const band = `<header class="${PART}band" data-framed-area-head><span class="${PART}by">${icon("shield")}<strong>${escape(t("workbench.package-install-card.molis-work-install-confirmation"))}</strong></span>`
    + `<span class="${PART}guard" title="${escape(owner)}">${escape(t("workbench.package-install-card.owner-cant-change-this-part", { owner }))}</span></header>`;
  const note = `<p class="${PART}note" role="status">${escape(view.note)}</p>`;
  // A result takes the sheet's own place: a ring, one heading, one or two lines, and at most two buttons.
  const result = (tone: "ok" | "bad", title: string, text: string, more: string, acts: string) =>
    `${band}<div class="${PART}result" data-tone="${tone}"${tone === "bad" ? ' role="alert"' : ""} tabindex="-1" data-install-focus><span class="${PART}ring">${renderStateRing({ state: tone === "ok" ? "done" : "failed", size: 44 })}</span>`
    + `<h3>${escape(title)}</h3><p>${escape(text)}</p>${more}${note}<div class="${PART}acts" data-framed-area-foot>${acts}</div></div>`;
  if (view.stage === "keep") {
    const told = (name: string, key: Parameters<Say>[0]) => `<p class="${PART}strip">${icon(name)}<span>${escape(t(key))}</span></p>`, { shut_out } = view.kept!;
    return `${band}<div class="${PART}main" data-framed-scroll data-keep><h3 class="${PART}ask" tabindex="-1" data-install-focus>${escape(t("workbench.package-install-card.keep-title", { name: view.kept!.name }))}</h3>`
      + told("package", "workbench.package-install-card.keep-like-others") + told("shield", "workbench.package-install-card.keep-agreed") + told("database", "workbench.package-install-card.keep-data")
      + (shut_out?.length ? `<p class="${PART}strip" data-shut-out>${icon("circle-alert")}<span>${escape(uiText.text("workbench.package-install-card.keep-shut-out", { projects: listArg(shut_out.map(name => uiText.text("common.punctuation.quoted", { value: name }))) }))}</span></p>` : "")
      + `</div><footer class="${PART}foot" data-framed-area-foot><span class="${PART}sum is-note" role="status">${escape(view.note)}</span><span class="${PART}acts">${button("later", t("workbench.package-install-card.keep-later"), "ghost")}${button("keep", t("workbench.package-install-card.keep"), "primary")}</span></footer>`;
  }
  const plain = (name: string, label: string, variant = "secondary") => `<button type="button" class="mw-btn mw-btn--md mw-btn--${variant}" data-slot="button" data-framed-control="${name}">${escape(label)}</button>`;
  const foot = (acts: string) => `<footer class="${PART}foot" data-framed-area-foot><span class="${PART}sum is-note" role="status">${escape(view.note)}</span><span class="${PART}acts">${acts}</span></footer>`;
  if (view.stage === "earlier") {
    const { name, kept } = view.before!, cleared = view.clearing ? `<div class="${PART}question" role="group" tabindex="-1" data-install-focus><p>${escape(t("workbench.plugin-update.clear-ask"))}</p></div>` : "";
    return `${band}<div class="${PART}main" data-framed-scroll data-keep><h3 class="${PART}ask" tabindex="-1"${view.clearing ? "" : " data-install-focus"}>${escape(t("workbench.plugin-update.earlier-title", { name }))}</h3>${replaceLinesHtml(earlierShown(view))}${cleared}</div>`
      + foot(view.clearing ? plain("unclear", t("workbench.plugin-update.keep-old"), "ghost") + plain("clear", t("workbench.plugin-update.clear-old"), "danger")
        : plain("later", t("common.control.done"), "ghost") + (kept.clears ? plain("ask-clear", t("workbench.plugin-update.clear-old")) : "") + (kept.previous && !kept.went_back ? plain("back", t("workbench.plugin-update.restore"), "primary") : ""));
  }
  if (view.stage === "waiting") return `${band}<div class="${PART}result" data-tone="wait"><span class="${PART}ring">${renderStateRing({ state: "doing", size: 44 })}</span><h3 role="status" tabindex="-1" data-install-focus>${escape(t("workbench.plugin-update.waiting-title"))}</h3>`
    + `<p>${escape(inUseWords(view.in_use ?? []))}</p><p>${escape(t("workbench.plugin-update.waiting-note"))}</p>${note}<div class="${PART}acts" data-framed-area-foot>${plain("leave", t("workbench.plugin-update.not-now"), "ghost")}${talkOf(view.in_use ?? []) === undefined ? "" : plain("talk", t("workbench.plugin-update.open-talk"))}${plain("now", t("workbench.plugin-update.switch-now"))}</div></div>`;
  if (view.stage === "failed" && view.stopped) return result("bad", t("workbench.plugin-update.stopped-title"), view.failure || t(stoppedNote(view)), "",
    button("dismiss", t("workbench.package-install-card.got-it"), mayGoBack(view) ? "ghost" : "secondary") + (mayGoBack(view) ? button("back", t("workbench.plugin-update.restore"), "primary") : ""));
  if (view.stage === "failed" && view.earlier !== undefined && !sheet) return result("bad", t(view.clearing ? "workbench.plugin-update.clear-failed" : "workbench.plugin-update.unchanged"), view.failure || t("common.error.unavailable"), "", button("dismiss", t("workbench.package-install-card.got-it")));
  // Nothing became of keeping it: it is installed all the same, and still on trial.
  if (view.stage === "failed" && view.keep !== undefined) return result("bad", t("workbench.package-install-card.not-kept"), view.failure || t("workbench.package-install-card.still-on-trial"), "", button("dismiss", t("workbench.package-install-card.got-it")));
  if (view.stage === "loading" || !sheet) {
    if (view.stage !== "failed") return `${band}<div class="${PART}result" data-tone="wait" data-framed-area-foot><span class="${PART}ring">${renderStateRing({ state: "doing", size: 44 })}</span><p role="status">${escape(t("workbench.package-install-card.checking-the-package"))}</p></div>`;
    return result("bad", t("workbench.package-install-card.not-installed"), view.failure || t("workbench.package-install-card.nothing-installed-no-data-changed"), packageInstallSteps(t, null, 0, "failed"),
      button("dismiss", t("workbench.package-install-card.got-it")) + (view.canChangeSpace ? button("change", t("workbench.install-review.change"), "primary") : ""));
  }
  const name = { name: sheet.name };
  if (view.stage === "failed") return result("bad", upgrade || view.unmoved ? t("workbench.package-install-card.not-upgraded") : t("workbench.package-install-card.not-installed"),
    view.failure || t("workbench.package-install-card.nothing-installed-no-data-changed"), view.unmoved ? "" : packageInstallSteps(t, sheet, view.step, "failed"),
    button("dismiss", t("workbench.package-install-card.got-it")) + button("retry", t("workbench.package-install-card.try-again"), "primary"));
  if (view.stage === "done") {
    const chips = chip("shield", packageInstallSummary(t, view));
    const tried = startsTrial(sheet);
    // The platform counted what came along: where it did not all, nothing here says that it did.
    if (isUpdate(sheet)) {
      const came = view.before ? cameAlong(view.before.kept) : [], lost = view.before?.kept.spaces.some(one => leftIn(one) > 0);
      return result("ok", t(sheet.goes_back ? "workbench.plugin-update.restored" : "workbench.plugin-update.switched"),
        t(sheet.goes_back ? sheet.effects?.numbered ? "workbench.plugin-update.back-numbered" : "workbench.plugin-update.restored-note" : lost ? "workbench.plugin-update.some-left" : "workbench.plugin-update.switched-note", name),
        replaceLinesHtml(sheet.goes_back ? [] : came), button("manage", t("workbench.package-install-card.see-in-settings")) + (view.openable ? button("open", t("workbench.package-install-card.open-name", name), "primary") : ""));
    }
    return result("ok", tried ? t("workbench.package-install-card.trial-started") : upgrade ? t("workbench.package-install-card.replaced") : t("workbench.package-install-card.installed"),
      tried ? t("workbench.package-install-card.trial-started-note") : upgrade ? t("workbench.package-install-card.your-data-is-kept-carry-on") : sheet.runtime_scope === "home" ? t("workbench.package-install-card.open-it-from-any-project") : t("workbench.package-install-card.open-it-in-this-project"),
      `<div class="${PART}chips" data-center>${chips}</div>`,
      (sheet.already_installed && sheet.runtime_scope === "project" ? button("change", t("workbench.install-review.change")) : "")
        + button("manage", t("workbench.package-install-card.see-in-settings")) + (view.openable ? button("open", t("workbench.package-install-card.open-name", name), "primary") : ""));
  }
  // Where it came from is the platform's word (from a package, or a draft of the person's own that the Host found; a page never hands over what ships with Molis Work). The author
  // the package names is only what the package says: plain text after the chips (on a line of its own on a narrow sheet), never a badge.
  const named = packageAuthor(sheet), authorText = named ? escape(t("workbench.package-install-card.package-author", { author: named })) : "";
  const author = named ? `<span class="${PART}author" title="${authorText}">${authorText}</span>` : "";
  const head = `<div class="${PART}head"><span class="${PART}app" aria-hidden="true">${icon("package")}</span><div class="${PART}name"><strong title="${escape(sheet.name)}">${escape(sheet.name)}</strong></div>`
    + `<div class="${PART}meta"><div class="${PART}chips">${chip("user", sheet.own_work ? t("workbench.package-install-card.made-by-you") : t("workbench.package-install-card.installed-from-package"))}`
    + (sheet.runtime_scope === "home" ? chip("home", t("workbench.package-install-card.into-personal-space-all-projects"))
      : sheet.project_id === PERSONAL_SPACE_PROJECT_ID ? chip("home", t("workbench.package-install-card.into-your-own-space")) : chip("folder", t("workbench.package-install-card.into-this-project")))
    + `</div>${author}</div>${sheet.runtime_scope === "project" && !handoff && !sheet.trial ? button("change", t("workbench.install-review.change"), "ghost") : ""}</div>`
    + installDetails(t, needsPersonalSpace(sheet) ? { state_machines: sheet.state_machines } : sheet, "frame");
  const authorChange = sheet.replacing_author === undefined ? "" : `<p>${escape(t("workbench.settings-plugins.author-change", { previous: sheet.replacing_author, current: sheet.publisher.label }))}</p>`;
  const left = sheet.takes_over_uninstalled;
  const replacement = isNextOfTrial(sheet) ? "" : upgrade ? `<div class="${PART}replacement">${authorChange}`
    + `<p>${escape(t("workbench.settings-plugins.replacement-access"))}</p><p>${escape(t("workbench.settings-plugins.uninstall-first"))}</p></div>`
    : left ? `<div class="${PART}replacement">${authorChange}`
      + (left.data_kept ? `<p>${escape(t("workbench.settings-plugins.takes-over-kept-data"))}</p>` : "")
      + (left.agreements_kept ? `<p>${escape(t("workbench.settings-plugins.takes-over-agreements"))}</p>` : "") + "</div>" : "";
  const fresh = sheet.permissions.filter(row => row.fresh).length;
  const personalSpaceWarning = sheet.runtime_scope === "home"
    ? `<p class="${PART}news" data-personal-space-warning>${icon("circle-alert")}<span>${escape(t("workbench.plugins.install.personal-space-scope-warning"))}</span></p>`
    : "";
  // Not read from what the package asks for: plugins share extension processes, so every package from elsewhere says it. A draft the
  // Host found to be the person's own does not.
  const trustNote = sheet.own_work ? "" : `<p class="${PART}news" data-trust-note>${icon("alert")}<span>${escape(t("workbench.plugins.install.not-fully-separated"))}</span></p>`;
  const trying = startsTrial(sheet), trialSaid = trialNoteOf(sheet);
  const trialNote = trialSaid ? `<p class="${PART}news" data-install-trial="${sheet.trial!.state}">${icon("refresh")}<span>${escape(t(TRIAL_NOTES[trialSaid]))}</span></p>` : "";
  const predecessorNotice = sheet.predecessor
    ? `<div class="${PART}news" data-predecessor-notice="${escape(sheet.predecessor.plugin_id)}">${icon("database")}<span>${escape(sheet.predecessor.name
      ? t("workbench.plugins.install.predecessor-read-notice", { name: sheet.predecessor.name })
      : t("workbench.plugins.install.unnamed-predecessor"))}</span>`
      + (sheet.predecessor.can_inherit_grants
        ? `<label class="${PART}inherit"><input type="checkbox" data-inherit-predecessor-grants><span>${escape(t("workbench.settings-plugins.inherit-predecessor-permissions"))}</span></label>`
        : "")
      + `</div>`
    : "";
  const news = upgrade && fresh ? `<p class="${PART}news">${icon("plus")}<span>${escape(t("workbench.package-install-card.replacement-asks-count-more", { count: fresh }))}</span></p>` : "";
  const mark = (name: string, tint: string) => `<span class="install-tile__mark" data-tint="${tint}" aria-hidden="true">${icon(name)}</span>`;
  const isNew = escape(t("workbench.package-install-card.new"));
  // Each address on its own line in a monospaced face, the ones this content adds marked new; past the fold the last line counts the rest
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
    return `<ul class="install-tile__addresses" aria-label="${format.list(all.map(one => one.text))}">${shown.map(one => address(one, mark)).join("")}${more}</ul>`;
  };
  const tile = (entry: PackageInstallTile) => {
    const row = entry.row, w = words(t, sheet, row, Boolean(entry.addresses)), note = entry.account ?? [row.closed?.scopes.includes("home") ? t("workbench.closed-permissions.every-project") : "", w.note].filter(Boolean).join(" · "), tags = (w.tag ? `<em class="install-tile__tag" data-tint="amber">${escape(w.tag)}</em>` : "")
      + (row.fresh ? `<em class="install-tile__tag" data-tint="accent">${isNew}</em>` : "")
      + (row.closed ? `<em class="install-tile__tag" data-tint="amber" title="${escape(t(sheet.replacing ? "workbench.closed-permissions.stays-off" : "workbench.closed-permissions.agreeing-reopens"))}">${escape(t("workbench.closed-permissions.you-took-it-back"))}</em>` : "");
    const copy = `${mark(w.icon, w.tint)}<span class="install-tile__copy"><strong><span title="${escape(w.name)}">${escape(w.name)}</span>${tags}</strong><span title="${escape(note)}">${escape(note)}</span></span>`;
    // A tile takes keyboard focus, so a cut name or note is shown whole by the shared tooltip there too (VUX-05).
    return `<li class="install-tile" tabindex="0"${entry.addresses ? ` data-addresses="${addressLines(entry)}"` : ""}>${copy}${entry.addresses ? addresses(entry, entry.account ?? w.name, note) : ""}</li>`;
  };
  const asked = packageInstallTiles(sheet), update = isUpdate(sheet);
  const strip = (name: string, text: string) => `<p class="${PART}strip">${icon(name)}<span title="${escape(text)}">${escape(text)}</span></p>`;
  // Only expandable previews may be shortened. Other disclosures wrap inside the scrollable sheet.
  const changes = { added: "workbench.settings-plugins.origin-new", body_changed: "workbench.settings-skills.body-changed", removed: "workbench.settings-skills.will-be-removed" } as const;
  const prompt = (prompt: NonNullable<PackageInstallSheet["agent_prompts"]>[number]) => {
    const label = (prompt.change ? `${t(changes[prompt.change])} · ` : "")
      + t("workbench.package-install-card.role-instruction", { title: prompt.title, excerpt: prompt.excerpt });
    if (!prompt.body || prompt.body === prompt.excerpt) return strip("sparkles", label);
    return `<details class="${PART}prompt"><summary class="${PART}strip">${icon("sparkles")}<span title="${escape(label)}">${escape(label)}</span></summary><pre class="${PART}prompt-body">${escape(prompt.body)}</pre></details>`;
  };
  const skillChanges = { ...changes, resources_changed: "workbench.settings-skills.files-changed" } as const;
  const skill = (skill: NonNullable<PackageInstallSheet["skills"]>[number]) => strip("zap", skill.change === "removed" ? `${t(changes.removed)} · ${skill.name}` : (skill.change ? `${t(skillChanges[skill.change])} · ` : "")
    + t(skill.runs_scripts ? "workbench.package-install-card.skill-runs-code" : "workbench.package-install-card.skill", { name: skill.name, description: skill.description }));
  const prompts = (sheet.agent_prompts ?? []).filter(one => !update || !one.change).map(prompt).join(""), skills = (sheet.skills ?? []).filter(one => !update || !one.change).map(skill).join("");
  const together = sheet.turns_on?.length ? strip("plus", uiText.text("workbench.package-install-card.turns-on", { list: listArg(sheet.turns_on) })) : "";
  const missing = (sheet.requires ?? []).map(need => strip("circle-alert", need.provider ? t("workbench.package-install-card.needs-plugin", { plugin: need.provider, reason: need.reason })
    : t("workbench.package-install-card.needs-missing", { reason: need.reason }))).join("");
  const background = (jobs: PackageInstallSheet["jobs"]) => !jobs.length ? "" : strip("clock", jobs.length > 1 ? t("workbench.package-install-card.background-count-things-first", { count: jobs.length, first: jobs[0]!.reason }) : t("workbench.package-install-card.background-reason", { reason: jobs[0]!.reason }));
  const artifactReads = sheet.artifact_reads?.length ? strip("file-text", uiText.text("workbench.package-install-card.artifact-reads", {
    types: listArg(sheet.artifact_reads.map(type => `${type.artifact_type_id} @${type.schema_version}`)),
  })) : "";
  const body = `<div class="${PART}grid" data-single>`
      + `<section><h4>${escape(t("workbench.package-install-card.what-it-may-do"))}<span>${escape(t("workbench.package-install-card.switch-off-or-uninstall-anytime"))}</span></h4>`
        + (asked.length ? `<ul class="${PART}tiles">${asked.map(entry => tile(entry)).join("")}</ul>` : "")
        + (asked.length ? `<p class="${PART}lasting">${escape(t("workbench.install-review.lasting"))}</p>` : "")
        + `<p class="${PART}access">${icon("eye")}<span>${escape(t(seesWorkKey(packageInstallRows(sheet).map(row => row.permission))))}</span></p>` + artifactReads
        + background(sheet.jobs)
        + prompts + skills + together + missing + "</section></div>";
  if (update) {
    const stops = stopLines(sheet), fresh = asked.filter(isNewTile), same = asked.filter(one => !isNewTile(one)), readsMore = Boolean(sheet.effects?.more.artifact_reads.length), way = replaceNote(sheet), everywhere = agreedEverywhere(sheet);
    const title = t(stops.length ? "workbench.plugin-update.stop-title" : sheet.goes_back ? "workbench.plugin-update.back-title" : "workbench.plugin-update.title", name);
    // What is new is asked for here; what stood before stands, and opens to every line of it.
    const added = (fresh.length ? `<h4>${escape(t("workbench.plugin-update.new-permissions"))}</h4><ul class="${PART}tiles">${fresh.map(tile).join("")}</ul>${everywhere ? `<p class="${PART}way">${escape(everywhere)}</p>` : ""}` : "") + background(sheet.jobs.filter(job => job.fresh)) + (readsMore ? artifactReads : "")
      + (sheet.agent_prompts ?? []).filter(one => one.change).map(prompt).join("") + changedSkills(sheet).map(skill).join("") + together + missing;
    const stands = `<details class="${PART}same"><summary class="${PART}strip">${icon("shield")}<span>${escape(same.length ? t(fresh.length ? "workbench.plugin-update.other-permissions-same" : "workbench.plugin-update.permissions-same", { count: same.length }) : t("workbench.plugin-update.nothing-more"))}</span></summary>`
      + `<div>${same.length ? `<ul class="${PART}tiles">${same.map(tile).join("")}</ul>` : ""}<p class="${PART}access">${icon("eye")}<span>${escape(t(seesWorkKey(packageInstallRows(sheet).map(row => row.permission))))}</span></p>${readsMore ? "" : artifactReads}${background(sheet.jobs.filter(job => !job.fresh))}${prompts}${skills}</div></details>`;
    const acts = view.stage === "working" ? packageInstallSteps(t, sheet, view.step, "doing")
      : `${view.note ? `<span class="${PART}sum is-note" role="status">${escape(view.note)}</span>` : "<span></span>"}<span class="${PART}acts">${stops.length ? button("later", t("workbench.package-install-card.got-it")) : button("later", t("workbench.plugin-update.not-now"), "ghost") + button("confirm", t(sheet.goes_back ? "workbench.plugin-update.restore" : "workbench.plugin-update.use-new"), "primary")}</span>`;
    return `${band}<div class="${PART}main" data-framed-scroll data-update${view.stage === "working" ? ' aria-busy="true" inert' : ""}><h3 class="${PART}ask" tabindex="-1" data-install-focus>${escape(title)}</h3>${replaceLinesHtml(stops.length ? stops : replaceLines(sheet))}${sheet.goes_back?.untried ? trustNote : ""}`
      + `${stops.length ? `<p class="${PART}way">${escape(t("workbench.plugin-update.stop-note"))}</p>` : `${trialNote}${added}${stands}${way ? `<p class="${PART}way">${escape(way)}</p>` : ""}`}</div><footer class="${PART}foot" data-framed-area-foot>${acts}</footer>`;
  }
  const put_back = putBackStops(sheet);
  if (put_back.length) return `${band}<div class="${PART}main" data-framed-scroll data-update><h3 class="${PART}ask" tabindex="-1" data-install-focus>${escape(t("workbench.plugin-update.put-back-stop-title", name))}</h3>${replaceLinesHtml(put_back)}<p class="${PART}way">${escape(t("workbench.plugin-update.put-back-stop-note"))}</p></div>`
    + `<footer class="${PART}foot" data-framed-area-foot>${view.note ? `<span class="${PART}sum is-note" role="status">${escape(view.note)}</span>` : "<span></span>"}<span class="${PART}acts">${button("later", t("workbench.package-install-card.got-it"))}</span></footer>`;
  if (sheet.installed_elsewhere && view.stage !== "working") {
    // The same bytes are installed in another space: one press adds it here, and agrees to what is listed for this space alone.
    const asks = asksHere(sheet);
    const joined = `<p class="${PART}news">${icon("check")}<span>${escape(t(asks.length ? "workbench.install-review.joined-asks" : "workbench.package-install-card.already-installed-join"))}</span></p>${asks.length ? `<ul class="${PART}tiles">${asks.map(tile).join("")}</ul>` : ""}`;
    const acts = `<span class="${PART}acts">${button("later", t("workbench.package-install-card.not-installing-now"), "ghost")}${button("confirm", t("workbench.package-install-card.add-to-project"), "primary")}</span>`;
    return `${band}<div class="${PART}main" data-framed-scroll${asks.length ? " data-joins" : ""}>${head}${trustNote}${joined}${together}</div><footer class="${PART}foot" data-framed-area-foot>${view.note ? `<span class="${PART}sum is-note" role="status">${escape(view.note)}</span>` : ""}${acts}</footer>`;
  }
  const said = view.note ? `<span class="${PART}sum is-note" role="status">${escape(view.note)}</span>` : "";
  // A plugin of somebody else's in its next version: the same facts, besides that the new content takes everything over. And their own, over data that was kept.
  const changes_told = upgrade || sheet.tried ? replaceLinesHtml(replaceLines(sheet)) : "";
  const footer = view.stage === "working" ? packageInstallSteps(t, sheet, view.step, "doing")
    : `${said || `<span class="${PART}sum" aria-live="polite" data-install-sum>${escape(packageInstallSummary(t, view))}</span>`}<span class="${PART}acts">${button("later", trying ? t("workbench.package-install-card.not-trying-now") : upgrade ? t("workbench.package-install-card.not-upgrading-now") : t("workbench.package-install-card.not-installing-now"), "ghost")}`
      + `${button("confirm", trying ? t("workbench.package-install-card.agree-and-try") : upgrade ? t("workbench.package-install-card.agree-and-upgrade") : t("workbench.package-install-card.agree-and-install"), "primary")}</span>`;
  return `${band}<div class="${PART}main" data-framed-scroll${view.stage === "working" ? ' aria-busy="true" inert' : ""}>${head}${trustNote}${personalSpaceWarning}${trialNote}${predecessorNotice}${replacement}${changes_told}${news}${body}</div><footer class="${PART}foot" data-framed-area-foot>${footer}</footer>`;
}
