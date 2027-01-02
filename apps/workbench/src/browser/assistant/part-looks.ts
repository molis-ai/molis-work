import type { AssistantMaterial, AssistantPartLook } from "@molis-ai/molis-work-contracts/services/assistant";
import { escapeHtml, findingNamed, findingText, lookItem, lookLeft, lookUnverified, lookVersion, renderButton, renderTurnEnd } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Extra } from "./send.js";
import { workApiPath } from "./stage.js";
import type { Api, Round, Session } from "./types.js";

interface Options {
  session: Session; api: Api; thread: HTMLElement;
  isLive(state: string): boolean;
  /** Reads the conversation again, also while it is followed: what is settled in another plugin's record is no event of this conversation's. */
  refresh(): Promise<void>;
  showWorkError(id: string, error: unknown): void;
  /** Sends the page's words for the person; what they are writing stays in the box. Nothing when a message is on its way already. */
  say(text: string, extra: Extra): void;
}

/**
 * What another AI found in the code a part of the conversation was about (115-8), under the answer that part came back to: each finding with what shows it, and
 * which version it is of. Under the newest answer it can be handed on to be put right, or left as it is.
 */
export function createPartLooks({ session, api, thread, isLive, refresh, showWorkError, say }: Options) {
  const looksOf = (run_id: string) => session.view?.looks?.filter(one => one.run_id === run_id) ?? [];
  const html = (round: Round): string => {
    if (!round.ended_at) return "";
    const view = session.view!, acts = view.rounds.at(-1)?.run_id === round.run_id && !isLive(view.work.state) && !view.work.archived;
    return looksOf(round.run_id).map(({ work_id, by, look }: AssistantPartLook) => {
      const left = lookLeft(look), note = lookVersion(look), unverified = look.review ? lookUnverified(look) : "", can = acts && look.deeper?.state !== "looking";
      return renderTurnEnd({ label: globalThis.t.text("common.reading.results"), facts: [], ...(note ? { note } : {}),
        left: left.map(one => ({ ...lookItem(one, `behind:look:${work_id}:${one.id}`, can ? renderButton({ label: globalThis.t.text("common.look.leave"), variant: "ghost", size: "sm", attrs: { "data-look-leave": one.id, "data-look-part": work_id } }) : ""),
          attrs: { "data-reading-key": `look:${work_id}:${one.id}` } })),
        ...(can && by && left.length ? { act: { label: globalThis.t.text("workbench.assistant-look.fix", { plugin: by.title }), attrs: { "data-look-fix": work_id } } } : {}) }) + (unverified ? `<p class="mw-look__low">${escapeHtml(unverified)}</p>` : "");
    }).join("");
  };

  const latest = (work_id: string) => looksOf(session.view?.rounds.at(-1)?.run_id ?? "").find(one => one.work_id === work_id);
  /** What is left goes to whoever did the part, through the Assistant: in the page's words, with what was found as a material of another AI's. */
  const fix = (work_id: string) => {
    const at = latest(work_id), left = lookLeft(at?.look);
    if (!at?.by || !left.length) return;
    const found: AssistantMaterial = { material_id: `review-${work_id}`, kind: "text", title: globalThis.t.text("workbench.assistant-look.found", { count: left.length }), text: left.map(findingText).join("\n\n"), explicit: true };
    say(globalThis.t.text("workbench.assistant-look.fix-said", { plugin: at.by.title, what: globalThis.format.list.text(left.map(findingNamed)) }), { written_by: "page", hand_to: [at.by], materials: [found] });
  };
  const leave = async (button: HTMLButtonElement) => {
    const id = session.curId;
    if (!id) return;
    button.disabled = true;
    try { await api(workApiPath(id, "/look-settle"), "POST", { part_id: button.dataset.lookPart, finding: button.dataset.lookLeave, waived: true }); if (session.curId === id) await refresh(); }
    catch (error) { showWorkError(id, error); }
    finally { button.disabled = false; }
  };
  thread.addEventListener("click", event => {
    const button = (event.target as Element).closest?.<HTMLButtonElement>("[data-look-fix],[data-look-leave]");
    if (!button || !thread.contains(button)) return;
    if (button.dataset.lookFix !== undefined) fix(button.dataset.lookFix); else void leave(button);
  }, { signal: session.signal });
  return { html };
}
