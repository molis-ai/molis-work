import { escapeHtml as esc, format } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Blueprint, BlueprintOpening } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { OwnedTextRef, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { BlueprintLibraryPack, BlueprintMissedKind } from "@molis-ai/molis-work-contracts/services/blueprints";
import { btn, glyph } from "./onboarding-parts.js";

/**
 * What a saved setup holds (118-4), looked through before it is saved and again where the person trims one of theirs: the same rows, the same
 * ticks. They read words only through what they are given. Their look is `SETUP_PART_STYLES`.
 */
export type SetupSay = (key: string, values?: Record<string, string | number>) => string;
export type SetupWords = (ref: TextRef | OwnedTextRef) => string;
/** The row for how the panes stand is no part of the blueprint: it is ticked by this name. */
export const SETUP_OPENING = "opening";

export interface SetupItem { part_id: string; name: string; lines: readonly string[] }
/** `apart`: each is read in full and left out by itself. Otherwise the row names them and goes as a whole. */
export interface SetupGroup { key: string; label(n: number): string; items: readonly SetupItem[]; apart: boolean }
/** 「2 个工作流」, counting what the person keeps; one that is left out whole is still called what it was. */
export const rowLabel = ({ label, items }: SetupGroup, left: ReadonlySet<string>): string => label(items.filter(item => !left.has(item.part_id)).length || items.length);
/** Whether the person keeps all of a row, some of it or none, as its tick shows it. */
export type SetupKept = "true" | "mixed" | "false";
export const keptOf = (parts: readonly string[], left: ReadonlySet<string>): SetupKept => { const kept = parts.filter(part => !left.has(part)).length; return !kept ? "false" : kept < parts.length ? "mixed" : "true"; };

/** A Skill by its name and, where a scene does anything but let it run by itself, what it is set to. */
export const skillName = (name: string, state: "auto" | "manual" | "off", say: SetupSay): string =>
  state === "off" ? say("workbench.setups.skill-off", { name }) : state === "manual" ? say("workbench.setups.skill-manual", { name }) : name;

const panesOf = (opening: BlueprintOpening): { plugins: string[]; shown?: string }[] => "panes" in opening ? opening.panes.flatMap(panesOf) : [opening];

/** The opening with only these plugins in it. A pane all of whose plugins went is closed; nothing is left when none stands. */
export function openingWith(opening: BlueprintOpening, keep: (plugin: string) => boolean): BlueprintOpening | null {
  if ("panes" in opening) {
    const [first, second] = opening.panes.map(pane => openingWith(pane, keep));
    return first && second ? { ...opening, panes: [first, second] } : first ?? second ?? null;
  }
  const plugins = opening.plugins.filter(keep);
  if (opening.plugins.length && !plugins.length) return null;
  const { shown } = opening;
  return { plugins, ...(shown !== undefined && (keep(shown) ? { shown } : plugins[0] !== undefined ? { shown: plugins[0] } : {})) };
}

/** The setup without what the person left out. */
export function setupWithout(blueprint: Blueprint, left: ReadonlySet<string>): Blueprint {
  const { opening, ...rest } = blueprint, parts = blueprint.parts.filter(part => !left.has(part.part_id));
  const plugins = new Set(parts.flatMap(({ proposal }) => proposal.kind === "plugin" ? [proposal.plugin_uuid] : []));
  const stands = opening && !left.has(SETUP_OPENING) ? openingWith(opening, plugin => plugins.has(plugin)) : null;
  return { ...rest, parts, ...(stands && { opening: stands }) };
}

function openingGroup(opening: BlueprintOpening, names: ReadonlyMap<string, string>, say: SetupSay): SetupGroup {
  const panes = panesOf(opening), shown = panes.map(pane => names.get(pane.shown ?? "") ?? say("workbench.setups.opening.home"));
  const two = "panes" in opening && panes.length === 2 ? opening.direction : null;
  const label = two === "row" ? say("workbench.setups.opening.row") : two === "column" ? say("workbench.setups.opening.column") : panes.length === 1 ? say("workbench.setups.opening.one") : say("workbench.setups.opening.panes", { n: panes.length });
  const where = two === "row" ? say("workbench.setups.opening.row-with", { first: shown[0]!, second: shown[1]! }) : two === "column" ? say("workbench.setups.opening.column-with", { first: shown[0]!, second: shown[1]! })
    : say("workbench.setups.opening.with", { names: format.list.text(shown) });
  return { key: SETUP_OPENING, label: () => label, apart: false, items: [{ part_id: SETUP_OPENING, name: where + say("workbench.setups.opening.note"), lines: [] }] };
}

/** The rows of a setup in the order a space is set up, the panes last. */
export function setupGroups(blueprint: Blueprint, say: SetupSay, words: SetupWords): SetupGroup[] {
  const groups = new Map<string, { key: string; label: (n: number) => string; items: SetupItem[]; apart: boolean }>(), plugins = new Map<string, string>();
  const into = (key: string, label: (n: number) => string, item: SetupItem, apart = false) => {
    const group = groups.get(key) ?? { key, label, items: [], apart };
    group.items.push(item); groups.set(key, group);
  };
  for (const { part_id, proposal } of blueprint.parts) switch (proposal.kind) {
    case "plugin": { const name = words(proposal.name); plugins.set(proposal.plugin_uuid, name); into("plugin", n => say("workbench.setups.plugins", { n }), { part_id, name, lines: [] }); break; }
    case "role": into("role", n => say("workbench.setups.roles", { n }), { part_id, name: words(proposal.template.title), lines: [proposal.template.instructions] }, true); break;
    case "skill": into("skill", n => say("workbench.setups.skills", { n }), { part_id, name: skillName(proposal.name ? words(proposal.name) : proposal.skill.skill_id, proposal.state, say), lines: [] }); break;
    case "setting": into("setting", n => say("workbench.setups.settings", { n }), { part_id, name: proposal.name ? words(proposal.name) : proposal.key, lines: [] }); break;
    case "content": {
      const kind = proposal.kind_name ? words(proposal.kind_name) : proposal.type;
      into("content:" + proposal.type, n => say("workbench.setups.content", { n, kind }), { part_id, name: proposal.name ? words(proposal.name) : kind, lines: proposal.lines ?? [] }, true);
      break;
    }
    case "connection": break;
  }
  return [...groups.values(), ...(blueprint.opening ? [openingGroup(blueprint.opening, plugins, say)] : [])];
}

/** What a saved one holds, on one line: 「5 个插件、2 个角色、2 个工作流」. */
export function setupHolds({ holds = [] }: Pick<BlueprintLibraryPack, "holds">, say: SetupSay, words: SetupWords): string {
  return format.list.text(holds.map(({ kind, name, count: n }) => kind === "plugin" ? say("workbench.setups.plugins", { n }) : kind === "role" ? say("workbench.setups.roles", { n })
    : kind === "skill" ? say("workbench.setups.skills", { n }) : kind === "setting" ? say("workbench.setups.settings", { n }) : say("workbench.setups.content", { n, kind: name ? words(name) : "" })));
}

/** What could not be read, by the name the row would have had. */
export const missedName = ({ kind, title }: BlueprintMissedKind, say: SetupSay, words: SetupWords): string => title ? words(title)
  : kind === "plugin" ? say("workbench.setups.kind.plugin") : kind === "role" ? say("workbench.setups.kind.role") : kind === "skill" ? say("workbench.setups.kind.skill") : say("workbench.setups.kind.setting");

export interface SetupRowsState { groups: readonly SetupGroup[]; left: ReadonlySet<string>; /** The row that is open. */ open: string; missed?: readonly string[] }

const tick = (parts: readonly string[], left: ReadonlySet<string>, name: string, say: SetupSay) =>
  `<button type="button" class="su-tick" role="checkbox" aria-checked="${keptOf(parts, left)}" aria-label="${esc(say("workbench.setups.include", { name }))}" data-setup-tick="${esc(parts.join(" "))}">${glyph("check")}</button>`;

/** One row a group: pressing its name opens what is in it, in place; the tick leaves it out. `scope` keeps the ids of two lists on a page apart. */
export function setupRows({ groups, left, open, missed = [] }: SetupRowsState, say: SetupSay, scope: string): string {
  return `<div class="su-rows">${groups.map((group, at) => {
    const { key, items, apart } = group, label = rowLabel(group, left), on = items.some(item => !left.has(item.part_id)), shown = open === key, id = `${scope}-${at}`;
    const body = apart ? items.map(item => { const here = !left.has(item.part_id); return `<section class="su-item${here ? "" : " is-out"}"><header><strong>${esc(item.name)}</strong>${tick([item.part_id], left, item.name, say)}</header>${item.lines.map(line => `<p>${esc(line)}</p>`).join("")}</section>`; }).join("")
      : `<p>${esc(format.list.text(items.map(item => item.name)))}</p>`;
    return `<div class="su-row${on ? "" : " is-out"}"><div class="su-head"><button type="button" class="su-open" data-setup-open="${esc(key)}" aria-expanded="${shown}" aria-controls="${esc(id)}"><span>${esc(label)}</span>${glyph("chevron-down")}</button>${
      tick(items.map(item => item.part_id), left, label, say)}</div><div class="su-fold" id="${esc(id)}"${shown ? "" : " inert"}><div>${body}</div></div></div>`;
  }).join("")}${missed.map(name => `<p class="su-missed"><span>${esc(say("workbench.setups.missed", { name }))}</span></p>`).join("")}${missed.length ? btn({ label: say("common.control.retry"), size: "sm", attrs: { "data-setup-again": true } }) : ""}</div>`;
}

/** Ticking a row takes all of it in or out; a row that is partly out (`mixed`) comes back whole. */
export function toggledParts(left: ReadonlySet<string>, parts: readonly string[], on: boolean): Set<string> {
  const next = new Set(left);
  for (const part of parts) if (on) next.add(part); else next.delete(part);
  return next;
}
