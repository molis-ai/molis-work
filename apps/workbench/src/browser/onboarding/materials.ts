import { contextFileSkip } from "@molis-ai/molis-work-contracts/services/materials";
import { bar, btn, chip, costNote, errorLine, esc, glyph, pick, picks, primary, say, secondary, size, spoken, token, type Step } from "./parts.js";
import { folderInput, folderName, selectedLabel, sessionCountIssue, sessionNotice, sessionsNote, sourceLabel, type AskHost } from "./ask.js";
import { directory, included, invalidateSourceForEdit, sourceIcons } from "./selection.js";
import { failureText, type Source, type SourceFile, type SourceKind } from "./state.js";

const EXTENSIONS = {
  table: ["csv", "tsv", "xls", "xlsx", "ods", "numbers"],
  slides: ["ppt", "pptx", "odp", "key"],
  image: ["png", "jpg", "jpeg", "gif", "webp", "heic", "svg", "bmp", "tif", "tiff"],
  code: ["js", "ts", "tsx", "jsx", "mjs", "cjs", "py", "go", "rs", "java", "kt", "swift", "c", "h", "cc", "cpp", "cs", "rb", "php", "sh", "sql", "vue", "css", "scss", "json", "yaml", "yml", "toml", "xml"],
} as const;
type FileKind = keyof typeof EXTENSIONS | "document" | "secret";
/** A file that looks like it holds passwords is its own kind, whatever its ending: the Host holds it back and asks before it is read. */
const kindOf = (path: string): FileKind => {
  if (contextFileSkip(path) === "secret") return "secret";
  const ending = path.split("/").pop()!.toLowerCase().split(".").pop()!;
  return (Object.keys(EXTENSIONS) as (keyof typeof EXTENSIONS)[]).find(kind => (EXTENSIONS[kind] as readonly string[]).includes(ending)) ?? "document";
};
const icons: Record<FileKind, string> = { document: "note", table: "database", slides: "presentation", image: "image", code: "code", secret: "shield" };
const kindWords = (kind: FileKind, n: number): string => ({
  document: say("workbench.arrange.kind.document", { n }), table: say("workbench.arrange.kind.table", { n }), slides: say("workbench.arrange.kind.slides", { n }),
  image: say("workbench.arrange.kind.image", { n }), code: say("workbench.arrange.kind.code", { n }), secret: say("workbench.arrange.materials.secret", { n }),
})[kind];

interface Group { key: string; icon: string; label: string; on: boolean }
const filed = (source: Source) => source.metadata && source.kind !== "chat" ? source.metadata.files : [];
const listed = ({ selection, page }: AskHost) => selection.journey!.sources.filter(source => source.selected && (source.kind !== "sessions" || selection.existing()) || page.unticked.has(source.kind));

/** What was brought, by what it is. A folder is told apart by kind of file; anything else is one line of its own. */
function materials(host: AskHost) {
  const all = listed(host), kept = new Set(all.filter(source => source.selected).flatMap(included));
  const files = all.flatMap(filed).map(file => ({ file, kind: kindOf(file.path) }));
  const groups: Group[] = [];
  for (const kind of ["document", "table", "slides", "image", "code", "secret"] as const) {
    const mine = files.filter(item => item.kind === kind);
    if (!mine.length) continue;
    const n = mine.filter(({ file }) => kept.has(file)).length, name = kindWords(kind, mine.length);
    groups.push({ key: "kind:" + kind, icon: icons[kind], label: n ? selectedLabel(name, n, mine.length) : name, on: n > 0 });
  }
  for (const source of all) if (!filed(source).length) {
    const label = source.kind === "mail" ? say("workbench.arrange.kind.mail", { n: source.days === 7 ? 7 : 30 })
      : source.kind === "sessions" ? sessionsNote(host.selection) : sourceLabel(host, source);
    groups.push({ key: "source:" + source.kind, icon: sourceIcons[source.kind], label, on: source.selected && (!source.metadata || source.metadata.files.some(file => kept.has(file))) });
  }
  return { all, groups, kept };
}

export const groupsOf = (host: AskHost) => materials(host).groups;

/** Ticks or unticks a whole group; the person's own picks of single files in it give way to it. */
export function toggleGroup(host: AskHost, key: string) {
  const { all, groups } = materials(host), group = groups.find(one => one.key === key), [scope, id] = key.split(":") as [string, string];
  if (!group) return;
  if (scope === "source") {
    const source = host.selection.source(id)!;
    if (source.metadata) return setPaths(source, source.metadata.files.map(file => file.path), !group.on);
    source.selected = !group.on;
    if (group.on) host.page.unticked.add(source.kind); else host.page.unticked.delete(source.kind);
    return;
  }
  for (const source of all) {
    const paths = filed(source).filter(file => kindOf(file.path) === id).map(file => file.path);
    if (paths.length) setPaths(source, paths, !group.on);
  }
}

export function setPaths(source: Source, paths: readonly string[], on: boolean) {
  const excluded = new Set(source.excluded);
  for (const path of paths) if (on) excluded.delete(path); else excluded.add(path);
  source.excluded = [...excluded];
  invalidateSourceForEdit(source);
}

/** The files that look like passwords, held before anything reads them: left alone unless the person says their names may be used. */
export const heldOf = (host: AskHost) => host.selection.journey!.sources.flatMap(source => source.selected ? source.held_secrets ?? [] : []);
const heldView = (host: AskHost): Step => {
  const held = heldOf(host), [first] = held as [ReturnType<typeof heldOf>[number]];
  const names = first.preview_names.slice(0, 6);
  return { id: "materials", view: "held", back: true,
    left: spoken(esc(say("workbench.arrange.held.ask", { name: first.path })), say("workbench.arrange.held.sub"), picks(say("workbench.arrange.held.ask", { name: first.path }), [
      btn({ label: say("workbench.arrange.held.leave"), icon: "shield", attrs: { "data-secret": first.key, "data-decision": "exclude" } }),
      btn({ label: say("workbench.arrange.held.names"), icon: "key", attrs: { "data-secret": first.key, "data-decision": "strip" } })]) + errorLine(host.page.error ? failureText(host.page.error) : "")),
    right: `<section class="ob-folder"><h2>${glyph("shield")}<span>${esc(first.path)}</span><small>${esc(held.length > 1 ? say("workbench.arrange.held.more", { n: held.length - 1 }) : size(first.size_bytes))}</small></h2>${
      names.length ? `<p class="ob-quiet">${esc(say("workbench.arrange.held.preview"))}</p><div class="ob-brought">${names.map(name => chip({ label: name })).join("")}</div>` : ""}</section>`,
    actions: "" };
};

const folderFailure = ({ page, selection, planAhead }: AskHost): Step => {
  const { state, name, kind } = page.folder!, closed = state === "closed", ahead = planAhead();
  return { id: "materials", view: "folder-" + state, back: true,
    left: spoken(esc(say(closed ? "workbench.arrange.folder.closed" : "workbench.arrange.folder.empty", { name })), closed ? say("workbench.arrange.folder.closed-sub") : ahead ? say("workbench.arrange.talk.folder-sub") : "", (ahead ? folderInput() : "") + errorLine(page.error ? failureText(page.error) : "")),
    // A scene goes on without the folder. Otherwise only the way to a new project can end in an empty one.
    actions: !closed && !ahead && (selection.existing() || document.body.dataset.onboardingMode === "first_run") ? primary(say("workbench.arrange.folder.other"), "other-folder", { attrs: { "data-kind": kind } })
      : secondary(say("workbench.arrange.folder.other"), "other-folder", { attrs: { "data-kind": kind } })
        + (closed ? (ahead ? secondary(say("workbench.arrange.talk.folder-later"), "no-folder") : "") + primary(say("workbench.arrange.folder.again"), "folder-again") : ahead ? primary(say("workbench.arrange.talk.folder-later"), "no-folder") : primary(say("workbench.arrange.folder.anyway"), "empty-project")) };
};

export function materialsView(host: AskHost, before: string): Step {
  const { page, selection } = host;
  if (page.folder) return folderFailure(host);
  if (heldOf(host).length) return heldView(host);
  const { all, groups, kept } = materials(host);
  const selected = groups.some(group => group.on), issue = sessionCountIssue(host);
  const folders = all.filter(source => directory(source) || source.kind === "directory"), name = folders.length === 1 && all.length === 1 ? folderName(selection, folders[0]!) : "";
  const secrets = all.reduce((sum, source) => sum + (source.metadata?.skipped_reasons?.secret ?? 0), 0), skipped = all.reduce((sum, source) => sum + (source.metadata?.skipped ?? 0), 0) - secrets;
  const range = folders.find(directory), days = range?.days ?? 30;
  const heading = !name ? say("workbench.arrange.materials.brought") : page.opened ? say("workbench.arrange.materials.open", { name }) : say("workbench.arrange.materials.found", { name });
  const rows = groups.map(group => `<li${group.on ? "" : ' class="is-off"'}>${glyph(group.icon)}<span>${esc(group.label)}</span>${group.on ? glyph("check") : `<small>${esc(say("workbench.arrange.materials.left"))}</small>`}</li>`);
  if (secrets) rows.push(`<li class="is-off">${glyph("shield")}<span>${esc(say("workbench.arrange.materials.secret", { n: secrets }))}</span><small>${esc(say("workbench.arrange.materials.left"))}</small></li>`);
  return { id: "materials", view: "materials", back: true, deco: true,
    left: before + spoken(esc(heading), say("workbench.arrange.materials.sub"), picks(heading, groups.map(group => pick({ label: group.label, icon: group.icon, on: group.on, attrs: { "data-group": group.key } })))
      + (secrets ? `<p class="ob-quiet">${esc(say("workbench.arrange.materials.secret-note", { n: secrets }))}</p>` : "") + fileList(host, all, kept)
      + (issue ? sessionNotice(issue) : selected ? costNote() : `<p class="ob-quiet" role="status">${esc(say("workbench.arrange.materials.choose"))}</p>`) + errorLine(page.error ? failureText(page.error) : "")),
    right: `<section class="ob-folder"><h2>${glyph(folders.length ? "folder" : groups[0]?.icon ?? "file")}<span>${esc(name || say("workbench.arrange.materials.places", { n: all.length }))}</span><small>${
      range ? token(days === 0 ? say("workbench.context-onboarding.any-time") : say("workbench.context-onboarding.last-n-n", { n: days }), { "data-folder-days": true, title: say("workbench.arrange.press-to-change") }) : ""}</small></h2><ul>${rows.join("")}</ul>${
      skipped > 0 ? `<p class="ob-quiet">${esc(say("workbench.context-onboarding.n-n-left-out-time-type-access", { n: skipped }))}</p>` : ""}</section>`,
    actions: primary(say("workbench.arrange.materials.go"), "read", { disabled: !selected || !!issue || page.busy }) };
}

/** One by one, for whoever wants it: closed until asked for, and only as many rows as were asked for. */
function fileList({ page }: AskHost, all: readonly Source[], kept: ReadonlySet<SourceFile>): string {
  const files = all.flatMap(source => source.metadata ? source.metadata.files.map(file => ({ source, file })) : []);
  if (files.length < 2) return "";
  const row = ({ source, file }: { source: Source; file: SourceFile }, at: number) => `<li class="mw-file-row" data-slot="file-row"><label class="mw-file-row__label"><input class="mw-check" type="checkbox" id="ob-file-${at}"${
    kept.has(file) ? " checked" : ""} data-file="${source.kind satisfies SourceKind}" data-path="${esc(file.path)}"><span class="mw-file-row__name">${esc(file.path)}</span></label><span class="mw-file-row__size">${esc(size(file.size))}</span></li>`;
  const more = files.length - page.shown;
  return `<details class="mw-collapsible ob-files" data-slot="collapsible" id="ob-files"${page.listing ? " open" : ""}><summary>${esc(say("workbench.arrange.materials.one-by-one"))}</summary><div class="mw-collapsible__body"><ul class="mw-file-list">${
    page.listing ? files.slice(0, page.shown).map(row).join("") : ""}</ul>${page.listing && more > 0 ? btn({ label: say("workbench.arrange.materials.more", { n: more }), size: "sm", attrs: { "data-action": "more-files" } }) : ""}</div></details>`;
}

export const uploadLine = (upload: { k: number; n: number; done: number; total: number } | null) =>
  upload ? bar(upload.done, upload.total, say("workbench.context-onboarding.reading-progress")) + `<p class="ob-quiet">${esc(say("workbench.context-onboarding.done-total-uploaded", { done: size(upload.done), total: size(upload.total) }))}</p>` : "";
