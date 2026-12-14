import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { el, messageOf, type FindPart } from "./common.js";

declare const molisWorkRequest: <T>(path: string, options: { body: unknown }) => Promise<T>;

export interface SkillHost { q: FindPart; changed: () => void }

/** The Skills a Character works with (`skills`): listed for its rounds and read when the task needs one. */
export interface SkillClient {
  controls(busy: boolean): void;
  refresh(): Promise<void>;
  value(): SkillRef[];
  render(value: SkillRef[] | undefined): void;
  describe(value: SkillRef[] | undefined): string;
}

interface Choice { ref: SkillRef; name: string; pack: string; description: string; available: boolean }

const key = (ref: SkillRef): string => JSON.stringify([ref.source.plugin_id, ref.skill_id]);
const refOf = (entry: SkillCatalogEntry): SkillRef => ({ source: { kind: "plugin", plugin_id: entry.ref.source.plugin_id }, skill_id: entry.ref.skill_id });

/** What the catalog offers, then the chosen Skills it no longer has (kept, shown unavailable until removed). */
function choicesOf(entries: readonly SkillCatalogEntry[], refs: readonly SkillRef[]): Choice[] {
  const found: Choice[] = entries.map(entry => ({ ref: refOf(entry), name: entry.name, pack: entry.pack.title, available: entry.availability.available,
    description: entry.state === "off" && entry.settings_revision > 0 ? globalThis.t.text("workbench.characters.skills-off") : entry.description }));
  for (const ref of refs) {
    if (!found.some(row => key(row.ref) === key(ref))) found.push({ ref, name: ref.skill_id, pack: ref.source.plugin_id, available: false,
      description: globalThis.t.text("workbench.characters.skills-kept-unavailable") });
  }
  return found;
}

export function characterSkillClient(host: SkillHost): SkillClient {
  const { q, changed } = host;
  const part = <T extends HTMLElement = HTMLElement>(name: string): T => {
    const node = q<T>(name);
    if (!node) throw new Error("Characters page part missing: data-character-" + name);
    return node;
  };
  const container = part("skills-list"), status = part("skills-status");
  let entries: SkillCatalogEntry[] = [], refs: SkillRef[] = [], busy = false;

  const controls = (value: boolean): void => {
    busy = value;
    container.querySelectorAll("input").forEach(input => { input.disabled = busy || (input.dataset.available !== "true" && !input.checked); });
  };
  const choiceRow = (row: Choice): HTMLLabelElement => {
    const label = document.createElement("label"), input = document.createElement("input"), copy = document.createElement("span");
    label.className = "mw-check-row"; input.type = "checkbox"; input.className = "mw-check";
    input.checked = refs.some(ref => key(ref) === key(row.ref)); input.dataset.available = String(row.available);
    const identity = el("span", row.name + " · " + row.pack); identity.translate = false;
    copy.append(identity, " — ", el("span", row.description));
    input.onchange = () => { refs = refs.filter(ref => key(ref) !== key(row.ref)); if (input.checked) refs.push(row.ref); changed(); };
    label.append(input, copy);
    return label;
  };
  const list = (): void => {
    container.replaceChildren();
    const shown = choicesOf(entries, refs);
    for (const row of shown) container.append(choiceRow(row));
    if (!shown.length) container.textContent = globalThis.t.text("workbench.characters.skills-empty");
    controls(busy);
  };
  const refresh = async (): Promise<void> => {
    try {
      entries = (await molisWorkRequest<{ skills: SkillCatalogEntry[] }>("/api/skills/list", { body: {} })).skills;
      status.textContent = "";
      list();
    } catch (error) {
      const original = el("span", messageOf(error)); original.translate = false;
      status.replaceChildren(el("span", globalThis.t.text("workbench.characters.skills-failed")), original);
    }
  };
  return {
    controls, refresh,
    value: () => structuredClone(refs),
    render: value => { refs = structuredClone(value ?? []); list(); },
    describe: value => value?.length ? globalThis.format.list.text(value.map(ref => entries.find(entry => key(refOf(entry)) === key(ref))?.name ?? ref.skill_id))
      : globalThis.t.text("workbench.characters.skills-none"),
  };
}
