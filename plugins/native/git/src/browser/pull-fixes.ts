import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { PullFix, PullFixes } from "../pull-fix-schemas.js";
import type { PullDetail } from "../pull-schemas.js";
import { inFolder, request, type GitPage } from "./page.js";
import { fixPlace, goes, type FixState } from "./pull-fix-view.js";

const uiText = globalThis.t;
/** While something is being fixed, how often the page asks how it goes. */
const GOING_MS = 3_000;

/** What the fixing needs of the page that reads. */
export interface FixingPage {
  readonly page: GitPage;
  readonly state: FixState & { readonly workspace: string; readonly open: number | null; readonly detail: PullDetail | null; fixTimer: ReturnType<typeof setTimeout> | undefined };
  current(): boolean;
  draw(): void;
  reveal(name: string): void;
}

/** Reads how the fixes go, and again while one does. The files are read again when one ends: what it changed is in the list below. */
export async function readFixes(on: FixingPage): Promise<void> {
  const { page, state } = on, { open } = state, here = () => on.current() && state.open === open;
  clearTimeout(state.fixTimer);
  if (open === null || !state.detail?.mine || state.detail.state !== "open") return;
  let read: PullFixes;
  try { read = await request<PullFixes>(page, inFolder(`/pulls/fixes?number=${open}`, state.workspace)); }
  catch (error) { if (here() && !isAbort(error) && going(state)) wait(on); return; }
  if (!here()) return;
  const went = new Set(state.fixes?.fixes.filter(goes).map(fix => fix.id)), ended = read.fixes.some(fix => went.has(fix.id) && !goes(fix)), before = JSON.stringify(state.fixes);
  state.fixes = read;
  state.switchable = page.summary?.branches.includes(state.detail.head) ?? false;
  if (JSON.stringify(read) !== before) on.draw();
  if (ended) void page.hooks.refresh();
  if (going(state)) wait(on);
}
const going = (state: FixState) => state.fixes?.fixes.some(goes) ?? false;
const wait = (on: FixingPage) => { clearTimeout(on.state.fixTimer); on.state.fixTimer = setTimeout(() => { if (on.current() && on.page.lifetime.visible) void readFixes(on); }, GOING_MS); };

async function start(on: FixingPage, place: string): Promise<void> {
  const { page, state } = on, at = place.indexOf(":"), kind = place.slice(0, at) as PullFix["kind"], target = place.slice(at + 1), { open } = state;
  if (state.starting !== null || open === null) return;
  state.starting = place; state.fixTrouble = null;
  on.draw();
  on.reveal(`fix:${place}`);
  try {
    const { fix } = await request<{ fix: PullFix }>(page, "/pulls/fixes", "POST", { workspace_id: state.workspace, number: open, kind, target });
    if (on.current() && state.open === open && state.fixes) state.fixes = { ...state.fixes, fixes: [...state.fixes.fixes.filter(one => one.id !== fix.id), fix] };
  } catch (error) { if (on.current() && !isAbort(error)) state.fixTrouble = { place, error }; }
  state.starting = null;
  if (!on.current()) return;
  on.draw();
  void readFixes(on);
}

async function stop(on: FixingPage, fix: PullFix): Promise<void> {
  try { await request(on.page, "/pulls/fixes/stop", "POST", { id: fix.id }); }
  catch (error) { if (on.current() && !isAbort(error)) { on.state.fixTrouble = { place: fixPlace(fix), error }; on.draw(); } }
  if (on.current()) await readFixes(on);
}

/** Answers whether the press was one of these. */
export function fixing(on: FixingPage, name: string, value: string): boolean {
  const { page, state } = on, fix = state.fixes?.fixes.find(one => one.id === value);
  switch (name) {
    case "fix": void start(on, value); return true;
    case "fix-stop": if (fix) void stop(on, fix); return true;
    // Beside this page, not in its place.
    case "fix-open": { const surface = fix?.session && page.host.surfaceFor(fix.session.kind); if (surface) page.host.openBeside(surface, fix!.session!.id); return true; }
    case "fix-branch": void page.hooks.prepare({ action: "branch-switch", name: value }, uiText.text("git.op.switch-to", { name: value })); return true;
    case "fix-file": void page.hooks.openDiff(value.split("/"), "worktree"); return true;
  }
  return false;
}
/** Why the last press came to nothing, in the words of whoever refused it. */
export function sayTrouble(section: HTMLElement, { fixTrouble }: FixState): void {
  const place = fixTrouble && section.querySelector<HTMLElement>("[data-fix-trouble]");
  if (place) molisWorkRequest.show(place, fixTrouble.error, uiText.text("git.fix.not-started"));
}
