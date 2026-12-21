import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { el, showFailure, type PagePorts } from "./dom.js";
import { postChunkedJson } from "@molis-ai/molis-work-plugin-sdk/chunked-json";
import { setContentHtml } from "@molis-ai/molis-work-plugin-sdk/browser";
import { drawIntegration } from "./change-view.js";
import { hunks, take, type Side } from "./conflict-hunks.js";

/** One worktree the Host made, which a parallel-writers round may split work across, as `GET /workspaces/<id>/writers` lists it. */
interface WriterDirectory {
  readonly worktree_id: string;
  readonly canonical_path: string;
  readonly branch?: string;
  readonly base_commit: string;
  readonly problem?: string;
}

/** What the person typed for a directory, kept while the dialog is open. */
interface Draft { task: string; selected: boolean }

/** A split the session keeps for its next round: each writer named by the Host's worktree it works in. */
export interface WriterAssignment { readonly worktree_id: string; readonly task: string }

export interface WriterPorts extends Pick<PagePorts, "lifetime" | "translate" | "q" | "api" | "current" | "status"> {
  /** The Git directory the session works in, and what to call it. */
  readonly workspace: () => string;
  readonly workspaceLabel: () => string;
  readonly assignments: () => readonly WriterAssignment[];
  readonly saveAssignments: (owner: string, parent: string, assignments: readonly WriterAssignment[]) => Promise<void>;
  /** Has the session's next rounds run in this worktree of `parent` (the Host's, named by its id): the folder stays the project's output. */
  readonly select: (owner: string, parent: string, worktree: { readonly worktree_id: string; readonly canonical_path: string }) => Promise<void>;
  /** The worktree the session's rounds run in now, if any: its row offers to bring its changes back. */
  readonly removed: (owner: string, parent: string, worktreeId: string) => Promise<void>;
  readonly chosen: () => string | undefined;
  /** Opens the integration of what the session's rounds changed in that worktree, as a person reviews it file by file. */
  readonly integrate: (owner: string, worktreeId: string) => void;
  /** Draws the review cards of the directory's runs (the Host's). */
  readonly reviews: (container: Element, workspaceId: string) => unknown;
}

/** A user turn of a parallel-writers round, and the frozen directories its run was given (read by path alone: a round of any version has it). */
export interface WriterTurnRun {
  readonly frozen: { readonly role_id: string; readonly subagent_workspaces?: readonly { readonly directory: { readonly canonical_path: string } }[] };
  /** Coding's record of the round (rounds.ts): the person's request and the split they confirmed, stored when the round started. */
  readonly round?: { readonly request: string; readonly writers?: readonly SplitRow[] };
}
export interface WriterTurn { readonly kind: string; readonly steer?: unknown; readonly text: string }

interface SplitRow { readonly directory: string; readonly task: string; readonly branch: string; readonly base_commit: string }

export interface WriterDirectories {
  refresh(): Promise<void>;
  /** Draws a user turn as its task and the split the person confirmed; false when the turn is not one. */
  renderTurn(target: Element, run: WriterTurnRun, turn: WriterTurn): boolean;
}

/** What the dialog holds while it is open. */
interface Dialog {
  readonly ports: WriterPorts;
  readonly dialog: HTMLDialogElement;
  readonly list: HTMLElement;
  readonly message: HTMLElement;
  parent: string;
  owner: string;
  operation: string;
  busy: boolean;
  reading: boolean;
  ticket: number;
  renderKey: string;
  assignments: Map<string, Draft>;
  /** Feedback belongs only to this page's requested target; historic receipts reconcile silently. */
  removal?: string;
  removalOperations: Map<string, string>;
}

const draftKey = (state: Dialog) => "molis-coding-writer-draft:" + state.owner + ":" + state.parent;
const path = (state: Dialog) => "/workspaces/" + encodeURIComponent(state.parent) + "/writers";

const remember = (state: Dialog) => {
  try { sessionStorage.setItem(draftKey(state), JSON.stringify([...state.assignments])); } catch { /* storage closed: the split stays in the dialog */ }
};

const button = (label: string) => {
  const node = el("button", label, "mw-btn");
  node.type = "button";
  return node;
};

/** The check box that puts a directory in the split, and the task it is given. */
function assignmentFields(state: Dialog, row: HTMLElement, directory: WriterDirectory, draft: Draft) {
  const { lifetime } = state.ports;
  const join = el("label", "", "mw-check-row"), check = el("input");
  check.type = "checkbox";
  check.setAttribute("aria-label", uiText.text("coding.writers.assign-label", { path: directory.canonical_path }));
  check.className = "mw-check";
  check.checked = draft.selected;
  join.append(check, el("span", uiText.text("coding.writers.join")));
  row.append(join);
  const field = el("label", "", "mw-field"), task = el("textarea");
  task.setAttribute("aria-label", uiText.text("coding.writers.task-label", { path: directory.canonical_path }));
  task.className = "mw-textarea";
  task.rows = 3;
  task.value = draft.task;
  task.disabled = !draft.selected;
  field.append(el("span", uiText.text("coding.writers.task")), task);
  row.append(field);
  lifetime.listen(check, "change", () => {
    draft.selected = check.checked;
    task.disabled = !check.checked;
    remember(state);
  });
  lifetime.listen(task, "input", () => {
    draft.task = task.value;
    remember(state);
  });
}

/**
 * A worktree a writer may work in, with its split fields and the button that has the session's next round run in it; the one the
 * session already runs in offers to bring its changes back instead.
 */
function directoryRow(state: Dialog, directory: WriterDirectory) {
  const { lifetime } = state.ports;
  const row = el("section", "", "coding-material");
  row.append(el("p", directory.canonical_path), el("p", uiText.text("coding.writers.branch", { branch: directory.branch || uiText.text("coding.writers.no-branch") })));
  // A directory whose branch or origin no longer matches is listed so it is not a mystery, but it takes no work.
  if (directory.problem) {
    row.append(el("p", uiText.text("coding.writers.problem", { reason: directory.problem })));
    return row;
  }
  row.append(el("p", uiText.text("coding.writers.base", { commit: directory.base_commit })));
  const id = directory.worktree_id;
  const draft = state.assignments.get(id) || { task: "", selected: false };
  state.assignments.set(id, draft);
  assignmentFields(state, row, directory, draft);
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
      await state.ports.reviews(state.ports.q("[data-coding-writer-directory-reviews]"), state.parent);
    } catch (error) { if (lifetime.alive) showFailure(state.message, error); }
    finally { state.busy = false; remove.disabled = false; }
  });
  row.append(remove);
  // The worktree the session works in brings its changes back the way a writer's do: reviewed file by file, checked again when approved.
  if (state.ports.chosen() === id) {
    const integrate = button(uiText.text("coding.writers.integrate"));
    lifetime.listen(integrate, "click", () => {
      if (state.busy) return;
      state.dialog.close();
      state.ports.integrate(state.owner, id);
    });
    row.append(integrate);
    return row;
  }
  const use = button(uiText.text("coding.writers.use"));
  lifetime.listen(use, "click", async () => {
    if (state.busy) return;
    state.busy = true;
    use.disabled = true;
    try {
      await state.ports.select(state.owner, state.parent, { worktree_id: id, canonical_path: directory.canonical_path });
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

/** A directory the person put in the split that is not listed any more, with a button to drop it. */
function missingRow(state: Dialog, id: string, draft: Draft, again: () => void) {
  const row = el("section", "", "coding-material"), remove = button(uiText.text("coding.writers.remove"));
  row.append(el("p", uiText.text("coding.writers.saved-gone", { id })), el("p", draft.task || uiText.text("coding.writers.no-task")), remove);
  state.ports.lifetime.listen(remove, "click", () => {
    state.assignments.delete(id);
    remember(state);
    state.renderKey = "";
    again();
  });
  return row;
}

/** Reads the directories again and draws them, unless the dialog is closed or a read is under way. */
async function refresh(state: Dialog) {
  const { ports, dialog, list, message } = state, { lifetime, api } = ports;
  if (state.reading || !state.parent || state.owner !== ports.current() || state.parent !== ports.workspace()) return;
  state.reading = true;
  const at = state.ticket;
  try {
    const data = await api<{ available: boolean; directories: WriterDirectory[]; removed: string[] }>(path(state));
    if (at !== state.ticket || state.owner !== ports.current() || state.parent !== ports.workspace()) return;
    for (const id of data.removed) {
      if (ports.chosen() === id || ports.assignments().some(row => row.worktree_id === id)) await ports.removed(state.owner, state.parent, id);
      state.assignments.delete(id); remember(state);
      if (state.removal === id) {
        state.removal = undefined;
        message.textContent = uiText.text("coding.worktrees.removed");
      }
    }
    if (!dialog.open) return;
    const key = JSON.stringify(data.directories);
    if (key !== state.renderKey) {
      state.renderKey = key;
      list.replaceChildren();
      if (!data.directories.length) list.append(el("p", uiText.text("coding.writers.none")));
      for (const directory of data.directories) list.append(directoryRow(state, directory));
      for (const [id, draft] of state.assignments) {
        if (draft.selected && !data.directories.some(item => item.worktree_id === id && !item.problem)) list.append(missingRow(state, id, draft, () => void refresh(state)));
      }
    }

  } catch (error) {
    if (!lifetime.alive) return;
    if (at === state.ticket && dialog.open) showFailure(message, error);
  } finally {
    state.reading = false;
  }
}

/** Opens the dialog on the directory the session works in, with the split it already keeps (or the one typed and not saved). */
function open(state: Dialog) {
  const { ports, list, message } = state, { q } = ports;
  if (state.busy) {
    ports.status(uiText.text("coding.writers.busy"), true);
    return;
  }
  const next = ports.workspace();
  if (state.parent !== next) { state.operation = ""; }
  state.parent = next;
  state.owner = ports.current();
  state.assignments = new Map(ports.assignments().map(row => [row.worktree_id, { task: row.task, selected: true }]));
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(draftKey(state)) || "null");
    if (Array.isArray(saved)) state.assignments = new Map(saved);
  } catch { /* nothing typed before, or storage closed: start from the saved split */ }
  state.ticket++;
  state.renderKey = "";
  list.replaceChildren();
  message.textContent = "";
  q("[data-coding-writer-parent]").textContent = uiText.text("coding.writers.parent", { path: ports.workspaceLabel() });
  if (!state.parent || !state.owner) {
    ports.status(uiText.text("coding.writers.choose-first"), true);
    return;
  }
  state.dialog.showModal();
  void refresh(state);
}

/** Saves the split the dialog holds for the session's next round. */
async function saveSplit(state: Dialog, save: HTMLButtonElement) {
  const { ports, message } = state;
  if (state.busy) return;
  state.busy = true;
  save.disabled = true;
  const key = draftKey(state), snapshot = JSON.stringify([...state.assignments]);
  try {
    await ports.saveAssignments(state.owner, state.parent, [...state.assignments].filter(([, row]) => row.selected).map(([worktree_id, row]) => ({ worktree_id, task: row.task })));
    if (snapshot === JSON.stringify([...state.assignments])) {
      try { sessionStorage.removeItem(key); } catch { /* storage closed: nothing was kept */ }
    }
    message.textContent = uiText.text("coding.writers.saved");
  } catch (error) {
    if (!ports.lifetime.alive) return;
    showFailure(message, error);
  } finally {
    state.busy = false;
    save.disabled = false;
  }
}

/** Creates the next writer directory of the Git directory the session works in. */
async function createDirectory(state: Dialog, create: HTMLButtonElement) {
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
      await state.ports.reviews(state.ports.q("[data-coding-writer-directory-reviews]"), state.parent);
    }
  } catch (error) {
    if (!state.ports.lifetime.alive) return;
    if (at === state.ticket) showFailure(state.message, error);
  } finally {
    state.busy = false;
    create.disabled = false;
  }
}

/** The split the person confirmed for this round, as Coding recorded it, when it matches the directories the run was granted, by path. */
function splitOf(run: WriterTurnRun): readonly SplitRow[] | null {
  const rows = run.round?.writers, grants = run.frozen.subagent_workspaces || [];
  if (!rows || rows.length !== grants.length) return null;
  return rows.every((row, index) => row.directory === grants[index]?.directory.canonical_path) ? rows : null;
}

const renderTurn = (_L: WriterPorts["translate"], target: Element, run: WriterTurnRun, turn: WriterTurn) => {
  if (run.frozen.role_id !== "writers" || turn.kind !== "user" || turn.steer) return false;
  const split = splitOf(run);
  if (!split) return false;
  target.replaceChildren();
  const task = el("p", run.round!.request);
  task.style.whiteSpace = "pre-wrap";
  target.append(task);
  const details = el("details");
  details.append(el("summary", uiText.text("coding.writers.turn", { count: split.length })));
  for (const row of split) {
    const section = el("section", "", "coding-material"), body = el("p", row.task);
    body.style.whiteSpace = "pre-wrap";
    section.append(el("p", row.directory), body, el("p", uiText.text("coding.writers.branch-base", { branch: row.branch, commit: row.base_commit })));
    details.append(section);
  }
  target.append(details);
  return true;
};

/** The dialog that splits a parallel-writers round across the Git directory's writer directories. */
export function writerDirectories(ports: WriterPorts): WriterDirectories {
  const { lifetime, q } = ports;
  const create = q<HTMLButtonElement>("[data-coding-writer-directories-create]");
  const state: Dialog = {
    ports, dialog: q<HTMLDialogElement>("[data-coding-writer-directories-dialog]"), list: q("[data-coding-writer-directories-list]"), message: q("[data-coding-writer-directories-status]"),
    parent: "", owner: "", operation: "", busy: false, reading: false, ticket: 0, renderKey: "", assignments: new Map(), removalOperations: new Map(),
  };
  lifetime.listen(q("[data-coding-writer-directories-open]"), "click", () => open(state));
  const save = q<HTMLButtonElement>("[data-coding-writer-assignments-save]");
  lifetime.listen(save, "click", () => void saveSplit(state, save));
  lifetime.listen(q("[data-coding-writer-directories-close]"), "click", () => state.dialog.close());
  lifetime.listen(state.dialog, "close", () => { state.ticket++; });
  lifetime.listen(q("[data-coding-writer-directories-refresh]"), "click", () => void refresh(state));
  lifetime.listen(create, "click", () => void createDirectory(state, create));
  return { refresh: () => refresh(state), renderTurn: (target, run, turn) => renderTurn(ports.translate, target, run, turn) };
}

// Merged from browser/writer-integration.ts
/** One file a writer directory changed, as `GET …/integration` lists it. */
interface IntegrationFile {
  readonly path: readonly string[];
  readonly revision: string;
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

export interface WriterIntegrationPorts extends Pick<PagePorts, "lifetime" | "translate" | "q" | "api" | "status"> {
  /** Draws the review cards of the directory's runs (the Host's). */
  readonly reviews: (container: Element, workspaceId: string) => unknown;
}

export interface WriterIntegration {
  refreshReviews(): Promise<void>;
  /** Opens the dialog on what the subagent's directory changed. */
  open(id: string, run: string, child: { readonly subagent_id: string }): Promise<void>;
  /** What the session's rounds changed in one of the Host's worktrees, from its latest round there. */
  openWorktree(id: string, worktreeId: string): Promise<void>;
}

/** What the dialog holds while it is open. */
interface Integration {
  readonly ports: WriterIntegrationPorts;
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
  /** The text a person finished a conflicted file with. */
  resolutions: Map<string, string>;
  draft: string;
}

const lines = (text: string) => text ? text.replace(/\n$/, "").split("\n").length : 0;

const rememberIntegration = (state: Integration) => {
  try { sessionStorage.setItem(state.draft, JSON.stringify([...state.selection])); } catch { /* storage closed: the choice stays in the dialog */ }
};
const update = (state: Integration) => {
  state.prepare.disabled = state.busy || state.reading || ![...state.selection.values()].some(Boolean);
};
const choose = (state: Integration, key: string, file: IntegrationFile, text?: string) => {
  state.selection.set(key, file.revision);
  if (text !== undefined) state.resolutions.set(key, text);
};
const drop = (state: Integration, key: string) => {
  state.selection.delete(key);
  state.resolutions.delete(key);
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
function openMerge(state: Integration, key: string, file: IntegrationFile, conflict: NonNullable<IntegrationFile["conflict"]>, merge: HTMLElement) {
  const { lifetime } = state.ports;
  const editor = el("textarea", "", "mw-textarea coding-merge-editor"), status = el("p"), use = el("label", "", "mw-check-row"), useCheck = el("input");
  editor.rows = Math.min(18, Math.max(6, conflict.merged_text.split("\n").length + 1));
  editor.spellcheck = false;
  editor.value = state.resolutions.get(key) ?? conflict.merged_text;
  editor.setAttribute("aria-label", uiText.text("coding.integration.merge-label", { path: key }));
  useCheck.type = "checkbox";
  useCheck.className = "mw-check";
  use.append(useCheck, el("span", uiText.text("coding.integration.merge-use")));
  const picks = el("div", "", "coding-merge-picks");
  const sync = () => {
    const left = hunks(editor.value).length, blocked = left > 0;
    drawPicks(state, picks, editor, sync);
    status.textContent = blocked ? uiText.text("coding.integration.unresolved", { count: left }) : conflict.clean && editor.value === conflict.merged_text ? uiText.text("coding.integration.clean") : uiText.text("coding.integration.resolved");
    status.dataset.tone = blocked ? "attention" : "done";
    useCheck.disabled = blocked;
    if (blocked) {
      useCheck.checked = false;
      drop(state, key);
    } else if (useCheck.checked) {
      choose(state, key, file, editor.value);
    }
    state.operation = "";
    rememberIntegration(state);
    update(state);
  };
  lifetime.listen(editor, "input", sync);
  lifetime.listen(useCheck, "change", () => {
    if (useCheck.checked) choose(state, key, file, editor.value);
    else drop(state, key);
    state.operation = "";
    rememberIntegration(state);
    update(state);
  });
  merge.append(el("p", conflict.clean ? uiText.text("coding.integration.clean-note") : uiText.text("coding.integration.conflict-note")), editor, picks, status, use);
  sync();
  editor.focus();
}

/** What would change in the main workspace, as a folded diff; without one, the two full texts. */
function changes(_L: WriterIntegrationPorts["translate"], row: HTMLElement, key: string, file: IntegrationFile, shown: number) {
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
  const { translate: readText, lifetime } = state.ports;
  const key = file.path.join("/"), row = el("section", "", "coding-material");
  const label = el("label", "", "mw-check-row"), check = el("input");
  check.type = "checkbox";
  check.className = "mw-check";
  check.disabled = !file.selectable;
  check.checked = file.selectable && previous.get(key) === file.revision;
  check.setAttribute("aria-label", uiText.text("coding.integration.file-label", { path: key }));
  if (check.checked) state.selection.set(key, file.revision);
  lifetime.listen(check, "change", () => {
    if (check.checked) state.selection.set(key, file.revision);
    else state.selection.delete(key);
    state.operation = "";
    rememberIntegration(state);
    update(state);
  });
  const targets = { added: uiText.text("coding.integration.added"), modified: uiText.text("coding.integration.modified"), deleted: uiText.text("coding.integration.deleted") };
  label.append(check, el("span", key + " · " + targets[file.target]));
  row.append(label);
  if (file.reason) row.append(el("p", file.reason));
  changes(readText, row, key, file, shown);
  // Both sides changed this file: a three-way merge a person finishes, never the child's version over the main one.
  const conflict = file.conflict;
  if (conflict) {
    const merge = el("div", "", "coding-merge"), open = el("button", conflict.clean ? uiText.text("coding.integration.merge-view") : uiText.text("coding.integration.merge-resolve"), "mw-btn");
    open.type = "button";
    merge.append(open);
    row.append(merge);
    lifetime.listen(open, "click", () => {
      open.remove();
      openMerge(state, key, file, conflict, merge);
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
    if (at !== state.ticket || !dialog.open) return;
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
      state.selection.clear();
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
  state.busy = true;
  message.textContent = uiText.text("coding.integration.preparing");
  update(state);
  state.operation ||= crypto.randomUUID();
  const at = state.ticket;
  const files = view.files.filter(file => state.selection.get(file.path.join("/")) === file.revision).map(file => {
    const resolution = state.resolutions.get(file.path.join("/"));
    return { path: file.path, revision: file.revision, ...(resolution !== undefined ? { resolution } : {}) };
  });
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
  state.resolutions = new Map();
  state.draft = "coding-integration:" + location.pathname + ":" + state.endpoint;
  state.selection = new Map();
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(state.draft) || "null");
    if (Array.isArray(saved)) state.selection = new Map(saved);
  } catch { /* nothing chosen before, or storage closed: start with nothing chosen */ }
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

/** The dialog that hands the files a writer directory changed over to the main workspace, as Git changes to review there. */
export function writerIntegration(ports: WriterIntegrationPorts): WriterIntegration {
  const { lifetime, q } = ports;
  const state: Integration = {
    ports, dialog: q<HTMLDialogElement>("[data-coding-integration-dialog]"), list: q("[data-coding-integration-files]"), message: q("[data-coding-integration-status]"), prepare: q<HTMLButtonElement>("[data-coding-integration-prepare]"),
    endpoint: "", workspace: "", view: null, ticket: 0, busy: false, reading: false, reviewing: false, operation: "", selection: new Map(), resolutions: new Map(), draft: "",
  };
  lifetime.listen(q("[data-coding-integration-close]"), "click", () => state.dialog.close());
  lifetime.listen(state.dialog, "close", () => { state.ticket++; });
  lifetime.listen(q("[data-coding-integration-refresh]"), "click", () => void refreshIntegration(state));
  lifetime.listen(state.prepare, "click", () => void prepare(state));
  return { refreshReviews: () => refreshReviews(state),
    open: (id, run, child) => openIntegration(state, "/sessions/" + encodeURIComponent(id) + "/runs/" + encodeURIComponent(run) + "/subagents/" + encodeURIComponent(child.subagent_id) + "/integration"),
    openWorktree: (id, worktreeId) => openIntegration(state, "/sessions/" + encodeURIComponent(id) + "/worktrees/" + encodeURIComponent(worktreeId) + "/integration") };
}
