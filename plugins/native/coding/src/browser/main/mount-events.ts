import { CODING_PLUGIN_ID } from "../../contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { part } from "../dom.js";
import { renderGoalFace, renderGoalRows } from "./goals.js";
import { applyConfiguration, refreshState, rememberConfiguration } from "./configuration.js";
import { controls, drawComposer } from "./controls.js";
import { showRoundDetails } from "../../page/timeline.js";
import { onClick } from "./click.js";
import { bindSkillRedo } from "./click-round.js";
import { renderDirectory } from "./directory.js";
import { loadEarlier } from "./live.js";
import { renderMethods } from "./methods.js";
import type { Page } from "./page.js";
import { readCurrent } from "./read.js";
import { api, sessionPath, status } from "./request.js";
import { openCodingItem, select } from "./select.js";
import type { SessionConfiguration } from "./shapes.js";

/** What a CustomEvent carries; the page reads it by shape, since an event made in another window is not an `instanceof CustomEvent` here. */
const detailOf = <Detail>(event: Event): Detail | undefined => (event as CustomEvent<Detail | null>).detail ?? undefined;

interface SelectDetail { readonly itemId?: string | null }
interface AssistantEffectDetail { readonly capability_id?: unknown; readonly session_id?: unknown }
interface CharacterCodingDetail { readonly character_id: string; readonly title: string; readonly task?: string; readonly skill_ids?: string[]; readonly workspace_id?: string }

/** A tab of Coding is chosen or closed: the page shows that session, or the directory again. */
function listenSelect(page: Page) {
  const { lifetime, refs, root, s } = page;
  lifetime.listen(root, "molis-work:select-item", event => {
    const detail = detailOf<SelectDetail>(event), itemId = detail?.itemId;
    event.preventDefault();
    root.dataset.codingDetail = String(Boolean(itemId));
    s.sessionOnShow = Boolean(itemId);
    drawComposer(page);
    if (itemId) { void openCodingItem(page, itemId).catch(error => status(page, { error })); return; }
    renderGoalFace(page);
    void refs.draft.flush().catch(error => status(page, { error }));
  });
}

/** The bottom Assistant can carry this same session through Coding's own actions. When it changes the session's settings or
 *  starts a round, the page takes what is saved, so its next save cannot write the old choice back. */
function listenAssistant(page: Page) {
  const { readText, lifetime, s } = page;
  lifetime.listen(window, "molis:assistant-effect", event => {
    const detail = detailOf<AssistantEffectDetail>(event) ?? {};
    if (typeof detail.capability_id !== "string" || !detail.capability_id.startsWith("coding.") || !s.current || detail.session_id !== s.current) return;
    const id = s.current;
    void api<{ configuration?: SessionConfiguration }>(page, sessionPath(id) + "?window=1").then(data => {
      if (s.current !== id || !data.configuration) return;
      const before = s.configurations.get(id)?.intent;
      s.configurations.set(id, { ...s.configurations.get(id), ...data.configuration });
      applyConfiguration(page);
      controls(page);
      if (before !== data.configuration.intent) status(page, readText("coding.intent.changed-by-assistant", { intent: s.intents.find(item => item.value === s.intent)?.label || data.configuration.intent }));
    }).catch(() => {
      // The saved choice could not be read: the full read below shows whatever the session holds.
    });
    void readCurrent(page);
  });
}

/** A Character brings a task to Coding: a session is made for it with the Character and the task saved, never started by itself. */
async function bringCharacter(page: Page, selected: CharacterCodingDetail) {
  const { readText, host, refs, s } = page;
  const result = await api<{ session: { session_id: string } }>(page, "/sessions", "POST", { title: selected.title }), id = result.session.session_id;
  // Persist the selected role and task before navigation; never start a paid run automatically.
  await page.refs.inputEditor.write(id, { draft: selected.task || "", character: { kind: "personal", character_id: selected.character_id }, character_skill_ids: selected.skill_ids || [] }, 0);
  page.refs.draft.remember(id, selected.task || "");
  page.s.questionDrafts.set(id, {});
  await refreshState(page);
  host.openItem(CODING_PLUGIN_ID, id, selected.title);
  await select(page, id);
  if (selected.workspace_id) {
    s.workspaceId = selected.workspace_id;
    s.worktree = null;
    rememberConfiguration(page);
    await refs.draft.flush();
    await refreshState(page);
  }
  refs.composer.focus();
  status(page, readText("coding.character.brought-in"));
}

function listenCharacter(page: Page) {
  const { lifetime, s } = page;
  lifetime.listen(window, "molis-work:character-run-open", event => {
    const selected = detailOf<CharacterCodingDetail>(event);
    if (s.creatingCharacterSession || !selected?.character_id) return;
    s.creatingCharacterSession = true;
    void bringCharacter(page, selected)
      .catch(error => status(page, { error, context: uiText.text("coding.character.session-failed") }))
      .finally(() => { s.creatingCharacterSession = false; });
  });
}

/** What reaches the page from outside: its tabs, the Assistant, a Character and the earlier rounds scrolled to. */
export function mountSessionEvents(page: Page) {
  const { s, turns } = page;
  s.earlierWatch = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) void loadEarlier(page); }, { root: turns, rootMargin: "900px 0px 0px 0px" });
  page.lifetime.own(() => s.earlierWatch.disconnect());
  listenSelect(page);
  listenAssistant(page);
  s.creatingCharacterSession = false;
  listenCharacter(page);
}

/** The page's own controls: every click on it, the searches, the settings of the next round. */
export function mountControlEvents(page: Page) {
  const { directory, lifetime, q, root, s, turns } = page;
  lifetime.listen(root, "click", event => { void onClick(page, event as MouseEvent); });
  bindSkillRedo(page);
  // The browser's own find reached a round's folded details: they open as they do from their chevron, and stay so.
  lifetime.listen(turns, "beforematch", event => {
    const footer = event.target instanceof Element ? event.target.closest<HTMLElement>(".coding-run-footer") : null;
    if (footer) showRoundDetails(footer, true);
  });
  // Isolate step focus decoration to the focused step row, never leaking to nested or outer steps (CUI-04).
  lifetime.listen(turns, "focusin", event => {
    if (event.target instanceof Element) event.target.closest<HTMLElement>("[data-mw-step]")?.setAttribute("data-step-focus", "");
  });
  lifetime.listen(turns, "focusout", event => {
    const row = event.target instanceof Element && event.target.closest("[data-mw-step]");
    if (!row) return;
    const related = (event as FocusEvent).relatedTarget;
    const release = () => { if (!row.contains(document.activeElement)) row.removeAttribute("data-step-focus"); };
    if (related === null) queueMicrotask(release);
    else if (!(related instanceof Node) || !row.contains(related)) row.removeAttribute("data-step-focus");
  });
  lifetime.listen(part(directory, "[data-coding-search]"), "input", () => renderDirectory(page));
  // Late growth (a review card loading, a group opening) keeps a following reader at the newest line.
  lifetime.observe(new MutationObserver(() => { if (!s.reportRun) s.follow.pin(); }), turns, { childList: true, subtree: true, characterData: true });
  lifetime.listen(q("[data-coding-method-search]"), "input", () => renderMethods(page));
  lifetime.listen(q("[data-coding-goal-search]"), "input", () => renderGoalRows(page));
}
