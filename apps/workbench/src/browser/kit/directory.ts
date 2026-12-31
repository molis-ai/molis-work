import type { KitEntry, KitKind } from "@molis-ai/molis-work-contracts/platform/kit-report";
import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillSceneBinding } from "@molis-ai/molis-work-contracts/services/skills";
import { actionLink, type actionLibrary, type LibraryAction } from "./library.js";
import { overviewButton, pager, pageSize } from "./reading.js";
import { cardFace, pickable, pickFooter, selectedChips, skillFace, skillKey } from "../skill-cards.js";
import { act, button, entryMark, esc, kindName, note, readText, sceneWord, sourceTitle, type Kit, type PackGroup } from "./common.js";
import type { Asking, Workshop } from "./editor.js";
import type { Importing } from "./view.js";

export interface View {
  library?: ReturnType<typeof actionLibrary>;
  pack?: string;
  item?: string;
  from?: string;
  query: string;
  kind: KitKind | "all" | "action";
  scene?: string;
  group: PackGroup | "all" | "auto" | "manual";
  page?: number;
  batch?: Set<string>;
  assignment?: { initial: SkillSceneBinding; refs: SkillRef[] };
  busy?: boolean;
  importing?: Importing;
  asking?: Asking;
  workshop?: Workshop;
}

function stateGroup(entry: KitEntry): PackGroup {
  if (entry.kind === "mcp" && entry.ref.part === "server" && entry.mcp.server_enabled === false) return "off";
  if (!entry.availability.available) return "na";
  if (entry.kind === "skill" && entry.skill.state === "off") return "off";
  if (entry.kind === "mcp") {
    if (entry.ref.part === "outbound") return entry.mcp.granted_to?.length ? "on" : "off";
    if (entry.ref.part === "server") return entry.mcp.health === "connected" ? "on" : "na";
    if (!entry.mcp.action_available) return "na";
  }
  return "on";
}

/** The installation key identifies exports. A scene can pick from the full catalog, including other audiences. */
export function directoryEntries(kit: Kit, view: View) {
  const needle = view.query.trim().toLocaleLowerCase();
  const entries: (KitEntry | LibraryAction)[] = kit.catalog.entries.filter(entry => {
    if (view.kind !== "all" && view.kind !== entry.kind) return false;
    if (view.group === "auto" || view.group === "manual") {
      if (entry.kind !== "skill" || !entry.availability.available || entry.skill.state !== view.group) return false;
    } else if (view.group !== "all" && stateGroup(entry) !== view.group) return false;
    if (view.scene && (entry.kind !== "skill" || entry.skill.applies_to !== "both" && entry.skill.applies_to !== view.scene)) return false;
    if (!needle) return true;
    const fields = [entry.name, entry.description, sourceTitle(entry), kindName(entry.kind), ...entry.where];
    if (entry.kind === "tool") fields.push(entry.ref.tool);
    if (entry.kind === "skill") fields.push(entry.skill.ref.skill_id, entry.skill.pack.title);
    return fields.some(value => value?.toLocaleLowerCase().includes(needle));
  });
  if (view.library && (view.kind === "all" || view.kind === "action")) {
    for (const action of view.library.actions.values()) entries.push(action);
  }
  return entries;
}

export function stateFilters(view: View) {
  const option = (group: View["group"], label: string) => `<button type="button" data-kit-act="state-filter" data-kit-v="${group}" aria-pressed="${view.group === group}">${esc(label)}</button>`;
  const skill = view.kind === "skill";
  return option("all", readText("workbench.kit.all"))
    + (skill ? option("auto", readText("workbench.kit.on-demand")) + option("manual", readText("workbench.skill-picks.state-manual"))
      : option("on", readText("workbench.appearance-picker.use")))
    + option("off", readText(skill ? "workbench.skill-picks.state-off" : "workbench.kit.inactive"))
    + option("na", readText("workbench.kit.needs-attention"));
}

const skillNames = (kit: Kit) => new Map(kit.catalog.entries.flatMap(row => row.kind === "skill" ? [[skillKey(row.skill.ref), row.name] as const] : []));
export function sceneOf(kit: Kit, scene: string): SkillSceneBinding {
  return kit.catalog.bindings?.find(item => item.scene === scene) ?? { scene, skills: [], revision: 0, scope: "home" };
}

export function sceneDirectory(kit: Kit, view: View) {
  if (!kit.catalog.scenes) return note(readText("workbench.kit.read-failed")) + button(readText("common.control.retry"), { attrs: act("retry") });
  const names = skillNames(kit);
  const needle = view.query.trim().toLocaleLowerCase();
  const choices = ["assistant", ...kit.catalog.scenes.map(item => item.scene)];
  const cards = choices.map(scene => {
    const { skills } = sceneOf(kit, scene);
    const summary = skills.length ? globalThis.format.list.text(skills.map(ref => names.get(skillKey(ref)) ?? ref.skill_id)) : readText("workbench.characters.skills-none");
    const name = sceneWord(scene);
    if (needle && ![name, summary].some(field => field.toLocaleLowerCase().includes(needle))) return "";
    return `<li><button type="button" class="skill-tile" data-kit-act="scene" data-kit-v="${esc(scene)}">${cardFace({ name, summary, label: readText("workbench.kit.scenes"),
      footer: `<span>${esc(readText("workbench.kit.choose-skills"))}</span>` })}</button></li>`;
  }).join("");
  return `<p class="kit-scene-note">${esc(readText("workbench.kit.scenes-note"))}</p>${cards ? `<ul class="skill-grid">${cards}</ul>` : note(readText("workbench.kit.no-matches"))}`;
}

export function assignmentBar(kit: Kit, view: View) {
  const { initial, refs } = view.assignment!;
  const dirty = refs.length !== initial.skills.length || refs.some((item, i) => skillKey(item) !== skillKey(initial.skills[i]!));
  const reset = initial.scope === "project" ? button(readText("workbench.kit.inherit"), { variant: "link", attrs: act("inherit"), disabled: view.busy }) : "";
  const summary = refs.length ? readText("workbench.characters.selected-skills-count", { count: refs.length }) : readText("workbench.characters.skills-none");
  return `<div class="kit-loadout kit-assignment"><div class="kit-recipient"><strong>${esc(sceneWord(initial.scene))}</strong><small>${esc(summary)}</small></div>
    <div class="kit-chips">${reset}${button(readText("common.control.cancel"), { attrs: act("scene-cancel"), disabled: view.busy })}${button(readText("common.control.save"), { variant: "primary", attrs: act("scene-save"), disabled: !dirty || view.busy })}</div>
    ${refs.length ? `<div class="skill-strip">${selectedChips(refs, skillNames(kit))}</div>` : ""}</div>`;
}

function batchBar(view: View) {
  const n = view.batch!.size;
  const choose = (state: string, label: string) => button(label, { attrs: act("batch-state", state), disabled: !n || view.busy });
  return `<div class="kit-loadout"><strong>${esc(readText("workbench.characters.selected-skills-count", { count: n }))}</strong><div class="kit-chips">
    ${choose("auto", readText("workbench.kit.on-demand"))}${choose("manual", readText("workbench.skill-picks.state-manual"))}${choose("off", readText("workbench.skill-picks.state-off"))}
    ${button(readText("workbench.kit.export-selected"), { attrs: act("batch-export"), disabled: !n || view.busy })}${button(readText("common.control.cancel"), { attrs: act("batch"), disabled: view.busy })}</div></div>`;
}

function entryLabel(entry: KitEntry, view: View) {
  if (view.kind === "all") return kindName(entry.kind);
  if (entry.kind === "skill") return skillFace(entry.skill).label;
  if (entry.kind === "mcp" && entry.ref.part === "server") return readText("workbench.kit.server");
  return sourceTitle(entry);
}

function directoryCard(entry: KitEntry | LibraryAction, view: View, number: number) {
  if (entry.kind === "action") return actionLink(entry, false, number);
  const skill = entry.kind === "skill" ? entry.skill : undefined;
  const assigning = view.assignment;
  const picked = assigning && skill ? assigning.refs.some(ref => skillKey(ref) === skillKey(skill.ref)) : view.batch?.has(entry.key);
  const blocked = view.busy || assigning && skill && !picked && !pickable(skill);
  const label = entryLabel(entry, view);
  const status = skill && entry.availability.available ? `<span class="kit-state" data-mode="${skill.state}">${esc(readText(skill.state === "auto" ? "workbench.kit.on-demand" : skill.state === "manual" ? "workbench.skill-picks.state-manual" : "workbench.skill-picks.state-off"))}</span>` : entryMark(entry);
  const code = entry.kind === "tool" && entry.ref.tool !== entry.name ? `<code class="kit-code">${esc(entry.ref.tool)}</code>` : "";
  const footer = picked === undefined || blocked ? status : assigning ? pickFooter(picked) : `<span>${esc(readText(picked ? "workbench.kit.selected" : "workbench.kit.select"))}</span>`;
  return `<li><button type="button" class="kit-row skill-tile" data-kit-act="${picked === undefined ? "item" : "pick"}" data-kit-v="${esc(entry.key)}"
    ${picked === undefined ? '' : 'aria-pressed="' + picked + '"'}${blocked ? " disabled" : ""}>${cardFace({ label, name: entry.name, summary: entry.description, footer: code + footer, number, picked })}</button></li>`;
}

function rail(rows: (KitEntry | LibraryAction)[], view: View) {
  return `<nav class="kit-rail" data-overflow-fade="block" aria-label="${esc(readText("workbench.kit.location"))}">${rows.map(row => {
    if (row.kind === "action") return actionLink(row, view.item === row.key);
    const label = row.kind === "tool" && view.kind === "tool"
      ? readText(row.tool.writes ? "workbench.kit.writes" : "workbench.characters.execution-read-only")
      : entryLabel(row, view);
    return `<button type="button" data-kit-act="item" data-kit-v="${esc(row.key)}"${view.item === row.key ? ' aria-current="true"' : ""}>
      <small title="${esc(label)}">${esc(label)}</small><strong>${esc(row.name)}</strong></button>`;
  }).join("")}</nav>`;
}

const OVERVIEW_LABELS: Record<KitKind, string> = {
  skill: "workbench.kit.overview-skills",
  role: "workbench.kit.overview-roles",
  prompt: "workbench.kit.overview-prompts",
  tool: "workbench.kit.overview-tools",
  mcp: "workbench.kit.overview-mcp",
};

export function directoryMarkup(kit: Kit, view: View, library: boolean, detail = "") {
  const rows = directoryEntries(kit, view);
  if (view.assignment) {
    const relevant = new Set(directoryEntries(kit, { ...view, scene: view.assignment.initial.scene }).map(row => row.key));
    rows.sort((a, b) => Number(relevant.has(b.key)) - Number(relevant.has(a.key)));
  }
  const issues = kit.catalog.issues.map(issue => note(issue.title)).join("");
  const index = rows.findIndex(row => row.key === (view.item ?? view.from));
  const total = Math.ceil(rows.length / pageSize);
  const page = view.page = index >= 0 ? Math.floor(index / pageSize) : Math.max(0, Math.min(total - 1, view.page ?? 0));
  if (view.item && detail) {
    const label = library || view.kind === "all" || view.kind === "action"
      ? readText("workbench.kit.overview-library") : readText(OVERVIEW_LABELS[view.kind]);
    return `${issues}<div class="kit-reader"><div class="kit-index">${overviewButton(label)}${rail(rows, view)}</div>${detail}</div>`;
  }
  const shown = rows.slice(page * pageSize, page * pageSize + pageSize);
  const clear = view.query && !library ? button(readText("workbench.chooser.clear-search"), { icon: "x", attrs: act("clear-q") })
    : view.group !== "all" ? button(readText("workbench.kit.show-all-states"), { attrs: act("clear-g") }) : "";
  const empty = `<p class="kit-inline-empty">${esc(readText("workbench.kit.no-matches"))}${clear}</p>`;
  const list = shown.length ? `<ul class="kit-rows skill-grid">${shown.map((entry, i) => directoryCard(entry, view, i + 1)).join("")}</ul>${pager(page, total, shown.length)}` : empty;
  return issues + (view.batch ? batchBar(view) : "") + list;
}
