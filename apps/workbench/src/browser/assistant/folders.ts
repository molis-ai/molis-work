import type { AssistantFolder } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ComposerChip, ComposerChoiceMention } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { el } from "./stage.js";
import type { Api, ReadText } from "./types.js";

function accessOf(folder: AssistantFolder, say: ReadText) {
  if (!folder.access) return say("workbench.composer.folder-unavailable");
  const access = folder.access === "read" ? say("workbench.project-directories-section.read-only") : say("workbench.project-directories-section.read-write");
  return say("workbench.composer.folder-turn", { access });
}

export function folderReceipt(folder: AssistantFolder, say: ReadText) {
  return el("span", "assistant-folder-receipt", say("workbench.composer.folder-receipt", { name: folder.name, access: accessOf(folder, say) }));
}

/** Kept in this composer instance, never in drafts, attachments, page messages or history. */
export function folderPicker(api: Api, say: ReadText, context: () => string | null) {
  let choice: { target: string; folder: AssistantFolder } | undefined;
  const clear = () => { choice = undefined; };
  const current = () => {
    if (choice && choice.target !== context()) clear();
    return choice?.folder;
  };
  return { current, clear,
    take(folder?: AssistantFolder) { if (folder && folder === choice?.folder) clear(); },
    async choices(query: string, signal: AbortSignal): Promise<ComposerChoiceMention[]> {
      const target = context();
      if (!target) return [];
      const rows = await api<AssistantFolder[]>("/folders");
      if (signal.aborted || target !== context()) return [];
      return rows.filter(row => row.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())).map(folder => ({
        title: folder.name, hint: accessOf(folder, say), group: say("workbench.composer.bring"), icon: "folder", disabled: !folder.access,
        pick() { if (folder.access && target === context()) choice = { target, folder }; },
      }));
    },
    chip(): ComposerChip | null {
      const folder = current();
      if (!folder) return null;
      return { kind: "folder", name: folder.name, source: accessOf(folder, say),
        remove: { label: say("workbench.composer.remove-name", { name: folder.name }), run: clear } };
    },
  };
}

export async function askFolder(card: HTMLElement, key: string, prompt: string, api: Api, say: ReadText,
  submit: (id?: string) => Promise<void>, error: (cause: unknown) => void) {
  if (card.dataset.folder === key) return;
  card.dataset.folder = key;
  const form = el("form", "assistant-folder-form assistant-card"), list = el("div", "assistant-folder-list");
  const skip = el("button", "mw-btn", say("workbench.composer.folder-skip"));
  const send = el("button", "mw-btn mw-btn--primary", say("workbench.composer.folder-send"));
  const actions = el("div", "assistant-folder-actions");
  skip.type = "button"; send.type = "submit"; send.disabled = true;
  actions.append(skip, send);
  form.append(el("strong", "", prompt), list, actions);
  card.replaceChildren(form);
  let selected: string | undefined;
  async function answer(id?: string) {
    if (skip.disabled) return;
    send.disabled = skip.disabled = true;
    try { await submit(id); }
    catch (cause) { error(cause); }
    finally { skip.disabled = false; send.disabled = !selected; }
  }
  skip.onclick = () => void answer();
  form.onsubmit = event => { event.preventDefault(); if (selected) void answer(selected); };
  try {
    const rows = await api<AssistantFolder[]>("/folders");
    if (!rows.length) list.append(el("small", "", say("workbench.composer.folder-unavailable")));
    for (const row of rows.sort((a, b) => Number(!a.access) - Number(!b.access))) {
      const label = el("label"), radio = el("input", "mw-radio");
      radio.type = "radio"; radio.name = "folder"; radio.disabled = !row.access;
      radio.onchange = () => { selected = row.workspace_id; send.disabled = skip.disabled; };
      label.append(radio, el("span", "", row.name), el("small", "", accessOf(row, say)));
      list.append(label);
    }
  } catch (cause) { if (card.dataset.folder === key) { error(cause); delete card.dataset.folder; } }
}
