import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { nativeSkill } from "./skill-portability.js";
import { constants, closeSync, existsSync, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from "node:fs";
import { join, relative, sep, basename, extname } from "node:path";
import { resolveActionErrorText, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { characterErrors, CHARACTER_IMPORT_LIMITS as LIMITS, type CharacterImportFile, type CharacterImportRule, type CharacterImportRuntimeId, type CharacterImportSkill } from "@molis-ai/molis-work-contracts/modules/characters";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { SKILL_RESOURCE_FOLDERS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { directory, inside, sensitive, sensitiveEntry, sensitiveTarget } from "./character-import-paths.js";

/** Parse the scalar metadata used by Skills without interpreting arbitrary YAML tags or objects. */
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

/**
 * One Agent runtime's configuration being read: what it takes in (rules, Skills, warnings), under the limits of an import and
 * only inside the directories the scan was allowed into. Nothing it reads is executed.
 */
export class CharacterScan {
  readonly rules: CharacterImportRule[] = [];
  readonly skills: CharacterImportSkill[] = [];
  readonly warnings: string[] = [];
  incomplete = false;
  /** Structured boundary result for one-shot directory imports; never inferred from warning text. */
  outsideSelectedRoots = false;
  private readonly allowed = new Set<string>();
  private readonly rulePaths = new Set<string>();
  private readonly skillPaths = new Set<string>();
  private totalBytes = 0;

  constructor(private readonly runtime: CharacterImportRuntimeId, private readonly options: { followSkillRootLinks?: boolean } = {}) {}

  readonly warn = (message: string) => { this.incomplete = true; if (!this.warnings.includes(message)) this.warnings.push(message); };

  /** A place the scan may read. One the person chose comes at its real path; a known place that only links to a credential folder is no source. */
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

  /** Inside the selected source too, a link (the path itself or a folder above it) is judged by what it leads to, unless the source is such a folder. */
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
      // L5-16: bound the synchronous read even if the file grows after fstat. The extra byte detects a changed file.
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
      // Internal relative links are allowed. External resources cannot silently enter a Skill package.
      if (!inside(target, actual) || seen.has(actual) || depth > 12) { this.warn(readWorkbenchText("workbench.characters.import.scan.skill-resource-depth", undefined, textArgs({ path: dir }))); return; }
      seen.add(actual);
      for (const name of this.entries(dir)) {
        const child = join(dir, name);
        // Packaging exclusions are intentional; unreadable or escaping resources below still make the scan incomplete.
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
    // A top-level YAML key declares the external runtime's tool requirements, even when its value is a block list.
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
      // A symlink installed directly in a known Skills tree explicitly identifies one package.
      // Admit that package root only; links from its resources still cannot escape it.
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
