import type { WorkspaceFileQuery, WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { AutomationEvidence, AutomationGap, AutomationHint } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { EXTERNAL_TOOLS } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { PluginServiceProjectHints } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { RUN_MATERIAL_BYTES } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { PROJECT_COMMAND_FILES, projectCommands, screenModelMaterial, type ProjectCommand } from "@molis-ai/molis-work-service-agent-host";
import { evidenceKey, fencedProjectDocument } from "./fit.js";

/** The commands one folder's project already has for looking at a change, and the file that names them. */
export interface ScannedCommands { readonly workspace_id: string; readonly path: string; readonly commands: readonly ProjectCommand[] }
export interface ScanDirectory { readonly id: string; readonly title: string }
/** A service's declared `project_hints`, as its declaration gives them (specs/automation-recommender §7). */
export interface ScanServiceHints extends PluginServiceProjectHints { readonly service_id: string }
const MAX_WORKSPACES = 4;
const MAX_DIRECTORY_READS = 8;
const MAX_TEXT_READS = 12;
const MAX_EVIDENCE = 80;
const MAX_BYTES = 512 * 1024;

type Entry = Extract<WorkspaceFileResult, { outcome: "directory" }>["entries"][number];
const instructionPaths = new Set<string>();
const instructionRuleDirs = new Map<string, Set<string>>();
const instructionTopDirs = new Set<string>();
for (const tool of EXTERNAL_TOOLS) {
  for (const file of tool.project_instructions?.files ?? []) {
    instructionPaths.add(file);
    const slash = file.indexOf("/");
    if (slash > 0) instructionTopDirs.add(file.slice(0, slash));
  }
  for (const ruleDir of tool.project_instructions?.rule_directories ?? []) {
    const existing = instructionRuleDirs.get(ruleDir.path) ?? new Set<string>();
    for (const ext of ruleDir.extensions) existing.add(ext.toLowerCase());
    instructionRuleDirs.set(ruleDir.path, existing);
    const slash = ruleDir.path.indexOf("/");
    instructionTopDirs.add(slash > 0 ? ruleDir.path.slice(0, slash) : ruleDir.path);
  }
}
const rootInstructionFiles = [...instructionPaths].filter(path => !path.includes("/"));
const manifests = new Set(["package.json", "pyproject.toml", "requirements.txt", "Cargo.toml", "go.mod", ".mcp.json", ...rootInstructionFiles]);
const GIT_CONFIG = [".git", "config"] as const;
const configured = new Set(["settings.json", "settings.local.json", "hooks.json", "commands.json", "mcp.json", "skills.json"]);
const dotDirectories = [...new Set([".claude", ".molis", ".github", ...instructionTopDirs])];
const declaredDirectories = new Set(["skills", "agents", "commands", "hooks"]);

function isInstructionFile(entry: Entry): boolean {
  if (entry.kind !== "file") return false;
  const relative = entry.path.join("/");
  if (instructionPaths.has(relative)) return true;
  if (entry.path.length < 2) return false;
  const parent = entry.path.slice(0, -1).join("/");
  const extensions = instructionRuleDirs.get(parent);
  if (!extensions) return false;
  const lower = entry.name.toLowerCase();
  return [...extensions].some(ext => lower.endsWith(ext));
}
function jsonRecord(text: string) {
  try { const data: unknown = JSON.parse(text); return isRecord(data) ? data : undefined; }
  catch { return undefined; }
}

// Paths, not a word list (§4.4 counts paths as format): the fixed places a project keeps its languages, tests, checks, CI and setup.
// They bound which file names a report or the text model sees; whether any of them matters for a skill or role is the model's call.
const rootEvidence = new Set([...manifests, "Cargo.lock", "pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lock", "bun.lockb",
  ".gitlab-ci.yml", "test", "tests", "__tests__", "spec"]);
const rootToolConfig = /^(?:(?:jest|vitest|playwright|pytest)\.config\.|eslint\.config\.|\.eslintrc|biome\.json|\.prettierrc|tsconfig\.json)/;

/** Whether an entry's path is project evidence. File contents for fit are collected separately. */
function isEvidence(entry: Entry, text: string | undefined): boolean {
  const { name, path } = entry;
  if (isInstructionFile(entry)) return true;
  if (path[0] === ".claude" || path[0] === ".molis") {
    return path.length === 1 ? entry.kind === "directory"
      : path.length === 2 && (entry.kind === "directory" && declaredDirectories.has(name) || text !== undefined);
  }
  if (path.length > 1) return path[0] === ".github" && name === "workflows" && entry.kind === "directory";
  return rootEvidence.has(name) || rootToolConfig.test(name);
}

/** The hosts of a Git config's remote URLs (`https://host/…`, `ssh://user@host/…`, `user@host:path`); never the URL or its user. */
function remoteHosts(text: string): Set<string> {
  const hosts = new Set<string>();
  let remote = false;
  for (const line of text.split(/\r?\n/u)) {
    if (/^\s*\[/u.test(line)) remote = /^\s*\[remote(?:\s+"(?:[^"\\]|\\.)*"|\.[^\]\s]+)\s*\]/iu.test(line);
    const url = remote ? /^\s*url\s*=\s*"?([^"\s]+)"?\s*(?:[#;].*)?$/iu.exec(line)?.[1] : undefined;
    if (!url) continue;
    const found = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:?#]+)/i.exec(url) ?? /^(?:[^@/\s]+@)?([^/:\s]+):(?!\/\/)/.exec(url);
    if (found) hosts.add(found[1]!.toLowerCase());
  }
  return hosts;
}

/** The package names a manifest declares as its dependencies (npm), or the text a Python manifest names them in. */
function packageNames(data: ReturnType<typeof jsonRecord>): Set<string> {
  const names = new Set<string>();
  for (const value of [data?.dependencies, data?.devDependencies, data?.peerDependencies, data?.optionalDependencies]) if (isRecord(value)) Object.keys(value).forEach(name => names.add(name));
  return names;
}
const pythonName = (name: string) => name.toLowerCase().replace(/[-_.]+/gu, "-");
const requirementName = /^\s*([a-z0-9][a-z0-9._-]*)(?=\s*(?:$|[<>=!~;@#\[]))/iu;

function pythonDependencies(file: string, text: string): Set<string> {
  const names = new Set<string>();
  const add = (requirement: string) => {
    const name = requirementName.exec(requirement)?.[1];
    if (name) names.add(pythonName(name));
  };
  if (file === "requirements.txt") {
    for (const line of text.split(/\r?\n/u)) add(line);
    return names;
  }

  // Comments and multiline descriptions are outside the dependency arrays. Only manifest dependency sections are evidence.
  const source = text.replace(/"{3}[\s\S]*?"{3}|'{3}[\s\S]*?'{3}/gu, "");
  const sections = source.split(/^[ \t]*\[([^\]\r\n]+)\][ \t]*(?:#.*)?$/gmu);
  for (let index = 1; index < sections.length; index += 2) {
    const section = sections[index]?.trim(), body = sections[index + 1] ?? "";
    if (section === "project" || section === "project.optional-dependencies" || section === "dependency-groups") {
      for (const [, key, array] of body.matchAll(/^[ \t]*([\w.-]+)[ \t]*=[ \t]*\[((?:"(?:[^"\\]|\\.)*"|'[^']*'|#[^\r\n]*|[\s,])*)\]/gmu)) {
        if (section === "project" && key !== "dependencies") continue;
        for (const match of array!.matchAll(/#[^\r\n]*|("(?:[^"\\]|\\.)*"|'[^']*')/gu)) {
          if (match[1]) add(match[1].slice(1, -1));
        }
      }
    } else if (section && /^tool\.poetry\.(?:group\.[\w.-]+\.)?(?:dev-)?dependencies$/u.test(section)) {
      for (const [, key] of body.matchAll(/^[ \t]*["']?([a-z0-9][a-z0-9._-]*)["']?[ \t]*=/gimu)) add(key!);
    }
  }
  return names;
}

interface Dependencies { readonly npm: Set<string> | null; readonly python: Set<string> | null }
/** The dependency names a root manifest declares: npm's dependency fields, or a Python manifest's requirements. */
function dependenciesOf(entry: Entry, text: string | undefined, json: ReturnType<typeof jsonRecord>): Dependencies {
  const root = entry.path.length === 1;
  return { npm: root && entry.name === "package.json" && json ? packageNames(json) : null,
    python: root && text !== undefined && (entry.name === "pyproject.toml" || entry.name === "requirements.txt") ? pythonDependencies(entry.name, text) : null };
}

/**
 * The services whose declared hints this entry matches: a file or folder at a declared path, a dependency a manifest names (`@scope/*`
 * for a whole scope), a Git remote on a declared host. Only the declared hint is kept, never what the file says about it.
 */
function hintsOf(entry: Entry, text: string | undefined, { npm, python }: Dependencies, services: readonly ScanServiceHints[]): AutomationHint[] {
  const out: AutomationHint[] = [], relative = entry.path.join("/");
  const hosts = entry.path.length === 2 && entry.path[0] === GIT_CONFIG[0] && entry.name === GIT_CONFIG[1] && text !== undefined ? remoteHosts(text) : null;
  for (const service of services) {
    const add = (kind: AutomationHint["kind"], hint: string) => { out.push({ service_id: service.service_id, kind, hint }); };
    for (const hint of service.files ?? []) if (hint.endsWith("/") ? entry.kind === "directory" && `${relative}/` === hint : entry.kind === "file" && relative === hint) add("file", hint);
    for (const hint of service.dependencies ?? []) {
      const scope = hint.endsWith("/*") ? hint.slice(0, -1) : null;
      if (npm && (scope ? [...npm].some(name => name.startsWith(scope)) : npm.has(hint))) add("dependency", hint);
      else if (!scope && python?.has(pythonName(hint))) add("dependency", hint);
    }
    for (const hint of service.git_hosts ?? []) if (hosts?.has(hint.toLowerCase())) add("git_host", hint);
  }
  return out;
}

/** Match an existing declaration by stable name. Keep only bounded tokens, never raw configuration or a token value. */
function configNames(entry: Entry, json: ReturnType<typeof jsonRecord>, add: (id: string) => void) {
  if (entry.path.length === 3 && declaredDirectories.has(entry.path[1]!)
    && (entry.kind === "directory" || entry.kind === "file" && entry.name.endsWith(".md"))) add(entry.name.replace(/\.md$/, ""));
  if (!json) return;
  const name = entry.name;
  if (name === ".mcp.json" || name === "mcp.json") {
    const servers = json.mcpServers;
    if (isRecord(servers)) Object.keys(servers).forEach(add);
  } else if (entry.path.length === 2 && configured.has(name)) {
    for (const [key, value] of Object.entries(json)) {
      if (!declaredDirectories.has(key) && key !== "enabledSkills" && key !== "mcpServers") continue;
      if (isRecord(value)) Object.keys(value).forEach(add);
      if (Array.isArray(value)) for (const id of value) if (typeof id === "string") add(id);
    }
  }
}

export async function scanProjectAutomation(directories: readonly ScanDirectory[], read: (query: WorkspaceFileQuery) => Promise<WorkspaceFileResult>, assertCurrent: () => void,
  services: readonly ScanServiceHints[] = []) {
  const evidence: AutomationEvidence[] = [], gaps: AutomationGap[] = [], existing = new Set<string>();
  /** What each manifest declares, by `evidenceKey`: for the text model only, never in a report. */
  const dependencies = new Map<string, readonly string[]>();
  const projectDocuments = new Map<string, string>();
  const commands: ScannedCommands[] = [], packages = new Map<string, unknown>();
  let bytes = 0, documentBytes = 0, textReads = 0, directoryReads = 0, budget = directories.length > MAX_WORKSPACES;
  if (!directories.length) gaps.push({ code: "no-workspace" });
  const add = (id: string) => { if (existing.size < 4096 && /^[a-z][a-z0-9_.-]{1,119}$/i.test(id)) existing.add(id.toLowerCase()); };
  const selected = directories.slice(0, MAX_WORKSPACES);
  const nested: Array<{ directory: ScanDirectory; entry: Entry }> = [];
  const request = async (directory: ScanDirectory, path: readonly string[], kind: WorkspaceFileQuery["kind"], max_bytes?: number) => {
    assertCurrent();
    let result: WorkspaceFileResult;
    try { result = await read({ workspace_id: directory.id, kind, path, ...(max_bytes === undefined ? {} : { max_bytes }) }); }
    catch { result = { outcome: "denied" }; }
    assertCurrent();
    if (result.outcome !== kind && !(result.outcome === "too-large" && max_bytes !== undefined))
      gaps.push({ code: "unreadable", workspace: directory.title, path: path.join("/") || "." });
    if (result.outcome === "directory" && result.truncated) budget = true;
    return result;
  };
  const inspect = async (directory: ScanDirectory, entry: Entry) => {
    const relative = entry.path.join("/");
    const instruction = isInstructionFile(entry);
    const wanted = entry.kind === "file" && (entry.path.length === 1 && manifests.has(entry.name)
      || entry.path.length === 2 && [".claude", ".molis"].includes(entry.path[0]!) && configured.has(entry.name)
      || services.length > 0 && entry.path.length === 2 && entry.path[0] === GIT_CONFIG[0] && entry.name === GIT_CONFIG[1]);
    let text: string | undefined, fingerprint: string | undefined, document: string | undefined;
    if (instruction) {
      // L5-16: use the runtime's full-material capacity for instruction files, including the untrusted JSON fence.
      const limit = Math.min(RUN_MATERIAL_BYTES.item, RUN_MATERIAL_BYTES.batch - documentBytes);
      const tooLarge = () => gaps.push({ code: "document-buffer", workspace: directory.title, path: relative, max_bytes: Math.max(0, limit) });
      if (limit <= 0) tooLarge();
      else {
        const found = await request(directory, entry.path, "text", limit);
        if (found.outcome === "too-large") tooLarge();
        if (found.outcome === "text") {
          // C-02: screen secrets on the outgoing copy, before inline or on-demand delivery.
          const screened = screenModelMaterial(found.text).text;
          const size = Math.max(Buffer.byteLength(fencedProjectDocument(screened)), RUN_MATERIAL_BYTES.minimumPerResource);
          if (size > limit) tooLarge();
          else { document = screened; documentBytes += size; fingerprint = found.fingerprint; }
        }
      }
    } else if (wanted) {
      if (textReads >= MAX_TEXT_READS || bytes >= MAX_BYTES) budget = true;
      else {
        textReads += 1;
        const found = await request(directory, entry.path, "text");
        if (found.outcome === "text") {
          bytes += Buffer.byteLength(found.text);
          if (bytes <= MAX_BYTES) { text = found.text; fingerprint = found.fingerprint; } else budget = true;
        }
      }
    }
    const jsonFile = entry.name === "package.json" || entry.name === ".mcp.json" || configured.has(entry.name);
    const json = jsonFile && text !== undefined ? jsonRecord(text) : undefined;
    if (jsonFile && text !== undefined && !json) {
      gaps.push({ code: "unreadable", workspace: directory.title, path: relative });
      text = undefined;
      fingerprint = undefined;
    }
    configNames(entry, json, add);
    if (entry.path.length === 1 && entry.name === "package.json") packages.set(directory.id, json);
    const declared = dependenciesOf(entry, text, json), hints = hintsOf(entry, text, declared, services);
    if (!(entry.path[0] !== GIT_CONFIG[0] && isEvidence(entry, text)) && !hints.length) return;
    if (evidence.length >= MAX_EVIDENCE) { budget = true; return; }
    // Configured item names stay in this request only. The report can point at the containing folder.
    // Declared rule directory files (e.g. `.cursor/rules/*.mdc`) remain evidence so fit sees their screened text.
    if (entry.path.length >= 3 && !instruction) return;
    const row: AutomationEvidence = { workspace_id: directory.id, workspace: directory.title, path: relative, ...(hints.length ? { hints } : {}), ...(fingerprint ? { fingerprint } : {}) };
    evidence.push(row);
    const names = [...declared.npm ?? declared.python ?? []].sort();
    if (names.length) dependencies.set(evidenceKey(row), names);
    // Only fit sees these root files, inside the S-13 data fence.
    if (document !== undefined) projectDocuments.set(evidenceKey(row), document);
  };
  for (const directory of selected) {
    directoryReads += 1;
    const root = await request(directory, [], "directory");
    if (root.outcome !== "directory") continue;
    for (const entry of root.entries) await inspect(directory, entry);
    const names = new Set(root.entries.flatMap(entry => entry.kind === "file" && PROJECT_COMMAND_FILES.includes(entry.name) ? [entry.name] : []));
    const found = projectCommands(file => names.has(file), packages.get(directory.id));
    if (found) commands.push({ workspace_id: directory.id, path: found.from, commands: found.commands });
    // A Git remote on a host a service declares: only the repository's own config is read, and only its remote hosts are kept.
    if (services.some(service => service.git_hosts?.length) && root.entries.some(item => item.kind === "directory" && item.name === GIT_CONFIG[0])) {
      await inspect(directory, { name: GIT_CONFIG[1], path: [...GIT_CONFIG], kind: "file" });
    }
    for (const name of dotDirectories) {
      const entry = root.entries.find(item => item.kind === "directory" && item.name === name);
      if (entry) nested.push({ directory, entry });
    }
  }
  while (nested.length) {
    if (directoryReads >= MAX_DIRECTORY_READS) { budget = true; break; }
    const { directory, entry: folder } = nested.shift()!;
    directoryReads += 1;
    const result = await request(directory, folder.path, "directory");
    if (result.outcome !== "directory") continue;
    for (const entry of result.entries) {
      await inspect(directory, entry);
      if (entry.kind === "directory" && (
        entry.path.length === 2 && [".claude", ".molis"].includes(folder.name) && declaredDirectories.has(entry.name)
        || instructionRuleDirs.has(entry.path.join("/"))
      )) nested.push({ directory, entry });
    }
  }
  if (budget) gaps.push({ code: "budget" });
  return { evidence, dependencies, projectDocuments, commands, gaps, existing };
}
