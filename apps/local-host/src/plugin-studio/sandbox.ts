import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ACTION_ERROR_TEXT_KEYS, ActionError, type ActionSchema, PERSONAL_SPACE_PROJECT_ID, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginDefinition, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { stageContributionId, stageDataAction, stageObjectAction, stageOpeningView } from "@molis-ai/molis-work-app-workbench";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { installIdentity, isPluginRaised, pluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { actionErrorKind, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isDifference, isNote, mayNotStart, type SandboxDraftRef, stopsReplacement, STUDIO_BUILD_MAP, type StudioRehearsal, type StudioRehearsalFinding, type StudioRehearsalView, type StudioSandboxCall, type StudioSandboxPeer, type StudioSandboxPlaced, type StudioSandboxPort, type StudioSandboxPreview, type StudioSandboxProblem, type StudioSandboxRef, type StudioSandboxReport, type StudioSpace, type StudioSpacePreview } from "@molis-ai/molis-work-plugin-studio";
import { readSnapshotFile, sqliteErrorName } from "@molis-ai/molis-work-storage";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { copiesExtensionHost, endCopiesExtensionHost, type ExtensionHost, homeExtensionHost } from "../extension-host/extension-host.js";
import { pluginFramesOf } from "../extension-host/marshal.js";
import { type CodeDefinitionPorts, codePackageDefinition, installedLocalePacks } from "../installed-code-definition.js";
import { homeInstallationDirectory } from "../effective-plugin-manifests.js";
import { pluginHomeFor } from "../home-side.js";
import { type InstalledRelease, isAvailableInstallState } from "../installed-release.js";
import { readPartitionReachSync } from "../partition-plugin-scope.js";
import { PluginPackageStore } from "../plugin-package-store.js";
import { packagedBodies } from "../preinstalled-packages.js";
import { actionErrorTextArgs, homeBinding, homeTablesKey, hostLog, pluginRefusalWords, readWorkbenchText, secretMatches } from "@molis-ai/molis-work-host-base";
import { settledInvalidation } from "../plugin-route-operations.js";
import { isMainStage, stageReadInput, stageRequest } from "../plugin-stage-data-http.js";
import { onSpacesChanged } from "../team-project-scope.js";
import { reachesComputer, rehearseOn, startOn, type StartOnCopy, wantedMore } from "./rehearsal.js";
import { keptCopy, type CopiedSpace, copyPlugin, NoRoomForCopy, spacesCopied } from "./sandbox-copy.js";
import { type InstalledPackageRef, type RoomPlatform, type RoomPlugin, SandboxRoom } from "./sandbox-room.js";
import { cancelled, raced, type SandboxPlugin, SandboxSpace, sandboxStopped as stopped, STUDIO_SANDBOX_PARTITION } from "./sandbox-space.js";
import { spaceName } from "../personal-space.js";
import { mayOpen, nameOf, type OpenSpace, openSpaces, SpaceCopy } from "./space-copy.js";

/**
 * The folder under `plugin-packages/` where the Studio's sandbox stages a draft's build (`plugin-studio/sandbox.ts`). It is inside the
 * ExtensionHost's code root, so no root is widened; every reader of the Home's kept packages skips it by this name, so a sandboxed build
 * is never taken for an installed plugin.
 */
export const STUDIO_SANDBOX_DIRECTORY = ".studio-sandbox";

export interface StudioSandboxOptions {
  /** The Home's ExtensionHost; tests may hand another. */
  extensionHost?(): Promise<ExtensionHost>;
  /** Where the temporary partitions go; the system's temporary folder unless given. */
  dataRoot?: string;
}

/** Per-Host process secret for sandbox preview URLs and `client.mjs` module keys (C-01); never written down. */
const STUDIO_SANDBOX_PREVIEW_SECRET = randomBytes(32);
const MAX_STAGED_FILE_BYTES = 64 * 1024 * 1024;
/** How a sandbox that runs on a copy of the person's data is told from any other, in the address it is shown at. */
const COPY_INSTANCE = "copy-";
/** For the platform's own listeners but the person's: nothing of such a sandbox is served there. */
export const isCopyInstance = (instanceId: string | null): boolean => instanceId?.startsWith(COPY_INSTANCE) === true;
/** How long a page has to keep what a control did, once it shows it. */
const KEEPS_WITHIN_MS = 5_000;
/** How long a copy stands with no page of the person's on it. */
const COPY_UNSEEN_MS = 30_000;
/** How long the sheet that asks whether to keep a plugin waits to hear where it would not start. */
const SHUT_OUT_MS = 5_000;
/** Outside every call: a try goes on for whoever else waits for it, and nothing it starts is a part of the first one's call. */
const outsideCalls = AsyncLocalStorage.snapshot();

export function studioSandboxPreviewKey(buildUuid: string, instanceId: string): string {
  return createHmac("sha256", STUDIO_SANDBOX_PREVIEW_SECRET).update(`studio-preview\0${buildUuid}\0${instanceId}`).digest("hex");
}

/** One key for each file: a script's never opens a stylesheet. */
export function studioSandboxClientKey(buildUuid: string, instanceId: string, sha256: string, file: SandboxPageFile = PLUGIN_PACKAGE_FILES.client): string {
  return createHmac("sha256", STUDIO_SANDBOX_PREVIEW_SECRET).update(`studio-${file}\0${buildUuid}\0${instanceId}\0${sha256}`).digest("hex");
}

export interface StudioSandboxPreviewMeta {
  readonly build_uuid: string;
  readonly plugin_uuid: string;
  readonly instance_id: string;
  readonly title: string;
  readonly client_url?: string;
  /** The draft's own stylesheet (`client.css`), which its pages have after installing. */
  readonly style_url?: string;
  readonly manifest: PluginManifest;
  readonly contributions: readonly UiPageContribution[];
  /** The draft's own language files; null when it declares none. */
  readonly words: PluginTextReader | null;
}

/** One call of the preview's page. `page` names that page, so a change it made itself is not sent back to it (as on an installed page). */
export interface StudioSandboxPageCall {
  readonly capability_id: string;
  readonly provider_id?: string;
  readonly input: unknown;
  readonly page?: string;
}

export interface StudioSandboxOpened { readonly opens: boolean; readonly text: string }

export interface StudioSandboxPreviewHandle {
  readPreviewFile(file: SandboxPageFile, buildUuid: string, instanceId: string | null, version: string | null, key: string | null): Buffer | null;
  readPreviewMeta(buildUuid: string, instanceId: string | null, key: string | null): StudioSandboxPreviewMeta | null;
  invokePreview(
    buildUuid: string,
    instanceId: string | null,
    key: string | null,
    locale: string | null,
    call: StudioSandboxPageCall,
    signal?: AbortSignal,
  ): Promise<StudioSandboxCall | null>;
  /** The draft's `stage_data` read, as `GET /api/stage/<plugin_uuid>` answers it for an installed page; `address` is that address. */
  readPreviewStage(buildUuid: string, instanceId: string | null, key: string | null, locale: string | null, address: URL, signal?: AbortSignal): Promise<StudioSandboxCall | null>;
  /** What opens when the draft's page goes to another plugin, or to one entry of it. The preview has no other page: it says what the workbench will open there, looked up in the plugin that stands beside the draft, or that there is no such entry. */
  openPreview(buildUuid: string, instanceId: string | null, key: string | null, locale: string | null, to: { /** The plugin, or the kind of the object. */ readonly surface: string; readonly id?: string }, signal?: AbortSignal): Promise<StudioSandboxOpened | null>;
  /** What the last try of the draft's build in the installed one's place told, as the person may read it; null when there is none. */
  /** The spaces a version would be tried for now: another answer, and the last try tells of others than it should. */
  triedFor(pluginUuid: string): string;
  readRehearsal(buildUuid: string, locale: string | null): StudioRehearsalView | null;
  /** What the installed version was found to say otherwise from one time to the next on the copy of this space (`RehearsedSpace.otherwise`). */
  saidOtherwise(buildUuid: string, partitionId: string): ReadonlySet<string>;
  /** The projects, by name, that have a plugin on trial again once it is kept and hold something of it that it does not start on: for the sheet that asks the person whether to keep it. */
  shutOut(pluginUuid: string, signal: AbortSignal): Promise<readonly string[]>;
  /** The changes this sandbox announces, until `stop` or the sandbox's own end (`ended`). */
  followPreview(buildUuid: string, instanceId: string | null, key: string | null, changed: (frame: ShellEventFrame) => void): { readonly ended: AbortSignal; stop(): void } | null;
}

interface DraftQueue { tail: Promise<unknown> }

/** A try under way and how many wait for it. */
interface Rehearsing { readonly versions: string; readonly stand: string; readonly control: AbortController; readonly tried: Promise<StudioRehearsalView>; waiting: number }
/** What the last try of a draft told, until it is tried again. */
interface Rehearsed { readonly view: StudioRehearsalView; readonly otherwise: ReadonlyMap<string, ReadonlySet<string>> }

interface Running {
  /** Which sandbox this is (`sandboxKey`); of one on a copy, the draft and the space. */
  readonly key: string;
  /** It runs on a copy of the person's data: no action but those of a copy of a space (`trySpace`) knows of it, and only their own page is given its address. */
  readonly copy?: true;
  readonly buildUuid: string;
  readonly instanceId: string;
  readonly buildDigest: string;
  /** The build's own version (`StudioBuildResult.version`). */
  readonly version: string;
  readonly files: SandboxPageFiles;
  readonly title: string;
  readonly code: string;
  readonly data: string;
  readonly definition: PluginDefinition;
  readonly space: SandboxSpace;
  /** The draft's plugin, once it started. */
  plugin?: SandboxPlugin;
  /** The plugins it works with, each in this sandbox's own project of the room; and how that project is left. */
  beside: readonly RoomPlugin[];
  /** What the draft calls of the platform's own actions, done by the platform of that room, and the reads that go with them. */
  platform: readonly RoomPlatform[];
  leaveRoom?: () => void | Promise<void>;
  readonly followers: Set<(frame: ShellEventFrame) => void>;
  readonly ended: AbortController;
  /** The preview page whose call is under way; one draft's calls run one at a time. */
  page?: string;
  /** Scoped to one control check. Only calls begun and completed during it can count. */
  observed?: (action: string) => void;
  active: boolean;
}

/** The one line on which a copy of a space is made, used and gone. */
const SPACE = "space";
/** The copy of one of the person's spaces that stands for them to try a draft on, or is being made (`space-copy.ts`). `work`: what is being done to it now. */
interface SpaceHeld {
  readonly buildUuid: string;
  readonly space: OpenSpace;
  readonly copy: SpaceCopy;
  /** Ends whatever is being done to it, once it is to go. */
  readonly control: AbortController;
  running: Running;
  /** Each takes one of the plugins beside the draft out of its reach again. */
  readonly offered: (() => void)[];
  work: Promise<void>;
}
/** What is said where a copy of a space, or the draft's build on it, came no further than this. */
const SPACE_STEPS = { copy: "workbench.plugin-studio.error.copy-failed", stage: "workbench.plugin-studio.error.stage-failed", start: "workbench.plugin-studio.error.start-failed" } as const;
type SpaceStep = keyof typeof SPACE_STEPS;

/** Tell the open previews what went stale, in the frame an installed page's shell gets. */
function announceChange(running: Running, plugin_uuid: string, { topics, subjects, revision }: InvalidateTarget): void {
  const frame: ShellEventFrame = {
    seq: 0, kind: "invalidate", partition_id: STUDIO_SANDBOX_PARTITION, plugin_uuid, topics: topics ?? ["self"],
    ...(subjects ? { subjects } : {}), ...(revision !== undefined ? { revision } : {}), ...(running.page ? { origin_page: running.page } : {}),
  };
  for (const changed of running.followers) changed(frame);
}

/** The draft's own sandbox, or that of one member's conversation about it: what one of them tests never clears another's. */
const sandboxKey = ({ build_uuid, conversation }: StudioSandboxRef): string => conversation === undefined ? build_uuid : `${build_uuid}/${conversation}`;

const homeKey = (home: string) => createHash("sha256").update(home).digest("hex").slice(0, 16);

/** What went wrong and where in the draft's own files. The platform's own lines are never given: they say nothing to whoever writes the plugin, and name folders of this computer. */
function traceOf(error: unknown, staged: string | undefined): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const frames = staged === undefined ? [] : pluginFramesOf(error);
  let map: SourceMap | undefined;
  try { map = frames.length ? new SourceMap(JSON.parse(readFileSync(join(staged!, STUDIO_BUILD_MAP), "utf8"))) : undefined; } catch { /* Without it the built file's own lines are named. */ }
  return [`${error.name}: ${error.message}`, ...frames.map(({ name, line, column }) => {
    const from = map?.findEntry(line - 1, column - 1);
    const place = from && "originalSource" in from ? `${from.originalSource}:${from.originalLine + 1}:${from.originalColumn + 1}` : `${PLUGIN_PACKAGE_FILES.entry}:${line}:${column}`;
    return `    at ${name ? `${name} (${place})` : place}`;
  })].join("\n");
}

/** The report is read immediately in the caller's language. The builder's diagnostic stack stays separate from the preview text. `staged`: the folder the draft's build runs from. */
function problemOf(code: string, text_key: string, locale: string | null, error?: unknown, owner?: PluginDefinition, staged?: string) {
  const stack = traceOf(error, staged), trace = stack === undefined ? {} : { stack };
  if (owner && error instanceof ActionError) {
    // A draft can name only shared words or its own staged dictionary, never arbitrary workbench keys.
    const text = pluginRefusalWords(error, installedLocalePacks(owner), locale);
    if (text !== null) return { code, text, text_key: error.text_key, ...(error.text_args ? { text_args: error.text_args } : {}), ...trace };
    text_key = error.code === "plugin.grant_denied" ? "workbench.plugin-studio.error.permission-missing" : ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)];
  }
  return { code, text_key, text: readWorkbenchText(text_key, locale), ...trace };
}

/** Turned down by what the action declares it takes: which field and which rule, and nothing of the value. */
function byDeclaration(error: unknown): Pick<StudioSandboxProblem, "refused_by" | "fields"> {
  const { details, text_args } = error instanceof ActionError ? error : {}, fields = Array.isArray(details?.fields) ? details.fields as { readonly path: string; readonly rule: string }[] : [];
  // A field that is missing is told by where it was to stand, and by its name only in the words.
  const named = typeof text_args?.field === "string" ? `/${text_args.field.split(" › ").join("/")}` : undefined;
  return fields.length ? { refused_by: "declaration", fields: fields.map((field, at) => at === 0 && named && field.rule === "required" ? { ...field, path: named } : field) } : {};
}
/** A refusal in a plugin's own name: its code raised it, under a code of its own (`<domain>.<reason>`) and none of the platform's. */
const ownRefusal = (error: unknown): error is ActionError => error instanceof ActionError && isPluginRaised(error) && /^(?!actions\.|plugin\.)[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)+$/u.test(error.code) && platformErrorKind(error.code) === undefined;

const resetProblem = (locale: string | null) => problemOf("reset", "workbench.plugin-studio.error.sandbox-reset", locale);

/** Copies the build, regular files and folders only: a link or anything else in it is not staged (C-03, S-studio-sandbox-contained). */
export function stageStudioBuild(from: string, to: string): void {
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(from)) {
    const source = join(from, name), target = join(to, name), stat = lstatSync(source);
    if (stat.isDirectory()) stageStudioBuild(source, target);
    else if (stat.isFile()) writeFileSync(target, readFileSync(source), { mode: 0o600, flag: "wx" });
  }
}

/** The whole staged build's digest (every file's path and bytes, in path order): the identity a sandbox start's release carries. */
function stagedBuildDigest(root: string): string {
  const hash = createHash("sha256");
  const walk = (directory: string, prefix: string): void => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name), rel = prefix ? `${prefix}/${name}` : name;
      if (lstatSync(path).isDirectory()) walk(path, rel);
      else hash.update(rel).update("\0").update(readFileSync(path)).update("\0");
    }
  };
  walk(root, "");
  return hash.digest("hex");
}

const DATA_PREFIX = "molis-work-studio-sandbox-";
const DATA_DIR_PATTERN = /^molis-work-studio-sandbox-[0-9a-f]{16}-/u;
const PID_PREFIX = ".molis-work-studio-pid-";
const pidFile = (parent: string, name: string) => join(parent, `${PID_PREFIX}${name}`);
function isPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}
const removeEmpty = (folder: string) => { try { rmdirSync(folder); } catch { /* not empty, or gone */ } };

/** The id must be a UUID before it is a path segment (C-03). */
function checkSandboxBuildUuid(buildUuid: string): void {
  if (!isUuid(buildUuid)) throw new ActionError("plugin_builder.draft_missing", "Invalid Studio draft UUID", { kind: "not_found", text_key: "workbench.plugin-studio.error.draft-missing" });
}

/** The page files of a build that has them, each with its digest. */
export type SandboxPageFile = typeof PLUGIN_PACKAGE_FILES.client | typeof PLUGIN_PACKAGE_FILES.style;
type SandboxPageFiles = Readonly<Partial<Record<SandboxPageFile, string>>>;

function sandboxFileUrl({ buildUuid, instanceId, files }: Pick<Running, "buildUuid" | "instanceId" | "files">, file: SandboxPageFile): string | undefined {
  const sha256 = files[file];
  return sha256 ? `/studio-sandbox/${encodeURIComponent(buildUuid)}/${file}?i=${encodeURIComponent(instanceId)}&v=${sha256}&k=${studioSandboxClientKey(buildUuid, instanceId, sha256, file)}` : undefined;
}

function failedSandboxPreview(draft: { readonly build_uuid: string; readonly plugin_uuid: string }, problems: readonly StudioSandboxProblem[]): StudioSandboxPreview {
  return { ok: false, problems: [...problems], build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, has_client: false, actions: [], views: [] };
}

function discardSandboxDirs({ code, data }: Pick<Running, "code" | "data">): void {
  for (const folder of [code, data]) { rmSync(folder, { recursive: true, force: true }); removeEmpty(dirname(folder)); }
}

async function stopRunningSandbox(running: Running): Promise<void> {
  running.active = false;
  running.ended.abort();
  try { await running.space.close(); } finally { await running.leaveRoom?.(); }
}

function parseDraftBuildManifest(draft: SandboxDraftRef): { ok: true; manifest: PluginManifest; version: string } | { ok: false; report: StudioSandboxReport } {
  const failed = (problem: StudioSandboxProblem): { ok: false; report: StudioSandboxReport } => ({ ok: false, report: { ok: false, problems: [problem], actions: [], views: [] } });
  let result: { ok?: unknown; version?: unknown } | undefined;
  try { result = JSON.parse(readFileSync(join(draft.build, "build-result.json"), "utf8")) as { ok?: unknown; version?: unknown }; }
  catch { return failed(problemOf("build-missing", "workbench.plugin-studio.error.build-required", draft.locale)); }
  if (result?.ok !== true) return failed(problemOf("build-failed", "workbench.plugin-studio.error.build-failed", draft.locale));
  let manifest: PluginManifest;
  try { manifest = parsePluginManifest(JSON.parse(readFileSync(join(draft.build, "manifest.json"), "utf8"))); }
  catch (error) {
    const problems = error instanceof ActionError && Array.isArray(error.details?.problems)
      ? (error.details.problems as readonly { code?: unknown; path?: unknown; reason?: unknown; text_key?: unknown; text_args?: unknown }[])
        .filter(item => item && typeof item.reason === "string")
        .map(item => ({
          code: typeof item.code === "string" ? item.code : "manifest-invalid",
          text: typeof item.text_key === "string"
            ? readWorkbenchText(item.text_key, draft.locale, actionErrorTextArgs(item.text_args))
            : typeof item.path === "string" ? `${item.path}: ${item.reason}` : String(item.reason),
        }))
      : [];
    return problems.length ? { ok: false, report: { ok: false, problems, actions: [], views: [] } }
      : failed(problemOf("manifest-invalid", "workbench.plugin-studio.error.description-invalid", draft.locale, error));
  }
  if (manifest.plugin_uuid !== draft.plugin_uuid) return failed(problemOf("plugin-uuid-changed", "workbench.plugin-studio.error.wrong-draft", draft.locale));
  return { ok: true, manifest, version: String(result.version) };
}

type ParsedBuild = Extract<ReturnType<typeof parseDraftBuildManifest>, { readonly ok: true }>;

function stageDraftDefinition(draftBuild: string, code: string, manifest: PluginManifest, ports: CodeDefinitionPorts): { definition: PluginDefinition; files: SandboxPageFiles } {
  stageStudioBuild(draftBuild, code);
  const files: SandboxPageFiles = Object.fromEntries([PLUGIN_PACKAGE_FILES.client, PLUGIN_PACKAGE_FILES.style].filter(file => existsSync(join(code, file)))
    .map(file => [file, createHash("sha256").update(readFileSync(join(code, file))).digest("hex")]));
  const { [PLUGIN_PACKAGE_FILES.client]: clientSha256, [PLUGIN_PACKAGE_FILES.style]: styleSha256 } = files;
  const read = (path: string) => { try { return readSnapshotFile(join(code, path), MAX_STAGED_FILE_BYTES); } catch { return null; } };
  const localePacks = pluginLocaleReader(manifest, path => read(path)?.toString("utf8") ?? null);
  const release: InstalledRelease = {
    pluginId: manifest.plugin_uuid, digest: stagedBuildDigest(code), directory: code, publishedAt: new Date().toISOString(),
    packaged: { manifest, localePacks, ...packagedBodies(manifest, read), code: { entrySha256: createHash("sha256").update(readFileSync(join(code, PLUGIN_PACKAGE_FILES.entry))).digest("hex"), ...(clientSha256 ? { clientSha256 } : {}), ...(styleSha256 ? { styleSha256 } : {}) } },
  };
  return { definition: codePackageDefinition(release, ports), files };
}

/** What the draft calls of other plugins: what its Manifest requires and what its plan names, less its own actions. */
function neededActions(draft: SandboxDraftRef, manifest: PluginManifest): ReadonlySet<string> {
  const own = new Set(manifest.actions?.map(({ capability_id }) => capability_id));
  return new Set([...(manifest.requires ?? []).map(({ capability_id }) => capability_id), ...draft.needs ?? []].filter(id => !own.has(id)));
}

/** The plugins the Home has installed that offer one of `needed`. */
const installedPackages = (home: string, needed: ReadonlySet<string>): InstalledPackageRef[] => [...homeInstallationDirectory(home).values()].flatMap(({ manifest, record }) =>
  record?.package_digest && isAvailableInstallState(record) && manifest?.actions?.some(({ capability_id }) => needed.has(capability_id)) ? [{ manifest, package_digest: record.package_digest }] : []);

/** The copy of the draft's plugin the Home has installed, or that wrote the data which was kept as it was uninstalled; none where that is gone. */
function installedCopy(home: string, pluginUuid: string): InstalledRelease | undefined {
  const { record } = homeInstallationDirectory(home).get(pluginUuid) ?? {};
  if (!record?.package_digest) return undefined;
  return record.state !== "uninstalled" ? new PluginPackageStore(home).installed(record) : keptCopy(home, record);
}

/** Each thing found in a space as the person reads it, before they let the version in. */
const FOUND_WORDS: Readonly<Record<Exclude<StudioRehearsalFinding["code"], "read-unanswered" | "no-room">, string>> = {
  "rows-left": "workbench.plugin-update.found.rows-left", "start-failed": "workbench.plugin-update.found.start-failed", "row-came-back": "workbench.plugin-update.found.row-came-back",
  "restart-changed": "workbench.plugin-update.found.restart-changed", "not-tried": "workbench.plugin-update.found.not-tried",
  "entries-gone": "workbench.plugin-update.found.entries-gone", "entries-added": "workbench.plugin-update.found.entries-added", "entries-changed": "workbench.plugin-update.found.entries-changed",
  "figures-changed": "workbench.plugin-update.found.figures-changed", "read-failed": "workbench.plugin-update.found.read-failed", "read-gone": "workbench.plugin-update.found.read-gone",
  "entry-came-back": "workbench.plugin-update.found.entry-came-back", "old-table-written": "workbench.plugin-update.found.old-table-written", "columns-undone": "workbench.plugin-update.found.columns-undone",
  "row-refused": "workbench.plugin-update.found.row-refused", "reminder-refused": "workbench.plugin-update.found.reminder-refused", "import-refused": "workbench.plugin-update.found.import-refused",
  "import-forgotten": "workbench.plugin-studio.error.rehearsal-import-forgotten", "no-way-back": "workbench.plugin-update.found.no-way-back",
  "read-not-compared": "workbench.plugin-update.found.read-not-compared", "read-unfinished": "workbench.plugin-update.found.read-unfinished", "nothing-to-compare": "workbench.plugin-update.found.nothing-to-compare",
  "import-untold": "workbench.plugin-update.found.import-untold", "installed-unreadable": "workbench.plugin-update.found.installed-unreadable", "installed-does-not-start": "workbench.plugin-update.found.installed-does-not-start",
  "start-untold": "workbench.plugin-update.found.start-untold", "deletion-untold": "workbench.plugin-update.found.deletion-untold", "files-left-out": "workbench.plugin-update.found.files-left-out",
};
const foundWords = (finding: StudioRehearsalFinding, locale: string | null): string => finding.code === "no-room" ? rehearsalProblem(finding, locale).text
  : readWorkbenchText(FOUND_WORDS[finding.code as keyof typeof FOUND_WORDS], locale, textArgs({ count: finding.count ?? 1 }));

/** What is said of a try in one sentence, by the gravest thing it found. */
function rehearsalProblem(finding: StudioRehearsalFinding, locale: string | null): StudioSandboxProblem {
  const { code } = finding;
  if (code === "no-room") return { code, text: readWorkbenchText("workbench.plugin-studio.error.rehearsal-no-room", locale, textArgs({ mb: Math.ceil((finding.count ?? 0) / 1_000_000) })) };
  if (code === "not-tried") return problemOf(code, "workbench.plugin-studio.error.rehearsal-not-tried", locale);
  if (stopsReplacement(finding)) return problemOf(code, "workbench.plugin-studio.error.data-left-behind", locale);
  if (code === "start-untold") return problemOf(code, "workbench.plugin-studio.error.rehearsal-start-untold", locale);
  if (code === "import-forgotten") return problemOf(code, "workbench.plugin-studio.error.rehearsal-import-forgotten", locale);
  return isDifference(finding) ? problemOf(code, "workbench.plugin-studio.error.rehearsal-differs", locale) : problemOf(code, "workbench.plugin-studio.error.rehearsal-untold", locale);
}

/** The try as the team and the renewal of a trial are told it: nothing of what the person keeps, their spaces' names included, is in it. */
function rehearsalSaid({ spaces }: StudioRehearsalView, locale: string | null): StudioRehearsal {
  const foundIn = (held: boolean) => spaces.flatMap(({ held_back, findings }) => held === !!held_back ? findings.filter(finding => !isNote(finding)) : []);
  const first = (all: readonly StudioRehearsalFinding[], held: boolean) => all.find(stopsReplacement) ?? spaces.find(one => held === !!one.held_back && mayNotStart(one.findings))?.findings.find(({ code }) => code === "start-untold") ?? all.find(({ code }) => code === "import-forgotten") ?? all.find(isDifference) ?? all[0];
  const all = foundIn(false), now = first(all, false), once_kept = first(foundIn(true), true);
  return {
    ok: !all.some(stopsReplacement), alike: !all.length,
    problems: [...(now ? [rehearsalProblem(now, locale)] : []), ...(once_kept ? [{ ...rehearsalProblem(once_kept, locale), held_back: true as const }] : [])],
    spaces: spaces.map(({ place, held_back, started_ms, findings }) => ({ place, ...(held_back ? { held_back } : {}), ...(started_ms === undefined ? {} : { started_ms }), findings: findings.map(({ told: _told, ...finding }) => finding) })),
  };
}

/** What the draft's Manifest declares the action takes. The extension process offers no action the Manifest does not declare. */
const declaredInput = (manifest: PluginManifest, capabilityId: string): ActionSchema =>
  manifest.actions?.find(action => action.capability_id === capabilityId)?.action?.input_schema ?? {};

/** `from`: the draft's page, which reaches what its plugin may; whoever tests the draft may also call a plugin beside it, to give it something to work with. */
async function invokeRunningSandbox(running: Running, locale: string | null, call: StudioSandboxPageCall, from: "page" | "tester", signal?: AbortSignal): Promise<StudioSandboxCall> {
  const { space } = running, draft = running.plugin!, asked = call.provider_id ?? draft.context.provider_id;
  // What a call asked for elsewhere, of a model above all, is called off as the sandbox goes.
  const until = signal ? AbortSignal.any([signal, running.ended.signal]) : running.ended.signal;
  const owner = asked === draft.context.provider_id ? draft.definition : undefined, manifest = owner?.manifest ?? running.beside.find(plugin => plugin.manifest.plugin_uuid === asked && plugin.problem === undefined)?.manifest;
  const refused = (code: string, key: string, error?: unknown, owner?: PluginDefinition, by: Pick<StudioSandboxProblem, "refused_by" | "fields"> = {}): StudioSandboxCall => ({ ok: false, error: { ...problemOf(code, key, locale, error, owner, owner && running.code), ...by }, invalidated: [], ...keptOf() });
  const keptOf = () => { const kept = space.kept(locale); return kept.length ? { kept } : {}; };
  // What the platform of the room does: for the draft's page what the draft calls of it, for whoever tests the draft what there is to see of that too.
  const platform = manifest ? undefined : running.platform.find(({ provider_id }) => provider_id === asked), done = platform?.actions.find(({ capability_id, wanted }) => capability_id === call.capability_id && (wanted || from === "tester"));
  if (!manifest && !platform) return refused("actions.forbidden", "common.error.forbidden");
  if (!done && !manifest?.actions?.some(({ capability_id }) => capability_id === call.capability_id)) return refused("action-missing", "common.error.not-found");
  // The input is held to the action's own contract as an installed call's is (kernel `assertActionInput`): what it refuses after installing it refuses here.
  let input: unknown;
  try { input = assertActionInput(done ? done.action.input_schema ?? {} : declaredInput(manifest!, call.capability_id), call.input); }
  catch (error) { return refused(error instanceof ActionError ? error.code : "action-failed", "common.error.invalid", error, owner, byDeclaration(error)); }
  const stale = space.invalidated(draft), before = stale.length;
  const observed = from === "page" && owner ? running.observed : undefined;
  running.page = call.page;
  try {
    const output = await raced(from === "page" ? space.pageCall(draft, { ...call, provider_id: asked, input }, locale, until) : done ? done.call(input, until) : space.call(manifest!, { capability_id: call.capability_id, input }, locale, until), until);
    if (running.active && observed && running.observed === observed) observed(call.capability_id);
    const settled = manifest && settledInvalidation(manifest, call.capability_id, input, output);
    if (settled && running.active) announceChange(running, manifest.plugin_uuid, settled.target);
    return { ok: true, output, invalidated: stale.slice(before), ...keptOf() };
  } catch (error) {
    return { ...refused(error instanceof ActionError ? error.code : "action-failed", "common.error.internal", error, owner, ownRefusal(error) ? { refused_by: owner && space.refusedBeside(error.code) ? "beside" : "plugin" } : {}), invalidated: stale.slice(before) };
  } finally { running.page = undefined; }
}

/** The contribution that draws the draft's stage, or its first one: what opens in the preview. */
export const previewContribution = (manifest: PluginManifest, contributions: readonly UiPageContribution[]): UiPageContribution | undefined =>
  contributions.find(item => item.descriptor.contribution_id === stageContributionId(manifest)) ?? contributions[0];

/** The page that opens the plugin, where the Host would not find it: the draft starts all the same, and then opens neither here nor installed. */
function lostPage(manifest: PluginManifest, views: readonly UiPageContribution[], locale: string | null): StudioSandboxProblem | undefined {
  const id = stageContributionId(manifest), view = views.find(({ descriptor }) => descriptor.contribution_id === id);
  const surface = view && (stageOpeningView(manifest)?.stage_surfaces ?? ["workbench"]).find(name => !isMainStage(view, name));
  return surface === undefined ? undefined : { ...problemOf("page-surface", "workbench.plugin-studio.error.page-surface", locale),
    detail: `${id} must declare exactly one surface ${JSON.stringify({ surface_id: surface, target_slot_id: "workbench.main", format: "declarative-html" })}. It declares ${JSON.stringify(view!.descriptor.surfaces ?? [])}.` };
}

/** One stage or object read, by the rules and in the shape of `handlePluginStageDataHttp`. A sandbox has no artifacts and no other plugins. */
async function readRunningStage(running: Running, locale: string | null, address: URL, signal?: AbortSignal): Promise<StudioSandboxCall> {
  const { manifest } = running.definition, view = previewContribution(manifest, running.plugin?.contribution.views ?? []);
  const target = stageRequest(address), object = target?.object;
  const action = target?.plugin === manifest.plugin_uuid ? object ? stageObjectAction(manifest) : stageDataAction(manifest) : undefined;
  if (!action || !view) throw new ActionError("actions.missing", "Draft did not declare this stage read", { text_key: "common.error.not-found" });
  const input = stageReadInput(manifest, view, address, object);
  const read = await invokeRunningSandbox(running, locale, { capability_id: action.capability_id, input: object ? { ...input, object_id: object.id } : input }, "page", signal);
  if (!read.ok) return read;
  const facts = object ? undefined : stageOpeningView(manifest)?.stage_data?.context;
  return { ...read, output: { producer: running.instanceId, page: { data: read.output, request: input, object, ...(facts ? { context: { creatable_kinds: [] } } : {}) } } };
}

class StudioSandbox implements StudioSandboxPort {
  readonly #home: string;
  readonly #codeRoot: string;
  readonly #tempParent: string;
  readonly #prefix: string;
  readonly #room: SandboxRoom;
  #dataRoot: string | undefined;
  readonly #running = new Map<string, Running>();
  readonly #rehearsals = new Map<string, Rehearsing>();
  readonly #told = new Map<string, Rehearsed>();
  /** What looks where a plugin would not start, each until it has let go of its copies. */
  readonly #shutOuts = new Map<AbortController, Promise<void>>();
  #space: SpaceHeld | undefined;
  /** Who still waits for a copy of a space that has not been begun: leaving or deleting the draft takes it out. */
  readonly #asked = new Set<{ readonly buildUuid: string; readonly partitionId: string }>();
  /** The copies of spaces that are on their way out. */
  #leaving: Promise<void> = Promise.resolve();
  readonly #stopLooking: () => void;
  #held = 0;
  #endingCopies: Promise<void> = Promise.resolve();
  readonly #stopping = new Set<Promise<void>>();
  readonly #queues = new Map<string, DraftQueue>();
  #closed = false;
  #closing: Promise<void> | undefined;

  constructor(home: string, private readonly options: StudioSandboxOptions) {
    this.#home = realpathSync(home);
    this.#codeRoot = join(this.#home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY);
    this.#tempParent = realpathSync(options.dataRoot ?? tmpdir());
    this.#prefix = `${DATA_PREFIX}${homeKey(this.#home)}-`;
    this.#room = new SandboxRoom(pluginHomeFor(this.#home), () => this.#data());
    this.#stopLooking = onSpacesChanged(this.#home, () => { this.#spaceOpen(); });
  }

  #data(): string {
    if (this.#dataRoot) return this.#dataRoot;
    const dir = realpathSync(mkdtempSync(join(this.#tempParent, this.#prefix)));
    try { writeFileSync(pidFile(this.#tempParent, basename(dir)), `${process.pid}\n`, { mode: 0o600, flag: "wx" }); } catch { /* best-effort owner marker */ }
    return this.#dataRoot = dir;
  }

  #queued<T>(sandbox: StudioSandboxRef, work: (queue: DraftQueue) => Promise<T>): Promise<T> {
    try { checkSandboxBuildUuid(sandbox.build_uuid); } catch (error) { return Promise.reject(error); }
    return this.#onQueue(sandboxKey(sandbox), work);
  }

  #onQueue<T>(key: string, work: (queue: DraftQueue) => Promise<T>): Promise<T> {
    if (this.#closed) return Promise.reject(stopped());
    const queue = this.#queues.get(key) ?? { tail: Promise.resolve() };
    const next = queue.tail.catch(() => undefined).then(() => work(queue));
    queue.tail = next;
    this.#queues.set(key, queue);
    void next.finally(() => { if (this.#queues.get(key)?.tail === next) this.#queues.delete(key); }).catch(() => undefined);
    return next;
  }

  start(draft: SandboxDraftRef, signal?: AbortSignal): Promise<StudioSandboxReport> {
    return raced(this.#queued(draft, queue => this.#start(draft, queue, signal)), signal);
  }

  invoke(draft: Parameters<StudioSandboxPort["invoke"]>[0], call: Parameters<StudioSandboxPort["invoke"]>[1], signal?: AbortSignal): Promise<StudioSandboxCall> {
    const key = sandboxKey(draft);
    return raced(this.#queued(draft, async queue => {
      signal?.throwIfAborted();
      if (this.#queues.get(key) !== queue || !this.#running.get(key)?.plugin) {
        const report = await this.#start(draft, queue, signal);
        if (!report.ok) return { ok: false, error: report.problems[0] ?? problemOf("not-started", "workbench.plugin-studio.error.start-failed", draft.locale), invalidated: [] };
      }
      signal?.throwIfAborted();
      const running = this.#running.get(key);
      if (!running?.plugin) return { ok: false, error: resetProblem(draft.locale), invalidated: [] };
      return invokeRunningSandbox(running, draft.locale, call, "tester", signal);
    }), signal);
  }

  preview(draft: Parameters<StudioSandboxPort["preview"]>[0], signal?: AbortSignal): Promise<StudioSandboxPreview> {
    const key = sandboxKey(draft);
    return raced(this.#queued(draft, async queue => {
      signal?.throwIfAborted();
      let current = this.#queues.get(key) === queue ? this.#running.get(key) : undefined;
      const nextDigest = existsSync(draft.build) ? stagedBuildDigest(draft.build) : null;
      if (!current?.plugin || !current.active || nextDigest === null || current.buildDigest !== nextDigest) {
        const report = await this.#start(draft, queue, signal);
        if (!report.ok) return failedSandboxPreview(draft, report.problems);
        current = this.#running.get(key);
      }
      signal?.throwIfAborted();
      if (!current?.plugin || !current.active) return failedSandboxPreview(draft, [resetProblem(draft.locale)]);
      return this.#previewOf(current, draft);
    }), signal);
  }

  #previewOf(current: Running, draft: Pick<SandboxDraftRef, "build_uuid" | "plugin_uuid" | "locale">): StudioSandboxPreview {
    const preview_url = `/studio-sandbox/${encodeURIComponent(draft.build_uuid)}?i=${encodeURIComponent(current.instanceId)}&k=${studioSandboxPreviewKey(draft.build_uuid, current.instanceId)}`;
    const client_url = sandboxFileUrl(current, PLUGIN_PACKAGE_FILES.client);
    return {
      ok: true, problems: [], build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid,
      version: current.version, instance_id: current.instanceId, has_client: client_url !== undefined, preview_url,
      ...(client_url ? { client_url } : {}),
      actions: current.space.offered(current.plugin!, draft.locale),
      views: (current.plugin!.contribution.views ?? []).map(view => view.descriptor.contribution_id),
    };
  }

  /** One try of a draft's build in the installed one's place at a time: whoever asks for the same one meanwhile waits for it, and it goes on for as long as one of them does. */
  async rehearse(draft: SandboxDraftRef, signal?: AbortSignal): Promise<StudioRehearsal> {
    checkSandboxBuildUuid(draft.build_uuid);
    if (this.#closed) throw stopped();
    const installed = installedCopy(this.#home, draft.plugin_uuid), parsed = parseDraftBuildManifest(draft);
    if (!installed) return { ok: false, alike: false, problems: [problemOf("not-installed", "common.error.not-found", draft.locale)], spaces: [] };
    if (!parsed.ok) return { ok: false, alike: false, problems: parsed.report.problems, spaces: [] };
    const versions = `${parsed.version} ${installed.digest}`;
    // Kept while one is under way, it runs where it was held back (`spacesCopied`).
    const stand = `${Boolean(homeInstallationDirectory(this.#home).get(draft.plugin_uuid)?.record?.trial)} ${draft.tables?.stand ?? ""} ${this.triedFor(draft.plugin_uuid)}`;
    let going: Rehearsing | undefined;
    while (!going) {
      const one = this.#rehearsals.get(draft.build_uuid);
      if (one?.versions === versions && one.stand === stand && !one.control.signal.aborted) going = one;
      else if (one) {
        // One of other versions, tables or spaces is over, and so is one that everybody gave up on.
        one.control.abort(stopped());
        await one.tried.catch(() => undefined);
        if (this.#rehearsals.get(draft.build_uuid) === one) this.#rehearsals.delete(draft.build_uuid);
        if (this.#closed) throw stopped();
      } else {
        const control = new AbortController(), begun = going = { versions, stand, control, waiting: 0, tried: outsideCalls(() => this.#rehearse(draft, parsed.manifest, installed, control.signal)) };
        this.#rehearsals.set(draft.build_uuid, begun);
        void begun.tried.catch(() => undefined).finally(() => { if (this.#rehearsals.get(draft.build_uuid) === begun) this.#rehearsals.delete(draft.build_uuid); });
      }
    }
    going.waiting += 1;
    try { return rehearsalSaid(await raced(going.tried, signal), draft.locale); }
    finally { if (--going.waiting === 0) going.control.abort(cancelled()); }
  }

  async #rehearse(draft: SandboxDraftRef, manifest: PluginManifest, release: InstalledRelease, signal: AbortSignal): Promise<StudioRehearsalView> {
    const { build_uuid, plugin_uuid, locale } = draft, plugin = { plugin_uuid, install_id: installIdentity({ plugin_uuid }) };
    // What was told was of another version, or is about to be told anew.
    this.#told.delete(build_uuid);
    const own = this.#folders(build_uuid), { code } = own, folder = () => realpathSync(mkdtempSync(join(own.data, "copy-"))), discard = (gone: string) => rmSync(gone, { recursive: true, force: true });
    const ports = this.#onCopies, letGo = this.#holdCopies();
    const killOnAbort = () => { void this.#killCopiesIfSole(); };
    signal.addEventListener("abort", killOnAbort, { once: true });
    try {
      const { definition: next } = stageDraftDefinition(draft.build, code, manifest, ports), installed = codePackageDefinition(release, ports);
      const spaces: StudioRehearsalView["spaces"][number][] = [], otherwise = new Map<string, ReadonlySet<string>>();
      for (const [index, space] of spacesCopied(this.#home, plugin).entries()) {
        const into = folder(), told = { place: index + 1, ...space };
        try {
          const copy = await copyPlugin(this.#home, plugin, space, into, signal);
          const { otherwise: unsteady, ...said } = await rehearseOn(copy, { installed, next, install_id: plugin.install_id, buildUuid: build_uuid, locale, folder, discard, ...(draft.tables ? { tables: draft.tables } : {}), signal });
          if (unsteady) otherwise.set(space.partition_id, unsteady);
          spaces.push({ ...told, ...said });
        } catch (error) {
          signal.throwIfAborted();
          // What the person's own library cannot be read for is so with either version.
          spaces.push({ ...told, findings: [error instanceof NoRoomForCopy ? { code: "no-room", count: error.short } : ["SQLITE_CORRUPT", "SQLITE_NOTADB"].includes(sqliteErrorName(error) ?? "") ? { code: "installed-unreadable" } : { code: "not-tried", kind: actionErrorKind(error) }] });
        } finally { discard(into); }
      }
      const view: StudioRehearsalView = { spaces };
      this.#told.set(build_uuid, { view, otherwise });
      return view;
    } finally {
      signal.removeEventListener("abort", killOnAbort);
      try { await letGo(); } finally { discardSandboxDirs(own); }
    }
  }

  readRehearsal(buildUuid: string, locale: string | null): StudioRehearsalView | null {
    const view = this.#told.get(buildUuid)?.view;
    // Theirs to open when it was tried, it may not be now.
    return view ? { spaces: view.spaces.filter(({ partition_id }) => mayOpen(this.#home, partition_id)).map(space => ({ ...space, name: spaceName({ project_id: space.partition_id, display_name: space.name }), findings: space.findings.map(finding => isNote(finding) ? finding : { ...finding, text: foundWords(finding, locale) }) })) } : null;
  }

  triedFor(pluginUuid: string): string { return spacesCopied(this.#home, { plugin_uuid: pluginUuid, install_id: installIdentity({ plugin_uuid: pluginUuid }) }).map(({ partition_id }) => partition_id).join(" "); }

  saidOtherwise(buildUuid: string, partitionId: string): ReadonlySet<string> { return this.#told.get(buildUuid)?.otherwise.get(partitionId) ?? new Set(); }

  /**
   * Each is found out on a copy. What could not be, for want of room, of time or of what no copy has, is not said: nobody waits long for the sheet,
   * and it can be kept either way. What was found by then is the answer, and a plugin that does not stop is waited for behind it.
   */
  async shutOut(pluginUuid: string, signal: AbortSignal): Promise<readonly string[]> {
    const release = installedCopy(this.#home, pluginUuid), plugin = { plugin_uuid: pluginUuid, install_id: installIdentity({ plugin_uuid: pluginUuid }) }, names: string[] = [];
    const spaces = !release || this.#closed ? [] : spacesCopied(this.#home, plugin).filter(({ held_back, partition_id }) => held_back && mayOpen(this.#home, partition_id) && readPartitionReachSync(this.#home, partition_id)?.reachable.has(pluginUuid));
    if (!release || !spaces.length) return names;
    const definition = codePackageDefinition(release, this.#onCopies);
    if (reachesComputer(definition.manifest)) return names;
    const control = new AbortController(), over = AbortSignal.any([signal, control.signal, AbortSignal.timeout(SHUT_OUT_MS)]);
    const work = outsideCalls(() => this.#findShutOut(plugin, definition, spaces, names, over));
    this.#shutOuts.set(control, work);
    void work.catch(error => hostLog.warn("plugin-studio", "sandbox_copies_end_failed", error)).finally(() => this.#shutOuts.delete(control));
    await raced(work, over).catch(() => signal.throwIfAborted());
    return [...names];
  }

  /** Puts the names in `names` as it finds them, until `over`. */
  async #findShutOut(plugin: { readonly plugin_uuid: string; readonly install_id: string }, definition: PluginDefinition, spaces: readonly CopiedSpace[], names: string[], over: AbortSignal): Promise<void> {
    const letGo = this.#holdCopies();
    const killOnAbort = () => { void this.#killCopiesIfSole(); };
    over.addEventListener("abort", killOnAbort, { once: true });
    const startIn = async (space: CopiedSpace) => {
      const into = realpathSync(mkdtempSync(join(this.#data(), "copy-")));
      try {
        const { files_left_out } = await copyPlugin(this.#home, plugin, space, into, over);
        return { files_left_out, ...await startOn(into, definition, { partition_id: space.partition_id, install_id: plugin.install_id, signal: over }) };
      } finally { rmSync(into, { recursive: true, force: true }); }
    };
    let here: StartOnCopy | undefined;
    try {
      for (const space of spaces) {
        if (over.aborted) break;
        try {
          const there = await startIn(space);
          if (there.starts || there.files_left_out) continue;
          // One that does not start on a copy of the space it runs in either wants something that no copy has.
          here ??= await startIn({ partition_id: PERSONAL_SPACE_PROJECT_ID, name: "" });
          if (here.starts && !wantedMore(there, here)) names.push(space.name);
        } catch { /* There was no room for it, or no time. */ }
      }
    } finally { over.removeEventListener("abort", killOnAbort); await letGo(); }
  }

  /** The spaces the person may pick, and in which of them each of the plugins the draft declares it works with is used. */
  async spaces(draft: SandboxDraftRef): Promise<readonly StudioSpace[]> {
    const parsed = parseDraftBuildManifest(draft), beside = parsed.ok ? this.#declared(parsed.manifest).map(({ manifest }) => manifest) : [];
    return (await openSpaces(this.#home, draft.locale, [{ plugin_uuid: draft.plugin_uuid }, ...beside])).map(({ partition_id, name, uses }) => ({ space: partition_id, name, uses: beside.map(manifest => ({ name: nameOf(this.#home, manifest, draft.locale), used: uses.has(manifest.plugin_uuid) })),
      ...(uses.has(draft.plugin_uuid) ? { has: true as const } : {}), ...(this.#space?.buildUuid === draft.build_uuid && this.#space.space.partition_id === partition_id ? { stands: true as const } : {}) }));
  }

  /** What is installed of the plugins the draft's Manifest declares it calls. A plan is no declaration: what the team only thought of gets nothing of the person's. */
  #declared(manifest: PluginManifest): InstalledPackageRef[] {
    return installedPackages(this.#home, new Set((manifest.requires ?? []).map(({ capability_id }) => capability_id))).filter(({ manifest: { plugin_uuid } }) => plugin_uuid !== manifest.plugin_uuid);
  }

  /**
   * The draft's build on a copy of that space: the one that stands, with all that was tried on it, or a new one, for which another has to go. Whoever
   * asks may leave: what is under way comes to its end, and goes like any copy that nobody looks at.
   */
  trySpace(draft: SandboxDraftRef, partitionId: string, again: boolean, signal?: AbortSignal): Promise<StudioSpacePreview> {
    checkSandboxBuildUuid(draft.build_uuid);
    const same = () => this.#space?.buildUuid === draft.build_uuid && this.#space.space.partition_id === partitionId, asked = { buildUuid: draft.build_uuid, partitionId };
    // One stands at a time: what was asked for before it is not begun any more.
    for (const other of this.#asked) if (other.buildUuid !== asked.buildUuid || other.partitionId !== partitionId) this.#asked.delete(other);
    this.#asked.add(asked);
    if (again || !same()) void this.#dropSpace();
    return raced(this.#onQueue(SPACE, async () => {
      if (!same()) await this.#dropSpace();
      const parsed = parseDraftBuildManifest(draft);
      if (!parsed.ok) return this.#spaceNot(draft, parsed.report.problems);
      const packages = this.#declared(parsed.manifest), space = (await openSpaces(this.#home, draft.locale, packages.map(({ manifest }) => manifest))).find(one => one.partition_id === partitionId);
      if (this.#closed || !this.#asked.has(asked)) throw stopped();
      if (!space) { await this.#dropSpace(); throw new ActionError("actions.missing", "The person has no such space", { text_key: "common.error.not-found" }); }
      const held = this.#space, work = held ? this.#renewSpace(held, draft, parsed, packages) : this.#makeSpace(draft, parsed, packages, space);
      if (this.#space) this.#space.work = work.then(() => undefined, () => undefined);
      return work;
    }).finally(() => { this.#asked.delete(asked); }), signal);
  }

  /** `partitionId`: the draft's copy of that space alone; without it, whichever it has. */
  async leaveSpace(buildUuid: string, partitionId?: string): Promise<void> {
    const left = (build: string, space: string) => build === buildUuid && (partitionId === undefined || space === partitionId), held = this.#space;
    for (const asked of this.#asked) if (left(asked.buildUuid, asked.partitionId)) this.#asked.delete(asked);
    if (held && left(held.buildUuid, held.space.partition_id)) await this.#dropSpace();
  }

  /** From here on it is gone for whoever asks; its files and its processes go as soon as what runs on it has stopped. */
  #dropSpace(): Promise<void> {
    const held = this.#space;
    if (!held) return this.#leaving;
    this.#space = undefined;
    held.control.abort(stopped());
    held.running.active = false;
    held.running.ended.abort();
    const killing = this.#killCopiesIfSole();
    const gone = Promise.all([killing, held.work]).then(() => this.#remove(held.running)).catch(() => hostLog.warn("plugin-studio", "space_copy_close_failed"));
    return this.#leaving = Promise.all([this.#leaving, gone]).then(() => undefined);
  }

  /** The copy of a space goes as soon as the person may no longer open the space. */
  #spaceOpen(): boolean {
    if (!this.#space) return false;
    if (mayOpen(this.#home, this.#space.space.partition_id)) return true;
    void this.#dropSpace();
    return false;
  }

  async #makeSpace(draft: SandboxDraftRef, { manifest, version }: ParsedBuild, packages: readonly InstalledPackageRef[], space: OpenSpace): Promise<StudioSpacePreview> {
    const { build_uuid, plugin_uuid, locale } = draft, plugin = { plugin_uuid, install_id: installIdentity(draft) }, person = pluginHomeFor(this.#home);
    try { SpaceCopy.assertFits(this.#home, space, plugin, packages.map(one => one.manifest), this.#tempParent); }
    catch (error) { return this.#spaceFailed(draft, error, "copy"); }
    const own = this.#folders(build_uuid);
    let staged: ReturnType<typeof stageDraftDefinition>;
    try { staged = stageDraftDefinition(draft.build, own.code, manifest, this.#onCopies); }
    catch (error) { discardSandboxDirs(own); return this.#spaceFailed(draft, error, "stage"); }
    const copy = new SpaceCopy(person, space, own.data), letGo = this.#holdCopies(), control = new AbortController(), { signal } = control;
    const running: Running = { key: SPACE, copy: true, buildUuid: build_uuid, instanceId: `${COPY_INSTANCE}${randomUUID()}`, buildDigest: stagedBuildDigest(draft.build), version, title: manifest.name || plugin_uuid, ...own, ...staged,
      beside: [], platform: [], followers: new Set(), ended: new AbortController(), active: true,
      leaveRoom: async () => { await copy.close(); await letGo().catch(() => hostLog.warn("plugin-studio", "sandbox_copies_end_failed")); },
      space: new SandboxSpace({ data: copy.home, buildUuid: build_uuid, home: person, copyOf: { partition_id: space.partition_id, install_id: plugin.install_id }, changed: (pluginUuid, target) => announceChange(held.running, pluginUuid, target) }) };
    const held: SpaceHeld = { buildUuid: build_uuid, space, copy, control, running, offered: [], work: Promise.resolve() };
    this.#space = held;
    let step: SpaceStep = "copy";
    try {
      await copy.take(plugin, signal);
      await this.#besideOn(held, packages);
      // Gone from them while it was copied, it is nothing they may try on.
      if (!this.#spaceOpen()) throw stopped();
      step = "start";
      running.plugin = await raced(running.space.start(staged.definition), signal);
      // Where the plugin keeps nothing yet, it starts with the tables they handed over, as any sandbox of the draft does.
      const placed = copy.empty ? await draft.tables?.place((capability_id, input) => invokeRunningSandbox(running, locale, { capability_id, input }, "tester", signal), signal) ?? [] : [];
      if (!this.#spaceOpen()) throw stopped();
      this.#unseen(running);
      return this.#spacePreview(held, draft, placed);
    } catch (error) {
      if (this.#space === held) this.#space = undefined;
      await this.#remove(running);
      if (signal.aborted) throw stopped();
      return this.#spaceFailed(draft, error, step, staged.definition, own.code);
    }
  }

  /** The draft's build now on the copy that stands. One that does not start leaves it standing, and the one before it goes on there. */
  async #renewSpace(held: SpaceHeld, draft: SandboxDraftRef, { manifest, version }: ParsedBuild, packages: readonly InstalledPackageRef[]): Promise<StudioSpacePreview> {
    const { running, control: { signal } } = held, { space, definition, plugin: previous } = running, buildDigest = stagedBuildDigest(draft.build);
    if (previous && running.buildDigest === buildDigest) return this.#spacePreview(held, draft);
    const code = mkdtempSync(join(dirname(running.code), "s-")), discard = (folder: string) => rmSync(folder, { recursive: true, force: true });
    let staged: ReturnType<typeof stageDraftDefinition>;
    try { staged = stageDraftDefinition(draft.build, code, manifest, this.#onCopies); }
    catch (error) { discard(code); return this.#spaceFailed(draft, error, "stage"); }
    let step: SpaceStep = "copy";
    try {
      await this.#besideOn(held, packages);
      step = "start";
      delete running.plugin;
      const plugin = await raced(previous ? space.replace(previous, staged.definition) : space.start(staged.definition), signal);
      signal.throwIfAborted();
      held.running = { ...running, ...staged, code, instanceId: `${COPY_INSTANCE}${randomUUID()}`, buildDigest, version, title: manifest.name || draft.plugin_uuid, plugin, followers: new Set(), ended: new AbortController() };
      running.active = false;
      running.ended.abort();
      discard(running.code);
      this.#unseen(held.running);
      return this.#spacePreview(held, draft);
    } catch (error) {
      if (!signal.aborted && !running.plugin) {
        const back = await raced(space.start(definition), signal).catch(() => undefined);
        if (back) running.plugin = back;
      }
      const failed = this.#spaceFailed(draft, error, step, staged.definition, code);
      discard(code);
      if (signal.aborted) throw stopped();
      return failed;
    }
  }

  /** Has the plugins the draft declares beside it, and those alone, each with what it keeps in the space where the space uses it. */
  async #besideOn(held: SpaceHeld, packages: readonly InstalledPackageRef[]): Promise<void> {
    const { copy, running } = held;
    await copy.bring(packages, held.control.signal);
    for (const withdraw of held.offered.splice(0)) withdraw();
    for (const plugin of copy.beside) if (plugin.problem === undefined) held.offered.push(running.space.offer(plugin));
    running.beside = copy.beside;
  }

  #spacePreview({ running, space, copy }: SpaceHeld, draft: SandboxDraftRef, placed: readonly StudioSandboxPlaced[] = []): StudioSpacePreview {
    const { locale } = draft;
    return { ...this.#previewOf(running, draft), space_name: space.name, ...(placed.length ? { placed } : {}), beside: copy.beside.map(({ manifest, problem }) => ({
      name: nameOf(this.#home, manifest, locale), state: problem !== undefined ? "stopped" : space.uses.has(manifest.plugin_uuid) ? "brought" : "empty",
      ...(problem === undefined ? {} : { problem: problemOf("start-failed", "workbench.plugin-studio.error.start-failed", locale, problem) }) })) };
  }

  /** Why there is none, or not with this build: at which step, and for the person's own page what was said there. */
  #spaceFailed(draft: SandboxDraftRef, error: unknown, step: SpaceStep, owner?: PluginDefinition, staged?: string): StudioSpacePreview {
    const { locale } = draft, short = error instanceof NoRoomForCopy ? error.short : undefined;
    return this.#spaceNot(draft, [short !== undefined ? rehearsalProblem({ code: "no-room", count: short }, locale) : problemOf(`${step}-failed`, SPACE_STEPS[step], locale, error, step === "start" ? owner : undefined, staged)], short);
  }
  #spaceNot(draft: SandboxDraftRef, problems: readonly StudioSandboxProblem[], short?: number): StudioSpacePreview {
    return { ...failedSandboxPreview(draft, problems), beside: [], ...(short === undefined ? {} : { short }), ...(this.#space ? { space_name: this.#space.space.name, stands: true } : {}) };
  }

  /** A copy goes once nobody looks at it; a page that is loaded again is back before then. */
  #unseen(running: Running): void {
    setTimeout(() => { if (running.active && !running.followers.size) void (running === this.#space?.running ? this.#dropSpace() : this.#remove(running)).catch(error => hostLog.warn("plugin-studio", "sandbox_copy_close_failed", error)); }, COPY_UNSEEN_MS).unref();
  }

  readPreviewFile(file: SandboxPageFile, buildUuid: string, instanceId: string | null, version: string | null, key: string | null): Buffer | null {
    if (!isUuid(buildUuid) || !instanceId || !version || !key) return null;
    const running = this.#instance(buildUuid, instanceId);
    if (!running?.active || running.files[file] !== version) return null;
    if (!secretMatches(studioSandboxClientKey(buildUuid, instanceId, version, file), key)) return null;
    try {
      const bytes = readSnapshotFile(join(running.code, file), MAX_STAGED_FILE_BYTES);
      return createHash("sha256").update(bytes).digest("hex") === version ? bytes : null;
    } catch { return null; }
  }

  /** An address names a draft and one instance of it, whichever of the draft's sandboxes that runs in. */
  #instance(buildUuid: string, instanceId: string): Running | undefined {
    return [...this.#running.values(), ...this.#space ? [this.#space.running] : []].find(running => running.buildUuid === buildUuid && running.instanceId === instanceId);
  }

  /** The running instance a preview address was signed for; a reset or a new start leaves none (C-09). */
  #previewed(buildUuid: string, instanceId: string | null, key: string | null): Running | null {
    if (!isUuid(buildUuid) || !instanceId || !key || !secretMatches(studioSandboxPreviewKey(buildUuid, instanceId), key)) return null;
    const running = this.#instance(buildUuid, instanceId);
    if (running && running === this.#space?.running && !this.#spaceOpen()) return null;
    return running?.active && running.plugin ? running : null;
  }

  readPreviewMeta(buildUuid: string, instanceId: string | null, key: string | null): StudioSandboxPreviewMeta | null {
    const running = this.#previewed(buildUuid, instanceId, key);
    if (!running) return null;
    const client_url = sandboxFileUrl(running, PLUGIN_PACKAGE_FILES.client), style_url = sandboxFileUrl(running, PLUGIN_PACKAGE_FILES.style);
    return {
      build_uuid: buildUuid, plugin_uuid: running.definition.manifest.plugin_uuid, instance_id: running.instanceId, title: running.title,
      ...(client_url ? { client_url } : {}), ...(style_url ? { style_url } : {}), manifest: running.definition.manifest,
      contributions: running.plugin!.contribution.views ?? [], words: installedLocalePacks(running.definition),
    };
  }

  invokePreview(
    buildUuid: string, instanceId: string | null, key: string | null, locale: string | null,
    call: StudioSandboxPageCall, signal?: AbortSignal,
  ): Promise<StudioSandboxCall | null> {
    return this.#onPreviewed(buildUuid, instanceId, key, running => invokeRunningSandbox(running, locale, call, "page", signal), signal);
  }

  readPreviewStage(buildUuid: string, instanceId: string | null, key: string | null, locale: string | null, address: URL, signal?: AbortSignal): Promise<StudioSandboxCall | null> {
    return this.#onPreviewed(buildUuid, instanceId, key, running => readRunningStage(running, locale, address, signal), signal);
  }

  openPreview(buildUuid: string, instanceId: string | null, key: string | null, locale: string | null, { surface, id }: { readonly surface: string; readonly id?: string }, signal?: AbortSignal): Promise<StudioSandboxOpened | null> {
    return this.#onPreviewed(buildUuid, instanceId, key, async running => {
      const there = running.beside.find(({ manifest: { plugin_uuid, presentation }, problem }) => problem === undefined && (plugin_uuid === surface || presentation?.objects?.some(({ kind }) => kind === surface)));
      if (!there) return { opens: false, text: readWorkbenchText("workbench.plugin-studio.preview.unavailable", locale) };
      const plugin = nameOf(this.#home, there.manifest, locale), entry = id === undefined ? undefined : await there.entry(id, signal);
      return entry === null ? { opens: false, text: readWorkbenchText("workbench.plugin-studio.preview.opens-nothing", locale, textArgs({ plugin })) }
        : { opens: true, text: entry ? readWorkbenchText("workbench.plugin-studio.preview.opens-entry", locale, textArgs({ plugin, title: entry.title })) : readWorkbenchText("workbench.plugin-studio.preview.opens-plugin", locale, textArgs({ plugin })) };
    }, signal);
  }

  async #onPreviewed<T>(buildUuid: string, instanceId: string | null, key: string | null, work: (running: Running) => Promise<T>, signal?: AbortSignal): Promise<T | null> {
    const shown = this.#previewed(buildUuid, instanceId, key);
    if (!shown) return null;
    return raced(this.#onQueue(shown.key, async () => {
      signal?.throwIfAborted();
      const running = this.#previewed(buildUuid, instanceId, key);
      return running && work(running);
    }), signal);
  }

  followPreview(buildUuid: string, instanceId: string | null, key: string | null, changed: (frame: ShellEventFrame) => void) {
    const running = this.#previewed(buildUuid, instanceId, key);
    if (!running) return null;
    running.followers.add(changed);
    return { ended: running.ended.signal, stop: () => { running.followers.delete(changed); if (running.copy) this.#unseen(running); } };
  }

  async reset(sandbox: StudioSandboxRef): Promise<void> {
    checkSandboxBuildUuid(sandbox.build_uuid);
    await this.#drop(sandboxKey(sandbox));
  }

  instance(sandbox: StudioSandboxRef): string | null {
    const current = this.#running.get(sandboxKey(sandbox));
    return current?.active && current.plugin ? current.instanceId : null;
  }

  async observePage(sandbox: StudioSandboxRef, capability: string, check: () => Promise<boolean>) {
    const current = this.#running.get(sandboxKey(sandbox));
    if (!current?.active || !current.plugin || current.observed) return { visible: false, completed: false };
    let completed = false, told = () => {};
    const done = new Promise<void>(resolve => { told = resolve; });
    current.observed = id => { if (id === capability) { completed = true; told(); } };
    try {
      const visible = await check();
      // A page may show what comes of it first and keep it a moment later, as one does that waits for a scroll to end.
      if (visible && !completed) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([done, new Promise<void>(resolve => { timer = setTimeout(resolve, KEEPS_WITHIN_MS); })]);
        clearTimeout(timer);
      }
      return { visible, completed };
    } finally { delete current.observed; }
  }

  /** Restart just the draft in its room. Unlike reset/start, this keeps the database, peers and seed history. One that does not start on what it kept says why, and is over. */
  reopen(draft: SandboxDraftRef, signal?: AbortSignal): Promise<StudioSandboxProblem | null> {
    const key = sandboxKey(draft);
    return raced(this.#queued(draft, async queue => {
      signal?.throwIfAborted();
      const current = this.#running.get(key), stands = () => this.#queues.get(key) === queue && this.#running.get(key) === current && current?.active === true;
      if (!current?.plugin || !stands()) throw stopped();
      const previous = current.plugin;
      delete current.plugin;
      try {
        current.plugin = await current.space.replace(previous, current.definition);
        if (!stands()) throw stopped();
        return null;
      } catch (error) {
        // Reset or started anew meanwhile, it was stopped: that it did not start says nothing of the plugin.
        if (!stands()) throw error;
        const problem = problemOf("start-failed", "workbench.plugin-studio.error.start-failed", draft.locale, error, current.definition, current.code);
        await this.#remove(current);
        return problem;
      }
    }), signal);
  }

  running(sandbox: StudioSandboxRef): string | null {
    const running = this.#running.get(sandboxKey(sandbox));
    return running?.active && running.plugin ? running.version : null;
  }

  kept(sandbox: StudioSandboxRef, locale: string | null) {
    const running = this.#running.get(sandboxKey(sandbox));
    return running?.active ? running.space.kept(locale) : [];
  }

  async clear(buildUuid: string): Promise<void> {
    checkSandboxBuildUuid(buildUuid);
    this.#told.delete(buildUuid);
    const going = this.#rehearsals.get(buildUuid);
    going?.control.abort(stopped());
    await Promise.all([going?.tried.catch(() => undefined), this.leaveSpace(buildUuid)]);
    const ofDraft = (key: string) => key === buildUuid || key.startsWith(`${buildUuid}/`);
    await Promise.all([...new Set([...this.#running.keys(), ...this.#queues.keys()])].filter(ofDraft).map(key => this.#drop(key)));
  }

  async #drop(key: string): Promise<void> {
    this.#queues.delete(key);
    const running = this.#running.get(key);
    if (running) await this.#remove(running);
  }

  async #remove(running: Running): Promise<void> {
    if (this.#running.get(running.key) === running) this.#running.delete(running.key);
    const stopping = stopRunningSandbox(running);
    this.#stopping.add(stopping);
    try { await stopping; } finally { this.#stopping.delete(stopping); }
    discardSandboxDirs(running);
  }

  close(): Promise<void> { return this.#closing ??= this.#close(); }

  async #close(): Promise<void> {
    this.#closed = true;
    this.#queues.clear();
    this.#told.clear();
    this.#stopLooking();
    for (const control of [...Array.from(this.#rehearsals.values(), one => one.control), ...this.#shutOuts.keys()]) control.abort(stopped());
    await Promise.allSettled([this.#dropSpace(), ...Array.from(this.#rehearsals.values(), ({ tried }) => tried), ...this.#shutOuts.values(), ...this.#stopping, ...Array.from(this.#running.keys(), key => this.#drop(key))]);
    await this.#room.close();
    this.clearLeftovers();
  }

  clearLeftovers(): void {
    rmSync(this.#codeRoot, { recursive: true, force: true });
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    const owned = (stat: ReturnType<typeof lstatSync>) => stat !== undefined && !stat.isSymbolicLink() && (uid === null || stat.uid === uid);
    const unlinkBestEffort = (target: string, recursive = false) => {
      try { rmSync(target, { recursive, force: true }); } catch { /* raced with another process or not owned */ }
    };
    const entries = readdirSync(this.#tempParent);
    const removed = new Set<string>();
    for (const name of entries) {
      if (!DATA_DIR_PATTERN.test(name)) continue;
      const path = join(this.#tempParent, name), stat = lstatSync(path, { throwIfNoEntry: false });
      if (!owned(stat) || !stat!.isDirectory()) continue;
      const marker = pidFile(this.#tempParent, name);
      if (name.startsWith(this.#prefix)) {
        rmSync(path, { recursive: true, force: true });
        const mStat = lstatSync(marker, { throwIfNoEntry: false });
        if (owned(mStat) && mStat!.isFile()) unlinkBestEffort(marker);
        removed.add(name);
        continue;
      }
      // A crashed sandbox temp dir from another Home that never signed back in: remove once its owner process is dead.
      const mStat = lstatSync(marker, { throwIfNoEntry: false });
      if (!owned(mStat) || !mStat!.isFile()) continue;
      let pidText = "";
      try { pidText = readFileSync(marker, "utf8").trim(); } catch { continue; }
      if (!/^\d+$/u.test(pidText)) continue;
      const pid = Number.parseInt(pidText, 10);
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && !isPidAlive(pid)) {
        unlinkBestEffort(path, true);
        unlinkBestEffort(marker);
        removed.add(name);
      }
    }
    for (const name of entries) {
      if (!name.startsWith(PID_PREFIX)) continue;
      const dirName = name.slice(PID_PREFIX.length);
      if (removed.has(dirName) || existsSync(join(this.#tempParent, dirName))) continue;
      const path = join(this.#tempParent, name), stat = lstatSync(path, { throwIfNoEntry: false });
      if (owned(stat) && stat!.isFile()) unlinkBestEffort(path);
    }
    this.#dataRoot = undefined;
  }

  readonly #extensionHost = () => (this.options.extensionHost ?? (() => homeExtensionHost(this.#home)))();
  /** What runs on a copy runs in a process of its own (`copiesExtensionHost`), for as long as one stands. */
  readonly #onCopies: CodeDefinitionPorts = { host: () => copiesExtensionHost(this.#home), quiet: true, skipStopHook: true };

  /** When no other copy shares the copies ExtensionHost, kill it directly rather than waiting for graceful plugin stop. */
  #killCopiesIfSole(): Promise<void> {
    if (this.#held !== 1) return Promise.resolve();
    const stopping = endCopiesExtensionHost(this.#home).catch(() => undefined);
    return this.#endingCopies = this.#endingCopies.then(() => stopping);
  }

  /** Something runs on a copy from here until the answer is called. The last to end takes the process along. */
  #holdCopies(): () => Promise<void> {
    this.#held += 1;
    let over = false;
    return async () => {
      if (over) return;
      over = true;
      if (--this.#held === 0) await Promise.all([this.#endingCopies, endCopiesExtensionHost(this.#home)]);
    };
  }

  /** New folders for the code and the data of one of a draft's sandboxes. */
  #folders(buildUuid: string): { readonly code: string; readonly data: string } {
    const base = { code: join(this.#codeRoot, buildUuid), data: join(this.#data(), buildUuid) };
    mkdirSync(base.code, { recursive: true, mode: 0o700 });
    mkdirSync(base.data, { recursive: true, mode: 0o700 });
    return { code: mkdtempSync(join(base.code, "s-")), data: realpathSync(mkdtempSync(join(base.data, "s-"))) };
  }

  async #start(draft: SandboxDraftRef, queue: DraftQueue, signal?: AbortSignal): Promise<StudioSandboxReport> {
    const failed = (problem: StudioSandboxProblem): StudioSandboxReport => ({ ok: false, problems: [problem], actions: [], views: [] });
    const reset = () => failed(resetProblem(draft.locale));
    const key = sandboxKey(draft);
    signal?.throwIfAborted();
    if (this.#queues.get(key) !== queue) return reset();
    const previous = this.#running.get(key);
    if (previous) {
      await this.#remove(previous);
      signal?.throwIfAborted();
      if (this.#queues.get(key) !== queue) return reset();
    }
    const parsed = parseDraftBuildManifest(draft);
    if (!parsed.ok) return parsed.report;
    const { code, data } = this.#folders(draft.build_uuid);
    const buildDigest = stagedBuildDigest(draft.build);
    let staged: { definition: PluginDefinition; files: SandboxPageFiles };
    try { staged = stageDraftDefinition(draft.build, code, parsed.manifest, { host: this.#extensionHost, traced: true }); }
    catch (error) { discardSandboxDirs({ code, data }); return failed(problemOf("stage-failed", "workbench.plugin-studio.error.stage-failed", draft.locale, error)); }
    const { manifest, version } = parsed;
    const current: Running = {
      key, buildUuid: draft.build_uuid, instanceId: randomUUID(), buildDigest, version, files: staged.files, title: manifest.name || draft.plugin_uuid, code, data,
      definition: staged.definition, beside: [], platform: [], followers: new Set(), ended: new AbortController(), active: true,
      space: new SandboxSpace({ data, buildUuid: draft.build_uuid, home: pluginHomeFor(this.#home), changed: (pluginUuid, target) => announceChange(current, pluginUuid, target) }),
    };
    this.#running.set(key, current);
    const replaced = () => this.#running.get(key) !== current;
    try {
      const needed = neededActions(draft, manifest);
      await this.#bringBeside(current, needed, draft, signal);
      if (!replaced()) current.plugin = await current.space.start(staged.definition);
      if (replaced()) {
        await this.#remove(current);
        return reset();
      }
      const lost = lostPage(manifest, current.plugin!.contribution.views ?? [], draft.locale);
      if (lost) {
        await this.#remove(current);
        return failed(lost);
      }
      // The person's own tables are in it before anyone looks at it.
      const placed = await draft.tables?.place((capability_id, input) => invokeRunningSandbox(current, draft.locale, { capability_id, input }, "tester", signal), signal) ?? [];
      const { contribution } = current.plugin!, offered = new Set([...current.beside.flatMap(({ manifest: { actions }, problem }) => problem === undefined ? (actions ?? []).map(({ capability_id }) => capability_id) : []), ...current.platform.flatMap(({ actions }) => actions.filter(({ wanted }) => wanted).map(({ capability_id }) => capability_id))]);
      const beside: StudioSandboxPeer[] = [...current.beside.map(({ manifest: { plugin_uuid, name, actions }, problem }) => problem === undefined
        ? { plugin_uuid, name, ok: true, actions: (actions ?? []).map(({ capability_id }) => capability_id) }
        : { plugin_uuid, name, ok: false, actions: [], problem: problemOf("start-failed", "workbench.plugin-studio.error.start-failed", draft.locale, problem) }),
        ...current.platform.map(({ provider_id, title, actions }) => ({ plugin_uuid: provider_id, name: title, ok: true, actions: actions.map(({ capability_id }) => capability_id) }))];
      const absent = [...needed].filter(id => !offered.has(id));
      return {
        ok: true, version, problems: [],
        actions: (contribution.actions ?? []).map(({ capability_id }) => ({ capability_id })),
        views: (contribution.views ?? []).map(view => view.descriptor.contribution_id),
        ...(beside.length ? { beside } : {}), ...(absent.length ? { absent } : {}), ...(placed.length ? { placed } : {}),
      };
    } catch (error) {
      try { return failed(problemOf("start-failed", "workbench.plugin-studio.error.start-failed", draft.locale, error, staged.definition, code)); }
      finally { await this.#remove(current); }
    }
  }

  /** The plugins the draft works with, in the room, and what it calls of the platform. A plugin that does not start there is said to be missing; the draft starts without it, as it would without it installed. */
  async #bringBeside(current: Running, needed: ReadonlySet<string>, draft: SandboxDraftRef, signal?: AbortSignal): Promise<void> {
    if (!needed.size) return;
    const packages = installedPackages(this.#home, needed).filter(({ manifest }) => manifest.plugin_uuid !== draft.plugin_uuid && !draft.without?.includes(manifest.plugin_uuid));
    const { plugins, platform, close } = await this.#room.project(packages, signal, needed);
    current.leaveRoom = close;
    current.beside = plugins;
    current.platform = platform;
    if (current.active) {
      for (const plugin of plugins) if (plugin.problem === undefined) current.space.offer(plugin);
      for (const part of platform) current.space.offerPlatform(part);
    }
    if (!current.active) close();
  }
}

/** Each Home's sandbox. The container remembers the Home's real path, so closing finds it even once the Home is gone. */
const sandboxes = homeBinding<StudioSandbox>("studio-sandbox", {
  // Its Host closes it first (`closePluginStudioSandbox`); one left bound when the Home is let go is closed here, not lost.
  release: sandbox => { void sandbox.close().catch(error => hostLog.warn("studio", "sandbox_close_failed", error)); },
});

/** The Home's sandbox. The first call in a Host removes what an earlier run left; `closePluginStudioSandbox` removes it all on close. */
export function pluginStudioSandboxFor(home: string, options: StudioSandboxOptions = {}): StudioSandboxPort {
  const existing = sandboxes.get(home);
  if (existing) return existing;
  const sandbox = new StudioSandbox(homeTablesKey(home), options);
  sandbox.clearLeftovers();
  sandboxes.bind(home, sandbox);
  return sandbox;
}

/** Returns the active sandbox preview handle for a Home (if a sandbox has been created), without mutating or creating one. */
export const studioSandboxPreviewHandle = (home: string): StudioSandboxPreviewHandle | undefined => sandboxes.get(home);

/** Stops the Home's sandboxes and removes what they left, as the Host closes. Until that is done none is made anew, and whoever asks again waits for it too. */
export async function closePluginStudioSandbox(home: string): Promise<void> {
  const sandbox = sandboxes.get(home);
  if (!sandbox) return;
  try { await sandbox.close(); } finally { sandboxes.drop(home, sandbox); }
}
