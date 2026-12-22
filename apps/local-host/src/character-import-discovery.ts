import { randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, delimiter, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  CHARACTER_IMPORT_LIMITS as LIMITS, CHARACTER_IMPORT_RUNTIMES, characterErrors, parseCharacterImportSnapshot,
  type CharacterImportCandidate, type CharacterImportFile, type CharacterImportRule, type CharacterImportRuntimeId,
  type CharacterImportSkill, type CharacterImportSnapshot,
} from "@molis-ai/molis-work-contracts/modules/characters";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { EXTERNAL_TOOLS, externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { SKILL_RESOURCE_FOLDERS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { externalToolPath } from "./directory-access.js";
import { readWorkbenchText, resolveActionErrorText } from "@molis-ai/molis-work-host-base";

// ---- Skill portability check ----

// Decision 90 one-way veto: exact native tool identifiers and environment substitutions only add a native-runtime requirement.
const NATIVE_TOOL_SYNTAX = /(?:\bmcp__[a-z0-9_-]+__[a-z0-9_-]+\b|\$\{(?:CLAUDE|CODEX|CURSOR)_[a-z0-9_]+\})/iu;

/** The same resource and native tool checks for discovery and an installed, verified Skill. */
export function nativeSkill(body: string, resources: readonly { path: string; script?: boolean; binary?: boolean }[]): boolean {
  return resources.some(file => file.script || file.binary || !/\.(?:md|mdx|txt|json|jsonc|ya?ml|toml|csv|tsv|xml|svg)$/i.test(file.path))
    || NATIVE_TOOL_SYNTAX.test(body);
}

// ---- Discovery paths and safety predicates ----

export interface CharacterDiscoveryInput { runtime_id?: CharacterImportRuntimeId; config_root?: string; project_root?: string }

export const inside = (root: string, value: string) => { const part = relative(root, value); return !part || (!isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`)); };
export const sensitive = (name: string) => isCredentialPath(name)
  || /^(?:\.git|node_modules|outputs?|\.cache|__pycache__|\.pytest_cache|\.DS_Store|\.gnupg|auth(?:\.(?!md$).*)?|credentials?(?:\.(?!md$).*)?|secrets?(?:\.(?!md$).*)?|tokens?(?:\.(?!md$).*)?|sessions?|history|logs?)$/i.test(name)
  || /\.(?:key|sqlite|sqlite3|db|log)$/i.test(name);
export const sensitiveEntry = (folder: string, name: string) => sensitive(name) || (!isCredentialPath(folder) && isCredentialPath(join(folder, name)));
export const sensitiveTarget = (root: string, target: string) => relative(root, target).split(sep).some(sensitive)
  || (!isCredentialPath(root) && isCredentialPath(target));
export const directory = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };

export function confirmedDirectory(path: string, field: "home" | "config" | "project"): string {
  if (typeof path !== "string" || !isAbsolute(path) || /[\0\r\n]/.test(path) || !directory(path)) throw characterErrors.invalid("Expected an existing absolute directory", {
    key: field === "config" ? "workbench.characters.error.config-folder" : field === "project" ? "workbench.characters.error.project-folder" : "common.error.invalid",
  });
  return realpathSync(path);
}

export interface DiscoveryRoots {
  manualRoot: string | undefined;
  projectRoot: string | undefined;
  runtimes: readonly CharacterImportRuntimeId[];
  roots: Record<CharacterImportRuntimeId, string>;
}

export function discoveryRoots(home: string, env: NodeJS.ProcessEnv, input: CharacterDiscoveryInput): DiscoveryRoots {
  if (input.runtime_id !== undefined && !CHARACTER_IMPORT_RUNTIMES.includes(input.runtime_id)) throw characterErrors.invalid("Unsupported external tool", { key: "workbench.characters.error.tool-unsupported" });
  if (input.config_root !== undefined && !input.runtime_id) throw characterErrors.invalid("Configuration path requires a runtime", { key: "workbench.characters.choose-before-config" });
  const manualRoot = input.config_root === undefined ? undefined : confirmedDirectory(input.config_root, "config");
  const projectRoot = input.project_root === undefined ? undefined : confirmedDirectory(input.project_root, "project");
  const roots = Object.fromEntries(CHARACTER_IMPORT_RUNTIMES.map(id => [id, externalToolPath(externalTool(id).character_import.config_root, home, env)])) as Record<CharacterImportRuntimeId, string>;
  return { manualRoot, projectRoot, runtimes: input.runtime_id ? [input.runtime_id] : CHARACTER_IMPORT_RUNTIMES, roots };
}

// ---- Character & skill tree scanner ----

function skillFrontmatterScalar(frontmatter: string, key: string): string | undefined {
  const lines = frontmatter.split(/\r?\n/), index = lines.findIndex(line => line.startsWith(`${key}:`));
  if (index < 0) return undefined;
  const value = lines[index]!.slice(key.length + 1).trim();
  const block = value.match(/^([>|])([1-9][+-]?|[+-][1-9]?)?[ \t]*(?:#.*)?$/);
  if (!block) return value.replace(/^["']|["']$/g, "");
  const indicator = block[2] ?? "", explicitIndent = indicator.match(/[1-9]/)?.[0];
  let indentation = explicitIndent ? Number(explicitIndent) : undefined;
  const content: string[] = [];
  for (const line of lines.slice(index + 1)) {
    if (!line.trim()) { content.push(""); continue; }
    const spaces = line.match(/^ */)![0].length;
    indentation ??= spaces;
    if (!indentation || spaces < indentation) break;
    content.push(line.slice(indentation));
  }
  let result = "", previousText: string | undefined;
  for (let i = 0; i < content.length; i++) {
    const line = content[i]!, next = content[i + 1];
    result += line;
    if (block[1] === "|" || next === undefined || next === "") result += "\n";
    else if (line === "") {
      if (previousText === undefined || /^[ \t]/.test(previousText) || /^[ \t]/.test(next)) result += "\n";
    } else result += /^[ \t]/.test(line) || /^[ \t]/.test(next) ? "\n" : " ";
    if (line) previousText = line;
  }
  if (indicator.includes("+")) return result;
  const stripped = result.replace(/\n+$/, "");
  return indicator.includes("-") || !stripped ? stripped : `${stripped}\n`;
}

export class CharacterScan {
  readonly rules: CharacterImportRule[] = [];
  readonly skills: CharacterImportSkill[] = [];
  readonly warnings: string[] = [];
  incomplete = false;
  outsideSelectedRoots = false;
  private readonly allowed = new Set<string>();
  private readonly rulePaths = new Set<string>();
  private readonly skillPaths = new Set<string>();
  private totalBytes = 0;

  constructor(private readonly runtime: CharacterImportRuntimeId, private readonly options: { followSkillRootLinks?: boolean } = {}) {}

  readonly warn = (message: string) => { this.incomplete = true; if (!this.warnings.includes(message)) this.warnings.push(message); };

  allow(path: string) {
    if (!directory(path)) return;
    const target = realpathSync(path);
    if (!isCredentialPath(target) || isCredentialPath(path)) this.allowed.add(target);
  }

  private warnRead(path: string, error: unknown, folder = false): void {
    const reason = resolveActionErrorText(error) ?? readWorkbenchText(folder ? "workbench.desktop-shelf.folder-read-failed" : "workbench.desktop-shelf.file-read-failed");
    this.warn(readWorkbenchText("workbench.characters.error.scan-warning", undefined, textArgs({ path, reason })));
  }

  private safeReal(path: string) {
    const target = realpathSync(path);
    if (![...this.allowed].some(root => inside(root, target))) { this.outsideSelectedRoots = true; throw characterErrors.invalid("Import link leaves the selected source", { key: "workbench.characters.error.outside" }); }
    return target;
  }

  private leadsToCredentials(target: string): boolean {
    return isCredentialPath(target) && ![...this.allowed].some(root => isCredentialPath(root) && inside(root, target));
  }

  private read(path: string): Buffer | null {
    let fd: number | undefined;
    try {
      const target = this.safeReal(path);
      const before = lstatSync(target);
      if (!before.isFile()) throw characterErrors.invalid("Import requires a regular file", { key: "workbench.characters.error.regular-file" });
      fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino) throw characterErrors.invalid("File changed during import", { key: "workbench.characters.error.file-changed" });
      if (stat.size > LIMITS.fileBytes) throw characterErrors.invalid("File exceeds import size limit", { key: "workbench.characters.error.file-limit", args: { limit: LIMITS.fileBytes } });
      if (this.totalBytes + stat.size > LIMITS.totalBytes) throw characterErrors.invalid("Scan exceeds cumulative size limit", { key: "workbench.characters.error.scan-limit", args: { limit: LIMITS.totalBytes } });
      const bytes = Buffer.allocUnsafe(stat.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const count = readSync(fd, bytes, length, bytes.length - length, null);
        if (!count) break;
        length += count;
      }
      if (length !== stat.size) throw characterErrors.invalid("File changed during import", { key: "workbench.characters.error.file-changed" });
      this.totalBytes += length;
      return bytes.subarray(0, length);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.warnRead(path, error); return null; }
    finally { if (fd !== undefined) closeSync(fd); }
  }

  readonly text = (path: string) => {
    const bytes = this.read(path); if (!bytes) return null;
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { this.warn(readWorkbenchText("workbench.characters.import.scan.invalid-utf8", undefined, textArgs({ path }))); return null; }
  };

  readonly entries = (path: string): string[] => {
    try { return readdirSync(this.safeReal(path)).sort(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.warnRead(path, error, true); return []; }
  };

  addRule(path: string, scope: "global" | "project") {
    if (this.rulePaths.has(path) || !existsSync(path)) return;
    if (lstatSync(path).isSymbolicLink()) { this.warn(readWorkbenchText("workbench.characters.import.scan.rule-symlink", undefined, textArgs({ path }))); return; }
    if (this.leadsToCredentials(realpathSync(path))) return;
    const content = this.text(path); if (content === null) return;
    const frontmatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
    const condition = frontmatter && /^(?:paths|globs|alwaysApply):/m.test(frontmatter) ? frontmatter : undefined;
    this.rulePaths.add(path);
    this.rules.push({ path, scope, content, ...(condition ? { condition } : {}) });
  }

  walkRules(path: string, scope: "global" | "project", extensions: string[], depth = 0, seen = new Set<string>()) {
    if (!existsSync(path)) return;
    if (lstatSync(path).isSymbolicLink()) { this.warn(readWorkbenchText("workbench.characters.import.scan.rule-dir-symlink", undefined, textArgs({ path }))); return; }
    let target: string;
    try { target = this.safeReal(path); } catch (error) { this.warnRead(path, error); return; }
    if (this.leadsToCredentials(target)) return;
    if (seen.has(target) || depth > 8) { this.warn(readWorkbenchText("workbench.characters.import.scan.rule-dir-depth", undefined, textArgs({ path }))); return; }
    seen.add(target);
    for (const name of this.entries(path)) {
      if (sensitiveEntry(path, name)) { this.warn(readWorkbenchText("workbench.characters.import.scan.rule-dir-excluded", undefined, textArgs({ path: join(path, name) }))); continue; }
      const child = join(path, name);
      if (directory(child)) this.walkRules(child, scope, extensions, depth + 1, seen);
      else if (extensions.includes(extname(name))) this.addRule(child, scope);
    }
  }

  private addSkill(path: string) {
    let target: string;
    try { target = this.safeReal(path); } catch (error) { this.warnRead(path, error); return; }
    if (this.skillPaths.has(target)) return;
    this.skillPaths.add(target);
    const files: CharacterImportFile[] = [], seen = new Set<string>(), beforeWarnings = this.warnings.length;
    const walk = (dir: string, depth = 0) => {
      let actual: string;
      try { actual = this.safeReal(dir); } catch (error) { this.warnRead(dir, error); return; }
      if (!inside(target, actual) || seen.has(actual) || depth > 12) { this.warn(readWorkbenchText("workbench.characters.import.scan.skill-resource-depth", undefined, textArgs({ path: dir }))); return; }
      seen.add(actual);
      for (const name of this.entries(dir)) {
        const child = join(dir, name);
        if (sensitiveEntry(dir, name)) continue;
        let actualFile: string;
        try { actualFile = this.safeReal(child); } catch (error) { this.warnRead(child, error); continue; }
        if (!inside(target, actualFile)) { this.warn(readWorkbenchText("workbench.characters.import.scan.skill-symlink-outside", undefined, textArgs({ path: child }))); continue; }
        if (sensitiveTarget(target, actualFile)) continue;
        if (directory(child)) { walk(child, depth + 1); continue; }
        const bytes = this.read(child); if (bytes === null) continue;
        let encoding: "utf8" | "base64" = "utf8", content: string;
        try { content = new TextDecoder("utf-8", { fatal: true }).decode(bytes); if (content.includes("\0")) throw new Error("binary"); }
        catch { encoding = "base64"; content = bytes.toString("base64"); }
        files.push({ path: relative(path, child).split(sep).join("/"), encoding, content });
      }
    };
    walk(path);
    const body = files.find(file => file.path === "SKILL.md" && file.encoding === "utf8")?.content;
    if (!body) { this.warn(readWorkbenchText("workbench.characters.import.scan.skill-md-missing", undefined, textArgs({ path }))); return; }
    const frontmatter = body.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? "";
    const field = (key: string) => skillFrontmatterScalar(frontmatter, key);
    const nativeReason = field("native_only_reason");
    const declaresTools = frontmatter.split(/\r?\n/u).some(line => /^(?:allowed-tools|'allowed-tools'|"allowed-tools")[ \t]*:/u.test(line));
    const native = Boolean(nativeReason) || declaresTools || nativeSkill(body, files.map(file => ({ path: file.path,
      script: file.path.startsWith(`${SKILL_RESOURCE_FOLDERS.script}/`), binary: file.encoding === "base64" })));
    const incomplete = this.warnings.length !== beforeWarnings;
    this.skills.push({ id: `${this.runtime}:${target}`, path, name: field("name") || basename(path),
      description: field("description") || "", files,
      compatibility: native || incomplete ? "native-only" : "portable", ...(incomplete ? { incomplete: true as const } : {}),
      ...(native || incomplete ? { reason: incomplete ? readWorkbenchText("workbench.characters.import.scan.reason-incomplete") : nativeReason || readWorkbenchText("workbench.characters.import.scan.reason-native") } : {}) });
  }

  scanSkills(path: string, depth = 0, seen = new Set<string>()) {
    if (!existsSync(path)) return;
    let target: string;
    try {
      if (lstatSync(path).isSymbolicLink() && this.options.followSkillRootLinks !== false) {
        const linked = realpathSync(path), body = join(linked, "SKILL.md");
        if (!linked.split(sep).some(sensitive) && !isCredentialPath(linked) && existsSync(body) && lstatSync(body).isFile()) this.allowed.add(linked);
      }
      target = this.safeReal(path);
      if (this.leadsToCredentials(target)) return;
    } catch (error) { this.warnRead(path, error); return; }
    if (seen.has(target) || depth > 4) { this.warn(readWorkbenchText("workbench.characters.import.scan.skill-dir-depth", undefined, textArgs({ path }))); return; }
    seen.add(target);
    if (existsSync(join(path, "SKILL.md"))) { this.addSkill(path); return; }
    for (const name of this.entries(path)) {
      if (sensitiveEntry(path, name)) continue;
      const child = join(path, name); if (directory(child)) this.scanSkills(child, depth + 1, seen);
    }
  }
}

// ---- External runtime plugin skill index readers ----

interface PluginSources {
  runtime: CharacterImportRuntimeId;
  root: string;
  projectRoot?: string;
  text(path: string): string | null;
  entries(path: string): string[];
  warn(message: string): void;
}
const component = (value: string) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/.test(value);

/** Read installation metadata only; never scan orphaned cache versions for Skills. */
export function installedPluginSkillRoots(source: PluginSources): string[] {
  const { runtime, root, text, entries, warn } = source, result = new Set<string>();
  const layout = externalTool(runtime).character_import.plugin_index;
  if (!layout) {
    if (existsSync(join(root, "plugins"))) warn(readWorkbenchText("workbench.characters.import.plugin.unsupported-index"));
    return [];
  }
  const json = (path: string): Record<string, unknown> | null => {
    if (!existsSync(path)) return null;
    try { const body = text(path); if (body === null) return null; const value: unknown = JSON.parse(body);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid object");
      return value as Record<string, unknown>;
    } catch { warn(readWorkbenchText("workbench.characters.import.plugin.index-invalid", undefined, textArgs({ path }))); return null; }
  };
  const add = (pluginRoot: string) => {
    if (!directory(pluginRoot)) { warn(readWorkbenchText("workbench.characters.import.plugin.dir-missing", undefined, textArgs({ path: pluginRoot }))); return; }
    const cacheRoot = join(root, "plugins/cache");
    if (!directory(cacheRoot) || !inside(realpathSync(cacheRoot), realpathSync(pluginRoot))) { warn(readWorkbenchText("workbench.characters.import.plugin.outside-cache", undefined, textArgs({ path: pluginRoot }))); return; }
    const manifest = json(join(pluginRoot, layout.manifest));
    if (!manifest) { warn(readWorkbenchText("workbench.characters.import.plugin.manifest-missing", undefined, textArgs({ path: pluginRoot }))); return; }
    const values = manifest.skills === undefined ? ["./skills"] : [...(layout.include_default_skills ? ["./skills"] : []), ...(Array.isArray(manifest.skills) ? manifest.skills : [manifest.skills])];
    for (const value of values) {
      if (typeof value !== "string" || isAbsolute(value) || value.includes("\0") || value.includes("\\")) { warn(readWorkbenchText("workbench.characters.import.plugin.skill-path-unsupported", undefined, textArgs({ path: pluginRoot }))); continue; }
      const path = resolve(pluginRoot, value);
      if (!inside(pluginRoot, path) || (existsSync(path) && !inside(realpathSync(pluginRoot), realpathSync(path)))) { warn(readWorkbenchText("workbench.characters.import.plugin.skill-path-outside", undefined, textArgs({ path: pluginRoot }))); continue; }
      if (directory(path)) result.add(path);
    }
  };
  if (layout.format === "installed-json") {
    const index = json(join(root, "plugins/installed_plugins.json")), settings = json(join(root, "settings.json"));
    const enabled = { ...(settings?.enabledPlugins as Record<string, unknown> | undefined),
      ...(source.projectRoot ? json(join(source.projectRoot, ".claude/settings.json"))?.enabledPlugins as Record<string, unknown> | undefined : {}),
      ...(source.projectRoot ? json(join(source.projectRoot, ".claude/settings.local.json"))?.enabledPlugins as Record<string, unknown> | undefined : {}) };
    const marketplaces = json(join(root, "plugins/known_marketplaces.json"));
    if (index?.plugins && typeof index.plugins === "object" && !Array.isArray(index.plugins)) {
      for (const [id, installs] of Object.entries(index.plugins)) {
        if (enabled?.[id] === false || !Array.isArray(installs)) continue;
        const matching = installs.filter(value => value && typeof value === "object" &&
          (value.scope === "user" || (source.projectRoot && ["project", "local"].includes(value.scope) && value.projectPath === source.projectRoot)));
        if (matching.length > 1) { warn(readWorkbenchText("workbench.characters.import.plugin.multiple-versions", undefined, textArgs({ id }))); continue; }
        const install = matching[0];
        if (install && typeof install.installPath === "string" && isAbsolute(install.installPath)) {
          const cache = join(root, "plugins/cache");
          if (!directory(install.installPath) || !directory(cache) || !inside(realpathSync(cache), realpathSync(install.installPath))) { warn(readWorkbenchText("workbench.characters.import.plugin.path-outside-or-missing", undefined, textArgs({ id }))); continue; }
          const manifest = json(join(install.installPath, layout.manifest));
          const split = id.lastIndexOf("@"), name = id.slice(0, split), market = id.slice(split + 1);
          const location = (marketplaces?.[market] as Record<string, unknown> | undefined)?.installLocation;
          let marketDefault: unknown;
          if (typeof location === "string" && isAbsolute(location) && directory(location)
            && inside(realpathSync(root), realpathSync(location))) {
            const registry = json(join(location, ".claude-plugin/marketplace.json"));
            if (Array.isArray(registry?.plugins)) marketDefault = registry.plugins.find(entry => entry && entry.name === name)?.defaultEnabled;
          }
          const defaultEnabled = typeof marketDefault === "boolean" ? marketDefault : manifest?.defaultEnabled !== false;
          if (enabled[id] === true || (enabled[id] !== false && defaultEnabled)) add(install.installPath);
        }
      }
    }
  } else if (layout.format === "enabled-toml") {
    const enabled = new Map<string, boolean>(), config = text(join(root, "config.toml")) ?? "";
    for (const match of config.matchAll(/^\[plugins\."([^"\r\n]+)"\]\s*\r?\n([\s\S]*?)(?=^\[|$(?![\s\S]))/gm)) {
      const value = match[2]!.match(/^enabled\s*=\s*(true|false)\s*(?:#.*)?$/m)?.[1];
      if (value) enabled.set(match[1]!, value === "true");
    }
    const installed = new Set([...enabled].filter(([, value]) => value).map(([id]) => id)), cache = join(root, "plugins/cache");
    let remote = false;
    for (const market of entries(cache)) if (component(market) && directory(join(cache, market))) {
      for (const name of entries(join(cache, market))) if (component(name) && directory(join(cache, market, name))) {
        const marker = json(join(cache, market, name, ".codex-remote-plugin-install.json"));
        if (marker?.schema_version === 1 && typeof marker.remote_plugin_id === "string" && enabled.get(`${name}@${market}`) !== false) {
          installed.add(`${name}@${market}`); remote = true;
        }
      }
    }
    if (remote) warn(readWorkbenchText("workbench.characters.import.plugin.codex-remote-marker"));
    for (const id of installed) {
      const split = id.lastIndexOf("@"), name = id.slice(0, split), market = id.slice(split + 1);
      if (split < 1 || !component(name) || !component(market)) { warn(readWorkbenchText("workbench.characters.import.plugin.id-invalid", undefined, textArgs({ id }))); continue; }
      const parent = join(cache, market, name);
      const versions = entries(parent).filter(version => component(version) && directory(join(parent, version)) && existsSync(join(parent, version, layout.manifest)));
      if (versions.length !== 1) { warn(readWorkbenchText("workbench.characters.import.plugin.cache-version-ambiguous", undefined, textArgs({ id, count: String(versions.length) }))); continue; }
      add(join(parent, versions[0]!));
    }
  }
  return [...result];
}

// ---- Per-runtime scanners ----

export interface RuntimeSources {
  home: string;
  root: string;
  manualRoot: string | undefined;
  projectRoot: string | undefined;
}

function projectScan(scan: CharacterScan, { projectRoot }: RuntimeSources, ruleFiles: readonly string[], skillTrees: readonly string[], ruleDirectories: ReadonlyArray<readonly [string, string]>) {
  if (!projectRoot) return;
  for (const name of ruleFiles) scan.addRule(join(projectRoot, name), "project");
  for (const dir of skillTrees) scan.scanSkills(join(projectRoot, dir, "skills"));
  for (const [dir, extension] of ruleDirectories) scan.walkRules(join(projectRoot, dir), "project", [extension]);
  scan.warn(readWorkbenchText("workbench.characters.import.runtime.project-scope"));
}

function sharedSkills(scan: CharacterScan, { home, manualRoot }: RuntimeSources) {
  if (!manualRoot) scan.scanSkills(join(home, ".agents/skills"));
}

const GROK_RULE_FILES = ["GROK.md", "AGENTS.md", "Agents.md", "AGENT.md", "CLAUDE.md", "Claude.md", "CLAUDE.local.md"];

const RUNTIME_SCANS: Record<CharacterImportRuntimeId, (scan: CharacterScan, sources: RuntimeSources) => boolean> = {
  codex(scan, sources) {
    const { home, root, manualRoot, projectRoot } = sources;
    scan.allow(root);
    if (!manualRoot) { scan.allow(join(home, ".agents/skills")); scan.allow(join(home, ".agents/skills/.system")); }
    if (projectRoot) scan.allow(projectRoot);
    scan.addRule(join(root, existsSync(join(root, "AGENTS.override.md")) ? "AGENTS.override.md" : "AGENTS.md"), "global");
    scan.scanSkills(join(root, "skills"));
    sharedSkills(scan, sources);
    projectScan(scan, sources, [projectRoot && existsSync(join(projectRoot, "AGENTS.override.md")) ? "AGENTS.override.md" : "AGENTS.md"], [".agents", ".codex"], []);
    return true;
  },
  "claude-code"(scan, sources) {
    const { root, projectRoot } = sources;
    scan.allow(root);
    if (projectRoot) scan.allow(projectRoot);
    scan.addRule(join(root, "CLAUDE.md"), "global");
    scan.walkRules(join(root, "rules"), "global", [".md"]);
    scan.scanSkills(join(root, "skills"));
    projectScan(scan, sources, ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"], [".claude"], [[".claude/rules", ".md"]]);
    return false;
  },
  cursor(scan, sources) {
    const { home, root, manualRoot, projectRoot } = sources;
    scan.allow(root);
    if (!manualRoot) scan.allow(join(home, ".agents/skills"));
    if (projectRoot) scan.allow(projectRoot);
    scan.addRule(join(root, "AGENTS.md"), "global");
    scan.warn(readWorkbenchText("workbench.characters.import.runtime.cursor-user-rules"));
    scan.scanSkills(join(root, "skills"));
    sharedSkills(scan, sources);
    projectScan(scan, sources, ["AGENTS.md", "CLAUDE.md"], [".cursor", ".agents"], [[".cursor/rules", ".mdc"]]);
    return false;
  },
  opencode(scan, sources) {
    const { home, root, manualRoot, projectRoot } = sources;
    scan.allow(root);
    if (!manualRoot) { scan.allow(join(home, ".agents/skills")); scan.allow(join(home, ".claude/skills")); scan.allow(join(home, ".claude")); }
    if (projectRoot) scan.allow(projectRoot);
    scan.addRule(join(root, "AGENTS.md"), "global");
    if (!manualRoot && !scan.rules.length) scan.addRule(join(home, ".claude/CLAUDE.md"), "global");
    scan.scanSkills(join(root, "skills"));
    sharedSkills(scan, sources);
    if (!manualRoot) scan.scanSkills(join(home, ".claude/skills"));
    projectScan(scan, sources, [projectRoot && existsSync(join(projectRoot, "AGENTS.md")) ? "AGENTS.md" : "CLAUDE.md"], [".opencode", ".claude", ".agents"], []);
    return true;
  },
  "grok-build"(scan, sources) {
    const { root, projectRoot } = sources;
    scan.allow(root);
    if (projectRoot) scan.allow(projectRoot);
    for (const name of GROK_RULE_FILES) scan.addRule(join(root, name), "global");
    scan.walkRules(join(root, "rules"), "global", [".md"]);
    scan.scanSkills(join(root, "skills"));
    projectScan(scan, sources, GROK_RULE_FILES, [".grok"], [[".grok/rules", ".md"], [".claude/rules", ".md"], [".cursor/rules", ".md"]]);
    return true;
  },
};

export function scanRuntime(runtime: CharacterImportRuntimeId, scan: CharacterScan, sources: RuntimeSources, label: string, binary: string | null) {
  const fixedPathsOnly = RUNTIME_SCANS[runtime](scan, sources);
  const { root, projectRoot } = sources;
  for (const skillRoot of installedPluginSkillRoots({ runtime, root, projectRoot, text: scan.text, entries: scan.entries, warn: scan.warn })) scan.scanSkills(skillRoot);
  if (!binary) scan.warn(readWorkbenchText("workbench.characters.import.runtime.binary-missing", undefined, textArgs({ label })));
  if (fixedPathsOnly) scan.warn(readWorkbenchText("workbench.characters.import.runtime.fixed-paths-only"));
}

// ---- Discovery service ----

interface CharacterDiscoveryOptions { userHome: string; env?: NodeJS.ProcessEnv; now?: () => string }

const sharedCommand = (name: string): boolean =>
  EXTERNAL_TOOLS.filter(tool => tool.detect?.commands.includes(name)).length > 1;

/** The browser submits only a candidate id. Captured file contents never come from a browser request. */
export function createCharacterDiscovery(options: CharacterDiscoveryOptions) {
  const home = confirmedDirectory(options.userHome, "home"), env = options.env ?? process.env;
  const captures = new Map<string, CharacterImportSnapshot>(), captureSizes = new Map<string, number>();
  let capturedBytes = 0;
  const executable = (runtime: CharacterImportRuntimeId): string | null => {
    const detect: { commands: readonly string[]; real_path_pattern?: string } = externalTool(runtime).detect;
    const realPath = detect.real_path_pattern === undefined ? undefined : new RegExp(detect.real_path_pattern, "i");
    const dirs = [...(env.PATH ?? "").split(delimiter).filter(path => path && isAbsolute(path)), join(home, ".local/bin"), join(home, ".codex/bin"), join(home, ".grok/bin"), join(home, ".cursor/bin")];
    for (const name of detect.commands) for (const dir of dirs) {
      try {
        const path = realpathSync(join(dir, name));
        if (!statSync(path).isFile()) continue;
        accessSync(path, constants.X_OK);
        if (sharedCommand(name) && !realPath?.test(path)) continue;
        return path;
      } catch { /* An absent executable does not prevent importing configuration. */ }
    }
    return null;
  };
  const remember = (snapshot: CharacterImportSnapshot): string => {
    const candidate_id = randomUUID();
    captures.set(candidate_id, structuredClone(snapshot));
    const capturedSize = snapshot.rules.reduce((sum, rule) => sum + Buffer.byteLength(rule.content), 0)
      + snapshot.skills.reduce((sum, skill) => sum + skill.files.reduce((size, file) => size + Buffer.byteLength(file.content), 0), 0);
    captureSizes.set(candidate_id, capturedSize); capturedBytes += capturedSize;
    while (captures.size > 25 || (capturedBytes > 96 * 1024 * 1024 && captures.size > 1)) {
      const oldest = captures.keys().next().value!;
      capturedBytes -= captureSizes.get(oldest)!; captureSizes.delete(oldest); captures.delete(oldest);
    }
    return candidate_id;
  };
  return {
    executable(runtime: CharacterImportRuntimeId): string | null {
      if (!CHARACTER_IMPORT_RUNTIMES.includes(runtime)) throw characterErrors.invalid("Unsupported external tool", { key: "workbench.characters.error.tool-unsupported" });
      return executable(runtime);
    },
    get(candidateId: string): CharacterImportSnapshot | null {
      const snapshot = captures.get(candidateId); return snapshot ? structuredClone(snapshot) : null;
    },
    discover(input: CharacterDiscoveryInput = {}): CharacterImportCandidate[] {
      const { manualRoot, projectRoot, runtimes, roots } = discoveryRoots(home, env, input);
      const candidates: CharacterImportCandidate[] = [];
      for (const runtime of runtimes) {
        const initialRoot = manualRoot ?? roots[runtime], realRoot = directory(initialRoot) ? realpathSync(initialRoot) : initialRoot;
        const root = isCredentialPath(realRoot) && !isCredentialPath(initialRoot) ? initialRoot : realRoot;
        const binary = executable(runtime), scan = new CharacterScan(runtime), label = externalTool(runtime).display_name;
        scanRuntime(runtime, scan, { home, root, manualRoot, projectRoot }, label, binary);
        if (!manualRoot && !directory(root) && !binary && !scan.rules.length && !scan.skills.length) continue;
        const snapshot = parseCharacterImportSnapshot({ runtime_id: runtime, config_root: resolve(root), ...(projectRoot ? { project_root: projectRoot } : {}),
          captured_at: (options.now ?? (() => new Date().toISOString()))(), rules: scan.rules, skills: scan.skills });
        candidates.push({ candidate_id: remember(snapshot), label, executable: binary, snapshot, warnings: scan.warnings });
      }
      return candidates;
    },
  };
}
