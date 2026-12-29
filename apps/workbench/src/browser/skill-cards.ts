import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { skillRefKey as skillKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { escapeHtml as esc, icon } from "@molis-ai/molis-work-plugin-sdk/ui";

/** A saved choice follows its source across updates. A one-turn @ still pins the installation. */
export { skillKey };
export const skillRefOf = (entry: SkillCatalogEntry): SkillRef => ({ source: { kind: "plugin", plugin_id: entry.ref.source.plugin_id }, skill_id: entry.ref.skill_id });
export const pickable = (entry: SkillCatalogEntry) => entry.availability.available && !(entry.state === "off" && entry.settings_revision > 0);

export function skillFace(entry: SkillCatalogEntry) {
  const text = globalThis.t.text;
  if (entry.pack.authored_here) return { label: text("workbench.kit.mine"), tone: "mine" };
  if (entry.pack.scope === "project") return { label: text("workbench.kit.project"), tone: "project" };
  return { label: entry.pack.title, tone: entry.runs_scripts || entry.state === "manual" ? "method" : "skill" };
}

interface Card {
  label: string;
  tone: string;
  name: string;
  summary: string;
  number?: number;
  footer: string;
  picked?: boolean;
}

export function cardFace(card: Card) {
  const ending = card.picked === undefined ? icon("chevron-right") : icon(card.picked ? "check" : "plus");
  return `<span class="skill-face" data-tone="${esc(card.tone)}">
    <span class="skill-face__top"><span title="${esc(card.label)}">${esc(card.label)}</span>${card.number ? `<kbd aria-hidden="true">${card.number}</kbd>` : ""}</span>
    <strong>${esc(card.name)}</strong><small>${esc(card.summary)}</small>
    <span class="skill-face__foot">${card.footer}${ending}</span>
  </span>`;
}

export function selectedChips(refs: readonly SkillRef[], names: ReadonlyMap<string, string>) {
  return refs.map((ref, i) => {
    const name = names.get(skillKey(ref)) ?? ref.skill_id;
    return `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-unpick="${i}" aria-label="${esc(globalThis.t.text("workbench.kit.unpick", { name }))}"><span>${esc(name)}</span>${icon("x")}</button>`;
  }).join("");
}

export function pickFooter(checked: boolean) {
  return `<span>${esc(globalThis.t.text(checked ? "workbench.kit.equipped" : "workbench.kit.equip"))}</span>`;
}
