import type { KitEntry, KitToolOrigin } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { offerPackage } from "../install-target.js";
import type { KitPack, KitPackFile, PluginPackageExport } from "@molis-ai/molis-work-contracts/services/kit";
import type { PromptOverridesFile } from "@molis-ai/molis-work-contracts/services/prompts";
import {
  renderDetailTrail,
  renderMenuGroup,
  renderMenuItem,
  renderNowBlock,
  renderPickRow,
  renderStateRows,
  renderUsage,
  type NowMenu,
} from "@molis-ai/molis-work-design-system/capability-pack";
import { renderDiff, type DiffView } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { dateArg, icon, renderAlert, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  act,
  badge,
  button,
  DIFF_WORDS,
  entryMark,
  esc,
  goTo,
  isReference,
  itemsOf,
  KIND_GLYPH,
  kindName,
  listArg,
  mark,
  note,
  post,
  readText,
  reasonWord,
  sceneWord,
  section,
  serverMark,
  serverParts,
  sourceTitle,
  statusLine,
  type Kit,
} from "./common.js";
import { skillKey } from "../skill-cards.js";
export { directoryEntries, directoryMarkup, type View } from "./directory.js";


type Of<K extends KitEntry["kind"]> = Extract<KitEntry, { kind: K }>;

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

export function reference(entry: KitEntry): KitPackFile["references"][number] | null {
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
  return downloadKit(file);
}

export function downloadKit(file: KitPackFile) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
  link.download = `${file.pack.name.replace(/[\\/:*?"<>|\s]+/gu, "-")}.molis-kit.json`;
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
  return offerPackage(importing.file.package!.content);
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

/** A related item on a detail page. */
export function entryRow(entry: KitEntry, sub: string, current: boolean): string {
  return renderPickRow({ glyph: KIND_GLYPH[entry.kind], name: entry.name, sub, end: entryMark(entry), current, attrs: act("item", entry.key) });
}

const scopeName = (entry: KitEntry) => readText(entry.scope === "home" ? "workbench.account-tenants.personal-space" : "workbench.kit.project");

export function entryHeader(entry: KitEntry, actions = ""): string {
  const code = entry.kind === "tool" && entry.ref.tool !== entry.name ? ` <code class="kit-code">${esc(entry.ref.tool)}</code>` : "";
  const effect = entry.kind === "tool" ? entryMark(entry) : "";
  return `<header class="kit-heading"><h3 tabindex="-1">${esc(entry.name)}${code}</h3>${actions}
    <div class="kit-source">${effect}<span>${esc(sourceTitle(entry))}</span><span>${esc(scopeName(entry))}</span></div>
    ${entry.description ? `<p class="kit-description">${esc(entry.description)}</p>` : ""}</header>`;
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

function versionBlock(entry: KitEntry, title = readText("workbench.kit.version-and-upgrades")): string {
  if (!entry.version?.label) return "";
  const change = entry.version.change;
  const line = change?.kind !== "discovered" ? ""
    : readText("workbench.kit.inventory-changes", { added: change.added, removed: change.removed, changed: change.changed });
  return section(title, `<p class="kit-line">${icon("history")}<span>${esc(entry.version.label)}</span></p>${line ? `<p class="kit-line">${esc(line)}</p>` : ""}`);
}

const manage = (entry: KitEntry, label?: string) => entry.manage ? goTo(label ?? readText("workbench.kit.manage-in", { x: entry.manage.label }), entry.manage.href) : "";
const unavailable = (entry: KitEntry) => entry.availability.available ? ""
  : statusLine(mark(reasonWord(entry), "hold", "unavailable"), entry.availability.detail ?? "");

function linkedSkills(kit: Kit, refs: Of<"role">["role"]["skills"]) {
  if (!refs?.length) return "";
  const chips = refs.map(ref => {
    const skill = kit.catalog.entries.find(row => row.kind === "skill" && skillKey(row.skill.ref) === skillKey(ref));
    return skill ? button(skill.name, { attrs: act("item", skill.key) }) : badge(ref.skill_id);
  });
  return section(kindName("skill"), `<div class="kit-chips">${chips.join("")}</div>`);
}

function records(content: string) {
  return content ? `<div class="mw-section-well kit-records">${content}</div>` : "";
}

function supplement(entry: KitEntry, source: string, more = "") {
  const content = more + versionBlock(entry) + usageBlock(entry) + source;
  const label = readText(entry.usage.kind === "not_counted" ? "workbench.kit.source-info" : "workbench.kit.source-details");
  return content ? `<details class="mw-disclosure kit-supplement"><summary>${esc(label)}</summary><div>${content}</div></details>` : "";
}

function promptDetail(kit: Kit, entry: Of<"prompt">, pack: KitPack, source: string): string {
  const row = pack.roles.find(candidate => candidate.prompts.includes(entry.key)), role = row && kit.byKey.get(row.role);
  const owner = role ? readText(isReference(pack, role) ? "workbench.kit.assigned-to-assistant" : "workbench.kit.belongs-to-role", { r: role.name }) : "";
  const version = readText(entry.prompt.edited ? "workbench.settings-prompts.edited-by-you" : "workbench.settings-prompts.default");
  const changed = entry.version?.change?.kind === "default_updated" ? readText("workbench.settings-prompts.default-updated") : "";
  const key = `${entry.ref.owner_id}/${entry.ref.prompt_id}`;
  const context = [entry.description || owner, version, changed].filter(Boolean).map(word => `<span>${esc(word)}</span>`).join("");
  const more = section(readText("workbench.picker.source"), note([sourceTitle(entry), scopeName(entry)].join(" · ")))
    + (entry.description && owner ? note(owner) : "")
    + (entry.where.length ? section(readText("workbench.kit.where-used"), whereBlock(entry)) : "")
    + manage(entry, readText("workbench.kit.open-all-prompts"));
  return `<div class="kit-prompt-editor">
    <header class="kit-heading"><h3 tabindex="-1">${esc(entry.name)}</h3><div class="kit-edit"></div><div class="kit-source">${context}</div></header>
    ${unavailable(entry)}<div data-kit-prompt-editor="${esc(key)}"></div></div>
    ${linkedSkills(kit, entry.prompt.skills)}${records(supplement(entry, source, more))}`;
}

function roleLinks(label: string, items: readonly { name: string; key?: string }[], footer = "") {
  if (!items.length) return "";
  const folded = items.length > 6;
  const links = items.map(item => item.key
    ? button(item.name, { variant: folded ? "link" : "secondary", attrs: act("item", item.key) })
    : badge(item.name));
  const content = `<div class="kit-chips">${links.join("")}</div>${footer}`;
  return folded ? `<details class="mw-disclosure kit-role-links"><summary>${esc(label)} <span>${items.length}</span></summary>${content}</details>`
    : section(label, content);
}

function roleDetail(kit: Kit, entry: Of<"role">, pack: KitPack, source: string): string {
  const prompts = (pack.roles.find(row => row.role === entry.key)?.prompts ?? []).map(key => kit.byKey.get(key)).filter((prompt): prompt is KitEntry => Boolean(prompt));
  const tools = entry.role.host_tools.map(name => kit.catalog.entries.find(candidate => candidate.kind === "tool" && candidate.ref.tool === name) ?? { name });
  const places = entry.where.length ? section(readText("workbench.kit.where-used"), whereBlock(entry)) : note(readText("workbench.kit.unused-now"));
  const links = roleLinks(kindName("prompt"), prompts) + roleLinks(kindName("tool"), tools, note(readText("workbench.kit.tools-informational")));
  return `${entryHeader(entry, manage(entry, readText("workbench.kit.manage-role")))}${unavailable(entry)}${linkedSkills(kit, entry.role.skills)}
    ${records(links + supplement(entry, source, places))}`;
}

const ORIGIN: Record<KitToolOrigin, string> = {
  "role-result": "workbench.kit.origin-role-result", runtime: "workbench.kit.origin-runtime", gateway: "workbench.kit.origin-gateway", conversation: "workbench.kit.origin-conversation",
  subagent: "workbench.kit.origin-subagent", "plan-step": "workbench.kit.origin-plan-step", builder: "workbench.kit.origin-builder",
};

function toolDetail(kit: Kit, entry: Of<"tool">, source: string): string {
  const roles = kit.catalog.entries.filter((role): role is Of<"role"> => role.kind === "role" && role.role.host_tools.includes(entry.ref.tool));
  const opened = roles.length ? `<div class="kit-chips">${roles.map(role => button(role.name, { attrs: act("item", role.key) })).join("")}</div>` : note(readText("workbench.kit.no-allowing-role"));
  const origin = section(readText("workbench.picker.source"), note(readText(ORIGIN[entry.tool.origin])));
  return `${entryHeader(entry)}${unavailable(entry)}
    ${section(readText("workbench.kit.tool-roles"), opened + note(readText("workbench.kit.tools-cannot-be-switched")))}
    ${records(supplement(entry, source, origin))}`;
}

function serverInventory(tools: Of<"mcp">[]): string {
  if (!tools.length) return `<p class="kit-line">${esc(readText("workbench.kit.server-no-tools"))}</p>`;
  const open = tools.filter(tool => tool.mcp.action_available).length;
  const count = open === tools.length ? readText("workbench.kit.all-registered", { total: open })
    : readText("workbench.kit.tools-open", { total: tools.length, open });
  const mixed = open > 0 && open < tools.length;
  const items = tools.map(tool => `<li><span>${esc(tool.name)}</span>${mixed ? entryMark(tool) : ""}</li>`);
  return `<details class="mw-disclosure kit-inventory"><summary>${esc(count)}</summary><ul>${items.join("")}</ul></details>`;
}

/** Server state and the saved tool list belong to the connection. Client grants belong to outbound access. */
function mcpDetail(kit: Kit, entry: Of<"mcp">, pack: KitPack): string {
  const ref = entry.ref, state = entry.mcp, rows = [];
  const library = goTo(readText("workbench.kit.all-capabilities"), "/settings/library", "ghost");
  if (ref.part === "server") {
    const inventory = serverInventory(serverParts(kit, pack, ref.server_id));
    const manageLink = entry.manage ? goTo(readText("workbench.kit.server-manage", { x: entry.manage.label }), entry.manage.href, entry.availability.available ? "secondary" : "primary") : "";
    const places = entry.where.filter(place => place !== entry.name);
    const enabled = state.server_enabled === true ? readText("workbench.settings-connection-status.enabled") : "";
    const version = versionBlock(entry, ref.owner === "connection" ? readText("workbench.kit.server-updated") : undefined);
    const exported = exportControl(kit, pack);
    const actions = renderNowBlock({ status: "", actions: library + (exported?.actions ?? ""), menu: exported?.menu });
    const connection = `<details class="mw-disclosure kit-connection"><summary>${esc(readText("workbench.kit.server-details"))}</summary>
        <div>${section(readText("workbench.kit.server-direction"), note(readText("workbench.kit.inbound-only")))}
        ${enabled ? section(readText("workbench.kit.server-switch"), note(enabled)) : ""}
        ${places.length ? section(readText("workbench.kit.where-used"), note(globalThis.format.list.text(places))) : ""}
        ${version}${section(readText("workbench.picker.source"), note(pack.name))}${usageBlock(entry)}
        ${note(readText("workbench.kit.inventory-read-only"))}${actions}</div></details>`;
    return `<header class="kit-server"><h3 tabindex="-1">${esc(entry.name)}</h3>
      <p class="kit-source">${serverMark(entry, true)}<span class="kit-dot">·</span>${esc(scopeName(entry))}</p>
      ${entry.description ? `<p>${esc(entry.description)}</p>` : ""}</header>
      <div class="kit-server-now">${inventory}${manageLink}</div>${records(connection)}`;
  }
  if (ref.part === "outbound") {
    const clients = state.granted_to ?? [];
    rows.push({ name: readText("workbench.kit.server"), meaning: readText("workbench.kit.server-reachability"), mark: mark(readText("workbench.kit.runs-with-host"), "idle", "ready") });
    rows.push({ name: readText("workbench.kit.external-clients"), meaning: readText("workbench.kit.which-external-clients"), go: manage(entry, readText("workbench.capabilities.external-access")),
      mark: clients.length ? mark(readText("workbench.kit.allowed-clients", { n: clients.length, list: listArg(clients.map(client => client.title)) }), "idle", "ready") : mark(readText("workbench.kit.nobody-granted"), "quiet", "idle") });
  } else rows.push({ name: readText("workbench.kit.tools-available"), meaning: readText("workbench.kit.registered-and-callable"), mark: entryMark(entry), go: library });
  const now = renderStateRows(rows) + note(readText("workbench.kit.inventory-read-only"));
  return `${entryHeader(entry)}${section(readText("workbench.kit.server-parts"), now)}${usageBlock(entry)}${entry.where.length ? section(readText("workbench.kit.where-used"), whereBlock(entry)) : ""}${versionBlock(entry)}${sourceBlock(kit, pack)}`;
}

export function promptSub(entry: KitEntry, reference = false): string {
  if (reference) return `${sourceTitle(entry)} · ${readText("workbench.kit.unassigned")}`;
  const change = entry.version?.change;
  return change?.kind === "default_updated" ? readText("workbench.kit.default-updated-row") : entry.version?.label ? `${entry.version.label} · ${sourceTitle(entry)}` : sourceTitle(entry);
}

function usesByEntry(entry: KitEntry): string {
  const uses = entry.kind === "skill" ? entry.skill.recent_uses : undefined;
  const rows = uses ? Object.keys(uses).filter(caller => uses[caller]) : [];
  return rows.length ? note(globalThis.format.list.text(rows.map(caller => `${sceneWord(caller)} · ${readText("workbench.kit.recent-uses", { n: uses![caller]! })}`))) : "";
}

function skillOuter(kit: Kit, entry: Of<"skill">, project: string, source: string): string {
  const key = skillKey(entry.skill.ref);
  const roles = kit.catalog.entries.flatMap(row => row.kind === "role" && row.role.skills?.some(ref => skillKey(ref) === key) ? [row.name] : []);
  const scenes = (kit.catalog.bindings ?? []).filter(binding => binding.skills.some(ref => skillKey(ref) === key)).map(binding => sceneWord(binding.scene));
  const link = (label: string, names: string[]) => names.length ? `<span>${esc(label)} <strong>${esc(globalThis.format.list.text(names))}</strong></span>` : "";
  const associations = link(kindName("role"), roles) + link(readText("workbench.kit.scenes"), scenes);
  const prompts = kit.catalog.entries.filter(row => row.kind === "prompt" && row.prompt.skills?.some(ref => skillKey(ref) === key));
  const related = prompts.length ? section(kindName("prompt"), `<ul class="mw-items">${prompts.map(row => entryRow(row, promptSub(row), false)).join("")}</ul>`) : "";
  const extras = usageBlock(entry, false) + usesByEntry(entry);
  const settings = project ? `/projects/${encodeURIComponent(project)}/settings` : "/settings";
  const assigned = associations ? `<div class="kit-associated">${associations}</div>` : "";
  return `<div class="kit-related">${assigned}${related}</div>
    <details class="mw-disclosure kit-outer"><summary>${esc(readText("workbench.kit.extras"))}</summary>
      <div class="kit-activity">${associations ? "" : note(readText("workbench.kit.no-assignments"))}${extras}
        <div class="kit-chips">${goTo(readText("workbench.kit.role-skills"), settings + "/characters")}${goTo(readText("workbench.kit.scenes"), settings + "/scenes")}</div>${source}</div></details>`;
}

function sourceBlock(kit: Kit, pack: KitPack) {
  const exported = exportControl(kit, pack);
  return exported ? renderNowBlock({ status: esc(readText("workbench.kit.export-kit-title", { p: pack.name })), actions: exported.actions, menu: exported.menu }) : "";
}

export function itemMarkup(kit: Kit, entry: KitEntry, pack: KitPack, project: string, from?: string) {
  const previous = from && from !== entry.key ? kit.byKey.get(from) : undefined;
  const up = previous ? readText("workbench.kit.back-to-entry", { name: previous.name }) : readText("workbench.ui.back");
  const trail = renderDetailTrail({ up, path: [kindName(entry.kind)], label: readText("workbench.kit.location"),
    attrs: { ...act("up"), "data-up-entry": previous?.name } });
  if (entry.kind === "mcp") return trail + mcpDetail(kit, entry, pack);
  const source = sourceBlock(kit, pack);
  // The Skill editor appends its own controls before .kit-outer.
  switch (entry.kind) {
    case "skill": return trail + skillOuter(kit, entry, project, source);
    case "prompt": return trail + promptDetail(kit, entry, pack, source);
    case "role": return trail + roleDetail(kit, entry, pack, source);
    case "tool": return trail + toolDetail(kit, entry, source);
  }
}
