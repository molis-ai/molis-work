import { renderMatterJot } from "../../matters-parts.js";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type Choice, openChoices } from "../notifications/later.js";
import { groupDisplayName, showUndoOrToast } from "../mainline-names.js";
import { type Arranged, asksDay, itemName } from "./model.js";
import type { MattersHost } from "./ports.js";

interface Draft {
  text?: string;
  saving?: boolean;
  selection?: [number, number, "forward" | "backward" | "none"];
}
type ItemForm = ({ id: string; type: "rename" | "ask" } & Draft) | { id: string; type: "date"; kind: string };

/** What the list of all matters keeps of itself while it shows. */
export interface ListState {
  by: Arranged; editing: string; adding: boolean; doneOpen: boolean; selected?: Set<string>;
  jotting?: Draft;
  readonly edits: Map<string, ItemForm>;
}
export interface ListPorts {
  readonly host: MattersHost;
  readonly state: ListState;
  readonly line: boolean;
  /** Draws the page again; `focus` is where the keyboard goes on. */
  draw(focus?: string): void;
  /** Shows what is in a matter. */
  inside(id: string): void;
  make(id: string, station: string): void;
  /** Runs a change of the mainline and reads it again. */
  change(path: string, body: Record<string, unknown>, focus?: string): Promise<boolean>;
}

export const tail = (id: string) => `[data-mt-open="${CSS.escape(id)}"]`;
const BY = { group: "workbench.matters.by-group", who: "workbench.matters.by-who", state: "workbench.matters.by-state" } as const;
export const arrangedWords = (by: Arranged) => t.text(BY[by]);

export function openArrange(ports: ListPorts, from: HTMLElement): void {
  const { state, draw } = ports, by = (key: Arranged): Choice => ({ label: arrangedWords(key), note: state.by === key ? t.text("workbench.matters.now-so") : "", pick: () => { state.by = key; draw("[data-mt-arrange]"); } });
  openChoices({ from, within: document.body, title: t.text("workbench.matters.arrange"), groups: [(["group", "who", "state"] as const).map(by), [
    { label: t.text("workbench.mainline.add-group"), note: "", pick: () => { state.by = "group"; state.adding = true; draw('[data-mt-name="group"] input'); } },
    { label: t.text("workbench.matters.select-some"), note: "", pick: () => { state.by = "group"; state.selected = new Set(); draw(); } }]] });
}

export function openGroupMenu(ports: ListPorts, from: HTMLElement, id: string): void {
  const { state, draw, change, host } = ports, last = host.view.read().mainline.groups.length < 2;
  openChoices({ from, within: document.body, title: t.text("workbench.matters.group-menu"), groups: [[
    { label: t.text("workbench.mainline.rename-group"), note: "", pick: () => { state.editing = id; draw(`[data-mt-name="group:${CSS.escape(id)}"] input`); } },
    ...(last ? [] : [{ label: t.text("workbench.mainline.delete-group"), note: t.text("workbench.matters.group-kept"), pick: () => {
      void change("/api/mainline/groups/edit", { op: "delete", group_id: id }).then(done => { if (done) host.toast(t.text("workbench.mainline.delete-group-toast")); }); } }])]] });
}

/** Name a new matter for an object without leaving the object’s page. */
export function nameMatterForObject(from: HTMLElement, named: (name: string, requestId: string) => Promise<boolean>): void {
  const holder = document.createElement("div"), { signal, abort } = (() => { const ended = new AbortController(); return { signal: ended.signal, abort: () => ended.abort() }; })();
  holder.className = "mw-menu"; holder.setAttribute("popover", "manual"); holder.setAttribute("role", "dialog"); holder.setAttribute("aria-label", t.text("workbench.matters.add")); holder.innerHTML = renderMatterJot();
  const close = (back = false) => { if (signal.aborted) return; abort(); holder.remove(); from.setAttribute("aria-expanded", "false"); if (back && from.isConnected) from.focus({ preventScroll: true }); };
  const input = holder.querySelector("input")!, attempts = new Map<string, string>();
  holder.addEventListener("submit", async event => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name || input.readOnly || signal.aborted) return;
    // A lost reply may mean that the new matter already exists. Retry only that name with its own request.
    const requestId = attempts.get(name) ?? crypto.randomUUID();
    attempts.set(name, requestId);
    input.readOnly = true;
    try { if (await named(name, requestId)) close(); }
    finally { input.readOnly = false; }
  });
  holder.addEventListener("keydown", event => { event.stopPropagation(); if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); close(true); } });
  document.addEventListener("pointerdown", event => { const trail = event.composedPath(); if (!trail.includes(holder) && !trail.includes(from)) close(); }, { capture: true, signal });
  document.body.append(holder); holder.showPopover();
  const at = from.getBoundingClientRect(); holder.style.position = "fixed"; holder.style.inset = "auto"; holder.style.margin = "0"; holder.style.left = `${Math.max(10, Math.min(at.left, innerWidth - holder.offsetWidth - 10))}px`; holder.style.top = `${at.bottom + 4}px`;
  from.setAttribute("aria-expanded", "true"); input.focus();
}

export function newList(edits: ListState["edits"]): ListState {
  return { by: "group", editing: "", adding: false, doneOpen: false, edits };
}

/** A quick rename or choice of day can cover an unfinished request without replacing it. */
export function itemForm(state: ListState, id: string): ItemForm | undefined {
  return state.edits.get("date:" + id) ?? state.edits.get("rename:" + id) ?? state.edits.get("ask:" + id);
}

export function draftFor(state: ListState, key: string): Draft | undefined {
  if (key === "jot" || key === "item") return state.jotting;
  const form = state.edits.get(key);
  return form?.type === "date" ? undefined : form;
}

export function syncDraft(form: HTMLFormElement, draft: Draft): void {
  form.ariaBusy = String(!!draft.saving);
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
  if (submit) submit.disabled = !!draft.saving;
}

/** While a save is on its way, the next words start a different draft. Its predecessor can only clear itself. */
export function rememberDraft(state: ListState, target: EventTarget | null): void {
  if (!(target instanceof HTMLInputElement) || !target.form) return;
  const key = target.form.dataset.mtName;
  if (!key) return;
  let draft = draftFor(state, key);
  if (key === "item" || key === "jot") {
    if (!draft || draft.saving && target.value !== draft.text) draft = state.jotting = {};
  } else if (draft?.saving && target.value !== draft.text) {
    const old = state.edits.get(key);
    if (old && old.type !== "date") { const next = { ...old, saving: false }; state.edits.set(key, next); draft = next; }
  }
  if (draft) { draft.text = target.value; syncDraft(target.form, draft); }
}

export function editMatter(ports: ListPorts, form: ItemForm): void {
  const id = CSS.escape(form.id);
  if (!ports.line) ports.inside(form.id);
  const key = form.type + ":" + form.id;
  if (form.type === "date" || !ports.state.edits.has(key)) ports.state.edits.set(key, form);
  ports.draw(form.type === "date" ? `[data-mt-day][data-mt-of="${id}"]` : `[data-mt-name="${form.type}:${id}"] input`);
}

/** Everything that can be done to one matter as a whole. */
export function openMatterMenu(ports: ListPorts, from: HTMLElement, id: string): void {
  const { host, state, change } = ports, view = host.view.read(), item = view.resolved[id], home = view.mainline.groups.find(group => group.items.some(entry => entry.item_id === id));
  if (!home) return;
  const at = home.items.findIndex(entry => entry.item_id === id), pinned = home.items[at]!.pinned, focus = ports.line ? `[data-mt-menu="${CSS.escape(id)}"]` : tail(id);
  const makes: Choice[] = view.makes.map(make => ({ label: t.text("workbench.matters.make", { kind: make.label }), note: "", pick: () => ports.make(id, make.station) }));
  const turn: Choice[] = item?.light ? view.sources.filter(source => source.create).map(source => ({ label: source.create_title ?? t.text("workbench.mainline.convert-to", { kind: source.label }), note: "", pick: () => {
    if (asksDay(view, id, source.kind)) editMatter(ports, { id, type: "date", kind: source.kind });
    else void change("/api/mainline/items/convert", { item_id: id, kind: source.kind, request_id: crypto.randomUUID() }, focus); } }))
    : item?.state === "ok" ? [{ label: t.text("workbench.matters.back-to-light"), note: t.text("workbench.matters.source-stays", { kind: item.open && host.pluginTitle(item.open.surface) || item.plugin_title || "" }), pick: () => void change("/api/mainline/items/detach", { item_id: id }, focus) }] : [];
  const step = (down: boolean): Choice => ({ label: t.text(down ? "workbench.mainline.move-down" : "workbench.mainline.move-up"), note: down ? "Alt ↓" : "Alt ↑", pick: () => moveByKey(ports, id, down) });
  openChoices({ from, within: from.closest<HTMLElement>("[data-ml-path]") ?? document.body, title: itemName(view, id), groups: [ports.line ? [] : [
    { label: t.text("workbench.matters.look-inside"), note: "", pick: () => ports.inside(id) },
    { label: t.text("workbench.mainline.add-things"), note: "", pick: () => host.putIn(id) },
    { label: t.text("workbench.matters.ask-assistant"), note: "", pick: () => editMatter(ports, { id, type: "ask" }) }], [...turn, ...makes],
    !ports.line && state.by === "group" ? [step(false), step(true)] : [],
    ports.line ? [] : view.mainline.groups.filter(group => group !== home).map(group => ({ label: t.text("workbench.matters.move-to", { name: groupDisplayName(group) }), note: "", pick: () => void change("/api/mainline/items/move", { item_id: id, group_id: group.group_id, index: group.items.length }, focus) })),
    [...(item?.light ? [{ label: t.text("workbench.mainline.rename-item"), note: "", pick: () => editMatter(ports, { id, type: "rename" }) }] : []),
      ...(ports.line ? [] : [{ label: t.text(pinned ? "workbench.mainline.unpin" : "workbench.mainline.pin"), note: "", pick: () => void change("/api/mainline/items/move", { item_id: id, group_id: home.group_id, index: at, pinned: !pinned }, focus) }]),
      { label: t.text("workbench.matters.done"), note: "", pick: () => finishMatter(ports, id) },
      { label: t.text("workbench.mainline.remove-item"), note: t.text("workbench.matters.things-stay"), pick: () => void change("/api/mainline/items/remove", { item_id: id }).then(done => {
        if (done) showUndoOrToast(t.text("workbench.mainline.removed-toast"), () => void change("/api/mainline/items/restore", { item_id: id }, focus), message => host.toast(message)); }) }]].filter(group => group.length) });
}

export function finishMatter({ host, change }: ListPorts, id: string): void {
  const name = itemName(host.view.read(), id);
  void change("/api/mainline/items/complete", { item_id: id, completed: true }).then(done => {
    if (done) host.undoable(t.text("workbench.mainline.completed-toast", { name }), () => void change("/api/mainline/items/complete", { item_id: id, completed: false }, tail(id))); });
}

/** Alt with an arrow moves a matter by one place, past the edge of a group into the next one. */
export function moveByKey(ports: ListPorts, id: string, down: boolean): void {
  const { groups } = ports.host.view.read().mainline, at = groups.findIndex(group => group.items.some(entry => entry.item_id === id)), group = groups[at];
  if (!group) return;
  // Pinned ones and the rest each keep to their own part of the group.
  const index = group.items.findIndex(entry => entry.item_id === id), next = index + (down ? 1 : -1);
  if (group.items[next]?.pinned === group.items[index]!.pinned) void ports.change("/api/mainline/items/move", { item_id: id, group_id: group.group_id, index: next }, tail(id));
  else { const into = groups[at + (down ? 1 : -1)]; if (into) void ports.change("/api/mainline/items/move", { item_id: id, group_id: into.group_id, index: down ? 0 : into.items.length }, tail(id)); }
}

/** A row is taken where it is and put between two others, or onto a group's name. */
export function bindDragging(ports: () => ListPorts, root: HTMLElement): void {
  let held = "";
  const clear = () => root.querySelectorAll<HTMLElement>("[data-drop],[data-held]").forEach(node => { delete node.dataset.drop; delete node.dataset.held; });
  const over = (event: DragEvent) => {
    const row = (event.target as Element).closest<HTMLElement>("[data-mt-item]"), group = (event.target as Element).closest<HTMLElement>("[data-mt-group]");
    if (!group) return undefined;
    if (row?.dataset.mtItem === held) return undefined;
    if (!row) return { group, row: undefined, after: false };
    const at = row.getBoundingClientRect();
    return { group, row, after: event.clientY > at.top + at.height / 2 };
  };
  root.addEventListener("dragstart", event => {
    const row = (event.target as Element).closest<HTMLElement>('[data-mt-item][draggable="true"]');
    if (!row || !event.dataTransfer) return;
    held = row.dataset.mtItem!; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", row.querySelector(".mt-item-name>span")?.textContent ?? ""); row.dataset.held = "";
  });
  root.addEventListener("dragover", event => {
    const place = held ? over(event) : undefined;
    if (!place) return;
    event.preventDefault();
    root.querySelectorAll<HTMLElement>("[data-drop]").forEach(node => { delete node.dataset.drop; });
    if (place.row) place.row.dataset.drop = place.after ? "after" : "before"; else place.group.dataset.drop = "";
  });
  root.addEventListener("drop", event => {
    const place = held ? over(event) : undefined, id = held;
    if (!place) return;
    event.preventDefault(); clear(); held = "";
    const groupId = place.group.dataset.mtGroup!, group = ports().host.view.read().mainline.groups.find(one => one.group_id === groupId);
    if (!group) return;
    const rest = group.items.filter(entry => entry.item_id !== id), at = place.row ? rest.findIndex(entry => entry.item_id === place.row!.dataset.mtItem) + (place.after ? 1 : 0) : rest.length;
    void ports().change("/api/mainline/items/move", { item_id: id, group_id: groupId, index: Math.max(0, at) }, tail(id));
  });
  root.addEventListener("dragend", () => { held = ""; clear(); });
}
