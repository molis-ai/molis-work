import type { KitEntry, KitKind, KitToolOrigin } from "@molis-ai/molis-work-contracts/platform/kit-report";
import type { KitPack, KitPackFile, PluginPackageExport } from "@molis-ai/molis-work-contracts/services/kit";
import type { PromptOverridesFile } from "@molis-ai/molis-work-contracts/services/prompts";
import {
  renderCells,
  renderDetailTrail,
  renderIconCounts,
  renderItemGroup,
  renderMenuGroup,
  renderMenuItem,
  renderNowBlock,
  renderPickRow,
  renderStateRows,
  renderUsage,
  type NowMenu,
} from "@molis-ai/molis-work-design-system/capability-pack";
import { renderDiff, type DiffView } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { dateArg, icon, renderAlert, renderButton, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  act,
  badge,
  button,
  countOf,
  DIFF_WORDS,
  entriesOf,
  entryMark,
  esc,
  goTo,
  isReference,
  itemsOf,
  KIND_GLYPH,
  kindName,
  KINDS,
  listArg,
  mark,
  mcpRows,
  note,
  packState,
  post,
  readText,
  reasonWord,
  sceneWord,
  section,
  serverParts,
  sourceTitle,
  statusLine,
  type Kit,
  type PackGroup,
} from "./common.js";
import type { Asking, Workshop } from "./editor.js";

// What the 「能力包」 page shows for one read of the catalog and one view: pack list, pack detail, entry detail, and pack
// export/import (contract-design §4, §5). page.ts keeps the state and draws these.

type Of<K extends KitEntry["kind"]> = Extract<KitEntry, { kind: K }>;

/** The hand-over to the plugin settings page's install review (settings-plugins.ts reads it once when it opens). */
export const HANDED_PACKAGE_KEY = "molis-work:kit-package";
export type ExportPart = "whole" | "prompts" | "references";

const editedPrompts = (kit: Kit, pack: KitPack) => itemsOf(kit, pack).filter((entry): entry is Of<"prompt"> => entry.kind === "prompt" && entry.prompt.edited);

/** The export control under 「导出这个包」: a direct 1-click button when only one part applies, otherwise a menu. */
export function exportControl(kit: Kit, pack: KitPack): { actions?: string; menu?: NowMenu } | undefined {
  if (pack.state.kind === "uninstalled") return undefined;
  const edits = editedPrompts(kit, pack).length;
  const entries: Array<{ part: ExportPart; label: string; description: string; iconName: "package" | "text" | "link"; id: string }> = pack.kind === "characters"
    ? [{ part: "references", label: readText("workbench.kit.references-only"), description: readText("workbench.kit.roles-reference-only"), iconName: "link", id: "kit-export-refs" }]
    : [
      { part: "whole", label: readText("workbench.kit.whole-kit"), description: readText(pack.export.package ? "workbench.kit.export-content-package" : "workbench.kit.export-data-only"), iconName: "package", id: "kit-export-whole" },
      ...(edits ? [{ part: "prompts" as const, label: readText("workbench.kit.export-edits", { n: edits }), description: readText("workbench.kit.export-edits-description"), iconName: "text" as const, id: "kit-export-prompts" }] : []),
      { part: "references", label: readText("workbench.kit.references-only"), description: readText("workbench.kit.reference-data"), iconName: "link", id: "kit-export-refs" },
    ];
  if (entries.length === 1) {
    const only = entries[0]!;
    return { actions: button(readText("workbench.kit.export-kit"), { icon: "download", attrs: { ...act("export", only.part), title: only.description } }) };
  }
  const items = entries.map(entry => renderMenuItem({ label: entry.label, description: entry.description, iconName: entry.iconName, id: entry.id, attrs: act("export", entry.part) }));
  return { menu: { id: "kit-export-menu", label: readText("workbench.kit.export-kit"), icon: "download", items: renderMenuGroup({ label: readText("workbench.kit.export-kit-title", { p: pack.name }), items: items.join("") }) } };
}

function reference(entry: KitEntry): KitPackFile["references"][number] | null {
  const common = { name: entry.name, source_title: sourceTitle(entry) };
  if (entry.kind === "skill") return { kind: "skill", ref: entry.skill.ref, ...common, ...(entry.skill.connector_categories?.length ? { needs: { connector_categories: entry.skill.connector_categories } } : {}) };
  if (entry.kind === "role" || entry.kind === "tool" || entry.kind === "mcp") return { kind: entry.kind, ref: entry.ref, ...common };
  return null;
}

/** Writes the pack's file; resolves with what it holds, for the page to say. */
export async function exportPack(project: string, kit: Kit, pack: KitPack, part: ExportPart): Promise<string> {
  const carriesPackage = part === "whole" && pack.export.package && pack.source;
  const edits = part === "references" ? [] : editedPrompts(kit, pack);
  const [carried, overrides] = await Promise.all([
    carriesPackage ? post<PluginPackageExport>(project, "package-export", { install_id: pack.source!.install_id }) : undefined,
    edits.length ? post<PromptOverridesFile>(project, "prompt-overrides/export", { keys: edits.map(entry => `${entry.ref.owner_id}/${entry.ref.prompt_id}`) }) : undefined,
  ]);
  const references = part === "prompts" ? [] : itemsOf(kit, pack).filter(entry => entry.kind !== "prompt" && !(carried && entry.kind === "skill")).map(reference)
    .filter((value): value is KitPackFile["references"][number] => value !== null);
  const file: KitPackFile = { format: "molis.kit-pack", format_version: 1, exported_at: new Date().toISOString(),
    pack: { name: pack.name, ...(pack.source ? { plugin_id: pack.source.plugin_id } : {}) },
    ...(carried ? { package: carried } : {}), ...(overrides ? { prompt_overrides: overrides } : {}), references };
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
  link.download = `${pack.name.replace(/[\\/:*?"<>|\s]+/gu, "-")}.molis-kit.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  return link.download;
}

interface PreviewRow { row_id: string; owner_id: string; prompt_id: string; title: string; status: "applicable" | "default_changed" | "prompt_missing" | "same"; diff: DiffView }
const applies = (row: Pick<PreviewRow, "status">) => row.status === "applicable" || row.status === "default_changed";
const promptKey = (row: PreviewRow) => `${row.owner_id}/${row.prompt_id}`;
interface ImportResult { applied: Array<{ key: string }>; skipped: Array<{ row_id: string; reason: string }> }
export interface Importing { file: KitPackFile; name: string; preview?: { preview_id: string; rows: PreviewRow[] }; picked: Map<string, string>; conflicts: Set<string>; done?: ImportResult }

export async function readKitFile(project: string, chosen: File): Promise<Importing> {
  let file: KitPackFile;
  try { file = JSON.parse(await chosen.text()) as KitPackFile; } catch { throw new Error(readText("workbench.kit.invalid-file")); }
  if (file?.format !== "molis.kit-pack" || !Array.isArray(file.references)) throw new Error(readText("workbench.kit.invalid-file"));
  return previewKit(project, file, chosen.name);
}

export async function previewKit(project: string, file: KitPackFile, name: string): Promise<Importing> {
  const preview = file.prompt_overrides?.overrides.length ? await post<Importing["preview"]>(project, "prompt-overrides/preview", { file: file.prompt_overrides }) : undefined;
  const picked = new Map<string, string>(), conflicts = new Set<string>();
  for (const row of preview?.rows.filter(applies) ?? []) {
    const key = promptKey(row);
    if (picked.has(key)) conflicts.add(key);
    picked.set(key, row.row_id);
  }
  for (const key of conflicts) picked.delete(key);
  return { file, name, preview, picked, conflicts };
}

export async function applyPicked(project: string, importing: Importing): Promise<void> {
  importing.done = await post<ImportResult>(project, "prompt-overrides/confirm", { preview_id: importing.preview!.preview_id, row_ids: [...importing.picked.values()] });
}

/** Hands the carried package to the install review of the plugin settings page; false when this window cannot keep it. */
export function handPackage(importing: Importing): boolean {
  try { sessionStorage.setItem(HANDED_PACKAGE_KEY, importing.file.package!.content); return true; } catch { return false; }
}

const renderPromptDiff = (view: DiffView) => renderDiff({ view, sides: false, fold_context: 3, labels: DIFF_WORDS,
  primitives: { escape: esc, icon: name => icon(name as Parameters<typeof icon>[0]), text: readText } });

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) =>
    Object.hasOwn(b, key) && same(value, (b as Record<string, unknown>)[key]));
}
const here = (kit: Kit, ref: KitPackFile["references"][number]) => kit.catalog.entries.some(entry => entry.kind === ref.kind
  && (entry.kind === "skill" ? same(entry.skill.ref, ref.ref) : "ref" in entry && same(entry.ref, ref.ref)));

function importDetails(rows: PreviewRow[], result: ImportResult): string {
  const byPrompt = new Map(rows.map(row => [promptKey(row), row.title]));
  const byRow = new Map(rows.map(row => [row.row_id, row.title]));
  const saved = result.applied.map(({ key }) => note(readText("workbench.kit.import-applied", { n: byPrompt.get(key)! })));
  const skipped = result.skipped.map(({ row_id, reason }) => {
    const n = byRow.get(row_id)!;
    return note(reason === "prompts.not_found" ? readText("workbench.kit.import-missing", { n }) : readText("workbench.kit.import-skipped", { n }));
  });
  return [...saved, ...skipped].join("");
}

/** The import panel: the file, its references, the prompt edits to pick, the carried package; then what was done. */
export function importPanel(kit: Kit, project: string, importing: Importing): string {
  const { file } = importing;
  const head = (title: string) => `<header class="kit-import__head"><h2 id="kit-import-title" tabindex="-1">${esc(title)}</h2>`;
  if (importing.done !== undefined) {
    const result = importing.done, partial = result.skipped.length > 0;
    const n = result.applied.length, applied = (n === 0 ? readText("workbench.kit.no-edits-applied") : readText("workbench.kit.import-edits-applied", { n }));
    const body = file.package ? readText("workbench.kit.applied-with-package", { applied, package: readText("workbench.kit.waiting-review", { p: file.pack.name }) }) : applied;
    const heading = partial ? readText("workbench.kit.import-incomplete") : readText("workbench.kit.import-done");
    return `<section class="kit-import" aria-labelledby="kit-import-title">${head(heading)}</header>${renderAlert({ title: file.pack.name, body, tone: partial ? "warning" : "success", role: "status" })}
      ${partial ? importDetails(importing.preview!.rows, result) : ""}
      <footer class="kit-import__foot">${partial ? button(readText("workbench.kit.preview-again"), { attrs: act("import-preview") }) : ""}${file.package ? button(readText("workbench.kit.open-review"), { icon: "arrow", attrs: act("import-package") }) : ""}${button(readText("workbench.computer-record.completed"), { variant: "primary", size: "md", attrs: act("import-close") })}</footer></section>`;
  }
  const refs = file.references.map(ref => {
    const found = here(kit, ref), categories = ref.needs?.connector_categories ?? [];
    const state = found ? renderStatusMark({ label: readText("workbench.kit.reference-present"), tone: "idle", state: "ready" }) : renderStatusMark({ label: readText("workbench.kit.reference-missing"), tone: "hold", state: "unavailable" });
    const fix = !found && categories.length ? goTo(readText("workbench.settings-skills.connect"), "/settings/connections" + (project ? "?project=" + encodeURIComponent(project) : "")) : "";
    return `<li class="mw-item"><span class="mw-mark" aria-hidden="true">${icon(KIND_GLYPH[ref.kind])}</span><span><strong>${esc(ref.name)}</strong><small>${esc(kindName(ref.kind))} · ${esc(ref.source_title)}</small></span><span class="mw-item__end">${state}${fix}</span></li>`;
  }).join("");
  const rows = (importing.preview?.rows ?? []).map(row => {
    const status = row.status === "applicable" ? badge(readText("workbench.kit.same-default"), "success")
      : row.status === "same" ? badge(readText("workbench.kit.same-content"))
      : row.status === "prompt_missing" ? badge(readText("workbench.kit.prompt-unavailable"), "warning")
      : badge(readText("workbench.kit.default-changed"), "warning");
    const key = promptKey(row);
    const label = importing.conflicts.has(key) ? readText("workbench.kit.choose-one-edit", { n: row.title }) : readText("workbench.kit.apply-prompt", { n: row.title });
    const pick = applies(row) ? `<label class="mw-check-row"><input type="checkbox" data-kit-pick="${esc(key)}" value="${esc(row.row_id)}"${importing.picked.get(key) === row.row_id ? " checked" : ""}><span>${esc(label)}</span></label>` : "";
    const more = applies(row) ? `<details class="mw-collapsible" data-slot="collapsible"><summary>${esc(readText("workbench.kit.show-prompt-diff"))}</summary><div class="mw-collapsible__body">${renderPromptDiff(row.diff)}</div></details>` : "";
    return `<li class="kit-card${applies(row) ? "" : " is-muted"}"><div class="kit-card__head"><span class="mw-mark" aria-hidden="true">${icon("text")}</span><span><strong>${esc(row.title)}</strong></span></div>${status}${pick}${more}</li>`;
  }).join("");
  const count = importing.picked.size;
  return `<section class="kit-import" aria-labelledby="kit-import-title">${head(readText("workbench.kit.import-title"))}
      <p class="kit-file">${icon("package")}<span><strong>${esc(readText("workbench.kit.file-kit", { p: file.pack.name }))}</strong><small>${esc(importing.name)}</small></span></p></header>
    ${section(readText("workbench.kit.reference-count", { n: file.references.length }), note(readText("workbench.kit.reference-disclaimer")) + (refs ? `<ul class="mw-items">${refs}</ul>` : note(readText("workbench.kit.no-references"))))}
    ${rows ? section(readText("workbench.kit.edit-count", { n: importing.preview!.rows.length }), note(readText("workbench.kit.import-edit-explanation")) + `<ul class="kit-cards">${rows}</ul>`) : ""}
    ${file.package ? section(readText("workbench.kit.content-package"), `<p class="kit-line">${icon("package")}<span>${esc(readText("workbench.kit.content-package"))}</span></p>${note(readText("workbench.kit.review-content-package"))}`) : ""}
    <footer class="kit-import__foot">${button(readText("common.control.cancel"), { variant: "ghost", size: "md", attrs: act("import-close") })}${importing.preview
      ? button(count === 0 ? readText("workbench.kit.pick-edits") : readText("workbench.kit.import-apply-edits", { n: count }), { variant: "primary", size: "md", disabled: !count, attrs: act("import-apply") })
      : button(readText(file.package ? "workbench.kit.continue-install" : "workbench.computer-record.completed"), { variant: "primary", size: "md", attrs: act(file.package ? "import-package" : "import-close") })}</footer></section>`;
}

/** The row that opens an entry; inside a pack it remembers what opened it, so 回到「包」 can put the focus back there. */
export function entryRow(entry: KitEntry, sub: string, current: boolean): string {
  return renderPickRow({ glyph: KIND_GLYPH[entry.kind], name: entry.name, sub, end: entryMark(entry), current, attrs: act("item", entry.key) });
}

export function entryHeader(entry: KitEntry): string {
  const code = entry.kind === "tool" && entry.ref.tool !== entry.name ? ` <code class="kit-code">${esc(entry.ref.tool)}</code>` : "";
  const version = !entry.version || !entry.version.label || entry.kind === "tool" ? "" : `<span class="kit-dot">·</span><span>${esc(entry.version.label)}</span>`;
  return `<header><span class="kit-kind">${icon(KIND_GLYPH[entry.kind])}${esc(kindName(entry.kind))}</span><h3 tabindex="-1">${esc(entry.name)}${code}</h3>${entry.description ? `<p>${esc(entry.description)}</p>` : ""}
    <p class="kit-source">${icon("package")}<span>${esc(sourceTitle(entry))}</span>${version}<span class="kit-dot">·</span>${badge(readText(entry.scope === "home" ? "workbench.account-tenants.personal-space" : "workbench.kit.project"), entry.scope === "home" ? "info" : "neutral")}</p></header>`;
}

/** Usage says only what its records can (contract §4.4): recent uses with how long they are kept, or only the last one, or none. */
export function usageBlock(entry: KitEntry, withLast = true): string {
  const usage = entry.usage;
  if (usage.kind === "not_counted") return "";
  if (usage.kind === "none") return section(readText("workbench.assistant-side-context.usage"), renderUsage({ head: readText("workbench.kit.unused-records") }));
  const last = withLast && usage.last_at ? readText("workbench.kit.last-used", { at: dateArg(usage.last_at, "datetime") }) : undefined;
  if (usage.kind === "last_only") return section(readText("workbench.assistant-side-context.usage"), renderUsage({ head: readText("workbench.kit.last-use"), last, scope: readText("workbench.kit.last-use-only") }));
  const scope = "rows_per_key" in usage.kept ? readText("workbench.kit.recent-records", { n: usage.kept.rows_per_key }) : readText("workbench.kit.recent-days", { n: usage.kept.days });
  return section(readText("workbench.assistant-side-context.usage"), renderUsage({ figure: usage.count, head: readText("workbench.kit.recent-uses", { n: usage.count }), last, scope }));
}

export function whereBlock(entry: KitEntry, empty = "workbench.kit.unused"): string {
  return entry.where.length ? `<ul class="mw-items kit-places">${entry.where.map(place => `<li class="mw-item"><span class="mw-mark" aria-hidden="true">${icon("target")}</span><span><strong>${esc(place)}</strong></span></li>`).join("")}</ul>` : note(readText(empty));
}

function versionBlock(entry: KitEntry): string {
  if (!entry.version || !entry.version.label) return "";
  const change = entry.version?.change;
  const line = change?.kind !== "discovered" ? ""
    : readText("workbench.kit.inventory-changes", { added: change.added, removed: change.removed, changed: change.changed });
  return section(readText("workbench.kit.version-and-upgrades"), `<p class="kit-line">${icon("history")}<span>${esc(entry.version.label)}</span></p>${line ? `<p class="kit-line">${esc(line)}</p>` : ""}`);
}

const manage = (entry: KitEntry, label?: string) => entry.manage ? goTo(label ?? readText("workbench.kit.manage-in", { x: entry.manage.label }), entry.manage.href) : "";
const unavailable = (entry: KitEntry) => entry.availability.available ? "" : statusLine(entryMark(entry), entry.availability.detail ?? reasonWord(entry));

function promptDetail(kit: Kit, entry: Of<"prompt">, pack: KitPack): string {
  const row = pack.roles.find(candidate => candidate.prompts.includes(entry.key)), role = row && kit.byKey.get(row.role);
  const owner = role ? `<p class="kit-line">${icon("user")}<span>${esc(isReference(pack, role) ? readText("workbench.kit.assigned-to-assistant", { r: role.name }) : readText("workbench.kit.belongs-to-role", { r: role.name }))}</span></p>` : "";
  const change = entry.version?.change;
  const words = change?.kind === "default_updated" ? readText("workbench.kit.edited-with-new-default")
    : readText(entry.prompt.edited ? "workbench.kit.uses-edit" : "workbench.kit.uses-default");
  const key = `${entry.ref.owner_id}/${entry.ref.prompt_id}`;
  const now = renderNowBlock({ status: owner + (unavailable(entry) || statusLine(entryMark(entry), words)), note: readText("workbench.settings-prompts.permission-unchanged-note"),
    actions: manage(entry, readText("workbench.kit.open-all-prompts")) });
  const editorBox = section(readText("workbench.settings-prompts.edit-here-title"), `<div class="kit-prompt-editor" data-kit-prompt-editor="${esc(key)}"></div>`);
  return `${entryHeader(entry)}${section(readText("workbench.kit.now"), now)}${editorBox}${usageBlock(entry)}${section(readText("workbench.kit.where-used"), whereBlock(entry))}${versionBlock(entry)}`;
}

function roleDetail(kit: Kit, entry: Of<"role">, pack: KitPack): string {
  const prompts = (pack.roles.find(row => row.role === entry.key)?.prompts ?? []).map(key => kit.byKey.get(key)).filter((prompt): prompt is KitEntry => Boolean(prompt));
  const tools = entry.role.host_tools.map(name => kit.catalog.entries.find(candidate => candidate.kind === "tool" && candidate.ref.tool === name));
  const now = renderNowBlock({ status: unavailable(entry) || statusLine(entryMark(entry), readText("workbench.kit.applies-here")), note: entry.where.length ? undefined : readText("workbench.kit.unused-now"), actions: manage(entry) });
  const chips = entry.role.host_tools.length ? `<p class="kit-chips">${entry.role.host_tools.map((name, index) => {
    const tool = tools[index];
    return tool ? button(tool.name, { icon: KIND_GLYPH.tool, attrs: act("item", tool.key) }) : badge(name);
  }).join("")}</p>${note(readText("workbench.kit.tools-informational"))}` : note(readText("workbench.settings-skills.no-declared-tools"));
  const list = prompts.length ? `<ul class="mw-items">${prompts.map(prompt => entryRow(prompt, promptSub(prompt), false)).join("")}</ul>` : note(readText("workbench.kit.no-own-prompts"));
  return `${entryHeader(entry)}${section(readText("workbench.kit.now"), now + (entry.where.length ? whereBlock(entry) : ""))}${section(readText("workbench.kit.its-prompts") + " " + prompts.length, list)}${section(readText("workbench.kit.declared-tools"), chips)}${usageBlock(entry)}${versionBlock(entry)}`;
}

const ORIGIN: Record<KitToolOrigin, string> = {
  "role-result": "workbench.kit.origin-role-result", runtime: "workbench.kit.origin-runtime", gateway: "workbench.kit.origin-gateway", conversation: "workbench.kit.origin-conversation",
  subagent: "workbench.kit.origin-subagent", "plan-step": "workbench.kit.origin-plan-step", builder: "workbench.kit.origin-builder",
};

function toolDetail(kit: Kit, entry: Of<"tool">): string {
  const packs = (entry.in_packs ?? [entry.pack]).map(id => kit.catalog.packs.find(pack => pack.pack_id === id)).filter((pack): pack is KitPack => Boolean(pack));
  const roles = kit.catalog.entries.filter((role): role is Of<"role"> => role.kind === "role" && role.role.host_tools.includes(entry.ref.tool));
  const now = renderNowBlock({ status: statusLine(entryMark(entry), readText(ORIGIN[entry.tool.origin])), note: readText("workbench.kit.tools-cannot-be-switched") });
  const inPacks = `<p class="kit-chips">${packs.map(pack => button(pack.name, { icon: "package", attrs: act("pack", pack.pack_id) })).join("")}</p>`;
  const opened = roles.length ? `<p class="kit-chips">${roles.map(role => button(role.name, { icon: KIND_GLYPH.role, attrs: act("item", role.key) })).join("")}</p>` : note(readText("workbench.kit.no-allowing-role"));
  return `${entryHeader(entry)}${section(readText("workbench.kit.now"), now)}${section(readText("workbench.kit.tool-packs") + " " + packs.length, inPacks)}${section(readText("workbench.kit.tool-roles"), opened)}${usageBlock(entry)}${versionBlock(entry)}`;
}

/** The three 「开」 of MCP, each its own row with its own state and where it is changed (contract §4.3). */
function mcpDetail(kit: Kit, entry: Of<"mcp">, pack: KitPack): string {
  const ref = entry.ref, state = entry.mcp, rows = [];
  const library = goTo(readText("workbench.kit.all-capabilities"), "/settings/library", "ghost");
  if (ref.part === "outbound") {
    const clients = state.granted_to ?? [];
    rows.push({ name: readText("workbench.kit.server"), meaning: readText("workbench.kit.server-reachability"), mark: mark(readText("workbench.kit.runs-with-host"), "idle", "ready") });
    rows.push({ name: readText("workbench.kit.external-clients"), meaning: readText("workbench.kit.which-external-clients"), go: manage(entry, readText("workbench.capabilities.external-access")),
      mark: clients.length ? mark(readText("workbench.kit.allowed-clients", { n: clients.length, list: listArg(clients.map(client => client.title)) }), "idle", "ready") : mark(readText("workbench.kit.nobody-granted"), "quiet", "idle") });
  } else if (ref.part === "server") {
    const parts = serverParts(kit, pack, ref.server_id), open = parts.filter(part => part.kind === "mcp" && part.mcp.action_available).length;
    rows.push({ name: readText("workbench.kit.server"), meaning: readText("workbench.kit.server-reachability"), mark: entryMark(entry), go: manage(entry) });
    rows.push({ name: readText("workbench.kit.external-clients"), meaning: readText("workbench.kit.which-external-clients"), mark: mark(readText("workbench.kit.inbound-only"), "quiet", "idle") });
    rows.push({ name: readText("workbench.kit.tools-available"), meaning: readText("workbench.kit.tools-registered-description"), go: library,
      mark: open === parts.length ? mark(readText("workbench.kit.all-registered", { total: parts.length }), parts.length ? "idle" : "quiet", parts.length ? "ready" : "idle")
        : mark(readText("workbench.kit.tools-open", { total: parts.length, open }), open ? "idle" : "hold", open ? "ready" : "unavailable") });
  } else rows.push({ name: readText("workbench.kit.tools-available"), meaning: readText("workbench.kit.registered-and-callable"), mark: entryMark(entry), go: library });
  const now = renderStateRows(rows) + note(readText("workbench.kit.inventory-read-only"));
  return `${entryHeader(entry)}${section(readText("workbench.kit.server-parts"), now)}${usageBlock(entry)}${entry.where.length ? section(readText("workbench.kit.where-used"), whereBlock(entry)) : ""}${versionBlock(entry)}`;
}

export function promptSub(entry: KitEntry, reference = false): string {
  if (reference) return `${sourceTitle(entry)} · ${readText("workbench.kit.unassigned")}`;
  const change = entry.version?.change;
  return change?.kind === "default_updated" ? readText("workbench.kit.default-updated-row") : entry.version?.label ? `${entry.version.label} · ${sourceTitle(entry)}` : sourceTitle(entry);
}

export function mcpSub(kit: Kit, pack: KitPack, entry: Of<"mcp">): string {
  if (entry.ref.part === "outbound") {
    const clients = entry.mcp.granted_to ?? [];
    return clients.length ? readText("workbench.kit.allowed-clients", { n: clients.length, list: listArg(clients.map(client => client.title)) }) : readText("workbench.kit.nobody-granted");
  }
  if (entry.ref.part !== "server") return sourceTitle(entry);
  const parts = serverParts(kit, pack, entry.ref.server_id), open = parts.filter(part => part.kind === "mcp" && part.mcp.action_available).length;
  return `${sourceTitle(entry)} · ${open === parts.length ? readText("workbench.kit.all-registered", { total: parts.length }) : readText("workbench.kit.tools-open", { total: parts.length, open })}`;
}

export function entryDetail(kit: Kit, entry: KitEntry, pack: KitPack): string {
  if (entry.kind === "prompt") return promptDetail(kit, entry, pack);
  if (entry.kind === "role") return roleDetail(kit, entry, pack);
  if (entry.kind === "tool") return toolDetail(kit, entry);
  if (entry.kind === "mcp") return mcpDetail(kit, entry, pack);
  return "";
}

function usesByEntry(entry: KitEntry): string {
  const uses = entry.kind === "skill" ? entry.skill.recent_uses : undefined;
  const rows = uses ? Object.keys(uses).filter(caller => uses[caller]) : [];
  return rows.length ? note(globalThis.format.list.text(rows.map(caller => `${sceneWord(caller)} · ${readText("workbench.kit.recent-uses", { n: uses![caller]! })}`))) : "";
}

/** What the kit keeps of a Skill beside 08's block: its usage counted (and by which entry) and where it applies. */
export function skillOuter(entry: KitEntry): string {
  return `<section class="kit-outer" aria-label="${esc(readText("workbench.kit.extras"))}"><h4>${esc(readText("workbench.kit.extras"))}</h4>${usageBlock(entry, false)}${usesByEntry(entry)}${entry.where.length ? whereBlock(entry) : ""}</section>`;
}

export interface View {
  pack?: string;
  item?: string;
  from?: string;
  query: string;
  kind: KitKind | "all";
  group: PackGroup | "all";
  detail: boolean;
  importing?: Importing;
  asking?: Asking;
  workshop?: Workshop;
}

const ONE_KIND: Record<KitKind, string> = { role: "workbench.kit.one-role", prompt: "workbench.kit.one-prompt", skill: "workbench.kit.one-skill", mcp: "workbench.kit.one-mcp", tool: "workbench.kit.one-tool" };
const KIND_COUNT: Record<KitKind, string> = { role: "workbench.kit.role-count", prompt: "workbench.kit.prompt-count", skill: "workbench.kit.skill-count", mcp: "workbench.kit.mcp-count", tool: "workbench.kit.tool-count" };
const KIND_HAVE: Record<KitKind, string> = { role: "workbench.kit.status-with-roles", prompt: "workbench.kit.status-with-prompts", skill: "workbench.kit.status-with-skills", mcp: "workbench.kit.status-with-mcp", tool: "workbench.kit.status-with-tools" };
const countName = (kind: KitKind, n: number) => n === 1 ? readText(ONE_KIND[kind]) : readText(KIND_COUNT[kind], { n });

export function packViews(kit: Kit, view: View, pluginsHref: string) {
  const kindOf = (pack: KitPack) => view.kind === "all" || countOf(kit, pack, view.kind) > 0;
  function hitOf(pack: KitPack): { ok: boolean; hit?: KitEntry } {
    const query = view.query.trim().toLocaleLowerCase();
    if (!query) return { ok: true };
    if ([pack.name, pack.description, pack.source?.title ?? ""].join(" ").toLocaleLowerCase().includes(query)) return { ok: true };
    const hit = itemsOf(kit, pack).find(entry => (view.kind === "all" || entry.kind === view.kind) && [entry.name, entry.description, entry.kind === "tool" ? entry.ref.tool : ""].join(" ").toLocaleLowerCase().includes(query));
    return hit ? { ok: true, hit } : { ok: false };
  }
  const shown = () => kit.catalog.packs.filter(pack => kindOf(pack) && hitOf(pack).ok && (view.group === "all" || packState(kit, pack).group === view.group))
    .sort((a, b) => Number(a.state.kind === "uninstalled") - Number(b.state.kind === "uninstalled"));
  const counts = (pack: KitPack) => renderIconCounts(KINDS.filter(kind => (view.kind === "all" || view.kind === kind) && countOf(kit, pack, kind) > 0)
    .map(kind => { const n = countOf(kit, pack, kind); return { glyph: KIND_GLYPH[kind], value: String(n), name: countName(kind, n) }; }));
  const sourceLine = (pack: KitPack) => [pack.source?.publisher_label, pack.kind === "plugin" ? undefined : readText(pack.kind === "builtin" ? "workbench.kit.builtin" : "workbench.kit.authored-roles")].filter(Boolean).join(" · ");

  function packRow(pack: KitPack): string {
    const state = packState(kit, pack), match = hitOf(pack);
    const sub = match.hit ? `<small>${esc(readText("workbench.kit.contains", { x: match.hit.name }))}</small>`
      : pack.state.kind === "uninstalled" || !KINDS.some(kind => countOf(kit, pack, kind)) ? `<small>${esc(sourceLine(pack))}</small>` : counts(pack);
    return `<li class="mw-item mw-item--pick"><button type="button" class="mw-item__pick"${pack.pack_id === view.pack ? ' aria-current="true"' : ""} data-kit-act="pack" data-kit-v="${esc(pack.pack_id)}" title="${esc(sourceLine(pack))}"><span class="mw-mark" aria-hidden="true">${icon("package")}</span><span><strong>${esc(pack.name)}</strong>${sub}</span><span class="mw-item__end">${state.mark}</span></button></li>`;
  }

  function packNow(pack: KitPack): string {
    const state = packState(kit, pack);
    const actions = pack.state.kind === "uninstalled" ? goTo(readText("workbench.kit.add-again", { owner: pack.name }), pluginsHref)
      : pack.state.kind === "disabled" ? goTo(readText("workbench.home-plugin-page.enable-plugin"), pluginsHref, "primary")
      : pack.kind === "plugin" ? goTo(readText("workbench.kit.manage-plugin"), pluginsHref, "ghost")
      : pack.manage ? goTo(readText("workbench.kit.manage-in", { x: pack.manage.label }), pack.manage.href, "ghost") : "";
    const exported = exportControl(kit, pack);
    return renderNowBlock({ status: statusLine(state.mark, state.body), actions: actions + (exported?.actions ?? ""), menu: exported?.menu });
  }

  function packContents(pack: KitPack): string {
    const shows = (kind: KitKind) => view.kind === "all" || view.kind === kind || (kind === "role" && view.kind === "prompt");
    const rows = pack.roles.filter(row => view.kind === "role" ? !isReference(pack, kit.byKey.get(row.role)) : view.kind === "prompt" ? row.prompts.length > 0 : true);
    const groups = rows.map(row => {
      const role = kit.byKey.get(row.role);
      if (!role) return "";
      const ref = isReference(pack, role);
      const where = ref ? readText("workbench.kit.assistant-reference") : role.where.length ? readText("workbench.kit.applies-in", { x: listArg(role.where) }) : readText("workbench.kit.unused-now");
      return renderItemGroup({ glyph: "user", name: role.name, description: role.description, where, end: entryMark(role), label: readText("workbench.kit.its-prompts"),
        children: entriesOf(kit, row.prompts).map(prompt => entryRow(prompt, promptSub(prompt, ref), prompt.key === view.item)), empty: readText("workbench.kit.no-own-prompts"),
        current: role.key === view.item, attrs: act("item", role.key) });
    }).join("");
    const skills = entriesOf(kit, pack.skills), mcp = mcpRows(kit, pack), tools = entriesOf(kit, pack.tools);
    const list = (entries: KitEntry[], sub: (entry: KitEntry) => string, none: string) => entries.length ? `<ul class="mw-items">${entries.map(entry => entryRow(entry, sub(entry), entry.key === view.item)).join("")}</ul>` : `<p class="kit-inline-empty">${esc(readText(none))}</p>`;
    const cells = tools.length ? renderCells(tools.map(tool => ({ name: tool.name, code: tool.kind === "tool" && tool.ref.tool !== tool.name ? tool.ref.tool : undefined, tag: entryMark(tool), current: tool.key === view.item, attrs: act("item", tool.key) })))
      + note(readText(pack.kind === "builtin" ? "workbench.kit.builtin-tools" : "workbench.kit.tools-shared")) : `<p class="kit-inline-empty">${esc(readText("workbench.kit.no-tools"))}</p>`;
    return [
      shows("role") ? section(`${readText("workbench.kit.roles-and-prompts")} ${rows.length}`, rows.length ? `<ul class="mw-item-groups">${groups}</ul>` : `<p class="kit-inline-empty">${esc(readText("workbench.kit.no-own-roles"))}</p>`) : "",
      shows("skill") ? section(`${readText("workbench.settings-skills.skills")} ${skills.length}`, list(skills, entry => entry.description, "workbench.kit.no-skills")) : "",
      shows("mcp") ? section(`MCP ${mcp.length}`, list(mcp, entry => entry.kind === "mcp" ? mcpSub(kit, pack, entry) : "", "workbench.kit.no-mcp")) : "",
      shows("tool") ? section(`${readText("workbench.context-toolbar.tools")} ${tools.length}`, cells) : "",
    ].join("");
  }

  function packDetail(pack: KitPack): string {
    const back = renderButton({ label: readText("workbench.kit.all-kits"), variant: "ghost", size: "sm", icon: "chevron-left", className: "mw-list-detail__back", attrs: act("unsel") });
    const source = sourceLine(pack);
    const head = `<header class="kit-packhead"><h3 tabindex="-1">${esc(pack.name)}</h3>${pack.description ? `<p>${esc(pack.description)}</p>` : ""}${source !== pack.name ? `<p class="kit-source">${esc(source)}</p>` : ""}</header>`;
    return back + head + packNow(pack) + (pack.state.kind === "uninstalled" ? "" : packContents(pack));
  }

  function itemDetail(pack: KitPack, entry: KitEntry): string {
    const role = entry.kind === "prompt" ? kit.byKey.get(pack.roles.find(row => row.prompts.includes(entry.key))?.role ?? "") : undefined;
    const trail = renderDetailTrail({ up: readText("workbench.kit.back-to-kit", { p: pack.name }), path: [pack.name, ...(role ? [role.name] : []), entry.name], label: readText("workbench.kit.location"), attrs: act("up") });
    return trail + (entry.kind === "skill" ? skillOuter(entry) : entryDetail(kit, entry, pack));
  }

  function summary(packs: readonly KitPack[]): string {
    const all = kit.catalog.packs, attention = all.filter(pack => packState(kit, pack).group === "na").length;
    const total = readText("workbench.kit.status-total", { n: all.length });
    const head = view.kind !== "all" ? readText(KIND_HAVE[view.kind], { n: all.filter(kindOf).length })
      : attention ? readText("workbench.kit.status-with-attention", { total, attention: readText("workbench.kit.status-attention", { na: attention }) }) : total;
    const only = attention && view.group !== "na" ? button(readText("workbench.kit.only-attention"), { variant: "link", attrs: act("only-na") }) : "";
    return `<p class="kit-summary" role="status">${esc(head)}${packs.length ? only : ""}</p>`;
  }

  function onlyBuiltin(): string {
    if (kit.catalog.packs.some(pack => pack.kind === "plugin")) return "";
    return renderAlert({ title: readText("workbench.kit.no-extra-kits"), body: readText("workbench.kit.builtin-introduction"), tone: "info", role: null,
      actions: [{ label: readText("workbench.characters.import-local"), variant: "secondary", icon: "download", attrs: act("import-local") }, { label: readText("workbench.kit.install"), variant: "primary", attrs: act("install") }] });
  }

  return { shown, packRow, packDetail, itemDetail, summary, onlyBuiltin };
}
