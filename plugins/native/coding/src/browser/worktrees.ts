import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { el, showFailure, type PagePorts } from "./dom.js";
import { postChunkedJson } from "@molis-ai/molis-work-plugin-sdk/chunked-json";
import { readStoredJson, setContentHtml, writeStoredJson } from "@molis-ai/molis-work-plugin-sdk/browser";
import { drawIntegration } from "./change-view.js";
import { hunks, take, type Side } from "./conflict-hunks.js";
import type { CodingWorktree } from "../git-actions.js";

export interface WorktreePorts extends Pick<PagePorts, "lifetime" | "q" | "api" | "current" | "status"> {
  /** The Git directory the session works in, and what to call it. */
  readonly workspace: () => string;
  readonly workspaceLabel: () => string;
  /** Has the session's next rounds run in this worktree of `parent` (the Host's, named by its id): the folder stays the project's output. */
  readonly select: (owner: string, parent: string, worktree: { readonly worktree_id: string; readonly canonical_path: string }) => Promise<void>;
  /** The worktree the session's rounds ran in was removed: its next rounds run in the folder again. */
  readonly removed: (owner: string, parent: string, worktreeId: string) => Promise<void>;
  /** The worktree the session's rounds run in now, if any: its row offers to bring its changes back. */
  readonly chosen: () => string | undefined;
  /** Opens the integration of what the session's rounds changed in that worktree, as a person reviews it file by file. */
  readonly integrate: (owner: string, worktreeId: string) => void;
  /** Draws the review cards of the directory's runs (the Host's). */
  readonly reviews: (container: Element, workspaceId: string) => unknown;
}

export interface Worktrees { refresh(): Promise<void> }

/** What the dialog holds while it is open. */
interface Dialog {
  readonly ports: WorktreePorts;
  readonly dialog: HTMLDialogElement;
  readonly list: HTMLElement;
  readonly message: HTMLElement;
  parent: string;
  owner: string;
  operation: string;
  busy: boolean;
  reading: number | null;
  ticket: number;
  renderKey: string;
  /** Feedback belongs only to this page's requested target; historic receipts reconcile silently. */
  removal?: string;
  removalOperations: Map<string, string>;
}

const path = (state: Dialog) => "/workspaces/" + encodeURIComponent(state.parent) + "/worktrees";

const button = (label: string) => {
  const node = el("button", label, "mw-btn");
  node.type = "button";
  return node;
};

/**
 * A worktree with the button that has the session's next rounds run in it; the one the session already runs in offers to bring its
 * changes back instead.
 */
function worktreeRow(state: Dialog, worktree: CodingWorktree) {
  const { lifetime } = state.ports;
  const row = el("section", "", "coding-material");
  row.append(el("p", worktree.canonical_path), el("p", uiText.text("coding.worktrees.branch", { branch: worktree.branch || uiText.text("coding.worktrees.no-branch") })));
  // One whose branch or origin no longer matches is listed so it is not a mystery, but no round runs in it.
  if (worktree.problem) {
    row.append(el("p", uiText.text("coding.worktrees.problem", { reason: worktree.problem })));
    return row;
  }
  row.append(el("p", uiText.text("coding.worktrees.base", { commit: worktree.base_commit })));
  const id = worktree.worktree_id;
  const remove = button(uiText.text("coding.worktrees.remove"));
  lifetime.listen(remove, "click", async () => {
    if (state.busy) return;
    state.busy = true; remove.disabled = true;
    let operationId = state.removalOperations.get(id);
    if (!operationId) {
      operationId = crypto.randomUUID();
      state.removalOperations.set(id, operationId);
    }
    try {
      await state.ports.api(path(state) + "/" + encodeURIComponent(id) + "/remove", "POST", { operation_id: operationId });
      state.removalOperations.delete(id);
      state.removal = id;
      state.dialog.close();
      state.ports.status(uiText.text("coding.worktrees.review-removal"));
      await state.ports.reviews(state.ports.q("[data-coding-worktree-reviews]"), state.parent);
    } catch (error) { if (lifetime.alive) showFailure(state.message, error); }
    finally { state.busy = false; remove.disabled = false; }
  });
  row.append(remove);
  // The worktree the session works in brings its changes back reviewed file by file, checked again when approved.
  if (state.ports.chosen() === id) {
    const integrate = button(uiText.text("coding.worktrees.integrate"));
    lifetime.listen(integrate, "click", () => {
      if (state.busy) return;
      state.dialog.close();
      state.ports.integrate(state.owner, id);
    });
    row.append(integrate);
    return row;
  }
  const use = button(uiText.text("coding.worktrees.use"));
  lifetime.listen(use, "click", async () => {
    if (state.busy) return;
    state.busy = true;
    use.disabled = true;
    try {
      await state.ports.select(state.owner, state.parent, { worktree_id: id, canonical_path: worktree.canonical_path });
      state.dialog.close();
    } catch (error) {
      if (!lifetime.alive) return;
      showFailure(state.message, error);
    } finally {
      state.busy = false;
      use.disabled = false;
    }
  });
  row.append(use);
  return row;
}

/** Reads the worktrees again and draws them, unless a read is under way. */
async function refresh(state: Dialog) {
  const { ports, dialog, list, message } = state, { lifetime, api } = ports;
  const at = state.ticket;
  const current = () => at === state.ticket && lifetime.alive && state.owner === ports.current() && state.parent === ports.workspace();
  if (state.reading === at || !state.parent || !current()) return;
  state.reading = at;
  if (dialog.open && !state.renderKey) message.textContent = uiText.text("coding.worktrees.loading");
  try {
    const data = await api<{ worktrees: CodingWorktree[]; removed: string[] }>(path(state));
    if (!current()) return;
    if (dialog.open && !state.renderKey) message.textContent = "";
    for (const id of data.removed) {
      if (ports.chosen() === id) {
        await ports.removed(state.owner, state.parent, id);
        if (!current()) return;
      }
      if (state.removal === id) {
        state.removal = undefined;
        message.textContent = uiText.text("coding.worktrees.removed");
      }
    }
    if (!dialog.open) return;
    const key = JSON.stringify(data.worktrees);
    if (key !== state.renderKey) {
      state.renderKey = key;
      list.replaceChildren();
      if (!data.worktrees.length) list.append(el("p", uiText.text("coding.worktrees.none")));
      for (const worktree of data.worktrees) list.append(worktreeRow(state, worktree));
    }
  } catch (error) {
    if (current() && dialog.open) showFailure(message, error);
  } finally {
    if (state.reading === at) state.reading = null;
  }
}

/** Opens the dialog on the directory the session works in. */
function open(state: Dialog) {
  const { ports, list, message } = state, { q } = ports;
  if (state.busy) {
    ports.status(uiText.text("coding.worktrees.busy"), true);
    return;
  }
  const next = ports.workspace();
  if (state.parent !== next) { state.operation = ""; }
  state.parent = next;
  state.owner = ports.current();
  state.ticket++;
  state.renderKey = "";
  list.replaceChildren();
  message.textContent = "";
  q("[data-coding-worktrees-parent]").textContent = uiText.text("coding.worktrees.parent", { path: ports.workspaceLabel() });
  if (!state.parent || !state.owner) {
    ports.status(uiText.text("coding.worktrees.choose-first"), true);
    return;
  }
  state.dialog.showModal();
  void refresh(state);
}

/** Asks to create the next worktree of the Git directory the session works in. */
async function createWorktree(state: Dialog, create: HTMLButtonElement) {
  if (state.busy) return;
  state.busy = true;
  create.disabled = true;
  const at = state.ticket;
  state.operation ||= crypto.randomUUID();
  try {
    await state.ports.api(path(state), "POST", { operation_id: state.operation });
    state.operation = "";
    if (at === state.ticket) {
      state.message.textContent = "";
      state.dialog.close();
      await state.ports.reviews(state.ports.q("[data-coding-worktree-reviews]"), state.parent);
    }
  } catch (error) {
    if (!state.ports.lifetime.alive) return;
    if (at === state.ticket) showFailure(state.message, error);
  } finally {
    state.busy = false;
    create.disabled = false;
  }
}

/** The dialog of the separate worktrees of the Git directory the session works in. */
export function worktrees(ports: WorktreePorts): Worktrees {
  const { lifetime, q } = ports;
  const create = q<HTMLButtonElement>("[data-coding-worktrees-create]");
  const state: Dialog = {
    ports, dialog: q<HTMLDialogElement>("[data-coding-worktrees-dialog]"), list: q("[data-coding-worktrees-list]"), message: q("[data-coding-worktrees-status]"),
    parent: "", owner: "", operation: "", busy: false, reading: null, ticket: 0, renderKey: "", removalOperations: new Map(),
  };
  lifetime.listen(q("[data-coding-worktrees-open]"), "click", () => open(state));
  lifetime.listen(q("[data-coding-worktrees-close]"), "click", () => state.dialog.close());
  lifetime.listen(state.dialog, "close", () => { if (!state.dialog.open) state.ticket++; });
  lifetime.listen(q("[data-coding-worktrees-refresh]"), "click", () => void refresh(state));
  lifetime.listen(create, "click", () => void createWorktree(state, create));
  return { refresh: () => refresh(state) };
}

// Merged from browser/worktree-integration.ts
/** One file changed in the worktree, as `GET …/integration` lists it. */
interface IntegrationFile {
  readonly path: readonly string[];
  readonly revision?: string;
  readonly selectable: boolean;
  readonly target: "added" | "modified" | "deleted";
  readonly reason?: string;
  readonly before_text?: string | null;
  readonly after_text?: string | null;
  /** Both sides changed the file: the merge a person finishes. */
  readonly conflict?: { readonly clean: boolean; readonly merged_text: string };
}

interface IntegrationRead {
  readonly workspace_id: string;
  readonly source_path: string;
  readonly branch: string;
  readonly target_path: string;
  readonly files: readonly IntegrationFile[];
}

export interface WorktreeIntegrationPorts extends Pick<PagePorts, "lifetime" | "q" | "api" | "status"> {
  /** Draws the review cards of the directory's runs (the Host's). */
  readonly reviews: (container: Element, workspaceId: string) => unknown;
}

export interface WorktreeIntegration {
  refreshReviews(): Promise<void>;
  /** Opens the dialog on what the session's rounds changed in one of the Host's worktrees, from its latest round there. */
  open(id: string, worktreeId: string): Promise<void>;
}

/** What the dialog holds while it is open. */
interface Integration {
  readonly ports: WorktreeIntegrationPorts;
  readonly dialog: HTMLDialogElement;
  readonly list: HTMLElement;
  readonly message: HTMLElement;
  readonly prepare: HTMLButtonElement;
  endpoint: string;
  workspace: string;
  view: IntegrationRead | null;
  ticket: number;
  busy: boolean;
  reading: boolean;
  reviewing: boolean;
  operation: string;
  /** The files to hand over: path → the revision the person saw. */
  selection: Map<string, string>;
  /** Unsaved merge text, by path and reviewed version. Only this open dialog holds it. */
  drafts: Map<string, Map<string, string>>;
  draft: string;
}

const lines = (text: string) => text ? text.replace(/\n$/, "").split("\n").length : 0;

const rememberIntegration = (state: Integration) => { writeStoredJson(state.draft, [...state.selection], "session"); };
const update = (state: Integration) => {
  state.prepare.disabled = state.busy || state.reading || !state.view || ![...state.selection.values()].some(Boolean);
};

async function refreshReviews(state: Integration) {
  if (!state.dialog.open || !state.workspace || state.reviewing) return;
  state.reviewing = true;
  try {
    await state.ports.reviews(state.ports.q("[data-coding-integration-reviews]"), state.workspace);
  } finally {
    state.reviewing = false;
  }
}

/** The buttons that settle one conflict block by taking a side, rebuilt each time the text in the editor changes. */
function drawPicks(state: Integration, picks: HTMLElement, editor: HTMLTextAreaElement, sync: () => void) {
  const { lifetime } = state.ports;
  const found = hunks(editor.value);
  picks.hidden = !found.length;
  picks.replaceChildren();
  found.forEach((hunk, index) => {
    const pick = el("div", "", "coding-merge-pick");
    pick.append(el("span", uiText.text("coding.integration.hunk", { number: index + 1, ours: lines(hunk.ours), theirs: lines(hunk.theirs) })));
    const sides: readonly (readonly [Side, string])[] = [["ours", uiText.text("coding.integration.take-ours")], ["theirs", uiText.text("coding.integration.take-theirs")], ["both", uiText.text("coding.integration.take-both")]];
    for (const [how, label] of sides) {
      const side = el("button", label, "mw-btn mw-btn--ghost");
      side.type = "button";
      side.setAttribute("aria-label", uiText.text("coding.integration.take-label", { number: index + 1, choice: label }));
      lifetime.listen(side, "click", () => {
        editor.value = take(editor.value, index, how);
        sync();
        (picks.querySelector("button") || editor).focus();
      });
      pick.append(side);
    }
    picks.append(pick);
  });
}

/** The editor a person finishes a conflicted file in; a conflict block still in it keeps the file out of the hand-over. */
function openMerge(state: Integration, key: string, revision: string, conflict: NonNullable<IntegrationFile["conflict"]>, merge: HTMLElement, restore?: boolean) {
  const { lifetime } = state.ports;
  const editor = el("textarea", "", "mw-textarea coding-merge-editor"), status = el("p"), use = el("label", "", "mw-check-row"), useCheck = el("input");
  editor.rows = Math.min(18, Math.max(6, conflict.merged_text.split("\n").length + 1));
  editor.spellcheck = false;
  editor.value = state.drafts.get(key)?.get(revision) ?? conflict.merged_text;
  editor.setAttribute("aria-label", uiText.text("coding.integration.merge-label", { path: key }));
  useCheck.type = "checkbox";
  useCheck.checked = restore === true;
  useCheck.className = "mw-check";
  use.append(useCheck, el("span", uiText.text("coding.integration.merge-use")));
  const picks = el("div", "", "coding-merge-picks");
  const sync = (edited = true) => {
    const left = hunks(editor.value).length, blocked = left > 0;
    drawPicks(state, picks, editor, sync);
    status.textContent = blocked ? uiText.text("coding.integration.unresolved", { count: left }) : conflict.clean && editor.value === conflict.merged_text ? uiText.text("coding.integration.clean") : uiText.text("coding.integration.resolved");
    status.dataset.tone = blocked ? "attention" : "done";
    useCheck.disabled = blocked;
    if (edited) {
      const versions = state.drafts.get(key) ?? new Map<string, string>();
      versions.set(revision, editor.value);
      state.drafts.set(key, versions);
      state.operation = "";
    }
    if (blocked) useCheck.checked = false;
    if (useCheck.checked) state.selection.set(key, revision);
    else state.selection.delete(key);
    if (edited) rememberIntegration(state);
    update(state);
  };
  lifetime.listen(editor, "input", () => sync());
  lifetime.listen(useCheck, "change", () => sync());
  merge.append(el("p", conflict.clean ? uiText.text("coding.integration.clean-note") : uiText.text("coding.integration.conflict-note")), editor, picks, status, use);
  sync(false);
  if (restore === undefined) editor.focus();
}

/** What would change in the main workspace, as a folded diff; without one, the two full texts. */
function changes(row: HTMLElement, key: string, file: IntegrationFile, shown: number) {
  const html = drawIntegration(file);
  if (html) {
    const diff = el("details", "", "coding-integration-diff");
    diff.open = shown <= 3;
    diff.append(el("summary", uiText.text("coding.integration.diff")));
    const body = el("div");
    body.dataset.codePath = key;
    setContentHtml(body, html);
    diff.append(body);
    row.append(diff);
    return;
  }
  if (file.before_text !== undefined) {
    const before = el("details");
    before.append(el("summary", uiText.text("coding.integration.before")), el("pre", file.before_text === null ? uiText.text("coding.integration.not-yet") : file.before_text || uiText.text("coding.integration.empty")));
    row.append(before);
  }
  if (file.after_text !== undefined) {
    const after = el("details");
    after.append(el("summary", uiText.text("coding.integration.after")), el("pre", file.after_text === null ? uiText.text("coding.integration.delete-file") : file.after_text || uiText.text("coding.integration.empty")));
    row.append(after);
  }
}

/** One changed file: its check box, what changed and, when both sides changed it, the merge. */
function fileRow(state: Integration, file: IntegrationFile, previous: ReadonlyMap<string, string>, shown: number) {
  const { lifetime } = state.ports;
  const key = file.path.join("/"), row = el("section", "", "coding-material");
  const label = el("label", "", "mw-check-row"), check = el("input");
  check.type = "checkbox";
  check.className = "mw-check";
  const { revision } = file;
  check.disabled = !file.selectable || !revision;
  check.checked = !check.disabled && previous.get(key) === revision;
  check.setAttribute("aria-label", uiText.text("coding.integration.file-label", { path: key }));
  if (check.checked && revision) state.selection.set(key, revision);
  lifetime.listen(check, "change", () => {
    if (check.disabled || !revision) return;
    if (check.checked) state.selection.set(key, revision);
    else state.selection.delete(key);
    state.operation = "";
    rememberIntegration(state);
    update(state);
  });
  const targets = { added: uiText.text("coding.integration.added"), modified: uiText.text("coding.integration.modified"), deleted: uiText.text("coding.integration.deleted") };
  label.append(check, el("span", key + " · " + targets[file.target]));
  row.append(label);
  if (file.reason) row.append(el("p", file.reason));
  changes(row, key, file, shown);
  // Both sides changed this file: a three-way merge a person finishes, never the worktree's version over the main one.
  const conflict = file.conflict;
  const drafts = state.drafts.get(key);
  for (const [version, text] of drafts ?? []) {
    if (conflict && version === revision) continue;
    const previousDraft = el("details", "", "coding-integration-diff");
    const copy = el("textarea", "", "mw-textarea coding-merge-editor");
    copy.readOnly = true;
    copy.value = text;
    const title = uiText.text("coding.integration.previous-draft", { path: key });
    copy.setAttribute("aria-label", title);
    previousDraft.append(el("summary", title), copy);
    row.append(previousDraft);
  }
  if (conflict && revision) {
    const merge = el("div", "", "coding-merge"), open = el("button", conflict.clean ? uiText.text("coding.integration.merge-view") : uiText.text("coding.integration.merge-resolve"), "mw-btn");
    open.type = "button";
    row.append(merge);
    if (drafts?.has(revision)) {
      openMerge(state, key, revision, conflict, merge, previous.get(key) === revision);
      return row;
    }
    merge.append(open);
    lifetime.listen(open, "click", () => {
      open.remove();
      openMerge(state, key, revision, conflict, merge);
    });
  }
  return row;
}

/** Reads what the directory changed and draws it. */
async function refreshIntegration(state: Integration) {
  const { ports, dialog, list, message } = state, { lifetime, api, q } = ports;
  if (state.reading || state.busy) return;
  state.reading = true;
  message.textContent = uiText.text("coding.integration.reading");
  update(state);
  const at = state.ticket;
  try {
    const data = await api<IntegrationRead>(state.endpoint);
    if (at !== state.ticket || !dialog.open || !lifetime.alive) return;
    if (state.workspace && state.workspace !== data.workspace_id) {
      state.drafts.clear();
      state.selection.clear();
    }
    const readable = new Set(data.files.filter(file => file.revision && (file.selectable || file.conflict)).map(file => file.path.join("/")));
    for (const key of state.drafts.keys()) if (!readable.has(key)) state.drafts.delete(key);
    state.view = data;
    state.workspace = data.workspace_id;
    state.operation = "";
    list.replaceChildren();
    q("[data-coding-integration-source]").textContent = uiText.text("coding.integration.source", { path: data.source_path, branch: data.branch });
    q("[data-coding-integration-target]").textContent = uiText.text("coding.integration.target", { path: data.target_path });
    const previous = state.selection;
    state.selection = new Map();
    if (!data.files.length) list.append(el("p", uiText.text("coding.integration.no-changes")));
    for (const file of data.files) list.append(fileRow(state, file, previous, data.files.length));
    rememberIntegration(state);
    message.textContent = uiText.text("coding.integration.choose");
    await refreshReviews(state);
  } catch (error) {
    if (!lifetime.alive) return;
    if (at === state.ticket) {
      state.view = null;
      list.replaceChildren();
      showFailure(message, error);
    }
  } finally {
    state.reading = false;
    update(state);
  }
}

/** Hands the chosen files (and the text a conflict was finished with) to the Host to prepare in the main workspace. */
async function prepare(state: Integration) {
  const { ports, message } = state, { lifetime, api } = ports, view = state.view;
  if (state.busy || state.reading || !view) return;
  const files = view.files.flatMap(({ path, revision, conflict, selectable }) => {
    const key = path.join("/");
    if (!revision || state.selection.get(key) !== revision) return [];
    const resolution = conflict ? state.drafts.get(key)?.get(revision) : undefined;
    if (!selectable && resolution === undefined) return [];
    return [{ path, revision, ...(resolution !== undefined ? { resolution } : {}) }];
  });
  if (!files.length) return;
  state.busy = true;
  message.textContent = uiText.text("coding.integration.preparing");
  update(state);
  state.operation ||= crypto.randomUUID();
  const at = state.ticket;
  try {
    await postChunkedJson({ operation_id: state.operation, files }, body => api(state.endpoint, "POST", body));
    state.operation = "";
    if (at === state.ticket) {
      message.textContent = uiText.text("coding.integration.prepared");
      await refreshReviews(state);
    }
  } catch (error) {
    if (!lifetime.alive) return;
    if (at === state.ticket) showFailure(message, error);
  } finally {
    state.busy = false;
    update(state);
  }
}

async function openIntegration(state: Integration, endpoint: string) {
  const { ports, list, message } = state, { q } = ports;
  if (state.busy || state.reading) {
    ports.status(uiText.text("coding.integration.busy"), true);
    return;
  }
  state.endpoint = endpoint;
  state.drafts.clear();
  state.draft = "coding-integration:" + location.pathname + ":" + state.endpoint;
  state.selection = new Map();
  const saved = readStoredJson<unknown>(state.draft, null, "session");
  if (Array.isArray(saved)) state.selection = new Map(saved);
  state.ticket++;
  state.workspace = "";
  state.view = null;
  state.operation = "";
  list.replaceChildren();
  message.textContent = uiText.text("coding.integration.reading");
  const reviews = q("[data-coding-integration-reviews]");
  reviews.replaceChildren();
  delete reviews.dataset.reviewHtml;
  state.dialog.showModal();
  await refreshIntegration(state);
}

/** The dialog that hands the files changed in the session's worktree over to the main workspace, as Git changes to review there. */
export function worktreeIntegration(ports: WorktreeIntegrationPorts): WorktreeIntegration {
  const { lifetime, q } = ports;
  const state: Integration = {
    ports, dialog: q<HTMLDialogElement>("[data-coding-integration-dialog]"), list: q("[data-coding-integration-files]"), message: q("[data-coding-integration-status]"), prepare: q<HTMLButtonElement>("[data-coding-integration-prepare]"),
    endpoint: "", workspace: "", view: null, ticket: 0, busy: false, reading: false, reviewing: false, operation: "", selection: new Map(), drafts: new Map(), draft: "",
  };
  const clear = () => {
    state.ticket++;
    state.drafts.clear();
    state.selection.clear();
    state.view = null;
    state.list.replaceChildren();
    state.message.textContent = "";
    q("[data-coding-integration-source]").textContent = "";
    q("[data-coding-integration-target]").textContent = "";
    q("[data-coding-integration-reviews]").replaceChildren();
  };
  lifetime.own(clear);
  lifetime.listen(q("[data-coding-integration-close]"), "click", () => state.dialog.close());
  lifetime.listen(state.dialog, "close", () => { if (!state.dialog.open) clear(); });
  lifetime.listen(q("[data-coding-integration-refresh]"), "click", () => void refreshIntegration(state));
  lifetime.listen(state.prepare, "click", () => void prepare(state));
  return { refreshReviews: () => refreshReviews(state),
    open: (id, worktreeId) => openIntegration(state, "/sessions/" + encodeURIComponent(id) + "/worktrees/" + encodeURIComponent(worktreeId) + "/integration") };
}
