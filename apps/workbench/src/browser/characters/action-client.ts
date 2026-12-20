import { el, type ActionRef, type CharacterRequest, type FindPart } from "./common.js";

/** A row of the common Agent action catalog (`GET /actions`): only what this view reads. */
interface ActionRow {
  capability_id: string;
  action: { title: string; description: string; audiences: string[] };
  provider: { provider_id: string; title: string };
  availability: { available: boolean; reason: string };
}

interface Choice { ref: ActionRef; title: string; source: string; available: boolean; description: string }

export interface ActionHost { q: FindPart; request: CharacterRequest; changed: () => void }

/** The view of the action choice: what the Character form shows and keeps. `null` inherits the task's choice. */
export interface ActionClient {
  controls(busy: boolean): void;
  refresh(): Promise<void>;
  value(): ActionRef[] | null;
  render(value: ActionRef[] | null | undefined): void;
  describe(value: ActionRef[] | null | undefined): string;
}

const key = (ref: ActionRef): string => JSON.stringify([ref.capability_id, ref.provider_id]);
const exact = (view: ActionRow): ActionRef => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });

/** What the catalog offers to an Agent, then the selected references the catalog no longer offers (kept, shown unavailable). */
function choicesOf(rows: ActionRow[], refs: ActionRef[]): Choice[] {
  const found: Choice[] = rows.filter(row => row.action.audiences.includes("agent")).map(row => ({ ref: exact(row), title: row.action.title, source: row.provider.title,
    available: row.availability.available, description: row.availability.available ? row.action.description : row.availability.reason }));
  for (const ref of refs) {
    if (!found.some(row => key(row.ref) === key(ref))) found.push({ ref, title: globalThis.t.text("workbench.characters.actions-kept-unavailable-short"), source: "", available: false, description: globalThis.t.text("workbench.characters.actions-kept-unavailable") });
  }
  return found;
}

function describeRefs(rows: ActionRow[], value: ActionRef[] | null | undefined): string {
  if (value == null) return globalThis.t.text("workbench.characters.actions-inherit-task");
  if (!value.length) return globalThis.t.text("workbench.characters.actions-none");
  return globalThis.format.list.text(value.map(ref => {
    const row = rows.find(item => key(exact(item)) === key(ref));
    return row ? row.action.title + " · " + row.provider.title : globalThis.t.text("workbench.characters.actions-kept-unavailable-short");
  }));
}

/** The catalog keeps selected references visible while the person edits a Character. */
export function characterActionClient(host: ActionHost): ActionClient {
  const { q, request, changed } = host;
  const part = <T extends HTMLElement = HTMLElement>(name: string): T => {
    const node = q<T>(name);
    if (!node) throw new Error("Characters page part missing: data-character-" + name);
    return node;
  };
  const inherit = part<HTMLInputElement>("actions-inherit");
  const container = part("actions-list");
  const field = part("actions-field");
  const status = part("actions-status");
  const refreshButton = part<HTMLButtonElement>("actions-refresh");
  let rows: ActionRow[] = [], refs: ActionRef[] = [], busy = false, reading = false;

  const controls = (value: boolean): void => {
    busy = value;
    inherit.disabled = busy;
    refreshButton.disabled = busy || reading;
    container.querySelectorAll("input").forEach(input => { input.disabled = busy || (input.dataset.available !== "true" && !input.checked); });
  };
  const choiceRow = (row: Choice): HTMLLabelElement => {
    const label = document.createElement("label"), input = document.createElement("input"), copy = document.createElement("span");
    label.className = "mw-check-row"; input.type = "checkbox"; input.className = "mw-check";
    input.checked = refs.some(ref => key(ref) === key(row.ref)); input.dataset.available = String(row.available);
    const identity = el("span", row.source ? row.title + " · " + row.source : row.title); if (row.source) identity.translate = false;
    copy.append(identity, " — ", el("span", row.description));
    input.onchange = () => { refs = refs.filter(ref => key(ref) !== key(row.ref)); if (input.checked) refs.push(row.ref); changed(); };
    label.append(input, copy);
    return label;
  };
  const list = (): void => {
    container.replaceChildren(); field.hidden = inherit.checked;
    const shown = choicesOf(rows, refs);
    for (const row of shown) container.append(choiceRow(row));
    if (!shown.length) container.textContent = globalThis.t.text("workbench.characters.actions-empty");
    controls(busy);
  };
  // `announce`: the person pressed 刷新能力目录, so say the catalog was read again; the drawer's own read on opening says nothing once done.
  const refresh = async (announce = false): Promise<void> => {
    if (reading) return;
    reading = true; controls(busy); status.textContent = globalThis.t.text("workbench.characters.actions-reading");
    try {
      const data = await request<{ actions: ActionRow[] }>("GET", "/actions");
      rows = data.actions; list(); status.textContent = announce ? globalThis.t.text("workbench.characters.actions-updated") : "";
    } catch (error) {
      const original = el("span"); original.translate = false;
      molisWorkRequest.show(original, error, globalThis.t.text("workbench.characters.request-failed"));
      status.replaceChildren(el("span", globalThis.t.text("workbench.characters.actions-failed")), original);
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
    describe: value => describeRefs(rows, value),
  };
}
