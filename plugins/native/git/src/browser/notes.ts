import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { renderSettingRow, renderSwitch } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { NotesView } from "../schemas.js";
import { request, type GitPage } from "./page.js";

const uiText = globalThis.t;

/** What the switch shows, and the platform's card while it stands under it. */
interface Notes { view: NotesView | null; error: unknown; asking: AbortController | null }
const known = new WeakMap<GitPage, Notes>();

/** Whether what the person writes on their pull requests is gone by here: a row of the box Git's own settings are in, with the platform's card under it while it is being turned on. */
function rowHtml({ view, asking, error }: Notes): string {
  const name = uiText.text("git.notes.title");
  if (!view) return error ? renderSettingRow({ name }) : renderSettingRow({ name, hint: uiText.text("git.notes.reading") });
  const { on, account, executor, stopped } = view, ready = account !== null && executor !== null;
  const hint = account === null ? uiText.text("git.notes.no-account") : executor === null ? uiText.text("git.fix.error.nobody") : on ? uiText.text("git.notes.on", { account, executor }) : uiText.text("git.notes.off", { account });
  const detail = stopped ? `<span class="git-seal" data-no>${uiText(stopped === "taken" ? "git.notes.stopped-taken" : "git.notes.stopped-account")}</span>` : "";
  return renderSettingRow({ name, hint, detail, label: true, control: renderSwitch({ checked: on, disabled: !on && !ready || asking !== null, attrs: { "data-git-notes-switch": true } }) });
}

const part = (page: GitPage): HTMLElement | null => page.q("[data-git-signing]").querySelector<HTMLElement>("[data-git-notes]");
function draw(page: GitPage): void {
  const notes = known.get(page), into = part(page);
  if (!notes || !into) return;
  const held = into.contains(document.activeElement);
  into.innerHTML = `${rowHtml(notes)}${notes.asking ? `<div class="git-notes-card" data-git-notes-card></div>` : ""}<p class="git-say" data-git-notes-say role="status"></p>`;
  if (notes.error) molisWorkRequest.show(into.querySelector<HTMLElement>("[data-git-notes-say]")!, notes.error, uiText.text("git.error.command-failed"));
  if (held && !notes.asking) into.querySelector<HTMLElement>("[data-git-notes-switch]")?.focus({ preventScroll: true });
}

async function read(page: GitPage, notes: Notes): Promise<void> {
  try { notes.view = await request<NotesView>(page, "/notes"); }
  catch (error) { if (isAbort(error)) return; notes.error = error; }
  // The platform's card stands on this row's place: it is drawn again once that is settled.
  if (known.get(page) === notes && !notes.asking) draw(page);
}

/** Drawn into the box each time the box is; a card that stood in it before goes with it. */
export function placeNotes(page: GitPage): void {
  leaveNotes(page);
  const notes: Notes = { view: known.get(page)?.view ?? null, error: null, asking: null };
  known.set(page, notes);
  draw(page);
  void read(page, notes);
}
/** The box was closed: nothing was turned on that the person did not press on the card for. */
export function leaveNotes(page: GitPage): void { const notes = known.get(page); notes?.asking?.abort(); if (notes) notes.asking = null; }

/** Only the person's press on the platform's own card turns it on (S-unattended-work); the switch asks for that card. */
async function turn(page: GitPage, on: boolean): Promise<void> {
  const notes = known.get(page), view = notes?.view;
  if (!notes || !view || notes.asking) return;
  notes.error = null;
  try {
    if (!on) await request(page, "/notes/close", "POST", {});
    else {
      const asking = notes.asking = new AbortController();
      draw(page);
      const place = part(page)?.querySelector<HTMLElement>("[data-git-notes-card]");
      if (place) {
        place.scrollIntoView({ block: "nearest" });
        await page.host.grantCard(place, { action: "git.notes.open", request_id: view.request }, { signal: AbortSignal.any([asking.signal, ...(page.viewSignal ? [page.viewSignal] : [])]) });
      }
    }
  } catch (error) { if (!isAbort(error)) notes.error = error; }
  if (known.get(page) !== notes || !page.lifetime.alive) return;
  notes.asking = null;
  await read(page, notes);
  part(page)?.querySelector<HTMLElement>("[data-git-notes-switch]")?.focus({ preventScroll: true });
  // What is told under each comment goes by this.
  void page.hooks.refresh();
}

export function installNotes(page: GitPage): void {
  page.lifetime.listen(page.q("[data-git-signing]"), "change", event => {
    const target = event.target as HTMLInputElement;
    if (target.matches("[data-git-notes-switch]")) void turn(page, target.checked);
  });
}
