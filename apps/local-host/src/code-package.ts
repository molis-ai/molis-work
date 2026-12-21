/**
 * Reads a code package (the install format in `PLUGIN_PACKAGE_FILES`: the standard Manifest, the plugin's code as `index.mjs`, its page as
 * an optional `client.mjs` with an optional stylesheet `client.css`, its words under `locales/`, the bodies its Manifest's methods name, and its prompts under `prompts/`) into what the Host keeps and runs.
 * It is the format every plugin is built to (the plugin studio's build writes it), and an installed plugin runs it in the ExtensionHost
 * (`extension-host/`), as any plugin does. It writes nothing: it runs after the package is checked and before the first
 * record of an install is written, and a package that does not fit stops here with `plugin.declaration_invalid`.
 *
 * What a code package asks for is what its Manifest declares, read by the install like any Manifest's (`declaredPermissions`); the
 * package itself adds nothing to it.
 */
import { Buffer } from "node:buffer";
import { isDeepStrictEqual } from "node:util";
import { workbenchPlatformText } from "@molis-ai/molis-work-app-workbench";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { declaresOnly, PLUGIN_PACKAGE_FILES, type PluginAgentBody, type PluginManifest, type PluginPackagePayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentSkillDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { PluginRetainedItem, PluginUninstallResult } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { activeLocale, pageLocale } from "@molis-ai/molis-work-host-base";
import { assertPluginLocales, pluginLocaleFilePaths, pluginLocaleReader, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { codePackageFiles, parsePluginManifest, readPackagedPrompts, readPackagedSkills, refuseDeclarations, svgIconToDataUri, type PackagedSkillBody } from "@molis-ai/molis-work-plugin-sdk";
import { createTextReader, matchLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DEFAULT_WEB_LOCALE, WEB_LOCALES, webLanguage } from "./web-locale.js";

/** Each declared method with the body its package ships, read and checked by `readPackagedSkills`: a code package's and a content package's alike. */
export function packagedMethodBodies(methods: readonly AgentSkillDeclaration[], bodies: readonly PackagedSkillBody[]): PluginAgentBody[] {
  const byId = new Map(bodies.map(item => [item.skill_id, item.body]));
  return methods.map(method => ({ entry_id: method.skill_id, name: method.name, purpose: method.summary, body: byId.get(method.skill_id)! }));
}

// Keep code-package free of ui-text-provider/preinstalled-packages: build-builtin-plugins.mjs loads it before preinstalled.json exists.
const codePackageReaders = new Map<string, ReturnType<typeof createTextReader>>();
function readCodePackageText(key: string): string {
  const locale = matchLocale(activeLocale() ?? pageLocale() ?? DEFAULT_WEB_LOCALE, WEB_LOCALES, workbenchPlatformText.default);
  let reader = codePackageReaders.get(locale);
  if (!reader) {
    const packs = [...new Set([locale, workbenchPlatformText.default])].flatMap(tag => workbenchPlatformText.pack(tag) ?? []);
    reader = createTextReader({ locale, packs, intlLocale: tag => webLanguage(tag)?.intl });
    codePackageReaders.set(locale, reader);
  }
  return reader.text({ owner: workbenchPlatformText.owner, key });
}

export interface CodePackage {
  readonly manifest: PluginManifest;
  readonly localePacks: PluginLocaleReader | null;
  /** Each declared method with the body the package ships. */
  readonly agentBodies: PluginAgentBody[];
  /** Each declared `agent.skills` entry with the body the package ships. */
  readonly agentSkillBodies?: PluginAgentBody[];
  /** The body of each of the Manifest's `prompts`, by prompt id, as the package ships it under `prompts/`. */
  readonly promptBodies: Readonly<Record<string, string>>;
  /** The plugin's code (`index.mjs`), as the package ships it. */
  readonly code: Uint8Array;
  /** The plugin's page (`client.mjs`), when it has one. */
  readonly client?: Uint8Array;
  /** The stylesheet of the plugin's pages (`client.css`), when it has one. */
  readonly style?: Uint8Array;
  /** Sanitized `data:image/svg+xml;charset=utf-8,...` URIs for declared packaged SVG icons (`C-05`), keyed by `svg_path`. */
  readonly iconDataUris?: Readonly<Record<string, string>>;
}

const refuse = (message: string, details?: ActionError["details"], cause?: unknown): never => {
  // The inner refusal stays the cause, so a developer's diagnostic still says which file or entry was wrong.
  throw new ActionError("plugin.declaration_invalid", message, { kind: "invalid", text_key: "common.error.invalid", ...(details ? { details } : {}), ...(cause === undefined ? {} : { cause }) });
};

/** A step of the reading that the Host's validators fail: the package, not the person's input, is wrong. */
function validated<T>(what: string, check: () => T): T {
  try { return check(); } catch (error) {
    const invalid = error instanceof ActionError && error.code === "plugin.declaration_invalid" ? error : undefined;
    if (invalid?.text_key) throw invalid;
    return refuse("Invalid " + what, invalid?.details, error);
  }
}

// The SDK owns the bounded problems list used by the package preview. Keep it separate from the diagnostic.
function refuseProblems(problems: Parameters<typeof refuseDeclarations>[0]): never {
  return validated("package declarations", () => refuseDeclarations(problems));
}

const utf8 = (bytes: Uint8Array): string => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

/** Words come from the installed payload, never the extracted package directory or a caller. The running reader parses a language on first use. */
function signedLocalePacks(manifest: PluginManifest, files: ReadonlyMap<string, Uint8Array>): PluginLocaleReader | null {
  const sources = new Map<string, string>();
  for (const path of pluginLocaleFilePaths(manifest)) {
    const bytes = files.get(path);
    if (bytes === undefined) continue;
    sources.set(path, validated("locale file", () => utf8(bytes)));
  }
  const read = (path: string) => sources.get(path) ?? null;
  validated("locale files", () => assertPluginLocales(manifest, read));
  return pluginLocaleReader(manifest, read);
}

export function readCodePackage(payload: PluginPackagePayload): CodePackage {
  const manifest = validated("manifest", () => parsePluginManifest(payload.manifest));
  if (declaresOnly(manifest)) refuse("Content packs cannot contain code");
  const files = new Map(payload.files.map(file => [file.path, Buffer.from(file.content_base64, "base64")] as const));
  if (files.size !== payload.files.length) refuse("Duplicate package paths");
  const prompts = readPackagedPrompts(manifest, files);
  const { icons: iconPaths, paths: wanted } = codePackageFiles(manifest);
  // A path is the publisher's text: each one is named, quoted and cut short, as every package refusal names a file.
  const outside = [...files.keys()].filter(path => !wanted.has(path));
  if (outside.length) refuseProblems(outside.map(path => ({ path, reason: readCodePackageText("workbench.code-package.problem.unexpected-file") })));

  const written = files.get(PLUGIN_PACKAGE_FILES.manifest) ?? refuse("Missing " + PLUGIN_PACKAGE_FILES.manifest);
  const shipped = validated(PLUGIN_PACKAGE_FILES.manifest, () => JSON.parse(utf8(written)) as unknown);
  if (!isDeepStrictEqual(shipped, JSON.parse(JSON.stringify(payload.manifest)))) refuse(PLUGIN_PACKAGE_FILES.manifest + " does not match the package manifest");
  const code = files.get(PLUGIN_PACKAGE_FILES.entry);
  if (!code?.length) return refuse(PLUGIN_PACKAGE_FILES.entry + " is empty");
  const client = files.get(PLUGIN_PACKAGE_FILES.client);
  if (client && !client.length) refuse(PLUGIN_PACKAGE_FILES.client + " is empty");
  const style = files.get(PLUGIN_PACKAGE_FILES.style);
  if (style && !style.length) refuse(PLUGIN_PACKAGE_FILES.style + " is empty");
  // Served as `text/css; charset=utf-8`: a sheet that is not UTF-8 text is not one.
  if (style) validated(PLUGIN_PACKAGE_FILES.style, () => utf8(style));

  const iconDataUris: Record<string, string> = {};
  const iconProblems: Array<{ path: string; reason: string }> = [];
  for (const svgPath of iconPaths) {
    const bytes = files.get(svgPath);
    if (!bytes?.length) {
      iconProblems.push({ path: svgPath, reason: readCodePackageText("workbench.code-package.problem.svg-missing") });
      continue;
    }
    let rawSvg: string;
    try { rawSvg = utf8(bytes); } catch {
      iconProblems.push({ path: svgPath, reason: readCodePackageText("workbench.code-package.problem.svg-encoding") });
      continue;
    }
    const sanitizedUri = svgIconToDataUri(rawSvg);
    if (!sanitizedUri) {
      iconProblems.push({ path: svgPath, reason: readCodePackageText("workbench.code-package.problem.svg-invalid") });
      continue;
    }
    iconDataUris[svgPath] = sanitizedUri;
  }
  if (iconProblems.length) refuseProblems(iconProblems);

  const skills = readPackagedSkills(manifest.methods ?? [], files);
  const declaredAgentSkills = (manifest.agent?.skills ?? []).filter(skill => Boolean(skill.body || skill.resources?.length));
  const agentSkills = readPackagedSkills(declaredAgentSkills, files);
  if (skills.problems.length || agentSkills.problems.length) refuseProblems([...skills.problems, ...agentSkills.problems]);
  if (prompts.problems.length) refuseProblems(prompts.problems);
  const agentSkillBodies = packagedMethodBodies(declaredAgentSkills.filter(skill => Boolean(skill.body)), agentSkills.bodies);
  return {
    manifest,
    localePacks: signedLocalePacks(manifest, files),
    agentBodies: packagedMethodBodies(manifest.methods ?? [], skills.bodies),
    ...(agentSkillBodies.length ? { agentSkillBodies } : {}),
    promptBodies: prompts.bodies,
    code,
    ...(client ? { client } : {}),
    ...(style ? { style } : {}),
    ...(Object.keys(iconDataUris).length ? { iconDataUris } : {}),
  };
}

/**
 * What an uninstall's owners kept that they would otherwise have taken off, and why (BL-915), carried in memory from the owner that kept it to
 * the door that answers the person: no table, no file. Only an uninstall under way collects (`collectRetained`); an owner's note outside one
 * goes nowhere. Keyed by the place the installation comes off (a project, or the Home: null) and its id, which every place shares.
 * A replay of a finished uninstall collects nothing: what it kept was answered the first time.
 */
const openRetained = new Map<string, PluginRetainedItem[]>();
const retainedKeyOf = (projectId: string | null, installId: string) => `${projectId ?? ""}\u0000${installId}`;

export async function collectRetained(projectId: string | null, installId: string, run: () => Promise<void>): Promise<PluginRetainedItem[]> {
  const key = retainedKeyOf(projectId, installId), kept: PluginRetainedItem[] = [];
  openRetained.set(key, kept);
  try { await run(); return kept; } finally { if (openRetained.get(key) === kept) openRetained.delete(key); }
}

/** One kind of thing kept, once per kind, reason and label. */
export function noteRetained(projectId: string | null, installId: string, item: PluginRetainedItem): void {
  const kept = openRetained.get(retainedKeyOf(projectId, installId));
  if (kept && !kept.some(other => other.kind === item.kind && other.reason === item.reason && other.label === item.label)) kept.push(item);
}

/** What a settings door answers for a switch or an uninstall: the state afterwards, and what stayed behind only when something did. */
export type PackageControlOutcome = Omit<PluginUninstallResult, "plugin_id">;
export const controlOutcome = (state: string, retained: readonly PluginRetainedItem[] = []): PackageControlOutcome => retained.length ? { state, retained } : { state };
