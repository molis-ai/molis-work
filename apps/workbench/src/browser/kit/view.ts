import type { KitEntry, KitKind, KitToolOrigin } from "@molis-ai/molis-work-contracts/platform/kit-report";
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
  serverParts,
  sourceTitle,
  statusLine,
  type Kit,
  type PackGroup,
} from "./common.js";
import type { Asking, Workshop } from "./editor.js";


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
  const roles = kit.catalog.entries.filter((role): role is Of<"role"> => role.kind === "role" && role.role.host_tools.includes(entry.ref.tool));
  const now = renderNowBlock({ status: statusLine(entryMark(entry), readText(ORIGIN[entry.tool.origin])), note: readText("workbench.kit.tools-cannot-be-switched") });
  const opened = roles.length ? `<p class="kit-chips">${roles.map(role => button(role.name, { icon: KIND_GLYPH.role, attrs: act("item", role.key) })).join("")}</p>` : note(readText("workbench.kit.no-allowing-role"));
  return `${entryHeader(entry)}${section(readText("workbench.kit.now"), now)}${section(readText("workbench.kit.tool-roles"), opened)}${usageBlock(entry)}${versionBlock(entry)}`;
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
function skillOuter(entry: KitEntry, project: string, source: string): string {
  const roles = project ? `/projects/${encodeURIComponent(project)}/settings/characters` : "/settings/characters";
  const jump = goTo(readText("workbench.kit.role-skills"), roles, "ghost");
  return `<section class="kit-outer" aria-label="${esc(readText("workbench.kit.extras"))}"><h4>${esc(readText("workbench.kit.extras"))}</h4>${usageBlock(entry, false)}${usesByEntry(entry)}${entry.where.length ? whereBlock(entry) : ""}<div class="kit-chips">${jump}</div>${source}</section>`;
}

export interface View {
  pack?: string;
  item?: string;
  from?: string;
  query: string;
  kind: KitKind | "all" | "action";
  scene?: string;
  expanded?: boolean;
  group: PackGroup | "all";
  detail: boolean;
  importing?: Importing;
  asking?: Asking;
  workshop?: Workshop;
}

function stateGroup(entry: KitEntry): PackGroup {
  if (!entry.availability.available) return "na";
  if (entry.kind === "skill" && entry.skill.state === "off") return "off";
  if (entry.kind === "mcp") {
    if (entry.ref.part === "outbound") return entry.mcp.granted_to?.length ? "on" : "off";
    if (entry.ref.part === "server") return entry.mcp.server_enabled === false ? "off" : entry.mcp.health === "connected" ? "on" : "na";
    if (!entry.mcp.action_available) return "na";
  }
  return "on";
}

/** Keep installation identity for export. The directory shows each catalog entry once, even for shared tools. */
export function directoryEntries(kit: Kit, view: View) {
  const needle = view.query.trim().toLocaleLowerCase();
  return kit.catalog.entries.filter(entry => {
    if (view.kind !== "all" && view.kind !== entry.kind) return false;
    if (view.group !== "all" && stateGroup(entry) !== view.group) return false;
    if (view.scene && (entry.kind !== "skill" || entry.skill.applies_to !== "both" && entry.skill.applies_to !== view.scene)) return false;
    if (!needle) return true;
    const fields = [entry.name, entry.description, sourceTitle(entry), kindName(entry.kind), ...entry.where];
    if (entry.kind === "tool") fields.push(entry.ref.tool);
    if (entry.kind === "skill") fields.push(entry.skill.ref.skill_id, entry.skill.pack.title);
    return fields.some(value => value?.toLocaleLowerCase().includes(needle));
  });
}

function directoryRow(entry: KitEntry, mixed: boolean) {
  const tool = entry.kind === "tool" && entry.ref.tool !== entry.name ? `<code class="kit-code">${esc(entry.ref.tool)}</code>` : "";
  const source = entry.kind === "skill" ? entry.skill.pack.title : sourceTitle(entry);
  return `<li><button type="button" class="kit-row" data-kit-act="item" data-kit-v="${esc(entry.key)}">
    ${mixed ? `<span class="kit-category">${esc(kindName(entry.kind))}</span>` : ""}
    <span class="kit-caption"><strong>${esc(entry.name)}</strong>${tool}${entry.description ? `<small>${esc(entry.description)}</small>` : ""}</span>
    <span class="kit-origin">${esc(source)}</span><span class="kit-status">${entryMark(entry)}</span>${icon("chevron-right")}
  </button></li>`;
}

export function directoryMarkup(kit: Kit, view: View, library: boolean, pluginsHref: string) {
  if (view.kind === "action") return "";
  const rows = directoryEntries(kit, view);
  const combined = library && view.kind === "all";
  const shown = combined && !view.expanded ? rows.slice(0, 6) : rows;
  const more = combined && rows.length > 6 ? button(view.expanded ? readText("workbench.kit.less") : readText("workbench.kit.more", { n: rows.length }), { variant: "link", attrs: act("expand") }) : "";
  const clear = view.query && !library ? button(readText("workbench.chooser.clear-search"), { icon: "x", attrs: act("clear-q") })
    : view.group !== "all" ? button(readText("workbench.kit.show-all-states"), { attrs: act("clear-g") }) : "";
  const issues = kit.catalog.issues.map(issue => note(issue.title)).join("");
  const empty = combined ? "" : `<p class="kit-inline-empty">${esc(readText("workbench.kit.no-matches"))}${clear}</p>`;
  const list = shown.length ? `<ul class="kit-rows">${shown.map(entry => directoryRow(entry, view.kind === "all")).join("")}</ul>${more}` : empty;
  const manage = !library && !view.scene && view.kind === "skill" ? goTo(readText("workbench.kit.manage-plugin"), pluginsHref, "ghost") : "";
  return `${issues}${list}${manage ? `<footer class="kit-manage">${manage}</footer>` : ""}`;
}

export function itemMarkup(kit: Kit, entry: KitEntry, pack: KitPack, project: string) {
  const trail = renderDetailTrail({ up: readText("workbench.ui.back"), path: [kindName(entry.kind), entry.name], label: readText("workbench.kit.location"), attrs: act("up") });
  const exported = exportControl(kit, pack);
  const source = exported ? renderNowBlock({ status: esc(readText("workbench.kit.export-kit-title", { p: pack.name })), actions: exported.actions, menu: exported.menu }) : "";
  // The Skill editor appends its own controls before .kit-outer.
  const detail = entry.kind === "skill" ? skillOuter(entry, project, source) : entryDetail(kit, entry, pack) + source;
  return trail + detail;
}
