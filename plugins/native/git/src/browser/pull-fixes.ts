import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { PullFix, PullFixes } from "../pull-fix-schemas.js";
import type { PullDetail } from "../pull-schemas.js";
import { inFolder, request, type GitPage } from "./page.js";
import { fixPlace, goes, messageOf, shipPlace, type FixState } from "./pull-fix-view.js";
import type { WritesState } from "./pull-writes-view.js";

const uiText = globalThis.t;
/** While something is being fixed, how often the page asks how it goes. */
const GOING_MS = 3_000;

/** What the fixing needs of the page that reads. */
export interface FixingPage {
  readonly page: GitPage;
  readonly state: FixState & { readonly workspace: string; readonly open: number | null; detail: PullDetail | null; fixTimer: ReturnType<typeof setTimeout> | undefined; card: WritesState["card"];
    readonly cardElement: { now: HTMLElement | null }; readonly asking: { now: AbortController | null }; /** The review that commits a fix, while it may wait. */ shipping: { readonly fix: string; readonly review: string } | null };
  current(): boolean;
  draw(atOnce?: boolean): void;
  reveal(name: string): void;
  /** Reads the pull requests again. */
  again(): Promise<void>;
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

async function start(on: FixingPage, place: string, plugin_id?: string): Promise<void> {
  const { page, state } = on, at = place.indexOf(":"), kind = place.slice(0, at) as PullFix["kind"], target = place.slice(at + 1), { open } = state, here = () => on.current() && state.open === open;
  if (state.starting !== null || open === null) return;
  state.starting = place; state.startingWith = plugin_id ?? null; state.fixTrouble = null;
  on.draw();
  on.reveal(`fix:${place}`);
  try {
    const { fix } = await request<{ fix: PullFix }>(page, "/pulls/fixes", "POST", { workspace_id: state.workspace, number: open, kind, target, ...(plugin_id ? { plugin_id } : {}) });
    if (here() && state.fixes) state.fixes = { ...state.fixes, fixes: [...state.fixes.fixes.filter(one => one.id !== fix.id), fix] };
  } catch (error) { if (here() && !isAbort(error)) state.fixTrouble = { place, error }; }
  // Another pull request has its own.
  if (!here()) return;
  state.starting = null;
  on.draw();
  void readFixes(on);
}

async function stop(on: FixingPage, fix: PullFix): Promise<void> {
  const { open } = on.state;
  try { await request(on.page, "/pulls/fixes/stop", "POST", { id: fix.id }); }
  catch (error) { if (on.current() && on.state.open === open && !isAbort(error)) { on.state.fixTrouble = { place: fixPlace(fix), error }; on.draw(); } }
  if (on.current()) await readFixes(on);
}

/** Has the platform show the review here, over the place under the fix, and says there what became of it. */
function inPlace(on: FixingPage, fix: PullFix, inFile: boolean): NonNullable<GitPage["inPlace"]> {
  const { page, state } = on, { open } = state, place = shipPlace(fix), mine = () => on.current() && state.open === open;
  const away = () => { state.asking.now?.abort(); state.asking.now = null; state.card = null; state.cardElement.now = null; };
  return {
    async show() {
      if (!mine()) return;
      if (page.asked) state.shipping = { fix: fix.id, review: page.asked.reviewId };
      const showing = new AbortController(), signal = AbortSignal.any([showing.signal, ...(page.viewSignal ? [page.viewSignal] : [])]);
      state.asking.now?.abort(); state.asking.now = showing;
      state.card = { place, stage: "shown", inFile };
      on.draw(true);
      const element = state.cardElement.now;
      if (!element) return;
      // The platform gives the place its height once the card is drawn.
      const whole = new ResizeObserver(() => on.reveal("card"));
      whole.observe(element);
      signal.addEventListener("abort", () => whole.disconnect(), { once: true });
      try { await page.host.showReviews(element, state.workspace, signal, "waiting"); }
      catch (error) { if (mine() && !isAbort(error)) { away(); state.fixTrouble = { place: fixPlace(fix), error }; on.draw(); } }
    },
    refused(error) { if (!mine()) return; away(); state.fixTrouble = { place: fixPlace(fix), error }; on.draw(); on.reveal(`fix:${fixPlace(fix)}`); },
    async settled(words, outcome) {
      const done = outcome === "succeeded";
      if (outcome !== "unknown") state.shipping = null;
      if (!mine()) return;
      state.fixTrouble = !done && words ? { place: fixPlace(fix), said: words } : null;
      // Not known: the card stays, with the platform's way to settle it.
      if (outcome === "unknown") { on.draw(true); void readFixes(on); return; }
      away();
      // Until what was pushed is read back, the place says that it went out.
      const sent = done ? { place, stage: "sent" as const, inFile } : null;
      state.card = sent;
      on.draw(true);
      on.reveal(`fix:${fixPlace(fix)}`);
      await on.again();
      await readFixes(on);
      if (sent && state.card === sent) { state.card = null; if (on.current()) on.draw(); }
    },
  };
}
/** Asks to commit what the fix changed, with the message as it is written here, and to push it. */
async function ship(on: FixingPage, fix: PullFix, inFile: boolean): Promise<void> {
  const { page, state } = on, message = messageOf(state, fix), remote = state.fixes?.local.remote, { open, detail } = state;
  if (state.card || state.waits !== null || page.busy || !remote || !detail || !message.trim()) return;
  const asked = page.inPlace = inPlace(on, fix, inFile);
  state.card = { place: shipPlace(fix), stage: "asked", inFile }; state.fixTrouble = null;
  on.draw(true);
  // The fix, and whatever else went on meanwhile, moved the repository since the page last read it: the card is asked for as it is now.
  await page.hooks.loadSource(page.generation);
  // Not any more on the branch this is about, which the page may not have read yet: it would be committed and pushed where it does not belong.
  if (page.inPlace === asked && page.summary && page.summary.branch !== detail.head) {
    page.inPlace = null;
    if (!on.current() || state.open !== open) return;
    // Drawn as it is, the place says why, with the way back to the branch over it.
    state.card = null; state.detail = { ...detail, here: false };
    on.draw(true); on.reveal(`fix:${fixPlace(fix)}`);
    return on.again();
  }
  if (page.inPlace === asked) await page.hooks.prepare({ action: "commit-push", paths: fix.left, message, remote }, uiText.text("git.fix.ship-title", { number: open! }));
  // It could not be asked now, or the person went elsewhere meanwhile: nothing is left standing here.
  if (page.inPlace === asked && state.card?.stage === "asked") { page.inPlace = null; state.card = null; if (on.current()) on.draw(); }
}

/** Answers whether the press was one of these. */
export function fixing(on: FixingPage, name: string, value: string, inFile: boolean): boolean {
  const { page, state } = on, fix = state.fixes?.fixes.find(one => one.id === value);
  switch (name) {
    case "fix": void start(on, value); return true;
    case "fix-with": { const at = value.indexOf(" "); void start(on, value.slice(at + 1), value.slice(0, at)); return true; }
    case "fix-ship": if (fix) void ship(on, fix, inFile); return true;
    case "fix-card": if (fix && !state.card) void (page.inPlace = inPlace(on, fix, inFile)).show(); return true;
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
  if (place && fixTrouble.said) place.textContent = fixTrouble.said;
  else if (place) molisWorkRequest.show(place, fixTrouble.error, uiText.text("git.error.command-failed"));
}
