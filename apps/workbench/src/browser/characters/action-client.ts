import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { el, type ActionRef, type CharacterRequest, type FindPart } from "./common.js";

function requirePart<T extends HTMLElement = HTMLElement>(q: FindPart, name: string): T {
  const node = q<T>(name);
  if (!node) throw new Error("Characters page part missing: data-character-" + name);
  return node;
}

function catalogCheckboxRow(
  checked: boolean,
  available: boolean,
  identityText: string,
  noTranslate: boolean,
  description: string,
  onChange: (checked: boolean) => void,
): HTMLLabelElement {
  const label = document.createElement("label");
  const input = document.createElement("input");
  const copy = document.createElement("span");
  label.className = "mw-check-row";
  input.type = "checkbox";
  input.className = "mw-check";
  input.checked = checked;
  input.dataset.available = String(available);
  const identity = el("span", identityText);
  if (noTranslate) identity.translate = false;
  copy.append(identity, el("span", description, "roles-description"));
  input.onchange = () => onChange(input.checked);
  label.append(input, copy);
  return label;
}

function showCatalogError(status: HTMLElement, lead: string, error: unknown): void {
  const original = el("span");
  original.translate = false;
  molisWorkRequest.show(original, error, globalThis.t.text("workbench.characters.request-failed"));
  status.replaceChildren(el("span", lead), original);
}

/* ───────── Action catalog client ───────── */

/** A row of the common Agent action catalog (`GET /actions`): only what this view reads. */
interface ActionRow {
  capability_id: string;
  action: { title: string; description: string; audiences: string[] };
  provider: { provider_id: string; title: string };
  availability: { available: boolean; reason: string };
}

interface ActionChoice { ref: ActionRef; title: string; source: string; available: boolean; description: string }

export interface ActionHost { q: FindPart; request: CharacterRequest; changed: () => void }

/** The view of the action choice: what the Character form shows and keeps. `null` inherits the task's choice. */
export interface ActionClient {
  controls(busy: boolean): void;
  refresh(): Promise<void>;
  value(): ActionRef[] | null;
  render(value: ActionRef[] | null | undefined): void;
  describe(value: ActionRef[] | null | undefined): string;
}

const actionKey = (ref: ActionRef): string => JSON.stringify([ref.capability_id, ref.provider_id]);
const exactAction = (view: ActionRow): ActionRef => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });

/** What the catalog offers to an Agent, then the selected references the catalog no longer offers (kept, shown unavailable). */
function actionChoicesOf(rows: ActionRow[], refs: ActionRef[]): ActionChoice[] {
  const found: ActionChoice[] = rows.filter(row => row.action.audiences.includes("agent")).map(row => ({
    ref: exactAction(row), title: row.action.title, source: row.provider.title,
    available: row.availability.available, description: row.availability.available ? row.action.description : row.availability.reason,
  }));
  for (const ref of refs) {
    if (!found.some(row => actionKey(row.ref) === actionKey(ref))) {
      found.push({
        ref, title: globalThis.t.text("workbench.characters.actions-kept-unavailable-short"), source: "", available: false,
        description: globalThis.t.text("workbench.characters.actions-kept-unavailable"),
      });
    }
  }
  return found;
}

function describeActionRefs(rows: ActionRow[], value: ActionRef[] | null | undefined): string {
  if (value == null) return globalThis.t.text("workbench.characters.actions-inherit-task");
  if (!value.length) return globalThis.t.text("workbench.characters.actions-none");
  return globalThis.format.list.text(value.map(ref => {
    const row = rows.find(item => actionKey(exactAction(item)) === actionKey(ref));
    return row ? row.action.title + " · " + row.provider.title : globalThis.t.text("workbench.characters.actions-kept-unavailable-short");
  }));
}

/** The catalog keeps selected references visible while the person edits a Character. */
export function characterActionClient(host: ActionHost): ActionClient {
  const { q, request, changed } = host;
  const inherit = requirePart<HTMLInputElement>(q, "actions-inherit");
  const container = requirePart(q, "actions-list");
  const field = requirePart(q, "actions-field");
  const status = requirePart(q, "actions-status");
  const refreshButton = requirePart<HTMLButtonElement>(q, "actions-refresh");
  let rows: ActionRow[] = [], refs: ActionRef[] = [], busy = false, reading = false;

  const controls = (value: boolean): void => {
    busy = value;
    inherit.disabled = busy;
    refreshButton.disabled = busy || reading;
    container.querySelectorAll("input").forEach(input => { input.disabled = busy || (input.dataset.available !== "true" && !input.checked); });
  };
  const list = (): void => {
    container.replaceChildren();
    field.hidden = inherit.checked;
    const shown = actionChoicesOf(rows, refs);
    for (const row of shown) {
      container.append(catalogCheckboxRow(
        refs.some(ref => actionKey(ref) === actionKey(row.ref)),
        row.available,
        row.source ? row.title + " · " + row.source : row.title,
        Boolean(row.source),
        row.description,
        checked => { refs = refs.filter(ref => actionKey(ref) !== actionKey(row.ref)); if (checked) refs.push(row.ref); changed(); },
      ));
    }
    if (!shown.length) container.textContent = globalThis.t.text("workbench.characters.actions-empty");
    controls(busy);
  };
  const refresh = async (announce = false): Promise<void> => {
    if (reading) return;
    reading = true; controls(busy); status.textContent = globalThis.t.text("workbench.characters.actions-reading");
    try {
      rows = (await request<{ actions: ActionRow[] }>("GET", "/actions")).actions;
      list();
      status.textContent = announce ? globalThis.t.text("workbench.characters.actions-updated") : "";
    } catch (error) {
      showCatalogError(status, globalThis.t.text("workbench.characters.actions-failed"), error);
    } finally {
      reading = false; controls(busy);
    }
  };
  inherit.onchange = () => { list(); changed(); };
  refreshButton.onclick = () => void refresh(true);
  return {
    controls, refresh,
    value: () => inherit.checked ? null : structuredClone(refs),
    render: value => { refs = structuredClone(value || []); inherit.checked = value == null; list(); },
    describe: value => describeActionRefs(rows, value),
  };
}

/* ───────── Skill catalog client ───────── */

export interface SkillHost { q: FindPart; projectApi: string; changed: () => void; listed: () => void }

/** The Skills a Character works with (`skills`): listed for its rounds and read when the task needs one. */
export interface SkillClient {
  controls(busy: boolean): void;
  refresh(member: boolean): Promise<void>;
  personalWarning(original: SkillRef[] | undefined): string;
  value(): SkillRef[];
  render(value: SkillRef[] | undefined): void;
  describe(value: SkillRef[] | undefined): string;
}

interface SkillChoice { ref: SkillRef; name: string; pack: string; description: string; available: boolean }

const skillKey = (ref: SkillRef): string => JSON.stringify([ref.source.plugin_id, ref.skill_id]);
const skillRefOf = (entry: SkillCatalogEntry): SkillRef => ({ source: { kind: "plugin", plugin_id: entry.ref.source.plugin_id }, skill_id: entry.ref.skill_id });

function skillChoicesOf(entries: readonly SkillCatalogEntry[], refs: readonly SkillRef[], listed: boolean): SkillChoice[] {
  const found: SkillChoice[] = entries.map(entry => ({
    ref: skillRefOf(entry), name: entry.name, available: entry.availability.available,
    pack: entry.pack.scope === "project" ? globalThis.t.text("workbench.characters.skills-project-pack", { pack: entry.pack.title }) : entry.pack.title,
    description: entry.state === "off" && entry.settings_revision > 0 ? globalThis.t.text("workbench.characters.skills-off") : entry.description,
  }));
  for (const ref of refs) {
    if (!found.some(row => skillKey(row.ref) === skillKey(ref))) {
      found.push({
        ref, name: ref.skill_id, pack: ref.source.plugin_id, available: false,
        description: listed ? globalThis.t.text("workbench.characters.skills-kept-unavailable") : "",
      });
    }
  }
  return found;
}

export function characterSkillClient(host: SkillHost): SkillClient {
  const { q, changed } = host;
  const container = requirePart(q, "skills-list");
  const status = requirePart(q, "skills-status");
  const search = requirePart<HTMLInputElement>(q, "skill-search");
  let entries: SkillCatalogEntry[] = [], refs: SkillRef[] = [], busy = false;
  let read = 0, state: "loading" | "failed" | "listed" = "loading";

  const controls = (value: boolean): void => {
    busy = value;
    container.querySelectorAll("input").forEach(input => { input.disabled = busy || (input.dataset.available !== "true" && !input.checked); });
  };
  const list = (): void => {
    container.replaceChildren();
    const needle = search.value.trim().toLocaleLowerCase();
    const shown = skillChoicesOf(entries, refs, state === "listed").filter(row => !needle || [row.name, row.pack, row.description].some(text => text.toLocaleLowerCase().includes(needle)));
    for (const row of shown) {
      container.append(catalogCheckboxRow(
        refs.some(ref => skillKey(ref) === skillKey(row.ref)),
        row.available,
        row.name + " · " + row.pack,
        true,
        row.description,
        checked => { refs = refs.filter(ref => skillKey(ref) !== skillKey(row.ref)); if (checked) refs.push(row.ref); changed(); },
      ));
    }
    if (!shown.length && !status.textContent) container.textContent = needle ? globalThis.t.text("workbench.roles.no-skill-found") : globalThis.t.text("workbench.characters.skills-empty");
    controls(busy);
  };
  search.oninput = list;
  const refresh = async (member: boolean): Promise<void> => {
    const seq = ++read;
    state = "loading";
    entries = [];
    status.textContent = globalThis.t.text("workbench.characters.loading");
    try {
      const path = member ? host.projectApi : "/api/skills/list";
      const result = await molisWorkRequest<{ skills: SkillCatalogEntry[] }>(path, { body: {}, readOnly: true });
      if (seq !== read) return;
      entries = result.skills;
      state = "listed";
      status.textContent = "";
    } catch (error) {
      if (seq !== read) return;
      state = "failed";
      showCatalogError(status, globalThis.t.text("workbench.characters.skills-failed"), error);
      const retry = el("button", globalThis.t.text("common.control.retry"), "mw-btn mw-btn--secondary mw-btn--sm");
      retry.type = "button";
      retry.onclick = () => { if (seq === read) void refresh(member); };
      status.append(retry);
    }
    list();
    host.listed();
  };
  const personalWarning = (original: SkillRef[] = []): string => {
    const selected = new Set(refs.map(skillKey));
    const local = entries.filter(row => row.pack.scope === "project" && selected.has(skillKey(skillRefOf(row))));
    if (local.length) return globalThis.t.text("workbench.characters.skills-project-only", {
      skills: globalThis.format.list.text(local.map(row => row.name + " · " + row.pack.title)),
    });
    const known = new Set([...original.map(skillKey), ...entries.map(entry => skillKey(skillRefOf(entry)))]);
    if (refs.some(ref => !known.has(skillKey(ref)))) return globalThis.t.text(state === "listed" ? "workbench.characters.skills-check-missing"
      : state === "loading" ? "workbench.characters.loading" : "workbench.characters.skills-check-failed");
    return "";
  };
  return {
    controls, refresh, personalWarning,
    value: () => structuredClone(refs),
    render: value => { search.value = ""; refs = structuredClone(value ?? []); list(); },
    describe: value => value?.length ? globalThis.format.list.text(value.map(ref => entries.find(entry => skillKey(skillRefOf(entry)) === skillKey(ref))?.name ?? ref.skill_id))
      : globalThis.t.text("workbench.characters.skills-none"),
  };
}
