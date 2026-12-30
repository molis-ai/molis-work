import { drawChange, type ChangeData } from "./change-view.js";
import { dateArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { composerKey, createImeGuard, readStoredJson, readStoredText, revealDiffFold, setContentHtml, svgIcon, writeStoredJson, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { el, showFailure } from "./dom.js";
import type { PagePorts } from "./dom.js";

type ChangeFile = ChangeData["change"]["files"][number];

/** A file a round wrote several times: whether its writes read as one net change, and that change's lines when they do. */
interface NetGroup { readonly path: string; readonly available: boolean; readonly reason?: string; readonly indices: readonly number[]; readonly added_lines?: number; readonly removed_lines?: number }

interface Changeset extends ChangeData {
  readonly net_groups: readonly NetGroup[];
  readonly patch: string;
}

/** What the person is writing about one line of a change, kept on this machine until it is sent. */
interface Remark { change_index: number; side: string; line: number; comment: string }

/** Where the reader was looking, so a redraw lands on the same line. */
interface Place { readonly after: string; readonly before: string; readonly offset: number }

export interface ChangesetPorts extends Pick<PagePorts, "lifetime" | "translate" | "q" | "api" | "current"> {
  readonly root: HTMLElement;
  readonly closeReport: () => void;
  readonly reviewFiles: (data: ChangeData | null, fileIndex?: number) => void;
  readonly returnToTask: () => void;
  readonly onRunOpen: () => void;
  /** A round's changes were read: its files, one entry per write, with the lines each added and removed. */
  readonly onRead?: (run: string, files: readonly ChangeFile[], netGroups: readonly NetGroup[]) => void;
  /** Sends words written here to the conversation, as the box would, and leaves what the box holds alone. `landed` is told when they arrived, also when a later read shows so. */
  readonly send: (text: string, landed: () => void) => Promise<void>;
  /** Words written here did not go, and the reader is not there to say so. */
  readonly failed: (error: unknown) => void;
}

export interface ChangesetClient {
  close(): void;
  /** Opens the changes as they were fixed. */
  openFixed(runId: string, versionUuid: string): Promise<void>;
  active(): boolean;
}

type Layout = "unified" | "split";

/** What the reader holds while a round's changes are open. */
interface Reader {
  readonly ports: ChangesetPorts;
  readonly reader: HTMLElement;
  readonly message: HTMLElement;
  runId: string;
  ticket: number;
  index: number;
  value: Changeset | null;
  remarks: Remark[];
  fixed: string | undefined;
  net: boolean;
  netIndices: readonly number[] | null;
  anchor: Place | null;
  opened: Set<string>;
  layout: Layout;
}

const LAYOUT_KEY = "molis-coding-diff-layout";

const numberOf = (row: Element, side: string) => row.querySelector(":scope > .mw-diff-" + side)?.textContent?.trim() || "";
const key = (r: Reader) => "molis-coding-feedback:" + r.ports.root.dataset.codingPrefix + ":" + r.ports.current() + ":" + r.runId;

const storedRemarks = (at: string): Remark[] => { const saved = readStoredJson<unknown>(at, []); return Array.isArray(saved) ? saved : []; };

function showLayout(r: Reader) {
  r.reader.querySelectorAll<HTMLElement>("[data-coding-change-layout]").forEach(button => {
    const on = button.dataset.codingChangeLayout === r.layout;
    button.classList.toggle("is-current", on);
    button.setAttribute("aria-pressed", String(on));
  });
}

function anchorOf(r: Reader): Place | null {
  const { q } = r.ports, top = q("[data-coding-tools]").getBoundingClientRect().top;
  const row = [...q("[data-coding-change-body]").querySelectorAll(".mw-diff-rows > li:not([hidden]):not(.mw-diff-fold)")].find(li => li.getBoundingClientRect().bottom > top);
  return row ? { after: numberOf(row, "after"), before: numberOf(row, "before"), offset: row.getBoundingClientRect().top - top } : null;
}

/** Unfolds what the reader had open and scrolls back to the line they were reading. */
function keepPlace(r: Reader, place: Place | null) {
  const { q } = r.ports, list = q("[data-coding-change-body]").querySelector(".mw-diff-rows");
  r.opened.forEach(group => revealDiffFold(list, group));
  if (!place || !list) return;
  const row = [...list.children].find((li): li is HTMLElement => li instanceof HTMLElement && (place.after ? numberOf(li, "after") === place.after : place.before !== "" && numberOf(li, "before") === place.before));
  if (!row) return;
  if (row.hidden && row.dataset.diffFolded) {
    r.opened.add(row.dataset.diffFolded);
    revealDiffFold(list, row.dataset.diffFolded);
  }
  const tools = q("[data-coding-tools]");
  tools.scrollTop += row.getBoundingClientRect().top - tools.getBoundingClientRect().top - place.offset;
}

function remember(r: Reader) {
  if (!writeStoredJson(key(r), r.remarks.filter(remark => remark.comment.trim()))) {
    r.message.textContent = uiText.text("coding.change.not-stored");
  }
}

function close(r: Reader) {
  r.ticket++;
  r.runId = "";
  r.value = null;
  r.fixed = undefined;
  r.net = false;
  r.netIndices = null;
  r.reader.hidden = true;
  r.ports.reviewFiles(null);
  r.reader.parentElement?.removeAttribute("data-coding-reading");
}

/** The file and line a remark is on, as the person reads it there; null when the change on show does not have it. */
function placeOf(r: Reader, remark: Remark) {
  const file = r.value?.change.files[remark.change_index];
  const code = file && ((remark.side === "before" ? file.review.before_text : file.review.after_text) ?? "").split(/\r\n|\r|\n/)[remark.line - 1];
  return file && code !== undefined ? { path: file.path, code, where: uiText.text(remark.side === "before" ? "coding.change.line-before" : "coding.change.line-after", { path: file.path, line: remark.line }) } : null;
}

/** Whether the comparison on show has the remark's line: in the net view, after-side lines are the last write's result and before-side lines the first write's original. */
const onShow = (r: Reader, remark: Remark) => r.net && r.netIndices ? remark.change_index === (remark.side === "after" ? r.netIndices.at(-1) : r.netIndices[0]) : remark.change_index === r.index;

/** A remark is written right under its line, and Enter sends it there and then: the file, the line and its code, then the person's words. */
function remarkRow(r: Reader, remark: Remark) {
  const { lifetime } = r.ports, place = placeOf(r, remark), row = el("li", "", "coding-line-note"), box = el("div", "", "coding-line-note-box");
  const input = el("textarea", "", "mw-textarea"), send = el("button", uiText.text("coding.change.note-send"), "mw-btn mw-btn--primary mw-btn--sm");
  const drop = el("button", "", "mw-btn mw-btn--ghost mw-btn--icon mw-btn--sm"), said = el("p", "", "coding-line-note-status"), ime = createImeGuard();
  // The round it was written on: the reader may be put away, or be on another one, by the time the words have arrived.
  const home = key(r), here = () => key(r) === home, isIt = (item: Remark) => item.change_index === remark.change_index && item.side === remark.side && item.line === remark.line;
  row.dataset.codingLineNote = remark.side + ":" + remark.line;
  input.rows = 1;
  input.dataset.fit = "";
  input.value = remark.comment;
  input.placeholder = uiText.text("coding.change.note-placeholder");
  input.setAttribute("aria-label", uiText.text("coding.change.note-label", { where: place?.where ?? "" }));
  said.setAttribute("role", "status");
  send.type = drop.type = "button";
  drop.setAttribute("aria-label", uiText.text("coding.change.note-remove"));
  drop.title = uiText.text("coding.change.note-remove");
  drop.innerHTML = svgIcon("x");
  const written = () => { send.disabled = !remark.comment.trim(); };
  const close = () => {
    if (!here()) { writeStoredJson(home, storedRemarks(home).filter(item => !isIt(item))); return; }
    const back = row.previousElementSibling?.querySelector<HTMLElement>(`[data-line-side="${remark.side}"]`), focused = row.contains(document.activeElement);
    r.remarks = r.remarks.filter(item => !isIt(item));
    remember(r);
    // Drawn again since (the layout was switched while the words were on their way): that row is this remark's too.
    (onShow(r, remark) && r.reader.querySelector(`[data-coding-line-note="${remark.side}:${remark.line}"]`) || row).remove();
    if (focused) back?.focus();
  };
  const go = async () => {
    const words = remark.comment.trim();
    if (!words || !place || input.readOnly) return;
    // Written on meanwhile: what went is gone from here, what was added since stays.
    const landed = () => { if ((here() ? r.remarks : storedRemarks(home)).find(isIt)?.comment.trim() === words) close(); };
    input.readOnly = send.disabled = true;
    said.textContent = uiText.text("coding.composer.sending");
    try {
      // The code is quoted as a block of its own, fenced by more marks than it has.
      const fence = "`".repeat(Math.max(3, ...[...place.code.matchAll(/`+/gu)].map(([marks]) => marks.length + 1)));
      await r.ports.send([place.where, fence, place.code, fence, "", words].join("\n"), landed);
      landed();
      if (here()) r.message.textContent = uiText.text("coding.change.note-sent");
    } catch (error) {
      // Where the person can see it: the row is gone once the reader is put away.
      if (lifetime.alive) if (here() && row.isConnected) showFailure(said, error); else r.ports.failed(error);
    } finally {
      input.readOnly = false;
      written();
    }
  };
  written();
  ime.bind(input);
  lifetime.listen(input, "input", () => { remark.comment = input.value; written(); remember(r); });
  lifetime.listen(input, "keydown", event => {
    if (!(event instanceof KeyboardEvent) || ime.isActive(event)) return;
    if (event.key === "Escape" && !input.value.trim()) { event.preventDefault(); event.stopPropagation(); close(); }
    else if (composerKey(event) === "send") { event.preventDefault(); void go(); }
  });
  lifetime.listen(send, "click", () => void go());
  lifetime.listen(drop, "click", close);
  box.append(input, send, drop, said);
  row.append(box);
  return row;
}

/** Puts each remark under its line of the comparison on show; one whose line is not in it waits for the file it is on. */
function drawRemarks(r: Reader) {
  const rows = r.ports.q("[data-coding-change-body]").querySelector(".mw-diff-rows");
  for (const remark of r.remarks) {
    const line = onShow(r, remark) && placeOf(r, remark) ? rows?.querySelector(`[data-line-side="${remark.side}"][data-line="${remark.line}"]`)?.closest("li") : null;
    if (!line) continue;
    if (line.hidden && line.dataset.diffFolded) { r.opened.add(line.dataset.diffFolded); revealDiffFold(rows!, line.dataset.diffFolded); }
    line.after(remarkRow(r, remark));
  }
}

/** The state of one change: tone, words, and the ring the page draws for it. */
function stateOf(file: ChangeFile): readonly [string, string, string] {
  // A removal is listed only once it was confirmed: it reads as done, not as written.
  const tones: Readonly<Record<string, readonly [string, string, string]>> = { applied: ["done", uiText.text(file.kind === "deleted" ? "coding.change.applied-removal" : "coding.change.applied"), "done"], failed: ["failed", uiText.text("coding.change.apply-failed"), "failed"], unknown: ["attention", uiText.text("coding.change.unknown"), "verify"], "not-applied": ["idle", uiText.text("coding.change.not-applied"), "idle"] };
  const decisions: Readonly<Record<string, readonly [string, string]>> = { rejected: [uiText.text("coding.change.rejected"), "cancelled"], cancelled: [uiText.text("coding.state.cancelled"), "cancelled"], pending: [uiText.text("coding.change.pending"), "approval"] };
  const decided = file.review.decision !== "approved" ? decisions[file.review.decision] : undefined;
  if (decided) return ["idle", decided[0], decided[1]];
  return tones[file.review.execution] ?? tones.unknown!;
}

/** What the round did to the file: created it, changed it, or removed it. */
const kindLabel = (kind: string) => uiText.text(kind === "added" ? "coding.change.created" : kind === "deleted" ? "coding.change.deleted" : "coding.change.modified");

const fileIcon = () => {
  const node = el("span", "", "coding-change-icon");
  node.innerHTML = svgIcon("file");
  return node;
};
const counts = (added: number, removed: number) => {
  const box = el("span", "", "coding-change-counts");
  box.append(el("ins", "+" + added), el("del", "−" + removed));
  return box;
};
const pathLabel = (path: string) => {
  const box = el("span", "", "coding-change-path"), cut = path.lastIndexOf("/");
  if (cut >= 0) box.append(el("span", path.slice(0, cut + 1), "coding-change-dir"));
  box.append(el("b", path.slice(cut + 1)));
  box.title = path;
  return box;
};

function stateChip(file: ChangeFile) {
  const [tone, label, ring] = stateOf(file), node = el("span", label, "coding-change-state");
  node.dataset.tone = tone;
  node.dataset.mwState = ring;
  return node;
}

/** The button for one write of a path. */
function pickButton(r: Reader, runValue: string, n: number) {
  const button = el("button", "", "coding-change-write");
  button.type = "button";
  button.dataset.codingChangeIndex = String(n);
  button.setAttribute("aria-pressed", String(!r.net && n === r.index));
  r.ports.lifetime.listen(button, "click", () => {
    if (r.net || n !== r.index) void open(r, runValue, false, n, r.fixed, "0");
  });
  return button;
}

/** A path changed once: one button for the file. */
function singleFile(r: Reader, runValue: string, path: string, n: number, file: ChangeFile) {
  const button = pickButton(r, runValue, n);
  button.setAttribute("aria-pressed", String(n === r.index));
  button.classList.add("is-file");
  button.append(fileIcon(), pathLabel(path), el("span", kindLabel(file.kind), "coding-change-kind"), counts(file.added_lines, file.removed_lines), stateChip(file));
  return button;
}

/** A path written more than once: its header, the net change when it can be shown, and each write. */
function manyWrites(r: Reader, runValue: string, files: readonly ChangeFile[], path: string, list: readonly number[], group: HTMLElement) {
  const { lifetime } = r.ports;
  const head = el("div", "", "coding-change-file-head"), writes = el("span", uiText.text("coding.change.writes", { count: list.length }), "coding-change-kind");
  const netGroup = r.value?.net_groups.find(item => item.path === path);
  if (netGroup && !netGroup.available && netGroup.reason) writes.title = netGroup.reason;
  head.append(fileIcon(), pathLabel(path), writes);
  group.append(head);
  if (netGroup?.available) {
    const whole = el("button", "", "coding-change-write is-net");
    whole.type = "button";
    whole.dataset.codingChangeNet = path;
    whole.setAttribute("aria-pressed", String(r.net && list.includes(r.index)));
    const netStep = el("span", uiText.text("coding.change.net"), "coding-change-step");
    netStep.dataset.netRange = uiText.text("coding.change.net-range");
    whole.append(netStep);
    lifetime.listen(whole, "click", () => {
      const first = list[0];
      if (!(r.net && list.includes(r.index)) && first !== undefined) void open(r, runValue, false, first, r.fixed, "1");
    });
    group.append(whole);
  }
  list.forEach((n, order) => {
    const file = files[n];
    if (!file) return;
    const button = pickButton(r, runValue, n);
    button.append(el("span", file.kind === "deleted" ? kindLabel(file.kind)
      : uiText.text("coding.change.write-number", { number: order + 1 }) + (file.kind === "added" ? " · " + kindLabel(file.kind) : ""), "coding-change-step"), counts(file.added_lines, file.removed_lines), stateChip(file));
    group.append(button);
  });
}

function renderFiles(r: Reader, files: readonly ChangeFile[], runValue: string) {
  const { q } = r.ports, nav = q("[data-coding-change-files]");
  nav.replaceChildren();
  const groups = new Map<string, number[]>();
  files.forEach((file, n) => groups.set(file.path, [...(groups.get(file.path) ?? []), n]));
  for (const [path, list] of groups) {
    const first = files[list[0] ?? 0], group = el("div", "", "coding-change-file");
    if (!first) continue;
    if (list.length === 1) group.append(singleFile(r, runValue, path, list[0] ?? 0, first));
    else manyWrites(r, runValue, files, path, list, group);
    nav.append(group);
  }
  q("[data-coding-change-summary]").textContent = files.length ? uiText.text("coding.change.summary", { files: groups.size, writes: files.length }) : uiText.text("coding.change.no-writes");
}

/** The save chip and the output button, after a read. */
function drawReference(r: Reader, result: Changeset, scrollToStart: boolean) {
  const { q } = r.ports;
  q<HTMLButtonElement>("[data-coding-change-patch]").disabled = !result.patch;
  const fixedChip = q("[data-coding-change-fixed]"), saveButton = q<HTMLButtonElement>("[data-coding-change-save]");
  fixedChip.hidden = !result.reference;
  saveButton.hidden = Boolean(result.reference);
  saveButton.disabled = Boolean(result.reference);
  if (result.reference) {
    const chip = fixedChip.lastElementChild;
    if (chip) chip.textContent = uiText.text("coding.change.fixed", { version: result.version! });
    const stamp = new Date(result.saved_at ?? 0);
    fixedChip.title = uiText.text("coding.change.fixed-at", { time: Number.isFinite(stamp.valueOf()) ? dateArg(stamp.toISOString(), "datetime-with-seconds") : "" });
  }
  r.message.textContent = result.change.files.length ? "" : uiText.text("coding.change.no-reviewed");
  const output = q<HTMLButtonElement>("[data-coding-change-output]");
  const selected = Boolean(result.reference) && result.output?.version_uuid === result.reference?.version_uuid;
  output.hidden = !result.reference;
  showLayout(r);
  if (scrollToStart) q("[data-coding-tools]").scrollTop = 0;
  else keepPlace(r, r.anchor);
  r.anchor = null;
  output.disabled = !result.reference || selected;
  output.textContent = selected ? uiText.text("coding.change.is-output") : uiText.text("coding.change.set-output");
}

function present(r: Reader, data: ChangeData, showNet: boolean, scrollToStart: boolean) {
  const { ports } = r, { q } = ports;
  const { html, patch, net_groups, view_mode } = drawChange(data, r.index, showNet, r.layout);
  const result = { ...data, patch, net_groups };
  r.value = result;
  ports.onRead?.(r.runId, result.change.files, net_groups);
  r.net = view_mode === "net";
  r.netIndices = r.net ? net_groups.find(group => group.indices.includes(r.index))?.indices || null : null;
  const body = q("[data-coding-change-body]");
  setContentHtml(body, html);
  body.dataset.codePath = result.change.files[r.index]?.path || "";
  renderFiles(r, result.change.files, r.runId);
  if (r.net) {
    const whole = ports.root.querySelector("[data-coding-change-files] .is-net[aria-pressed=true]");
    whole?.append(counts(body.querySelectorAll(".mw-diff-rows li[data-kind=insert],.mw-diff-split code[data-kind=insert]").length, body.querySelectorAll(".mw-diff-rows li[data-kind=delete],.mw-diff-split code[data-kind=delete]").length));
  }
  drawRemarks(r);
  drawReference(r, result, scrollToStart);
  ports.reviewFiles(r.fixed ? null : data, r.netIndices?.at(-1) ?? r.index);
}

/** Reads (or, to fix them, saves) a round's changes and draws them. */
async function open(r: Reader, nextRun: string, save = false, nextIndex = 0, versionUuid?: string, mode = "auto", targetPath?: string) {
  const { ports, message } = r, { q, api, lifetime } = ports;
  const id = ports.current(), token = ++r.ticket;
  if (targetPath && r.runId === nextRun && r.value) {
    const matched = r.value.change.files.findIndex(file => file.path === targetPath);
    if (matched >= 0) nextIndex = matched;
  }
  const scrollToStart = !r.runId || r.runId !== nextRun || r.index !== nextIndex || (mode !== "auto" && r.net !== (mode === "1"));
  if (scrollToStart) {
    r.opened = new Set();
    r.anchor = null;
  }
  if (!r.runId) ports.closeReport();
  if (r.runId !== nextRun) {
    r.remarks = [];
    r.runId = nextRun;
    r.remarks = storedRemarks(key(r));
  }
  r.index = nextIndex;
  r.fixed = versionUuid;
  r.value = null;
  ports.reviewFiles(null);
  // Do not leave the previous round visible or actionable during a change of target.
  if (scrollToStart) {
    q("[data-coding-change-body]").replaceChildren();
    q("[data-coding-change-files]").replaceChildren();
    q("[data-coding-change-summary]").textContent = "";
    q("[data-coding-change-output]").hidden = q("[data-coding-change-fixed]").hidden = true;
  }
  r.reader.hidden = false;
  r.reader.parentElement?.setAttribute("data-coding-reading", "");
  q<HTMLButtonElement>("[data-coding-change-save]").disabled = true;
  q<HTMLButtonElement>("[data-coding-change-patch]").disabled = true;
  message.textContent = save ? uiText.text("coding.change.saving") : uiText.text("coding.change.reading");
  try {
    const data = await api<ChangeData>("/sessions/" + encodeURIComponent(id) + "/runs/" + encodeURIComponent(nextRun) + "/changeset" +
      (versionUuid ? "?version_uuid=" + encodeURIComponent(versionUuid) : ""), save ? "POST" : "GET");
    if (r.ticket !== token || id !== ports.current()) return;
    if (targetPath && data.change.files[r.index]?.path !== targetPath) {
      const matched = data.change.files.findIndex(file => file.path === targetPath);
      if (matched >= 0) r.index = matched;
    }
    present(r, data, mode !== "0", scrollToStart);
  } catch (error) {
    if (!lifetime.alive) return;
    if (r.ticket === token) {
      showFailure(message, error);
      q("[data-coding-change-body]").replaceChildren();
      q("[data-coding-change-files]").replaceChildren();
    }
  }
}

/** Makes the round's saved changes the round's output. */
async function setOutput(r: Reader, target: HTMLButtonElement) {
  const { ports } = r, id = ports.current(), run = r.runId, token = r.ticket;
  if (!r.value?.reference) return;
  target.disabled = true;
  try {
    await ports.api("/sessions/" + encodeURIComponent(id) + "/runs/" + encodeURIComponent(run) + "/changeset/output", "POST");
    if (id === ports.current() && token === r.ticket) await open(r, run, false, r.index, r.fixed);
  } catch (error) {
    if (!ports.lifetime.alive) return;
    if (token === r.ticket) {
      showFailure(r.message, error);
      target.disabled = false;
    }
  }
}

/** Opens a remark under the line the person pressed, or goes back to the one already there. */
function addRemark(r: Reader, target: HTMLElement) {
  const side = target.dataset.lineSide ?? "after", line = Number(target.dataset.line), indices = r.netIndices, row = target.closest("li");
  const at = r.net && indices ? (side === "after" ? indices.at(-1) ?? r.index : indices[0] ?? r.index) : r.index;
  const held = r.remarks.find(remark => remark.change_index === at && remark.side === side && remark.line === line);
  if (!held) {
    const remark = { change_index: at, side, line, comment: "" };
    r.remarks.push(remark);
    row?.after(remarkRow(r, remark));
  }
  row?.parentElement?.querySelector<HTMLTextAreaElement>(`[data-coding-line-note="${side}:${line}"] textarea`)?.focus();
}

/** Switches the layout of the diff and draws it again where the person was reading. */
function setLayout(r: Reader, next: string | undefined) {
  if (next === r.layout || (next !== "unified" && next !== "split")) return;
  r.layout = next;
  writeStoredText(LAYOUT_KEY, r.layout);
  showLayout(r);
  if (r.runId && r.value) {
    r.anchor = anchorOf(r);
    present(r, r.value, r.net, false);
  }
}

/** One press inside the page's root: the reader's own buttons are told apart by their marks. */
async function onClick(r: Reader, event: Event) {
  const { ports } = r, button = event.target instanceof Element ? event.target.closest("button") : null;
  if (!button) return;
  const inReader = r.reader.contains(button);
  if (button.hasAttribute("data-coding-change-patch") && inReader) {
    const patch = r.value?.patch;
    if (patch) window.molisCopy?.(button, () => patch, { done: uiText.text("coding.change.copied"), failed: uiText.text("coding.change.copy-failed") });
  } else if (button.hasAttribute("data-diff-unfold") && inReader) {
    const group = button.dataset.diffUnfold ?? "";
    r.opened.add(group);
    revealDiffFold(button.closest("ol"), group);
  } else if (button.hasAttribute("data-coding-change-layout")) {
    setLayout(r, button.dataset.codingChangeLayout);
  } else if (button.hasAttribute("data-coding-change-open")) {
    ports.onRunOpen();
    await open(r, button.dataset.codingChangeOpen ?? "", false, 0, undefined, "auto", button.dataset.codingChangePath || undefined);
  } else if (button.hasAttribute("data-coding-change-close")) {
    close(r);
    ports.returnToTask();
  } else if (button.hasAttribute("data-coding-change-save") && r.runId) {
    await open(r, r.runId, true, r.index, r.fixed, r.net ? "1" : "0");
  } else if (button.hasAttribute("data-coding-change-output") && r.value?.reference) {
    await setOutput(r, button);
  } else if (button.hasAttribute("data-line") && inReader) {
    addRemark(r, button);
  }
}

/** The reader of what a round changed: what the person writes on a line goes to the conversation as their next message. */
export function changesetClient(ports: ChangesetPorts): ChangesetClient {
  const { lifetime, q } = ports;
  // Unified or side by side is the reader's own choice, kept on this device; switching keeps the line being read in place.
  const layout: Layout = readStoredText(LAYOUT_KEY) === "split" ? "split" : "unified";
  const r: Reader = { ports, reader: q("[data-coding-change-reader]"), message: q("[data-coding-change-status]"), runId: "", ticket: 0, index: 0, value: null, remarks: [], fixed: undefined, net: false, netIndices: null, anchor: null, opened: new Set(), layout };
  showLayout(r);
  lifetime.listen(ports.root, "click", event => onClick(r, event));
  return {
    close: () => close(r),
    openFixed: (run, versionUuid) => open(r, run, false, 0, versionUuid),
    active: () => Boolean(r.runId),
  };
}
