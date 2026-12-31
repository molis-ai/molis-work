import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { skillRefKey as skillKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { escapeHtml as esc, icon } from "@molis-ai/molis-work-plugin-sdk/ui";

/** A saved choice follows its source across updates. A one-turn @ still pins the installation. */
export { skillKey };
export const skillRefOf = (entry: SkillCatalogEntry): SkillRef => ({ source: { kind: "plugin", plugin_id: entry.ref.source.plugin_id }, skill_id: entry.ref.skill_id });
export const pickable = (entry: SkillCatalogEntry) => entry.availability.available && !(entry.state === "off" && entry.settings_revision > 0);

/** An owner's own reason codes the page has words for; any other code reads 「暂时用不了」 with the owner's detail beside it. */
const REASON: Record<string, string> = {
  plugin_disabled: "workbench.kit.plugin-off", resource_invalid: "workbench.settings-skills.its-text-or-files-are-missing", requires_unmet: "workbench.kit.missing-capability",
  connection_missing: "workbench.kit.service-disconnected", native_only: "workbench.kit.native-only",
};
export const unavailableReason = (reason: string) => globalThis.t.text(REASON[reason] ?? "workbench.settings-skills.unavailable-for-now");

export function skillFace(entry: SkillCatalogEntry) {
  const text = globalThis.t.text;
  if (entry.pack.authored_here) return { label: text("workbench.kit.mine") };
  if (entry.pack.scope === "project") return { label: text("workbench.kit.project") };
  return { label: entry.pack.title };
}

interface Card {
  label: string;
  name: string;
  titleId?: string;
  summary: string;
  number?: number;
  footer: string;
  picked?: boolean;
}

export function cardFace(card: Card) {
  const ending = card.picked === undefined ? "" : icon(card.picked ? "check" : "plus");
  return `<span class="skill-face">
    <span class="skill-face__top">${card.number ? `<kbd aria-hidden="true">${String(card.number).padStart(2, "0")}</kbd>` : ""}<span title="${esc(card.label)}">${esc(card.label)}</span></span>
    <strong class="skill-face__name"${card.titleId ? ` id="${esc(card.titleId)}"` : ""}>${esc(card.name)}</strong><small class="skill-face__summary">${esc(card.summary)}</small>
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
  return `<span>${esc(globalThis.t.text(checked ? "workbench.kit.selected" : "workbench.kit.select"))}</span>`;
}
