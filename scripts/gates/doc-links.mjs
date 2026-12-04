// Gate: no broken relative link in a live Markdown file (specs/archive/repository-anti-corruption §4.12/§4.13).
//
// Live = every tracked .md at a root entry the root allow-list names, outside archive/, node_modules/, .impeccable/ and dist/
// (markdown.mjs: liveDocs). A link is broken when its target file or directory is not tracked, or when it points at a
// heading anchor the target does not have.
// External links (http:, mailto:, …) and anchors into non-Markdown files (a source line such as #L10) are not checked.
// Since batch 113-2 this is an on-demand tool, not a gate: `node scripts/gates/doc-links.mjs` lists the broken links of the working
// tree and exits 1 when there are any.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isMainScript } from "../script-paths.mjs";
import { decode, fileIndex, headingAnchors, liveDocs, markdownLinks, readMarkdown } from "./markdown.mjs";

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

export function brokenLinks(snapshot) {
  const index = fileIndex(snapshot.files);
  const anchorCache = new Map();
  const anchorsOf = (file) => {
    if (!anchorCache.has(file)) anchorCache.set(file, headingAnchors(snapshot.read(file) ?? ""));
    return anchorCache.get(file);
  };
  const problems = [];
  for (const file of liveDocs(snapshot)) {
    const text = snapshot.read(file);
    if (text === null) continue;
    for (const { target, line } of markdownLinks(readMarkdown(text).prose)) {
      if (EXTERNAL.test(target)) continue;
      const [withoutQuery] = target.split("?");
      const hash = withoutQuery.indexOf("#");
      const rawPath = hash === -1 ? withoutQuery : withoutQuery.slice(0, hash);
      const anchor = hash === -1 ? "" : decode(withoutQuery.slice(hash + 1));
      const where = `${file}:${line}`;
      let resolved = file;
      if (rawPath) {
        const decoded = decode(rawPath);
        resolved = decoded.startsWith("/") ? path.posix.normalize(decoded.slice(1)) : path.posix.normalize(path.posix.join(path.posix.dirname(file), decoded));
        resolved = resolved.replace(/\/$/, "");
        if (resolved.startsWith("../") || resolved === "..") { problems.push(`${where}: link ${target} leaves the repository`); continue; }
        if (!index.has(resolved)) { problems.push(`${where}: link ${target} points at ${resolved}, which is not tracked`); continue; }
      }
      if (anchor && /\.md$/.test(resolved) && index.isFile(resolved) && !anchorsOf(resolved).has(anchor.toLowerCase()) && !anchorsOf(resolved).has(anchor)) {
        problems.push(`${where}: link ${target} points at a heading ${resolved} does not have`);
      }
    }
  }
  return problems;
}

if (isMainScript(import.meta.url)) {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
  const files = execFileSync("git", ["-c", "core.quotepath=off", "ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 30 }).split("\0").filter(Boolean);
  const read = (file) => { try { return readFileSync(path.join(root, file), "utf8"); } catch { return null; } };
  const problems = brokenLinks({ files, read });
  for (const problem of problems) console.log(problem);
  console.log(problems.length ? `${problems.length} broken links` : "no broken links");
  process.exitCode = problems.length ? 1 : 0;
}
