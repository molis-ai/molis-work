import { isAbort, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { status, api, sessionPath } from "./helpers.js";
import type { Page } from "./page.js";
import { el } from "../dom.js";
import type { RunView } from "./shapes.js";
import { isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingRoundTally, type ChangeTally, type RoundNet, type RoundWrite } from "../../net-change.js";
import { editedPaths } from "../../round-checks.js";

/** The header names the folder; the full path stays one hover away. */
export function showWorkspace(page: Page, path: string | null | undefined, fallback: string) {
  const { q } = page;
  const label = q("[data-coding-workspace-label]"), name = path ? path.split("/").filter(Boolean).at(-1) ?? "" : fallback;
  // The header says where in two words: the repository's folder and the branch it is on (screen-polish §6.4).
  const readiness = page.s.state.environment_readiness;
  const branch = path && readiness && readiness.status !== "unavailable" && readiness.is_git_repo && readiness.branch && (!readiness.canonical_path || readiness.canonical_path === path) ? readiness.branch : "";
  label.innerHTML = (path ? svgIcon(branch ? "git-branch" : "folder") : "") + "<span></span>";
  const text = label.lastChild;
  if (text) text.textContent = branch ? name + " · " + branch : name;
  label.title = path || "";
  label.dataset.empty = String(!path);
}

// Merged from browser/main/change-tally.ts
/** Per page: the rounds whose lines are known, and the rounds already asked about (so none is asked twice). */
const known = new WeakMap<Page, { tallies: Map<string, ChangeTally>; asked: Set<string> }>();
const memory = (page: Page) => {
  let own = known.get(page);
  if (!own) known.set(page, own = { tallies: new Map(), asked: new Set() });
  return own;
};
const key = (sessionId: string, runId: string) => sessionId + "\n" + runId;

/** A round's lines on this page's current session, or null while they have not been read or cannot be said exactly. */
export function changeTally(page: Page, runId: string): ChangeTally | null {
  return memory(page).tallies.get(key(page.s.current, runId)) ?? null;
}

/** Keeps what a read of a round's changes says of its lines; answers whether that changed what the page knew. */
export function noteChangeTally(page: Page, sessionId: string, runId: string, writes: readonly RoundWrite[], nets: readonly RoundNet[]): boolean {
  const { tallies } = memory(page), id = key(sessionId, runId), before = tallies.get(id), next = codingRoundTally(writes, nets);
  if (next) tallies.set(id, next); else tallies.delete(id);
  return JSON.stringify(before ?? null) !== JSON.stringify(next);
}

/** What the stats-only read of a round's changes answers (`coding.changesets.read` with `stats`): lines per file, no text. */
interface RoundStats { readonly added_lines: number; readonly removed_lines: number; readonly files: readonly { readonly path: string; readonly added_lines: number; readonly removed_lines: number }[] }

/**
 * Reads the lines of the newest round once it has ended with files written (screen-polish §6.3: the round's one line says
 * 「修改 3 个文件 +24 −6」). The read asks for the lines alone (`?stats=1`, 方案乙): the service counts them by the same rule as
 * the change reader's net view and sends no text of any file. One read per round for the life of the page, never repeated and
 * never polled; a round whose changes cannot be read, or whose lines cannot be said exactly, keeps saying how many files it
 * wrote. A round still waiting for its interrupted writes to be checked is not asked: its changes cannot be read until then,
 * and it is asked once the check is done. `redraw` runs when the count arrives for the round still on show.
 */
export function readChangeTally(page: Page, run: RunView, redraw: () => void): void {
  const sessionId = page.s.current, runId = run.ref.run_id, own = memory(page), id = key(sessionId, runId);
  if (!isTerminalAgentPhase(run.phase) || !editedPaths(run).length || own.tallies.has(id) || own.asked.has(id)) return;
  own.asked.add(id);
  const signal = page.s.viewSignal;
  void api<{ stats: RoundStats | null }>(page, sessionPath(sessionId, runId) + "/changeset?stats=1").then(({ stats }) => {
    // No count to show: it cannot be said exactly (null), or nothing reached the disk (no files).
    if (!stats?.files.length) return;
    own.tallies.set(id, { added: stats.added_lines, removed: stats.removed_lines, files: stats.files.map(file => ({ path: file.path, added: file.added_lines, removed: file.removed_lines })) });
    if (page.lifetime.alive && page.s.current === sessionId) redraw();
  }, error => {
    // Switching sessions or hiding the tab aborts the read: clear asked so returning to this session asks once.
    if (signal?.aborted || page.s.current !== sessionId || (error instanceof Error && error.name === "AbortError")) own.asked.delete(id);
  });
}

// Merged from browser/main/changed-files.ts
/**
 * The first thing the results panel says (screen-polish §6.5): the files the newest round wrote, each with the lines it
 * added and removed once they are known. A row opens the round's changes, like the round's own 「看改动」; so does the
 * count on the header's 「结果与审查」. A round still under way lists nothing: its changes can be read only once it ends.
 */
export function renderChanged(page: Page): void {
  const { q, s } = page, section = q("[data-coding-changed]"), list = q("[data-coding-changed-list]"), count = q("[data-coding-results-count]");
  const run = s.lastRun, paths = run && isTerminalOrReconcilingAgentPhase(run.phase) ? editedPaths(run) : [];
  count.hidden = !paths.length;
  count.textContent = paths.length ? String(paths.length) : "";
  const baseLabel = q("[data-coding-results-label]").textContent || uiText.text("coding.results.title");
  q("[data-coding-results-open]").setAttribute("aria-label", baseLabel + (paths.length ? " · " + uiText.text("coding.round.card.delivered-files", { count: paths.length }) : ""));
  section.hidden = !paths.length;
  if (!run || !paths.length) { list.replaceChildren(); delete list.dataset.content; return; }
  const tally = changeTally(page, run.ref.run_id), lines = new Map(tally?.files.map(file => [file.path, file]));
  const content = JSON.stringify([run.ref.run_id, paths, tally]);
  if (list.dataset.content === content) return;
  list.dataset.content = content;
  q("[data-coding-changed-round]").textContent = uiText.text("coding.turn.number", { number: s.allRuns.length });
  list.replaceChildren(...paths.map(path => {
    const row = el("button", "", "coding-changed-file"), cut = path.lastIndexOf("/"), name = el("span", "", "coding-change-path"), file = lines.get(path);
    row.type = "button";
    row.dataset.codingChangeOpen = run.ref.run_id;
    row.dataset.codingChangePath = path;
    row.title = path;
    if (cut >= 0) name.append(el("span", path.slice(0, cut + 1), "coding-change-dir"));
    name.append(el("b", path.slice(cut + 1)));
    row.append(name);
    if (file) {
      const counts = el("span", "", "coding-change-counts");
      counts.append(el("ins", "+" + file.added), el("del", "−" + file.removed));
      row.append(counts);
    }
    return row;
  }));
}

// Merged from browser/main/click-commit.ts
/** Git is off here, or was taken away meanwhile. */
const NO_GIT = new Set(["actions.unavailable", "actions.missing", "actions.forbidden", "actions.plugin_disabled", "actions.plugin_unavailable", "actions.provider_stopped"]);

/**
 * What a round changed is committed in Git: it opens beside, on the round's folder, with the files picked and the message the model wrote in
 * its box. Without a message the files still go over; Git writes one from what is staged, and the person can always write their own.
 */
export async function commitRound(page: Page, target: HTMLButtonElement): Promise<void> {
  const { host, lifetime, refs, s } = page, id = s.current, run = s.allRuns.find(item => item.ref.run_id === target.dataset.codingCommitRound);
  if (!run || run.light || target.disabled) return;
  // Git shows the project's folders; what a round changed in a worktree of its own is brought back into one of them first.
  if (run.frozen.directories?.execution.kind === "worktree") { status(page, uiText.text("coding.commit.git-worktree"), true); return; }
  const folder = s.state.workspaces.find(item => item.canonical_path === run.frozen.directory?.canonical_path);
  if (!folder) { status(page, uiText.text("coding.commit.original-directory-gone"), true); return; }
  const here = () => lifetime.alive && s.current === id;
  let draft: { readonly message: string; readonly paths: readonly string[] } = { message: "", paths: editedPaths(run) }, unwritten: unknown;
  const hand = async (): Promise<void> => {
    try {
      const { surface, item_id } = await host.invokeAction<{ surface: string; item_id: string }>({ capability_id: "git.commits.hand-over" }, { workspace_id: folder.workspace_id, paths: draft.paths, message: draft.message });
      if (!here()) return;
      host.openBeside?.(surface, item_id, uiText.text("coding.commit.tab"));
      status(page, unwritten ? { error: unwritten, context: uiText.text("coding.commit.draft-failed") } : "");
    } catch (error) {
      if (!here()) return;
      if (NO_GIT.has(String((error as { code?: unknown }).code))) status(page, uiText.text("coding.commit.git-unavailable"), true);
      // What the model wrote is kept: trying again hands over the same.
      else status(page, { error, context: uiText.text("coding.commit.handoff-failed"), steps: { retry: () => { if (here()) void hand(); } } });
    }
  };
  target.disabled = true;
  status(page, uiText.text("coding.commit.drafting"));
  try {
    const [provider_id, model_id] = JSON.parse(refs.composerModels.value() || "[]") as [string?, string?];
    try { draft = await api(page, sessionPath(id, run.ref.run_id) + "/commit-draft", "POST", { provider_id, model_id }); }
    catch (error) { if (isAbort(error)) return; unwritten = error; }
    if (here()) await hand();
  } finally { target.disabled = false; }
}
